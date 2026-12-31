import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { lastSeen, type Lease } from './lease.js';
import { fileLeases, type LeaseStore } from './lease-store.js';
import { coordinationCacheDir } from './coordination.js';
import type { ClaimRow, ClaimsSnapshot } from '../plan/page/types.js';
import { shortChange, type PlanTask } from '../plan/tasks.js';

/**
 * Session claims (PromptReports wp-201 group 25). A session says what it is working on, so a second session, in another worktree, another
 * clone or another repo, sees it and does not build the same thing. A claim is a lease (work/lease.ts) in the same store a worker asks
 * for through `openLeases`, so a worker, `work up` and the claim hook all take claims one way. Two kinds of lease:
 *
 *   session:<id>   the session's own record: branch, repo, the tasks and files it expects to touch, a heartbeat. It is never contested.
 *   <task ref>     a plan task ("wp-201 25.3"). One holder only; a second session asking for it is told who holds it.
 *
 * Claims are advisory unless a `session.claim` rule in POLICY.md says deny (see hook/claims.ts). Nothing here writes a file in the repo:
 * the file store lives in the git common directory, and the remote store is a ref.
 */

/** Minutes without a heartbeat after which a claim is stale and can be replaced. A prompt or a tool call in the session renews it. */
export const CLAIM_TTL_MINUTES = 30;

export const SESSION_PREFIX = 'session:';

export interface ClaimMeta {
  kind: 'session' | 'task';
  session: string;
  /** The repo folder name, to tell repos apart in a workspace. */
  repo: string;
  branch: string;
  machine: string;
  /** Plan task refs the session expects to touch. */
  tasks: string[];
  /** The text of those tasks, for finding the same work planned in another repo. */
  titles: string[];
  /** Paths the session expects to touch, as far as it knows. */
  files: string[];
}

export interface ClaimRecord {
  ref: string;
  holder: string;
  /** Last heartbeat, ISO. */
  seen: string;
  ageMinutes: number;
  meta: ClaimMeta | null;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The claim data of a lease, or null when the lease carries none (a worker's lease). Pure. */
export function metaOf(l: Lease): ClaimMeta | null {
  const m = l.meta;
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  if ((o.kind !== 'session' && o.kind !== 'task') || typeof o.session !== 'string') return null;
  return {
    kind: o.kind,
    session: o.session,
    repo: typeof o.repo === 'string' ? o.repo : '',
    branch: typeof o.branch === 'string' ? o.branch : '',
    machine: typeof o.machine === 'string' ? o.machine : '',
    tasks: isStrings(o.tasks) ? o.tasks : [],
    titles: isStrings(o.titles) ? o.titles : [],
    files: isStrings(o.files) ? o.files : [],
  };
}

export function toRecord(l: Lease, now: number): ClaimRecord {
  return { ref: l.ref, holder: l.holder, seen: new Date(lastSeen(l)).toISOString(), ageMinutes: Math.max(0, Math.round((now - lastSeen(l)) / 60_000)), meta: metaOf(l) };
}

/** The live claims of a store, newest heartbeat first. A store that cannot list (the hosted lease) gives none. */
export function liveClaims(store: LeaseStore, now: number): ClaimRecord[] {
  const held = store.held?.(now) ?? [];
  return held.map((l) => toRecord(l, now)).sort((a, b) => Date.parse(b.seen) - Date.parse(a.seen));
}

/** The holder name a session uses in a lease. */
export const holderOf = (sessionId: string): string => `session ${sessionId}`;

const cap = (xs: readonly string[], n: number): string[] => xs.slice(0, n);

export interface Mine {
  session: string;
  repo: string;
  branch: string;
  machine: string;
  tasks: readonly PlanTask[];
  files: readonly string[];
}

const metaFor = (kind: 'session' | 'task', m: Mine, tasks: readonly PlanTask[]): ClaimMeta => ({
  kind, session: m.session, repo: m.repo, branch: m.branch, machine: m.machine,
  tasks: cap(tasks.map((t) => t.ref), 20), titles: cap(tasks.map((t) => t.text.slice(0, 160)), 20), files: cap(m.files, 40),
});

export interface Taken { task: PlanTask; ok: boolean; holder?: ClaimRecord }

/**
 * Writes the session's own record, or renews it when it is already there (the heartbeat). Never contested, and never an error: a store
 * that cannot be reached leaves the session without a claim and says why.
 */
export function writeSession(store: LeaseStore, m: Mine, now: number): { ok: boolean; why?: string } {
  const ref = `${SESSION_PREFIX}${m.session}`;
  const who = { holder: holderOf(m.session), pid: process.pid, ttlMinutes: CLAIM_TTL_MINUTES, now: () => now, meta: metaFor('session', m, m.tasks) as unknown as Record<string, unknown> };
  if (store.renew?.(ref, who)) return { ok: true };
  const r = store.acquire(ref, who);
  if (r.ok) return { ok: true };
  // the same session coming back to a lease it holds, on a store that cannot renew
  if (r.holder.holder === who.holder) return { ok: true };
  return { ok: false, why: `${r.holder.holder}` };
}

/**
 * Claims each plan task the session says it is working on. A task another live session holds is not taken; the holder comes back in
 * the result. A task the session already holds is renewed. A claim held under the same session is never a conflict.
 */
export function claimTasks(store: LeaseStore, m: Mine, tasks: readonly PlanTask[], now: number): Taken[] {
  const out: Taken[] = [];
  for (const task of tasks) {
    const who = { holder: holderOf(m.session), pid: process.pid, ttlMinutes: CLAIM_TTL_MINUTES, now: () => now, meta: metaFor('task', m, [task]) as unknown as Record<string, unknown> };
    if (store.renew?.(task.ref, who)) { out.push({ task, ok: true }); continue; }
    const r = store.acquire(task.ref, who);
    if (r.ok || r.holder.holder === who.holder) out.push({ task, ok: true });
    else out.push({ task, ok: false, holder: toRecord(r.holder, now) });
  }
  return out;
}

/** Lets go of everything the session holds: its record and each task it claimed. */
export function releaseSession(store: LeaseStore, sessionId: string, now: number): number {
  const mine = holderOf(sessionId);
  let n = 0;
  for (const l of store.held?.(now) ?? []) {
    if (l.holder !== mine) continue;
    store.release(l.ref, { holder: mine });
    n += 1;
  }
  return n;
}

// ---- which plan tasks a prompt names ----

const CHANGE_ID = /\b([a-z][a-z0-9]*)-?(\d+)\b/gi;
const NUM = /\b(\d+\.\d+[a-z]?)\b/g;
const TASK_ID = /\bt-[0-9a-f]{6}\b/g;

/**
 * The open plan tasks a piece of text names. A number such as 25.3 counts only when the text also names the change (wp-201, wp201), or
 * says "task" or "tasks" before the numbers, or when exactly one change has the number; a bare "1.2" in a sentence about a version is
 * not a claim. A number two changes share and the text does not settle is left out, never guessed. A task id (t-1a2b3c) always counts.
 * Pure.
 */
export function tasksNamed(text: string, plan: readonly PlanTask[]): PlanTask[] {
  const open = plan.filter((t) => !t.done);
  const found = new Map<string, PlanTask>();
  for (const id of text.match(TASK_ID) ?? []) {
    const t = open.find((x) => x.id === id);
    if (t) found.set(t.ref, t);
  }
  const changes = new Set<string>();
  for (const m of text.matchAll(CHANGE_ID)) changes.add(`${m[1]!.toLowerCase()}-${m[2]}`);
  const saysTask = /\btasks?\b/i.test(text);
  const named = [...changes].filter((c) => open.some((t) => shortChange(t.change) === c));
  for (const m of text.matchAll(NUM)) {
    const num = m[1]!;
    let cands = open.filter((t) => t.num === num);
    if (named.length) cands = cands.filter((t) => named.includes(shortChange(t.change)));
    else if (!saysTask) continue;
    if (cands.length === 1) found.set(cands[0]!.ref, cands[0]!);
  }
  return [...found.values()];
}

// ---- other repos in the workspace (25.4) ----

/**
 * The git common directory of a working folder, read from the files and not by running git, so scanning a folder of many repos costs no
 * process per repo. `.git` is a folder (a clone), or a file `gitdir: <path>` (a worktree) whose folder names the common one in `commondir`.
 */
export function commonDirFs(dir: string): string | null {
  try {
    const g = join(dir, '.git');
    const st = statSync(g);
    if (st.isDirectory()) return resolve(g);
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(g, 'utf8'));
    if (!m?.[1]) return null;
    const gd = resolve(dir, m[1].trim());
    try {
      return resolve(gd, readFileSync(join(gd, 'commondir'), 'utf8').trim());
    } catch {
      return gd;
    }
  } catch {
    return null;
  }
}

export interface Workspace {
  /** Folders of git repos besides this one, each a repo root. */
  repos: string[];
}

const hasGit = (dir: string): boolean => existsSync(join(dir, '.git'));

/** The file a person names repos in once: `{ "repos": ["C:/Projects/a", "C:/Projects/b"] }`. */
export const workspaceFile = (home: string = homedir()): string => join(home, '.policyascode', 'workspace.json');

/**
 * The other repos of the workspace: the repos named in `~/.policyascode/workspace.json`, else the sibling folders of this repo that hold
 * a `.git`. A worktree of this same repo is not another repo (it shares the git common directory, which `sameRepo` tells). Reads folders
 * and one file; makes no network call.
 */
export function workspaceRepos(root: string, o: { home?: string; sameRepo?: (dir: string) => boolean; list?: (dir: string) => string[] } = {}): string[] {
  const me = resolve(root);
  const named: string[] = [];
  try {
    const f = workspaceFile(o.home);
    if (existsSync(f)) {
      const v = JSON.parse(readFileSync(f, 'utf8')) as { repos?: unknown };
      if (isStrings(v.repos)) named.push(...v.repos.map((r) => resolve(r)));
    }
  } catch { /* an unreadable file names nothing */ }
  const siblings: string[] = [];
  if (!named.length) {
    const parent = dirname(me);
    const names = o.list ? o.list(parent) : listDirs(parent);
    siblings.push(...names.map((n) => join(parent, n)));
  }
  return [...new Set([...named, ...siblings])].slice(0, 200).filter((d) => resolve(d) !== me && hasGit(d) && !(o.sameRepo?.(d) ?? false));
}

function listDirs(parent: string): string[] {
  try {
    return readdirSync(parent).filter((n) => { try { return statSync(join(parent, n)).isDirectory(); } catch { return false; } });
  } catch {
    return [];
  }
}

const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'for', 'on', 'with', 'is', 'it', 'as', 'at', 'by', 'or', 'that', 'this']);

/** The words of a task's text that tell it from others, lowercase, no plan numbering or punctuation. Pure. */
export function words(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/`[^`]*`/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));
}

/** How alike two tasks are, 0 to 1: shared words over all words. Pure. */
export function likeness(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both);
}

/** Tasks this alike are one piece of work planned twice. A plain majority of the words is too loose; this is close to the same sentence. */
export const SAME_WORK = 0.8;

export interface Duplicate {
  /** My task. */
  task: string;
  title: string;
  /** The claim in another repo that holds the same work. */
  repo: string;
  claimant: string;
  theirTask: string;
  theirTitle: string;
  likeness: number;
}

/**
 * Flags a task a session is about to take that another repo's live claim already holds, by the text of the task: the same feature
 * planned in two repos, found before it is built twice. `others` is each other repo's live claims. Pure.
 */
export function duplicatesAcross(mine: readonly PlanTask[], others: ReadonlyArray<{ repo: string; claims: readonly ClaimRecord[] }>): Duplicate[] {
  const out: Duplicate[] = [];
  for (const t of mine) {
    for (const o of others) {
      for (const c of o.claims) {
        if (!c.meta || c.meta.kind !== 'task') continue;
        c.meta.titles.forEach((title, i) => {
          const s = likeness(t.text, title);
          if (s >= SAME_WORK) out.push({ task: t.ref, title: t.text.slice(0, 120), repo: o.repo, claimant: c.holder, theirTask: c.meta!.tasks[i] ?? c.ref, theirTitle: title.slice(0, 120), likeness: Math.round(s * 100) / 100 });
        });
      }
    }
  }
  return out;
}

// ---- the snapshot for the plan page (25.6) ----

const parseLease = (text: string): Lease | null => {
  try {
    const l = JSON.parse(text.trim().split('\n')[0] ?? '') as Lease;
    return l && typeof l.ref === 'string' && typeof l.holder === 'string' && typeof l.takenAt === 'string' && typeof l.ttlMinutes === 'number' ? l : null;
  } catch {
    return null;
  }
};

/** The lease refs a git folder already holds, with no fetch. */
function refLeases(git: (args: string[]) => { status: number; stdout: string }, now: number): Lease[] {
  const r = git(['for-each-ref', '--format=%(contents:subject)', 'refs/policyascode/leases']);
  if (r.status !== 0) return [];
  return r.stdout.split('\n').map(parseLease).filter((l): l is Lease => !!l && now - lastSeen(l) < l.ttlMinutes * 60_000);
}

/**
 * The claims this machine can see at `now`, for the plan page's "being worked on now" list: the file claims of the plan's git common
 * directory, the lease refs the repo and a named coordination repo's cache already hold. It fetches nothing and writes nothing, so a
 * build stays offline. Rows are sorted by the newest heartbeat, and the snapshot carries its time.
 */
export function claimsSnapshot(root: string, o: { now: number; git: (cwd: string, args: string[]) => { status: number; stdout: string }; home?: string; coordinationRepo?: string | null }): ClaimsSnapshot {
  const common = (() => {
    const r = o.git(root, ['rev-parse', '--git-common-dir']);
    const c = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
    return c ? resolve(root, c) : join(root, '.git');
  })();
  const leases: Lease[] = [...fileLeases(join(common, 'policyascode', 'leases')).held?.(o.now) ?? [], ...refLeases((a) => o.git(root, a), o.now)];
  const sources = ['claims files in the git directory', 'lease refs already fetched'];
  if (o.coordinationRepo) {
    const dir = coordinationCacheDir(o.coordinationRepo, o.home);
    if (existsSync(join(dir, 'HEAD'))) { leases.push(...refLeases((a) => o.git(dir, a), o.now)); sources.push(`the cache of ${o.coordinationRepo}`); }
  }
  const seen = new Set<string>();
  const rows: ClaimRow[] = [];
  const sessionsWithTask = new Set(leases.map((l) => metaOf(l)).filter((m): m is ClaimMeta => !!m && m.kind === 'task').map((m) => m.session));
  for (const l of leases) {
    const m = metaOf(l);
    if (!m) continue;
    const key = `${l.ref}\n${l.holder}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (m.kind === 'session' && sessionsWithTask.has(m.session)) continue;
    rows.push({ task: m.kind === 'task' ? l.ref : '(no task named)', title: m.kind === 'task' ? (m.titles[0] ?? '') : '', session: m.session, repo: m.repo, branch: m.branch, seen: new Date(lastSeen(l)).toISOString() });
  }
  rows.sort((a, b) => Date.parse(b.seen) - Date.parse(a.seen) || a.task.localeCompare(b.task));
  return { at: new Date(o.now).toISOString(), source: sources.join(', '), rows };
}
