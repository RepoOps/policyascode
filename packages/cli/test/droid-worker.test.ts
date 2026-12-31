import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { quoteForCmd, workCommand } from '../src/commands/work.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { findAdapter, invocation, selectAdapter } from '../src/route/adapter.js';
import { droidAdapter, droidBanArgs, droidFailure, droidPreflight, droidProviderOf } from '../src/route/droid.js';
import { checkModels, readModels, type ModelsSection } from '../src/route/models.js';
import { appendProbe, probeAdapter, PROBE_PATH, promised } from '../src/route/probe.js';
import { chooseRoute } from '../src/route/route.js';
import { commandDenyRules, guards, violationsIn, WORKER_BANNED_COMMANDS } from '../src/work/guard.js';
import { judge, LOAD_DEFAULTS, loadGate, type LoadReading } from '../src/work/load.js';
import { assistantOf, inventory } from '../src/work/machine.js';
import { learn, emptyState } from '../src/work/learner.js';
import { runPool } from '../src/work/pool.js';
import { buildRecord, parseClaudeOutput, readRecords, RECORD_PATH } from '../src/work/record.js';
import { startOne, type WorkDeps, type WorkOptions, type WorkerResult } from '../src/work/run.js';
import { readFactory } from '../src/work/section.js';
import type { Pick } from '../src/work/select.js';
import { listWorkers } from '../src/work/workers.js';
import { tempDir } from './helpers.js';

const NOW = Date.parse('2026-12-31T09:00:00Z');

/** The result Droid 1.44.1 prints with --output-format json. */
const result = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5000, num_turns: 4, result: 'done', session_id: 's1', usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300, factory_credits: 1234 }, cli_version: '1.44.1', ...over });

const task = (text: string, over: Partial<PlanTask> = {}): PlanTask => ({ ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text, repo: '', file: 'openspec/changes/wp-1/tasks.md', line: 1, launch: false, ...over });

const models = (over: Record<string, unknown> = {}): ModelsSection => readModels({ models: { schema: 'models/v1', assistant: 'droid', default: { model: 'claude-haiku-4-5-20251001' }, ...over } })!;

const git = (cwd: string, args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

const PLAN = '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n- [ ] 1.2 Agent: add the filter (done when the test passes)\n';

/** A repo with a plan and, unless told not to, a POLICY.md and the Droid hook committed, with origin/main at its head. */
function repo(o: { hook?: boolean; policy?: string } = {}): { base: string; root: string; home: string } {
  const base = tempDir();
  const root = join(base, 'app');
  const home = join(base, 'home');
  mkdirSync(join(root, 'openspec', 'changes', 'wp-1'), { recursive: true });
  mkdirSync(home);
  git(root, ['init', '-q', '-b', 'main']);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@localhost'], ['commit.gpgsign', 'false']] as const) git(root, ['config', k, v]);
  writeFileSync(join(root, 'openspec', 'changes', 'wp-1', 'tasks.md'), PLAN);
  writeFileSync(join(root, 'POLICY.md'), o.policy ?? '---\nmodels:\n  schema: models/v1\n  assistant: droid\n  default:\n    model: claude-haiku-4-5-20251001\n---\n# Rules\n');
  if (o.hook !== false) {
    mkdirSync(join(root, '.factory'));
    writeFileSync(join(root, '.factory', 'hooks.json'), JSON.stringify({ PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'policyascode hook droid' }] }] }));
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'first']);
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return { base, root, home };
}

const options = (root: string, base: string, over: Partial<WorkOptions> = {}): WorkOptions => ({
  root, reposDir: base, workersDir: join(base, '_w'), leaseDir: join(root, '.git', 'policyascode', 'leases'), workersState: join(root, '.git', 'policyascode', 'workers'),
  max: 3, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-31', adapter: droidAdapter(), models: models(), ...over,
});

const pick = (n: number): Pick => ({ task: task(`task ${n} (done when the test passes)`, { ref: `wp-1 1.${n}`, num: `1.${n}` }), repo: 'app', frees: 0, rank: n, passedOver: [] });

interface Call { command: string; args: string[]; cwd: string; input: string }
const fakeDroid = (calls: Call[], out: string = result(), code = 0): WorkDeps['spawn'] => async (command, args, o) => {
  calls.push({ command, args, cwd: o.cwd, input: o.input });
  writeFileSync(o.logFile, `${out}\n`);
  return { code, timedOut: false };
};
const deps = (home: string, over: Partial<WorkDeps> = {}): WorkDeps => ({ git, spawn: fakeDroid([]), now: () => NOW, pid: 77, home, env: {}, ...over });

describe('the Droid adapter (44.54)', () => {
  it('runs droid exec at medium autonomy with the routed model, and never skips permissions', () => {
    const a = selectAdapter(models()).adapter;
    const inv = invocation(a, { model: 'claude-haiku-4-5-20251001', effort: 'low', maxUsd: 2 });
    expect(inv).toEqual({ command: 'droid', args: ['exec', '--output-format', 'json', '--auto', 'medium', '--model', 'claude-haiku-4-5-20251001', '--reasoning-effort', 'low'] });
    expect(inv.args.join(' ')).not.toContain('skip-permissions');
    expect(findAdapter(null, 'droid')?.id).toBe('droid');
    expect(checkModels({ schema: 'models/v1', adapters: [{ id: 'droid', vendor: 'x', command: 'droid', args: [], format: 'claude-json' }] }).join()).toMatch(/built in/);
  });

  it('reads turns, tokens and Factory credits, and no dollar figure', () => {
    const u = droidAdapter().parse(`a line on stderr\n${result()}\n`);
    expect(u).toMatchObject({ turns: 4, factoryCredits: 1234, costUsd: null, costEstimated: true, model: null, tokens: { new: 100, cached: 2000, cacheWritten: 300, output: 50 } });
  });

  it('names the model from by_model and counts what subagents used', () => {
    const own = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40, factory_credits: 100 };
    const u = parseClaudeOutput(result({ usage: { ...own, by_model: { 'claude-haiku-4-5-20251001': own } }, child_usage: { ...own, factory_credits: 5 } }));
    expect(u).toMatchObject({ model: 'claude-haiku-4-5-20251001', factoryCredits: 105, tokens: { new: 20, output: 40, cached: 60, cacheWritten: 80 } });
  });

  it('bans making a repository or a new remote, for Droid and for Claude Code', () => {
    const [flag, file] = droidBanArgs(tempDir(), WORKER_BANNED_COMMANDS);
    expect(flag).toBe('--settings');
    const rules = (JSON.parse(readFileSync(file!, 'utf8')) as { permissionRules: { rules: { decision: string; match: { prefix: string[] } }[] } }).permissionRules.rules;
    expect(rules.every((r) => r.decision === 'block')).toBe(true);
    expect(rules.map((r) => r.match.prefix.join(' '))).toEqual(['gh repo create', 'gh repo fork', 'git remote add', 'git remote set-url']);
    expect(commandDenyRules()).toContain('Bash(gh repo create:*)');
    expect([quoteForCmd('Bash(gh repo create:*)'), quoteForCmd('--model'), quoteForCmd('C:\\a b\\')]).toEqual(['"Bash(gh repo create:*)"', '--model', '"C:\\a b\\\\"']);
  });

  it('takes the provider from the model id and holds it to the providers the policy allows', () => {
    expect([droidProviderOf('claude-opus-5-5'), droidProviderOf('gpt-6-sol'), droidProviderOf('gemini-3.8-flash'), droidProviderOf('custom:x')]).toEqual(['anthropic', 'openai', 'google', null]);
    const t = task('add the thing (done when it passes)');
    expect(chooseRoute(models(), t, 'app', droidAdapter())).toMatchObject({ model: 'claude-haiku-4-5-20251001', provider: 'anthropic', refused: null });
    expect(chooseRoute(models({ providers: ['anthropic'] }), t, 'app', droidAdapter()).refused).toBeNull();
    expect(chooseRoute(models({ providers: ['anthropic'], default: { model: 'gpt-6-sol' } }), t, 'app', droidAdapter()).refused).toMatch(/provider "openai"/);
  });

  it('keeps a worker off the Droid hook and settings files', () => {
    expect(violationsIn(['.factory/hooks.json', '.factory/settings.json', 'src/a.ts'], guards()).map((v) => v.path)).toEqual(['.factory/hooks.json', '.factory/settings.json']);
  });

  it('says why a run failed, in plain words', () => {
    const failed = (text: string) => result({ subtype: 'failure', is_error: true, num_turns: 0, result: text });
    expect(droidFailure(failed('Authentication failed. Please log in using /login or set a valid FACTORY_API_KEY environment variable.'), 1)).toMatchObject({ blocksAll: true, message: expect.stringMatching(/not signed in/) });
    for (const text of ['Error: 402 Payment Required', 'You have no active subscription.', 'Request failed with status 402']) expect(droidFailure(text, 1)?.message, text).toMatch(/no plan or model key/);
    expect(droidFailure('Rate limit exceeded', 1)?.message).toMatch(/limit/);
    expect(droidFailure('This action needs a higher autonomy level', 1)).toMatchObject({ blocksAll: false });
    expect(droidFailure(result({ result: 'I added a rate limit to the API; it returns 402.' }), 0)).toBeNull();
    expect(droidFailure('some other crash at 402 ms', 1)).toBeNull();
  });

  it('will not start a worker that the project hooks would not hold', () => {
    const { root, home } = repo();
    const at = (over: Partial<Parameters<typeof droidPreflight>[0]> = {}) => droidPreflight({ dir: root, policyFile: 'POLICY.md', env: {}, home, ...over });
    expect(at()).toBeNull();
    expect(at({ env: { FACTORY_REQUIRE_FOLDER_TRUST: '1' } })).toMatch(/skip the hooks/);
    mkdirSync(join(home, '.factory'));
    writeFileSync(join(home, '.factory', 'settings.json'), '{ "hooksDisabled": true }');
    expect(at()).toMatch(/hooksDisabled/);
    const bare = repo({ hook: false });
    expect(droidPreflight({ dir: bare.root, policyFile: 'POLICY.md', env: {}, home: bare.home })).toMatch(/build --target droid/);
  });
});

describe('the probe (44.54)', () => {
  it('is needed before a run, passes on a Droid output with no dollar figure or model name', async () => {
    const dir = tempDir();
    const file = join(dir, PROBE_PATH);
    const a = droidAdapter();
    expect(promised(a, file).reason).toMatch(/work probe droid/);
    const ran: string[][] = [];
    const r = await probeAdapter(a, { date: '2026-12-31', model: 'claude-haiku-4-5-20251001', run: async (inv) => { ran.push(inv.args); return { code: 0, timedOut: false, output: result() }; } });
    expect(r.passed).toBe(true);
    expect(ran).toHaveLength(2);
    expect(ran[1]).toContain('--model');
    appendProbe(file, r);
    expect(promised(a, file).ok).toBe(true);
  });

  it('fails with the plain message when there is no plan', async () => {
    const r = await probeAdapter(droidAdapter(), { date: '2026-12-31', model: 'x', run: async () => ({ code: 1, timedOut: false, output: 'Error: 402 Payment Required' }) });
    expect(r.passed).toBe(false);
    expect(r.headless.detail).toMatch(/no plan or model key/);
  });
});

describe('a Droid worker (44.54)', () => {
  it('runs in its own worktree with the routed model and fills the factory record', async () => {
    const { base, root, home } = repo();
    const calls: Call[] = [];
    const r = await startOne(options(root, base), pick(1), deps(home, { spawn: fakeDroid(calls) }));
    expect(r.outcome).toBe('finished');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ command: 'droid', cwd: join(base, '_w', 'app-wp-1_1.1') });
    expect(calls[0]!.args).toEqual(['exec', '--output-format', 'json', '--auto', 'medium', '--model', 'claude-haiku-4-5-20251001', '--settings', join(base, '_w', 'droid-worker.settings.json')]);
    expect(calls[0]!.input).toContain('wp-1 1.1');
    expect(calls[0]!.input).toContain('Never create or fork a repository');
    const [rec] = readRecords(join(root, RECORD_PATH)).records;
    expect(rec).toMatchObject({ adapter: 'droid', vendor: 'factory', turns: 4, factoryCredits: 1234, costUsd: null, tokens: { new: 100, cached: 2000, cacheWritten: 300, output: 50 }, route: { model: 'claude-haiku-4-5-20251001', provider: 'anthropic' } });
  });

  it('refuses a repo whose policy no Droid hook enforces, and leaves no branch behind', async () => {
    const { base, root, home } = repo({ hook: false });
    const calls: Call[] = [];
    const r = await startOne(options(root, base), pick(1), deps(home, { spawn: fakeDroid(calls) }));
    expect(r).toMatchObject({ outcome: 'refused', detail: expect.stringMatching(/no Droid hook/) });
    expect(calls).toEqual([]);
    expect(git(root, ['branch', '--list', 'worker/*']).stdout.trim()).toBe('');
  });

  it('stops the pool after the first worker when there is no plan or model key', async () => {
    const { base, root, home } = repo();
    appendProbe(join(root, PROBE_PATH), await probeAdapter(droidAdapter(), { date: '2026-12-31', model: 'm', run: async () => ({ code: 0, timedOut: false, output: result() }) }));
    const calls: Call[] = [];
    const out: string[] = [];
    const code = await workCommand(
      { cwd: root, io: { out: (s: string) => out.push(s), err: (s: string) => out.push(s) }, sub: 'up', go: true, noGithubChecks: true, workers: 1 },
      deps(home, { spawn: fakeDroid(calls, result({ subtype: 'failure', is_error: true, result: 'Error: 402 Payment Required' }), 1) }),
      { openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true }, undefined,
      { machine: () => ({ cores: 8, memoryTotalMb: 32_000, memoryFreeMb: 20_000 }), ghSignedIn: () => true },
    );
    expect(base).toBeTruthy();
    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(out.join('\n')).toMatch(/no plan or model key/);
    expect(git(root, ['branch', '--list', 'worker/*']).stdout.trim()).toBe('');
  }, 60_000);
});

describe('the learner reads Factory credits (44.54)', () => {
  it('moves a class to the model that costs fewer credits', () => {
    const rec = (model: string, credits: number, n: number) =>
      buildRecord({
        runId: `${model}-${n}`, taskRef: `wp-1 ${model}.${n}`, repo: 'app', branch: 'b', startedMs: NOW, endedMs: NOW, ran: 'finished', exitCode: 0, timedOut: false,
        pr: { number: n, url: '', state: 'merged', failedChecksFirst: [], reworkRounds: 0 },
        usage: { model, effort: null, turns: 1, tokens: null, costUsd: null, costEstimated: true, factoryCredits: credits }, vendor: 'factory', machine: null, adapter: 'droid',
        route: { class: 'agent/small/medium/app', model, effort: null, provider: 'anthropic', source: 'default' },
      });
    const records = [1, 2, 3, 4, 5].flatMap((n) => [rec('claude-sonnet-5', 900, n), rec('claude-haiku-4-5-20251001', 100, n)]);
    const m = models({ default: { model: 'claude-sonnet-5' }, thin_below: 5, learner: { ladder: [{ model: 'claude-sonnet-5' }, { model: 'claude-haiku-4-5-20251001' }] } });
    const { report } = learn({ records, models: m, factory: readFactory({}), state: emptyState(), vendor: 'factory', providerFor: droidProviderOf, nowMs: NOW });
    expect(report.classes[0]).toMatchObject({ verdict: 'switch', to: 'claude-haiku-4-5-20251001', reason: expect.stringMatching(/100 Factory credits/) });
  });
});

describe('Droid on the machine (44.55)', () => {
  it('knows a Droid session on Windows, macOS and Linux, and leaves its servers and reports out', () => {
    expect(assistantOf('"C:\\Users\\a b\\bin\\droid.exe" exec --output-format json')).toMatchObject({ tool: 'droid', headless: true });
    expect(assistantOf('C:\\Users\\a b\\bin\\droid.exe')).toMatchObject({ tool: 'droid', headless: false });
    expect(assistantOf('/Users/a/.local/bin/droid exec fix')).toMatchObject({ tool: 'droid', headless: true });
    expect(assistantOf('/home/a/.local/bin/droid')).toMatchObject({ tool: 'droid', headless: false });
    expect(assistantOf('node /usr/lib/node_modules/droid/bin/droid.js exec x')).toMatchObject({ tool: 'droid', headless: true });
    // the Factory app and daemon drive droid exec for a person who types there
    expect(assistantOf('droid exec --input-format stream-jsonrpc --output-format stream-jsonrpc')).toMatchObject({ headless: false });
    for (const not of ['droid daemon', 'droid mcp list', 'droid search x', 'droid doctor', 'node /x/policyascode/dist/cli.js hook droid']) expect(assistantOf(not), not).toBeNull();
  });

  it('names a Droid session and a Droid worker from a fixture process list, and only the pool worker has a pause order', () => {
    const proc = (pid: number, ppid: number, command: string) => ({ pid, ppid, command, memoryMb: 100, cpuMs: 0, startedMs: NOW - 1_000_000 + pid, cpuPercent: 1 });
    const inv = inventory({
      procs: [proc(10, 1, 'droid'), proc(20, 1, 'cmd.exe /d /s /c droid exec --auto medium'), proc(21, 20, 'droid.exe exec --auto medium'), proc(30, 1, '/usr/local/bin/droid exec do it')],
      claims: [], sessionFiles: [], now: NOW,
      workers: [{ ref: 'wp-1 1.1', repo: 'app', branch: 'b', path: '/w', tool: 'droid', poolPid: 1, pid: 20, rank: 1, startedAt: new Date(NOW - 1000).toISOString(), state: 'running' }],
    });
    expect(inv.sessions.map((s) => [s.tool, s.kind, s.pid, s.pauseOrder])).toEqual([['droid', 'person', 10, 'never'], ['droid', 'worker', 21, 1], ['droid', 'worker', 30, 'never']]);
    expect(inv.totals.sessions).toBe(3);
    expect(inv.sessions[1]!.task).toBe('app: wp-1 1.1');
  });

  it('pauses a Droid pool worker under load and resumes it with its work kept', async () => {
    const { base, root, home } = repo();
    let t = NOW;
    const busy: LoadReading = { cpuPercent: 100, memoryFreeMb: 20_000, memoryTotalMb: 49_152, startMs: 100 };
    const calm: LoadReading = { ...busy, cpuPercent: 40 };
    const resumed: string[] = [];
    const tools: (string | undefined)[] = [];
    const registry = join(root, '.git', 'policyascode', 'workers');
    const d = deps(home, {
      now: () => t,
      spawn: async (command, _args, o) => {
        expect(command).toBe('droid');
        writeFileSync(o.logFile, `${result()}\n`);
        o.onStart?.(1234);
        tools.push(listWorkers(registry)[0]?.tool);
        const again = o.input.includes('continuing a task');
        writeFileSync(join(o.cwd, again ? 'finished.txt' : 'partial.txt'), 'work\n');
        if (again) {
          resumed.push(basename(o.cwd));
          return { code: 0, timedOut: false };
        }
        while (!o.shouldStop?.()) await new Promise((r) => setTimeout(r, 2));
        return { code: null, timedOut: false, stopped: true };
      },
    });
    const o = options(root, base);
    let asked: string | null = null;
    const gate = loadGate({ probe: async () => (asked ? calm : busy), marks: LOAD_DEFAULTS, now: () => t });
    let checks = 0;
    const control = { wanted: () => asked };
    const r = await runPool({
      ceiling: 1, maxStarts: 1, machine: () => ({ cores: 8, memoryTotalMb: 32_000, memoryFreeMb: 20_000 }), blocked: () => null,
      pick: (_m, skip) => [pick(1)].filter((p) => !skip.has(p.task.ref)),
      start: (p): Promise<WorkerResult> => startOne(o, p, d, new Set(), { control }),
      load: {
        gate: { ...gate, check: async () => (++checks === 1 ? { state: judge(null, calm, LOAD_DEFAULTS, t), reading: calm } : gate.check()) },
        now: () => t,
        wait: () => {
          let timer: NodeJS.Timeout;
          return { done: new Promise<void>((res) => { timer = setTimeout(() => { t += 70_000; res(); }, 15); }), cancel: () => clearTimeout(timer) };
        },
        pause: (_ref, why) => { asked = why; },
        resume: (p, work) => {
          const why = asked;
          expect(why).toBeTruthy();
          return startOne(o, p, d, new Set(), { control: { wanted: () => null }, resume: work });
        },
      },
    });
    expect(r.results.map((x) => x.outcome)).toEqual(['finished']);
    expect(resumed).toEqual(['app-wp-1_1.1']);
    expect(tools).toEqual(['droid', 'droid']);
    const tree = join(base, '_w', 'app-wp-1_1.1');
    expect(git(tree, ['log', '--format=%s']).stdout).toContain('checkpoint: wp-1 1.1 paused for machine load');
    expect(git(tree, ['show', '--stat', '--format=', 'HEAD']).stdout).toContain('partial.txt');
    expect(existsSync(join(tree, 'finished.txt'))).toBe(true);
    expect(readFileSync(join(root, '.git', 'policyascode', 'handoff', 'wp-1_1.1.md'), 'utf8')).toContain('partial.txt');
  }, 60_000);
});
