import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { PlanTask } from '../plan/tasks.js';
import { fileLeases, type LeaseStore } from './lease-store.js';
import { workerPrompt } from './prompt.js';
import { appendRecord, buildRecord, parseClaudeOutput, RECORD_PATH, type MachineUse, type PullRequestFacts, type RunFacts } from './record.js';
import { selectWork, type Pick, type Selection } from './select.js';
import { changedAgainst, denyRules, guards, leaseTampering, restoreFromBase, snapshotDir, violationsIn } from './guard.js';

export interface WorkDeps {
  git: (cwd: string, args: string[]) => { status: number; stdout: string };
  /** Runs a program in `cwd` with `input` on its stdin, writes its output to `logFile`, and stops it and its children at `timeoutMs`. */
  spawn: (command: string, args: string[], o: { cwd: string; timeoutMs: number; input: string; logFile: string }) => Promise<{ code: number | null; timedOut: boolean }>;
  now: () => number;
  pid: number;
  /** The machine's cores and memory in use, for the factory record. Left out, read from the operating system. */
  machine?: () => MachineUse;
}

export interface GithubChecks {
  openPrCount: (dir: string) => number | null;
  openPrNames: (dir: string, ref: string) => boolean | null;
  greenOnMain: (dir: string) => boolean | null;
  /** The pull request a worker branch opened, with its checks and reviews. Left out, the record has no pull request. */
  pullRequestFor?: (dir: string, branch: string) => PullRequestFacts | null;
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
  /** The factory record file. Left out, openspec/factory/runs.jsonl in the plan's repo. */
  recordFile?: string;
  /** Where to ask GitHub for the pull request a run opened. Left out, the record has none. */
  gh?: GithubChecks | null;
  /** Words the work section adds to the risky words. */
  extraRisky?: string[];
  /** The policy file, so a worker is kept off it. Default POLICY.md. */
  policyFile?: string;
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
    extraRisky: o.extraRisky ?? [],
  });
}

export interface WorkerResult {
  ref: string;
  repo: string;
  branch: string;
  path: string;
  outcome: 'finished' | 'stopped-at-budget' | 'failed-to-start' | 'lease-lost' | 'guardrail-violation';
  checkpoint?: { committed: boolean; file: string };
  detail?: string;
  /** Protected files the worker changed, put back after the run. */
  violations?: string[];
}

const runIdOf = (ref: string, ms: number, pid: number) => `${slug(ref)}-${ms}-${pid}`;

function machineOf(deps: WorkDeps): MachineUse {
  if (deps.machine) return deps.machine();
  const total = totalmem();
  return { cores: cpus().length, memoryTotalMb: Math.round(total / 1048576), memoryUsedMb: Math.round((total - freemem()) / 1048576) };
}

/** A failure to write the record is never a failure of the run: the work is done, and the record is the second thing. */
function appendSafely(o: WorkOptions, rec: ReturnType<typeof buildRecord>): void {
  try {
    appendRecord(o.recordFile ?? join(o.root, RECORD_PATH), rec);
  } catch {
    /* the record is best effort */
  }
}

interface RunNote {
  ref: string;
  repo: string;
  branch: string;
  dir: string;
  logFile: string;
  startedMs: number;
  ran: 'finished' | 'stopped-at-budget';
  run: { code: number | null; timedOut: boolean };
  /** Ask GitHub for the pull request. A run stopped at its budget has none yet. */
  pr: boolean;
  violations?: string[];
}

/** Writes the one line a run leaves in the factory record: what it cost, read from the assistant's JSON output, and what became of its pull request. */
function writeRunRecord(o: WorkOptions, deps: WorkDeps, n: RunNote): void {
  let log = '';
  try {
    log = readFileSync(n.logFile, 'utf8');
  } catch {
    /* no log: the usage stays unknown */
  }
  let pr: PullRequestFacts | null = null;
  try {
    pr = n.pr && o.gh?.pullRequestFor ? o.gh.pullRequestFor(n.dir, n.branch) : null;
  } catch {
    pr = null;
  }
  const facts: RunFacts = {
    runId: runIdOf(n.ref, n.startedMs, deps.pid), taskRef: n.ref, repo: n.repo, branch: n.branch, startedMs: n.startedMs, endedMs: deps.now(),
    ran: n.ran, exitCode: n.run.code, timedOut: n.run.timedOut, pr, usage: parseClaudeOutput(log), vendor: 'anthropic', machine: machineOf(deps),
    ...(n.violations?.length ? { violations: n.violations } : {}),
  };
  appendSafely(o, buildRecord(facts));
}

/** The lease folder as a repo relative path when it is inside the plan's repo, else null (the default folder is in the git directory). */
function insideRepo(root: string, dir: string): string | null {
  const rel = relative(root, dir).replace(/\\/g, '/');
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : null;
}

/** The lease folder's absolute path as a claude deny rule: a path with two leading slashes is absolute. */
const leaseDenyRule = (dir: string): string => `Edit(//${dir.replace(/\\/g, '/').replace(/^\/+/, '')}/**)`;

/** Checks a worker's worktree against its base after the run. Puts protected files back and returns what it changed, as repo paths and lease files. */
function enforceGuardrails(deps: WorkDeps, cwd: string, base: string, gs: ReturnType<typeof guards>, lease: ReturnType<typeof leaseTampering> | null): string[] {
  const out: string[] = [];
  try {
    const vs = violationsIn(changedAgainst(deps.git, cwd, base), gs);
    if (vs.length) out.push(...restoreFromBase(deps.git, cwd, base, vs));
  } catch {
    /* a check that cannot run leaves the run as it was; the pull request checks and CODEOWNERS still stand */
  }
  if (lease?.files.length) {
    out.push(...lease.files.map((f) => `lease folder: ${f}`));
    try {
      lease.restore();
    } catch {
      /* the lease is released at the end of the run anyway */
    }
  }
  return out;
}

async function startOne(o: WorkOptions, p: Pick, deps: WorkDeps, siblings: ReadonlySet<string> = new Set()): Promise<WorkerResult> {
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
    if (wt.status !== 0) {
      const t = deps.now();
      appendSafely(o, buildRecord({ runId: runIdOf(ref, t, deps.pid), taskRef: ref, repo: p.repo, branch, startedMs: t, endedMs: t, ran: 'failed-to-start', exitCode: null, timedOut: false, pr: null, usage: parseClaudeOutput(''), vendor: 'anthropic', machine: machineOf(deps) }));
    }
    if (wt.status !== 0) return { ...base, outcome: 'failed-to-start', detail: `git worktree add failed: ${wt.stdout.trim().slice(0, 160)}` };
    const rel = insideRepo(o.root, o.leaseDir);
    const gs = guards({ ...(o.policyFile ? { policyFile: o.policyFile } : {}), ...(rel ? { leaseDirRel: rel } : {}) });
    const leaseBefore = store.mode === 'file' ? snapshotDir(o.leaseDir) : null;
    const prompt = workerPrompt(p.task, { branch, budgetMinutes: o.budgetMinutes, date: o.today, ...(o.policyFile ? { policyFile: o.policyFile } : {}) });
    const logFile = join(o.workersDir, `${p.repo}-${slug(ref)}.log`);
    const startedMs = deps.now();
    const deny = [...denyRules(gs), ...(store.mode === 'file' ? [leaseDenyRule(o.leaseDir)] : [])];
    const run = await deps.spawn(o.claude, ['-p', '--output-format', 'json', '--permission-mode', o.permissionMode, '--disallowedTools', ...deny], { cwd: path, timeoutMs: o.budgetMinutes * 60_000, input: prompt, logFile });
    // the guardrails: a protected file the worker changed is put back, and the run ends failed with the files named
    const violations = enforceGuardrails(deps, path, from, gs, leaseBefore ? leaseTampering(leaseBefore, `${slug(ref)}.json`, siblings) : null);
    const note = (ran: 'finished' | 'stopped-at-budget', pr: boolean) => writeRunRecord(o, deps, { ref, repo: p.repo, branch, dir, logFile, startedMs, ran, run, pr, violations });
    if (violations.length && !run.timedOut) {
      note('finished', true);
      return { ...base, outcome: 'guardrail-violation', detail: `changed ${violations.join(', ')}; put back. Do not merge a pull request this worker opened until it is checked`, violations };
    }
    if (!run.timedOut) {
      note('finished', true);
      return { ...base, outcome: 'finished', detail: `exit ${run.code}` };
    }
    // stopped at its limit: save what it did, so the budget never throws work away
    deps.git(path, ['add', '-A']);
    const dirty = deps.git(path, ['status', '--porcelain']).stdout.trim().length > 0;
    let committed = false;
    if (dirty) committed = deps.git(path, ['-c', 'user.name=policyascode worker', '-c', 'user.email=worker@localhost', 'commit', '-q', '-m', `checkpoint: ${ref} stopped at the ${o.budgetMinutes} minute budget`]).status === 0;
    const file = join(o.workersDir, `${p.repo}-${slug(ref)}.checkpoint.json`);
    writeFileSync(file, `${JSON.stringify({ ref, repo: p.repo, branch, path, stoppedAt: new Date(deps.now()).toISOString(), budgetMinutes: o.budgetMinutes, committed }, null, 2)}\n`);
    note('stopped-at-budget', false);
    return { ...base, outcome: 'stopped-at-budget', checkpoint: { committed, file }, ...(violations.length ? { violations, detail: `changed ${violations.join(', ')}; put back` } : {}) };
  } finally {
    store.release(ref, { holder: `worker-${deps.pid}` });
  }
}

/** Starts the selected workers at once and waits for all of them. */
export async function startWorkers(o: WorkOptions, picks: readonly Pick[], deps: WorkDeps): Promise<WorkerResult[]> {
  const siblings = new Set(picks.map((p) => `${slug(p.task.ref)}.json`));
  return Promise.all(picks.map((p) => startOne(o, p, deps, siblings)));
}
