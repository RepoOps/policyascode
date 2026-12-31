import { HARD_LIMITS } from './limits.js';
import { measureWorkers, type MachineSnapshot, type WorkerCount } from './orchestration.js';
import type { WorkerResult } from './run.js';
import type { Pick } from './select.js';
import { mayResume, shouldShed, type LoadGate } from './load.js';
import type { PausedWork } from './workers.js';
import { pauseOrder } from './workers.js';

/**
 * The worker pool of `work up` (PromptReports wp-201 29.6). It keeps as many workers running as the machine can carry, starts a new
 * one each time one ends, and stops starting at the cost ceiling, at the end of working hours, when no task is ready, or at the most
 * starts one run is allowed. A worker already running is left to finish inside its own time budget.
 *
 * With a load gate (wp-201 42.2 and 42.3) it starts nothing while a high mark is passed and starts again below the low mark. When the
 * high mark holds, it asks its own workers to pause one at a time, lowest ranked first; each stops at a safe point with its work
 * committed and a handoff written, and is resumed, highest ranked first, when the machine is calm. It only ever pauses a worker it
 * started.
 *
 * Everything outside is handed in, so a test runs it with a fake clock, a fake machine and a fake spawn and touches no network.
 */

export type StopReason = 'no-work' | 'cost-ceiling' | 'working-hours' | 'max-starts' | 'load' | 'unusable';

/** How often the pool reads the load while it waits, the least time between two pauses or two resumes, and how long it waits with nothing running. */
export const LOAD_TICK_MS = 15_000;
export const LOAD_STEP_MS = 60_000;
export const LOAD_MAX_WAIT_MS = 30 * 60_000;

export interface PoolLoad {
  gate: LoadGate;
  now: () => number;
  /** Resolves after `ms`. `cancel` drops the timer when a worker ends first. */
  wait: (ms: number) => { done: Promise<void>; cancel: () => void };
  /** Asks a running worker to pause at its next safe point. */
  pause: (ref: string, why: string) => void;
  /** Starts a paused worker again. */
  resume: (p: Pick, work: PausedWork) => Promise<WorkerResult>;
  /** Workers an earlier run left paused. */
  paused?: readonly { pick: Pick; work: PausedWork }[];
  /** The ready tasks that are held back by the load, for the list of sessions. */
  waiting?: (picks: readonly Pick[]) => void;
  tickMs?: number;
  stepMs?: number;
  maxWaitMs?: number;
}

export interface PoolOptions {
  /** The most workers at once before the machine is measured: the package limit, the policy's range and a flag, whichever is lowest. */
  ceiling: number;
  /** The most workers one `work up` starts in all. */
  maxStarts: number;
  /** The machine now. Read again at every refill. */
  machine: () => MachineSnapshot;
  /** Why nothing may start now (working hours, cost ceiling), or null. Read again at every refill, after the records of finished runs are written. */
  blocked: () => string | null;
  /** Up to `max` ready tasks that are not in `skip`. */
  pick: (max: number, skip: ReadonlySet<string>) => Pick[];
  /** Starts one worker and resolves when it ends. */
  start: (p: Pick) => Promise<WorkerResult>;
  /** Told of each start, end and stop, for a person watching. */
  onEvent?: (e: PoolEvent) => void;
  /** The load gate. Left out, the pool does not look at the load. */
  load?: PoolLoad;
}

export type PoolEvent =
  | { kind: 'start'; ref: string; running: number; count: WorkerCount; refill: boolean }
  | { kind: 'end'; ref: string; outcome: WorkerResult['outcome']; running: number }
  | { kind: 'hold'; why: string; running: number }
  | { kind: 'start-again'; running: number }
  | { kind: 'pause'; ref: string; why: string; running: number }
  | { kind: 'resume'; ref: string; running: number }
  | { kind: 'stop'; reason: StopReason; detail: string; running: number };

export interface PoolResult {
  results: WorkerResult[];
  stopped: StopReason;
  detail: string;
  /** The most workers that ran at the same moment. */
  peak: number;
  /** Starts that took the place of a worker that had ended. */
  refills: number;
  /** The last measurement of the machine. */
  count: WorkerCount;
  /** Workers still paused when the pool ended, with where their work is. */
  paused: PausedWork[];
}

const kindOf = (why: string): StopReason => (why.startsWith('outside working hours') ? 'working-hours' : why.includes('cannot run:') ? 'unusable' : 'cost-ceiling');

export async function runPool(o: PoolOptions): Promise<PoolResult> {
  const ceiling = Math.max(1, Math.min(o.ceiling, HARD_LIMITS.maxWorkers));
  const running = new Map<string, Promise<{ ref: string; result: WorkerResult }>>();
  /** What each running worker is, for the order of pausing. */
  const live = new Map<string, { pick: Pick; rank: number; startedAt: string }>();
  const asked = new Set<string>();
  const tried = new Set<string>();
  const results: WorkerResult[] = [];
  const load = o.load;
  const paused: { pick: Pick; work: PausedWork }[] = [...(load?.paused ?? [])];
  for (const p of paused) tried.add(p.pick.task.ref);
  const tickMs = load?.tickMs ?? LOAD_TICK_MS;
  const stepMs = load?.stepMs ?? LOAD_STEP_MS;
  let lastPause: number | null = null;
  let lastResume: number | null = null;
  let idleSince: number | null = null;
  let holding = false;
  let peak = 0;
  let refills = 0;
  let started = 0;
  let ended = 0;
  let count = measureWorkers(o.machine(), ceiling);
  let stopped: StopReason = 'no-work';
  let detail = 'no task is ready';
  const emit = (e: PoolEvent) => o.onEvent?.(e);
  const run = (p: Pick, work: Promise<WorkerResult>) => {
    const ref = p.task.ref;
    live.set(ref, { pick: p, rank: p.rank, startedAt: new Date(load?.now() ?? Date.now()).toISOString() });
    running.set(ref, work.then((result) => ({ ref, result })));
    peak = Math.max(peak, running.size);
  };

  for (;;) {
    const why = o.blocked();
    let held: string | null = null;
    if (load) {
      const { state } = await load.gate.check();
      const now = load.now();
      if (state.holding && !holding) emit({ kind: 'hold', why: state.why!, running: running.size });
      else if (!state.holding && holding) emit({ kind: 'start-again', running: running.size });
      holding = state.holding;
      held = state.holding ? state.why : null;
      // shed: the high mark has held, so ask the lowest ranked worker to pause, one per step
      if (shouldShed(state, load.gate.marks, now) && (lastPause === null || now - lastPause >= stepMs)) {
        const next = pauseOrder([...live].filter(([ref]) => !asked.has(ref)).map(([ref, v]) => ({ ref, ...v })))[0];
        if (next) {
          asked.add(next.ref);
          lastPause = now;
          load.pause(next.ref, state.why!);
          emit({ kind: 'pause', ref: next.ref, why: state.why!, running: running.size });
        }
      }
      // resume: the machine has been calm long enough, so the highest ranked paused worker goes first, one per step
      if (!why && paused.length && mayResume(state, load.gate.marks, now) && (lastResume === null || now - lastResume >= stepMs) && running.size < Math.max(1, count.count)) {
        const next = pauseOrder(paused.map((x) => ({ ...x, rank: x.pick.rank, startedAt: '' }))).pop()!;
        paused.splice(paused.findIndex((x) => x.work.ref === next.work.ref), 1);
        lastResume = now;
        asked.delete(next.work.ref);
        load.gate.note('resume', 'the load is under the low mark', next.work.ref);
        run(next.pick, load.resume(next.pick, next.work));
        emit({ kind: 'resume', ref: next.work.ref, running: running.size });
      }
    }

    let starts = 0;
    let more = false;
    if (why) {
      stopped = kindOf(why);
      detail = why;
    } else if (started >= o.maxStarts) {
      stopped = 'max-starts';
      detail = `${started} workers started, the most one run starts`;
    } else if (held) {
      stopped = 'load';
      detail = held;
      const ready = o.pick(ceiling, tried).filter((p) => !tried.has(p.task.ref));
      more = ready.length > 0;
      load!.waiting?.(ready);
    } else if (!paused.length) {
      count = measureWorkers(o.machine(), ceiling);
      load?.waiting?.([]);
      const free = Math.min(count.count - running.size, o.maxStarts - started);
      if (free > 0) {
        const picks = o.pick(free, tried).filter((p) => !tried.has(p.task.ref)).slice(0, free);
        for (const p of picks) {
          tried.add(p.task.ref);
          started++;
          starts++;
          const refill = ended > 0;
          if (refill) refills++;
          run(p, o.start(p));
          emit({ kind: 'start', ref: p.task.ref, running: running.size, count, refill });
        }
      }
      if (starts === 0 && running.size === 0) {
        stopped = 'no-work';
        detail = 'no task is ready';
      }
    }
    // stop starting when blocked or out of starts; wait for the workers still running, each inside its own time budget
    const stopStarting = Boolean(why) || started >= o.maxStarts;
    if (running.size === 0) {
      // nothing runs: wait for the load to fall while there is something to start or resume, for a bounded time
      const waitForLoad = Boolean(load) && !why && (paused.length > 0 || (held !== null && more && !stopStarting));
      if (!waitForLoad) {
        if (stopStarting || starts === 0) break;
        continue;
      }
      idleSince ??= load!.now();
      if (load!.now() - idleSince >= (load!.maxWaitMs ?? LOAD_MAX_WAIT_MS)) {
        stopped = 'load';
        detail = held ?? 'the load did not stay under the low mark';
        break;
      }
    } else idleSince = null;

    const timer = load ? load.wait(tickMs) : null;
    const done = await Promise.race([...running.values(), ...(timer ? [timer.done.then(() => null)] : [])]);
    timer?.cancel();
    if (!done) continue;
    running.delete(done.ref);
    const was = live.get(done.ref)!;
    live.delete(done.ref);
    if (done.result.outcome === 'paused' && done.result.paused) {
      paused.push({ pick: was.pick, work: done.result.paused });
      load?.gate.note('pause', done.result.paused.why, done.ref, done.result.paused.committed ? 'commit and handoff' : 'handoff; the commit failed, so the files are left in the worktree');
    } else {
      ended++;
      results.push(done.result);
    }
    emit({ kind: 'end', ref: done.ref, outcome: done.result.outcome, running: running.size });
  }
  for (const p of paused) results.push({ ref: p.work.ref, repo: p.work.repo, branch: p.work.branch, path: p.work.path, outcome: 'paused', paused: p.work, detail: `still paused: ${p.work.why}. Its work is on ${p.work.branch}; run "policyascode work up --go" again to resume it` });
  emit({ kind: 'stop', reason: stopped, detail, running: 0 });
  return { results, stopped, detail, peak, refills, count, paused: paused.map((p) => p.work) };
}
