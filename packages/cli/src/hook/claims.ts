import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { parsePolicy } from '../parse/index.js';
import { readPlan, type PlanTask } from '../plan/tasks.js';
import { claimTasks, commonDirFs, duplicatesAcross, holderOf, liveClaims, SESSION_PREFIX, tasksNamed, workspaceRepos, writeSession, type ClaimRecord, type Duplicate, type Mine, type Taken } from '../work/claims.js';
import { openLeases } from '../work/coordination.js';
import { readOrchestration } from '../work/orchestration.js';
import { fileLeases, type Claim, type LeaseStore, type Who } from '../work/lease-store.js';
import { readSettings, refsIn } from '../work/session-record.js';
import type { Lease } from '../work/lease.js';

/**
 * The claim hook (PromptReports wp-201 25.2, 25.3, 25.7 and 29.7). On Claude Code's `SessionStart` and `UserPromptSubmit` events it
 * writes the session's claim, says what the other sessions are doing, and, when a POLICY.md rule says so, refuses a prompt that would
 * take a task another session holds.
 *
 *   - It uses the one claim function (`openLeases`, work/coordination.ts) that `work` and `work up` use, so a session and a worker never
 *     take one task. With no coordination repo named the claim is a file in the git common directory: no network, no file in the repo.
 *     With one named, the claim is also a git ref there, so other machines see it; each git call then has a short timeout and a failure
 *     leaves the local claim in force.
 *   - It never blocks unless a `session.claim` rule in POLICY.md says deny. Every failure (no git, no policy, a store that cannot be
 *     written, a broken plan) gives no output and lets the prompt go.
 *   - The briefing reads other sessions' claims and, for overlapping branches, the remote branches as of the last fetch. The one
 *     network call outside a named coordination repo is `git fetch origin` with a short timeout, made at most once in five minutes.
 */

export type RunGit = (cwd: string, args: string[], timeoutMs?: number) => { status: number; stdout: string };

export const realGit: RunGit = (cwd, args, timeoutMs = 10_000) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}` };
};

export interface ClaimDeps {
  git: RunGit;
  now: () => number;
  home: string;
  machine: string;
  /** Minutes between two fetches of the remote for the overlap check. */
  fetchEveryMinutes: number;
  /** Milliseconds a fetch, or one git call on a coordination repo, may take. */
  networkTimeoutMs: number;
  /** Minutes between two writes of the claim to the coordination repo. The local claim is renewed at every prompt. */
  remoteBeatMinutes: number;
}

export const realDeps = (): ClaimDeps => ({ git: realGit, now: Date.now, home: homedir(), machine: hostname(), fetchEveryMinutes: 5, networkTimeoutMs: 6_000, remoteBeatMinutes: 5 });

/** What the hook answers: a block, or text for the agent. Both absent means print nothing. */
export interface ClaimAnswer {
  event: 'SessionStart' | 'UserPromptSubmit';
  /** The briefing, for the agent. */
  context?: string;
  /** Set when a `session.claim` deny rule refuses the prompt. */
  block?: string;
}

// ---- a layered store: a named coordination repo first, the local file second ----

/**
 * Claims in more than one store, asked in order. A store that holds the task for someone else decides; a store that cannot be reached is
 * skipped; the claim stands when at least one store took it. So the claim function is `openLeases` for each route, and the hook only
 * decides how many routes it uses.
 */
export function layeredLeases(stores: readonly LeaseStore[]): LeaseStore {
  const reached = (l: Lease) => !l.holder.startsWith('unknown (');
  return {
    mode: stores[0]?.mode ?? 'file',
    acquire(ref: string, who: Who): Claim {
      let took = false;
      let lost: Claim | null = null;
      const mine: LeaseStore[] = [];
      for (const s of stores) {
        const r = s.acquire(ref, who);
        if (r.ok) { took = true; mine.push(s); }
        else if (r.holder.holder === who.holder) took = true;
        else if (reached(r.holder)) { lost = r; break; }
      }
      if (lost) {
        // let go of what an earlier store gave, so a task held elsewhere is not half held here
        for (const s of mine) s.release(ref, who);
        return lost;
      }
      return took ? { ok: true } : { ok: false, holder: { ref, holder: 'unknown (no store could be written)', pid: 0, takenAt: new Date((who.now ?? Date.now)()).toISOString(), ttlMinutes: 1 } };
    },
    release: (ref, who) => stores.forEach((s) => s.release(ref, who)),
    renew: (ref, who) => stores.map((s) => s.renew?.(ref, who) ?? false).some(Boolean),
    leased: (now) => new Set(stores.flatMap((s) => [...s.leased(now)])),
    held: (now) => {
      const seen = new Set<string>();
      const out: Lease[] = [];
      for (const s of stores) for (const l of s.held?.(now) ?? []) {
        const k = `${l.ref}\n${l.holder}`;
        if (!seen.has(k)) { seen.add(k); out.push(l); }
      }
      return out;
    },
  };
}

// ---- state kept for a session in the git common directory ----

interface State {
  tasks: string[];
  remoteBeatAt: number;
}

const stateDir = (common: string) => join(common, 'policyascode', 'claims');
const stateFile = (common: string, session: string) => join(stateDir(common), `${session.replace(/[^A-Za-z0-9._-]+/g, '_')}.json`);

function readState(common: string, session: string): State {
  try {
    const v = JSON.parse(readFileSync(stateFile(common, session), 'utf8')) as Partial<State>;
    return { tasks: Array.isArray(v.tasks) ? v.tasks.filter((x): x is string => typeof x === 'string') : [], remoteBeatAt: typeof v.remoteBeatAt === 'number' ? v.remoteBeatAt : 0 };
  } catch {
    return { tasks: [], remoteBeatAt: 0 };
  }
}

function writeState(common: string, session: string, s: State): void {
  try {
    mkdirSync(stateDir(common), { recursive: true });
    writeFileSync(stateFile(common, session), `${JSON.stringify(s)}\n`);
  } catch { /* the state is a convenience */ }
}

const fetchStamp = (common: string) => join(common, 'policyascode', 'claims-fetched.json');

// ---- the overlap of branches (25.3) ----

export interface Overlap {
  branch: string;
  files: string[];
}

/** Which of the other branches change a file this session changes. Pure. */
export function overlapping(mine: readonly string[], others: Readonly<Record<string, readonly string[]>>): Overlap[] {
  const me = new Set(mine.map((f) => f.replace(/\\/g, '/')));
  const out: Overlap[] = [];
  for (const [branch, files] of Object.entries(others)) {
    const both = [...new Set(files.map((f) => f.replace(/\\/g, '/')))].filter((f) => me.has(f)).sort();
    if (both.length) out.push({ branch, files: both });
  }
  return out.sort((a, b) => b.files.length - a.files.length || a.branch.localeCompare(b.branch));
}

const lines = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter(Boolean);

/** The remote branch work is compared against: origin's own default, else origin/main or origin/master. */
function baseRef(git: (a: string[]) => { status: number; stdout: string }): string | null {
  const head = git(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
  if (head.status === 0 && head.stdout.trim()) return head.stdout.trim();
  for (const c of ['origin/main', 'origin/master']) if (git(['rev-parse', '--verify', '-q', c]).status === 0) return c;
  return null;
}

const FRESH_DAYS = 14;
const MAX_BRANCHES = 20;

/**
 * The remote branches that change a file the current branch changes. `git fetch` is made at most every `fetchEveryMinutes` with a short
 * timeout (its failure is not an error: the branches already fetched are read); the rest is `git diff --name-only` between local refs.
 */
export function branchOverlaps(root: string, common: string, deps: ClaimDeps, mineFiles: readonly string[]): Overlap[] {
  const git = (a: string[], t?: number) => deps.git(root, a, t);
  const base = baseRef(git);
  if (!base) return [];
  const now = deps.now();
  let last = 0;
  try { last = (JSON.parse(readFileSync(fetchStamp(common), 'utf8')) as { at?: number }).at ?? 0; } catch { /* never fetched */ }
  if (now - last >= deps.fetchEveryMinutes * 60_000) {
    git(['fetch', '--quiet', '--prune', 'origin'], deps.networkTimeoutMs);
    try { mkdirSync(dirname(fetchStamp(common)), { recursive: true }); writeFileSync(fetchStamp(common), JSON.stringify({ at: now })); } catch { /* a stamp is a convenience */ }
  }
  const cur = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const mine = new Set(mineFiles);
  if (!mine.size) return [];
  const refs = lines(git(['for-each-ref', '--sort=-committerdate', '--format=%(refname:short) %(committerdate:unix)', 'refs/remotes/origin']).stdout);
  const others: Record<string, string[]> = {};
  let n = 0;
  for (const line of refs) {
    const [name = '', stamp = '0'] = line.split(' ');
    if (!name || name === 'origin' || name === base || name === 'origin/HEAD' || name === `origin/${cur}`) continue;
    if (now / 1000 - Number(stamp) > FRESH_DAYS * 86_400) continue;
    if (n >= MAX_BRANCHES) break;
    n += 1;
    const d = git(['diff', '--name-only', `${base}...${name}`]);
    if (d.status === 0) others[name.replace(/^origin\//, '')] = lines(d.stdout);
  }
  return overlapping([...mine], others);
}

// ---- the briefing ----

const ago = (m: number): string => (m < 1 ? 'just now' : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`);
const short = (id: string): string => id.slice(0, 8);

export interface Briefing {
  text: string;
  /** True when there is something to say. */
  any: boolean;
}

/** The text an agent reads at a prompt. Pure. */
export function briefing(o: { mySession: string; sessions: readonly ClaimRecord[]; refused: readonly Taken[]; overlaps: readonly Overlap[]; duplicates: readonly Duplicate[]; warnings: readonly string[] }): Briefing {
  const out: string[] = [];
  const others = o.sessions.filter((c) => c.ref.startsWith(SESSION_PREFIX) && c.holder !== holderOf(o.mySession));
  if (others.length) {
    out.push('Other sessions working now (from their claims):');
    for (const c of others) {
      const m = c.meta;
      const tasks = m && m.tasks.length ? `; tasks ${m.tasks.join(', ')}` : '';
      out.push(`- session ${short(m?.session ?? c.ref)} on ${m?.repo || 'a repo'}${m?.branch ? `, branch ${m.branch}` : ''}${tasks}; last heartbeat ${ago(c.ageMinutes)}`);
    }
  }
  for (const r of o.refused) {
    const h = r.holder;
    out.push(`Task ${r.task.ref} is claimed by ${h ? `session ${short(h.meta?.session ?? h.holder)}${h.meta?.branch ? ` on branch ${h.meta.branch}` : ''}, last heartbeat ${ago(h.ageMinutes)}` : 'another session'}. Pick another task, or ask the person.`);
  }
  if (o.overlaps.length) {
    out.push('Remote branches that change the same files as this one:');
    for (const x of o.overlaps) out.push(`- ${x.branch}: ${x.files.slice(0, 5).join(', ')}${x.files.length > 5 ? `, and ${x.files.length - 5} more` : ''}`);
  }
  for (const d of o.duplicates) out.push(`Task ${d.task} looks like the work ${d.claimant} holds in ${d.repo} (${d.theirTask}: ${d.theirTitle}). Check before building it twice.`);
  out.push(...o.warnings);
  return { text: out.length ? `policyascode claims\n${out.join('\n')}\nClaims are advisory unless POLICY.md has a session.claim deny rule.` : '', any: out.length > 0 };
}

// ---- the hook itself ----

function commonDirOf(root: string, git: RunGit): string {
  const fs = commonDirFs(root);
  if (fs) return fs;
  const r = git(root, ['rev-parse', '--git-common-dir']);
  const c = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
  return c ? resolve(root, c) : join(root, '.git');
}

const shared = (common: string) => join(common, 'policyascode', 'leases');

/** Files the working folder has changed, from `git status` and the diff against the base. Never throws. */
function changedFiles(root: string, git: RunGit, base: string | null): string[] {
  const out = new Set<string>();
  const st = git(root, ['status', '--porcelain', '-uall']);
  // porcelain lines start with two status letters and a space; they are not trimmed
  if (st.status === 0) for (const l of st.stdout.split('\n')) if (l.length > 3) out.add(l.slice(3).replace(/\r$/, '').replace(/^"|"$/g, '').split(' -> ').pop()!);
  if (base) {
    const d = git(root, ['diff', '--name-only', `${base}...HEAD`]);
    if (d.status === 0) for (const f of lines(d.stdout)) out.add(f);
  }
  return [...out].slice(0, 200);
}

/**
 * Handles one SessionStart or UserPromptSubmit event. Returns what to say, or null to say nothing. Never throws.
 * `file` is the policy file name, POLICY.md by default.
 */
export function claimsHook(input: Record<string, unknown>, root: string, file = 'POLICY.md', deps: ClaimDeps = realDeps()): ClaimAnswer | null {
  try {
    return claimsHookUnsafe(input, root, file, deps);
  } catch {
    return null;
  }
}

function claimsHookUnsafe(input: Record<string, unknown>, root: string, file: string, deps: ClaimDeps): ClaimAnswer | null {
  const event = input.hook_event_name;
  if (event !== 'SessionStart' && event !== 'UserPromptSubmit') return null;
  const session = typeof input.session_id === 'string' && input.session_id ? input.session_id : null;
  if (!session) return null;
  if (!existsSync(join(root, '.git'))) return null;
  const now = deps.now();
  const git: RunGit = deps.git;
  const common = commonDirOf(root, git);
  const repo = basename(common) === '.git' ? basename(dirname(common)) : basename(root);

  // the policy: where a coordination repo is named, and the rules (25.7)
  const policyPath = join(root, file);
  let coordRepo: string | null = null;
  let policy: ReturnType<typeof loadPolicy> | null = null;
  if (existsSync(policyPath)) {
    try {
      const o = readOrchestration(parsePolicy(readFileSync(policyPath, 'utf8')).frontMatter);
      coordRepo = o.scope === 'organization' ? o.coordinationRepo : null;
    } catch { /* an unreadable policy names no coordination repo */ }
    try {
      const p = loadPolicy(file, { cwd: root });
      if (!hasErrors(p)) policy = p;
    } catch { /* no rules */ }
  }

  // the stores: the local file always; the coordination repo as well when one is named
  const local = fileLeases(shared(common));
  const stores: LeaseStore[] = [];
  const state = readState(common, session);
  const beatRemote = now - state.remoteBeatAt >= deps.remoteBeatMinutes * 60_000 || event === 'SessionStart';
  if (coordRepo && beatRemote) {
    const route = openLeases({ leaseDir: shared(common), git: (a) => git(root, a, deps.networkTimeoutMs), coordination: { repo: coordRepo, run: (cwd, a) => git(cwd, a, deps.networkTimeoutMs) }, force: 'coordination' });
    if (!('error' in route)) stores.push(route.store);
  }
  stores.push(local);
  const store = layeredLeases(stores);

  // what this session is working on
  const plan = safePlan(root);
  const prompt = event === 'UserPromptSubmit' && typeof input.prompt === 'string' ? input.prompt : '';
  const named = tasksNamed(prompt, plan);
  const known = new Set(state.tasks);
  const taskRefs = new Set([...state.tasks, ...named.map((t) => t.ref)]);
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  // wp-201 44.74: at the start of a session a branch such as build/wp-1-2.3 says which task it is for
  if (event === 'SessionStart' && branch && branch !== 'main' && branch !== 'master') {
    const open = plan.filter((t) => !t.done);
    for (const ref of refsIn(branch, open.map((t) => t.ref))) {
      const t = open.find((x) => x.ref === ref);
      if (t && !named.some((n) => n.ref === ref)) named.push(t);
      taskRefs.add(ref);
    }
  }
  const myTasks = plan.filter((t) => taskRefs.has(t.ref));
  const base = baseRef((a) => git(root, a));
  const files = changedFiles(root, git, base);
  const me: Mine = { session, repo, branch, machine: deps.machine, tasks: myTasks, files };

  // claim the tasks the prompt names that are new; renew the ones already held
  const taken = claimTasks(store, me, myTasks.filter((t) => named.some((n) => n.ref === t.ref) || known.has(t.ref)), now);
  const refused = taken.filter((t) => !t.ok);
  const mineNow = taken.filter((t) => t.ok).map((t) => t.task.ref);
  const record = writeSession(store, { ...me, tasks: myTasks.filter((t) => mineNow.includes(t.ref)) }, now);
  writeState(common, session, { tasks: mineNow, remoteBeatAt: beatRemote && coordRepo ? now : state.remoteBeatAt });

  // 25.7: a deny rule makes a held task block the prompt instead of warning
  const warnings: string[] = [];
  let block: string | undefined;
  for (const r of refused) {
    const h = r.holder;
    const d = policy && event === 'UserPromptSubmit'
      ? evaluate(policy, { action: 'session.claim', args: { task: r.task.ref, holder: h?.holder ?? '', branch: h?.meta?.branch ?? '', repo: h?.meta?.repo ?? '', minutes: h?.ageMinutes ?? 0 } })
      : null;
    if (d && d.matches && d.effect === 'deny') {
      block = `policyascode: rule ${d.rule} in ${file} refuses this prompt. Task ${r.task.ref} is claimed by ${h ? `session ${short(h.meta?.session ?? h.holder)}${h.meta?.branch ? ` on branch ${h.meta.branch}` : ''}${h.meta?.repo ? ` in ${h.meta.repo}` : ''}, last heartbeat ${ago(h.ageMinutes)}` : 'another session'}. Take another task, or wait for its claim to go stale (30 minutes without a heartbeat).`;
      break;
    }
    if (d && d.matches && d.effect === 'require_approval') warnings.push(`Rule ${d.rule} wants ${d.approvers.join(', ') || 'a person'} to approve taking ${r.task.ref}, held by ${h?.holder ?? 'another session'}; the hook cannot ask, so this is a warning.`);
  }
  if (!record.ok && record.why) warnings.push(`This session's claim could not be written (${record.why}).`);

  // wp-201 44.74: with recording on, ask once for the task so the session is counted against it. It is a line of text and no more.
  if (event === 'SessionStart' && !mineNow.length && !refused.length && plan.some((t) => !t.done) && readSettings(deps.home)?.on) {
    warnings.push('This session has no plan task yet. If it works on one, name it (for example "task wp-1 2.3") so it is claimed and the run is counted against it. Give a subagent its task id in its prompt. Work without a task is fine.');
  }

  // the briefing: other sessions, branches that overlap, the same work in another repo
  const sessions = liveClaims(store, now);
  const overlaps = branchOverlaps(root, common, deps, files);
  const others = workspaceRepos(root, { home: deps.home, sameRepo: (d) => commonDirFs(d) === common }).map((dir) => {
    const c = commonDirFs(dir);
    return { repo: basename(dir), claims: c && existsSync(shared(c)) ? liveClaims(fileLeases(shared(c)), now) : [] };
  });
  const duplicates = duplicatesAcross(myTasks, others);
  const b = briefing({ mySession: session, sessions: [...sessions, ...others.flatMap((o) => o.claims.filter((c) => c.ref.startsWith(SESSION_PREFIX)))], refused, overlaps, duplicates, warnings });
  const answer: ClaimAnswer = { event };
  if (b.any) answer.context = b.text;
  if (block) answer.block = block;
  return answer.context || answer.block ? answer : null;
}

function safePlan(root: string): PlanTask[] {
  try { return readPlan(root); } catch { return []; }
}

/** The JSON the hook prints for an answer. A block uses `decision: "block"`; a briefing is added context for the agent. */
export function answerJson(a: ClaimAnswer): string {
  if (a.block) return JSON.stringify({ decision: 'block', reason: a.block });
  return JSON.stringify({ hookSpecificOutput: { hookEventName: a.event, additionalContext: a.context } });
}
