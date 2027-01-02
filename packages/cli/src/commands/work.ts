import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { readHistory } from '../plan/history.js';
import { readPlan } from '../plan/tasks.js';
import { findAdapter, selectAdapter, type Adapter } from '../route/adapter.js';
import { checkModels, DEFAULT_THIN_BELOW, readModels, type ModelsSection } from '../route/models.js';
import { appendProbe, PROBE_PATH, probeAdapter, probeNote, promised, type ProbeRunner } from '../route/probe.js';
import { choosePhases, chooseRoute } from '../route/route.js';
import { computeQuality } from '../work/quality.js';
import { greenOnMain, mergedPulls, MERGED_LIMIT, openPrCount, openPrNames, pullRequestFor } from '../work/github.js';
import { openLeases } from '../work/coordination.js';
import { checkOrchestration, readOrchestration } from '../work/orchestration.js';
import { upCommand, type UpSeams } from './work-up.js';
import { AGE_BUCKETS, AUTHOR_CLASSES, flowReport, type AuthorClass } from '../work/flow.js';
import { describeSetup, FLOOR_PATH, measureFloor, readFloor, setupId, storeFloor, type ProbeRun } from '../work/floor.js';
import { computeMeasures, MEASURES } from '../work/measures.js';
import { comparePeriods, type Period } from '../work/compare.js';
import { sessionTotals } from '../work/session-record.js';
import { floorGain, leanArgs, LEAN_FLAGS } from '../work/lean.js';
import { learn as learnRoutes, overridesOf, readState, writeState } from '../work/learner.js';
import { StreamMeter } from '../work/context.js';
import { outcomeCosts } from '../work/outcomes.js';
import { loadValue } from '../work/value.js';
import { workerPrompt } from '../work/prompt.js';
import { suggest, SUGGESTIONS_SCHEMA, MIN_RUNS } from '../work/suggest.js';
import { tune, TUNING_PATH } from '../work/tuner.js';
import { readRecords, RECORD_PATH } from '../work/record.js';
import { unsafeReason } from '../work/select.js';
import { loadGate, LOAD_PATH, readMarks } from '../work/load.js';
import { workersDirOf } from '../work/workers.js';
import { probeLoad, planWork, startWorkers, type GithubChecks, type WorkDeps, type WorkOptions } from '../work/run.js';
import { parsePolicy } from '../parse/index.js';
import { analyze, noRoleNotice, readRoles } from '../roles/index.js';
import { realGithub, type RolesGithub } from '../roles/github.js';
import { blockedNow, checkFactory, checkWork, effectiveWork, readFactory, readWork, sourcesOn } from '../work/section.js';
import type { CommandOptions } from './shared.js';
import { runsRecorded } from '../ui/screens.js';
import { esc } from '../ui/terminal.js';

export interface WorkCommandOptions extends CommandOptions {
  /** plan: show what a run would start (the default). run: start it with --go. prompt: print one worker's prompt. record: list the factory record. measures: compute the measures from it. */
  sub: 'plan' | 'run' | 'up' | 'prompt' | 'record' | 'measures' | 'quality' | 'probe' | 'outcomes' | 'focus' | 'floor' | 'learn' | 'context' | 'suggest' | 'tune' | 'claims' | 'sessions' | 'warp' | 'handoffs';
  /** warp: send or sync. handoffs: on, off, status or take. */
  action?: string;
  /** warp send: the UID of the Warp factory. */
  factory?: string;
  /** context: a stream log to read the context measures from. */
  logFile?: string;
  /** floor: measure, or show, the floor of a lean worker (the trimmed setup). */
  lean?: boolean;
  /** probe: the adapter to test, and the model to test its model flag with. */
  adapterId?: string;
  model?: string;
  /** record, measures, outcomes and quality: only runs that ended in the last n days. focus: tasks added in the last n days (default 30). */
  days?: number;
  /** measures: compare the last n days with the n days before. */
  compare?: number;
  /** focus: whose added tasks count: anyone (the default), me, workers or others. */
  author?: string;
  /** floor: the models to probe, each by the name the assistant takes. Left out, the assistant's default model. */
  models?: string[];
  /** floor: run the probe. Without it, floor only shows what is stored. */
  probe?: boolean;
  workers?: number;
  repos?: string[];
  reposDir?: string;
  cap?: number;
  budgetMinutes?: number;
  go?: boolean;
  tasks?: string[];
  /** Skip the GitHub checks (open pull requests, green main). Only for a machine with no gh, and it says so. */
  noGithubChecks?: boolean;
  claude?: string;
  permissionMode?: string;
  /** Where claims live: file (this machine, the default) or git (a ref on a remote, so other machines see them). */
  lease?: 'file' | 'git';
  leaseRemote?: string;
  /** The coordination repo (owner/name or a git URL) that holds claims as git refs, so machines and repos see each other. Overrides orchestration.coordination_repo. */
  coordination?: string;
  json?: boolean;
}

/** One argument for a command line cmd.exe reads: quoted when it holds a space or a character cmd treats as its own. */
export function quoteForCmd(arg: string): string {
  if (!/[\s&|<>^()"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

const realDeps = (): WorkDeps => ({
  git: (cwd, args) => {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
    return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  },
  spawn: (command, args, o) =>
    new Promise((res) => {
      const log = createWriteStream(o.logFile, { flags: 'a' });
      const win = process.platform === 'win32';
      // through the Windows shell the arguments are joined into one line, so one with a space or a bracket is quoted
      const line = win ? args.map(quoteForCmd) : args;
      const child = nodeSpawn(command, line, { cwd: o.cwd, ...(o.env ? { env: o.env } : {}), shell: win, windowsHide: true, detached: !win, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout?.pipe(log, { end: false });
      child.stderr?.pipe(log, { end: false });
      child.stdin?.end(o.input);
      if (child.pid) o.onStart?.(child.pid);
      let timedOut = false;
      let stopped = false;
      const kill = (): void => {
        if (win && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        else if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      };
      // a watcher sees the output as it arrives and may end the session (the context limit of the models section)
      if (o.onOutput) {
        const watch = o.onOutput;
        child.stdout?.on('data', (b: Buffer) => {
          if (!stopped && watch(b.toString('utf8'))) {
            stopped = true;
            kill();
          }
        });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, o.timeoutMs);
      const asked = o.shouldStop;
      const poll = asked ? setInterval(() => {
        if (!stopped && asked()) {
          stopped = true;
          kill();
        }
      }, 1000) : null;
      child.on('close', (code) => { if (poll) clearInterval(poll); clearTimeout(timer); log.end(); res({ code, timedOut, ...(stopped ? { stopped } : {}) }); });
      child.on('error', () => { if (poll) clearInterval(poll); clearTimeout(timer); log.end(); res({ code: null, timedOut }); });
    }),
  now: () => Date.now(),
  pid: process.pid,
  load: probeLoad,
});

const ghChecks: GithubChecks = { openPrCount, openPrNames, greenOnMain, pullRequestFor, mergedPulls };

/** The folder leases live in: shared by every worktree of the plan's repo (the git common directory). */
function leaseDirOf(root: string, deps: WorkDeps): string {
  const r = deps.git(root, ['rev-parse', '--git-common-dir']);
  const common = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
  return common ? join(resolve(root, common), 'policyascode', 'leases') : join(root, '.policyascode', 'leases');
}

/**
 * Plan, start and describe workers: headless Claude sessions that each do one task from the plan in their own git worktree.
 * `work plan` (the default) only says what would start. `work run --go` starts them, each with a time budget, after printing what it
 * will do. Nothing is merged, deployed or published by it; a worker opens a pull request and stops.
 */
export async function workCommand(opts: WorkCommandOptions, deps: WorkDeps = realDeps(), gh: GithubChecks = ghChecks, rolesGh: RolesGithub = realGithub, seams: UpSeams = {}): Promise<number> {
  const io = opts.io;
  const out = (...lines: string[]) => lines.forEach((l) => io.out(l));
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const tasks = readPlan(root);
  const file = opts.file ?? 'POLICY.md';
  if (opts.sub === 'sessions') return (await import('./sessions.js')).sessionsCommand(opts, { ...(deps.processes ? { processes: deps.processes } : {}), ...(deps.load ? { load: deps.load } : {}), now: deps.now });
  if (opts.sub === 'claims') return (await import('./claims.js')).claimsCommand(opts);
  const models = readModelsFile(root, file);
  if (typeof models === 'string') {
    io.err(models);
    return 1;
  }
  if (opts.sub === 'probe') return probeCommand(opts, root, models, deps);
  if (opts.sub === 'floor') return floorCommand(opts, root, deps, models);
  if (opts.sub === 'learn') return learnCommand(opts, root, models);
  if (opts.sub === 'context') return contextCommand(opts, root, models);
  if (opts.sub === 'suggest' || opts.sub === 'tune') return tunerCommand(opts, root, deps);
  if (opts.sub === 'record' || opts.sub === 'measures' || opts.sub === 'quality' || opts.sub === 'outcomes' || opts.sub === 'focus') return readCommand(opts, root, tasks, models, gh, deps.now());
  // a repo needs no plan of its own to take a task from a workflow
  if (opts.sub === 'handoffs') return handOffs(opts, root, file, models, deps, gh, seams);
  if (tasks.length === 0) {
    io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing (done when it passes)".');
    return 1;
  }
  const askedBudget = opts.budgetMinutes ?? 40;
  if (!Number.isFinite(askedBudget) || askedBudget < 5 || askedBudget > 240) {
    io.err('error: --budget-minutes must be between 5 and 240');
    return 1;
  }
  const askedWorkers = opts.workers ?? 3;
  if (!Number.isInteger(askedWorkers) || askedWorkers < 1 || askedWorkers > 12) {
    io.err('error: --workers must be a whole number from 1 to 12');
    return 1;
  }
  if (opts.lease !== undefined && opts.lease !== 'file' && opts.lease !== 'git') {
    io.err('error: --lease is file (this machine) or git (a ref on a remote, so other machines see it)');
    return 1;
  }
  const policyFile = opts.file ?? 'POLICY.md';
  const loaded = loadSections(root, policyFile);
  if (loaded.problems.length) {
    io.err(`error: the work or factory section of ${policyFile} is not valid:`);
    for (const p of loaded.problems) io.err(`  ${p}`);
    return 1;
  }
  const eff = effectiveWork(loaded.work, { workers: opts.workers, budgetMinutes: opts.budgetMinutes, cap: opts.cap, repos: opts.repos });
  const reposDir = resolve(opts.reposDir ?? dirname(root));
  const leaseDir = leaseDirOf(root, deps);
  // the one function a claim goes through: the hosted lease when signed in, the coordination repo, a ref on the plan's remote, a file
  const coordRepo = opts.coordination ?? (loaded.orchestration.scope === 'organization' ? loaded.orchestration.coordinationRepo : null);
  const route = openLeases({
    leaseDir, git: (args) => deps.git(root, args), remote: opts.lease === 'git' ? (opts.leaseRemote ?? 'origin') : null,
    coordination: coordRepo ? { repo: coordRepo, run: deps.git } : null, hosted: seams.hosted ?? null, force: opts.lease === 'file' ? 'file' : null,
  });
  if ('error' in route) {
    io.err(`error: ${route.error}`);
    return 1;
  }
  const leases = route.store;
  const valueRead = loadValue(root, opts.file ?? 'POLICY.md');
  if (!opts.json) for (const e of valueRead.errors) io.err(`warning: ${e}`);
  const o: WorkOptions = {
    ...(valueRead.present ? { value: valueRead.value } : {}),
    root, reposDir, workersDir: join(reposDir, '_policyascode-workers'), leaseDir, leases,
    workersState: workersDirOf(leaseDir), max: eff.max, allowRepos: eff.allowRepos, only: opts.tasks ?? [], cap: eff.cap, budgetMinutes: eff.budgetMinutes, extraRisky: eff.riskyWords, policyFile,
    claude: opts.claude ?? 'claude', permissionMode: opts.permissionMode ?? 'auto', today: new Date(deps.now()).toISOString().slice(0, 10),
    gh: opts.noGithubChecks ? null : gh,
    models,
    allTasks: tasks,
  };
  // the learner's moves and its exploring need the tuner on; a person turns it off in the factory section
  if (loaded.factory.tuner !== 'off') {
    o.learned = overridesOf(readState(root));
    o.explore = Boolean(models?.learner);
  }
  const floorSetups = Object.values(readFloor(root).setups).filter((e) => !e.setup.args?.length && e.setup.command === o.claude);
  o.floorTokens = floorSetups.flatMap((e) => e.models).find((m) => m.ok && m.floorTokens !== null)?.floorTokens ?? null;
  const chosen = selectAdapter(models, { command: opts.claude, permissionMode: opts.permissionMode });
  if (chosen.error) {
    io.err(`error: ${chosen.error}`);
    return 1;
  }
  o.adapter = chosen.adapter;
  // the dispatcher reads the factory record: which repo is cheapest to clear a task in, and the open ways to raise output
  const history = readRecords(join(root, RECORD_PATH)).records;
  if (history.length) o.dispatch = { records: history, suggestions: suggest({ records: history, work: loaded.work, factory: loaded.factory, now: deps.now() }) };
  if (opts.sub === 'warp') {
    const held = loaded.work.present ? blockedNow(loaded.work, history, new Date(deps.now())) : null;
    return (await import('./work-warp.js')).warpCommand({ opts, root, o, tasks, leases, blocked: held, deps, gh: o.gh ?? null, ...(seams.warp ?? {}) });
  }
  if (opts.sub === 'up') {
    return upCommand({ opts, root, o, eff, marks: loaded.marks, work: loaded.work, factory: loaded.factory, orchestration: loaded.orchestration, models, adapter: chosen.adapter, route, deps, gh, seams });
  }
  if (opts.go && opts.sub === 'run') {
    const ok = promised(chosen.adapter, join(root, PROBE_PATH));
    if (!ok.ok) {
      io.err(`error: ${ok.reason}`);
      return 1;
    }
  }

  if (opts.sub === 'prompt') {
    const ref = opts.tasks?.[0];
    const t = ref ? tasks.find((x) => x.ref === ref) : undefined;
    if (!t) {
      io.err(`error: --task <ref> names a task in the plan, for example "${tasks[0]?.ref ?? 'wp-1 1.1'}"`);
      return 1;
    }
    io.out(workerPrompt(t, { branch: `worker/${t.ref.replace(/[^A-Za-z0-9._-]+/g, '_')}`, budgetMinutes: eff.budgetMinutes, date: o.today, policyFile }));
    return 0;
  }

  const useGh = !opts.noGithubChecks;
  const people = useGh ? rolesNotes(root, opts.file ?? 'POLICY.md', rolesGh) : [];
  const sel0 = planWork(o, tasks, useGh ? gh : null, deps);
  // working hours and the cost ceiling hold every start, so a run outside them picks nothing
  const blocked = loaded.work.present ? blockedNow(loaded.work, readRecords(join(root, RECORD_PATH)).records, new Date(deps.now())) : null;
  const sel = blocked ? { ...sel0, picks: [] } : sel0;
  const max = eff.max;
  const budgetMinutes = eff.budgetMinutes;
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-work/v1', go: Boolean(opts.go && opts.sub === 'run'), max, budgetMinutes, githubChecks: useGh, ...(loaded.work.present || loaded.factory.present ? { policy: { work: loaded.work.present, factory: loaded.factory.present, tuner: loaded.factory.tuner, sources: sourcesOn(loaded.factory), notes: eff.notes } } : {}), ...(blocked ? { blocked } : {}), roles: people, candidates: sel.candidates, assistant: { adapter: chosen.adapter.id, vendor: chosen.adapter.vendor }, picks: sel.picks.map((p) => { const r = chooseRoute(models, p.task, basename(root), chosen.adapter); return { ref: p.task.ref, repo: p.repo, frees: p.frees, ...(p.why ? { why: p.why } : {}), file: p.task.file, line: p.task.line, text: p.task.text.slice(0, 200), route: { class: r.class.key, model: r.model, effort: r.effort, source: r.source, provider: r.provider, refused: r.refused } }; }), skipped: sel.skipped }, null, 2));
    if (!(opts.go && opts.sub === 'run')) return 0;
  } else {
    out(`${sel.candidates} ready agent tasks; ${sel.picks.length} would start now (at most ${max}, one per repo and change), each with ${budgetMinutes} minutes:`);
    if (blocked) out(`BLOCKED: ${blocked}. Nothing would start now.`);
    for (const n of eff.notes) out(`NOTE: ${n}`);
    if (!useGh) out('WARNING: --no-github-checks is on, so open pull requests and green tests on main were not checked.');
    out(`Assistant: ${chosen.adapter.id} (${chosen.adapter.vendor}).`);
    for (const n of adapterNotes(chosen.adapter, models)) out(`NOTE: ${n}`);
    for (const p of sel.picks) {
      const r = chooseRoute(models, p.task, basename(root), chosen.adapter, { ...(o.learned ? { overrides: o.learned } : {}) });
      const ph = choosePhases(models, r, p.task.text, chosen.adapter);
      out(`  ${p.task.ref} [${p.repo}]  ${p.task.text.slice(0, 140)}${p.frees ? `  (frees ${p.frees})` : ''}`);
      if (p.why) out(`      why: ${p.why}`);
      out(`      class ${r.class.key}: ${r.refused ? `REFUSED, ${r.refused}` : r.model ? `model ${r.model}${r.effort ? `, effort ${r.effort}` : ''} (${r.source})` : "the assistant's own model"}`);
      if (ph) out(`      phases: ${ph.phases.map((x) => `${x.phase} ${x.model ?? 'default model'}`).join(', ')}${ph.skippedPlan ? `; plan skipped, ${ph.skippedPlan}` : ''}${ph.refused ? `; REFUSED, ${ph.refused}` : ''}`);
    }
    if (sel.picks.length === 0) out('  none: see why below');
    if (people.length) {
      out('', 'Roles:');
      for (const p of people) out(`  ${p}`);
    }
    if (sel.skipped.length) {
      out('', 'Skipped:');
      for (const s of sel.skipped.slice(0, 8)) out(`  ${String(s.count).padStart(5)}  ${s.reason}  (for example ${s.examples.join(', ')})`);
    }
  }
  if (!(opts.go && opts.sub === 'run')) {
    if (!opts.json) out('', opts.sub === 'run' ? 'This is a dry run. Add --go to start the workers.' : 'Run "policyascode work run --go" to start them. Nothing started.');
    return 0;
  }
  if (sel.picks.length === 0) return 0;
  if (deps.load) {
    const gate = loadGate({ probe: deps.load, marks: loaded.marks, now: deps.now, logFile: join(root, LOAD_PATH), stateFile: join(dirname(leaseDir), 'load.json') });
    const { state } = await gate.check();
    if (state.holding) {
      if (opts.json) io.out(JSON.stringify({ results: [], held: state.why }, null, 2));
      else if (io.screen) io.screen.print(`
  {y|!} Nothing started: ${esc(state.why)}.
    {d|New starts resume below the low mark. The reason is in ${LOAD_PATH}.}`);
      else out('', `Nothing started: ${state.why}. New starts resume below the low mark; the reason is in ${LOAD_PATH}.`);
      return 0;
    }
  }
  const kind = chosen.adapter.id === 'claude' ? `headless ${o.claude} sessions with permission mode ${o.permissionMode}` : `headless ${chosen.adapter.command} ${chosen.adapter.args.join(' ')} sessions`;
  if (!opts.json) out('', `Starting ${sel.picks.length} worker${sel.picks.length === 1 ? '' : 's'}: ${kind}, each in its own worktree under ${o.workersDir}. A worker opens a pull request and stops; it does not merge, deploy or publish. Logs are in that folder.`);
  const results = await startWorkers(o, sel.picks, deps);
  for (const r of results) {
    const where = existsSync(r.path) ? basename(r.path) : r.path;
    if (opts.json) continue;
    out(`  ${r.ref} [${r.repo}]: ${r.outcome}${r.detail ? ` (${r.detail})` : ''}${r.checkpoint ? `; checkpoint ${r.checkpoint.committed ? 'committed' : 'had nothing to save'} on ${r.branch} in ${where}` : ''}`);
  }
  if (opts.json) io.out(JSON.stringify({ results }, null, 2));
  return results.some((r) => r.outcome === 'failed-to-start' || r.outcome === 'unusable') ? 1 : 0;
}

/** What a person should know about an assistant before its workers start. */
function adapterNotes(a: Adapter, models: ModelsSection | null): string[] {
  if (a.reportsDollars !== false) return [];
  const notes: string[] = [];
  if (models && (models.ceilings.day_usd !== null || models.ceilings.task_usd !== null) && models.prices.length === 0) notes.push(`${a.id} reports no dollar cost and models.prices is empty, so the dollar ceilings do not count its runs.`);
  if (models?.context) notes.push(`${a.id} is not watched turn by turn, so the models.context limits do not end its sessions.`);
  return notes;
}

/** What `work plan` says about roles: members with no role, and a role whose holder lost access, so its items wait with the sponsor. Nothing when POLICY.md has no roles section. */
function rolesNotes(root: string, file: string, gh: RolesGithub): string[] {
  const path = join(root, file);
  if (!existsSync(path)) return [];
  const roles = readRoles(parsePolicy(readFileSync(path, 'utf8'), file).frontMatter);
  if (!roles) return [];
  const report = analyze(roles, gh.collaborators(root));
  const out: string[] = [];
  const none = noRoleNotice(report);
  if (none) out.push(none);
  for (const g of report.gaps) if (g.kind === 'lost-access' || g.kind === 'no-holder') out.push(`${g.message}. ${g.fix ?? ''}`.trim());
  return out;
}

const fmt = (v: number | null, unit: string): string => {
  if (v === null) return 'no data';
  if (unit.startsWith('share')) return `${(v * 100).toFixed(0)}%`;
  if (unit.startsWith('dollars')) return `$${v.toFixed(2)}`;
  return v.toFixed(2);
};

/** `work record` lists the factory record; `work measures` computes the measures from it. Both only read. */
function readCommand(opts: WorkCommandOptions, root: string, tasks: ReturnType<typeof readPlan>, models: ModelsSection | null, gh: GithubChecks, at: number): number {
  const io = opts.io;
  if (opts.days !== undefined && (!Number.isFinite(opts.days) || opts.days < 1)) {
    io.err('error: --days must be a whole number of 1 or more');
    return 1;
  }
  const file = join(root, RECORD_PATH);
  const { records, sessions, skipped } = readRecords(file);
  const now = Date.now();
  if (opts.sub === 'measures' && opts.compare !== undefined) return compareOut(opts, root, gh, at);
  const inDays = <T extends { endedAt: string }>(xs: T[]) => (opts.days === undefined ? xs : xs.filter((r) => Date.parse(r.endedAt) >= now - opts.days! * 86_400_000));
  if (opts.sub === 'quality') {
    const q = computeQuality(records, { now, ...(opts.days !== undefined ? { windowDays: opts.days } : {}), thinBelow: models?.thin_below ?? DEFAULT_THIN_BELOW });
    if (opts.json) {
      io.out(JSON.stringify({ schema: 'policyascode-quality/v1', file: RECORD_PATH, skippedLines: skipped, ...q }, null, 2));
      return 0;
    }
    io.out(`Quality from ${q.runs} run${q.runs === 1 ? '' : 's'} in ${RECORD_PATH}${q.windowDays ? `, last ${q.windowDays} days` : ''}${skipped ? ` (${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped)` : ''}:`);
    if (q.rows.length === 0) io.out('  No runs yet.');
    const pct = (v: number | null, n: number) => (v === null ? 'no data' : `${(v * 100).toFixed(0)}% of ${n}`);
    for (const r of q.rows) {
      io.out(`  ${r.class} on ${r.model}: ${r.runs} run${r.runs === 1 ? '' : 's'}, ${r.merged} merged${r.thin ? `  THIN, under ${q.thinBelow} runs` : ''}`);
      io.out(`      merge unchanged ${pct(r.mergeUnchanged, r.mergeUnchangedN)}; first time check pass ${pct(r.firstTimeCheckPass, r.firstTimeCheckPassN)}; rework after review ${pct(r.reworkAfterReview, r.reworkAfterReviewN)}; cost per merged task ${r.costPerMergedTask === null ? (r.creditsPerMergedTask === null ? 'no data' : `${Math.round(r.creditsPerMergedTask)} Factory credits`) : `$${r.costPerMergedTask.toFixed(2)}`}${r.estimatedCostRuns ? ` (${r.estimatedCostRuns} of ${r.costedRuns} costs estimated)` : ''}`);
    }
    return 0;
  }
  if (opts.sub === 'record') {
    const shown = inDays(records);
    const mine = inDays(sessions);
    if (opts.json) {
      io.out(JSON.stringify({ schema: 'policyascode-factory-record/v1', file: RECORD_PATH, skippedLines: skipped, records: shown, sessions: mine }, null, 2));
      return 0;
    }
    if (io.screen && shown.length) {
      const ended = (...o: string[]) => shown.filter((r) => o.includes(r.outcome)).length;
      io.screen.print(runsRecorded(shown, ended('open'), ended('merged'), ended('failed', 'abandoned', 'stopped-at-budget'), opts.days));
      return 0;
    }
    if (shown.length === 0) {
      io.out(`No runs in ${RECORD_PATH} yet. "work run --go" writes one line for each worker run.`);
    } else {
      io.out(`${shown.length} run${shown.length === 1 ? '' : 's'} in ${RECORD_PATH}${skipped ? ` (${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped)` : ''}:`);
      for (const r of shown.slice(-20)) {
        const cost = r.costUsd === null ? (r.factoryCredits === undefined ? 'cost not reported' : `${r.factoryCredits} Factory credits`) : `$${r.costUsd.toFixed(2)} ${r.vendor}`;
        io.out(`  ${r.endedAt.slice(0, 16).replace('T', ' ')}  ${r.taskRef} [${r.repo}]  ${r.outcome}${r.pullRequest ? `  #${r.pullRequest.number}` : ''}  ${r.model ?? 'model unknown'}  ${cost}`);
      }
      if (shown.length > 20) io.out(`  ... and ${shown.length - 20} earlier; --json prints them all`);
    }
    if (mine.length) {
      const t = sessionTotals(mine);
      io.out(`Sessions, not counted in the worker measures: ${t.interactive} interactive and ${t.agents} agent, ${t.withTask} with a plan task, ${t.tokens.toLocaleString('en-US')} tokens, ${t.costUsd === null ? 'no cost reported' : `$${t.costUsd.toFixed(2)}`}.`);
      const last = [...mine].sort((a, b) => a.endedAt.localeCompare(b.endedAt)).slice(-20);
      for (const s of last) {
        io.out(`  ${s.endedAt.slice(0, 16).replace('T', ' ')}  ${s.kind}/${s.assistant} [${s.repo}]  ${s.result}${s.pullRequests.map((p) => ` #${p.number}`).join('')}  ${s.taskRefs.join(', ') || 'no task id'}  ${s.model ?? 'model unknown'}  ${s.costUsd === null ? '' : `$${s.costUsd.toFixed(2)}`}`.trimEnd());
      }
      if (mine.length > 20) io.out(`  ... and ${mine.length - 20} earlier; --json prints them all`);
    }
    return 0;
  }
  if (opts.sub === 'outcomes') return outcomesOut(opts, records, tasks, now, skipped);
  if (opts.sub === 'focus') return focusOut(opts, root, records, tasks, now);
  const open = tasks.filter((t) => !t.done);
  const plan = { open: open.length, takeable: open.filter((t) => t.kind === 'agent' && unsafeReason(t) === null).length };
  const history = opts.days !== undefined ? readHistory(root, opts.days) : null;
  const m = computeMeasures(records, { now, ...(opts.days !== undefined ? { windowDays: opts.days } : {}), plan, tasks, history, sessions });
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-measures/v1', file: RECORD_PATH, skippedLines: skipped, definitions: MEASURES, ...m }, null, 2));
    return 0;
  }
  io.out(`Measures from ${m.runs} run${m.runs === 1 ? '' : 's'} in ${RECORD_PATH}${m.windowDays ? `, last ${m.windowDays} days` : ''}${skipped ? ` (${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped)` : ''}:`);
  for (const d of MEASURES) {
    const v = m.values.find((x) => x.id === d.id)!;
    io.out(`  ${d.name}: ${fmt(v.value, d.unit)}  (${v.n} ${d.id === 'worker-takeable-share' ? 'open tasks' : d.id === 'finished-name-outcome-share' ? 'finished tasks' : d.id === 'runs-with-task-share' ? 'runs and sessions' : 'runs'}; ${d.unit})`);
  }
  if (m.costEstimatedRuns) io.out(`${m.costEstimatedRuns} run${m.costEstimatedRuns === 1 ? '' : 's'} reported no cost and ${m.costEstimatedRuns === 1 ? 'is' : 'are'} left out of the cost measures.`);
  if (sessions.length) io.out(`${sessions.length} interactive and agent session lines in the record count only in the share that names a plan task. "work record" lists them.`);
  return 0;
}

/** `work measures --compare <days>`: pull requests merged and tasks closed against the period before, and how long they took. */
function compareOut(opts: WorkCommandOptions, root: string, gh: GithubChecks, now: number): number {
  const io = opts.io;
  const d = opts.compare!;
  if (!Number.isInteger(d) || d < 1 || d > 365) {
    io.err('error: --compare is a whole number of days from 1 to 365');
    return 1;
  }
  // a month more than the two periods, so a task closed in them usually has the commit that added it
  const history = readHistory(root, 2 * d + 30);
  const notes: string[] = [];
  let pulls: Parameters<typeof comparePeriods>[0]['pulls'] = null;
  if (!opts.noGithubChecks && gh.mergedPulls) {
    const since = new Date(now - 2 * d * 86_400_000).toISOString().slice(0, 10);
    const reposDir = resolve(opts.reposDir ?? dirname(root));
    const dirs = opts.repos?.length ? opts.repos.map((r) => ({ repo: r, dir: join(reposDir, r) })) : [{ repo: basename(root), dir: root }];
    const all: NonNullable<Parameters<typeof comparePeriods>[0]['pulls']>[number][] = [];
    let read = 0;
    for (const { repo, dir } of dirs) {
      const rows = gh.mergedPulls(dir, since);
      if (!rows) {
        notes.push(`the pull requests of ${repo} could not be read with gh`);
        continue;
      }
      read++;
      if (rows.length >= MERGED_LIMIT) notes.push(`${repo} returned ${MERGED_LIMIT} pull requests, the most one read asks for, so the older period may be short`);
      all.push(...rows.map((r) => ({ ...r, repo })));
    }
    if (read) pulls = all;
  }
  if (!history) notes.push('the plan history could not be read (no git, or a shallow clone)');
  const c = comparePeriods({ days: d, now, history, pulls });
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-compare/v1', notes, ...c }, null, 2));
    return 0;
  }
  const num = (v: number | null | undefined, unit: string) => (v === null || v === undefined ? 'no data' : `${v.toFixed(1)} ${unit}`);
  const line = (name: string, p: Period) => {
    io.out(`  ${name} (${p.from.slice(0, 10)} to ${p.to.slice(0, 10)})`);
    io.out(`    pull requests merged: ${p.pulls?.merged ?? 'no data'}; opened to merged: median ${num(p.pulls?.medianHours, 'hours')}, mean ${num(p.pulls?.meanHours, 'hours')}`);
    io.out(`    tasks closed: ${p.tasks?.closed ?? 'no data'}; added to ticked: median ${num(p.tasks?.medianDays, 'days')}, mean ${num(p.tasks?.meanDays, 'days')}${p.tasks ? ` (${p.tasks.timed} with a known add)` : ''}`);
  };
  io.out(`The last ${d} days against the ${d} before:`);
  line('now', c.current);
  line('before', c.previous);
  for (const n of notes) io.out(`note: ${n}`);
  io.out('--json lists each pull request and task with its time.');
  return 0;
}

/** Reads the work and factory sections of the policy file. A file that is missing or cannot be parsed has neither section, and `validate` is the place that says why. */
async function handOffs(opts: WorkCommandOptions, root: string, file: string, models: ModelsSection | null, deps: WorkDeps, gh: GithubChecks, seams: UpSeams): Promise<number> {
  const loaded = loadSections(root, file);
  if (loaded.problems.length) {
    opts.io.err(`error: the work or factory section of ${file} is not valid:\n  ${loaded.problems.join('\n  ')}`);
    return 1;
  }
  const eff = effectiveWork(loaded.work, { workers: 1, budgetMinutes: opts.budgetMinutes, cap: opts.cap });
  if (!Number.isFinite(eff.budgetMinutes) || eff.budgetMinutes < 5 || eff.budgetMinutes > 240) {
    opts.io.err('error: --budget-minutes must be between 5 and 240');
    return 1;
  }
  return (await import('./work-handoffs.js')).handOffsCommand({ opts, root, reposDir: resolve(opts.reposDir ?? dirname(root)), leaseDir: leaseDirOf(root, deps), work: loaded.work, marks: loaded.marks, models, minutes: eff.budgetMinutes, cap: eff.cap, deps, gh, ...(seams.handOffs ?? {}) });
}

function loadSections(root: string, file: string): { work: ReturnType<typeof readWork>; factory: ReturnType<typeof readFactory>; orchestration: ReturnType<typeof readOrchestration>; marks: ReturnType<typeof readMarks>; problems: string[] } {
  const path = join(root, file);
  let fm: Record<string, unknown> = {};
  try {
    if (existsSync(path)) fm = parsePolicy(readFileSync(path, 'utf8'), file).frontMatter;
  } catch {
    fm = {};
  }
  const problems = [...(fm.work !== undefined ? checkWork(fm.work) : []), ...(fm.factory !== undefined ? checkFactory(fm.factory, 'factory', fm.work) : []), ...(fm.orchestration !== undefined ? checkOrchestration(fm.orchestration) : [])];
  return { work: readWork(fm), factory: readFactory(fm), orchestration: readOrchestration(fm), marks: readMarks(fm), problems };
}

const days = (v: number | null): string => (v === null ? 'no data' : `${v.toFixed(1)} days`);
const pct = (v: number | null): string => (v === null ? 'no data' : `${(v * 100).toFixed(0)}%`);

/** `work outcomes`: the cost of each outcome the plan or the record names, for software and knowledge outcomes alike. */
function outcomesOut(opts: WorkCommandOptions, records: ReturnType<typeof readRecords>['records'], tasks: ReturnType<typeof readPlan>, now: number, skipped: number): number {
  const io = opts.io;
  const shown = opts.days === undefined ? records : records.filter((r) => Date.parse(r.endedAt) >= now - opts.days! * 86_400_000);
  const rep = outcomeCosts(shown, tasks);
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-outcomes/v1', file: RECORD_PATH, skippedLines: skipped, ...rep }, null, 2));
    return 0;
  }
  if (rep.outcomes.length === 0) {
    io.out('No task names an outcome yet. Add "(outcome: name)" to a task line, or "(knowledge outcome: name)" for a doc, a decision record or a research note.');
    return 0;
  }
  io.out(`${rep.outcomes.length} outcome${rep.outcomes.length === 1 ? '' : 's'}${opts.days ? `, runs from the last ${opts.days} days` : ''}:`);
  for (const o of rep.outcomes) {
    const cost = o.costUsd === null ? (o.runs ? 'no cost reported' : 'no runs yet') : `$${o.costUsd.toFixed(2)} over ${o.costedRuns} of ${o.runs} run${o.runs === 1 ? '' : 's'}`;
    io.out(`  ${o.outcome} [${o.kind}]  ${cost}; ${o.tasksDone} of ${o.tasks.length} task${o.tasks.length === 1 ? '' : 's'} done${o.reached ? ', reached' : ''}`);
  }
  for (const k of ['software', 'knowledge'] as const) {
    const p = rep.perKind[k];
    io.out(`  ${k}: ${p.meanUsd === null ? 'no outcome has a reported cost yet' : `$${p.meanUsd.toFixed(2)} per outcome across ${p.outcomes}`}`);
  }
  if (rep.runsWithoutOutcome) io.out(`${rep.runsWithoutOutcome} run${rep.runsWithoutOutcome === 1 ? '' : 's'} on tasks that name no outcome are left out.`);
  return 0;
}

/** `work focus`: are the workers on the right work, and how long do tasks take, from the plan history and the record. */
function focusOut(opts: WorkCommandOptions, root: string, records: ReturnType<typeof readRecords>['records'], tasks: ReturnType<typeof readPlan>, now: number): number {
  const io = opts.io;
  const author = (opts.author ?? 'anyone') as AuthorClass;
  if (!AUTHOR_CLASSES.includes(author)) {
    io.err(`error: --author is ${AUTHOR_CLASSES.join(', ')}`);
    return 1;
  }
  const windowDays = opts.days ?? 30;
  const history = readHistory(root, windowDays);
  const me = spawnSync('git', ['-C', root, 'config', 'user.name'], { encoding: 'utf8', windowsHide: true }).stdout?.trim() || undefined;
  const rep = flowReport({ tasks, history, records, windowDays, now, author, ...(me ? { me } : {}) });
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-focus/v1', ...rep }, null, 2));
    return 0;
  }
  io.out(`Focus and flow, tasks added in the last ${windowDays} days${author === 'anyone' ? '' : ` by ${author}`}:`);
  if (!rep.historyRead) io.out('  The plan history could not be read (no git, or a shallow clone), so the figures about added and finished tasks have no data.');
  for (const [name, f] of [['all', rep.all], ...Object.entries(rep.byKind)] as const) {
    io.out(`  ${name}: added ${f.added}, finished ${f.finished} (${pct(f.finishedShare)}), median ${days(f.medianDays)}, 90th percentile ${days(f.p90Days)}, open ${f.open}, removed ${f.removed}`);
  }
  io.out(`  Open tasks by age: ${AGE_BUCKETS.map((b) => `${b} ${rep.all.openByAge[b]}`).join('; ')}`);
  io.out(`  Worker hours on the top 20 of the list: ${pct(rep.focus.topHoursShare)} (${rep.focus.topHoursRuns} runs${rep.focus.runsWithoutRank ? `, ${rep.focus.runsWithoutRank} with no rank left out` : ''})`);
  io.out(`  Best tasks a worker could take that were finished: ${pct(rep.focus.bestFinishedShare)} (${rep.focus.bestRuns} runs)`);
  io.out(`  Finished tasks that name an outcome: ${pct(rep.focus.outcomeNamedShare)} (${rep.focus.finishedInWindow} finished)`);
  for (const p of rep.focus.passedOver.slice(0, 10)) io.out(`  Passed over for ${p.taken}: ${p.ref} (rank ${p.rank}): ${p.reason}`);
  if (rep.plans.length) {
    io.out('  Plans with a task finished:');
    for (const p of rep.plans) io.out(`    ${p.plan}: finished ${p.finished}, added ${p.added}, open ${p.open}, cleared ${p.cleared} others, ${p.costUsd === null ? 'cost not reported' : `$${p.costUsd.toFixed(2)}`}, outcome ${p.outcomes.join(', ') || 'none named'}`);
  }
  if (rep.noEffectPlans.length) io.out(`  Cleared nothing and name no outcome: ${rep.noEffectPlans.join(', ')}`);
  return 0;
}

/** `work floor`: the tokens a session uses before its task, from a one word probe run. The probe runs only with --probe. */
async function floorCommand(opts: WorkCommandOptions, root: string, deps: WorkDeps, models: ModelsSection | null): Promise<number> {
  const io = opts.io;
  const claude = opts.claude ?? 'claude';
  const mode = opts.permissionMode ?? 'auto';
  const flags = opts.lean ? leanArgs(models?.lean ?? { enabled: true }) : [];
  const setup = describeSetup(root, claude, mode, flags);
  const id = setupId(setup);
  if (opts.probe) {
    const models = opts.models?.length ? opts.models : [null];
    const dir = mkdtempSync(join(tmpdir(), 'policyascode-floor-'));
    let n = 0;
    const run: ProbeRun = async ({ model, prompt }) => {
      const logFile = join(dir, `probe-${n++}.log`);
      const args = ['-p', '--output-format', 'json', '--permission-mode', mode, ...(model ? ['--model', model] : []), ...flags];
      const r = await deps.spawn(claude, args, { cwd: root, timeoutMs: 5 * 60_000, input: prompt, logFile });
      let output = '';
      try {
        output = readFileSync(logFile, 'utf8');
      } catch {
        /* no output */
      }
      return { code: r.timedOut ? null : r.code, output };
    };
    io.out(`Probing the floor: one word to ${models.length} model${models.length === 1 ? '' : 's'}, each a real ${claude} call that costs a little.`);
    const entry = await measureFloor(setup, models, run, deps.now());
    const stored = storeFloor(root, entry);
    rmSync(dir, { recursive: true, force: true });
    io.out(`Stored in ${FLOOR_PATH} for setup ${id}.`);
    if (opts.json) io.out(JSON.stringify({ schema: 'policyascode-floor-run/v1', file: FLOOR_PATH, entry: stored.setups[id] }, null, 2));
    else for (const m of entry.models) io.out(`  ${m.asked ?? 'default model'}: ${m.ok ? `${m.floorTokens} tokens before work (${m.tokens!.cacheWritten} written to cache, ${m.tokens!.cached} read), ${m.costUsd === null ? 'cost not reported' : `$${m.costUsd.toFixed(4)}`}` : `failed: ${m.error}`}`);
    return entry.models.some((m) => !m.ok) ? 1 : 0;
  }
  const file = readFloor(root);
  const mine = file.setups[id];
  const others = Object.keys(file.setups).filter((k) => k !== id);
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-floor/v1', file: FLOOR_PATH, setupId: id, setup, measured: mine ?? null, otherSetups: others }, null, 2));
    return 0;
  }
  if (!mine) {
    io.out(`The floor has not been measured for this setup (${id}).${others.length ? ` ${others.length} other setup${others.length === 1 ? ' was' : 's were'} measured; a change to the instruction files, the settings or the command is a new setup.` : ''}`);
    io.out('Run "policyascode work floor --probe" to measure it. It sends one word to the assistant and costs a few cents.');
    return 0;
  }
  io.out(`Floor for ${opts.lean ? 'the lean ' : ''}setup ${id}, measured ${mine.measuredAt.slice(0, 16).replace('T', ' ')} with the word "${mine.prompt}":`);
  for (const m of mine.models) io.out(`  ${m.asked ?? 'default model'}: ${m.ok ? `${m.floorTokens} tokens before work, ${m.costUsd === null ? 'cost not reported' : `$${m.costUsd.toFixed(4)}`}` : `failed: ${m.error}`}`);
  // the lean floor against the default floor, on the same model: what trimming saved
  if (opts.lean) {
    const plain = file.setups[setupId(describeSetup(root, claude, mode))];
    for (const m of mine.models.filter((x) => x.ok)) {
      const g = floorGain(plain?.models.find((x) => x.ok && x.asked === m.asked)?.floorTokens ?? null, m.floorTokens);
      io.out(g ? `  ${m.asked ?? 'default model'}: ${g.leanTokens} against ${g.defaultTokens} for the assistant's own setup, ${g.savedTokens} fewer (${(g.savedShare * 100).toFixed(0)}%)` : `  ${m.asked ?? 'default model'}: the assistant's own setup has not been measured on this model, so there is nothing to compare with. Run "work floor --probe" first.`);
    }
    io.out(`Flags used: ${flags.join(' ')}`);
  }
  return 0;
}

/** The models section of POLICY.md: null when the file or section is missing, or a string with the problems when it is wrong. */
function readModelsFile(root: string, file: string): ModelsSection | null | string {
  const path = join(root, file);
  if (!existsSync(path)) return null;
  let fm: Record<string, unknown>;
  try {
    fm = parsePolicy(readFileSync(path, 'utf8'), file).frontMatter;
  } catch {
    return null;
  }
  if (fm.models === undefined) return null;
  const problems = checkModels(fm.models);
  if (problems.length) return `error: the models section of ${file} has problems:\n  ${problems.join('\n  ')}`;
  return readModels(fm) ?? null;
}

/** `work probe <adapter>`: tests an assistant before its adapter is used. It starts the assistant twice, so it asks for --go. */
async function probeCommand(opts: WorkCommandOptions, root: string, models: ModelsSection | null, deps: WorkDeps): Promise<number> {
  const io = opts.io;
  const id = opts.adapterId;
  if (!id) {
    io.err('error: name the adapter to test: policyascode work probe <adapter> [--model <model>] --go');
    return 1;
  }
  const adapter = findAdapter(models, id, { command: opts.claude, permissionMode: opts.permissionMode });
  if (!adapter) {
    io.err(`error: no adapter "${id}"; declared: claude, droid${models?.adapters.length ? `, ${models.adapters.map((a) => a.id).join(', ')}` : ''}`);
    return 1;
  }
  if (!opts.go) {
    io.out(`Dry run. "${id}" would be started ${opts.model && adapter.modelFlag ? 'twice' : 'once'} with the one word prompt, and its output read for headless use, the model flag, usage and cost. Each start spends a little. Add --go to run it.`);
    return 0;
  }
  const run: ProbeRunner = async (inv, input) => {
    const dir = mkdtempSync(join(tmpdir(), 'policyascode-probe-'));
    const logFile = join(dir, 'out.log');
    try {
      writeFileSync(logFile, '');
      const r = await deps.spawn(inv.command, inv.args, { cwd: dir, timeoutMs: 120_000, input, logFile });
      return { code: r.code, timedOut: r.timedOut, output: readFileSync(logFile, 'utf8') };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const result = await probeAdapter(adapter, { run, date: new Date(deps.now()).toISOString().slice(0, 10), model: opts.model ?? null });
  appendProbe(join(root, PROBE_PATH), result);
  if (opts.json) io.out(JSON.stringify(result, null, 2));
  else {
    io.out(probeNote(result));
    io.out(`Recorded in ${PROBE_PATH}. Paste the line above into the plan as the dated note.`);
  }
  return result.passed ? 0 : 1;
}

/** `work learn`: for each task class, the model the record says to use, and what the tuner may do about it. It writes only when the tuner is on apply. */
function learnCommand(opts: WorkCommandOptions, root: string, models: ModelsSection | null): number {
  const io = opts.io;
  const loaded = loadSections(root, opts.file ?? 'POLICY.md');
  if (loaded.problems.length) {
    io.err('error: the work or factory section is not valid:');
    for (const p of loaded.problems) io.err(`  ${p}`);
    return 1;
  }
  if (!models) {
    io.err('error: POLICY.md has no models section, so there is no routing table to learn from.');
    return 1;
  }
  const { records, skipped } = readRecords(join(root, RECORD_PATH));
  const chosen = selectAdapter(models, { command: opts.claude, permissionMode: opts.permissionMode });
  const state0 = readState(root);
  const { report, state } = learnRoutes({ records, models, factory: loaded.factory, state: state0, vendor: chosen.adapter.vendor, providerFor: chosen.adapter.providerFor, nowMs: Date.now() });
  if (report.changed && loaded.factory.tuner === 'apply') writeState(root, state);
  else if (state.proposals.length !== state0.proposals.length && loaded.factory.tuner !== 'off') writeState(root, state);
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-learner-report/v1', file: RECORD_PATH, skippedLines: skipped, ...report, overrides: overridesOf(state) }, null, 2));
    return 0;
  }
  io.out(`Model learner, tuner ${report.mode}, tolerance ${report.tolerancePoints} points, from ${records.length} run${records.length === 1 ? '' : 's'}${skipped ? ` (${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped)` : ''}:`);
  if (report.mode === 'off') io.out('  The tuner is off, so nothing is suggested or changed and no model is explored.');
  if (report.classes.length === 0) io.out('  No class has runs yet.');
  for (const c of report.classes) io.out(`  ${c.class} (${c.current ?? "the assistant's own model"}): ${c.verdict.toUpperCase()}${c.to ? ` ${c.to}` : ''}. ${c.reason}${c.decision && c.decision.action !== 'refused' && c.verdict !== 'keep' && c.verdict !== 'kept' ? ` [${c.decision.action}]` : ''}`);
  if (report.sameMoney.length) io.out('The strong model against the cheaper ones, low risk classes, for the same money:');
  for (const c of report.sameMoney) io.out(`  ${c.class}: ${c.pick ? `PICK ${c.pick}` : 'NEITHER'}. ${c.reason}.`);
  if (report.mode === 'suggest' && report.classes.some((c) => c.verdict === 'switch' || c.verdict === 'revert')) io.out('Nothing was changed: set factory.tuner to apply in POLICY.md to let the learner move a class inside these bounds.');
  return 0;
}

/** `work context <log>`: the context measures of one run, read from its stream log. */
function contextCommand(opts: WorkCommandOptions, root: string, models: ModelsSection | null): number {
  const io = opts.io;
  if (!opts.logFile) {
    io.out("The lean flags (confirmed from the assistant's own help):");
    for (const f of LEAN_FLAGS) io.out(`  ${f.flag}${f.takes ? ` <${f.takes}>` : ''}: ${f.effect}. Source: ${f.source}, confirmed ${f.confirmed}`);
    io.err('error: work context takes the stream log of a run, for example "work context ../_policyascode-workers/repo-ref.execute-1.log" (the log of a run started with a models.context section)');
    return 1;
  }
  const path = resolve(opts.cwd, opts.logFile);
  if (!existsSync(path)) {
    io.err(`error: ${opts.logFile} does not exist`);
    return 1;
  }
  const meter = StreamMeter.of(readFileSync(path, 'utf8'));
  const floor = readFloor(root);
  const stored = Object.values(floor.setups).flatMap((e) => e.models).find((m) => m.ok && m.floorTokens !== null)?.floorTokens ?? null;
  const m = meter.measures({ prices: models?.prices ?? [], floorTokens: stored });
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-context/v1', file: opts.logFile, ...m }, null, 2));
    return 0;
  }
  const pct = (v: number | null) => (v === null ? 'no data' : `${(v * 100).toFixed(0)}%`);
  io.out(`Context of ${opts.logFile}: ${m.turns} turn${m.turns === 1 ? '' : 's'}, peak ${m.peakContextTokens} tokens, last ${m.lastContextTokens}.`);
  if (m.turns === 0) {
    io.out('  The log holds no assistant turns. Run the assistant with --output-format stream-json --verbose, which a worker does when models.context is set.');
    return 0;
  }
  io.out(`  Cache hit rate ${pct(m.cacheHitRate)}; fixed floor ${m.floorTokens ?? 'unknown'} tokens${stored !== null ? ' (from the measured floor file)' : ' (the first turn)'}; cost per turn ${m.costPerTurn === null ? 'no price for the model' : `$${m.costPerTurn.toFixed(4)}`}.`);
  io.out(`  Tokens never used again: ${pct(m.unusedShare)} of ${m.carriedTokens} carried (${m.unusedTokens}). Counts file reads only, so it is a floor; tool sizes are estimated at one token per four characters.`);
  for (const c of m.contributors.slice(0, 8)) io.out(`  ${String(c.tokens).padStart(7)}  ${c.kind}: ${c.label}`);
  for (const r of m.repeatedReads.slice(0, 5)) io.out(`  read ${r.count} times: ${r.path} (${r.wastedTokens} tokens in the copies after the first)`);
  return 0;
}

/** `work suggest` lists the ways to raise output the factory record supports; `work tune` is one tick of the tuner. Neither starts a worker. */
function tunerCommand(opts: WorkCommandOptions, root: string, deps: WorkDeps): number {
  const io = opts.io;
  const file = opts.file ?? 'POLICY.md';
  const loaded = loadSections(root, file);
  if (loaded.problems.length) {
    io.err(`error: the work or factory section of ${file} is not valid:`);
    for (const p of loaded.problems) io.err(`  ${p}`);
    return 1;
  }
  if (opts.sub === 'tune') {
    const r = tune({ root, file, now: deps.now() });
    if (opts.json) {
      io.out(JSON.stringify({ schema: 'policyascode-tuning-run/v1', file: TUNING_PATH, ...r }, null, 2));
      return r.status === 'invalid' ? 1 : 0;
    }
    io.out(`Tuner ${r.mode}: ${r.status}. ${r.note}`);
    for (const l of r.lines) io.out(`  ${l.step}: ${l.change}${l.note ? `  (${l.note})` : ''}`);
    if (r.lines.length) io.out(`Written to ${TUNING_PATH}.`);
    return r.status === 'invalid' ? 1 : 0;
  }
  const { records } = readRecords(join(root, RECORD_PATH));
  const windowDays = opts.days ?? loaded.factory.windowDays;
  const list = suggest({ records, work: loaded.work, factory: loaded.factory, windowDays, now: deps.now() });
  if (opts.json) {
    io.out(JSON.stringify({ schema: SUGGESTIONS_SCHEMA, file: RECORD_PATH, windowDays, runs: records.length, tuner: loaded.factory.tuner, suggestions: list }, null, 2));
    return 0;
  }
  if (list.length === 0) {
    io.out(`No way to raise output is supported by the record yet (${records.length} run${records.length === 1 ? '' : 's'}; it needs ${MIN_RUNS} in the last ${windowDays} days, and a figure that points somewhere).`);
    return 0;
  }
  io.out(`${list.length} way${list.length === 1 ? '' : 's'} to raise output, largest expected gain first (tuner ${loaded.factory.tuner}):`);
  for (const s of list) {
    const b = s.bound.person ? `a person decides it (${s.bound.person.why})` : `inside ${s.bound.min} to ${s.bound.max} (${s.bound.source})`;
    io.out(`  ${s.id}: ${s.setting} from ${s.change.from} to ${s.change.to}${s.also.map((a) => `, ${a.setting} from ${a.from} to ${a.to}`).join('')}; moves ${s.measure}; ${b}`);
    io.out(`      ${s.because}`);
    io.out(`      judged: ${s.judge.rule}, after ${s.judge.windowDays} days and at least ${s.judge.minRuns} runs`);
  }
  return 0;
}
