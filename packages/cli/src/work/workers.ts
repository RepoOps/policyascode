import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * What the pool says about each worker it runs, one file per task in `<git common dir>/policyascode/workers` (PromptReports wp-201
 * 42.1 and 42.3). `work sessions` reads it to tell a worker from a person's session, and a later `work up` reads it to resume a paused
 * worker. Nothing here is in the repo.
 */

export interface PausedWork {
  ref: string;
  repo: string;
  branch: string;
  /** The worktree. */
  path: string;
  /** The ref the branch was made from. */
  from: string;
  /** Milliseconds of the time budget used before the pause. */
  usedMs: number;
  /** Times it has been paused. */
  pauses: number;
  handoffFile: string;
  /** True when the work was committed, or there was nothing to commit. */
  committed: boolean;
  why: string;
}

export interface WorkerEntry {
  ref: string;
  repo: string;
  branch: string;
  path: string;
  /** The adapter that runs it. Left out in an entry from before there was more than one: claude. */
  tool?: string;
  /** The process of the pool, and of the assistant it started (null until it has). */
  poolPid: number;
  pid: number | null;
  /** The task's place in the do-these-first list: 1 is first. 0 when not known. */
  rank: number;
  startedAt: string;
  state: 'running' | 'paused' | 'waiting';
  paused?: PausedWork;
}

/** The registry folder beside a lease folder. */
export const workersDirOf = (leaseDir: string): string => join(dirname(leaseDir), 'workers');

const slug = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, '_');

export function writeWorker(dir: string, e: WorkerEntry): void {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${slug(e.ref)}.json`);
    writeFileSync(`${file}.tmp`, `${JSON.stringify(e)}\n`);
    renameSync(`${file}.tmp`, file);
  } catch {
    /* the registry is for people and for resuming; it never stops a run */
  }
}

export const removeWorker = (dir: string, ref: string): void => rmSync(join(dir, `${slug(ref)}.json`), { force: true });

export function listWorkers(dir: string): WorkerEntry[] {
  const out: WorkerEntry[] = [];
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const v = JSON.parse(readFileSync(join(dir, f), 'utf8')) as WorkerEntry;
        if (typeof v.ref === 'string' && typeof v.state === 'string') out.push(v);
      } catch {
        /* a file being written */
      }
    }
  } catch {
    /* no worker has run */
  }
  return out.sort((a, b) => a.ref.localeCompare(b.ref));
}

/** The order workers are paused in: lowest ranked first (the biggest place number), then the youngest. Pure. */
export function pauseOrder<T extends { rank: number; startedAt: string }>(workers: readonly T[]): T[] {
  const place = (w: T) => (w.rank > 0 ? w.rank : Number.MAX_SAFE_INTEGER);
  return [...workers].sort((a, b) => place(b) - place(a) || b.startedAt.localeCompare(a.startedAt));
}
