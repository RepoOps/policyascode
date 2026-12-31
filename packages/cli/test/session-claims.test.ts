import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runHook } from '../src/hook/claude-code.js';
import { briefing, claimsHook, layeredLeases, overlapping, realGit, type ClaimDeps } from '../src/hook/claims.js';
import { claimTasks, claimsSnapshot, duplicatesAcross, likeness, liveClaims, tasksNamed, workspaceRepos, writeSession } from '../src/work/claims.js';
import { acquire, renew } from '../src/work/lease.js';
import { fileLeases, gitRefLeases, type Git } from '../src/work/lease-store.js';
import { readPlan } from '../src/plan/tasks.js';
import { cleanup, cli, tempDir } from './helpers.js';

// wp-201 group 25: session claims. A session writes a claim, sees the others, and with a deny rule is refused a task another holds.

const made: string[] = [];
const temp = () => { const d = tempDir(); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) cleanup(d); });

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const gitIn = (cwd: string): Git => (args) => git(cwd, ...args);

const PLAN = `# Build
- [ ] 1.1 Agent: app: add the claim file reader to the worker pool
- [ ] 1.2 Agent: app: write the overview page for new users
- [x] 1.3 Agent: app: already built
`;
const POLICY = (rules = '') => `---\npolicy: claims\nspec: "0.1"\ndefault:\n  effect: auto_approve\n---\n\n# Claims\n\n${rules ? '```rules\n' + rules + '\n```\n' : ''}`;
const DENY = `- id: one-session-per-task\n  match:\n    action: session.claim\n  effect: deny`;
const ASK = `- id: ask-first\n  match:\n    action: session.claim\n  effect: require_approval\n  approvers: [role:lead]`;

/** A repo with a plan, a policy and one commit, on branch main. */
function repo(root: string, name: string, o: { plan?: string; policy?: string } = {}): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'openspec', 'changes', 'wp-1-first'), { recursive: true });
  writeFileSync(join(dir, 'openspec', 'changes', 'wp-1-first', 'tasks.md'), o.plan ?? PLAN);
  writeFileSync(join(dir, 'POLICY.md'), o.policy ?? POLICY());
  writeFileSync(join(dir, 'src.txt'), 'one\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

const T0 = Date.now();
const deps = (home: string, over: Partial<ClaimDeps> = {}): ClaimDeps => ({ git: realGit, now: () => T0, home, machine: 'machine-1', fetchEveryMinutes: 5, networkTimeoutMs: 5000, remoteBeatMinutes: 5, ...over });
const ev = (event: 'SessionStart' | 'UserPromptSubmit', session: string, prompt = '') => ({ hook_event_name: event, session_id: session, ...(prompt ? { prompt } : {}) });
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === '.git' ? [] : e.isDirectory() ? files(join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]);

describe('25.1 a custom ref namespace refuses a second push of the same ref (local git)', { timeout: 120_000 }, () => {
  for (const ns of ['refs/policyascode/claims', 'refs/policyascode/leases']) {
    it(`${ns}: the second session is refused, a claim on another task is accepted, and nothing is forced`, () => {
      const base = temp();
      const remote = join(base, 'remote.git');
      spawnSync('git', ['init', '-q', '--bare', remote]);
      const a = join(base, 'a');
      const b = join(base, 'b');
      spawnSync('git', ['clone', '-q', remote, a]);
      spawnSync('git', ['clone', '-q', remote, b]);
      const empty = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
      const commit = (dir: string, msg: string) => git(dir, 'commit-tree', empty, '-m', msg).stdout.trim();
      const ca = commit(a, 'session A');
      const cb = commit(b, 'session B');
      expect(git(a, 'push', '--quiet', 'origin', `${ca}:${ns}/wp-201-25.1`).status).toBe(0);
      const second = git(b, 'push', 'origin', `${cb}:${ns}/wp-201-25.1`);
      expect(second.status).not.toBe(0);
      expect(second.stdout).toMatch(/rejected|non-fast-forward|failed to push/);
      expect(git(b, 'push', '--quiet', 'origin', `${cb}:${ns}/wp-201-25.2`).status).toBe(0);
      // the remote still holds session A's commit on the first ref
      expect(git(remote, 'rev-parse', `${ns}/wp-201-25.1`).stdout.trim()).toBe(ca);
    });
  }
});

describe('25.2 the hook writes a claim at session start', { timeout: 120_000 }, () => {
  it('writes the session claim in the git directory, never in the repo', () => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a');
    const before = files(a);
    claimsHook(ev('SessionStart', 'sess-aaaa1111'), a, 'POLICY.md', deps(home));
    expect(files(a)).toEqual(before);
    expect(git(a, 'status', '--porcelain').stdout.trim()).toBe('');
    const held = liveClaims(fileLeases(join(a, '.git', 'policyascode', 'leases')), T0);
    expect(held).toHaveLength(1);
    expect(held[0]!.meta).toMatchObject({ kind: 'session', session: 'sess-aaaa1111', branch: 'main', machine: 'machine-1' });
  });

  it('two sessions in two worktrees of one clone cannot claim one task, and the second is told who holds it', () => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a');
    const wt = join(root, 'a-wt');
    expect(git(a, 'worktree', 'add', '-q', '-b', 'second', wt).status).toBe(0);
    const first = claimsHook(ev('UserPromptSubmit', 'sess-aaaa1111', 'Build task wp-1 1.1 now'), a, 'POLICY.md', deps(home));
    expect(first?.block).toBeUndefined();
    const second = claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'Build task wp-1 1.1 now'), wt, 'POLICY.md', deps(home));
    expect(second?.block).toBeUndefined();
    expect(second?.context).toContain('Task wp-1 1.1 is claimed by session sess-aaa');
    expect(second?.context).toContain('branch main');
    // the first session keeps the task, and the second holds none
    const held = liveClaims(fileLeases(join(a, '.git', 'policyascode', 'leases')), T0);
    expect(held.find((c) => c.ref === 'wp-1 1.1')?.meta?.session).toBe('sess-aaaa1111');
    // a different task is free
    expect(claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'And task wp-1 1.2'), wt, 'POLICY.md', deps(home))?.context ?? '').not.toContain('is claimed by');
    expect(liveClaims(fileLeases(join(a, '.git', 'policyascode', 'leases')), T0).find((c) => c.ref === 'wp-1 1.2')?.meta?.session).toBe('sess-bbbb2222');
  });

  it('uses the same claim as a worker: a task a worker holds is refused to a session', () => {
    const root = temp();
    const a = repo(root, 'a');
    const dir = join(a, '.git', 'policyascode', 'leases');
    expect(fileLeases(dir).acquire('wp-1 1.1', { holder: 'worker-77', pid: 77, ttlMinutes: 60, now: () => T0 })).toEqual({ ok: true });
    const out = claimsHook(ev('UserPromptSubmit', 'sess-aaaa1111', 'do task wp-1 1.1'), a, 'POLICY.md', deps(temp()));
    expect(out?.context).toContain('Task wp-1 1.1 is claimed by');
  });

  it('says nothing and fails open outside a repo, without a session id, and on other events', () => {
    const d = deps(temp());
    expect(claimsHook(ev('UserPromptSubmit', 's1'), temp(), 'POLICY.md', d)).toBeNull();
    const a = repo(temp(), 'a');
    expect(claimsHook({ hook_event_name: 'UserPromptSubmit' }, a, 'POLICY.md', d)).toBeNull();
    expect(claimsHook({ hook_event_name: 'PreToolUse', session_id: 's' }, a, 'POLICY.md', d)).toBeNull();
    expect(claimsHook(ev('SessionStart', 's1'), a, 'POLICY.md', { ...d, git: () => { throw new Error('no git'); } })).toBeNull();
  });

  it('names a task only when the prompt says which: a bare number is not a claim', () => {
    const plan = readPlan(repo(temp(), 'a'));
    expect(tasksNamed('use version 1.1 of the tool', plan)).toHaveLength(0);
    expect(tasksNamed('work on wp-1 1.2', plan).map((t) => t.ref)).toEqual(['wp-1 1.2']);
    expect(tasksNamed('do tasks 1.1 and 1.2', plan).map((t) => t.ref)).toEqual(['wp-1 1.1', 'wp-1 1.2']);
    // a task that is done is not claimed
    expect(tasksNamed('wp-1 1.3', plan)).toHaveLength(0);
  });
});

describe('25.3 the briefing at each prompt', { timeout: 120_000 }, () => {
  it('prints the other sessions with their last heartbeat', () => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a');
    claimsHook(ev('SessionStart', 'sess-aaaa1111'), a, 'POLICY.md', deps(home));
    const out = claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'hello'), a, 'POLICY.md', deps(home, { now: () => T0 + 7 * 60_000 }));
    expect(out?.context).toContain('Other sessions working now');
    expect(out?.context).toContain('session sess-aaa on a, branch main');
    expect(out?.context).toContain('last heartbeat 7 min ago');
  });

  it('lists a remote branch that changes the same file, found by a fetch and a diff against main', () => {
    const base = temp();
    const home = temp();
    const remote = join(base, 'remote.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    const a = repo(base, 'a');
    git(a, 'remote', 'add', 'origin', remote);
    git(a, 'push', '-q', 'origin', 'main');
    // another session's branch changes src.txt and a file of its own
    const b = join(base, 'b');
    spawnSync('git', ['clone', '-q', remote, b]);
    git(b, 'checkout', '-q', '-b', 'feature/other');
    writeFileSync(join(b, 'src.txt'), 'two\n');
    writeFileSync(join(b, 'other.txt'), 'x\n');
    git(b, 'add', '-A');
    git(b, 'commit', '-q', '-m', 'other');
    git(b, 'push', '-q', 'origin', 'feature/other');
    git(b, 'checkout', '-q', '-b', 'feature/unrelated', 'main');
    writeFileSync(join(b, 'unrelated.txt'), 'y\n');
    git(b, 'add', '-A');
    git(b, 'commit', '-q', '-m', 'unrelated');
    git(b, 'push', '-q', 'origin', 'feature/unrelated');
    // this session edits src.txt on its own branch
    git(a, 'checkout', '-q', '-b', 'mine');
    writeFileSync(join(a, 'src.txt'), 'three\n');
    const out = claimsHook(ev('UserPromptSubmit', 'sess-aaaa1111', 'go on'), a, 'POLICY.md', deps(home, { networkTimeoutMs: 60_000 }));
    expect(out?.context).toContain('Remote branches that change the same files as this one');
    expect(out?.context).toContain('feature/other: src.txt');
    expect(out?.context).not.toContain('unrelated');
  });

  it('fetches at most once in the interval, and a failed fetch is not an error', () => {
    const base = temp();
    const a = repo(base, 'a');
    git(a, 'remote', 'add', 'origin', join(base, 'missing.git'));
    const calls: string[] = [];
    const counting: ClaimDeps['git'] = (cwd, args, t) => { calls.push(args[0]!); return realGit(cwd, args, t); };
    const d = deps(temp(), { git: counting });
    claimsHook(ev('UserPromptSubmit', 's1', 'x'), a, 'POLICY.md', d);
    claimsHook(ev('UserPromptSubmit', 's1', 'x'), a, 'POLICY.md', d);
    expect(calls.filter((c) => c === 'fetch')).toHaveLength(0);
    git(a, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    claimsHook(ev('UserPromptSubmit', 's1', 'x'), a, 'POLICY.md', d);
    claimsHook(ev('UserPromptSubmit', 's1', 'x'), a, 'POLICY.md', d);
    expect(calls.filter((c) => c === 'fetch')).toHaveLength(1);
    // five minutes later it fetches again
    claimsHook(ev('UserPromptSubmit', 's1', 'x'), a, 'POLICY.md', { ...d, now: () => T0 + 6 * 60_000 });
    expect(calls.filter((c) => c === 'fetch')).toHaveLength(2);
  });

  it('overlapping and briefing are pure', () => {
    expect(overlapping(['a.ts', 'b.ts'], { x: ['b.ts', 'c.ts'], y: ['z.ts'] })).toEqual([{ branch: 'x', files: ['b.ts'] }]);
    expect(briefing({ mySession: 's', sessions: [], refused: [], overlaps: [], duplicates: [], warnings: [] }).any).toBe(false);
  });
});

describe('25.4 a workspace of repos', { timeout: 120_000 }, () => {
  const SAME = `# Build\n- [ ] 1.1 Agent: app: add the claim file reader to the worker pool\n`;
  const OTHER = `# Build\n- [ ] 1.1 Agent: docs: write the overview page for new users\n`;
  it('flags a duplicate task across two of three repos', () => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a', { plan: SAME });
    const b = repo(root, 'b', { plan: SAME });
    repo(root, 'c', { plan: OTHER });
    claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'start task wp-1 1.1'), b, 'POLICY.md', deps(home));
    const out = claimsHook(ev('UserPromptSubmit', 'sess-aaaa1111', 'start task wp-1 1.1'), a, 'POLICY.md', deps(home));
    expect(out?.context).toContain('looks like the work session sess-bbbb2222 holds in b');
    // the third repo has nothing like it
    const c = join(root, 'c');
    const outC = claimsHook(ev('UserPromptSubmit', 'sess-cccc3333', 'start task wp-1 1.1'), c, 'POLICY.md', deps(home));
    expect(outC?.context ?? '').not.toContain('looks like');
    expect(duplicatesAcross(readPlan(c), [{ repo: 'b', claims: [] }])).toHaveLength(0);
  });

  it('finds sibling repos, or the repos named once, and leaves out a worktree of the same repo', () => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a');
    repo(root, 'b');
    mkdirSync(join(root, 'not-a-repo'));
    expect(workspaceRepos(a, { home }).map((d) => d.replace(/\\/g, '/').split('/').pop())).toEqual(['b']);
    const far = repo(temp(), 'far');
    mkdirSync(join(home, '.policyascode'), { recursive: true });
    writeFileSync(join(home, '.policyascode', 'workspace.json'), JSON.stringify({ repos: [far] }));
    expect(workspaceRepos(a, { home })).toEqual([far]);
  });

  it('measures how alike two tasks are', () => {
    expect(likeness('add the claim file reader to the worker pool', 'Add the claim file reader to the worker pool')).toBe(1);
    expect(likeness('add the claim file reader', 'write the overview page for new users')).toBeLessThan(0.3);
  });
});

describe('25.5 claim expiry and replacement', { timeout: 120_000 }, () => {
  const who = (holder: string, now: number, ttl = 30) => ({ holder, pid: 1, ttlMinutes: ttl, now: () => now });

  it('a claim with no heartbeat for the chosen time is stale; a heartbeat keeps it', () => {
    const dir = join(temp(), 'leases');
    const store = fileLeases(dir);
    store.acquire('t', who('a', T0));
    expect(store.acquire('t', who('b', T0 + 20 * 60_000)).ok).toBe(false);
    expect(store.renew?.('t', who('a', T0 + 20 * 60_000))).toBe(true);
    // 45 minutes after the start but 25 after the heartbeat: still held
    expect(store.acquire('t', who('b', T0 + 45 * 60_000)).ok).toBe(false);
    // 31 minutes after the heartbeat: stale and replaced
    expect(store.acquire('t', who('b', T0 + 51 * 60_000))).toEqual({ ok: true });
    expect(store.held?.(T0 + 51 * 60_000).map((l) => l.holder)).toEqual(['b']);
    // the old holder cannot renew a claim it lost
    expect(store.renew?.('t', who('a', T0 + 52 * 60_000))).toBe(false);
  });

  it('two replacers of one stale claim leave exactly one holder (file)', () => {
    const dir = join(temp(), 'leases');
    acquire(dir, 't', who('old', T0));
    const later = T0 + 3 * 3_600_000;
    const results = ['x', 'y', 'z'].map((h) => acquire(dir, 't', who(h, later)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    // a replacer that finds another one at work is refused and never removes the new file
    acquire(dir, 'u', who('old', T0));
    mkdirSync(join(dir, 'u.json.lock'));
    const refused = acquire(dir, 'u', who('x', later));
    expect(refused.ok).toBe(false);
    expect(existsSync(join(dir, 'u.json'))).toBe(true);
  });

  it('two replacers on two clones of a remote leave exactly one holder (git)', () => {
    const base = temp();
    const remote = join(base, 'remote.git');
    spawnSync('git', ['init', '-q', '--bare', remote]);
    const clones = ['a', 'b', 'c'].map((n) => { const d = join(base, n); spawnSync('git', ['clone', '-q', remote, d]); return gitRefLeases(gitIn(d)); });
    expect(clones[0]!.acquire('t', who('old', T0))).toEqual({ ok: true });
    const later = T0 + 3 * 3_600_000;
    const b = clones[1]!.acquire('t', who('b', later));
    const c = clones[2]!.acquire('t', who('c', later));
    expect([b.ok, c.ok].filter(Boolean)).toHaveLength(1);
    const holder = clones[0]!.held?.(later) ?? [];
    expect(holder).toHaveLength(1);
    expect(holder[0]!.holder).toBe(b.ok ? 'b' : 'c');
    // the holder renews with a fast forward, and the other cannot
    const winner = b.ok ? clones[1]! : clones[2]!;
    expect(winner.renew?.('t', who(b.ok ? 'b' : 'c', later + 60_000))).toBe(true);
    expect((b.ok ? clones[2]! : clones[1]!).renew?.('t', who(b.ok ? 'c' : 'b', later + 60_000))).toBe(false);
  });

  it('a layered store: the store that holds a task for someone else decides, and an unreachable one is skipped', () => {
    const one = fileLeases(join(temp(), 'one'));
    const two = fileLeases(join(temp(), 'two'));
    two.acquire('t', who('other', T0));
    const layered = layeredLeases([one, two]);
    const r = layered.acquire('t', who('me', T0));
    expect(r.ok).toBe(false);
    // the claim made in the first store was let go
    expect(one.held?.(T0)).toEqual([]);
    const down = { ...fileLeases(join(temp(), 'down')), acquire: () => ({ ok: false as const, holder: { ref: 't', holder: 'unknown (could not reach origin)', pid: 0, takenAt: new Date(T0).toISOString(), ttlMinutes: 1 } }) };
    expect(layeredLeases([down, one]).acquire('u', who('me', T0))).toEqual({ ok: true });
  });
});

describe('25.6 the plan page lists what is being worked on now', { timeout: 120_000 }, () => {
  it('draws the list from a snapshot with its time, and the claims are never files in the repo', async () => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a');
    claimsHook(ev('UserPromptSubmit', 'sess-aaaa1111', 'start task wp-1 1.2'), a, 'POLICY.md', deps(home, { now: () => Date.now() }));
    const r = await cli(['plan', 'page', '--claims', '--cwd', a]);
    expect(r.code, r.err).toBe(0);
    const html = readFileSync(join(a, 'openspec', 'master-plan.html'), 'utf8');
    expect(html).toContain('Being worked on now');
    expect(html).toContain('Snapshot of the claims at');
    expect(html).toContain('wp-1 1.2');
    expect(html).toContain('sess-aaa');
    // no file in the repo is a claim
    const tracked = files(a).filter((f) => f !== 'openspec/master-plan.html' && f !== 'openspec/master-plan.layout.json');
    expect(tracked.sort()).toEqual(['POLICY.md', 'openspec/changes/wp-1-first/tasks.md', 'src.txt']);
    expect(files(a).some((f) => /claim|lease|session/i.test(f))).toBe(false);
    expect(git(a, 'status', '--porcelain').stdout).not.toMatch(/claim|lease/i);
    // without the flag the page has no snapshot and says how to get one
    const plain = await cli(['plan', 'page', '--cwd', a, '--out', 'plain.html']);
    expect(plain.code, plain.err).toBe(0);
    expect(readFileSync(join(a, 'plain.html'), 'utf8')).toContain('This build took no snapshot of the claims');
  });

  it('the snapshot reads lease refs already fetched and never fetches', () => {
    const root = temp();
    const a = repo(root, 'a');
    const calls: string[] = [];
    const run = (cwd: string, args: string[]) => { calls.push(args[0]!); return realGit(cwd, args); };
    const snap = claimsSnapshot(a, { now: T0, git: run });
    expect(snap.rows).toEqual([]);
    expect(snap.at).toBe(new Date(T0).toISOString());
    expect(calls).not.toContain('fetch');
    expect(calls).not.toContain('ls-remote');
  });
});

describe('25.7 a rule makes a claim block a session', { timeout: 120_000 }, () => {
  const setup = (rules: string) => {
    const root = temp();
    const home = temp();
    const a = repo(root, 'a', { policy: POLICY(rules) });
    const wt = join(root, 'a-wt');
    git(a, 'worktree', 'add', '-q', '-b', 'second', wt);
    claimsHook(ev('UserPromptSubmit', 'sess-aaaa1111', 'start task wp-1 1.1'), a, 'POLICY.md', deps(home));
    return { a, wt, home };
  };

  it('a deny rule refuses the prompt and names the holder', () => {
    const { wt, home } = setup(DENY);
    const out = claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'start task wp-1 1.1'), wt, 'POLICY.md', deps(home));
    expect(out?.block).toContain('one-session-per-task');
    expect(out?.block).toContain('session sess-aaa');
    expect(out?.block).toContain('branch main');
    const json = JSON.parse(runHook(JSON.stringify({ ...ev('UserPromptSubmit', 'sess-bbbb2222', 'start task wp-1 1.1'), cwd: wt }), { cwd: wt }));
    expect(json.decision).toBe('block');
    expect(json.reason).toContain('one-session-per-task');
  });

  it('with no rule, or an approval rule, the session is warned and not blocked', () => {
    for (const rules of ['', ASK]) {
      const { wt, home } = setup(rules);
      const out = claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'start task wp-1 1.1'), wt, 'POLICY.md', deps(home));
      expect(out?.block).toBeUndefined();
      expect(out?.context).toContain('is claimed by session sess-aaa');
    }
  });

  it('a deny rule never blocks session start or a task nobody holds', () => {
    const { wt, home } = setup(DENY);
    expect(claimsHook(ev('SessionStart', 'sess-bbbb2222'), wt, 'POLICY.md', deps(home))?.block).toBeUndefined();
    expect(claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'start task wp-1 1.2'), wt, 'POLICY.md', deps(home))?.block).toBeUndefined();
  });

  it('a held task whose claim has gone stale is replaced, not refused', () => {
    const { wt, home } = setup(DENY);
    const later = deps(home, { now: () => T0 + 45 * 60_000 });
    expect(claimsHook(ev('UserPromptSubmit', 'sess-bbbb2222', 'start task wp-1 1.1'), wt, 'POLICY.md', later)?.block).toBeUndefined();
    expect(liveClaims(fileLeases(join(wt, '..', 'a', '.git', 'policyascode', 'leases')), T0 + 45 * 60_000).find((c) => c.ref === 'wp-1 1.1')?.meta?.session).toBe('sess-bbbb2222');
  });
});

describe('claims in the store', () => {
  it('a session record and its tasks come back from the store with their data', () => {
    const dir = join(temp(), 'l');
    const store = fileLeases(dir);
    const plan = readPlan(repo(temp(), 'a'));
    const me = { session: 's1', repo: 'a', branch: 'x', machine: 'm', tasks: plan.slice(0, 1), files: ['a.ts'] };
    expect(writeSession(store, me, T0).ok).toBe(true);
    expect(claimTasks(store, me, plan.slice(0, 1), T0).map((t) => t.ok)).toEqual([true]);
    // the heartbeat renews the record
    expect(writeSession(store, me, T0 + 60_000).ok).toBe(true);
    const held = liveClaims(store, T0 + 60_000);
    expect(held.map((c) => c.ref).sort()).toEqual(['session:s1', 'wp-1 1.1']);
    expect(held.find((c) => c.ref === 'session:s1')?.meta?.files).toEqual(['a.ts']);
    expect(renew(dir, 'session:s1', { holder: 'someone else', pid: 1 })).toBe(false);
  });

  it('the file of a lease shows in statSync as a plain json file in the git directory', () => {
    const a = repo(temp(), 'a');
    claimsHook(ev('SessionStart', 's9'), a, 'POLICY.md', deps(temp()));
    const dir = join(a, '.git', 'policyascode', 'leases');
    expect(statSync(dir).isDirectory()).toBe(true);
    expect(readdirSync(dir).every((f) => f.endsWith('.json'))).toBe(true);
  });
});
