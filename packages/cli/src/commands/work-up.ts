import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readPlan, type PlanTask } from '../plan/tasks.js';
import { PROBE_PATH, promised } from '../route/probe.js';
import type { ModelsSection } from '../route/models.js';
import type { Adapter } from '../route/adapter.js';
import { HARD_LIMITS } from '../work/limits.js';
import type { HostedClient } from '../work/lease-store.js';
import type { LeaseRoute } from '../work/coordination.js';
import { measureWorkers, readMachine, type MachineSnapshot, type OrchestrationSettings } from '../work/orchestration.js';
import { runPool, type PoolEvent } from '../work/pool.js';
import { readRecords, RECORD_PATH } from '../work/record.js';
import { planWork, spentOn, startOne, type GithubChecks, type WorkDeps, type WorkerResult, type WorkOptions } from '../work/run.js';
import { blockedNow, type Effective, type FactorySettings, type WorkSettings } from '../work/section.js';
import { loadGate, LOAD_PATH, type LoadMarks } from '../work/load.js';
import { listWorkers, removeWorker, writeWorker, workersDirOf } from '../work/workers.js';
import type { Pick } from '../work/select.js';
import type { PoolLoad } from '../work/pool.js';
import type { CommandOptions } from './shared.js';

/** What a test hands in so `work up` reads no real machine and calls no real `gh`. */
export interface UpSeams {
  /** `work warp`: the environment and the fetch, so a test sends nothing. */
  warp?: { env?: Record<string, string | undefined>; fetch?: import('../work/warp.js').WarpFetch };
  /** `work handoffs`: the environment, the fetch, the user folder and the question, so a test asks nobody and sends nothing. */
  handOffs?: import('./work-handoffs.js').HandOffSeams;
  machine?: () => MachineSnapshot;
  /** True when `gh` is signed in, false when it is not, null when it is missing. */
  ghSignedIn?: () => boolean | null;
  /** The hosted lease, when signed in. Handed to openLeases by the caller that holds the RepoOps connection. */
  hosted?: HostedClient | null;
  /** The most workers one run starts in all. Left out, the package limit. */
  maxStarts?: number;
  /** The clock wait of the load gate, and how often it looks. */
  wait?: PoolLoad['wait'];
  tickMs?: number;
  stepMs?: number;
  maxWaitMs?: number;
}

export interface UpInput {
  opts: CommandOptions & { go?: boolean | undefined; json?: boolean | undefined; noGithubChecks?: boolean | undefined; claude?: string | undefined; permissionMode?: string | undefined };
  root: string;
  o: WorkOptions;
  eff: Effective;
  work: WorkSettings & { present: boolean };
  factory: FactorySettings & { present: boolean };
  orchestration: OrchestrationSettings;
  models: ModelsSection | null;
  adapter: Adapter;
  route: LeaseRoute;
  deps: WorkDeps;
  gh: GithubChecks;
  seams: UpSeams;
  /** The load marks of the work section, over the defaults. */
  marks: LoadMarks;
}

const realWait: PoolLoad['wait'] = (ms) => {
  let timer: NodeJS.Timeout;
  const done = new Promise<void>((r) => {
    timer = setTimeout(r, ms);
  });
  return { done, cancel: () => clearTimeout(timer) };
};

/** True when a process with this id exists. Signal 0 only asks. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const slug = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, '_');

/** The folders under `dir` that hold a git clone, by name. */
export function findClones(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.')) continue;
    if (existsSync(join(dir, e.name, '.git'))) out.push(e.name);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

const realGhSignedIn = (): boolean | null => {
  const r = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (r.error) return null;
  return r.status === 0;
};

/**
 * `policyascode work up`: orchestration on this machine as one command. It finds the clones, sets the lease folder, checks `gh`,
 * reads the machine's cores and memory and picks a worker count under a ceiling a person can lower, then runs a pool that starts a new
 * worker each time one ends and stops at the cost ceiling or the end of working hours (PromptReports wp-201 29.6).
 *
 * It starts workers when `--go` is given or the file's orchestration section says level orchestration (that choice is the person's
 * yes). Otherwise it prints what it would do and starts nothing.
 */
export async function upCommand(i: UpInput): Promise<number> {
  const { io } = i.opts;
  const out = (...lines: string[]) => lines.forEach((l) => io.out(l));
  const { o, deps, eff } = i;
  const useGh = !i.opts.noGithubChecks;
  const machine = i.seams.machine ?? readMachine;
  const signed = (i.seams.ghSignedIn ?? realGhSignedIn)();

  const clones = findClones(o.reposDir);
  const base = basename(o.root);
  const names = [...new Set([base, ...clones])];
  if (o.leases?.mode === 'file') mkdirSync(o.leaseDir, { recursive: true });

  // the ceiling: the package limit, the work section, the factory range, the orchestration section and a flag, whichever is lowest
  const limits: [string, number][] = [
    [`the package limit`, HARD_LIMITS.maxWorkers],
    [i.work.present ? 'the work section and the batch size' : 'the default of 3 for a repo with no work section', eff.max],
    ...(i.factory.present ? ([[`the factory section's range`, i.factory.workers.max]] as [string, number][]) : []),
    ...(i.orchestration.maxWorkers ? ([[`orchestration.max_workers`, i.orchestration.maxWorkers]] as [string, number][]) : []),
  ];
  const ceiling = Math.min(...limits.map((l) => l[1]));
  const bound = limits.find((l) => l[1] === ceiling)![0];
  const count = measureWorkers(machine(), ceiling);

  const go = Boolean(i.opts.go) || i.orchestration.level === 'orchestration';
  const plan: PlanTask[] = readPlan(i.root);
  const sel = planWork({ ...o, max: count.count }, plan, useGh ? i.gh : null, deps);
  const blockedFirst = i.work.present ? blockedNow(i.work, readRecords(o.recordFile ?? join(i.root, RECORD_PATH)).records, new Date(deps.now())) : null;

  if (i.opts.json) {
    if (!go) {
      io.out(JSON.stringify({ schema: 'policyascode-work-up/v1', go: false, clones: names, lease: { route: i.route.route, why: i.route.why, dir: o.leaseDir }, github: { signedIn: signed }, workers: count, ceiling: { value: ceiling, from: bound }, blocked: blockedFirst, ready: sel.candidates, wouldStart: sel.picks.map((p) => p.task.ref) }, null, 2));
      return 0;
    }
  } else {
    out(`work up: workers on ${i.orchestration.scope === 'organization' ? 'this machine, claims shared across the organization' : 'this machine'}`);
    out(`  Clones: ${names.length} repo${names.length === 1 ? '' : 's'} (${names.slice(0, 12).join(', ')}${names.length > 12 ? ', ...' : ''}) under ${o.reposDir}`);
    out(`  Claims: ${i.route.why}${i.route.route === 'file' ? ` (${o.leaseDir})` : ''}`);
    out(`  GitHub: ${signed === true ? 'gh is signed in' : signed === false ? 'gh is not signed in (run "gh auth login")' : 'gh is not installed'}${useGh ? '' : '; --no-github-checks is on, so open pull requests and green tests on main are not checked'}`);
    out(`  Machine: ${count.reason}`);
    out(`  Pool: ${count.count} at once, ceiling ${ceiling} from ${bound}; a new worker starts each time one ends; no new one starts at the cost ceiling or after working hours end`);
    if (blockedFirst) out(`  BLOCKED: ${blockedFirst}. Nothing would start now.`);
    out(`  Ready: ${sel.candidates} agent task${sel.candidates === 1 ? '' : 's'}; the first ${sel.picks.length} would start now`);
    for (const p of sel.picks) out(`    ${p.task.ref} [${p.repo}]  ${p.task.text.slice(0, 120)}`);
  }
  if (!go) {
    if (!i.opts.json) out('', 'This is a dry run. Add --go to start the pool, or choose orchestration in "policyascode setup --step level".');
    return 0;
  }
  if (useGh && signed !== true) {
    io.err('error: work up checks open pull requests and tests on main through gh, and gh is not signed in. Run "gh auth login", or pass --no-github-checks.');
    return 1;
  }
  const ok = promised(i.adapter, join(i.root, PROBE_PATH));
  if (!ok.ok) {
    io.err(`error: ${ok.reason}`);
    return 1;
  }

  const siblings = new Set<string>();
  const recordFile = o.recordFile ?? join(i.root, RECORD_PATH);
  const day = () => new Date(deps.now()).toISOString().slice(0, 10);
  const dayCap = i.models?.ceilings.day_usd ?? null;
  const say = (e: PoolEvent) => {
    if (i.opts.json) return;
    if (e.kind === 'start') out(`  start ${e.ref}${e.refill ? ' (takes the place of one that ended)' : ''}: ${e.running} running of ${e.count.count}`);
    else if (e.kind === 'end') out(`  end   ${e.ref}: ${e.outcome}; ${e.running} still running`);
    else if (e.kind === 'hold') out(`  hold  nothing new starts: ${e.why}`);
    else if (e.kind === 'start-again') out('  load  under the low mark, new starts resume');
    else if (e.kind === 'pause') out(`  pause ${e.ref}: asked to stop at its next safe point, the lowest ranked first`);
    else if (e.kind === 'resume') out(`  resume ${e.ref}`);
    else out(`  stop: ${e.detail}`);
  };
  const registry = o.workersState ?? workersDirOf(o.leaseDir);
  const wanted = new Map<string, string>();
  const control = (ref: string) => ({ wanted: () => wanted.get(ref) ?? null });
  const attempt = async (p: Pick, work: () => Promise<WorkerResult>): Promise<WorkerResult> => {
    siblings.add(`${slug(p.task.ref)}.json`);
    try {
      return await work();
    } catch (e) {
      return { ref: p.task.ref, repo: p.repo, branch: `worker/${slug(p.task.ref)}`, path: '', outcome: 'failed-to-start', detail: (e as Error).message };
    }
  };
  let load: PoolLoad | undefined;
  if (deps.load) {
    const gate = loadGate({ probe: deps.load, marks: i.marks, now: deps.now, logFile: join(i.root, LOAD_PATH), stateFile: join(dirname(o.leaseDir), 'load.json') });
    // a worker an earlier run left paused, whose pool is gone and whose task is still open
    const earlier = listWorkers(registry).flatMap((w) => {
      const task = plan.find((t) => t.ref === w.ref && !t.done);
      if (w.state !== 'paused' || !w.paused || !task || !existsSync(w.paused.path) || (w.poolPid !== deps.pid && alive(w.poolPid))) return [];
      return [{ pick: { task, repo: w.repo, frees: 0, rank: w.rank, passedOver: [] } satisfies Pick, work: w.paused }];
    });
    load = {
      gate,
      now: deps.now,
      wait: i.seams.wait ?? realWait,
      pause: (ref, why) => wanted.set(ref, why),
      resume: (p, work) => {
        wanted.delete(p.task.ref);
        return run(p, () => startOne(o, p, deps, siblings, { control: control(p.task.ref), resume: work }));
      },
      paused: earlier,
      waiting: (ready) => {
        const now = new Set(ready.map((p) => p.task.ref));
        for (const w of listWorkers(registry)) if (w.state === 'waiting' && !now.has(w.ref)) removeWorker(registry, w.ref);
        for (const p of ready) writeWorker(registry, { ref: p.task.ref, repo: p.repo, branch: `worker/${slug(p.task.ref)}`, path: '', tool: i.adapter.id, poolPid: deps.pid, pid: null, rank: p.rank, startedAt: new Date(deps.now()).toISOString(), state: 'waiting' });
      },
      ...(i.seams.tickMs !== undefined ? { tickMs: i.seams.tickMs } : {}),
      ...(i.seams.stepMs !== undefined ? { stepMs: i.seams.stepMs } : {}),
      ...(i.seams.maxWaitMs !== undefined ? { maxWaitMs: i.seams.maxWaitMs } : {}),
    };
  }
  // set when a worker finds that the assistant cannot run at all: the next one would fail the same way
  let unusable: string | null = null;
  const run = async (p: Pick, work: () => Promise<WorkerResult>): Promise<WorkerResult> => {
    const r = await attempt(p, work);
    if (r.outcome === 'unusable') unusable = r.detail ?? 'the assistant cannot run: no reason given';
    return r;
  };
  const pool = await runPool({
    ...(load ? { load } : {}),
    ceiling,
    maxStarts: Math.min(i.seams.maxStarts ?? HARD_LIMITS.maxPoolStarts, HARD_LIMITS.maxPoolStarts),
    machine,
    blocked: () => {
      if (unusable) return unusable;
      const b = i.work.present ? blockedNow(i.work, readRecords(recordFile).records, new Date(deps.now())) : null;
      if (b) return b;
      if (dayCap !== null) {
        const spent = spentOn(o, day());
        if (spent >= dayCap) return `the cost ceiling of $${dayCap.toFixed(2)} a day in the models section is reached ($${spent.toFixed(2)} spent today)`;
      }
      return null;
    },
    pick: (max, skip) => planWork({ ...o, max: max + skip.size }, readPlan(i.root), useGh ? i.gh : null, deps).picks,
    start: (p): Promise<WorkerResult> => run(p, () => startOne(o, p, deps, siblings, load ? { control: control(p.task.ref) } : {})),
    onEvent: say,
  });
  // a task paused and not resumed stays in the registry for the next run, and its claim is let go
  for (const w of pool.paused) o.leases?.release(w.ref, { holder: `worker-${deps.pid}` });
  for (const w of listWorkers(registry)) if (w.state === 'waiting' && w.poolPid === deps.pid) removeWorker(registry, w.ref);
  const by = new Map<string, number>();
  for (const r of pool.results) by.set(r.outcome, (by.get(r.outcome) ?? 0) + 1);
  if (i.opts.json) io.out(JSON.stringify({ schema: 'policyascode-work-up/v1', go: true, workers: pool.count, peak: pool.peak, refills: pool.refills, stopped: pool.stopped, detail: pool.detail, results: pool.results, paused: pool.paused }, null, 2));
  else out('', `${pool.results.length} worker${pool.results.length === 1 ? '' : 's'} ran (${[...by].map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}); at most ${pool.peak} at once; ${pool.refills} refill${pool.refills === 1 ? '' : 's'}. Stopped: ${pool.detail}.`);
  if (!i.opts.json) for (const r of pool.results.filter((x) => x.outcome === 'paused')) out(`  ${r.ref}: ${r.detail}`);
  if (!i.opts.json) for (const r of pool.results.filter((x) => x.outcome === 'refused' || x.outcome === 'unusable')) out(`  ${r.ref}: ${r.detail}`);
  return pool.results.some((r) => r.outcome === 'failed-to-start' || r.outcome === 'unusable') ? 1 : 0;
}
