import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlanTask } from '../plan/tasks.js';
import { applyPrices, invocation, type Adapter } from '../route/adapter.js';
import type { ContextDecl, PriceEntry } from '../route/models.js';
import { MAX_RESTARTS_LIMIT } from '../route/models.js';
import type { PhaseDecision, PhasePlan, RouteDecision } from '../route/route.js';
import { StreamMeter, summarize, type ContextSummary, type LimitHit } from './context.js';
import { HANDOFF_FILE, PLAN_FILE, VERIFY_FILE, readHandoff, renderHandoff, restartPrompt, type Handoff } from './handoff.js';
import { workerPrompt, type PromptOptions } from './prompt.js';
import type { TokenCounts, UsageFacts } from './record.js';

/**
 * The sessions of one task. A task runs as up to three phases, in the manner of `/model opusplan`:
 *   plan     a strong model with a small context reads the task, writes the plan file and stops;
 *   execute  a cheaper model reads only the plan and the files it names, does the work and opens the pull request;
 *   verify   a fresh session runs the checks and reads the diff, and ends with a verdict.
 * A small, well specified task skips the plan phase. The plan file is the handoff between phases. With no phases in the policy, a task is
 * one execute session, as `work` always ran it.
 *
 * Any session can pass a context limit (`models.context`). The dispatcher watches the stream; when the context passes a share of the
 * window or a turn costs a multiple of what it started at, the session ends, a checkpoint is committed, and a fresh session starts with only
 * the handoff and the task. It does that at most `max_restarts` times. A task that still is not done is left for a person to split.
 */

export type Spawn = (command: string, args: string[], o: { cwd: string; timeoutMs: number; input: string; logFile: string; /** The program's environment. Left out, this process's. */ env?: Record<string, string | undefined>; onOutput?: (chunk: string) => boolean; /** The process id, once it has one. */ onStart?: (pid: number) => void; /** Asked about once a second; true stops the program and its children. */ shouldStop?: () => boolean }) => Promise<{ code: number | null; timedOut: boolean; stopped?: boolean }>;
export type Git = (cwd: string, args: string[]) => { status: number; stdout: string };

export interface PhaseRun {
  phase: 'plan' | 'execute' | 'verify';
  model: string | null;
  effort: string | null;
  /** Fresh sessions after the first in this phase, because of a limit. */
  sessions: number;
  code: number | null;
  costUsd: number | null;
  turns: number | null;
  /** What the phase was given to read, for the record and for a person checking it read only what it should. */
  reads: string[];
}

export interface SessionsInput {
  task: PlanTask;
  branch: string;
  base: string;
  cwd: string;
  /** Where the logs go, without the extension. */
  logBase: string;
  adapter: Adapter;
  route: RouteDecision;
  phases: PhaseDecision | null;
  context: ContextDecl | null;
  prices: readonly PriceEntry[];
  /** Arguments added to every session: the lean flags, the deny rules. */
  extraArgs: string[];
  /** A lean worker's brief and the files it names, or null. */
  brief: string | null;
  budgetMinutes: number;
  taskCapUsd: number | null;
  date: string;
  policyFile?: string;
  spawn: Spawn;
  git: Git;
  now: () => number;
  /** The measured fixed floor for this setup, from the floor file. */
  floorTokens?: number | null;
  /** The handoff of a paused worker: there is no new plan phase, and the first session starts from the handoff. */
  resumeHandoff?: string;
}

export interface SessionsResult {
  run: { code: number | null; timedOut: boolean };
  usage: UsageFacts;
  phases: PhaseRun[];
  restarts: number;
  /** Set when the task was not finished within the restarts it got: what is left, for a person to split. */
  needsSplit: { file: string; remaining: string[] } | null;
  context: ContextSummary | null;
  /** The verify phase's verdict line, or null when there was none. */
  verdict: string | null;
  /** The reason for each restart. */
  restartReasons: string[];
  notes: string[];
}

const ZERO: TokenCounts = { new: 0, cached: 0, cacheWritten: 0, output: 0 };

function addUsage(a: UsageFacts | null, b: UsageFacts): UsageFacts {
  if (!a) return b;
  const t = (x: TokenCounts | null, y: TokenCounts | null): TokenCounts | null => (x || y ? { new: (x ?? ZERO).new + (y ?? ZERO).new, cached: (x ?? ZERO).cached + (y ?? ZERO).cached, cacheWritten: (x ?? ZERO).cacheWritten + (y ?? ZERO).cacheWritten, output: (x ?? ZERO).output + (y ?? ZERO).output } : null);
  const sum = (x: number | null, y: number | null): number | null => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  const credits = sum(a.factoryCredits ?? null, b.factoryCredits ?? null);
  return { model: a.model ?? b.model, effort: a.effort ?? b.effort, turns: sum(a.turns, b.turns), tokens: t(a.tokens, b.tokens), costUsd: sum(a.costUsd, b.costUsd), costEstimated: a.costEstimated || b.costEstimated, ...(credits === null ? {} : { factoryCredits: credits }) };
}

const slug = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '_');

/** The branch has this commit message form for work saved at a restart. */
function checkpoint(git: Git, cwd: string, task: string, why: string): boolean {
  // the plan and the handoff live in .policyascode/ and are never part of the work, so a checkpoint leaves them out
  git(cwd, ['add', '-A', '--', '.', ':(exclude).policyascode']);
  if (git(cwd, ['diff', '--cached', '--name-only']).stdout.trim().length === 0) return false;
  return git(cwd, ['-c', 'user.name=policyascode worker', '-c', 'user.email=worker@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `checkpoint: ${task} ${why}`]).status === 0;
}

function planPrompt(t: PlanTask, o: { brief: string | null; branch: string; budgetMinutes: number }): string {
  return `You are the planning phase of a worker. Plan one task from this repository's plan, write the plan file, and stop. Do not change any code.

${o.brief ?? `Your task: ${t.ref}\nWhere it is written: ${t.file}, line ${t.line}\nWhat it says: ${t.text}`}

You are in a git worktree on branch ${o.branch}. A cheaper model will carry your plan out, and it will read only your plan and the files you name. So the plan has to be complete.

Read only what you need to plan: the task, AGENTS.md and CLAUDE.md, and the files the work touches. Do not run the tests. Do not edit anything but ${PLAN_FILE}.

Write ${PLAN_FILE} with these sections:
## Goal
One or two sentences.
## Files
One bullet for each repo path to change or read, with what to do there.
## Steps
Numbered, each small enough to do without more reading.
## Checks
The commands to run to show it works.

You have ${Math.max(5, Math.floor(o.budgetMinutes / 4))} minutes. When the plan is written, stop.
`;
}

function verifyPrompt(t: PlanTask, o: { base: string; plan: string | null; branch: string }): string {
  return `You are the verify phase of a worker, in a fresh session. You have not seen the work being done. Check it, and report.

Your task: ${t.ref}
What it says: ${t.text}
${o.plan ? `\nThe plan the work followed:\n${o.plan.trim()}\n` : ''}
You are in the git worktree on branch ${o.branch}. Do these in order:
1. Read the diff: git diff ${o.base}. Compare it with the task and the plan. Say what is missing or does not belong.
2. Run the checks the repo asks for (the plan's Checks, the repo's test command, and its lint and typecheck where it defines them), and read their output.
3. If a check fails or the diff misses the task, fix the smallest thing that is wrong, commit it on ${o.branch} and push. Do not widen the work.
4. Write ${VERIFY_FILE} with what you checked, and end your last message with one line: VERDICT: pass, or VERDICT: fail followed by the reason.

Never edit POLICY.md, a hook file or the lease folder. Never merge.
`;
}

/** The verdict a verify phase ended with. A phase that says none counts as a fail. */
export function verdictOf(text: string): { pass: boolean; line: string } {
  const m = [...text.matchAll(/^\s*VERDICT:\s*(pass|fail)\b(.*)$/gim)].pop();
  if (!m) return { pass: false, line: 'no verdict' };
  return { pass: m[1]!.toLowerCase() === 'pass', line: `${m[1]!.toLowerCase()}${m[2]?.trim() ? ` ${m[2].trim()}` : ''}`.trim() };
}

const lastResultText = (log: string): string => {
  for (const l of log.split('\n').reverse()) {
    try {
      const v = JSON.parse(l.trim()) as { result?: unknown };
      if (typeof v.result === 'string') return v.result;
    } catch {
      /* not a result line */
    }
  }
  return log.slice(-2000);
};

/** Runs the phases of one task and returns what they cost and how they ended. */
export async function runSessions(i: SessionsInput): Promise<SessionsResult> {
  const notes: string[] = [];
  let verdict: string | null = null;
  const phaseRuns: PhaseRun[] = [];
  const restartReasons: string[] = [];
  let usage: UsageFacts | null = null;
  const ctx = i.context;
  const maxRestarts = ctx ? Math.min(ctx.max_restarts, MAX_RESTARTS_LIMIT) : 0;
  const deadline = i.now() + i.budgetMinutes * 60_000;
  let lastSummary: ContextSummary | null = null;
  let needsSplit: SessionsResult['needsSplit'] = null;
  let result: SessionsResult['run'] = { code: 0, timedOut: false };
  mkdirSync(join(i.cwd, '.policyascode'), { recursive: true });
  rmSync(join(i.cwd, PLAN_FILE), { force: true });
  rmSync(join(i.cwd, HANDOFF_FILE), { force: true });

  const spent = (): number | null => (usage ? usage.costUsd : null);
  const remainingUsd = (): number | null => (i.taskCapUsd === null ? null : Math.max(0.01, i.taskCapUsd - (spent() ?? 0)));
  const argsFor = (p: PhasePlan | { model: string | null; effort: string | null }): string[] => {
    // a context limit needs the stream, so the assistant's stream form is used when it has one
    const base = ctx && i.adapter.streamArgs ? { ...i.adapter, args: i.adapter.streamArgs } : i.adapter;
    const inv = invocation(base, { model: p.model, effort: p.effort, maxUsd: remainingUsd() });
    return [...inv.args, ...i.extraArgs];
  };

  /** One session: starts the assistant, watches its stream against the limits, and reads its usage. */
  const session = async (label: string, p: { model: string | null; effort: string | null }, prompt: string, watch: boolean): Promise<{ code: number | null; timedOut: boolean; hit: LimitHit | null; usage: UsageFacts; meter: StreamMeter; log: string }> => {
    const logFile = `${i.logBase}.${label}.log`;
    const meter = new StreamMeter();
    let hit: LimitHit | null = null;
    const onOutput = watch && ctx ? (chunk: string): boolean => {
      meter.push(chunk);
      hit = hit ?? meter.check(ctx, i.prices, i.date);
      return hit !== null;
    } : undefined;
    const left = Math.max(60_000, deadline - i.now());
    const r = await i.spawn(i.adapter.command, argsFor(p), { cwd: i.cwd, timeoutMs: left, input: prompt, logFile, ...(onOutput ? { onOutput } : {}) });
    let log = '';
    try {
      log = readFileSync(logFile, 'utf8');
    } catch {
      /* no log */
    }
    if (meter.turnCount === 0) meter.push(log.endsWith('\n') ? log : `${log}\n`);
    let u = applyPrices(i.adapter.parse(log), i.prices, i.date, p.model);
    // a session stopped at its limit printed no result line: its usage is the sum of its turns
    if (hit && u.tokens === null) {
      const mu = meter.usage(i.prices, i.date);
      u = { ...mu, costUsd: u.costUsd ?? mu.costUsd, costEstimated: u.costUsd === null };
    }
    return { code: r.timedOut ? null : r.code, timedOut: r.timedOut, hit, usage: u, meter, log };
  };

  const decided = i.phases?.phases ?? [{ phase: 'execute' as const, model: i.route.model, effort: i.route.effort, provider: i.route.provider }];
  if (i.phases?.skippedPlan) notes.push(`plan phase skipped: ${i.phases.skippedPlan}`);
  const exec = decided.find((p) => p.phase === 'execute') ?? decided[0]!;

  // 1. plan
  const planP = i.resumeHandoff ? undefined : decided.find((p) => p.phase === 'plan');
  let planText: string | null = null;
  if (planP) {
    const s = await session('plan', planP, planPrompt(i.task, { brief: i.brief, branch: i.branch, budgetMinutes: i.budgetMinutes }), false);
    usage = addUsage(usage, s.usage);
    const f = join(i.cwd, PLAN_FILE);
    planText = existsSync(f) ? readFileSync(f, 'utf8') : null;
    phaseRuns.push({ phase: 'plan', model: planP.model, effort: planP.effort, sessions: 0, code: s.code, costUsd: s.usage.costUsd, turns: s.usage.turns, reads: ['the task line', 'AGENTS.md and CLAUDE.md', 'the files the work touches'] });
    if (!planText?.trim()) notes.push('the plan phase wrote no plan file, so the execute phase ran without a plan');
    if (s.timedOut) result = { code: null, timedOut: true };
  }

  // 2. execute, with fresh sessions when a limit is passed
  let restarts = 0;
  let execUsage: UsageFacts | null = null;
  if (!result.timedOut) {
    const opts: PromptOptions = {
      branch: i.branch, budgetMinutes: i.budgetMinutes, date: i.date,
      ...(i.policyFile ? { policyFile: i.policyFile } : {}), ...(planText?.trim() ? { plan: planText } : {}), ...(i.brief ? { brief: i.brief } : {}),
      ...(ctx ? { handoffAt: { share: ctx.max_share, windowTokens: ctx.window_tokens } } : {}),
    };
    let prompt = i.resumeHandoff ? restartPrompt(i.brief ?? `Your task: ${i.task.ref}\nWhere it is written: ${i.task.file}, line ${i.task.line}\nWhat it says: ${i.task.text}`, i.resumeHandoff, 1, i.budgetMinutes) : workerPrompt(i.task, opts);
    const reads = planText?.trim() ? ['the plan file', 'the files the plan names'] : i.brief ? ['the task brief', 'the files the task names'] : ['AGENTS.md and CLAUDE.md', 'the task line'];
    for (;;) {
      const s = await session(`execute-${restarts + 1}`, exec, prompt, true);
      usage = addUsage(usage, s.usage);
      execUsage = addUsage(execUsage, s.usage);
      lastSummary = summarize(s.meter.measures({ prices: i.prices, date: i.date, floorTokens: i.floorTokens ?? null }));
      result = { code: s.code, timedOut: s.timedOut };
      if (s.timedOut) break;
      const found = readHandoff(i.cwd);
      const handedOff = found !== null;
      if (!s.hit && !handedOff) break; // finished: no limit passed and no handoff left
      const why = s.hit ? s.hit.reason : 'the worker wrote a handoff';
      // the worker's own handoff when it wrote a readable one; else the dispatcher writes one from what it can see
      let text = found?.handoff ? found.text : '';
      if (!text) {
        const files = i.git(i.cwd, ['status', '--porcelain']).stdout.split('\n').map((l) => l.slice(3).trim()).filter(Boolean);
        const h: Handoff = {
          task: i.task.ref, done: ['Work saved in a checkpoint commit on this branch.'], remaining: [`Carry on with the task: ${i.task.text.slice(0, 300)}`, ...(s.meter.lastText() ? [`The last thing the session said: ${s.meter.lastText().replace(/\s+/g, ' ').slice(0, 400)}`] : [])],
          files: files.length ? files : planText ? ['the files named in the plan'] : [], decisions: [], reason: why, writtenByDispatcher: true,
        };
        text = renderHandoff(h);
        mkdirSync(join(i.cwd, '.policyascode'), { recursive: true });
        writeFileSync(join(i.cwd, HANDOFF_FILE), text);
      }
      checkpoint(i.git, i.cwd, i.task.ref, `session ${restarts + 1} ended: ${why}`.slice(0, 200));
      if (restarts >= maxRestarts) {
        const rem = (found?.handoff?.remaining ?? []).length ? found!.handoff!.remaining : [i.task.text.slice(0, 200)];
        const file = `${i.logBase}.split.md`;
        writeFileSync(file, `# ${i.task.ref} is too large for ${restarts + 1} session${restarts ? 's' : ''}\n\nSplit it. What is left:\n\n${rem.map((r) => `- ${r}`).join('\n')}\n\nThe last handoff:\n\n${text}\n`);
        needsSplit = { file, remaining: rem };
        restartReasons.push(`stopped: ${why}; the ${maxRestarts} restart${maxRestarts === 1 ? '' : 's'} allowed are used`);
        break;
      }
      // keep a copy of the handoff beside the logs, then start a fresh session with only the handoff and the task
      writeFileSync(`${i.logBase}.handoff-${restarts + 1}.md`, text);
      rmSync(join(i.cwd, HANDOFF_FILE), { force: true });
      restartReasons.push(why);
      restarts++;
      if (i.taskCapUsd !== null && (spent() ?? 0) >= i.taskCapUsd) {
        needsSplit = { file: `${i.logBase}.handoff-${restarts}.md`, remaining: [`the cost ceiling of $${i.taskCapUsd.toFixed(2)} for the task is reached`] };
        restartReasons.push(`not restarted: the task ceiling of $${i.taskCapUsd.toFixed(2)} is reached`);
        break;
      }
      prompt = restartPrompt(i.brief ?? `Your task: ${i.task.ref}\nWhere it is written: ${i.task.file}, line ${i.task.line}\nWhat it says: ${i.task.text}`, text, restarts, i.budgetMinutes);
    }
    phaseRuns.push({ phase: 'execute', model: exec.model, effort: exec.effort, sessions: restarts, code: result.code, costUsd: execUsage?.costUsd ?? null, turns: execUsage?.turns ?? null, reads });
  }

  // 3. verify, in a fresh session, when the execute phase ended on its own
  const verifyP = decided.find((p) => p.phase === 'verify');
  if (verifyP && !result.timedOut && !needsSplit && result.code === 0) {
    const s = await session('verify', verifyP, verifyPrompt(i.task, { base: i.base, plan: planText, branch: i.branch }), false);
    usage = addUsage(usage, s.usage);
    const v = verdictOf(lastResultText(s.log));
    phaseRuns.push({ phase: 'verify', model: verifyP.model, effort: verifyP.effort, sessions: 0, code: s.code, costUsd: s.usage.costUsd, turns: s.usage.turns, reads: ['the task line', 'the plan file', 'the diff against the base'] });
    verdict = v.line;
    notes.push(`verify: ${v.line}`);
    if (s.timedOut) result = { code: null, timedOut: true };
    else if (!v.pass) result = { code: result.code, timedOut: false };
  }

  const final: UsageFacts = usage ?? { model: null, effort: null, turns: null, tokens: null, costUsd: null, costEstimated: true };
  // the run's model is the execute phase's: that is the one the quality measures compare
  const out: UsageFacts = execUsage?.model ? { ...final, model: execUsage.model } : final;
  return { run: result, usage: out, phases: phaseRuns, restarts, needsSplit, context: lastSummary, restartReasons, notes, verdict };
}

export const safeSlug = slug;
