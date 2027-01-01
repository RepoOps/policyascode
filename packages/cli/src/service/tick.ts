import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setPriority, constants } from 'node:os';
import { join } from 'node:path';
import { savePage } from '../commands/plan.js';
import { sessionsCommand, type SessionsSeams } from '../commands/sessions.js';
import type { Io } from '../commands/shared.js';
import { parsePolicy } from '../parse/index.js';
import { readLayout } from '../plan/page/layout.js';
import { buildData, pageOf } from '../plan/page/model.js';
import type { LiveMachine } from '../plan/page/types.js';
import { refreshNotice, noticeLine, type NoticeOptions } from '../update/notice.js';
import { VERSION } from '../version.js';
import { isAllowed } from '../work/consent.js';
import { readService, sameRepo, userDir } from './settings.js';

/**
 * One tick of the background service (PromptReports wp-201 42.8 and 42.9): for each repo the person added, measure the load and the
 * sessions, write them and rebuild the live page, run the tuner and the learner once a day, and start the worker pool only where the
 * person said workers may start. Everything it writes in a repo is under .policyascode/live, which git ignores.
 */

export const LIVE_DIR = '.policyascode/live';
export const LIVE_PAGE = `${LIVE_DIR}/master-plan.html`;
export const LIVE_DATA = `${LIVE_DIR}/machine.json`;
const DAY_MS = 24 * 60 * 60_000;
/** A day of readings at the shortest interval. */
const MAX_SAMPLES = 1440;

export interface TickSeams {
  home?: string | undefined;
  now?: () => number;
  sessions?: SessionsSeams;
  /** Runs the tuner or the learner in a repo. */
  work?: (repo: string, sub: 'tune' | 'learn') => Promise<void>;
  /** Starts `work up --go` in a repo and returns its process id. */
  startPool?: (repo: string) => number | null;
  alive?: (pid: number) => boolean;
  /** Lowers the priority of the tick's process. A test passes nothing here, so its own process is left alone. */
  lowerPriority?: () => void;
  update?: Pick<NoticeOptions, 'fetch' | 'registry'>;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const readJson = <T>(path: string, none: T): T => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return none;
  }
};

const startPool = (repo: string): number | null => {
  const child = spawn(process.execPath, [process.argv[1]!, 'work', 'up', '--go', '--cwd', repo], { cwd: repo, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child.pid ?? null;
};

const runWork = async (repo: string, sub: 'tune' | 'learn'): Promise<void> => {
  const { workCommand } = await import('../commands/work.js');
  await workCommand({ cwd: repo, io: { out: () => undefined, err: () => undefined }, sub });
};

const hasSection = (repo: string, name: string): boolean => {
  try {
    return parsePolicy(readFileSync(join(repo, 'POLICY.md'), 'utf8'), 'POLICY.md').frontMatter[name as never] !== undefined;
  } catch {
    return false;
  }
};

/** The live page of one repo, from the files there and the measurements given. */
export function writeLivePage(repo: string, live: LiveMachine, io: Io): void {
  const dir = join(repo, LIVE_DIR);
  mkdirSync(dir, { recursive: true });
  // a cloned repository can hold a link there: nothing is written through one
  for (const rel of ['.policyascode', LIVE_DIR, LIVE_DATA, `${LIVE_DIR}/.gitignore`]) {
    if (lstatSync(join(repo, rel), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${rel} is a link; not writing through it`);
  }
  if (!existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), '*\n');
  writeFileSync(join(repo, LIVE_DATA), `${JSON.stringify(live, null, 2)}\n`);
  const layout = readLayout(repo);
  if (layout.errors.length) return;
  savePage(repo, LIVE_PAGE, pageOf({ ...buildData(repo, layout.layout), live }), io);
}

/** Says on each live page that the service is off, so an old page never looks current. */
export function markOff(repos: readonly string[], io: Io): void {
  for (const repo of repos) {
    const live = readJson<LiveMachine | null>(join(repo, LIVE_DATA), null);
    if (live) writeLivePage(repo, { ...live, serviceOn: false, workers: false }, io);
  }
}

async function measure(repo: string, seams: TickSeams): Promise<LiveMachine['machine'] | null> {
  const lines: string[] = [];
  await sessionsCommand({ cwd: repo, io: { out: (l) => lines.push(l), err: () => undefined }, json: true }, { ...(seams.now ? { now: seams.now } : {}), ...seams.sessions });
  try {
    return JSON.parse(lines.join('\n')) as LiveMachine['machine'];
  } catch {
    return null;
  }
}

/** One tick. Returns the exit code. */
export async function tick(io: Io, seams: TickSeams = {}): Promise<number> {
  const now = seams.now ?? Date.now;
  const home = seams.home;
  const settings = readService(home);
  if (!settings.on) {
    io.out('The service is off. Nothing was done.');
    return 0;
  }
  const dir = userDir(home);
  mkdirSync(dir, { recursive: true });
  const isAlive = seams.alive ?? alive;
  const lockPath = join(dir, 'service.lock');
  const lock = readJson<{ pid: number; at: number } | null>(lockPath, null);
  if (lock && lock.pid !== process.pid && isAlive(lock.pid) && now() - lock.at < 30 * 60_000) {
    io.out('Another tick is running. Nothing was done.');
    return 0;
  }
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: now() }));
  try {
    try {
      (seams.lowerPriority ?? (() => setPriority(constants.priority.PRIORITY_BELOW_NORMAL)))();
    } catch {
      /* a lower priority is a courtesy */
    }
    await refreshNotice({ installed: VERSION, now: now(), ...(home ? { home } : {}), ...seams.update });
    const statePath = join(dir, 'service-state.json');
    const state = readJson<Record<string, { tunedAt?: number; pool?: number }>>(statePath, {});
    let failed = 0;
    for (const r of settings.repos) {
      if (!existsSync(r.path)) continue;
      try {
        const key = createHash('sha256').update(r.path).digest('hex').slice(0, 16);
        const mine = (state[key] ??= {});
        const machine = await measure(r.path, seams);
        const reading = machine?.load.reading ?? null;
        const before = readJson<LiveMachine | null>(join(r.path, LIVE_DATA), null);
        const since = now() - DAY_MS;
        const today = [...(before?.today ?? []), ...(reading ? [{ at: new Date(now()).toISOString(), cpuPercent: Math.round(reading.cpuPercent), memoryFreeMb: reading.memoryFreeMb }] : [])]
          .filter((s) => Date.parse(s.at) >= since)
          .slice(-MAX_SAMPLES);
        if (hasSection(r.path, 'factory') && now() - (mine.tunedAt ?? 0) >= DAY_MS) {
          const work = seams.work ?? runWork;
          await work(r.path, 'tune');
          await work(r.path, 'learn');
          mine.tunedAt = now();
        }
        const workers = r.workers && isAllowed(r.path, home);
        const holding = machine?.load.holding ?? true;
        if (workers && !holding && !(mine.pool && isAlive(mine.pool))) {
          const pid = (seams.startPool ?? startPool)(r.path);
          if (pid) mine.pool = pid;
        }
        writeLivePage(r.path, { at: new Date(now()).toISOString(), intervalMinutes: settings.intervalMinutes, serviceOn: true, workers, machine, today, update: noticeLine(VERSION, home) }, io);
        io.out(`${r.path}: measured and page rebuilt`);
      } catch (e) {
        failed += 1;
        io.err(`${r.path}: ${(e as Error).message}`);
      }
    }
    writeFileSync(statePath, JSON.stringify(state));
    return failed ? 1 : 0;
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export const repoIndex = (repos: { path: string }[], repo: string): number => repos.findIndex((r) => sameRepo(r.path, repo));
