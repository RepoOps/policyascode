import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { readAgent } from '../connect/agent-sign.js';
import { storedKey } from '../connect/credentials.js';
import { apiUrl, ENV } from '../connect/promptcompute.js';
import { cleanKey, hostProblem, withoutKey } from '../connect/safe.js';
import { claudeAdapter } from '../route/adapter.js';
import type { ModelsSection } from '../route/models.js';
import { VERSION } from '../version.js';
import { HANDOFFS_ALLOWED, isAllowed, setAllowed } from '../work/consent.js';
import { beginNote, claimSecret, claimTask, dropClaim, handOffPrompt, HandOffRefused, readNotes, readTask, RESULT_SCHEMA, saveNote, sendResult, type HandOffNote, type HandOffResult, type HandOffTask, type HubCaller } from '../work/hand-offs.js';
import { loadGate, LOAD_PATH, type LoadMarks } from '../work/load.js';
import { CHECKS_BEFORE_PR, neverRules } from '../work/prompt.js';
import { parseClaudeOutput, readRecords, RECORD_PATH } from '../work/record.js';
import { startOne, type GithubChecks, type WorkDeps, type WorkerResult, type WorkOptions } from '../work/run.js';
import { blockedNow, type WorkSettings } from '../work/section.js';
import { defaultConfirm, type Confirm } from './confirm.js';
import { repoFromRemote, type CommandOptions } from './shared.js';

export interface HandOffSeams {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** The user folder, where the yes is kept. */
  home?: string;
  /** Asks the person at the terminal. Undefined when there is none. */
  confirm?: Confirm;
  /** Whether a process is still there. */
  alive?: (pid: number) => boolean;
}

export interface HandOffsInput extends HandOffSeams {
  opts: CommandOptions & { action?: string; go?: boolean; json?: boolean; claude?: string; permissionMode?: string; noGithubChecks?: boolean };
  root: string;
  reposDir: string;
  leaseDir: string;
  work: WorkSettings & { present: boolean };
  marks: LoadMarks;
  models: ModelsSection | null;
  minutes: number;
  cap: number;
  deps: WorkDeps;
  gh: GithubChecks;
}

/** The permission modes a task from a server may run under. bypassPermissions is not one, and no flag adds it. */
const MODES = ['acceptEdits', 'auto', 'manual', 'dontAsk', 'plan'];
/** Calls refused on top of a plan worker's. A deny rule matches how a command is written, so this stops a mistake, not someone set on it. */
const DENY = ['git push --force', 'git push -f', 'git push origin main', 'git push origin HEAD:main', 'gh pr merge', 'gh secret', 'gh workflow run', 'gh auth token', 'npm publish', 'pnpm publish', 'vercel', 'railway'];
/** Names of variables the assistant does not get: with them it could answer for this machine. */
const KEPT_BACK = /^(PROMPTCOMPUTE_|PROMPTREPORTS_|POLICYASCODE_|WARP_API_KEY$)/i;

const NOT_LIVE = 'It has not been run against the live service yet.';
const alivePid = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

const plain = (s: string, max: number): string => {
  const t = s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};

const empty = (status: HandOffResult['status'], summary: string): HandOffResult => ({
  schema: RESULT_SCHEMA, status, summary: plain(summary, 8000) || 'No message.', pull_request: null, commit: null, checks: [],
  usage: { model: null, tokens_input: null, tokens_output: null, tokens_cache_read: null, tokens_cache_write: null, cost_usd: null, duration_ms: null }, session_id: null,
});

/** The assistant's last message and session id, from the JSON Claude Code prints. */
function lastWords(log: string): { text: string; session: string | null } {
  for (const l of [log.trim(), ...log.split('\n').reverse()]) {
    try {
      const v = JSON.parse(l.trim()) as { result?: unknown; session_id?: unknown };
      if (v && typeof v === 'object' && (typeof v.result === 'string' || typeof v.session_id === 'string')) {
        return { text: typeof v.result === 'string' ? v.result : '', session: typeof v.session_id === 'string' && /^[\x21-\x7e]{1,200}$/.test(v.session_id) ? v.session_id : null };
      }
    } catch { /* not its result line */ }
  }
  return { text: '', session: null };
}

const STATUS: Record<WorkerResult['outcome'], HandOffResult['status']> = {
  finished: 'done', 'stopped-at-budget': 'stopped', 'guardrail-violation': 'failed', 'needs-split': 'stopped', paused: 'stopped', 'failed-to-start': 'refused', 'lease-lost': 'refused', refused: 'refused', unusable: 'refused',
};

/**
 * `work handoffs`: tasks a PromptReports workflow hands to the assistant on this machine. Off until a person says yes at a terminal, for one clone at a
 * time. `take` claims at most one task and only with --go; without it nothing is called. The command never raises what the assistant may do: it runs in
 * its own worktree, in a permission mode that still checks, inside this machine's own limits, and it opens a pull request and stops.
 */
export async function handOffsCommand(i: HandOffsInput): Promise<number> {
  const { io } = i.opts;
  const env = i.env ?? process.env;
  const home = i.home ?? homedir();
  const action = i.opts.action ?? 'status';
  const say = (...l: string[]) => { if (!i.opts.json) l.forEach((x) => io.out(x)); };
  const fail = (m: string) => { io.err(`error: ${m}`); return 1; };
  const put = (v: object) => { if (i.opts.json) io.out(JSON.stringify({ schema: 'policyascode-handoffs/v1', ...v }, null, 2)); };
  if (!['on', 'off', 'status', 'take'].includes(action)) return fail('work handoffs takes on, off, status or take');

  const url = i.deps.git(i.root, ['remote', 'get-url', 'origin']);
  const origin = url.status === 0 ? repoFromRemote(url.stdout) : undefined;
  const repo = origin?.codeForge === 'github' ? `${origin.owner}/${origin.name}` : undefined;
  const allowed = isAllowed(i.root, home, HANDOFFS_ALLOWED);
  const dir = join(dirname(i.leaseDir), 'handoffs');

  if (action === 'off') {
    setAllowed(i.root, false, home, HANDOFFS_ALLOWED);
    put({ on: false });
    say('Hand-offs are off for this clone. No workflow task is claimed here.');
    return 0;
  }
  if (!repo) return fail('this clone has no GitHub origin, so a task cannot be matched to it');

  if (action === 'on') {
    if (allowed) { put({ on: true, repo }); say(`Hand-offs are already on for this clone of ${repo}.`); return 0; }
    say(`This lets "policyascode work handoffs take --go" claim a task from a PromptReports workflow of your organization and run Claude Code on it here, in ${i.root}, on your own sign-in and at your own cost.`,
      'The text of a task is written by the workflow and can hold words from outside your organization. Someone in the organization, or a rule it wrote, approves it first.', '');
    const yes = await (i.confirm ?? defaultConfirm)(`Run workflow tasks for ${repo} on this machine?`);
    if (yes === undefined) return fail('a person has to say yes at a terminal. An assistant or a script cannot turn this on. Run "policyascode work handoffs on" yourself.');
    if (!yes) { say('Nothing changed. Hand-offs stay off.'); return 1; }
    setAllowed(i.root, true, home, HANDOFFS_ALLOWED);
    put({ on: true, repo });
    say(`On for this clone of ${repo}. Nothing was claimed. "policyascode work handoffs off" turns it off.`);
    return 0;
  }

  let notes: HandOffNote[];
  try { notes = readNotes(dir); } catch (e) { return fail((e as Error).message); }
  const agent = readAgent(env);
  if (action === 'status') {
    const open = notes.filter((n) => n.state === 'running' || n.state === 'unsent').map((n) => ({ id: n.id, state: n.state, branch: n.branch, workflow: n.workflow, startedAt: n.startedAt }));
    put({ on: allowed, repo, agent: 'problem' in agent ? null : agent.agentId, open, done: notes.length - open.length });
    say(`Hand-offs are ${allowed ? 'on' : 'off'} for this clone of ${repo}.`, 'problem' in agent ? `No agent: ${agent.problem}.` : `Agent: ${agent.agentId}. A workflow step names it as its runner.`);
    for (const n of open) say(`  ${n.id}: ${n.state === 'running' ? `started ${n.startedAt} on ${n.branch}` : 'ended, and its result waits for the next "take --go"'}`);
    return 0;
  }

  // take
  if (!allowed) return fail('hand-offs are off for this clone. A person turns them on with "policyascode work handoffs on".');
  if ('problem' in agent) return fail(agent.problem);
  const base = apiUrl(env);
  const host = hostProblem(base, ENV.apiUrl);
  if (host) return fail(host);
  const raw = env[ENV.apiKey] || storedKey(home, base)?.key;
  if (!raw) return fail(`set ${ENV.apiKey}, or sign in with "policyascode connect"`);
  const k = cleanKey(raw, ENV.apiKey);
  if ('problem' in k) return fail(k.problem);
  const key = k.key;
  const mode = i.opts.permissionMode ?? 'auto';
  if (!MODES.includes(mode)) return fail(`a workflow task does not run with permission mode ${mode}. Use one of ${MODES.join(', ')}.`);
  const command = i.opts.claude ?? 'claude';
  if (/skip-permissions|bypass|dangerously/i.test(command)) return fail('--claude-command must not turn off permission checks for a workflow task');
  if (i.models?.assistant && i.models.assistant !== 'claude') return fail(`the models section chooses ${i.models.assistant}, and a workflow task runs Claude Code only`);

  const hub: HubCaller = { base, key, agent, now: i.deps.now, userAgent: `policyascode/${VERSION}`, ...(i.fetch ? { fetch: i.fetch } : {}) };
  const alive = i.alive ?? alivePid;
  const running = notes.find((n) => n.state === 'running' && n.pid !== i.deps.pid && alive(n.pid));
  const ceiling = i.models?.ceilings.task_usd ?? null;
  if (!i.opts.go) {
    put({ go: false, repo, agent: agent.agentId, minutes: i.minutes, usd: ceiling, permissionMode: mode });
    say(`Would ask ${base} for one task for ${repo}, as agent ${agent.agentId}, and run ${command} on it in its own worktree with permission mode ${mode}: at most ${i.minutes} minutes${ceiling === null ? ', with no cost limit of this machine' : ` and $${ceiling.toFixed(2)}`}.`, `Nothing was called. Add --go to take one. ${NOT_LIVE}`);
    return 0;
  }
  if (running) return fail(`${running.id} is running in this clone (process ${running.pid}). One task at a time.`);

  /** Sends a result. A refusal is final: the workflow no longer waits. A call that did not get through is kept for the next take. */
  const send = async (n: HandOffNote): Promise<'sent' | 'not-taken' | 'unsent'> => {
    try {
      await sendResult(hub, n.id, n.claim, n.result!);
      saveNote(dir, { ...n, state: 'sent' });
      return 'sent';
    } catch (e) {
      const over = e instanceof HandOffRefused && (e.status === 404 || e.status === 409);
      io.err(`warning: the result of ${n.id} ${over ? 'was not taken' : 'was not sent and is kept for the next take'}: ${(e as Error).message}`);
      saveNote(dir, { ...n, state: over ? 'not-taken' : 'unsent' });
      return over ? 'not-taken' : 'unsent';
    }
  };
  for (const n of notes.filter((x) => x.state === 'running' || x.state === 'unsent')) {
    // a run whose process is gone is reported as stopped and never started again: it may have pushed work
    const ended: HandOffNote = n.state === 'unsent' && n.result ? n : { ...n, result: empty('stopped', `The run stopped before it could report. Look at branch ${n.branch} on the machine that ran it.`) };
    if ((await send(ended)) === 'unsent') return 1;
  }

  // this machine's own limits come before the claim, so a task is not taken and then refused
  const now = new Date(i.deps.now());
  const records = readRecords(join(i.root, RECORD_PATH)).records;
  const held = i.work.present ? blockedNow(i.work, records, now) : null;
  const dayCap = i.models?.ceilings.day_usd ?? null;
  const spent = records.filter((r) => r.endedAt.slice(0, 10) === now.toISOString().slice(0, 10)).reduce((s, r) => s + (r.costUsd ?? 0), 0);
  const gh = i.opts.noGithubChecks ? null : i.gh;
  const open = gh ? gh.openPrCount(i.root) : 0;
  let why = held ?? (dayCap !== null && spent >= dayCap ? `today's spend of $${spent.toFixed(2)} has reached the daily ceiling of $${dayCap.toFixed(2)}` : null)
    ?? (open === null ? 'GitHub did not say how many pull requests are open' : open >= i.cap ? `${open} pull requests are open, and the cap is ${i.cap}` : null);
  if (!why && i.deps.load) {
    const { state } = await loadGate({ probe: i.deps.load, marks: i.marks, now: i.deps.now, logFile: join(i.root, LOAD_PATH), stateFile: join(dirname(i.leaseDir), 'load.json') }).check();
    if (state.holding) why = state.why;
  }
  if (why) { put({ go: true, taken: null, held: why }); say(`Nothing was claimed: ${why}.`); return 0; }

  const claim = claimSecret(dir, () => randomBytes(32).toString('hex'));
  let answer: unknown;
  try {
    answer = await claimTask(hub, claim, repo);
  } catch (e) {
    // the hub refused, so no task is held by this secret; an answer that never came keeps it
    if (e instanceof HandOffRefused) dropClaim(dir);
    return fail((e as Error).message);
  }
  if (answer === null) { dropClaim(dir); put({ go: true, taken: null }); say(`No task waits for ${repo}.`); return 0; }
  const read = readTask(answer, repo);
  if ('problem' in read) { dropClaim(dir); return fail(`${read.problem}. Nothing ran; the workflow step ends when its claim runs out.`); }
  const t = read.task;
  const branch = `worker/${t.id}`;
  const note: HandOffNote = { schema: 'policyascode-hand-off/v1', id: t.id, claim, repo, workflow: t.workflow, branch, pid: i.deps.pid, startedAt: now.toISOString(), state: 'running' };
  const first = beginNote(dir, note);
  dropClaim(dir);
  if (!first) return fail(`${t.id} was started in this clone before, so it does not start again`);
  say(`Claimed ${t.id} from workflow ${t.workflow}. Running it on ${branch}.`);

  let result: HandOffResult;
  try {
    result = await runTask(i, t, { branch, command, mode, key, keyFile: agent.keyFile, home, env, gh });
  } catch (e) {
    result = empty('failed', `The runner failed: ${withoutKey((e as Error).message, key)}`);
  }
  saveNote(dir, { ...note, state: 'unsent', result });
  const sent = await send({ ...note, result });
  put({ go: true, taken: t.id, branch, status: result.status, pull_request: result.pull_request, report: sent });
  say(`${t.id}: ${result.status}${result.pull_request ? `, ${result.pull_request}` : ''}. The result was ${sent === 'sent' ? 'sent' : sent === 'unsent' ? 'not sent yet' : 'not taken'}.`);
  return result.status === 'done' && sent === 'sent' ? 0 : 1;
}

async function runTask(i: HandOffsInput, t: HandOffTask, x: { branch: string; command: string; mode: string; key: string; keyFile: string | null; home: string; env: Record<string, string | undefined>; gh: GithubChecks | null }): Promise<HandOffResult> {
  const { deps, root } = i;
  deps.git(root, ['fetch', 'origin']);
  if (t.base) {
    // a commit of a fork is not on an origin branch, and its hooks and settings are not this repository's
    const on = deps.git(root, ['branch', '-r', '--contains', t.base, '--format=%(refname:short)']);
    if (on.status !== 0 || !on.stdout.split('\n').some((b) => b.trim().startsWith('origin/'))) return empty('refused', `The base commit ${t.base} is on no branch of origin, so nothing ran.`);
  }
  // both sides set a limit, and the smaller one holds
  const left = Math.floor((Date.parse(t.claimExpiresAt) - deps.now()) / 60_000) - 5;
  const minutes = Math.min(t.minutes, i.minutes, left);
  if (minutes < 5) return empty('refused', 'Too little of the claim was left to do the work, so nothing ran.');
  const caps = [t.usd, i.models?.ceilings.task_usd ?? null].filter((v): v is number => v !== null);
  const adapter = claudeAdapter(x.command, x.mode);
  if (caps.length) adapter.args.push('--max-budget-usd', String(Math.min(...caps)));
  const workersDir = join(i.reposDir, '_policyascode-workers');
  const childEnv = Object.fromEntries(Object.entries(x.env).filter(([n]) => !KEPT_BACK.test(n)));
  const slash = (p: string) => `//${resolve(p).replace(/\\/g, '/').replace(/^\/+/, '')}`;
  const deny = [
    ...DENY.flatMap((c) => [`Bash(${c}:*)`, `PowerShell(${c}:*)`]),
    `Read(${slash(join(x.home, '.promptcompute'))}/**)`, `Read(${slash(join(dirname(i.leaseDir), 'handoffs'))}/**)`, `Edit(${slash(join(dirname(i.leaseDir), 'handoffs'))}/**)`, `Edit(${slash(join(x.home, '.policyascode'))}/**)`,
    ...(x.keyFile ? [`Read(${slash(x.keyFile)})`] : []),
  ];
  const mark = `=== task ${randomBytes(9).toString('hex')} ===`;
  const prompt = handOffPrompt(t, { branch: x.branch, minutes, never: neverRules({}), checks: CHECKS_BEFORE_PR, mark });
  const o: WorkOptions = {
    root, reposDir: i.reposDir, workersDir, leaseDir: i.leaseDir, max: 1, allowRepos: [], only: [], cap: i.cap, budgetMinutes: minutes, claude: x.command, permissionMode: x.mode,
    today: new Date(deps.now()).toISOString().slice(0, 10), adapter, gh: x.gh,
    // one session: phases and restarts would write their own prompts, without the task's marks
    models: i.models ? { ...i.models, phases: null, context: null, lean: null, learner: null } : null,
    ...(i.opts.file ? { policyFile: i.opts.file } : {}),
  };
  const task = { ref: t.id, change: 'hand-off', num: '1', kind: 'agent' as const, done: false, text: 'a task a workflow handed off', repo: '', file: '', line: 0, launch: false };
  const started = deps.now();
  const r = await startOne(o, { task, repo: basename(root), frees: 0, rank: 0, passedOver: [] }, { ...deps, spawn: (c, a, so) => deps.spawn(c, a, { ...so, env: childEnv }) }, new Set(), { handOff: { base: t.base, prompt, deny } });
  const logFile = join(workersDir, `${basename(root)}-${t.id}.log`);
  const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const said = lastWords(log);
  const u = parseClaudeOutput(log);
  const exit0 = r.outcome !== 'finished' || /^exit 0\b/.test(r.detail ?? '');
  const status = exit0 ? STATUS[r.outcome] : 'failed';
  const detail = status === 'done' ? '' : `${r.outcome}${r.detail ? `: ${r.detail}` : ''}`;
  const out = empty(status, withoutKey([detail, said.text].filter(Boolean).join('\n\n') || 'The assistant left no message.', x.key));
  const pr = status === 'refused' ? null : (x.gh?.pullRequestFor?.(root, x.branch) ?? null);
  const from = t.base ?? deps.git(root, ['rev-parse', 'refs/remotes/origin/HEAD']).stdout.trim();
  const head = existsSync(r.path) ? deps.git(r.path, ['rev-parse', 'HEAD']).stdout.trim() : '';
  const n = (v: number | null | undefined) => (typeof v === 'number' && v >= 0 ? Math.round(v) : null);
  return {
    ...out,
    pull_request: pr && /^https:\/\/\S{1,490}$/.test(pr.url) ? pr.url : null,
    commit: /^[0-9a-f]{40}$/.test(head) && head !== from ? head : null,
    // GitHub's failures are known here; a check that is still running is not
    checks: (pr?.failedChecksFirst ?? []).slice(0, 100).map((name) => ({ name: plain(name, 200) || 'check', status: 'failed' as const })),
    usage: { model: u.model ? plain(u.model, 100) : null, tokens_input: n(u.tokens?.new), tokens_output: n(u.tokens?.output), tokens_cache_read: n(u.tokens?.cached), tokens_cache_write: n(u.tokens?.cacheWritten), cost_usd: u.costUsd !== null && u.costUsd >= 0 ? u.costUsd : null, duration_ms: n(deps.now() - started) },
    session_id: said.session,
  };
}
