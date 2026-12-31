import { HARD_LIMITS } from './limits.js';
import { measureWorkers, type MachineSnapshot, type WorkerCount } from './orchestration.js';
import type { WorkerResult } from './run.js';
import type { Pick } from './select.js';

/**
 * The worker pool of `work up` (PromptReports wp-201 29.6). It keeps as many workers running as the machine can carry, starts a new
 * one each time one ends, and stops starting at the cost ceiling, at the end of working hours, when no task is ready, or at the most
 * starts one run is allowed. A worker already running is left to finish inside its own time budget; the pool never kills one.
 *
 * Everything outside is handed in, so a test runs it with a fake clock, a fake machine and a fake spawn and touches no network.
 */

export type StopReason = 'no-work' | 'cost-ceiling' | 'working-hours' | 'max-starts';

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
}

export type PoolEvent =
  | { kind: 'start'; ref: string; running: number; count: WorkerCount; refill: boolean }
  | { kind: 'end'; ref: string; outcome: WorkerResult['outcome']; running: number }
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
}

const kindOf = (why: string): StopReason => (why.startsWith('outside working hours') ? 'working-hours' : 'cost-ceiling');

export async function runPool(o: PoolOptions): Promise<PoolResult> {
  const ceiling = Math.max(1, Math.min(o.ceiling, HARD_LIMITS.maxWorkers));
  const running = new Map<string, Promise<{ ref: string; result: WorkerResult }>>();
  const tried = new Set<string>();
  const results: WorkerResult[] = [];
  let peak = 0;
  let refills = 0;
  let started = 0;
  let ended = 0;
  let count = measureWorkers(o.machine(), ceiling);
  let stopped: StopReason = 'no-work';
  let detail = 'no task is ready';
  const emit = (e: PoolEvent) => o.onEvent?.(e);

  for (;;) {
    const why = o.blocked();
    let starts = 0;
    if (why) {
      stopped = kindOf(why);
      detail = why;
    } else if (started >= o.maxStarts) {
      stopped = 'max-starts';
      detail = `${started} workers started, the most one run starts`;
    } else {
      count = measureWorkers(o.machine(), ceiling);
      const free = Math.min(count.count - running.size, o.maxStarts - started);
      if (free > 0) {
        const picks = o.pick(free, tried).filter((p) => !tried.has(p.task.ref)).slice(0, free);
        for (const p of picks) {
          tried.add(p.task.ref);
          started++;
          starts++;
          const refill = ended > 0;
          if (refill) refills++;
          running.set(p.task.ref, o.start(p).then((result) => ({ ref: p.task.ref, result })));
          peak = Math.max(peak, running.size);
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
    if (running.size === 0 && (stopStarting || starts === 0)) break;
    if (running.size === 0) continue;
    const done = await Promise.race(running.values());
    running.delete(done.ref);
    ended++;
    results.push(done.result);
    emit({ kind: 'end', ref: done.ref, outcome: done.result.outcome, running: running.size });
  }
  emit({ kind: 'stop', reason: stopped, detail, running: 0 });
  return { results, stopped, detail, peak, refills, count };
}
