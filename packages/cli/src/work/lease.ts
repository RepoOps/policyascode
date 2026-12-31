import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

// A lease on a task, so two workers on one machine never take the same one. It is a file made with the "create, fail if it exists"
// flag, which the file system makes atomic, in a folder every worktree of the plan's repo shares (the git common directory). A lease
// older than its time is stale and can be taken. Leases across machines are a git ref (PromptReports wp-201 28.5) and are not here.

export interface Lease {
  ref: string;
  holder: string;
  pid: number;
  takenAt: string;
  ttlMinutes: number;
  /** The last time the holder said it is still there (a claim's heartbeat). The lease expires `ttlMinutes` after this, or after `takenAt` when there is none. */
  heartbeat?: string;
  /** What a session claim says about itself: branch, tasks and files. Opaque to the lease. */
  meta?: Record<string, unknown>;
}

const slug = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, '_');
const fileOf = (dir: string, ref: string) => join(dir, `${slug(ref)}.json`);

const read = (path: string): Lease | null => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Lease;
  } catch {
    return null;
  }
};

/** The time a lease was last known good: its heartbeat, else the time it was taken. */
export const lastSeen = (l: Lease): number => Date.parse(l.heartbeat ?? l.takenAt);

const live = (l: Lease | null, now: number): boolean => !!l && now - lastSeen(l) < l.ttlMinutes * 60_000;

export interface LeaseWho {
  holder: string;
  pid: number;
  ttlMinutes?: number;
  now?: () => number;
  meta?: Record<string, unknown>;
}

const lockOf = (path: string) => `${path}.lock`;

/**
 * Takes the lease, or says who holds it. A stale lease is replaced under a lock: the replacer makes `<lease>.lock` (a folder, which the
 * file system creates for one caller only), looks at the lease again, and only if it is still stale removes it and writes its own. Two
 * replacers racing for one stale lease therefore leave exactly one holder, and a replacer that read the stale lease a moment before
 * another finished never removes the new holder's file. A lock left by a process that died is older than a minute and is cleared.
 */
export function acquire(dir: string, ref: string, who: LeaseWho): { ok: true } | { ok: false; holder: Lease } {
  const now = (who.now ?? Date.now)();
  mkdirSync(dir, { recursive: true });
  const path = fileOf(dir, ref);
  const mine = (): Lease => ({ ref, holder: who.holder, pid: who.pid, takenAt: new Date(now).toISOString(), ttlMinutes: who.ttlMinutes ?? 120, ...(who.meta ? { meta: who.meta } : {}) });
  const create = (): { ok: true } | { ok: false; holder: Lease } => {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, `${JSON.stringify(mine())}\n`);
      closeSync(fd);
      return { ok: true };
    } catch {
      // another worker created it between the check and the open
      const holder = read(path);
      return holder ? { ok: false, holder } : { ok: false, holder: { ref, holder: 'unknown', pid: 0, takenAt: new Date(now).toISOString(), ttlMinutes: 0 } };
    }
  };
  if (!existsSync(path)) return create();
  const have = read(path);
  if (have && live(have, now)) return { ok: false, holder: have };
  // stale (or unreadable): replace it under the lock
  const lock = lockOf(path);
  try {
    mkdirSync(lock);
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs > 60_000) rmdirSync(lock);
    } catch { /* gone already */ }
    const holder = read(path);
    return { ok: false, holder: holder ?? { ref, holder: 'unknown (another worker is replacing it)', pid: 0, takenAt: new Date(now).toISOString(), ttlMinutes: 1 } };
  }
  try {
    const again = existsSync(path) ? read(path) : null;
    if (again && live(again, now)) return { ok: false, holder: again };
    rmSync(path, { force: true });
    return create();
  } finally {
    try { rmdirSync(lock); } catch { /* already cleared */ }
  }
}

/** Says the holder is still there: rewrites the lease with a new heartbeat. False when the lease is gone or another holder has it. */
export function renew(dir: string, ref: string, who: LeaseWho): boolean {
  const path = fileOf(dir, ref);
  const have = existsSync(path) ? read(path) : null;
  if (!have || have.holder !== who.holder) return false;
  const now = (who.now ?? Date.now)();
  const next: Lease = { ...have, heartbeat: new Date(now).toISOString(), ...(who.meta ? { meta: who.meta } : {}), ...(who.ttlMinutes ? { ttlMinutes: who.ttlMinutes } : {}) };
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next)}\n`);
    renameSync(tmp, path);
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}

/** Lets go of a lease. With `holder`, only when that holder has it: a session never removes another's claim. */
export function release(dir: string, ref: string, holder?: string): void {
  const path = fileOf(dir, ref);
  if (holder !== undefined) {
    const have = existsSync(path) ? read(path) : null;
    if (have && have.holder !== holder) return;
  }
  rmSync(path, { force: true });
}

/** The refs under a live lease. */
export function leasedRefs(dir: string, now: number = Date.now()): Set<string> {
  const out = new Set<string>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const l = read(join(dir, f));
    if (l && live(l, now)) out.add(l.ref);
  }
  return out;
}

/** The live leases in the folder, with their holders. */
export function heldLeases(dir: string, now: number = Date.now()): Lease[] {
  const out: Lease[] = [];
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const l = read(join(dir, f));
    if (l && live(l, now)) out.push(l);
  }
  return out;
}
