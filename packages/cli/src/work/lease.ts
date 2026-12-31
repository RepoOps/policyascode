import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeSync } from 'node:fs';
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

const live = (l: Lease | null, now: number): boolean => !!l && now - Date.parse(l.takenAt) < l.ttlMinutes * 60_000;

/** Takes the lease, or says who holds it. A stale lease is removed first. */
export function acquire(dir: string, ref: string, who: { holder: string; pid: number; ttlMinutes?: number; now?: () => number }): { ok: true } | { ok: false; holder: Lease } {
  const now = (who.now ?? Date.now)();
  mkdirSync(dir, { recursive: true });
  const path = fileOf(dir, ref);
  const have = existsSync(path) ? read(path) : null;
  if (have && live(have, now)) return { ok: false, holder: have };
  if (existsSync(path)) rmSync(path, { force: true });
  const lease: Lease = { ref, holder: who.holder, pid: who.pid, takenAt: new Date(now).toISOString(), ttlMinutes: who.ttlMinutes ?? 120 };
  try {
    const fd = openSync(path, 'wx');
    writeSync(fd, `${JSON.stringify(lease)}\n`);
    closeSync(fd);
    return { ok: true };
  } catch {
    // another worker created it between the check and the open
    const holder = read(path);
    return holder ? { ok: false, holder } : { ok: false, holder: { ref, holder: 'unknown', pid: 0, takenAt: new Date(now).toISOString(), ttlMinutes: 0 } };
  }
}

export function release(dir: string, ref: string): void {
  rmSync(fileOf(dir, ref), { force: true });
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
