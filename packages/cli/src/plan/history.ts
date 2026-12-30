import { spawnSync } from 'node:child_process';
import { parseTaskLine, shortChange } from './tasks.js';

// When each task was added and finished, from the git history of the plan's task files. Read only: it runs `git log` and
// `git rev-parse` with no shell and no network. A shallow clone, or no git, gives no history and the command says so.

export interface Finish {
  at: string;
  sha: string;
  subject: string;
}

export interface History {
  /** The commit that first had the task's line as open, by task ref. */
  added: Record<string, string>;
  /** The commit that ticked the task, by task ref. A task reopened loses its finish until it is ticked again. */
  finished: Record<string, Finish>;
}

/**
 * Parses `git log --reverse -p -U0 --format=@@@%H<TAB>%cI<TAB>%s` over openspec/changes/<change>/tasks.md. Oldest commits come
 * first, so the last event for a task is the one that stays. A text change while ticked is not a finish. Pure.
 */
export function parseHistory(log: string): History {
  const added: Record<string, string> = {};
  const finished: Record<string, Finish> = {};
  let cur: { sha: string; at: string; subject: string } | null = null;
  let change: string | null = null;
  let removed = new Map<string, 'open' | 'done'>();
  for (const raw of log.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('@@@')) {
      const [sha = '', iso = '', ...subject] = line.slice(3).split('\t');
      const t = Date.parse(iso);
      cur = Number.isNaN(t) ? null : { sha: sha.slice(0, 10), at: new Date(t).toISOString(), subject: subject.join('\t').slice(0, 200) };
      change = null;
      removed = new Map();
      continue;
    }
    if (!cur) continue;
    const f = /^\+\+\+ b\/openspec\/changes\/([^/]+)\/tasks\.md$/.exec(line);
    if (f?.[1]) {
      change = f[1];
      removed = new Map();
      continue;
    }
    if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      if (line.startsWith('+++ ')) change = null;
      continue;
    }
    if (!change) continue;
    const gone = /^-- \[( |x|X)\] (.*)$/.exec(line);
    if (gone?.[2]) {
      const n = parseTaskLine(gone[2])?.num;
      if (n) removed.set(`${shortChange(change)} ${n}`, gone[1] === ' ' ? 'open' : 'done');
      continue;
    }
    const m = /^\+- \[( |x|X)\] (.*)$/.exec(line);
    if (!m?.[2]) continue;
    const num = parseTaskLine(m[2])?.num;
    if (!num) continue;
    const key = `${shortChange(change)} ${num}`;
    const was = removed.get(key);
    if (was === undefined && m[1] === ' ' && !added[key]) added[key] = cur.at;
    if (m[1] === ' ') {
      if (was === 'done') delete finished[key];
      continue;
    }
    if (was === 'done') continue;
    finished[key] = { at: cur.at, sha: cur.sha, subject: cur.subject };
  }
  return { added, finished };
}

const git = (root: string, args: string[]): string | null => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
};

/**
 * The history of the plan under `root` for the last `sinceDays` days (default 8: the pace needs 7 and the recent list 3, and a
 * transition inside the window carries its own old state, so nothing older is read), or null when git is missing, the folder is
 * not a repo, or the clone is shallow. Reading the whole history of a large plan takes minutes.
 */
export function readHistory(root: string, sinceDays = 8): History | null {
  if (git(root, ['rev-parse', '--git-dir']) === null) return null;
  if (git(root, ['rev-parse', '--is-shallow-repository'])?.trim() === 'true') return null;
  const log = git(root, ['log', '--reverse', '-p', '-U0', '--no-color', '--no-renames', `--since=${sinceDays}.days.ago`, '--format=@@@%H%x09%cI%x09%s', '--', ':(glob)openspec/changes/*/tasks.md']);
  return log === null ? null : parseHistory(log);
}

/** The newest commit's short id, time and subject, or null. */
export function headCommit(root: string): { sha: string; at: string; subject: string } | null {
  const out = git(root, ['log', '-n', '1', '--format=%H%x09%cI%x09%s']);
  if (!out) return null;
  const [sha = '', at = '', ...subject] = out.trim().split('\t');
  return sha && at ? { sha: sha.slice(0, 10), at: new Date(at).toISOString(), subject: subject.join('\t').slice(0, 140) } : null;
}

/** Tasks added and finished per day over the last `days` UTC days ending at the newest day with an event. Pure. */
export function pace(h: History, days = 7): { end: string; days: number; addedPerDay: number; finishedPerDay: number; finished: number; added: number } | null {
  const stamps = [...Object.values(h.added), ...Object.values(h.finished).map((f) => f.at)].map((s) => s.slice(0, 10)).sort();
  const end = stamps[stamps.length - 1];
  if (!end) return null;
  const from = new Date(Date.parse(`${end}T00:00:00Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const within = (iso: string) => iso.slice(0, 10) >= from && iso.slice(0, 10) <= end;
  const added = Object.values(h.added).filter(within).length;
  const finished = Object.values(h.finished).filter((f) => within(f.at)).length;
  return { end, days, added, finished, addedPerDay: added / days, finishedPerDay: finished / days };
}
