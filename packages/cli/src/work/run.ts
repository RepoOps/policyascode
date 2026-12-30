import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { PlanTask } from '../plan/tasks.js';
import { fileLeases, type LeaseStore } from './lease-store.js';
import { workerPrompt } from './prompt.js';
import { selectWork, type Pick, type Selection } from './select.js';

export interface WorkDeps {
  git: (cwd: string, args: string[]) => { status: number; stdout: string };
  /** Runs a program in `cwd` with `input` on its stdin, writes its output to `logFile`, and stops it and its children at `timeoutMs`. */
  spawn: (command: string, args: string[], o: { cwd: string; timeoutMs: number; input: string; logFile: string }) => Promise<{ code: number | null; timedOut: boolean }>;
  now: () => number;
  pid: number;
}

export interface GithubChecks {
  openPrCount: (dir: string) => number | null;
  openPrNames: (dir: string, ref: string) => boolean | null;
  greenOnMain: (dir: string) => boolean | null;
}

export interface WorkOptions {
  /** The plan's repo. */
  root: string;
  /** The folder that holds the clones of the repos tasks name. */
  reposDir: string;
  /** Where worker worktrees go. */
  workersDir: string;
  /** Where leases live: shared by every worktree of the plan's repo. */
  leaseDir: string;
  /** Where claims are kept. Left out, they are files in leaseDir. A git ref or the hosted lease lets workers on other machines see them. */
  leases?: LeaseStore;
  max: number;
  allowRepos: string[];
  only: string[];
  cap: number;
  budgetMinutes: number;
  claude: string;
  permissionMode: string;
  /** Today, YYYY-MM-DD. */
  today: string;
}

const storeOf = (o: Pick2<WorkOptions, 'leaseDir' | 'leases'>): LeaseStore => o.leases ?? fileLeases(o.leaseDir);
const slug = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, '_');

/** The folder of a repo by name: the plan's own repo for a task that names none, else a folder of that name under reposDir. */
export function repoDir(o: Pick2<WorkOptions, 'root' | 'reposDir'>, name: string): string | null {
  if (!name || name.toLowerCase() === basename(o.root).toLowerCase()) return o.root;
  if (!existsSync(o.reposDir)) return null;
  const hit = readdirSync(o.reposDir).find((d) => d.toLowerCase() === name.toLowerCase());
  const dir = hit ? join(o.reposDir, hit) : null;
  return dir && existsSync(join(dir, '.git')) ? dir : null;
}
type Pick2<T, K extends keyof T> = { [P in K]: T[P] };

/** Branch names a worker made for a task and the worktree folders already there, so a stopped task is not restarted blindly. */
function existingBranches(o: WorkOptions, tasks: readonly PlanTask[], deps: WorkDeps): Set<string> {
  const out = new Set<string>();
  const dirs = new Set(tasks.map((t) => repoDir(o, t.repo)).filter((d): d is string => !!d));
  for (const d of dirs) {
    const r = deps.git(d, ['branch', '--list', 'worker/*', '--format=%(refname:short)']);
    if (r.status === 0) for (const b of r.stdout.split('\n').map((s) => s.trim()).filter(Boolean)) for (const t of tasks) if (b === `worker/${slug(t.ref)}`) out.add(t.ref);
  }
  return out;
}

/** What a run would start now, and why the rest were skipped. */
export function planWork(o: WorkOptions, tasks: readonly PlanTask[], gh: GithubChecks | null, deps: WorkDeps): Selection {
  const planRepo = basename(o.root);
  return selectWork({
    tasks,
    max: o.max,
    repoOf: (t) => t.repo || planRepo,
    hasClone: (r) => repoDir(o, r === planRepo ? '' : r) !== null,
    leased: storeOf(o).leased(deps.now()),
    branched: existingBranches(o, tasks, deps),
    openPrNames: (t, r) => (gh ? gh.openPrNames(repoDir(o, r === planRepo ? '' : r) ?? o.root, t.ref) : false),
    openPrCount: (r) => (gh ? gh.openPrCount(repoDir(o, r === planRepo ? '' : r) ?? o.root) : 0),
    cap: o.cap,
    green: (r) => (gh ? gh.greenOnMain(repoDir(o, r === planRepo ? '' : r) ?? o.root) : true),
    allowRepos: o.allowRepos,
    only: o.only,
  });
}

export interface WorkerResult {
  ref: string;
  repo: string;
  branch: string;
  path: string;
  outcome: 'finished' | 'stopped-at-budget' | 'failed-to-start' | 'lease-lost';
  checkpoint?: { committed: boolean; file: string };
  detail?: string;
}

async function startOne(o: WorkOptions, p: Pick, deps: WorkDeps): Promise<WorkerResult> {
  const ref = p.task.ref;
  const branch = `worker/${slug(ref)}`;
  const dir = repoDir(o, p.repo === basename(o.root) ? '' : p.repo) ?? o.root;
  const path = join(o.workersDir, `${p.repo}-${slug(ref)}`);
  const base: Omit<WorkerResult, 'outcome'> = { ref, repo: p.repo, branch, path };
  const store = storeOf(o);
  const got = store.acquire(ref, { holder: `worker-${deps.pid}`, pid: deps.pid, ttlMinutes: o.budgetMinutes + 20, now: deps.now });
  if (!got.ok) return { ...base, outcome: 'lease-lost', detail: `held by ${got.holder.holder}` };
  try {
    mkdirSync(o.workersDir, { recursive: true });
    deps.git(dir, ['fetch', 'origin']);
    const head = deps.git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    const from = head.status === 0 && head.stdout.trim() ? head.stdout.trim() : 'origin/main';
    const wt = deps.git(dir, ['worktree', 'add', '-b', branch, path, from]);
    if (wt.status !== 0) return { ...base, outcome: 'failed-to-start', detail: `git worktree add failed: ${wt.stdout.trim().slice(0, 160)}` };
    const prompt = workerPrompt(p.task, { branch, budgetMinutes: o.budgetMinutes, date: o.today });
    const run = await deps.spawn(o.claude, ['-p', '--permission-mode', o.permissionMode], { cwd: path, timeoutMs: o.budgetMinutes * 60_000, input: prompt, logFile: join(o.workersDir, `${p.repo}-${slug(ref)}.log`) });
    if (!run.timedOut) return { ...base, outcome: 'finished', detail: `exit ${run.code}` };
    // stopped at its limit: save what it did, so the budget never throws work away
    deps.git(path, ['add', '-A']);
    const dirty = deps.git(path, ['status', '--porcelain']).stdout.trim().length > 0;
    let committed = false;
    if (dirty) committed = deps.git(path, ['-c', 'user.name=policyascode worker', '-c', 'user.email=worker@localhost', 'commit', '-q', '-m', `checkpoint: ${ref} stopped at the ${o.budgetMinutes} minute budget`]).status === 0;
    const file = join(o.workersDir, `${p.repo}-${slug(ref)}.checkpoint.json`);
    writeFileSync(file, `${JSON.stringify({ ref, repo: p.repo, branch, path, stoppedAt: new Date(deps.now()).toISOString(), budgetMinutes: o.budgetMinutes, committed }, null, 2)}\n`);
    return { ...base, outcome: 'stopped-at-budget', checkpoint: { committed, file } };
  } finally {
    store.release(ref, { holder: `worker-${deps.pid}` });
  }
}

/** Starts the selected workers at once and waits for all of them. */
export async function startWorkers(o: WorkOptions, picks: readonly Pick[], deps: WorkDeps): Promise<WorkerResult[]> {
  return Promise.all(picks.map((p) => startOne(o, p, deps)));
}
