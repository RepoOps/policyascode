import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main, type MainDeps } from '../src/cli.js';
import { slowStartLine, START_BUDGET_SECONDS } from '../src/hook/slow-start.js';
import { entryFor, unschedulable } from '../src/service/scheduler.js';
import { readService, writeService } from '../src/service/settings.js';
import { LIVE_DATA, LIVE_PAGE, tick, type TickSeams } from '../src/service/tick.js';
import { withClaimHooks } from '../src/setup/machine.js';
import { workersRefusal } from '../src/setup/assistant.js';
import { noticeLine, refreshNotice } from '../src/update/notice.js';
import { isAllowed, markUnattended, setAllowed } from '../src/work/consent.js';
import { cleanup, tempDir } from './helpers.js';
import { MACHINE, scripted } from './setup-fixture.js';
import { CHANGELOG, README, registry } from './update-fixture.js';
import { machineQuestions } from '../src/setup/machine.js';
import type { Ctx } from '../src/setup/ctx.js';

const made: string[] = [];
afterEach(() => made.splice(0).forEach(cleanup));

function machine() {
  const base = realpathSync(tempDir());
  made.push(base);
  const home = join(base, 'home');
  const repo = join(base, 'repo');
  mkdirSync(join(repo, 'openspec', 'changes', 'one'), { recursive: true });
  writeFileSync(join(repo, 'openspec', 'changes', 'one', 'tasks.md'), '- [ ] 1.1 Agent: do the thing (done when it passes)\n');
  const ran: string[] = [];
  let cpu = 11;
  const seams: TickSeams = {
    sessions: { processes: () => [], load: async () => ({ cpuPercent: cpu, memoryFreeMb: 9000, memoryTotalMb: 16000, startMs: 20 }), sessionFiles: () => [], sleep: async () => undefined, cores: 8, hooks: { home } },
    startPool: (r) => (ran.push(`pool ${r}`), 4242),
    alive: () => false,
    lowerPriority: () => undefined,
  };
  const deps = (confirm?: boolean): MainDeps => ({
    home,
    service: {
      confirm: async () => confirm,
      scheduler: { platform: 'linux', home, node: '/usr/bin/node', cli: '/opt/p/dist/cli.js', path: '/usr/bin', exec: (c, a) => (ran.push([c, ...a].join(' ')), { status: 0, stderr: '' }) },
      seams,
    },
  });
  const run = async (d: MainDeps, ...args: string[]) => {
    const out: string[] = [];
    const code = await main([...args, '--cwd', repo], { out: (l) => out.push(l), err: (l) => out.push(l) }, d);
    return { code, text: out.join('\n') };
  };
  return { home, repo, ran, seams, deps, run, setCpu: (n: number) => (cpu = n) };
}

describe('the background service (42.8, 42.9)', () => {
  it('is off until a person says yes at a terminal, and a no writes nothing', async () => {
    const m = machine();
    expect((await m.run(m.deps(undefined), 'service', 'on')).code).toBe(1);
    expect((await m.run(m.deps(false), 'service', 'on')).code).toBe(0);
    expect(m.ran).toEqual([]);
    expect(readService(m.home).on).toBe(false);
    expect((await m.run(m.deps(), 'service', 'tick')).text).toContain('off');
  });

  it('installs, keeps the page current as the load changes, and uninstalls', async () => {
    const m = machine();
    expect((await m.run(m.deps(true), 'service', 'on')).code).toBe(0);
    const unit = join(m.home, '.config', 'systemd', 'user', 'policyascode.timer');
    expect(readFileSync(unit, 'utf8')).toContain('OnBootSec');
    expect(m.ran).toContain('systemctl --user enable --now policyascode.timer');
    m.ran.length = 0;
    // a second yes changes nothing
    expect((await m.run(m.deps(true), 'service', 'on')).text).toContain('Nothing changed');
    expect(m.ran).toEqual([]);

    await m.run(m.deps(), 'service', 'tick');
    m.setCpu(73);
    await m.run(m.deps(), 'service', 'tick');
    const page = readFileSync(join(m.repo, LIVE_PAGE), 'utf8');
    expect(page).toContain('CPU 73%');
    expect(page).toContain('Updated');
    expect(JSON.parse(readFileSync(join(m.repo, LIVE_DATA), 'utf8')).today).toHaveLength(2);
    expect(m.ran).toEqual([]);

    expect((await m.run(m.deps(), 'service', 'off')).code).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(m.ran).toContain('systemctl --user disable --now policyascode.timer');
    expect(readFileSync(join(m.repo, LIVE_PAGE), 'utf8')).toContain('The background service is off');
  });

  it('starts workers only where a person said they may, and stops when the yes is taken back', async () => {
    const m = machine();
    await m.run(m.deps(true), 'service', 'on');
    await tick({ out: () => undefined, err: () => undefined }, { ...m.seams, home: m.home });
    expect(m.ran.filter((l) => l.startsWith('pool'))).toEqual([]);
    await m.run(m.deps(true), 'service', 'on', '--start-workers');
    expect(isAllowed(m.repo, m.home)).toBe(true);
    await tick({ out: () => undefined, err: () => undefined }, { ...m.seams, home: m.home });
    expect(m.ran.filter((l) => l.startsWith('pool'))).toHaveLength(1);
    setAllowed(m.repo, false, m.home);
    m.ran.length = 0;
    await tick({ out: () => undefined, err: () => undefined }, { ...m.seams, home: m.home });
    expect(m.ran).toEqual([]);
  });

  it('writes an entry for each system, and refuses a copy in the npx cache', () => {
    const win = entryFor(5, { platform: 'win32', home: '/h', node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'C:\\p\\cli.js' });
    expect(win.install[0]![1]).toContain('MINUTE');
    expect(win.files[0]!.content).toContain('""C:\\Program Files\\nodejs\\node.exe"" ""C:\\p\\cli.js"" service tick');
    const mac = entryFor(5, { platform: 'darwin', home: '/h', node: '/n', cli: '/c' });
    expect(mac.files[0]!.content).toContain('<integer>300</integer>');
    expect(unschedulable('/home/x/.npm/_npx/abc/node_modules/policyascode/dist/cli.js')).toContain('npx cache');
  });
});

describe('workers after an unattended setup', () => {
  it('takes a yes only from a terminal', async () => {
    const m = machine();
    expect(await workersRefusal(m.repo, undefined, m.home)).toBeNull();
    markUnattended(m.repo);
    expect(await workersRefusal(m.repo, undefined, m.home)).toContain('at a terminal');
    expect(await workersRefusal(m.repo, async () => false, m.home)).toContain('at a terminal');
    const r = await m.run({ home: m.home }, 'work', 'up');
    expect(r.code).toBe(1);
    expect(await workersRefusal(m.repo, async () => true, m.home)).toBeNull();
    expect(await workersRefusal(m.repo, undefined, m.home)).toBeNull();
  });
});

describe('the update line (42.11)', () => {
  it('asks nothing with the switch off, and shows one line with it on', async () => {
    const m = machine();
    let calls = 0;
    const fetch = (async () => {
      calls += 1;
      throw new Error('offline');
    }) as unknown as typeof globalThis.fetch;
    await refreshNotice({ home: m.home, installed: '0.10.0', fetch });
    expect(calls).toBe(0);
    writeService({ ...readService(m.home), updates: true }, m.home);
    await refreshNotice({ home: m.home, installed: '0.10.0', fetch });
    expect(calls).toBe(1);
    await refreshNotice({ home: m.home, installed: '0.10.0', fetch });
    expect(calls).toBe(1);
    // a day later the fixture registry has a newer version
    await refreshNotice({ home: m.home, installed: '0.10.0', now: Date.now() + 25 * 60 * 60_000, fetch: registry('0.11.0', { 'CHANGELOG.md': CHANGELOG, 'README.md': README }), registry: 'https://registry.test' });
    expect(noticeLine('0.10.0', m.home)).toContain('0.11.0 is published');
    expect(noticeLine('0.10.0', m.home)).toContain('the eleventh thing');
    expect((await m.run({ home: m.home, update: { installed: '0.10.0', fetch: registry('0.11.0', { 'CHANGELOG.md': CHANGELOG, 'README.md': README }), registry: 'https://registry.test' } }, 'work', 'claims')).text).toContain('0.11.0 is published');
    expect(noticeLine('0.11.0', m.home)).toBeNull();
  });
});

describe('the claim and advice hooks (42.10)', () => {
  it('adds both once and keeps what is there', () => {
    const first = withClaimHooks('{"model":"x","hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"mine"}]}]}}', 'policyascode hook claude-code')!;
    const o = JSON.parse(first);
    expect(o.model).toBe('x');
    expect(o.hooks.UserPromptSubmit).toHaveLength(2);
    expect(o.hooks.SessionStart).toHaveLength(1);
    expect(withClaimHooks(first, 'policyascode hook claude-code')).toBe(first);
    expect(withClaimHooks('not json', 'x')).toBeNull();
  });
});

describe('the managed hook start (42.6)', () => {
  it('starts inside a tenth of its limit, and says load is the cause when it does not', () => {
    const cli = resolve(__dirname, '..', 'dist', 'cli.js');
    const m = machine();
    const from = Date.now();
    const r = spawnSync(process.execPath, [cli, 'hook', 'claude-code', '--managed', '--cwd', m.repo], { input: '{}', encoding: 'utf8' });
    const seconds = (Date.now() - from) / 1000;
    expect(r.error).toBeUndefined();
    expect(seconds).toBeLessThan(START_BUDGET_SECONDS);
    expect(slowStartLine(1, m.home)).toBeNull();
    expect(slowStartLine(START_BUDGET_SECONDS + 3, m.home)).toContain('load on this machine');
  });

  it('prints the reason on a simulated slow start and still decides', async () => {
    const m = machine();
    const err: string[] = [];
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    const { Readable } = await import('node:stream');
    Object.defineProperty(process, 'stdin', { value: Readable.from([Buffer.from('{}')]), configurable: true });
    try {
      await main(['hook', 'claude-code', '--managed', '--cwd', m.repo], { out: () => undefined, err: (l) => err.push(l) }, { home: m.home, uptime: () => 30 });
    } finally {
      Object.defineProperty(process, 'stdin', stdin);
    }
    expect(err.join('\n')).toContain('took 30.0 s to start');
  });
});

describe('the setup questions about what runs (42.10)', () => {
  const ask = async (m: ReturnType<typeof machine>, answers: Record<string, unknown>) => {
    const out: string[] = [];
    const prompter = scripted(answers);
    const c = {
      opts: { cwd: m.repo, io: { out: () => undefined, err: () => undefined }, prompter, places: { home: m.home }, machine: MACHINE, scheduler: m.deps().service!.scheduler },
      cwd: m.repo, io: { out: (l: string) => out.push(l), err: (l: string) => out.push(l) }, attended: true, file: 'POLICY.md', forced: false, github: undefined,
    } as unknown as Ctx;
    await machineQuestions(c);
    return { asked: prompter.asked, text: out.join('\n') };
  };
  const state = (m: ReturnType<typeof machine>) => [readService(m.home), existsSync(join(m.repo, '.claude', 'settings.local.json')) ? readFileSync(join(m.repo, '.claude', 'settings.local.json'), 'utf8') : null];

  it('writes nothing on a no, and the stated files on a yes, and a second run changes nothing', async () => {
    const m = machine();
    mkdirSync(join(m.repo, '.claude'), { recursive: true });
    const none = state(m);
    const no = await ask(m, { 'service.on': false, 'service.hooks': false, 'service.updates': false });
    expect(no.asked).toEqual(['service.on', 'service.hooks', 'service.updates']);
    expect(state(m)).toEqual(none);
    expect(m.ran).toEqual([]);

    await ask(m, { 'service.on': true, 'service.hooks': true, 'service.updates': true });
    expect(readService(m.home)).toMatchObject({ on: true, updates: true, repos: [{ path: m.repo, workers: false }] });
    expect(readFileSync(join(m.repo, '.claude', 'settings.local.json'), 'utf8')).toContain('SessionStart');
    const after = state(m);
    m.ran.length = 0;
    const again = await ask(m, { 'service.on': true, 'service.hooks': true, 'service.updates': true });
    expect(again.asked).toEqual([]);
    expect(state(m)).toEqual(after);
    expect(m.ran).toEqual([]);
  });
});
