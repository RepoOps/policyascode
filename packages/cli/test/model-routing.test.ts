import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workCommand } from '../src/commands/work.js';
import { parsePolicy } from '../src/parse/index.js';
import { applyPrices, claudeAdapter, declaredAdapter, findAdapter, invocation, parseDeclared, priceFor, selectAdapter } from '../src/route/adapter.js';
import { checkModels, readModels, type ModelsSection } from '../src/route/models.js';
import { appendProbe, latestProbe, probeAdapter, probeNote, promised, PROBE_PATH, type ProbeRun, type ProbeRunner } from '../src/route/probe.js';
import { chooseRoute, classify } from '../src/route/route.js';
import { validateParsed } from '../src/schema/index.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { appendRecord, buildRecord, readRecords, RECORD_PATH, type RunFacts } from '../src/work/record.js';
import { computeQuality } from '../src/work/quality.js';
import { startWorkers, type WorkDeps, type WorkOptions } from '../src/work/run.js';
import type { Pick } from '../src/work/select.js';
import { cleanup, tempDir } from './helpers.js';

const T0 = Date.parse('2026-12-30T12:00:00Z');

const task = (text: string, over: Partial<PlanTask> = {}): PlanTask => ({ ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text, repo: '', file: 'f', line: 1, launch: false, ...over });

/** A section as POLICY.md front matter would give it. */
const section = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'models/v1',
  assistant: 'acme',
  providers: ['anthropic', 'acme'],
  adapters: [
    { id: 'acme', vendor: 'acme', command: 'acme-cli', args: ['run', '--json'], model_flag: '--use-model', effort_flag: '--think', budget_flag: '--max-spend', format: 'json', output: { model: 'info.model', turns: 'info.turns', cost: 'bill.usd', tokens_new: 'tok.in', tokens_cached: 'tok.hit', tokens_cache_written: 'tok.write', tokens_output: 'tok.out' } },
  ],
  prices: [
    { model: 'small-1', date: '2026-12-01', per_million: { new: 1, cached: 0.1, cache_written: 1.25, output: 5 } },
    { model: 'small-1', date: '2027-01-15', per_million: { new: 2, cached: 0.2, cache_written: 2.5, output: 10 } },
  ],
  routes: [
    { size: 'small', risk: 'low', model: 'small-1', effort: 'low' },
    { size: 'large', model: 'big-1', effort: 'high' },
  ],
  default: { model: 'mid-1' },
  floor: { model: 'floor-1', effort: 'high' },
  ceilings: { task_usd: 5, day_usd: 20 },
  ...over,
});
const models = (over: Record<string, unknown> = {}): ModelsSection => readModels({ models: section(over) })!;

const ACME_OUT = JSON.stringify({ info: { model: 'small-1', turns: 3 }, bill: { usd: 0.5 }, tok: { in: 100, hit: 200, write: 300, out: 50 } });

describe('the models section', () => {
  it('accepts a full section and reads it back', () => {
    expect(checkModels(section())).toEqual([]);
    const m = models();
    expect(m).toMatchObject({ assistant: 'acme', providers: ['anthropic', 'acme'], ceilings: { task_usd: 5, day_usd: 20 }, thin_below: 5 });
    expect(m.routes).toHaveLength(2);
  });
  it('accepts the smallest section', () => {
    expect(checkModels({ schema: 'models/v1' })).toEqual([]);
    expect(readModels({ models: { schema: 'models/v1' } })).toMatchObject({ assistant: 'claude', providers: null, adapters: [], routes: [], default: null, floor: null, ceilings: { task_usd: null, day_usd: null } });
  });
  it('names each problem with its path', () => {
    const bad = checkModels({ schema: 'models/v2', extra: 1, adapters: [{ id: 'claude', vendor: 'x', command: '', args: 'no', format: 'json' }], prices: [{ model: 'm', date: 'today', per_million: { new: -1 } }], routes: [{ size: 'huge', model: '' }], ceilings: { day_usd: 0 } });
    const all = bad.join('\n');
    expect(all).toContain('models.schema must be models/v1');
    expect(all).toContain('models.extra is not a field');
    expect(all).toContain('built in adapter');
    expect(all).toContain('models.adapters[0].command');
    expect(all).toContain('models.adapters[0].output must say where each figure is');
    expect(all).toContain('models.prices[0].date');
    expect(all).toContain('models.prices[0].per_million.new must be a number');
    expect(all).toContain('models.routes[0].size must be one of');
    expect(all).toContain('models.ceilings.day_usd');
  });
  it('is checked by validate, and refused for a push', () => {
    const src = `---\npolicy: t\nspec: "0.2"\nmodels:\n  schema: models/v1\n  routes:\n    - size: small\n      model: small-1\n---\n`;
    const d = validateParsed(parsePolicy(src));
    expect(d.filter((x) => x.severity === 'error')).toEqual([]);
    expect(d.map((x) => x.code)).not.toContain('front-matter/unknown-key');
    expect(validateParsed(parsePolicy(src), { forPush: true }).map((x) => x.code)).toContain('push/models');
    const bad = src.replace('size: small', 'size: tiny');
    expect(validateParsed(parsePolicy(bad)).map((x) => x.code)).toContain('models/section');
  });
});

describe('the assistant adapter', () => {
  it('is Claude Code when the policy says nothing, with the command and mode it was given', () => {
    const c = selectAdapter(null, { command: 'my-claude', permissionMode: 'plan' });
    expect(c.error).toBeNull();
    expect(c.adapter).toMatchObject({ id: 'claude', vendor: 'anthropic', command: 'my-claude', modelFlag: '--model', builtin: true });
    expect(invocation(c.adapter)).toEqual({ command: 'my-claude', args: ['-p', '--output-format', 'json', '--permission-mode', 'plan'] });
  });
  it('adds the model flag only when a model is chosen', () => {
    const a = claudeAdapter();
    expect(invocation(a, { model: 'm-1' }).args.slice(-2)).toEqual(['--model', 'm-1']);
    expect(invocation(a, { model: null }).args).not.toContain('--model');
    // claude declares no effort or budget flag, so a route's effort is recorded and not passed
    expect(invocation(a, { effort: 'high', maxUsd: 3 }).args).toEqual(a.args);
  });
  it('is selected by the policy, with different flags and its own parser', () => {
    const c = selectAdapter(models());
    expect(c.error).toBeNull();
    expect(c.adapter).toMatchObject({ id: 'acme', vendor: 'acme', command: 'acme-cli', builtin: false });
    expect(invocation(c.adapter, { model: 'small-1', effort: 'low', maxUsd: 5 })).toEqual({ command: 'acme-cli', args: ['run', '--json', '--use-model', 'small-1', '--think', 'low', '--max-spend', '5'] });
    expect(c.adapter.parse(ACME_OUT)).toEqual({ model: 'small-1', effort: null, turns: 3, tokens: { new: 100, cached: 200, cacheWritten: 300, output: 50 }, costUsd: 0.5, costEstimated: false });
  });
  it('reports an unknown assistant instead of falling back', () => {
    const c = selectAdapter(models({ assistant: 'nope' }));
    expect(c.error).toContain('declares no adapter with that id');
    expect(findAdapter(models(), 'nope')).toBeNull();
    expect(findAdapter(models(), 'claude')?.builtin).toBe(true);
  });
  it('reads a declared adapter from the last JSON line, and leaves a missing figure null', () => {
    const paths = { cost: 'bill.usd', tokens_output: 'tok.out' };
    expect(parseDeclared(`warning\n${ACME_OUT}\n`, paths)).toMatchObject({ costUsd: 0.5, tokens: { new: 0, output: 50 }, model: null });
    expect(parseDeclared('not json', paths)).toEqual({ model: null, effort: null, turns: null, tokens: null, costUsd: null, costEstimated: true });
    expect(parseDeclared(JSON.stringify({ tok: { out: 4 } }), paths)).toMatchObject({ costUsd: null, costEstimated: true });
    expect(declaredAdapter({ id: 'c', vendor: 'v', command: 'c', args: [], format: 'claude-json' }).parse('{"type":"result","total_cost_usd":1,"num_turns":2}').costUsd).toBe(1);
  });
});

describe('prices', () => {
  const prices = models().prices;
  it('uses the newest price set on or before the day', () => {
    expect(priceFor(prices, 'small-1', '2026-12-30')?.date).toBe('2026-12-01');
    expect(priceFor(prices, 'small-1', '2027-02-01')?.date).toBe('2027-01-15');
    expect(priceFor(prices, 'small-1', '2026-11-30')).toBeNull();
    expect(priceFor(prices, 'other', '2026-12-30')).toBeNull();
  });
  it('estimates a cost from tokens and marks it estimated, and invents no price', () => {
    const usage = { model: 'small-1', effort: null, turns: 1, tokens: { new: 1_000_000, cached: 1_000_000, cacheWritten: 1_000_000, output: 1_000_000 }, costUsd: null, costEstimated: true };
    const est = applyPrices(usage, prices, '2026-12-30');
    expect(est.costUsd).toBeCloseTo(1 + 0.1 + 1.25 + 5, 6);
    expect(est.costEstimated).toBe(true);
    expect(applyPrices(usage, [], '2026-12-30')).toEqual(usage);
    expect(applyPrices(usage, prices, '2026-11-01').costUsd).toBeNull();
    expect(applyPrices({ ...usage, tokens: null }, prices, '2026-12-30').costUsd).toBeNull();
  });
  it('keeps a cost the assistant reported', () => {
    const u = { model: 'small-1', effort: null, turns: 1, tokens: { new: 9, cached: 9, cacheWritten: 9, output: 9 }, costUsd: 0.25, costEstimated: false };
    expect(applyPrices(u, prices, '2026-12-30')).toBe(u);
  });
  it('uses the model the route chose when the output names none', () => {
    const u = { model: null, effort: null, turns: 1, tokens: { new: 1_000_000, cached: 0, cacheWritten: 0, output: 0 }, costUsd: null, costEstimated: true };
    expect(applyPrices(u, prices, '2026-12-30', 'small-1').costUsd).toBe(1);
  });
});

describe('the routing table', () => {
  const adapter = declaredAdapter(models().adapters[0]!);
  const small = task('fix the typo in the readme heading (done when the test passes)');
  const large = task(`rework the loader ${'and keep going '.repeat(60)} (done when the test passes)`);
  const risky = task('change the auth check for the permission step (done when the test passes)');

  it('reads a class from the task: kind, size from its text, repo and risk from its words', () => {
    expect(classify(small, 'app')).toMatchObject({ kind: 'agent', size: 'small', risk: 'low', repo: 'app', key: 'agent/small/low/app' });
    expect(classify(large, 'app').size).toBe('large');
    expect(classify(risky, 'app').risk).toBe('high');
    expect(classify(task('add the sort option to the table (done when it passes)', { repo: 'site' }), 'app')).toMatchObject({ risk: 'medium', repo: 'site' });
    // the notes after the task do not change its size
    expect(classify(task(`add it (done when it passes) (Note 2026-12-30: ${'x'.repeat(2000)})`), 'app').size).toBe('small');
  });
  it('gives two classes two models, and records the effort', () => {
    const a = chooseRoute(models(), small, 'app', adapter);
    const b = chooseRoute(models(), large, 'app', adapter);
    expect(a).toMatchObject({ model: 'small-1', effort: 'low', source: 'route', refused: null });
    expect(b).toMatchObject({ model: 'big-1', effort: 'high', source: 'route' });
  });
  it('sends a high risk class to the floor model whatever a route says', () => {
    const m = models({ routes: [{ risk: 'high', model: 'cheap-1' }] });
    expect(chooseRoute(m, risky, 'app', adapter)).toMatchObject({ model: 'floor-1', effort: 'high', source: 'floor' });
    // with no floor set, the route decides
    expect(chooseRoute(models({ routes: [{ risk: 'high', model: 'cheap-1' }], floor: undefined }), risky, 'app', adapter)).toMatchObject({ model: 'cheap-1', source: 'route' });
  });
  it('falls to the default, then to the assistant own model', () => {
    const plain = task('add the sort option to the table (done when it passes)');
    expect(chooseRoute(models(), plain, 'app', adapter)).toMatchObject({ model: 'mid-1', source: 'default' });
    expect(chooseRoute(models({ default: undefined }), plain, 'app', adapter)).toMatchObject({ model: null, effort: null, source: 'assistant' });
    expect(chooseRoute(null, plain, 'app', claudeAdapter())).toMatchObject({ model: null, source: 'assistant', refused: null });
  });
  it('matches the repo by name, and takes the first route that matches', () => {
    const m = models({ routes: [{ repo: 'SITE', model: 'site-1' }, { model: 'any-1' }] });
    expect(chooseRoute(m, task('add it (done when it passes)', { repo: 'site' }), 'app', adapter).model).toBe('site-1');
    expect(chooseRoute(m, task('add it (done when it passes)'), 'app', adapter).model).toBe('any-1');
  });
  it('refuses a route to a provider the policy does not allow', () => {
    const m = models({ providers: ['acme'], routes: [{ size: 'small', model: 'gpt-x', provider: 'openai' }] });
    const r = chooseRoute(m, small, 'app', adapter);
    expect(r.refused).toContain('provider "openai"');
    expect(r.refused).toContain('allowed: acme');
  });
  it('allows only the selected adapter vendor when the policy lists no providers', () => {
    const m = models({ providers: undefined, routes: [{ model: 'x', provider: 'openai' }] });
    expect(chooseRoute(m, small, 'app', adapter).refused).not.toBeNull();
    expect(chooseRoute(models({ providers: undefined }), small, 'app', adapter).refused).toBeNull();
  });
});

describe('work runs through the adapter', () => {
  const pick = (t: PlanTask): Pick => ({ task: t, repo: 'app', frees: 0 }) as Pick;
  const setup = (m: ModelsSection | null, out: string, spawns: { command: string; args: string[] }[] = []) => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    const adapter = m ? selectAdapter(m).adapter : undefined;
    const o: WorkOptions = { root, reposDir: base, workersDir: join(base, '_w'), leaseDir: join(base, 'l'), max: 1, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30', models: m, ...(adapter ? { adapter } : {}) };
    let n = 0;
    const d: WorkDeps = {
      git: () => ({ status: 0, stdout: '' }),
      spawn: async (command, args, s) => {
        spawns.push({ command, args });
        writeFileSync(s.logFile, out);
        return { code: 0, timedOut: false };
      },
      now: () => T0 + n++ * 1000,
      pid: 7,
      machine: () => ({ cores: 1, memoryTotalMb: 1, memoryUsedMb: 1 }),
    };
    return { base, root, o, d, spawns };
  };
  const small = task('fix the typo in the readme heading (done when the test passes)');

  it('starts the second adapter with its own flags, the routed model and its effort', async () => {
    const spawns: { command: string; args: string[] }[] = [];
    const s = setup(models(), ACME_OUT, spawns);
    const [res] = await startWorkers(s.o, [pick(small)], s.d);
    expect(res?.outcome).toBe('finished');
    expect(spawns[0]).toEqual({ command: 'acme-cli', args: ['run', '--json', '--use-model', 'small-1', '--think', 'low', '--max-spend', '5'] });
    cleanup(s.base);
  });
  it('writes the choice, the adapter and the vendor in the record', async () => {
    const s = setup(models(), ACME_OUT);
    await startWorkers(s.o, [pick(small)], s.d);
    const [r] = readRecords(join(s.root, RECORD_PATH)).records;
    expect(r).toMatchObject({ adapter: 'acme', vendor: 'acme', model: 'small-1', costUsd: 0.5, costEstimated: false, route: { class: 'agent/small/low/app', model: 'small-1', effort: 'low', source: 'route', provider: 'acme' } });
    cleanup(s.base);
  });
  it('estimates the cost from the dated price table when the output has none', async () => {
    const noCost = JSON.stringify({ info: { model: 'small-1', turns: 2 }, tok: { in: 1_000_000, hit: 0, write: 0, out: 0 } });
    const s = setup(models(), noCost);
    await startWorkers(s.o, [pick(small)], s.d);
    expect(readRecords(join(s.root, RECORD_PATH)).records[0]).toMatchObject({ costUsd: 1, costEstimated: true });
    cleanup(s.base);
    const none = setup(models({ prices: [] }), noCost);
    await startWorkers(none.o, [pick(small)], none.d);
    expect(readRecords(join(none.root, RECORD_PATH)).records[0]).toMatchObject({ costUsd: null, costEstimated: true });
    cleanup(none.base);
  });
  it('keeps the old command line for Claude Code with no section', async () => {
    const spawns: { command: string; args: string[] }[] = [];
    const s = setup(null, '{"type":"result","total_cost_usd":1,"num_turns":2}', spawns);
    await startWorkers(s.o, [pick(small)], s.d);
    // the old command line, then the deny rules that keep a worker off POLICY.md, the hook files and the lease folder
    expect(spawns[0]?.command).toBe('claude');
    expect(spawns[0]?.args.slice(0, 5)).toEqual(['-p', '--output-format', 'json', '--permission-mode', 'auto']);
    expect(spawns[0]?.args[5]).toBe('--disallowedTools');
    expect(spawns[0]?.args).toContain('Edit(/POLICY.md)');
    expect(readRecords(join(s.root, RECORD_PATH)).records[0]).toMatchObject({ adapter: 'claude', vendor: 'anthropic', route: { source: 'assistant', model: null } });
    cleanup(s.base);
  });
  it('refuses a route to a provider that is not allowed, starts nothing and writes no record', async () => {
    const spawns: { command: string; args: string[] }[] = [];
    const s = setup(models({ providers: ['acme'], routes: [{ model: 'gpt-x', provider: 'openai' }] }), ACME_OUT, spawns);
    const [res] = await startWorkers(s.o, [pick(small)], s.d);
    expect(res?.outcome).toBe('refused');
    expect(res?.detail).toContain('does not allow');
    expect(spawns).toHaveLength(0);
    expect(existsSync(join(s.root, RECORD_PATH))).toBe(false);
    cleanup(s.base);
  });
  it('stops starting workers once the day ceiling is reached', async () => {
    const spawns: { command: string; args: string[] }[] = [];
    const s = setup(models({ ceilings: { day_usd: 1 } }), ACME_OUT, spawns);
    const f: RunFacts = { runId: 'old', taskRef: 'wp-0 0.1', repo: 'app', branch: 'b', startedMs: T0 + 5000, endedMs: T0 + 6000, ran: 'finished', exitCode: 0, timedOut: false, pr: null, usage: { model: 'm', effort: null, turns: 1, tokens: null, costUsd: 1.5, costEstimated: false }, vendor: 'acme', machine: null };
    appendRecord(join(s.root, RECORD_PATH), buildRecord(f));
    const [res] = await startWorkers(s.o, [pick(small)], s.d);
    expect(res).toMatchObject({ outcome: 'refused' });
    expect(res?.detail).toContain('daily ceiling');
    expect(spawns).toHaveLength(0);
    cleanup(s.base);
  });
  it('notes a run that cost more than the task ceiling', async () => {
    const s = setup(models({ ceilings: { task_usd: 0.25 } }), ACME_OUT);
    const [res] = await startWorkers(s.o, [pick(small)], s.d);
    expect(res?.detail).toContain('passed the task ceiling of $0.25');
    cleanup(s.base);
  });
});

describe('quality per class and model', () => {
  const rec = (i: number, over: Record<string, unknown> = {}) => ({
    ...buildRecord({ runId: `r${i}`, taskRef: `wp-1 1.${i}`, repo: 'app', branch: 'b', startedMs: T0, endedMs: T0 + 60_000, ran: 'finished', exitCode: 0, timedOut: false, pr: { number: i, url: `u${i}`, state: 'merged', failedChecksFirst: [], reworkRounds: 0 }, usage: { model: 'small-1', effort: null, turns: 1, tokens: null, costUsd: 1, costEstimated: false }, vendor: 'acme', machine: null, route: { class: 'agent/small/low/app', model: 'small-1', effort: null, provider: 'acme', source: 'route' } }),
    ...over,
  });
  const fixture = () =>
    [
      rec(1),
      rec(2, { reworkRounds: 1 }),
      rec(3, { checksFailedFirst: ['lint'] }),
      rec(4, { outcome: 'failed', pullRequest: null, checksFailedFirst: null, reworkRounds: null, costUsd: 3 }),
      rec(5),
      rec(6, { model: 'big-1', route: { class: 'agent/large/medium/app', model: 'big-1', effort: null, provider: 'acme', source: 'route' }, costUsd: 4 }),
    ] as never[];
  it('gives each figure for each class and model, with the runs beside it', () => {
    const q = computeQuality(fixture(), { thinBelow: 5 });
    const small = q.rows.find((r) => r.class === 'agent/small/low/app' && r.model === 'small-1')!;
    expect(small).toMatchObject({ runs: 5, merged: 4, mergeUnchangedN: 4, firstTimeCheckPassN: 4, thin: false });
    expect(small.mergeUnchanged).toBeCloseTo(3 / 4);
    expect(small.reworkAfterReview).toBeCloseTo(1 / 4);
    expect(small.firstTimeCheckPass).toBeCloseTo(3 / 4);
    // 1 + 1 + 1 + 3 + 1 dollars over 4 merged tasks: the failed run's cost is counted
    expect(small.costPerMergedTask).toBeCloseTo(7 / 4);
    expect(small.costedRuns).toBe(5);
  });
  it('marks a class with too few runs as thin', () => {
    const q = computeQuality(fixture(), { thinBelow: 5 });
    const big = q.rows.find((r) => r.model === 'big-1')!;
    expect(big).toMatchObject({ class: 'agent/large/medium/app', runs: 1, thin: true, costPerMergedTask: 4 });
    expect(computeQuality(fixture(), { thinBelow: 6 }).rows.every((r) => r.thin)).toBe(true);
  });
  it('gives null, not zero, when nothing can be measured', () => {
    const q = computeQuality([rec(9, { outcome: 'open', pullRequest: null, checksFailedFirst: null, reworkRounds: null, costUsd: null }) as never]);
    expect(q.rows[0]).toMatchObject({ mergeUnchanged: null, firstTimeCheckPass: null, reworkAfterReview: null, costPerMergedTask: null, merged: 0, thin: true });
  });
  it('counts a task merged once however many runs it took, and counts estimated costs', () => {
    const q = computeQuality([rec(1, { taskRef: 'same' }), rec(2, { taskRef: 'same', costEstimated: true })] as never[]);
    expect(q.rows[0]).toMatchObject({ merged: 2, costPerMergedTask: 2, estimatedCostRuns: 1 });
  });
  it('puts a line with no route in unclassified, and one with no model on unknown', () => {
    const q = computeQuality([rec(1, { route: null, model: null }) as never]);
    expect(q.rows[0]).toMatchObject({ class: 'unclassified', model: 'unknown' });
  });
  it('limits the window to the last days', () => {
    const old = rec(1, { endedAt: '2026-01-01T00:00:00.000Z' }) as never;
    expect(computeQuality([old, rec(2) as never], { now: T0 + 1000, windowDays: 30 }).runs).toBe(1);
  });
  it('reads an older line with no route', () => {
    const dir = tempDir();
    const f = join(dir, 'runs.jsonl');
    const line = JSON.parse(JSON.stringify(rec(1)));
    delete line.route;
    delete line.adapter;
    writeFileSync(f, `${JSON.stringify(line)}\n`);
    expect(readRecords(f).records[0]).toMatchObject({ route: null, adapter: null });
    cleanup(dir);
  });
});

describe('probing an assistant', () => {
  const adapter = declaredAdapter(models().adapters[0]!);
  const fake = (replies: Partial<ProbeRun>[]): { run: ProbeRunner; calls: string[][] } => {
    const calls: string[][] = [];
    let i = 0;
    return {
      calls,
      run: async (inv) => {
        calls.push(inv.args);
        return { code: 0, timedOut: false, output: ACME_OUT, ...(replies[i++] ?? {}) };
      },
    };
  };
  it('passes an assistant that runs headless, takes the model flag and reports usage and cost', async () => {
    const f = fake([{}, {}]);
    const r = await probeAdapter(adapter, { run: f.run, date: '2026-12-30', model: 'small-1' });
    expect(r).toMatchObject({ passed: true, headless: { ok: true }, modelFlag: { ok: true }, usage: { ok: true }, cost: { ok: true } });
    expect(f.calls[0]).toEqual(['run', '--json']);
    expect(f.calls[1]).toEqual(['run', '--json', '--use-model', 'small-1']);
    expect(probeNote(r)).toContain('Tested 2026-12-30: acme (acme): headless pass, model flag pass, usage pass, cost pass. It passes');
  });
  it('fails one that does not run, and does not test its flag', async () => {
    const f = fake([{ code: 2 }]);
    const r = await probeAdapter(adapter, { run: f.run, date: '2026-12-30', model: 'small-1' });
    expect(r.passed).toBe(false);
    expect(r.headless.detail).toBe('exited 2');
    expect(r.modelFlag.detail).toContain('first run failed');
    expect(f.calls).toHaveLength(1);
  });
  it('fails one that does not start, one that times out and one that prints nothing', async () => {
    expect((await probeAdapter(adapter, { run: async () => { throw new Error('ENOENT'); }, date: 'd', model: 'm' })).headless.ok).toBe(false);
    expect((await probeAdapter(adapter, { run: fake([{ timedOut: true, code: null }]).run, date: 'd' })).headless.detail).toBe('did not finish in time');
    expect((await probeAdapter(adapter, { run: fake([{ output: '  ' }]).run, date: 'd' })).headless.detail).toBe('printed nothing');
  });
  it('fails one that reports no usage or no cost', async () => {
    const noCost = JSON.stringify({ info: { model: 'small-1', turns: 1 }, tok: { in: 1, hit: 1, write: 1, out: 1 } });
    const a = await probeAdapter(adapter, { run: fake([{ output: noCost }, { output: noCost }]).run, date: 'd', model: 'small-1' });
    expect(a).toMatchObject({ passed: false, usage: { ok: true }, cost: { ok: false } });
    const noUsage = JSON.stringify({ info: { model: 'small-1' }, bill: { usd: 1 } });
    const b = await probeAdapter(adapter, { run: fake([{ output: noUsage }, { output: noUsage }]).run, date: 'd', model: 'small-1' });
    expect(b).toMatchObject({ passed: false, usage: { ok: false }, cost: { ok: true } });
  });
  it('fails a model flag that does not change the model, or that cannot be confirmed', async () => {
    const other = JSON.stringify({ info: { model: 'other-9', turns: 1 }, bill: { usd: 1 }, tok: { in: 1, hit: 1, write: 1, out: 1 } });
    const a = await probeAdapter(adapter, { run: fake([{}, { output: other }]).run, date: 'd', model: 'small-1' });
    expect(a.modelFlag.detail).toBe('asked for small-1 and the output names other-9');
    const unnamed = JSON.stringify({ bill: { usd: 1 }, tok: { in: 1, hit: 1, write: 1, out: 1 } });
    const b = await probeAdapter(adapter, { run: fake([{}, { output: unnamed }]).run, date: 'd', model: 'small-1' });
    expect(b.modelFlag.detail).toContain('cannot be confirmed');
    const c = await probeAdapter(adapter, { run: fake([{}, { code: 1 }]).run, date: 'd', model: 'small-1' });
    expect(c.modelFlag.ok).toBe(false);
    const d = await probeAdapter(adapter, { run: fake([{}]).run, date: 'd' });
    expect(d.modelFlag.detail).toContain('pass one with --model');
    const noFlag = declaredAdapter({ ...models().adapters[0]!, model_flag: undefined });
    expect((await probeAdapter(noFlag, { run: fake([{}]).run, date: 'd', model: 'small-1' })).modelFlag.detail).toContain('no model flag');
  });
  it('promises a declared adapter only after a probe that passed, and Claude Code always', async () => {
    const dir = tempDir();
    const file = join(dir, PROBE_PATH);
    expect(promised(claudeAdapter(), file).ok).toBe(true);
    expect(promised(adapter, file).reason).toContain('has not been tested');
    const bad = await probeAdapter(adapter, { run: fake([{ code: 1 }]).run, date: '2026-12-29', model: 'small-1' });
    appendProbe(file, bad);
    expect(promised(adapter, file)).toMatchObject({ ok: false });
    expect(promised(adapter, file).reason).toContain('failed its probe on 2026-12-29');
    appendProbe(file, await probeAdapter(adapter, { run: fake([{}, {}]).run, date: '2026-12-30', model: 'small-1' }));
    expect(promised(adapter, file).ok).toBe(true);
    expect(latestProbe(file, 'acme')?.date).toBe('2026-12-30');
    expect(latestProbe(file, 'other')).toBeNull();
    writeFileSync(file, `garbage\n${readFileSync(file, 'utf8')}`);
    expect(latestProbe(file, 'acme')?.passed).toBe(true);
    cleanup(dir);
  });
});

describe('the work command with a models section', () => {
  const POLICY = (m: string) => `---\npolicy: t\nspec: "0.2"\n${m}---\n`;
  const MODELS = `models:
  schema: models/v1
  assistant: acme
  providers: [acme]
  adapters:
    - id: acme
      vendor: acme
      command: acme-cli
      args: [run]
      model_flag: --use-model
      format: json
      output:
        model: info.model
        cost: bill.usd
        tokens_output: tok.out
  routes:
    - size: small
      model: small-1
`;
  const make = (policy: string | null) => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    writeFileSync(join(root, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n');
    if (policy !== null) writeFileSync(join(root, 'POLICY.md'), policy);
    return { base, root };
  };
  const spawnOut = (out: string, calls: string[][] = []): WorkDeps => ({
    git: () => ({ status: 1, stdout: '' }),
    spawn: async (_c, args, s) => {
      calls.push(args);
      writeFileSync(s.logFile, out);
      return { code: 0, timedOut: false };
    },
    now: () => T0,
    pid: 1,
  });
  const run = async (root: string, o: Record<string, unknown>, d: WorkDeps = spawnOut('')) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await workCommand({ cwd: root, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, sub: 'plan', noGithubChecks: true, ...o } as never, d, { openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('prints the assistant and the model each task would get', async () => {
    const { root } = make(POLICY(MODELS));
    const r = await run(root, { sub: 'plan' });
    expect(r.out).toContain('Assistant: acme (acme).');
    expect(r.out).toMatch(/class agent\/small\/low\/app: model small-1 \(route\)/);
  });
  it('stops on a models section with problems', async () => {
    const { root } = make(POLICY('models:\n  schema: models/v1\n  routes:\n    - size: huge\n      model: x\n'));
    const r = await run(root, {});
    expect(r.code).toBe(1);
    expect(r.err).toContain('models.routes[0].size must be one of');
  });
  it('stops on an assistant that is not declared', async () => {
    const { root } = make(POLICY('models:\n  schema: models/v1\n  assistant: ghost\n'));
    const r = await run(root, {});
    expect(r.code).toBe(1);
    expect(r.err).toContain('declares no adapter');
  });
  it('refuses to run an adapter that has not been probed, and runs it once a probe passed', async () => {
    const { root } = make(POLICY(MODELS));
    const refused = await run(root, { sub: 'run', go: true });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('has not been tested');
    const out = JSON.stringify({ info: { model: 'small-1' }, bill: { usd: 0.1 }, tok: { out: 5 } });
    const calls: string[][] = [];
    const probe = await run(root, { sub: 'probe', adapterId: 'acme', model: 'small-1', go: true }, spawnOut(out, calls));
    expect(probe.out).toContain('Tested 2026-12-30: acme (acme): headless pass, model flag pass, usage pass, cost pass');
    expect(calls).toEqual([['run'], ['run', '--use-model', 'small-1']]);
    expect(probe.code).toBe(0);
    expect(existsSync(join(root, PROBE_PATH))).toBe(true);
    expect(promised(declaredAdapter(models().adapters[0]!), join(root, PROBE_PATH)).ok).toBe(true);
  });
  it('probe is a dry run without --go, and names what is missing', async () => {
    const { root } = make(POLICY(MODELS));
    const calls: string[][] = [];
    const dry = await run(root, { sub: 'probe', adapterId: 'acme', model: 'm' }, spawnOut('', calls));
    expect(dry.out).toContain('Dry run');
    expect(calls).toHaveLength(0);
    expect((await run(root, { sub: 'probe' })).err).toContain('name the adapter');
    expect((await run(root, { sub: 'probe', adapterId: 'ghost' })).err).toContain('no adapter "ghost"');
  });
  it('probe reports a failing assistant with a non zero exit', async () => {
    const { root } = make(null);
    const bad: WorkDeps = { ...spawnOut(''), spawn: async (_c, _a, s) => { writeFileSync(s.logFile, 'boom'); return { code: 3, timedOut: false }; } };
    const r = await run(root, { sub: 'probe', adapterId: 'claude', model: 'm', go: true }, bad);
    expect(r.code).toBe(1);
    expect(r.out).toContain('does not pass');
  });
  it('prints quality per class and model from the record, with thin rows marked', async () => {
    const { root } = make(POLICY(MODELS));
    const f: RunFacts = { runId: 'a', taskRef: 'wp-1 1.1', repo: 'app', branch: 'b', startedMs: Date.now() - 1000, endedMs: Date.now(), ran: 'finished', exitCode: 0, timedOut: false, pr: { number: 1, url: 'u', state: 'merged', failedChecksFirst: [], reworkRounds: 0 }, usage: { model: 'small-1', effort: null, turns: 1, tokens: null, costUsd: 2, costEstimated: false }, vendor: 'acme', machine: null, route: { class: 'agent/small/low/app', model: 'small-1', effort: null, provider: 'acme', source: 'route' } };
    appendRecord(join(root, RECORD_PATH), buildRecord(f));
    const r = await run(root, { sub: 'quality' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('agent/small/low/app on small-1: 1 run, 1 merged  THIN, under 5 runs');
    expect(r.out).toContain('merge unchanged 100% of 1; first time check pass 100% of 1; rework after review 0% of 1; cost per merged task $2.00');
    const j = await run(root, { sub: 'quality', json: true });
    expect(JSON.parse(j.out)).toMatchObject({ schema: 'policyascode-quality/v1', rows: [{ class: 'agent/small/low/app', thin: true }] });
    expect((await run(make(null).root, { sub: 'quality' })).out).toContain('No runs yet.');
  });
});
