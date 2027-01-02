import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workCommand } from '../src/commands/work.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { claudeAdapter } from '../src/route/adapter.js';
import { checkModels, readModels, type ModelsSection } from '../src/route/models.js';
import { choosePhases, chooseRoute, parseClassKey } from '../src/route/route.js';
import { StreamMeter, parseStream } from '../src/work/context.js';
import { FLOOR_PATH, readFloor } from '../src/work/floor.js';
import { HANDOFF_FILE, PLAN_FILE, parseHandoff } from '../src/work/handoff.js';
import { LEAN_FLAGS, floorGain, leanArgs, namedFiles, planSlice } from '../src/work/lean.js';
import { emptyState, learn, overridesOf } from '../src/work/learner.js';
import { buildRecord, readRecords, RECORD_PATH, type RunRecord } from '../src/work/record.js';
import { startWorkers, type WorkDeps, type WorkOptions } from '../src/work/run.js';
import { FACTORY_DEFAULTS, reviewTunerChange } from '../src/work/section.js';
import type { Pick } from '../src/work/select.js';
import { cleanup, tempDir } from './helpers.js';

const T0 = Date.parse('2026-12-30T12:00:00Z');
const task = (text: string, over: Partial<PlanTask> = {}): PlanTask => ({ ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text, repo: '', file: 'openspec/changes/wp-1/tasks.md', line: 3, launch: false, ...over });
const pick = (t: PlanTask): Pick => ({ task: t, repo: 'app', frees: 0 }) as Pick;

const section = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'models/v1',
  providers: ['anthropic'],
  prices: [
    { model: 'big-1', date: '2026-12-01', per_million: { new: 15, cached: 1.5, cache_written: 18.75, output: 75 } },
    { model: 'mid-1', date: '2026-12-01', per_million: { new: 3, cached: 0.3, cache_written: 3.75, output: 15 } },
    { model: 'small-1', date: '2026-12-01', per_million: { new: 1, cached: 0.1, cache_written: 1.25, output: 5 } },
  ],
  routes: [{ size: 'small', risk: 'low', model: 'mid-1' }],
  default: { model: 'mid-1' },
  floor: { model: 'floor-1', effort: 'high' },
  ceilings: { task_usd: 5, day_usd: 20 },
  phases: { plan: { model: 'big-1', effort: 'high' }, execute: { model: 'mid-1' }, verify: { model: 'small-1' } },
  learner: { tolerance_points: 3, explore_share: 0.1, ladder: [{ model: 'big-1' }, { model: 'mid-1' }, { model: 'small-1' }] },
  context: { window_tokens: 100_000, max_share: 0.6, cost_per_turn_multiple: 3, max_restarts: 2 },
  ...over,
});
const models = (over: Record<string, unknown> = {}): ModelsSection => readModels({ models: section(over) })!;

/** The result line `claude -p --output-format json` prints. */
const result = (model: string, cost: number, text = 'done'): string => JSON.stringify({ type: 'result', result: text, total_cost_usd: cost, num_turns: 2, usage: { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 30, output_tokens: 5 }, modelUsage: { [model]: { costUSD: cost } } });

/** One assistant response in a stream: usage and the blocks it holds. */
const turn = (id: string, model: string, ctx: { n?: number; c?: number; w?: number; o?: number }, blocks: unknown[] = []): string =>
  JSON.stringify({ type: 'assistant', message: { id, model, content: blocks, usage: { input_tokens: ctx.n ?? 0, cache_read_input_tokens: ctx.c ?? 0, cache_creation_input_tokens: ctx.w ?? 0, output_tokens: ctx.o ?? 0 } } });
const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });
const toolResult = (id: string, chars: number): string => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(chars) }] } });

describe('the models section: phases, learner, context and lean', () => {
  it('accepts the new fields and reads them back', () => {
    expect(checkModels(section())).toEqual([]);
    const m = models({ lean: { enabled: true, mcp_config: '.claude/lean-mcp.json' } });
    expect(m.phases?.plan?.model).toBe('big-1');
    expect(m.learner).toMatchObject({ tolerance_points: 3, explore_share: 0.1 });
    expect(m.context).toMatchObject({ window_tokens: 100_000, max_share: 0.6, max_restarts: 2 });
    expect(m.lean).toEqual({ enabled: true, mcp_config: '.claude/lean-mcp.json' });
  });
  it('names each problem, and holds restarts to the package limit', () => {
    const bad = checkModels(section({ phases: { think: {}, plan: { model: '' } }, learner: { explore_share: 0.9 }, context: { max_restarts: 6, max_share: 2 }, lean: { enabled: 'yes', mcp_config: '../x' } })).join('\n');
    expect(bad).toContain('models.phases.think is not a field');
    expect(bad).toContain('models.phases.plan.model');
    expect(bad).toContain('models.learner.explore_share');
    expect(bad).toContain('models.context.max_restarts is 6, above the most the package allows, 5');
    expect(bad).toContain('models.context.max_share');
    expect(bad).toContain('models.lean.enabled');
    expect(bad).toContain('models.lean.mcp_config');
  });
  it('leaves each part out when the file does', () => {
    expect(readModels({ models: { schema: 'models/v1' } })).toMatchObject({ phases: null, learner: null, context: null, lean: null });
  });
});

describe('three phase workers (33.5)', () => {
  const adapter = claudeAdapter();
  const medium = task(`add the retry to the fetch helper in src/fetch.ts and cover it with a test, ${'keeping the change inside the helper and its test; '.repeat(7)}(done when the test passes)`);
  const small = task('fix the typo in the readme heading (done when the test passes)');
  const risky = task('change the auth check for the permission step (done when the test passes)');

  it('gives each phase its own model and skips the plan for a small, well specified task', () => {
    const m = models();
    const full = choosePhases(m, chooseRoute(m, medium, 'app', adapter), medium.text, adapter)!;
    expect(full.phases.map((p) => `${p.phase}:${p.model}`)).toEqual(['plan:big-1', 'execute:mid-1', 'verify:small-1']);
    const s = choosePhases(m, chooseRoute(m, small, 'app', adapter), small.text, adapter)!;
    expect(s.phases.map((p) => p.phase)).toEqual(['execute', 'verify']);
    expect(s.skippedPlan).toContain('small');
    // no done-when: the plan phase stays
    const vague = task('fix the typo in the readme heading');
    expect(choosePhases(m, chooseRoute(m, vague, 'app', adapter), vague.text, adapter)!.phases[0]?.phase).toBe('plan');
  });
  it('keeps the floor model in every phase of a high risk task, and never skips its plan', () => {
    const m = models();
    const p = choosePhases(m, chooseRoute(m, risky, 'app', adapter), risky.text, adapter)!;
    expect(p.phases.map((x) => `${x.phase}:${x.model}`)).toEqual(['plan:floor-1', 'execute:floor-1', 'verify:floor-1']);
    expect(p.skippedPlan).toBeNull();
  });
  it('refuses a phase on a provider the policy does not allow', () => {
    const m = models({ phases: { plan: { model: 'gpt-x', provider: 'openai' } } });
    expect(choosePhases(m, chooseRoute(m, medium, 'app', adapter), medium.text, adapter)!.refused).toContain('plan phase names provider "openai"');
  });

  const setup = (m: ModelsSection, script: (call: { n: number; args: string[]; input: string; cwd: string; logFile: string }) => Promise<void> | void) => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    const calls: { args: string[]; input: string }[] = [];
    const o: WorkOptions = { root, reposDir: base, workersDir: join(base, '_w'), leaseDir: join(base, 'l'), max: 1, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30', models: m, adapter };
    let clock = 0;
    const d: WorkDeps = {
      git: () => ({ status: 0, stdout: '' }),
      spawn: async (_c, args, s) => {
        calls.push({ args, input: s.input });
        await script({ n: calls.length, args, input: s.input, cwd: s.cwd, logFile: s.logFile });
        return { code: 0, timedOut: false };
      },
      now: () => T0 + clock++ * 1000,
      pid: 7,
      machine: () => ({ cores: 1, memoryTotalMb: 1, memoryUsedMb: 1 }),
    };
    return { base, root, o, d, calls };
  };
  const modelOf = (args: string[]): string | undefined => args[args.indexOf('--model') + 1];

  it('runs plan, execute and verify with three models, and each reads only what it should', async () => {
    const m = models({ context: undefined });
    const s = setup(m, ({ n, args, cwd, logFile }) => {
      if (n === 1) {
        mkdirSync(join(cwd, '.policyascode'), { recursive: true });
        writeFileSync(join(cwd, PLAN_FILE), '## Goal\nRetry the fetch.\n## Files\n- src/fetch.ts: add the retry loop\n## Steps\n1. add it\n## Checks\nnpm test\n');
        writeFileSync(logFile, result('big-1', 0.4, 'planned'));
      } else if (n === 2) writeFileSync(logFile, `EXECUTE-ONLY-NOISE\n${result('mid-1', 0.2, 'opened https://github.com/o/r/pull/9')}`);
      else writeFileSync(logFile, result('small-1', 0.05, 'checked\nVERDICT: pass'));
      void args;
    });
    const [res] = await startWorkers(s.o, [pick(medium)], s.d);
    expect(res?.outcome).toBe('finished');
    expect(s.calls.map((c) => modelOf(c.args))).toEqual(['big-1', 'mid-1', 'small-1']);
    const [plan, exec, verify] = s.calls.map((c) => c.input);
    // plan: the task and the repo instructions, no code changes, and no plan to read
    expect(plan).toContain('planning phase');
    expect(plan).toContain('Do not change any code');
    expect(plan).not.toContain('Retry the fetch');
    // execute: the plan and the files it names; no exploring, and no instruction to read NEXT.md
    expect(exec).toContain('Retry the fetch');
    expect(exec).toContain('src/fetch.ts: add the retry loop');
    expect(exec).toContain('Do not explore the repo beyond them');
    expect(exec).not.toContain('Read openspec/NEXT.md');
    // verify: fresh context. The task, the plan and the diff; nothing the execute session printed
    expect(verify).toContain('verify phase');
    expect(verify).toContain('git diff');
    expect(verify).toContain('Retry the fetch');
    expect(verify).not.toContain('EXECUTE-ONLY-NOISE');
    expect(verify).not.toContain('opened https://github.com');
    const [r] = readRecords(join(s.root, RECORD_PATH)).records;
    expect(r?.phases?.map((p) => `${p.phase}:${p.model}`)).toEqual(['plan:big-1', 'execute:mid-1', 'verify:small-1']);
    expect(r?.model).toBe('mid-1');
    expect(r?.costUsd).toBeCloseTo(0.65, 6);
    cleanup(s.base);
  });
  it('goes straight to the execute phase for a small task', async () => {
    const s = setup(models({ context: undefined }), ({ n, logFile }) => writeFileSync(logFile, result(n === 1 ? 'mid-1' : 'small-1', 0.1, 'VERDICT: pass')));
    await startWorkers(s.o, [pick(small)], s.d);
    expect(s.calls.map((c) => modelOf(c.args))).toEqual(['mid-1', 'small-1']);
    cleanup(s.base);
  });
  it('runs the execute phase without a plan when the plan phase wrote none, and says so', async () => {
    const s = setup(models({ context: undefined }), ({ logFile }) => writeFileSync(logFile, result('mid-1', 0.1, 'VERDICT: pass')));
    const [res] = await startWorkers(s.o, [pick(medium)], s.d);
    expect(res?.outcome).toBe('finished');
    expect(s.calls[1]?.input).not.toContain('The plan:');
    cleanup(s.base);
  });
  it('refuses to start when a phase names a provider that is not allowed', async () => {
    const s = setup(models({ phases: { plan: { model: 'gpt-x', provider: 'openai' } } }), () => undefined);
    const [res] = await startWorkers(s.o, [pick(medium)], s.d);
    expect(res?.outcome).toBe('refused');
    expect(s.calls).toHaveLength(0);
    cleanup(s.base);
  });
});

describe('the context measures (33.8)', () => {
  const stream = [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    turn('m1', 'mid-1', { n: 100, c: 0, w: 8000, o: 50 }, [use('t1', 'Read', { file_path: 'src/a.ts' }), use('t2', 'Read', { file_path: 'src/b.ts' })]),
    toolResult('t1', 4000),
    toolResult('t2', 40_000),
    turn('m2', 'mid-1', { n: 50, c: 8000, w: 11000, o: 200 }, [{ type: 'text', text: 'I will edit src/a.ts' }, use('t3', 'Read', { file_path: 'src/a.ts' })]),
    toolResult('t3', 4000),
    turn('m3', 'mid-1', { n: 40, c: 19000, w: 1200, o: 300 }, [use('t4', 'Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' })]),
    // the same response repeats its usage on a second line: it counts once
    turn('m3', 'mid-1', { n: 40, c: 19000, w: 1200, o: 300 }, [{ type: 'text', text: 'done' }]),
    JSON.stringify({ type: 'result', result: 'ok', total_cost_usd: 0.1, num_turns: 3 }),
  ].join('\n');
  const prices = section().prices as ModelsSection['prices'];

  it('gives the size per turn, the cache hit rate and the cost per turn', () => {
    const m = parseStream(stream, { prices: models().prices });
    expect(m.turns).toBe(3);
    expect(m.perTurn.map((t) => t.contextTokens)).toEqual([8100, 19050, 20240]);
    expect(m.peakContextTokens).toBe(20240);
    expect(m.cacheHitRate).toBeCloseTo((0 + 8000 + 19000) / (8100 + 19050 + 20240), 6);
    expect(m.perTurn[0]?.cacheHitRate).toBe(0);
    // turn 1: 100 new, 8000 written, 50 out on mid-1 prices
    expect(m.perTurn[0]?.costUsd).toBeCloseTo((100 * 3 + 8000 * 3.75 + 50 * 15) / 1e6, 6);
    expect(m.costPerTurn).toBeCloseTo(m.costUsd! / 3, 6);
    void prices;
  });
  it('finds the largest contributors and counts the repeated reads', () => {
    const m = parseStream(stream);
    expect(m.floorTokens).toBe(8100);
    expect(m.contributors[0]).toMatchObject({ kind: 'tool-output', tokens: 10_000 });
    expect(m.repeatedReads).toEqual([{ path: 'src/a.ts', count: 2, wastedTokens: 1000 }]);
    expect(m.contributors.some((c) => c.kind === 'repeated-read' && c.tokens === 1000)).toBe(true);
    expect(m.toolSizesEstimated).toBe(true);
  });
  it('shares the tokens never used again: the unused read and the earlier copy of a re-read file', () => {
    const m = parseStream(stream);
    // src/b.ts (10000 tokens, read on turn 1, never mentioned again) and the first copy of src/a.ts (1000 tokens, read again) are dead weight
    const carried = 8100 + 19050 + 20240;
    expect(m.carriedTokens).toBe(carried);
    expect(m.unusedTokens).toBe(10_000 * 3 + 1000 * 3);
    expect(m.unusedShare).toBeCloseTo(33_000 / carried, 6);
  });
  it('uses the measured floor when it is given, and reads a stream a chunk at a time', () => {
    const m = parseStream(stream, { floorTokens: 81_000 });
    expect(m.floorTokens).toBe(81_000);
    expect(m.contributors[0]).toMatchObject({ kind: 'floor', tokens: 81_000 });
    const meter = new StreamMeter();
    for (let i = 0; i < stream.length; i += 37) meter.push(stream.slice(i, i + 37));
    meter.push('\n');
    expect(meter.measures().turns).toBe(3);
  });
  it('knows nothing from an empty stream, and no price means no cost', () => {
    const e = parseStream('not json\n{"type":"result"}\n');
    expect(e).toMatchObject({ turns: 0, cacheHitRate: null, floorTokens: null, unusedShare: null, costUsd: null });
    expect(parseStream(stream).costUsd).toBeNull();
  });
  it('says when the window or the cost per turn passes its limit', () => {
    const meter = StreamMeter.of(stream);
    expect(meter.check({ window_tokens: 100_000, max_share: 0.6, cost_per_turn_multiple: 3 })).toBeNull();
    expect(meter.check({ window_tokens: 30_000, max_share: 0.6, cost_per_turn_multiple: 3 })?.kind).toBe('window');
    // cost per turn: four turns, the last one costs ten times the second
    const grow = [turn('a', 'mid-1', { n: 1000 }), turn('b', 'mid-1', { n: 1000 }), turn('c', 'mid-1', { n: 4000 }), turn('d', 'mid-1', { n: 10_000 })].join('\n');
    const hit = StreamMeter.of(grow).check({ window_tokens: 1_000_000, max_share: 0.9, cost_per_turn_multiple: 3 }, models().prices, '2026-12-30');
    expect(hit?.kind).toBe('cost-per-turn');
    expect(StreamMeter.of(grow).check({ window_tokens: 1_000_000, max_share: 0.9, cost_per_turn_multiple: 3 })).toBeNull();
  });
  it('reads the shape Claude Code 2.1.358 printed for a real two turn run', () => {
    // taken from `claude -p --output-format stream-json --verbose` on 2026-12-30, with the path and the file text shortened
    const real = [
      '{"type":"system","subtype":"init"}',
      '{"type":"rate_limit_event"}',
      '{"type":"assistant","message":{"id":"msg_a","model":"claude-haiku-5-5","usage":{"input_tokens":2,"cache_creation_input_tokens":8151,"cache_read_input_tokens":26198,"cache_creation":{"ephemeral_5m_input_tokens":0},"output_tokens":21,"service_tier":"standard"},"content":[{"type":"tool_use","id":"toolu_01","name":"Read","input":{"file_path":"/repo/package.json"}}]}}',
      '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01","type":"tool_result","content":"1\\t{\\n2\\t  \\"name\\": \\"@policyascode/cli\\"\\n3\\t}"}]}}',
      '{"type":"assistant","message":{"id":"msg_b","model":"claude-haiku-5-5","usage":{"input_tokens":2,"cache_creation_input_tokens":1180,"cache_read_input_tokens":34349,"output_tokens":5},"content":[{"type":"text","text":"The package name is @policyascode/cli."}]}}',
      '{"type":"result","subtype":"success","result":"The package name is @policyascode/cli.","total_cost_usd":0.0071,"num_turns":2}',
    ].join('\n');
    const m = parseStream(real);
    expect(m.perTurn.map((t) => t.contextTokens)).toEqual([34_351, 35_531]);
    expect(m.perTurn[0]?.cacheHitRate).toBeCloseTo(26_198 / 34_351, 6);
    expect(m.contributors.find((c) => c.kind === 'tool-output')?.label).toContain('Read /repo/package.json');
  });
  it('prints the measures of a log with work context', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'run.log'), stream);
    const out: string[] = [];
    const code = await workCommand({ cwd: dir, io: { out: (l: string) => out.push(l), err: (l: string) => out.push(l) }, sub: 'context', logFile: 'run.log' } as never);
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('3 turns, peak 20240 tokens');
    expect(text).toContain('read 2 times: src/a.ts');
    expect(text).toContain('never used again');
    cleanup(dir);
  });
});

describe('restart with a handoff (33.10)', () => {
  const adapter = claudeAdapter();
  const big = task(`rework the loader in src/load.ts ${'and keep going '.repeat(10)} (done when the test passes)`);
  const heavy = (id: string): string => [turn(`${id}a`, 'mid-1', { w: 20_000, o: 10 }), turn(`${id}b`, 'mid-1', { c: 20_000, n: 45_000, o: 10 })].join('\n') + '\n';
  const light = [turn('l1', 'mid-1', { w: 20_000, o: 10 }), JSON.stringify({ type: 'result', result: 'opened the pull request', total_cost_usd: 0.3, num_turns: 3, modelUsage: { 'mid-1': { costUSD: 0.3 } } })].join('\n') + '\n';

  const setup = (m: ModelsSection, script: (n: number, s: { cwd: string; logFile: string; input: string; args: string[]; onOutput?: (c: string) => boolean }) => Promise<{ stopped?: boolean } | void>) => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    const calls: { args: string[]; input: string; logFile: string }[] = [];
    const o: WorkOptions = { root, reposDir: base, workersDir: join(base, '_w'), leaseDir: join(base, 'l'), max: 1, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30', models: m, adapter };
    let clock = 0;
    const d: WorkDeps = {
      git: () => ({ status: 0, stdout: '' }),
      spawn: async (_c, args, s) => {
        calls.push({ args, input: s.input, logFile: s.logFile });
        const r = await script(calls.length, { ...s, args });
        return { code: r?.stopped ? null : 0, timedOut: false, ...(r?.stopped ? { stopped: true } : {}) };
      },
      now: () => T0 + clock++ * 1000,
      pid: 7,
      machine: () => ({ cores: 1, memoryTotalMb: 1, memoryUsedMb: 1 }),
    };
    return { base, root, o, d, calls };
  };
  const noPhases = { phases: undefined };

  it('stops a session that passes its limit, restarts with the handoff the worker wrote, and finishes', async () => {
    const m = models(noPhases);
    const s = setup(m, async (n, { cwd, logFile, onOutput }) => {
      if (n === 1) {
        // the worker saw its context grow, wrote a handoff and the dispatcher's watch fired on the stream
        mkdirSync(join(cwd, '.policyascode'), { recursive: true });
        writeFileSync(join(cwd, HANDOFF_FILE), '# Handoff for wp-1 1.1\n\nWhy this session ended: the context grew\n\n## Done\n- the loader reads the file\n\n## Remaining\n- the retry\n- the test\n\n## Files\n- src/load.ts\n\n## Decisions\n- keep the old signature\n');
        writeFileSync(logFile, heavy('a'));
        return { stopped: onOutput?.(heavy('a')) === true };
      }
      writeFileSync(logFile, light);
      return undefined;
    });
    const [res] = await startWorkers(s.o, [pick(big)], s.d);
    expect(res?.outcome).toBe('finished');
    expect(s.calls).toHaveLength(2);
    // a context limit needs the stream, so the stream form of the command is used
    expect(s.calls[0]?.args).toContain('stream-json');
    // the second session has only the task and the handoff
    expect(s.calls[1]?.input).toContain('Session 2');
    expect(s.calls[1]?.input).toContain('- the retry');
    expect(s.calls[1]?.input).toContain('keep the old signature');
    expect(s.calls[1]?.input).not.toContain('Before you start:');
    const [r] = readRecords(join(s.root, RECORD_PATH)).records;
    expect(r?.restarts).toBe(1);
    expect(res?.detail).toContain('1 fresh session');
    // the handoff is a file a person can read
    const kept = readFileSync(join(s.o.workersDir, 'app-wp-1_1.1.handoff-1.md'), 'utf8');
    expect(parseHandoff(kept)).toMatchObject({ done: ['the loader reads the file'], remaining: ['the retry', 'the test'], files: ['src/load.ts'], decisions: ['keep the old signature'] });
    cleanup(s.base);
  });
  it('writes the handoff itself when the worker was stopped before it could', async () => {
    const s = setup(models(noPhases), async (n, { logFile, onOutput }) => {
      if (n === 1) {
        writeFileSync(logFile, heavy('a'));
        return { stopped: onOutput?.(heavy('a')) === true };
      }
      writeFileSync(logFile, light);
      return undefined;
    });
    await startWorkers(s.o, [pick(big)], s.d);
    const kept = readFileSync(join(s.o.workersDir, 'app-wp-1_1.1.handoff-1.md'), 'utf8');
    expect(kept).toContain('Written by the dispatcher');
    expect(kept).toContain('% of the 100000 token window');
    expect(parseHandoff(kept)?.writtenByDispatcher).toBe(true);
    expect(s.calls[1]?.input).toContain('Written by the dispatcher');
    cleanup(s.base);
  });
  it('restarts no more than the limit allows, then leaves the task to be split', async () => {
    const s = setup(models({ ...noPhases, context: { window_tokens: 100_000, max_share: 0.6, max_restarts: 2 } }), async (_n, { logFile, onOutput }) => {
      writeFileSync(logFile, heavy('x'));
      return { stopped: onOutput?.(heavy('x')) === true };
    });
    const [res] = await startWorkers(s.o, [pick(big)], s.d);
    expect(s.calls).toHaveLength(3);
    expect(res?.outcome).toBe('needs-split');
    expect(res?.detail).toContain('the 2 restarts allowed are used');
    const split = readFileSync(join(s.o.workersDir, 'app-wp-1_1.1.split.md'), 'utf8');
    expect(split).toContain('Split it');
    const [r] = readRecords(join(s.root, RECORD_PATH)).records;
    expect(r).toMatchObject({ needsSplit: true, restarts: 2 });
    cleanup(s.base);
  });
  it('holds max_restarts to the package limit even if the section is read from an edited file', async () => {
    const m = models(noPhases);
    m.context!.max_restarts = 99;
    const s = setup(m, async (_n, { logFile, onOutput }) => {
      writeFileSync(logFile, heavy('x'));
      return { stopped: onOutput?.(heavy('x')) === true };
    });
    await startWorkers(s.o, [pick(big)], s.d);
    expect(s.calls).toHaveLength(6);
    cleanup(s.base);
  });
  it('starts no fresh session once the task cost ceiling is reached', async () => {
    const m = models({ ...noPhases, ceilings: { task_usd: 0.5 } });
    const s = setup(m, async (_n, { logFile, onOutput }) => {
      writeFileSync(logFile, `${heavy('x')}${JSON.stringify({ type: 'result', result: 'x', total_cost_usd: 0.6, num_turns: 2, modelUsage: { 'mid-1': { costUSD: 0.6 } } })}\n`);
      return { stopped: onOutput?.(heavy('x')) === true };
    });
    const [res] = await startWorkers(s.o, [pick(big)], s.d);
    expect(s.calls).toHaveLength(1);
    expect(res?.outcome).toBe('needs-split');
    expect(res?.detail).toContain('ceiling');
    cleanup(s.base);
  });
  it('does nothing when no limit is set: one session, the old command line', async () => {
    const s = setup(models({ ...noPhases, context: undefined, phases: undefined }), async (_n, { logFile }) => writeFileSync(logFile, light));
    // with no phases, context or lean section, work runs as it always did
    s.o.models = models({ phases: undefined, context: undefined, learner: undefined });
    await startWorkers(s.o, [pick(big)], s.d);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.args).toContain('json');
    expect(s.calls[0]?.args).not.toContain('stream-json');
    cleanup(s.base);
  });
});

describe('the handoff file', () => {
  it('needs the four sections', () => {
    expect(parseHandoff('# Handoff for x\n## Done\n- a\n## Remaining\n- b\n## Files\n## Decisions\n- none\n')).toMatchObject({ done: ['a'], remaining: ['b'], files: [], decisions: [] });
    expect(parseHandoff('# Handoff for x\n## Done\n- a\n')).toBeNull();
    expect(existsSync(HANDOFF_FILE)).toBe(false);
  });
});

describe('the model learner (33.7)', () => {
  const CLS = 'agent/small/low/app';
  const m = models({ phases: undefined });
  let n = 0;
  /** A merged run on a class and model: rework rounds, whether a check failed first, and the dollars. */
  const rec = (cls: string, model: string, o: { rework?: number; failed?: boolean; cost: number; at?: string; outcome?: 'merged' | 'closed' }): RunRecord =>
    buildRecord({
      runId: `r${n++}`, taskRef: `t${n}`, repo: 'app', branch: 'b', startedMs: Date.parse(o.at ?? '2026-12-20T10:00:00Z'), endedMs: Date.parse(o.at ?? '2026-12-20T11:00:00Z'), ran: 'finished', exitCode: 0, timedOut: false,
      pr: { number: n, url: 'u', state: o.outcome ?? 'merged', failedChecksFirst: o.failed ? ['test'] : [], reworkRounds: o.rework ?? 0 },
      usage: { model, effort: null, turns: 3, tokens: null, costUsd: o.cost, costEstimated: false }, vendor: 'anthropic', machine: null, adapter: 'claude',
      route: { class: cls, model, effort: null, provider: 'anthropic', source: 'route' },
    });
  const runs = (cls: string, model: string, count: number, unchanged: number, cost: number, at?: string): RunRecord[] =>
    Array.from({ length: count }, (_x, i) => rec(cls, model, { rework: i < unchanged ? 0 : 1, cost, ...(at ? { at } : {}) }));
  const apply = { ...FACTORY_DEFAULTS, tuner: 'apply' as const };
  const base = { models: m, vendor: 'anthropic', nowMs: Date.parse('2026-12-30T12:00:00Z') };

  const same = (records: RunRecord[], over: Record<string, unknown> = {}) => learn({ ...base, models: models({ phases: undefined, ...over }), records, factory: apply, state: emptyState() }).report.sameMoney;

  it('sets the strong model against cheaper ones for the same money and picks the one that merges most within the tolerance', () => {
    const [c] = same([...runs(CLS, 'big-1', 10, 9, 4), ...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 10, 9, 0.5)]);
    expect(c).toMatchObject({ class: CLS, unit: 'dollars', pick: 'small-1', strong: { model: 'big-1', mergedForSameMoney: 1 } });
    expect(c?.cheaper.map((x) => [x.model, x.mergedForSameMoney, x.withinTolerance])).toEqual([['mid-1', 2, true], ['small-1', 8, true]]);
    expect(c?.reason).toContain('$4.00');
  });
  it('picks the strong model when the cheaper ones fall short on quality, on first checks or on cost per merged task', () => {
    const failing = Array.from({ length: 10 }, (_x, i) => rec(CLS, 'small-1', { cost: 0.1, failed: i < 5 }));
    expect(same([...runs(CLS, 'big-1', 10, 9, 4), ...runs(CLS, 'mid-1', 10, 5, 1), ...failing])[0]?.pick).toBe('big-1');
    // cheaper per run, dearer per merged task
    const closed = Array.from({ length: 9 }, () => rec(CLS, 'mid-1', { cost: 1, outcome: 'closed' }));
    const [c] = same([...runs(CLS, 'big-1', 10, 10, 4), ...runs(CLS, 'mid-1', 1, 1, 1), ...closed]);
    expect(c).toMatchObject({ pick: 'big-1' });
    expect(c?.cheaper[0]).toMatchObject({ model: 'mid-1', mergedForSameMoney: 0.4 });
    // enough runs and nothing merged is a result, not a thin sample
    const none = Array.from({ length: 6 }, () => rec(CLS, 'mid-1', { cost: 1, outcome: 'closed' }));
    expect(same([...runs(CLS, 'big-1', 10, 10, 4), ...none])[0]?.cheaper[0]).toMatchObject({ compared: true, mergedForSameMoney: 0, withinTolerance: false });
  });
  it('says there are too few runs and picks neither', () => {
    const thinStrong = same([...runs(CLS, 'big-1', 4, 4, 4), ...runs(CLS, 'mid-1', 10, 9, 2)])[0];
    expect(thinStrong).toMatchObject({ pick: null });
    expect(thinStrong?.reason).toContain('big-1 has 4 runs of the 5 it needs');
    const thinCheap = same([...runs(CLS, 'big-1', 10, 9, 4), ...runs(CLS, 'mid-1', 4, 4, 1)])[0];
    expect(thinCheap).toMatchObject({ pick: null });
    expect(thinCheap?.reason).toContain('Neither is picked');
    // one cheaper model with enough runs is compared, and the thin one is named
    const part = same([...runs(CLS, 'big-1', 10, 9, 4), ...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 2, 2, 0.1)])[0];
    expect(part).toMatchObject({ pick: 'mid-1' });
    expect(part?.reason).toContain('small-1 (2 runs)');
  });
  it('compares low risk classes only, leaves out a provider not allowed and changes nothing', () => {
    const both = (cls: string) => [...runs(cls, 'big-1', 10, 9, 4), ...runs(cls, 'small-1', 10, 9, 0.5)];
    expect(same([...both('agent/small/medium/app'), ...both('agent/small/high/app')])).toEqual([]);
    expect(same(both(CLS), { learner: { ladder: [{ model: 'big-1' }, { model: 'small-1', provider: 'openai' }] } })).toEqual([]);
    expect(same(both(CLS), { learner: { ladder: [{ model: 'big-1', provider: 'openai' }, { model: 'mid-1' }, { model: 'small-1' }] } })).toEqual([]);
    expect(same(both(CLS), { learner: undefined })).toEqual([]);
    const { report, state } = learn({ ...base, records: [...runs(CLS, 'big-1', 10, 9, 4), ...runs(CLS, 'small-1', 3, 3, 0.5)], factory: apply, state: emptyState() });
    expect(report.changed).toBe(false);
    expect(state).toEqual(emptyState());
  });
  it('suggests the cheapest model within the tolerance of the best, and applies nothing in suggest mode', () => {
    const records = [...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 10, 9, 0.5)];
    const { report, state } = learn({ ...base, records, factory: { ...FACTORY_DEFAULTS, tuner: 'suggest' }, state: emptyState() });
    expect(report.classes).toEqual([expect.objectContaining({ class: CLS, current: 'mid-1', verdict: 'switch', to: 'small-1' })]);
    expect(report.classes[0]?.decision?.action).toBe('suggest');
    expect(overridesOf(state)).toEqual({});
    expect(report.changed).toBe(false);
  });
  it('keeps the dearer model when the cheaper one is outside the tolerance', () => {
    const records = [...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 10, 5, 0.5)];
    const { report } = learn({ ...base, records, factory: apply, state: emptyState() });
    expect(report.classes[0]).toMatchObject({ verdict: 'keep', current: 'mid-1' });
  });
  it('does not judge a thin sample', () => {
    const records = [...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 3, 3, 0.1)];
    expect(learn({ ...base, records, factory: apply, state: emptyState() }).report.classes[0]?.verdict).toBe('hold');
  });
  it('applies a cheaper model in apply mode, then keeps it when the measures hold', () => {
    const before = [...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 10, 9, 0.5)];
    const first = learn({ ...base, records: before, factory: apply, state: emptyState() });
    expect(overridesOf(first.state)).toEqual({ [CLS]: 'small-1' });
    expect(first.state.overrides[CLS]?.before).toMatchObject({ model: 'mid-1', mergeUnchanged: 0.9, costPerMergedTask: 2 });
    // work reads the override, for a class that is not high risk
    const t = task('fix the typo in the readme heading (done when the test passes)');
    expect(chooseRoute(m, t, 'app', claudeAdapter(), { overrides: overridesOf(first.state) })).toMatchObject({ model: 'small-1', source: 'learned' });
    const after = [...before, ...runs(CLS, 'small-1', 8, 8, 0.4, '2026-12-31T10:00:00Z')];
    const second = learn({ ...base, nowMs: Date.parse('2027-01-02T00:00:00Z'), records: after, factory: apply, state: first.state });
    expect(second.report.classes[0]).toMatchObject({ verdict: 'kept' });
    expect(overridesOf(second.state)).toEqual({ [CLS]: 'small-1' });
  });
  it('reverts a change that made a measure worse', () => {
    const before = [...runs(CLS, 'mid-1', 10, 9, 2), ...runs(CLS, 'small-1', 10, 9, 0.5)];
    const first = learn({ ...base, records: before, factory: apply, state: emptyState() });
    const worse = [...before, ...runs(CLS, 'small-1', 8, 3, 0.4, '2026-12-31T10:00:00Z')];
    const second = learn({ ...base, nowMs: Date.parse('2027-01-02T00:00:00Z'), records: worse, factory: apply, state: first.state });
    expect(second.report.classes[0]).toMatchObject({ verdict: 'revert', to: 'mid-1' });
    expect(second.report.classes[0]?.reason).toContain('merge unchanged fell');
    expect(overridesOf(second.state)).toEqual({});
    expect(second.state.reverted).toHaveLength(1);
    // and it is not tried again
    const third = learn({ ...base, nowMs: Date.parse('2027-01-03T00:00:00Z'), records: worse, factory: apply, state: second.state });
    expect(third.report.classes[0]?.verdict).not.toBe('switch');
    expect(overridesOf(third.state)).toEqual({});
  });
  it('refuses to leave its bounds: a high risk class, a provider not allowed, and a model the policy does not name', () => {
    const risky = 'agent/small/high/app';
    const otherProvider = models({ phases: undefined, learner: { ladder: [{ model: 'mid-1' }, { model: 'gpt-x', provider: 'openai' }] }, routes: [{ size: 'small', risk: 'low', model: 'mid-1' }, { size: 'small', risk: 'low', repo: 'site', model: 'gpt-x', provider: 'openai' }] });
    const records = [...runs(risky, 'floor-1', 10, 9, 5), ...runs(risky, 'small-1', 10, 9, 0.5), ...runs('agent/small/low/site', 'mid-1', 10, 9, 2), ...runs('agent/small/low/site', 'gpt-x', 10, 9, 0.2), ...runs('agent/small/medium/app', 'mid-1', 10, 9, 2), ...runs('agent/small/medium/app', 'mystery-9', 10, 9, 0.1)];
    const { report, state } = learn({ ...base, models: otherProvider, records, factory: apply, state: emptyState() });
    const by = (c: string) => report.classes.find((x) => x.class === c)!;
    expect(by(risky)).toMatchObject({ verdict: 'refused' });
    expect(by(risky).reason).toContain('high risk');
    expect(by('agent/small/low/site')).toMatchObject({ verdict: 'refused' });
    expect(by('agent/small/low/site').reason).toContain('openai');
    expect(by('agent/small/medium/app')).toMatchObject({ verdict: 'refused' });
    expect(by('agent/small/medium/app').reason).toContain('not a model the policy names');
    expect(overridesOf(state)).toEqual({});
    expect(state.proposals).toHaveLength(3);
  });
  it('never changes the floor, the ceilings, the providers or its own bounds, in any mode', () => {
    for (const setting of ['models.floor', 'models.floor.model', 'models.ceilings.task_usd', 'models.providers', 'models.context.max_restarts', 'models.learner.explore_share', 'models.prices']) {
      for (const tuner of ['suggest', 'apply'] as const) {
        const d = reviewTunerChange({ setting, to: 'anything' }, { ...FACTORY_DEFAULTS, tuner }, { models: m, vendor: 'anthropic' });
        expect(d.action, `${setting} in ${tuner}`).toBe('refused');
        expect(d.proposal?.setting).toBe(setting);
      }
    }
    // a route inside the bounds is a suggestion or a change, by mode, and nothing when the tuner is off
    const ok = { setting: `models.routes.${CLS}`, to: 'small-1' };
    expect(reviewTunerChange(ok, { ...FACTORY_DEFAULTS, tuner: 'off' }, { models: m, vendor: 'anthropic' }).action).toBe('none');
    expect(reviewTunerChange(ok, { ...FACTORY_DEFAULTS, tuner: 'suggest' }, { models: m, vendor: 'anthropic' }).action).toBe('suggest');
    expect(reviewTunerChange(ok, apply, { models: m, vendor: 'anthropic' }).action).toBe('apply');
    expect(reviewTunerChange(ok, apply).action).toBe('refused');
  });
  it('sends a low risk task to the next cheaper model at the explore share, never a high risk one', () => {
    const adapter = claudeAdapter();
    const low = task('fix the typo in the readme heading (done when the test passes)');
    const risky = task('change the auth check for the permission step (done when the test passes)');
    expect(chooseRoute(m, low, 'app', adapter, { random: () => 0.05 })).toMatchObject({ model: 'small-1', source: 'explore' });
    expect(chooseRoute(m, low, 'app', adapter, { random: () => 0.5 })).toMatchObject({ model: 'mid-1', source: 'route' });
    expect(chooseRoute(m, low, 'app', adapter)).toMatchObject({ model: 'mid-1' });
    expect(chooseRoute(m, risky, 'app', adapter, { random: () => 0.01, overrides: { 'agent/small/high/app': 'small-1' } })).toMatchObject({ model: 'floor-1', source: 'floor' });
    // the cheapest model has nothing cheaper to explore
    const cheap = models({ phases: undefined, routes: [{ size: 'small', risk: 'low', model: 'small-1' }] });
    expect(chooseRoute(cheap, low, 'app', adapter, { random: () => 0.01 })).toMatchObject({ model: 'small-1', source: 'route' });
    // no learner section, no exploring
    expect(chooseRoute(models({ phases: undefined, learner: undefined }), low, 'app', adapter, { random: () => 0.01 }).source).toBe('route');
  });
  it('reads a class key', () => {
    expect(parseClassKey('agent/small/low/app')).toMatchObject({ kind: 'agent', size: 'small', risk: 'low', repo: 'app' });
    expect(parseClassKey('nonsense')).toBeNull();
  });
  it('prints the report with work learn, and writes nothing in suggest mode', async () => {
    const dir = tempDir();
    mkdirSync(join(dir, '.git'), { recursive: true });
    const front = `---\nspec: 0.2\nmodels:\n  schema: models/v1\n  default: { model: mid-1 }\n  routes:\n    - { size: small, risk: low, model: mid-1 }\n  learner: { ladder: [{ model: mid-1 }, { model: small-1 }] }\nfactory:\n  schema: factory/v1\n  tuner: suggest\n---\n# Policy\n`;
    writeFileSync(join(dir, 'POLICY.md'), front);
    mkdirSync(join(dir, 'openspec', 'factory'), { recursive: true });
    writeFileSync(join(dir, RECORD_PATH), [...runs(CLS, 'mid-1', 6, 6, 2), ...runs(CLS, 'small-1', 6, 6, 0.5)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const out: string[] = [];
    const code = await workCommand({ cwd: dir, io: { out: (l: string) => out.push(l), err: (l: string) => out.push(l) }, sub: 'learn' } as never);
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('SWITCH small-1');
    expect(out.join('\n')).toContain('Nothing was changed');
    expect(out.join('\n')).toContain('agent/small/low/app: PICK small-1. for the $2.00 mid-1 spends');
    expect(existsSync(join(dir, 'openspec', 'factory', 'learner.json'))).toBe(false);
    cleanup(dir);
  });
});

describe('start lean (33.9)', () => {
  it('writes down each flag with where it was confirmed', () => {
    expect(LEAN_FLAGS.map((f) => f.flag)).toEqual(['--strict-mcp-config', '--mcp-config', '--disable-slash-commands', '--setting-sources']);
    for (const f of LEAN_FLAGS) {
      expect(f.source).toContain('claude --help');
      expect(f.confirmed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
  it('turns the flags on from the lean section only', () => {
    expect(leanArgs(null)).toEqual([]);
    expect(leanArgs({ enabled: false })).toEqual([]);
    expect(leanArgs({ enabled: true })).toEqual(['--strict-mcp-config', '--disable-slash-commands', '--setting-sources', 'project,local']);
    expect(leanArgs({ enabled: true, mcp_config: '.claude/lean.json', keep_skills: true })).toEqual(['--strict-mcp-config', '--mcp-config', '.claude/lean.json', '--setting-sources', 'project,local']);
  });
  it('gives a worker its slice of the plan and the files it names, and nothing else', () => {
    const tasks = [task('build the record', { num: '30.1', ref: 'wp-1 30.1' }), task('build the tuner of 30.1 that reads src/tune.ts', { num: '30.10', ref: 'wp-1 30.10' }), task('unrelated', { num: '31.1', ref: 'wp-1 31.1' })];
    const slice = planSlice(tasks, tasks[1]!, '## 30. Factory');
    expect(slice).toContain('## 30. Factory');
    expect(slice).toContain('30.10 build the tuner');
    expect(slice).toContain('30.1 build the record');
    expect(slice).not.toContain('unrelated');
    const dir = tempDir();
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'tune.ts'), '');
    expect(namedFiles('edit src/tune.ts and src/missing.ts, then ../outside.md', dir)).toEqual(['src/tune.ts']);
    cleanup(dir);
  });
  it('starts a lean worker with the flags and the brief, not the reading steps', async () => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    const calls: { args: string[]; input: string }[] = [];
    const o: WorkOptions = { root, reposDir: base, workersDir: join(base, '_w'), leaseDir: join(base, 'l'), max: 1, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30', models: models({ phases: undefined, context: undefined, lean: { enabled: true } }), allTasks: [task('fix the typo in the readme heading (done when the test passes)')] };
    const d: WorkDeps = { git: () => ({ status: 0, stdout: '' }), spawn: async (_c, args, s) => { calls.push({ args, input: s.input }); writeFileSync(s.logFile, result('mid-1', 0.1)); return { code: 0, timedOut: false }; }, now: () => T0, pid: 7, machine: () => ({ cores: 1, memoryTotalMb: 1, memoryUsedMb: 1 }) };
    await startWorkers(o, [pick(task('fix the typo in the readme heading (done when the test passes)'))], d);
    expect(calls[0]?.args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--disable-slash-commands', '--setting-sources', 'project,local']));
    // the deny rules stay last: the flag takes a list
    expect(calls[0]?.args.indexOf('--disallowedTools')).toBeGreaterThan(calls[0]!.args.indexOf('--strict-mcp-config'));
    expect(calls[0]?.input).toContain('The part of the plan you need');
    expect(calls[0]?.input).not.toContain('Read openspec/NEXT.md');
    expect(readRecords(join(root, RECORD_PATH)).records[0]).toMatchObject({ lean: true });
    cleanup(base);
  });
  it('measures a lower floor for the lean setup than for the default, on the same model, and prints the flags', async () => {
    const dir = tempDir();
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(join(dir, 'CLAUDE.md'), 'rules\n');
    const out: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) };
    // a fake assistant: the lean flags drop the tool lists and the skills, so the first prompt is smaller
    const spawn: WorkDeps['spawn'] = async (_c, args, s) => {
      const lean = args.includes('--strict-mcp-config');
      writeFileSync(s.logFile, JSON.stringify({ type: 'result', total_cost_usd: lean ? 0.004 : 0.012, num_turns: 1, usage: { input_tokens: 5, cache_creation_input_tokens: lean ? 21_000 : 57_000, cache_read_input_tokens: lean ? 3000 : 24_000, output_tokens: 3 }, modelUsage: { 'small-1': { costUSD: 0.01 } } }));
      return { code: 0, timedOut: false };
    };
    const deps: WorkDeps = { git: () => ({ status: 0, stdout: '' }), spawn, now: () => T0, pid: 1 };
    expect(await workCommand({ cwd: dir, io, sub: 'floor', probe: true, models: ['small-1'] } as never, deps)).toBe(0);
    expect(await workCommand({ cwd: dir, io, sub: 'floor', probe: true, lean: true, models: ['small-1'] } as never, deps)).toBe(0);
    const stored = Object.values(readFloor(dir).setups);
    expect(existsSync(join(dir, FLOOR_PATH))).toBe(true);
    expect(stored).toHaveLength(2);
    const floors = stored.map((e) => ({ lean: Boolean(e.setup.args?.length), tokens: e.models[0]!.floorTokens! }));
    const lean = floors.find((f) => f.lean)!;
    const plain = floors.find((f) => !f.lean)!;
    expect(plain.tokens).toBe(81_005);
    expect(lean.tokens).toBeLessThan(plain.tokens);
    expect(floorGain(plain.tokens, lean.tokens)).toMatchObject({ savedTokens: 81_005 - 24_005 });
    out.length = 0;
    await workCommand({ cwd: dir, io, sub: 'floor', lean: true } as never, deps);
    const text = out.join('\n');
    expect(text).toContain('24005 against 81005');
    expect(text).toContain('Flags used: --strict-mcp-config --disable-slash-commands --setting-sources project,local');
    cleanup(dir);
  });
});
