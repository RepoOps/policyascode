import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workCommand } from '../src/commands/work.js';
import { acquire, leasedRefs, release } from '../src/work/lease.js';
import { workerPrompt } from '../src/work/prompt.js';
import { planWork, startWorkers, type GithubChecks, type WorkDeps, type WorkOptions } from '../src/work/run.js';
import { unsafeReason } from '../src/work/select.js';
import { readPlan, type PlanTask } from '../src/plan/tasks.js';
import { cleanup, cli, tempDir } from './helpers.js';

function plan(root: string, files: Record<string, string>): void {
  for (const [change, text] of Object.entries(files)) {
    mkdirSync(join(root, 'openspec', 'changes', change), { recursive: true });
    writeFileSync(join(root, 'openspec', 'changes', change, 'tasks.md'), text);
  }
}

const realGit = (cwd: string, args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const noGit: WorkDeps['git'] = () => ({ status: 1, stdout: '' });
const fakeSpawn = (timedOut = false): WorkDeps['spawn'] => async (_c, _a, o) => {
  writeFileSync(o.logFile, 'ran\n');
  writeFileSync(join(o.cwd, 'partial.txt'), 'half done\n');
  return { code: timedOut ? null : 0, timedOut };
};
const deps = (over: Partial<WorkDeps> = {}): WorkDeps => ({ git: noGit, spawn: fakeSpawn(), now: () => Date.parse('2026-12-30T12:00:00Z'), pid: 4242, ...over });
const green: GithubChecks = { openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true };

function opts(root: string, over: Partial<WorkOptions> = {}): WorkOptions {
  return {
    root, reposDir: join(root, '..'), workersDir: join(root, '..', '_w'), leaseDir: join(root, '.leases'), max: 3, allowRepos: [], only: [], cap: 6,
    budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30', ...over,
  };
}
const task = (text: string, over: Partial<PlanTask> = {}): PlanTask => ({ ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text, repo: '', file: 'openspec/changes/wp-1/tasks.md', line: 1, launch: false, ...over });

describe('which tasks are safe to take alone', () => {
  it('refuses work on secrets, switches, migrations, deploys and publishing', () => {
    for (const w of ['run the trial', 'start three workers', 'rotate the key', 'turn the switch on', 'run the migration', 'deploy it to production', 'publish the package', 'add the api key', 'delete the old rows']) {
      expect(unsafeReason(task(`${w} (done when the test passes)`)), w).not.toBeNull();
    }
  });
  it('refuses a task with no done-when, and one that waits on the owner', () => {
    expect(unsafeReason(task('write the helper'))).toMatch(/done-when/);
    expect(unsafeReason(task('add the page once the owner approves the wording (done when it renders)'))).toMatch(/owner/);
  });
  it('takes a plain code task with a done-when', () => {
    expect(unsafeReason(task('add the sort option to the table (done when the test passes)'))).toBeNull();
  });
});

describe('choosing work', () => {
  const root = (): string => {
    const base = tempDir();
    const r = join(base, 'app');
    mkdirSync(join(r, '.git'), { recursive: true });
    return r;
  };
  const PLAN = {
    'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n- [ ] 1.2 Agent: add the filter (done when the test passes)\n',
    'wp-2-b': '- [ ] 2.1 Agent: add the export (done when the test passes)\n- [ ] 2.2 Agent: rotate the signing key (done when it works)\n',
  };

  it('starts one worker per change in different repos, and never more than the limit', () => {
    const r = root();
    mkdirSync(join(r, '..', 'other', '.git'), { recursive: true });
    plan(r, { 'wp-1-a': PLAN['wp-1-a'], 'wp-2-b': PLAN['wp-2-b'].replace(/Agent: /g, 'Agent: other: ') });
    const sel = planWork(opts(r), readPlan(r), green, deps());
    expect(sel.picks.map((p) => p.task.change).sort()).toEqual(['wp-1-a', 'wp-2-b']);
    expect(planWork(opts(r, { max: 1 }), readPlan(r), green, deps()).picks).toHaveLength(1);
  });
  it('starts one worker per repo', () => {
    const r = root();
    plan(r, PLAN);
    const sel = planWork(opts(r), readPlan(r), green, deps());
    expect(new Set(sel.picks.map((p) => p.repo)).size).toBe(sel.picks.length);
    expect(sel.picks).toHaveLength(1);
  });
  it('stops when tests are red on main', () => {
    const r = root();
    plan(r, PLAN);
    const sel = planWork(opts(r), readPlan(r), { ...green, greenOnMain: () => false }, deps());
    expect(sel.picks).toHaveLength(0);
    expect(sel.skipped.some((s) => /not green/.test(s.reason))).toBe(true);
  });
  it('stops near the open pull request cap, and when GitHub cannot be read', () => {
    const r = root();
    plan(r, PLAN);
    expect(planWork(opts(r), readPlan(r), { ...green, openPrCount: () => 5 }, deps()).picks).toHaveLength(0);
    expect(planWork(opts(r), readPlan(r), { ...green, openPrCount: () => 4 }, deps()).picks).toHaveLength(1);
    expect(planWork(opts(r), readPlan(r), { ...green, openPrCount: () => null }, deps()).picks).toHaveLength(0);
    expect(planWork(opts(r), readPlan(r), { ...green, greenOnMain: () => null }, deps()).picks).toHaveLength(0);
  });
  it('skips a task an open pull request already names', () => {
    const r = root();
    plan(r, PLAN);
    const sel = planWork(opts(r), readPlan(r), { ...green, openPrNames: () => true }, deps());
    expect(sel.picks).toHaveLength(0);
  });
  it('skips a task whose lease another worker holds', () => {
    const r = root();
    plan(r, { 'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n' });
    const o = opts(r);
    expect(acquire(o.leaseDir, 'wp-1 1.1', { holder: 'other', pid: 1, now: () => Date.parse('2026-12-30T12:00:00Z') }).ok).toBe(true);
    expect(planWork(o, readPlan(r), green, deps()).picks).toHaveLength(0);
  });
  it('without GitHub checks it says nothing was read and still picks', () => {
    const r = root();
    plan(r, PLAN);
    expect(planWork(opts(r), readPlan(r), null, deps()).picks).toHaveLength(1);
  });
  it('skips a repo with no clone here', () => {
    const r = root();
    plan(r, { 'wp-1-a': '- [ ] 1.1 Agent: elsewhere: add the sort option (done when the test passes)\n' });
    const sel = planWork(opts(r), readPlan(r), green, deps());
    expect(sel.picks).toHaveLength(0);
    expect(sel.skipped[0]?.reason).toMatch(/no clone/);
  });
  it('honors --repos and --task', () => {
    const r = root();
    plan(r, PLAN);
    expect(planWork(opts(r, { allowRepos: ['nope'] }), readPlan(r), green, deps()).picks).toHaveLength(0);
    const sel = planWork(opts(r, { only: ['wp-2 2.1'] }), readPlan(r), green, deps());
    expect(sel.picks.map((p) => p.task.ref)).toEqual(['wp-2 2.1']);
  });
});

describe('leases', () => {
  it('lets one holder take a task and refuses a second', () => {
    const dir = join(tempDir(), 'l');
    const now = () => 1_000_000;
    expect(acquire(dir, 'wp-1 1.1', { holder: 'a', pid: 1, now }).ok).toBe(true);
    const second = acquire(dir, 'wp-1 1.1', { holder: 'b', pid: 2, now });
    expect(second.ok).toBe(false);
    expect([...leasedRefs(dir, now())]).toEqual(['wp-1 1.1']);
    release(dir, 'wp-1 1.1');
    expect(acquire(dir, 'wp-1 1.1', { holder: 'b', pid: 2, now }).ok).toBe(true);
  });
  it('treats a lease past its time as free', () => {
    const dir = join(tempDir(), 'l');
    expect(acquire(dir, 'wp-1 1.1', { holder: 'a', pid: 1, ttlMinutes: 10, now: () => 0 }).ok).toBe(true);
    expect(leasedRefs(dir, 11 * 60_000).size).toBe(0);
    expect(acquire(dir, 'wp-1 1.1', { holder: 'b', pid: 2, ttlMinutes: 10, now: () => 11 * 60_000 }).ok).toBe(true);
  });
});

describe('the worker prompt', () => {
  const p = workerPrompt(task('add the sort option (done when the test passes)'), { branch: 'worker/wp-1_1.1', budgetMinutes: 40, date: '2026-12-30' });
  it('names the one task, the branch and the time', () => {
    expect(p).toContain('wp-1 1.1');
    expect(p).toContain('worker/wp-1_1.1');
    expect(p).toContain('40 minutes');
    expect(p).toContain('add the sort option');
  });
  it('forbids merging, deploying, publishing and force pushing', () => {
    for (const w of [/publish/i, /deploy/i, /force/i, /merge/i]) expect(p).toMatch(w);
  });
  it('has no dash characters', () => {
    expect(p).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('starting workers', () => {
  function gitRepo(): { root: string; remote: string } {
    const base = tempDir();
    const remote = join(base, 'remote.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    const root = join(base, 'app');
    spawnSync('git', ['clone', '-q', remote, root]);
    const g = (...a: string[]) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('checkout', '-q', '-b', 'main');
    writeFileSync(join(root, 'a.txt'), 'a\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    g('push', '-q', 'origin', 'main');
    g('remote', 'set-head', 'origin', 'main');
    return { root, remote };
  }

  it('starts a worker in its own worktree and branch and releases the lease', async () => {
    const { root } = gitRepo();
    plan(root, { 'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n' });
    const o = opts(root);
    const d = deps({ git: realGit });
    const sel = planWork(o, readPlan(root), null, d);
    const [res] = await startWorkers(o, sel.picks, d);
    expect(res?.outcome).toBe('finished');
    expect(existsSync(join(res!.path, 'a.txt'))).toBe(true);
    expect(realGit(root, ['branch', '--list', 'worker/*']).stdout).toContain('worker/wp-1_1.1');
    expect(leasedRefs(o.leaseDir, d.now()).size).toBe(0);
    cleanup(root);
  });

  it('saves a checkpoint commit when a worker runs out of time', async () => {
    const { root } = gitRepo();
    plan(root, { 'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n' });
    const o = opts(root);
    const d = deps({ git: realGit, spawn: fakeSpawn(true) });
    const sel = planWork(o, readPlan(root), null, d);
    const [res] = await startWorkers(o, sel.picks, d);
    expect(res?.outcome).toBe('stopped-at-budget');
    expect(res?.checkpoint?.committed).toBe(true);
    expect(realGit(res!.path, ['log', '-1', '--format=%s']).stdout).toContain('checkpoint: wp-1 1.1');
    expect(JSON.parse(readFileSync(res!.checkpoint!.file, 'utf8')).committed).toBe(true);
    // a second run does not restart the stopped task
    expect(planWork(o, readPlan(root), null, d).picks).toHaveLength(0);
    cleanup(root);
  });

  it('does not start a worker whose lease is taken', async () => {
    const { root } = gitRepo();
    plan(root, { 'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n' });
    const o = opts(root);
    const d = deps({ git: realGit });
    const sel = planWork(o, readPlan(root), null, d);
    acquire(o.leaseDir, 'wp-1 1.1', { holder: 'other', pid: 1, now: d.now });
    const [res] = await startWorkers(o, sel.picks, d);
    expect(res?.outcome).toBe('lease-lost');
    cleanup(root);
  });
});

describe('the work command', () => {
  const run = async (root: string, o: Record<string, unknown>, d: WorkDeps = deps({ git: realGit })) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await workCommand({ cwd: root, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, sub: 'plan', noGithubChecks: true, ...o } as never, d, green);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const make = () => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(root, { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main', root]);
    plan(root, { 'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n' });
    return root;
  };

  it('plans by default and starts nothing', async () => {
    const root = make();
    const r = await run(root, {});
    expect(r.code).toBe(0);
    expect(r.out).toContain('wp-1 1.1');
    expect(r.out).toContain('Nothing started');
    expect(existsSync(join(root, '..', '_policyascode-workers'))).toBe(false);
  });
  it('run without --go is a dry run', async () => {
    const root = make();
    const r = await run(root, { sub: 'run' });
    expect(r.out).toContain('dry run');
    expect(existsSync(join(root, '..', '_policyascode-workers'))).toBe(false);
  });
  it('warns when GitHub checks are off', async () => {
    const r = await run(make(), {});
    expect(r.out).toContain('--no-github-checks');
  });
  it('prints one task prompt', async () => {
    const r = await run(make(), { sub: 'prompt', tasks: ['wp-1 1.1'] });
    expect(r.code).toBe(0);
    expect(r.out).toContain('add the sort option');
    expect((await run(make(), { sub: 'prompt', tasks: ['wp-9 9.9'] })).code).toBe(1);
  });
  it('rejects bad numbers and a missing plan', async () => {
    expect((await run(make(), { workers: 0 })).code).toBe(1);
    expect((await run(make(), { budgetMinutes: 1 })).code).toBe(1);
    const empty = join(tempDir(), 'x');
    mkdirSync(empty, { recursive: true });
    expect((await run(empty, {})).code).toBe(1);
  });
  it('gives machine-readable output with --json', async () => {
    const r = await run(make(), { json: true });
    const j = JSON.parse(r.out);
    expect(j.schema).toBe('policyascode-work/v1');
    expect(j.go).toBe(false);
    expect(basename(j.picks[0].file)).toBe('tasks.md');
  });
});

describe('the work command through the CLI', () => {
  it('takes the plan, run and prompt words and rejects others', async () => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(root, { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main', root]);
    plan(root, { 'wp-1-a': '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n' });
    const a = await cli(['work', 'plan', '--no-github-checks', '--repos-dir', base, '--cwd', root]);
    expect(a.err).not.toMatch(/unexpected/);
    expect((await cli(['work', 'bogus', '--cwd', root])).code).toBe(1);
    expect((await cli(['scan', 'plan'])).code).toBe(1);
  });
});
