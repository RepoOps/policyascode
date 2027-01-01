import { asRepo, PLACES } from './setup-fixture.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setupCommand } from '../src/commands/setup.js';
import { workCommand } from '../src/commands/work.js';
import { parsePolicy } from '../src/parse/index.js';
import { answersPrompter } from '../src/setup/prompter.js';
import { readState } from '../src/setup/state.js';
import { coordinationLeases, coordinationUrl, openLeases } from '../src/work/coordination.js';
import { fakeHostedService } from '../src/work/hosted-fake.js';
import type { Git, LeaseStore } from '../src/work/lease-store.js';
import { HARD_LIMITS } from '../src/work/limits.js';
import { checkOrchestration, measureWorkers, orchestrationSection, parseLevel, readOrchestration } from '../src/work/orchestration.js';
import { runPool, type PoolEvent, type PoolOptions } from '../src/work/pool.js';
import type { WorkDeps, WorkerResult } from '../src/work/run.js';
import type { Pick } from '../src/work/select.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { cleanup, cli, tempDir } from './helpers.js';
import { planFolder } from './plan-fixture.js';

const made: string[] = [];
const temp = () => { const d = tempDir(); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) cleanup(d); });

const gitIn = (cwd: string, args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

describe('the orchestration section (29.5)', () => {
  it('accepts each of the three choices and reads them back', () => {
    for (const level of ['rules', 'plan'] as const) {
      const s = orchestrationSection({ level });
      expect(checkOrchestration(s)).toEqual([]);
      expect(readOrchestration({ orchestration: s })).toMatchObject({ present: true, level, scope: null });
    }
    const machine = orchestrationSection({ level: 'orchestration', scope: 'machine' });
    expect(checkOrchestration(machine)).toEqual([]);
    expect(readOrchestration({ orchestration: machine })).toMatchObject({ level: 'orchestration', scope: 'machine', coordinationRepo: null });
    const org = orchestrationSection({ level: 'orchestration', scope: 'organization', coordinationRepo: 'acme/coordination' });
    expect(checkOrchestration(org)).toEqual([]);
    expect(readOrchestration({ orchestration: org })).toMatchObject({ scope: 'organization', coordinationRepo: 'acme/coordination' });
  });

  it('refuses a scope with no orchestration, an organization with no repo, a bad repo and a count above the package limit', () => {
    expect(checkOrchestration({ schema: 'orchestration/v1', level: 'plan', scope: 'machine' }).join('\n')).toMatch(/only applies when level is orchestration/);
    expect(checkOrchestration({ schema: 'orchestration/v1', level: 'orchestration', scope: 'organization' }).join('\n')).toMatch(/coordination_repo is required/);
    expect(checkOrchestration({ schema: 'orchestration/v1', level: 'orchestration' }).join('\n')).toMatch(/scope is required/);
    expect(checkOrchestration({ schema: 'orchestration/v1', level: 'orchestration', scope: 'organization', coordination_repo: 'not a repo' }).join('\n')).toMatch(/owner\/name/);
    expect(checkOrchestration({ schema: 'orchestration/v1', level: 'rules', max_workers: 13 }).join('\n')).toMatch(/above the most the package allows, 12/);
    expect(checkOrchestration({ schema: 'orchestration/v1', level: 'rules', extra: 1 }).join('\n')).toMatch(/not a field/);
    expect(checkOrchestration({ level: 'rules' }).join('\n')).toMatch(/schema must be orchestration\/v1/);
  });

  it('reads a choice typed as a number or a name', () => {
    expect([parseLevel('1'), parseLevel('Rules'), parseLevel('2'), parseLevel('plan'), parseLevel('3'), parseLevel('orchestration'), parseLevel('4')]).toEqual(['rules', 'rules', 'plan', 'plan', 'orchestration', 'orchestration', null]);
  });

  it('validate reports a bad section', async () => {
    const dir = temp();
    writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: x\norchestration:\n  schema: orchestration/v1\n  level: orchestration\n---\n\n# x\n');
    const r = await cli(['validate', '--cwd', dir]);
    expect(r.code).toBe(1);
    expect(r.out + r.err).toMatch(/orchestration\/section/);
  });
});

describe('the worker count is measured (29.6)', () => {
  const machine = (cores: number, totalGb: number, freeGb: number) => ({ cores, memoryTotalMb: totalGb * 1024, memoryFreeMb: freeGb * 1024 });

  it('reads cores and free memory, and says which one limited it', () => {
    const memory = measureWorkers(machine(32, 16, 6), 12);
    expect(memory.limitedBy).toBe('memory');
    expect(memory.count).toBe(memory.byMemory);
    const cores = measureWorkers(machine(4, 64, 48), 12);
    expect(cores).toMatchObject({ count: 3, limitedBy: 'cores' });
    expect(measureWorkers(machine(8, 32, 24), 12).count).toBeGreaterThan(measureWorkers(machine(8, 32, 8), 12).count);
  });

  it('never goes over the ceiling or the package limit of 12, and never under one', () => {
    const big = machine(128, 512, 500);
    expect(measureWorkers(big, 3)).toMatchObject({ count: 3, limitedBy: 'ceiling' });
    expect(measureWorkers(big, 50).count).toBe(HARD_LIMITS.maxWorkers);
    expect(measureWorkers(machine(1, 2, 0), 12).count).toBe(1);
  });

  it('counts again when the free memory has changed', () => {
    expect(measureWorkers(machine(16, 32, 28), 12).count).toBeGreaterThan(measureWorkers(machine(16, 32, 6), 12).count);
  });
});

// ---- the pool ----

const taskOf = (n: number): PlanTask => ({ ref: `wp-1 1.${n}`, change: 'wp-1', num: `1.${n}`, kind: 'agent', done: false, text: `do ${n} (done when it passes)`, repo: '', file: 'openspec/changes/wp-1/tasks.md', line: n, launch: false });
const pickOf = (n: number): Pick => ({ task: taskOf(n), repo: 'app', frees: 0, rank: n, passedOver: [] });
const resultOf = (p: Pick, outcome: WorkerResult['outcome'] = 'finished'): WorkerResult => ({ ref: p.task.ref, repo: p.repo, branch: `worker/${p.task.ref}`, path: '', outcome });

/** A pool whose workers end when the test says so. */
function harness(over: Partial<PoolOptions> & { tasks?: number } = {}) {
  const { tasks, ...rest } = over;
  const queue = Array.from({ length: tasks ?? 6 }, (_, i) => pickOf(i + 1));
  const ends = new Map<string, (r?: WorkerResult['outcome']) => void>();
  const started: string[] = [];
  const events: PoolEvent[] = [];
  const o: PoolOptions = {
    ceiling: 2, maxStarts: 50,
    machine: () => ({ cores: 16, memoryTotalMb: 32768, memoryFreeMb: 28000 }),
    blocked: () => null,
    pick: (max, skip) => queue.filter((p) => !skip.has(p.task.ref)).slice(0, max),
    start: (p) => new Promise((res) => { started.push(p.task.ref); ends.set(p.task.ref, (out) => res(resultOf(p, out))); }),
    onEvent: (e) => events.push(e),
    ...rest,
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { o, started, ends, events, tick, finish: async (ref: string, out?: WorkerResult['outcome']) => { ends.get(ref)!(out); ends.delete(ref); await tick(); } };
}

describe('the worker pool (29.6)', () => {
  it('fills to the measured count and starts a new worker each time one ends', async () => {
    const h = harness({ ceiling: 2, tasks: 4 });
    const done = runPool(h.o);
    await h.tick();
    expect(h.started).toEqual(['wp-1 1.1', 'wp-1 1.2']);
    await h.finish('wp-1 1.1');
    expect(h.started).toEqual(['wp-1 1.1', 'wp-1 1.2', 'wp-1 1.3']);
    await h.finish('wp-1 1.2');
    expect(h.started).toHaveLength(4);
    await h.finish('wp-1 1.3');
    await h.finish('wp-1 1.4');
    const r = await done;
    expect(r.results).toHaveLength(4);
    expect(r.peak).toBe(2);
    expect(r.refills).toBe(2);
    expect(r.stopped).toBe('no-work');
  });

  it('never runs more than the ceiling or the machine carries, and counts the machine again at each refill', async () => {
    let free = 28000;
    const h = harness({ ceiling: 12, tasks: 8, machine: () => ({ cores: 16, memoryTotalMb: 32768, memoryFreeMb: free }) });
    const done = runPool(h.o);
    await h.tick();
    const first = h.started.length;
    expect(first).toBeGreaterThan(1);
    expect(first).toBeLessThanOrEqual(12);
    // something else uses the memory: the next refill sees that fewer fit and starts none until workers end
    free = 4500;
    await h.finish(h.started[0]!);
    expect(h.started.length).toBe(first);
    for (let i = 0; i < 40 && h.ends.size; i++) for (const ref of [...h.ends.keys()]) await h.finish(ref);
    const r = await done;
    expect(r.peak).toBe(first);
    expect(r.count.byMemory).toBeLessThan(first);
  });

  it('stops starting at the cost ceiling and lets the running workers finish', async () => {
    let spent = false;
    const h = harness({ ceiling: 2, tasks: 6, blocked: () => (spent ? 'the cost ceiling of $5.00 a day is reached ($5.20 spent today)' : null) });
    const done = runPool(h.o);
    await h.tick();
    expect(h.started).toHaveLength(2);
    spent = true;
    await h.finish('wp-1 1.1');
    expect(h.started).toHaveLength(2);
    expect(h.ends.has('wp-1 1.2')).toBe(true);
    await h.finish('wp-1 1.2');
    const r = await done;
    expect(r.stopped).toBe('cost-ceiling');
    expect(r.detail).toMatch(/cost ceiling/);
    expect(r.results).toHaveLength(2);
  });

  it('stops starting when working hours end', async () => {
    let late = false;
    const h = harness({ ceiling: 3, tasks: 6, blocked: () => (late ? 'outside working hours (09:00 to 17:00, mon tue wed thu fri)' : null) });
    const done = runPool(h.o);
    await h.tick();
    expect(h.started).toHaveLength(3);
    late = true;
    await h.finish('wp-1 1.1');
    await h.finish('wp-1 1.2');
    await h.finish('wp-1 1.3');
    const r = await done;
    expect(r.stopped).toBe('working-hours');
    expect(h.started).toHaveLength(3);
  });

  it('starts nothing at all when it is blocked from the first look', async () => {
    const h = harness({ blocked: () => 'outside working hours (09:00 to 17:00, mon)' });
    const r = await runPool(h.o);
    expect(h.started).toEqual([]);
    expect(r.stopped).toBe('working-hours');
  });

  it('stops at the most starts one run is allowed', async () => {
    const h = harness({ ceiling: 2, tasks: 9, maxStarts: 3 });
    const done = runPool(h.o);
    await h.tick();
    await h.finish('wp-1 1.1');
    await h.finish('wp-1 1.2');
    await h.finish('wp-1 1.3');
    const r = await done;
    expect(h.started).toHaveLength(3);
    expect(r.stopped).toBe('max-starts');
  });

  it('does not start a task again that already failed to start', async () => {
    const h = harness({ ceiling: 1, tasks: 2 });
    const done = runPool(h.o);
    await h.tick();
    await h.finish('wp-1 1.1', 'failed-to-start');
    await h.finish('wp-1 1.2');
    const r = await done;
    expect(h.started).toEqual(['wp-1 1.1', 'wp-1 1.2']);
    expect(r.results.map((x) => x.outcome)).toEqual(['failed-to-start', 'finished']);
  });

  it('stops when no task is ready', async () => {
    const r = await runPool(harness({ tasks: 0 }).o);
    expect(r.stopped).toBe('no-work');
    expect(r.results).toEqual([]);
  });
});

// ---- the one claim function ----

const T0 = Date.parse('2026-12-30T12:00:00Z');
const who = (holder: string) => ({ holder, pid: 1, ttlMinutes: 60, now: () => T0 });

describe('one function behind every claim (31.10, 29.7)', { timeout: 180_000 }, () => {
  const bare = () => {
    const dir = join(temp(), 'coordination.git');
    spawnSync('git', ['init', '-q', '--bare', dir]);
    return dir;
  };
  const noGit: Git = () => ({ status: 1, stdout: '' });
  const route = (o: Parameters<typeof openLeases>[0]) => {
    const r = openLeases(o);
    if ('error' in r) throw new Error(r.error);
    return r;
  };

  it('picks the hosted lease when signed in, else the coordination repo, else the plan remote, else a file', () => {
    const base = { leaseDir: join(temp(), 'leases'), git: noGit };
    const coordination = { repo: bare(), cacheDir: join(temp(), 'cache'), run: gitIn };
    expect(route({ ...base, hosted: fakeHostedService(), coordination }).route).toBe('hosted');
    expect(route({ ...base, coordination }).route).toBe('coordination');
    expect(route({ ...base, remote: 'origin' }).route).toBe('remote');
    expect(route(base).route).toBe('file');
  });

  it('refuses a forced route that is not there instead of falling back to another', () => {
    const base = { leaseDir: join(temp(), 'leases'), git: noGit };
    expect(openLeases({ ...base, force: 'hosted' })).toEqual({ error: expect.stringMatching(/needs a signed in/) });
    expect(openLeases({ ...base, force: 'coordination' })).toEqual({ error: expect.stringMatching(/no coordination repo/) });
    expect(route({ ...base, hosted: fakeHostedService(), force: 'file' }).route).toBe('file');
  });

  it('two machines cannot claim one task by the hosted route', () => {
    const service = fakeHostedService(() => T0);
    const base = { leaseDir: join(temp(), 'leases'), git: noGit, hosted: service };
    const a = route(base).store;
    const b = route(base).store;
    expect(a.acquire('wp-1 1.1', who('worker-a'))).toEqual({ ok: true });
    const second = b.acquire('wp-1 1.1', who('worker-b'));
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.holder.holder).toBe('worker-a');
    expect([...b.leased(T0)]).toEqual(['wp-1 1.1']);
    a.release('wp-1 1.1', { holder: 'worker-a' });
    expect(b.acquire('wp-1 1.1', who('worker-b'))).toEqual({ ok: true });
  });

  it('two clones in two folders cannot claim one task by the coordination repo', () => {
    const remote = bare();
    const a = route({ leaseDir: join(temp(), 'la'), git: noGit, coordination: { repo: remote, cacheDir: join(temp(), 'cache-a'), run: gitIn } });
    const b = route({ leaseDir: join(temp(), 'lb'), git: noGit, coordination: { repo: remote, cacheDir: join(temp(), 'cache-b'), run: gitIn } });
    expect(a.route).toBe('coordination');
    expect(a.store.acquire('wp-1 1.1', who('worker-a'))).toEqual({ ok: true });
    const lost = b.store.acquire('wp-1 1.1', who('worker-b'));
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.holder.holder).toBe('worker-a');
    // another task is another claim, and each side sees the other's
    expect(b.store.acquire('wp-1 1.2', who('worker-b'))).toEqual({ ok: true });
    expect([...a.store.leased(T0)].sort()).toEqual(['wp-1 1.1', 'wp-1 1.2']);
    expect(b.store.held!(T0).map((l) => `${l.ref}:${l.holder}`).sort()).toEqual(['wp-1 1.1:worker-a', 'wp-1 1.2:worker-b']);
    // the claims are refs in the coordination repo and no file in a working tree
    expect(gitIn(remote, ['for-each-ref', 'refs/policyascode/leases']).stdout.trim().split('\n')).toHaveLength(2);
    expect(gitIn(remote, ['for-each-ref', 'refs/heads']).stdout.trim()).toBe('');
  });

  it('a release by the holder frees the task for the other clone, and a stale claim can be taken', () => {
    const remote = bare();
    const mk = (n: string) => coordinationLeases({ repo: remote, cacheDir: join(temp(), `cache-${n}`), run: gitIn }) as LeaseStore;
    const a = mk('a');
    const b = mk('b');
    expect(a.acquire('wp-1 1.1', who('worker-a'))).toEqual({ ok: true });
    a.release('wp-1 1.1', { holder: 'worker-a' });
    expect(b.acquire('wp-1 1.1', who('worker-b'))).toEqual({ ok: true });
    const later = { holder: 'worker-a', pid: 1, ttlMinutes: 60, now: () => T0 + 61 * 60_000 };
    expect(a.acquire('wp-1 1.1', later)).toEqual({ ok: true });
  });

  it('two clones sharing a folder cannot claim one task by the file route either', () => {
    const dir = join(temp(), 'leases');
    const a = route({ leaseDir: dir, git: noGit }).store;
    const b = route({ leaseDir: dir, git: noGit }).store;
    expect(a.acquire('wp-1 1.1', who('worker-a'))).toEqual({ ok: true });
    expect(b.acquire('wp-1 1.1', who('worker-b')).ok).toBe(false);
  });

  it('fails closed when the coordination repo cannot be reached', () => {
    const r = route({ leaseDir: join(temp(), 'l'), git: noGit, coordination: { repo: join(temp(), 'nothing-here.git'), cacheDir: join(temp(), 'cache'), run: gitIn } });
    const got = r.store.acquire('wp-1 1.1', who('worker-a'));
    expect(got.ok).toBe(false);
    if (!got.ok) expect(got.holder.holder).toMatch(/could not reach/);
  });

  it('turns owner/name into a GitHub URL and leaves a URL as it is', () => {
    expect(coordinationUrl('acme/coordination')).toBe('https://github.com/acme/coordination.git');
    expect(coordinationUrl('https://git.example.com/a/b.git')).toBe('https://git.example.com/a/b.git');
  });
});

// ---- the first run choice ----

function snapshot(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (name === '.git') continue;
    if (statSync(join(dir, r)).isDirectory()) Object.assign(out, snapshot(dir, r));
    else out[r] = readFileSync(join(dir, r), 'utf8');
  }
  return out;
}

describe('the first run choice (29.5)', () => {
  const gh = { currentLogin: () => 'alice', collaborators: () => [{ login: 'alice', permission: 'admin' as const }] };
  const run = async (dir: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const out: string[] = [];
    asRepo(dir);
    const code = await setupCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => out.push(l) }, yes: true, repoOnly: true, github: gh, pulls: { open: () => ({ url: 'https://github.com/o/r/pull/1' }) }, open: () => undefined, today: '2026-12-30', places: PLACES(), prompter: answersPrompter(answers), machine: () => ({ cores: 16, memoryTotalMb: 32768, memoryFreeMb: 28000 }), ...extra });
    return { code, out: out.join('\n') };
  };
  const section = (dir: string) => parsePolicy(readFileSync(join(dir, 'POLICY.md'), 'utf8')).frontMatter;
  const folder = () => { const d = planFolder(); made.push(d); return d; };
  const NO_PR = { 'roles.pull_request': false };

  it('rules only writes the rules and the choice, and leaves the plan and its page out', async () => {
    const dir = folder();
    const r = await run(dir, { 'level.choice': '1', ...NO_PR });
    expect(r.code).toBe(0);
    expect(section(dir).orchestration).toEqual({ schema: 'orchestration/v1', level: 'rules' });
    expect(section(dir).work).toBeUndefined();
    // --yes is unattended: the agent files are left for the person to build
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
    expect(r.out).toContain('npx policyascode build');
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(false);
    expect(readState(dir)).toMatchObject({ level: 'done', plan: 'skipped', page: 'skipped' });
    expect(r.out).toContain('not in your choice (rules only), skipped');
  });

  it('rules and plan also writes the plan page, and no work section', async () => {
    const dir = folder();
    await run(dir, { 'level.choice': '2', ...NO_PR });
    expect(section(dir).orchestration).toEqual({ schema: 'orchestration/v1', level: 'plan' });
    expect(section(dir).work).toBeUndefined();
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(true);
  });

  it('orchestration on this machine also writes a work section sized to the machine, at most the trial of three', async () => {
    const dir = folder();
    const r = await run(dir, { 'level.choice': '3', 'level.scope': 'machine', ...NO_PR });
    expect(section(dir).orchestration).toEqual({ schema: 'orchestration/v1', level: 'orchestration', scope: 'machine' });
    expect(section(dir).work).toMatchObject({ schema: 'work/v1', workers: 3 });
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(true);
    expect(r.out).toContain('policyascode work up');
    const small = folder();
    await run(small, { 'level.choice': '3', 'level.scope': 'machine', ...NO_PR }, { machine: () => ({ cores: 2, memoryTotalMb: 8192, memoryFreeMb: 6000 }) });
    expect(section(small).work).toMatchObject({ schema: 'work/v1', workers: 1 });
  });

  it('orchestration across the organization writes the coordination repo, and refuses an organization with none', async () => {
    const dir = folder();
    await run(dir, { 'level.choice': 'orchestration', 'level.scope': 'organization', 'level.coordination_repo': 'acme/coordination', ...NO_PR });
    expect(section(dir).orchestration).toEqual({ schema: 'orchestration/v1', level: 'orchestration', scope: 'organization', coordination_repo: 'acme/coordination' });
    const none = folder();
    const r = await run(none, { 'level.choice': '3', 'level.scope': 'organization', ...NO_PR });
    expect(section(none).orchestration).toBeUndefined();
    expect(r.out).toContain('needs a coordination repo');
    expect(readState(none).level).toBe('skipped');
  });

  it('a second run changes nothing, for each choice', async () => {
    for (const answers of [{ 'level.choice': '1' }, { 'level.choice': '2' }, { 'level.choice': '3', 'level.scope': 'machine' }, { 'level.choice': '3', 'level.scope': 'organization', 'level.coordination_repo': 'acme/coordination' }]) {
      const dir = folder();
      const a = { ...answers, ...NO_PR };
      await run(dir, a);
      const before = snapshot(dir);
      const again = await run(dir, a);
      expect(again.code).toBe(0);
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it('naming the step again with the same answers writes the same bytes, and with another answer changes only the section', async () => {
    const dir = folder();
    const a = { 'level.choice': '2', ...NO_PR };
    await run(dir, a);
    const before = snapshot(dir);
    await run(dir, a, { step: 'level' });
    expect(snapshot(dir)).toEqual(before);
    await run(dir, { ...a, 'level.choice': '1' }, { step: 'level' });
    expect(section(dir).orchestration).toEqual({ schema: 'orchestration/v1', level: 'rules' });
    expect(snapshot(dir)['openspec/master-plan.html']).toBe(before['openspec/master-plan.html']);
  });
});

// ---- work up ----

describe('work up (29.6)', () => {
  const NOW = Date.parse('2026-12-30T12:00:00Z');
  const repo = (policy = '') => {
    const base = temp();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    for (const name of ['other', 'lib']) mkdirSync(join(base, name, '.git'), { recursive: true });
    for (const c of ['wp-1-a', 'wp-2-b', 'wp-3-c']) mkdirSync(join(root, 'openspec', 'changes', c), { recursive: true });
    writeFileSync(join(root, 'openspec/changes/wp-1-a/tasks.md'), '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n- [ ] 1.2 Agent: add the filter (done when the test passes)\n');
    writeFileSync(join(root, 'openspec/changes/wp-2-b/tasks.md'), '- [ ] 2.1 Agent: other: add the export (done when the test passes)\n');
    writeFileSync(join(root, 'openspec/changes/wp-3-c/tasks.md'), '- [ ] 3.1 Agent: lib: add the parser (done when the test passes)\n');
    writeFileSync(join(root, 'POLICY.md'), `---\npolicy: app\n${policy}---\n\n# app\n`);
    return { base, root };
  };
  const deps = (over: Partial<WorkDeps> = {}): WorkDeps & { ran: string[] } => {
    const ran: string[] = [];
    return {
      ran,
      git: () => ({ status: 0, stdout: '' }),
      spawn: async (_c, _a, o) => { ran.push(o.cwd); writeFileSync(o.logFile, 'ran\n'); return { code: 0, timedOut: false }; },
      now: () => NOW, pid: 77, ...over,
    };
  };
  const io = () => { const out: string[] = []; return { io: { out: (l: string) => out.push(l), err: (l: string) => out.push(l) }, text: () => out.join('\n') }; };
  const green = { openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true };
  const big = { cores: 16, memoryTotalMb: 32768, memoryFreeMb: 28000 };
  const seams = { machine: () => big, ghSignedIn: () => true as boolean | null };

  it('is a dry run without --go, and shows the clones, the claims, gh and the count', async () => {
    const { root } = repo();
    const s = io();
    const d = deps();
    const code = await workCommand({ cwd: root, io: s.io, sub: 'up' }, d, green, undefined, seams);
    expect(code).toBe(0);
    expect(d.ran).toEqual([]);
    expect(s.text()).toMatch(/Clones: 3 repos \(app, lib, other\)/);
    expect(s.text()).toMatch(/Claims: claims are files in the git common directory/);
    expect(s.text()).toMatch(/gh is signed in/);
    expect(s.text()).toMatch(/Machine: 16 cores/);
    expect(s.text()).toMatch(/This is a dry run/);
  });

  it('with --go runs a pool that refills until the plan has nothing ready, under the ceiling of the work section', async () => {
    const { root } = repo('work:\n  schema: work/v1\n  workers: 2\n');
    const s = io();
    const d = deps();
    const code = await workCommand({ cwd: root, io: s.io, sub: 'up', go: true }, d, green, undefined, seams);
    expect(code).toBe(0);
    // the fake workers open no pull request, so the record lets go of 1.1 and the next task of its change, 1.2, is taken
    expect(d.ran).toHaveLength(4);
    expect(s.text()).toMatch(/4 workers ran \(4 finished\); at most 2 at once/);
    expect(s.text()).toMatch(/Pool: 2 at once, ceiling 2 from the work section/);
    expect(readdirSync(join(root, 'openspec', 'factory')).length).toBeGreaterThan(0);
  });

  it('a flag lowers the ceiling and never raises it', async () => {
    const { root } = repo('work:\n  schema: work/v1\n  workers: 2\n');
    const lowered = io();
    await workCommand({ cwd: root, io: lowered.io, sub: 'up', workers: 1 }, deps(), green, undefined, seams);
    expect(lowered.text()).toMatch(/Pool: 1 at once, ceiling 1/);
    const raised = io();
    await workCommand({ cwd: root, io: raised.io, sub: 'up', workers: 9 }, deps(), green, undefined, seams);
    expect(raised.text()).toMatch(/Pool: 2 at once, ceiling 2/);
  });

  it('starts at once when POLICY.md says orchestration, and holds to what the machine carries', async () => {
    const { root } = repo('orchestration:\n  schema: orchestration/v1\n  level: orchestration\n  scope: machine\nwork:\n  schema: work/v1\n  workers: 6\n');
    const s = io();
    const d = deps();
    await workCommand({ cwd: root, io: s.io, sub: 'up' }, d, green, undefined, { machine: () => ({ cores: 2, memoryTotalMb: 8192, memoryFreeMb: 6000 }), ghSignedIn: () => true });
    expect(d.ran).toHaveLength(4);
    expect(s.text()).toMatch(/Pool: 1 at once, ceiling 6/);
    expect(s.text()).toMatch(/at most 1 at once/);
  });

  it('refuses to start when gh is not signed in, unless the GitHub checks are off', async () => {
    const { root } = repo();
    const s = io();
    const d = deps();
    const off = { machine: () => big, ghSignedIn: () => false as boolean | null };
    expect(await workCommand({ cwd: root, io: s.io, sub: 'up', go: true }, d, green, undefined, off)).toBe(1);
    expect(s.text()).toMatch(/gh auth login/);
    expect(d.ran).toEqual([]);
    expect(await workCommand({ cwd: root, io: io().io, sub: 'up', go: true, noGithubChecks: true }, d, green, undefined, off)).toBe(0);
    expect(d.ran.length).toBeGreaterThan(0);
  });

  it('starts nothing outside working hours and stops at the cost ceiling', async () => {
    const hours = repo('work:\n  schema: work/v1\n  workers: 2\n  working_hours:\n    start: "00:00"\n    end: "00:01"\n');
    const s = io();
    const d = deps({ now: () => new Date(2026, 11, 30, 12, 0, 0).getTime() });
    await workCommand({ cwd: hours.root, io: s.io, sub: 'up', go: true }, d, green, undefined, seams);
    expect(d.ran).toEqual([]);
    expect(s.text()).toMatch(/BLOCKED: outside working hours/);
    const cost = repo('work:\n  schema: work/v1\n  workers: 1\n  cost_ceiling_usd_per_day: 1\n');
    mkdirSync(join(cost.root, 'openspec', 'factory'), { recursive: true });
    const ended = new Date(2026, 11, 30, 11, 0, 0).toISOString();
    writeFileSync(join(cost.root, 'openspec/factory/runs.jsonl'), `${JSON.stringify({ schema: 'policyascode-factory-run/v1', runId: 'r1', taskRef: 'wp-9 9.9', repo: 'app', endedAt: ended, startedAt: ended, outcome: 'merged', costUsd: 2, vendor: 'anthropic' })}\n`);
    const c = io();
    const d2 = deps({ now: () => new Date(2026, 11, 30, 12, 0, 0).getTime() });
    await workCommand({ cwd: cost.root, io: c.io, sub: 'up', go: true }, d2, green, undefined, seams);
    expect(c.text()).toMatch(/cost ceiling/);
    expect(d2.ran).toEqual([]);
  });

  it('claims are shared through the coordination repo, so a task another machine holds is not started', { timeout: 180_000 }, async () => {
    const remote = join(temp(), 'coord.git');
    spawnSync('git', ['init', '-q', '--bare', remote]);
    const a = repo();
    const s = io();
    const d = deps();
    // another machine already holds task 1.1 in the coordination repo
    const other = coordinationLeases({ repo: remote, cacheDir: join(temp(), 'cache-other'), run: gitIn }) as LeaseStore;
    expect(other.acquire('wp-1 1.1', { holder: 'worker-elsewhere', pid: 1, ttlMinutes: 600, now: () => Date.now() })).toEqual({ ok: true });
    const real: WorkDeps = { ...d, git: (cwd, args) => (args[0] === 'worktree' || args[0] === 'fetch' ? { status: 0, stdout: '' } : gitIn(cwd, args)), now: () => Date.now() };
    await workCommand({ cwd: a.root, io: s.io, sub: 'up', go: true, coordination: remote }, real, green, undefined, seams);
    expect(s.text()).toMatch(/claims are git refs in /);
    expect(d.ran.some((p) => p.includes('wp-1_1.1'))).toBe(false);
    expect(d.ran.length).toBeGreaterThan(0);
  });
});
