import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { doctorCommand } from '../src/commands/doctor.js';
import { sessionsCommand } from '../src/commands/sessions.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { checkWork } from '../src/work/section.js';
import { assessHook, listHooks, packageRunner, type HookEntry, type HookRunner } from '../src/work/hooks.js';
import { fileLeases } from '../src/work/lease-store.js';
import { judge, LOAD_DEFAULTS, LOAD_PATH, loadGate, mayResume, parseVmStat, readLoadLog, readMarks, shouldShed, type LoadReading, type LoadState } from '../src/work/load.js';
import { assistantOf, inventory } from '../src/work/machine.js';
import { runPool, type PoolEvent } from '../src/work/pool.js';
import { clockMs, parsePs, parseStat, parseWindows, parseWindowsSample, withCpu, type Proc } from '../src/work/procs.js';
import { startOne, type WorkDeps, type WorkOptions, type WorkerResult } from '../src/work/run.js';
import type { Pick } from '../src/work/select.js';
import { listWorkers, pauseOrder, type WorkerEntry } from '../src/work/workers.js';
import { tempDir } from './helpers.js';

const NOW = Date.parse('2026-12-31T09:00:00Z');
const calm: LoadReading = { cpuPercent: 40, memoryFreeMb: 20_000, memoryTotalMb: 49_152, startMs: 100 };
const busy: LoadReading = { ...calm, cpuPercent: 100 };
const middle: LoadReading = { ...calm, cpuPercent: 75 };

const sink = () => {
  const out: string[] = [];
  return { io: { out: (s: string) => out.push(s), err: (s: string) => out.push(s) }, text: () => out.join('\n') };
};

const proc = (pid: number, ppid: number, command: string, over: Partial<Proc> & { cpuPercent?: number } = {}) => ({ pid, ppid, command, memoryMb: 100, cpuMs: 0, startedMs: NOW - 3_600_000 + pid, cpuPercent: 1, ...over });
const worker = (ref: string, pid: number, rank: number, over: Partial<WorkerEntry> = {}): WorkerEntry => ({ ref, repo: 'app', branch: `worker/${ref}`, path: '/w', poolPid: 1, pid, rank, startedAt: new Date(NOW - 600_000 + pid).toISOString(), state: 'running', ...over });

describe('the process table', () => {
  it('reads the Windows, ps and /proc forms', () => {
    expect(parseWindows('12|4|104857600|20000000|1700000000000|"C:\\a b\\claude.exe" -p\r\nnot a line\r\n')).toEqual([{ pid: 12, ppid: 4, memoryMb: 100, cpuMs: 2000, startedMs: 1_700_000_000_000, command: '"C:\\a b\\claude.exe" -p' }]);
    expect(clockMs('1-02:03:04')).toBe(93_784_000);
    expect(parsePs('  7   1  2048 0:01.50 01:00 /usr/bin/claude -p\n', NOW)[0]).toMatchObject({ pid: 7, ppid: 1, memoryMb: 2, cpuMs: 1500, startedMs: NOW - 60_000 });
    expect(parseWindowsSample('c|1|1000\n---1000\nc|1|3000\n1|0|0|30000000|5|a\n', 4)![0]!.cpuPercent).toBe(50);
    expect(parseStat('9 (a) b) S 3 9 9 0 -1 0 0 0 0 0 150 50 0 0 20 0 1 0 1000 0 0', 1_000_000)).toEqual({ pid: 9, ppid: 3, cpuMs: 2000, startedMs: 1_010_000 });
    expect(parseVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 64.\nPages inactive: 64.\n')).toBe(2);
  });
  it('gives each process its share of all cores between two reads', () => {
    const a = [proc(1, 0, 'x', { cpuMs: 1000 })];
    expect(withCpu(a, [{ ...a[0]!, cpuMs: 3000 }], 1000, 4)[0]!.cpuPercent).toBe(50);
    expect(withCpu([], a, 1000, 4)[0]!.cpuPercent).toBeNull();
  });
});

describe('one list of sessions, subagents and workers (42.1)', () => {
  it('tells an assistant from a hook, an app helper and a server', () => {
    expect(assistantOf('C:\\Users\\a b\\.local\\bin\\claude.exe -p')).toMatchObject({ tool: 'claude', headless: true });
    expect(assistantOf('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js')).toMatchObject({ tool: 'claude', headless: false });
    expect(assistantOf('codex exec fix it')).toMatchObject({ tool: 'codex', headless: true });
    for (const not of ['node /x/policyascode/dist/cli.js hook claude-code', 'claude mcp serve', '"C:\\Program Files\\WindowsApps\\Claude_1\\app\\Claude.exe"', 'C:\\x\\AnthropicClaude\\app-1\\claude.exe --type=renderer', 'bash -c "claude -p"']) expect(assistantOf(not), not).toBeNull();
  });

  const procs = [
    proc(10, 1, 'claude', { cpuPercent: 4, memoryMb: 500 }),
    proc(11, 10, 'node mcp-server.js', { cpuPercent: 2, memoryMb: 120 }),
    proc(20, 1, 'cmd.exe /d /s /c claude -p', { memoryMb: 5 }),
    proc(21, 20, 'claude.exe -p --output-format json', { cpuPercent: 22, memoryMb: 1900 }),
    proc(22, 21, 'claude.exe -p', { cpuPercent: 31, memoryMb: 1100 }),
    proc(30, 1, 'cmd.exe /c claude -p', { memoryMb: 5 }),
    proc(31, 30, 'claude.exe -p', { cpuPercent: 18, memoryMb: 1600 }),
    proc(40, 1, 'node /n/node_modules/@openai/codex/bin/codex.js exec task', { memoryMb: 60 }),
    proc(41, 40, '/n/node_modules/@openai/codex/vendor/codex exec task', { memoryMb: 200 }),
    proc(50, 1, 'chrome.exe'),
  ];
  const claim = (ref: string, session: string, tasks: string[]) => ({ repo: 'app', claim: { ref, holder: `session ${session}`, seen: '', ageMinutes: 1, meta: { kind: ref.startsWith('session:') ? ('session' as const) : ('task' as const), session, repo: 'app', branch: 'b', machine: 'm', tasks, titles: [], files: [] } } });

  it('names each session once, with its tree added up, its task from the claim and the pause order by rank', () => {
    const inv = inventory({
      procs, now: NOW,
      claims: [claim('session:abc', 'abc', ['wp-1 1.1']), claim('session:gone', 'gone', [])],
      workers: [worker('wp-2 2.1', 20, 3), worker('wp-2 2.2', 30, 7), worker('wp-2 2.3', 0, 9, { pid: null, state: 'paused', paused: { ref: 'wp-2 2.3', repo: 'app', branch: 'b', path: '/w', from: 'origin/main', usedMs: 1, pauses: 1, handoffFile: '/h.md', committed: true, why: 'CPU is 100%' } })],
      sessionFiles: [{ pid: 10, sessionId: 'abc', cwd: '/x/app', kind: 'interactive' }],
    });
    expect(inv.sessions.map((s) => [s.id, s.kind, s.pid, s.pauseOrder, s.state])).toEqual([
      ['s1', 'person', 10, 'never', 'running'],
      ['w1', 'worker', 21, 2, 'running'],
      ['w2', 'worker', 31, 1, 'running'],
      ['w3', 'worker', null, 'never', 'paused'],
      ['w4', 'worker', 40, 'never', 'running'],
      ['a1', 'subagent', 22, 'with w1', 'running'],
    ]);
    expect(inv.sessions[0]).toMatchObject({ task: 'app: wp-1 1.1', cpuPercent: 6, memoryMb: 620 });
    expect(inv.sessions[3]).toMatchObject({ handoffFile: '/h.md' });
    expect(inv.sessions[4]!.memoryMb).toBe(260);
    expect(inv.unmatchedClaims.map((c) => c.session)).toEqual(['gone']);
    expect(inv.totals).toMatchObject({ sessions: 6, running: 5, paused: 1, waiting: 0 });
  });

  it('work sessions shows the total against the machine, and --json fills the machine panel', async () => {
    // nested, so the workspace scan of sibling folders does not walk the whole temp folder
    const root = join(tempDir(), 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    const seams = { processes: () => procs, load: async () => busy, sessionFiles: () => [], now: () => NOW, sleep: async () => undefined, cores: 8, hooks: { home: root } };
    const s = sink();
    expect(await sessionsCommand({ cwd: root, io: s.io }, seams)).toBe(0);
    expect(s.text()).toMatch(/CPU is 100%/);
    expect(s.text()).toMatch(/5 sessions \(5 running, 0 paused, 0 waiting\): .* MB of 49152 MB/);
    const j = sink();
    await sessionsCommand({ cwd: root, io: j.io, json: true }, seams);
    const data = JSON.parse(j.text());
    for (const k of ['banner', 'load', 'totals', 'sessions', 'today', 'pauses', 'hooks', 'limits']) expect(data, k).toHaveProperty(k);
    expect(data.sessions[0]).toHaveProperty('pauseOrder');
  });
});

describe('the load marks (42.2)', () => {
  it('holds above the high mark, keeps holding between the marks and starts again below the low mark', () => {
    let s: LoadState | null = null;
    const step = (r: LoadReading | null, at: number) => (s = judge(s, r, LOAD_DEFAULTS, at));
    expect(step(middle, 0).holding).toBe(false);
    expect(step(busy, 1000).holding).toBe(true);
    expect(shouldShed(s!, LOAD_DEFAULTS, 1000 + 119_000)).toBe(false);
    expect(shouldShed(s!, LOAD_DEFAULTS, 1000 + 120_000)).toBe(true);
    expect(step(middle, 200_000).holding).toBe(true);
    expect(shouldShed(s!, LOAD_DEFAULTS, 900_000)).toBe(false);
    expect(step(calm, 300_000).holding).toBe(false);
    expect(mayResume(s!, LOAD_DEFAULTS, 300_000)).toBe(false);
    expect(mayResume(s!, LOAD_DEFAULTS, 420_000)).toBe(true);
    expect(step({ ...calm, memoryFreeMb: 500 }, 1).why).toMatch(/memory/);
    expect(step({ ...calm, startMs: 9000 }, 2).why).toMatch(/9000 ms to start/);
    expect(step(null, 3)).toMatchObject({ holding: true, highSince: null });
  });

  it('is set in the work section, inside the package range', () => {
    expect(checkWork({ schema: 'work/v1', load: { cpu_high: 80, cpu_low: 50 } })).toEqual([]);
    expect(checkWork({ schema: 'work/v1', load: { cpu_high: 100 } })[0]).toMatch(/from 30 to 95/);
    expect(checkWork({ schema: 'work/v1', load: { cpu_high: 50, cpu_low: 60 } })[0]).toMatch(/below cpu_high/);
    expect(readMarks({ work: { load: { cpu_high: 70 } } })).toMatchObject({ cpuHigh: 70, cpuLow: 65, fromFile: ['cpuHigh'] });
    expect(readMarks({})).toMatchObject(LOAD_DEFAULTS);
  });

  const task = (n: number): PlanTask => ({ ref: `wp-1 1.${n}`, change: 'wp-1', num: `1.${n}`, kind: 'agent', done: false, text: `add part ${n} (done when the test passes)`, repo: '', file: 'openspec/changes/wp-1/tasks.md', line: n, launch: false });
  const pick = (n: number): Pick => ({ task: task(n), repo: 'app', frees: 0, rank: n, passedOver: [] });
  const clock = () => {
    let now = NOW;
    return { now: () => now, wait: (ms: number) => ({ done: new Promise<void>((r) => setTimeout(() => { now += ms; r(); }, 2)), cancel: () => undefined }) };
  };

  it('starts nothing under a high reading, starts after it falls, and records why', async () => {
    const dir = tempDir();
    const file = join(dir, LOAD_PATH);
    const c = clock();
    let reads = 0;
    const gate = loadGate({ probe: async () => (++reads <= 3 ? busy : calm), marks: LOAD_DEFAULTS, now: c.now, logFile: file });
    const events: PoolEvent[] = [];
    const started: number[] = [];
    const r = await runPool({
      ceiling: 1, maxStarts: 1, machine: () => ({ cores: 8, memoryTotalMb: 32_000, memoryFreeMb: 20_000 }), blocked: () => null,
      pick: (_m, skip) => [pick(1)].filter((p) => !skip.has(p.task.ref)),
      start: async (p) => { started.push(reads); return { ref: p.task.ref, repo: 'app', branch: 'b', path: '', outcome: 'finished' }; },
      load: { gate, now: c.now, wait: c.wait, pause: () => undefined, resume: async () => { throw new Error('none'); } },
      onEvent: (e) => events.push(e),
    });
    expect(started).toEqual([4]);
    expect(r.results).toHaveLength(1);
    expect(events.map((e) => e.kind)).toEqual(['hold', 'start-again', 'start', 'end', 'stop']);
    const log = readLoadLog(file).filter((e) => e.event !== 'sample');
    expect(log.map((e) => e.event)).toEqual(['hold', 'start-again']);
    expect(log[0]!.why).toMatch(/CPU is 100%/);
  });

  it('gives up after a bounded wait when the load never falls, and starts nothing', async () => {
    const c = clock();
    const gate = loadGate({ probe: async () => null, marks: LOAD_DEFAULTS, now: c.now });
    const r = await runPool({
      ceiling: 1, maxStarts: 1, machine: () => ({ cores: 8, memoryTotalMb: 32_000, memoryFreeMb: 20_000 }), blocked: () => null,
      pick: () => [pick(1)], start: async () => { throw new Error('started'); },
      load: { gate, now: c.now, wait: c.wait, pause: () => undefined, resume: async () => { throw new Error('none'); }, maxWaitMs: 60_000 },
    });
    expect(r).toMatchObject({ stopped: 'load', results: [] });
    expect(r.detail).toMatch(/could not be read/);
  });

  it('pauses two workers in rank order, keeps their work and resumes them (42.3)', async () => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(root);
    const git = (cwd: string, args: string[]) => {
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
      return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    };
    git(root, ['init', '-q', '-b', 'main']);
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@localhost'], ['commit.gpgsign', 'false']] as const) git(root, ['config', k, v]);
    writeFileSync(join(root, 'README.md'), 'app\n');
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'first']);
    git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);

    const c = clock();
    const leaseDir = join(root, '.git', 'policyascode', 'leases');
    const registry = join(root, '.git', 'policyascode', 'workers');
    const resumed: string[] = [];
    let finishFirst = false;
    const deps: WorkDeps = {
      git, pid: 77, now: c.now,
      spawn: async (_cmd, _args, o) => {
        const ref = basename(o.cwd);
        const again = o.input.includes('continuing a task');
        writeFileSync(o.logFile, 'ran\n');
        writeFileSync(join(o.cwd, again ? 'finished.txt' : 'partial.txt'), 'work\n');
        o.onStart?.(1234);
        if (again) {
          resumed.push(ref);
          if (resumed.length === 2) finishFirst = true;
          return { code: 0, timedOut: false };
        }
        for (;;) {
          if (o.shouldStop?.()) return { code: null, timedOut: false, stopped: true };
          if (finishFirst) return { code: 0, timedOut: false };
          await new Promise((r) => setTimeout(r, 2));
        }
      },
    };
    const o: WorkOptions = { root, reposDir: base, workersDir: join(base, '_w'), leaseDir, workersState: registry, max: 3, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-31' };

    const paused: string[] = [];
    const asked: string[] = [];
    const wanted = new Map<string, string>();
    const gate = loadGate({ probe: async () => (asked.length < 2 ? busy : calm), marks: LOAD_DEFAULTS, now: c.now, logFile: join(root, LOAD_PATH) });
    const control = (ref: string) => ({ wanted: () => wanted.get(ref) ?? null });
    const siblings = new Set(['wp-1_1.1.json', 'wp-1_1.2.json', 'wp-1_1.3.json']);
    let calls = 0;
    const start = async (p: Pick): Promise<WorkerResult> => {
      const res = await startOne(o, p, deps, siblings, { control: control(p.task.ref) });
      if (res.outcome === 'paused') paused.push(res.ref);
      return res;
    };
    const r = await runPool({
      ceiling: 3, maxStarts: 3, machine: () => ({ cores: 8, memoryTotalMb: 32_000, memoryFreeMb: 20_000 }), blocked: () => null,
      pick: (_m, skip) => [pick(1), pick(2), pick(3)].filter((p) => !skip.has(p.task.ref)),
      start,
      load: {
        // calm until all three run, then loaded until two are paused
        gate: { ...gate, check: async () => (++calls === 1 ? { state: judge(null, calm, LOAD_DEFAULTS, c.now()), reading: calm } : gate.check()) },
        now: c.now, wait: c.wait,
        pause: (ref, why) => { asked.push(ref); wanted.set(ref, why); },
        resume: (p, work) => {
          wanted.delete(p.task.ref);
          return startOne(o, p, deps, siblings, { control: control(p.task.ref), resume: work });
        },
      },
    });

    expect(asked).toEqual(['wp-1 1.3', 'wp-1 1.2']);
    expect(paused).toEqual(['wp-1 1.3', 'wp-1 1.2']);
    expect(resumed).toEqual(['app-wp-1_1.2', 'app-wp-1_1.3']);
    expect(r.results.map((x) => x.outcome)).toEqual(['finished', 'finished', 'finished']);
    expect(r.paused).toEqual([]);
    const tree = join(base, '_w', 'app-wp-1_1.3');
    expect(git(tree, ['log', '--format=%s']).stdout).toContain('checkpoint: wp-1 1.3 paused for machine load');
    expect(git(tree, ['show', '--stat', '--format=', 'HEAD']).stdout).toContain('partial.txt');
    const handoff = readFileSync(join(root, '.git', 'policyascode', 'handoff', 'wp-1_1.3.md'), 'utf8');
    expect(handoff).toMatch(/paused: CPU is 100%/);
    expect(handoff).toContain('partial.txt');
    expect(existsSync(join(tree, 'finished.txt'))).toBe(true);
    expect(listWorkers(registry)).toEqual([]);
    expect(fileLeases(leaseDir).leased(c.now()).size).toBe(0);
    const log = readLoadLog(join(root, LOAD_PATH));
    expect(log.filter((e) => e.event === 'pause').map((e) => [e.worker, e.workKept])).toEqual([['wp-1 1.3', 'commit and handoff'], ['wp-1 1.2', 'commit and handoff']]);
    expect(log.filter((e) => e.event === 'resume').map((e) => e.worker)).toEqual(['wp-1 1.2', 'wp-1 1.3']);
  }, 60_000);

  it('pauses the lowest ranked first, then the youngest', () => {
    const at = (rank: number, startedAt: string) => ({ rank, startedAt });
    expect(pauseOrder([at(1, 'a'), at(5, 'a'), at(5, 'b'), at(0, 'a')])).toEqual([at(0, 'a'), at(5, 'b'), at(5, 'a'), at(1, 'a')]);
  });
});

describe('the hook budget (42.4)', () => {
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/tools/slow-guard.js"', timeout: 60, onFailure: 'block' }] }, { matcher: '*', hooks: [{ type: 'command', command: 'npx -y promptcompute hook claude-code', timeout: 5 }] }],
      PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'npx -y promptcompute hook claude-code', timeout: 5 }] }],
    },
  };
  const fixture = () => {
    const root = tempDir();
    mkdirSync(join(root, '.claude'));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify(settings));
    writeFileSync(join(root, 'POLICY.md'), '---\nversion: 1\nname: app\n---\n');
    return root;
  };
  const run: HookRunner = (h) => ({ seconds: h.command.startsWith('npx') ? 6 : 30, timedOut: h.command.startsWith('npx'), ran: true, at: '2026-12-31T09:00:00Z' });

  it('knows a package runner from a program with a similar name', () => {
    for (const c of ['npx -y x hook', '"C:\\n\\npx.cmd" x', 'sh -c "pnpm dlx x"', 'bunx x']) expect(packageRunner(c), c).toBeTruthy();
    for (const c of ['node npx-shim.js', 'policyascode hook claude-code', '/bin/nnpx x']) expect(packageRunner(c), c).toBeNull();
  });

  it('doctor names the slow hook and the npx hook, what each costs per tool call, and the fix for each', async () => {
    const root = fixture();
    const s = sink();
    await doctorCommand({ cwd: root, io: s.io, timeHooks: true, hooks: { home: root, run } });
    expect(s.text()).toMatch(/warn  hook slow-guard\.js .*30 s a run, 30 s per tool call, limit 60 s; takes 30 s of its 60 s limit; it blocks the call/);
    expect(s.text()).toMatch(/warn  hook promptcompute hook claude-code .*6 s a run, 12 s per tool call, limit 5 s; starts a package through npx on every tool call; took more than its 5 s limit/);
    expect(s.text()).toMatch(/fix for slow-guard\.js: Start it faster/);
    expect(s.text()).toMatch(/fix for promptcompute hook claude-code: Install the package/);
    expect(s.text()).toContain('about 42 s is added to each tool call');
  });

  it('doctor with no --time-hooks runs nothing and still names the npx hook', async () => {
    const root = fixture();
    const s = sink();
    await doctorCommand({ cwd: root, io: s.io, hooks: { home: root, run: () => { throw new Error('ran a hook'); } } });
    expect(s.text()).toMatch(/starts a package through npx/);
    expect(s.text()).toContain('doctor --time-hooks');
  });

  it('warns at a third of the limit and not under it', () => {
    const h: HookEntry = { ...listHooks(fixture(), { home: tempDir() })[0]!, failClosed: true };
    expect(assessHook(h, { seconds: 1.8, timedOut: false, ran: true, at: '' }).level).toBe('ok');
    expect(assessHook(h, { seconds: 21, timedOut: false, ran: true, at: '' }).level).toBe('warn');
    expect(assessHook(h, { seconds: 68, timedOut: true, ran: true, at: '' }).level).toBe('fail');
  });
});
