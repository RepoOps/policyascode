import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workCommand } from '../src/commands/work.js';
import { pullRequestFromGh } from '../src/work/github.js';
import { computeMeasures, MEASURES } from '../src/work/measures.js';
import { appendRecord, buildRecord, parseClaudeOutput, readRecords, RECORD_PATH, RECORD_SCHEMA, type PullRequestFacts, type RunRecord } from '../src/work/record.js';
import { startWorkers, type GithubChecks, type WorkDeps, type WorkOptions } from '../src/work/run.js';
import type { PlanTask } from '../src/plan/tasks.js';
import type { Pick } from '../src/work/select.js';
import { cleanup, cli, tempDir } from './helpers.js';

// A recorded `claude -p --output-format json` result, trimmed to the fields the record reads.
const CLAUDE_OUT = JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, num_turns: 14, total_cost_usd: 1.2345, result: 'opened the pull request',
  usage: { input_tokens: 120, cache_read_input_tokens: 90000, cache_creation_input_tokens: 4000, output_tokens: 2500 },
  modelUsage: { 'claude-haiku-x': { costUSD: 0.01 }, 'claude-sonnet-x': { costUSD: 1.22 } },
});
const NO_COST = JSON.stringify({ type: 'result', num_turns: 3, usage: { input_tokens: 5, output_tokens: 7 }, modelUsage: { 'claude-sonnet-x': {} } });

describe('reading the assistant output', () => {
  it('reads model, turns, tokens by kind and dollars', () => {
    const u = parseClaudeOutput(CLAUDE_OUT);
    expect(u).toMatchObject({ model: 'claude-sonnet-x', turns: 14, costUsd: 1.2345, costEstimated: false, effort: null });
    expect(u.tokens).toEqual({ new: 120, cached: 90000, cacheWritten: 4000, output: 2500 });
  });
  it('marks a run with no cost field as estimated and invents no number', () => {
    const u = parseClaudeOutput(NO_COST);
    expect(u.costUsd).toBeNull();
    expect(u.costEstimated).toBe(true);
    expect(u.tokens).toEqual({ new: 5, cached: 0, cacheWritten: 0, output: 7 });
  });
  it('finds the result line among other log lines, and reads an effort when the output has one', () => {
    const log = `warning: something\n${JSON.stringify({ type: 'result', effort: 'high', total_cost_usd: 0.5, num_turns: 1, usage: { output_tokens: 1 } })}\n`;
    expect(parseClaudeOutput(log)).toMatchObject({ effort: 'high', costUsd: 0.5, costEstimated: false });
  });
  it('knows nothing from a log with no result, and does not throw', () => {
    for (const t of ['', 'not json', '{"type":"assistant"}', '[1,2]', 'null']) {
      expect(parseClaudeOutput(t)).toMatchObject({ model: null, turns: null, tokens: null, costUsd: null, costEstimated: true });
    }
  });
});

const T0 = Date.parse('2026-12-30T10:00:00Z');
const pr = (over: Partial<PullRequestFacts> = {}): PullRequestFacts => ({ number: 7, url: 'https://github.com/o/r/pull/7', state: 'open', failedChecksFirst: [], reworkRounds: 0, ...over });
const facts = (over: Partial<Parameters<typeof buildRecord>[0]> = {}) => ({
  runId: 'r1', taskRef: 'wp-1 1.1', repo: 'app', branch: 'worker/wp-1_1.1', startedMs: T0, endedMs: T0 + 30 * 60_000, ran: 'finished' as const, exitCode: 0, timedOut: false,
  pr: pr(), usage: parseClaudeOutput(CLAUDE_OUT), vendor: 'anthropic', machine: { cores: 8, memoryTotalMb: 16000, memoryUsedMb: 9000 }, ...over,
});

describe('the outcome of a run', () => {
  it('is merged, open, abandoned, failed or stopped at budget', () => {
    expect(buildRecord(facts({ pr: pr({ state: 'merged' }) })).outcome).toBe('merged');
    expect(buildRecord(facts()).outcome).toBe('open');
    expect(buildRecord(facts({ pr: null })).outcome).toBe('abandoned');
    expect(buildRecord(facts({ pr: pr({ state: 'closed' }) })).outcome).toBe('abandoned');
    expect(buildRecord(facts({ exitCode: 1 })).outcome).toBe('failed');
    expect(buildRecord(facts({ exitCode: null })).outcome).toBe('failed');
    expect(buildRecord(facts({ ran: 'failed-to-start', exitCode: null, pr: null })).outcome).toBe('failed');
    expect(buildRecord(facts({ ran: 'stopped-at-budget', exitCode: null, timedOut: true, pr: null })).outcome).toBe('stopped-at-budget');
  });
  it('carries every field the plan asks for', () => {
    const r = buildRecord(facts({ pr: pr({ state: 'merged', createdAt: '2026-12-30T10:40:00Z', mergedAt: '2026-12-30T12:40:00Z', failedChecksFirst: ['visual'], reworkRounds: 2 }) }));
    expect(r).toMatchObject({
      schema: RECORD_SCHEMA, taskRef: 'wp-1 1.1', repo: 'app', branch: 'worker/wp-1_1.1', pullRequest: { number: 7, url: 'https://github.com/o/r/pull/7' },
      startedAt: '2026-12-30T10:00:00.000Z', endedAt: '2026-12-30T10:30:00.000Z', checksFailedFirst: ['visual'], reworkRounds: 2, modelCalls: 14, turns: 14,
      model: 'claude-sonnet-x', costUsd: 1.2345, vendor: 'anthropic', costEstimated: false, machine: { cores: 8, memoryTotalMb: 16000, memoryUsedMb: 9000 },
    });
    expect(r.waitMs.review).toBe(2 * 3_600_000);
    expect(r.tokens).toEqual({ new: 120, cached: 90000, cacheWritten: 4000, output: 2500 });
  });
});

describe('the record file', () => {
  it('appends one line per run and reads them back', () => {
    const dir = tempDir();
    const file = join(dir, 'openspec', 'factory', 'runs.jsonl');
    appendRecord(file, buildRecord(facts({ runId: 'a' })));
    appendRecord(file, buildRecord(facts({ runId: 'b', pr: null })));
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(2);
    const { records, skipped } = readRecords(file);
    expect(records.map((r) => r.runId)).toEqual(['a', 'b']);
    expect(skipped).toBe(0);
    cleanup(dir);
  });
  it('keeps every line when many runs finish together', async () => {
    const dir = tempDir();
    const file = join(dir, 'runs.jsonl');
    await Promise.all(Array.from({ length: 40 }, (_, i) => Promise.resolve().then(() => appendRecord(file, buildRecord(facts({ runId: `r${i}` }))))));
    expect(readRecords(file).records).toHaveLength(40);
    cleanup(dir);
  });
  it('skips a bad line, a torn last line and a newer schema, and keeps reading', () => {
    const dir = tempDir();
    const file = join(dir, 'runs.jsonl');
    const good = (id: string) => JSON.stringify(buildRecord(facts({ runId: id })));
    writeFileSync(file, `${good('a')}\n\nnot json\n${JSON.stringify({ schema: 'policyascode-factory-run/v2', runId: 'x' })}\n{"schema":"other"}\n${good('b')}\n{"schema":"policyascode-factory-run/v1","runId":"torn"`);
    const first = readRecords(file);
    expect(first.records.map((r) => r.runId)).toEqual(['a', 'b']);
    expect(first.skipped).toBe(4);
    appendRecord(file, buildRecord(facts({ runId: 'c' })));
    expect(readRecords(file).records.map((r) => r.runId)).toEqual(['a', 'b', 'c']);
    cleanup(dir);
  });
  it('lets a later line with the same run id replace an earlier one', () => {
    const dir = tempDir();
    const file = join(dir, 'runs.jsonl');
    appendRecord(file, buildRecord(facts({ runId: 'a' })));
    appendRecord(file, buildRecord(facts({ runId: 'a', pr: pr({ state: 'merged' }) })));
    const { records } = readRecords(file);
    expect(records).toHaveLength(1);
    expect(records[0]!.outcome).toBe('merged');
    cleanup(dir);
  });
  it('reads a missing file as empty', () => {
    expect(readRecords(join(tempDir(), 'none.jsonl'))).toEqual({ records: [], sessions: [], skipped: 0 });
  });
});

describe('the worker run writes the record', () => {
  const task: PlanTask = { ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text: 'x (done when it passes)', repo: '', file: 'f', line: 1, launch: false };
  const pick: Pick = { task, repo: 'app', frees: 0 } as Pick;
  const setup = (log: string, code: number | null, timedOut = false, git: WorkDeps['git'] = () => ({ status: 0, stdout: '' })) => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    const o: WorkOptions = { root, reposDir: base, workersDir: join(base, '_w'), leaseDir: join(base, 'l'), max: 1, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30' };
    let args: string[] = [];
    let n = 0;
    const d: WorkDeps = {
      git,
      spawn: async (_c, a, s) => {
        args = a;
        writeFileSync(s.logFile, log);
        return { code, timedOut };
      },
      now: () => T0 + n++ * 1000,
      pid: 99,
      machine: () => ({ cores: 4, memoryTotalMb: 8000, memoryUsedMb: 3000 }),
    };
    return { base, root, o, d, args: () => args };
  };
  const lines = (root: string): RunRecord[] => readRecords(join(root, RECORD_PATH)).records;
  const ghFor = (p: PullRequestFacts | null): GithubChecks => ({ openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true, pullRequestFor: () => p });

  it('writes an open run with its cost, tokens and pull request, and asks for json output', async () => {
    const s = setup(CLAUDE_OUT, 0);
    s.o.gh = ghFor(pr());
    const [res] = await startWorkers(s.o, [pick], s.d);
    expect(res?.outcome).toBe('finished');
    expect(s.args()).toContain('--output-format');
    const [r] = lines(s.root);
    expect(r).toMatchObject({ taskRef: 'wp-1 1.1', outcome: 'open', pullRequest: { number: 7 }, costUsd: 1.2345, vendor: 'anthropic', model: 'claude-sonnet-x', turns: 14, machine: { cores: 4 } });
    cleanup(s.base);
  });
  it('writes a merged run, an abandoned run and a failed run', async () => {
    const m = setup(CLAUDE_OUT, 0);
    m.o.gh = ghFor(pr({ state: 'merged' }));
    await startWorkers(m.o, [pick], m.d);
    expect(lines(m.root)[0]!.outcome).toBe('merged');
    const a = setup(CLAUDE_OUT, 0);
    a.o.gh = ghFor(null);
    await startWorkers(a.o, [pick], a.d);
    expect(lines(a.root)[0]!.outcome).toBe('abandoned');
    const f = setup('', 2);
    await startWorkers(f.o, [pick], f.d);
    expect(lines(f.root)[0]).toMatchObject({ outcome: 'failed', costEstimated: true, costUsd: null });
    cleanup(m.base);
    cleanup(a.base);
    cleanup(f.base);
  });
  it('writes a run stopped at its budget', async () => {
    const s = setup('', null, true);
    const [res] = await startWorkers(s.o, [pick], s.d);
    expect(res?.outcome).toBe('stopped-at-budget');
    expect(lines(s.root)[0]).toMatchObject({ outcome: 'stopped-at-budget', pullRequest: null });
    cleanup(s.base);
  });
  it('writes a run that failed to start, and none for a lost lease', async () => {
    const s = setup('', 0, false, (_c, a) => ({ status: a[0] === 'worktree' ? 1 : 0, stdout: 'no' }));
    const [res] = await startWorkers(s.o, [pick], s.d);
    expect(res?.outcome).toBe('failed-to-start');
    expect(lines(s.root)[0]).toMatchObject({ outcome: 'failed' });
    const l = setup('', 0);
    mkdirSync(l.o.leaseDir, { recursive: true });
    const first = await startWorkers(l.o, [pick, pick], l.d);
    expect(first.map((r) => r.outcome).sort()).toEqual(['finished', 'lease-lost']);
    expect(lines(l.root)).toHaveLength(1);
    cleanup(s.base);
    cleanup(l.base);
  });
  it('does not fail the run when the record cannot be written', async () => {
    const s = setup(CLAUDE_OUT, 0);
    mkdirSync(join(s.root, 'openspec'), { recursive: true });
    writeFileSync(join(s.root, 'openspec', 'factory'), 'a file where the folder should be');
    const [res] = await startWorkers(s.o, [pick], s.d);
    expect(res?.outcome).toBe('finished');
    cleanup(s.base);
  });
});

describe('the pull request from gh', () => {
  it('reads state, failed checks and review rework', () => {
    const p = pullRequestFromGh([{ number: 3, url: 'u', state: 'MERGED', createdAt: 'a', mergedAt: 'b', reviews: [{ state: 'CHANGES_REQUESTED' }, { state: 'APPROVED' }], statusCheckRollup: [{ name: 'prose', conclusion: 'SUCCESS' }, { name: 'visual', conclusion: 'FAILURE' }] }]);
    expect(p).toMatchObject({ number: 3, state: 'merged', failedChecksFirst: ['visual'], reworkRounds: 1 });
  });
  it('does not call checks that have not reported a pass, and finds nothing for no row', () => {
    expect(pullRequestFromGh([{ number: 1, url: 'u', state: 'OPEN' }])!.failedChecksFirst).toBeNull();
    expect(pullRequestFromGh([])).toBeNull();
    expect(pullRequestFromGh(null)).toBeNull();
  });
});

describe('the measures', () => {
  const NOW = Date.parse('2026-12-31T00:00:00Z');
  const rec = (over: Partial<RunRecord>): RunRecord => ({ ...buildRecord(facts({ runId: String(Math.random()) })), ...over });
  const hour = (i: number) => ({ startedAt: new Date(T0 + i * 3_600_000).toISOString(), endedAt: new Date(T0 + (i + 1) * 3_600_000).toISOString() });
  const FIXTURE: RunRecord[] = [
    rec({ ...hour(0), outcome: 'merged', reworkRounds: 0, checksFailedFirst: [], costUsd: 2, costEstimated: false, outcomeRef: 'launch', pullRequest: { number: 1, url: 'u1' }, waitMs: { cap: 3_600_000, review: 7_200_000, redMain: null } }),
    rec({ ...hour(1), outcome: 'merged', reworkRounds: 1, checksFailedFirst: ['visual'], costUsd: 4, costEstimated: false, outcomeRef: 'launch', pullRequest: { number: 2, url: 'u2' }, waitMs: { cap: null, review: 3_600_000, redMain: 7_200_000 } }),
    rec({ ...hour(2), outcome: 'open', reworkRounds: null, checksFailedFirst: [], costUsd: 3, costEstimated: false, outcomeRef: null, pullRequest: { number: 3, url: 'u3' }, waitMs: { cap: null, review: null, redMain: null } }),
    rec({ ...hour(3), outcome: 'failed', reworkRounds: null, checksFailedFirst: null, costUsd: null, costEstimated: true, outcomeRef: null, pullRequest: null, waitMs: { cap: null, review: null, redMain: null } }),
  ];
  const get = (m: ReturnType<typeof computeMeasures>, id: string) => m.values.find((v) => v.id === id)!;

  it('renders every measure from a fixture and names its source', () => {
    const m = computeMeasures(FIXTURE, { now: NOW, plan: { open: 10, takeable: 4 } });
    expect(MEASURES.map((d) => d.id)).toEqual(m.values.map((v) => v.id));
    for (const d of MEASURES) {
      expect(d.definition.length).toBeGreaterThan(20);
      expect(d.unit).not.toBe('');
      expect(d.formula).not.toBe('');
      expect(d.source.length).toBeGreaterThan(0);
    }
    expect(get(m, 'tasks-per-worker-hour')).toEqual({ id: 'tasks-per-worker-hour', value: 3 / 4, n: 4 });
    expect(get(m, 'merge-unchanged-share')).toEqual({ id: 'merge-unchanged-share', value: 0.5, n: 2 });
    expect(get(m, 'first-time-check-pass-rate')).toEqual({ id: 'first-time-check-pass-rate', value: 2 / 3, n: 3 });
    expect(get(m, 'hours-waiting-on-cap').value).toBe(1);
    expect(get(m, 'hours-waiting-on-review')).toEqual({ id: 'hours-waiting-on-review', value: 1.5, n: 2 });
    expect(get(m, 'hours-waiting-on-red-main').value).toBe(2);
    expect(get(m, 'cost-per-task')).toEqual({ id: 'cost-per-task', value: 3, n: 3 });
    expect(get(m, 'cost-per-pull-request')).toEqual({ id: 'cost-per-pull-request', value: 3, n: 3 });
    expect(get(m, 'cost-per-outcome')).toEqual({ id: 'cost-per-outcome', value: 6, n: 1 });
    expect(get(m, 'worker-takeable-share')).toEqual({ id: 'worker-takeable-share', value: 0.4, n: 10 });
    expect(m.costEstimatedRuns).toBe(1);
    expect(m.runs).toBe(4);
  });
  it('gives null, not zero, when no run can say', () => {
    const m = computeMeasures([], { now: NOW });
    for (const v of m.values) expect(v.value, v.id).toBeNull();
  });
  it('counts a pull request worked on by two runs once, and leaves an estimated cost out', () => {
    const two = [rec({ ...hour(0), pullRequest: { number: 1, url: 'same' }, costUsd: 1, costEstimated: false }), rec({ ...hour(1), pullRequest: { number: 1, url: 'same' }, costUsd: 3, costEstimated: false }), rec({ ...hour(2), pullRequest: { number: 2, url: 'other' }, costUsd: 5, costEstimated: true })];
    expect(get(computeMeasures(two, { now: NOW }), 'cost-per-pull-request').value).toBe(4);
  });
  it('reads only the window', () => {
    const old = rec({ startedAt: '2026-11-01T00:00:00Z', endedAt: '2026-11-01T01:00:00Z' });
    const m = computeMeasures([old, ...FIXTURE], { now: NOW, windowDays: 7 });
    expect(m.runs).toBe(4);
    expect(m.windowDays).toBe(7);
  });
});

describe('work record and work measures', () => {
  const repo = () => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, '.git'), { recursive: true });
    mkdirSync(join(root, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    writeFileSync(join(root, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n- [ ] 1.2 Owner: pick the wording\n- [x] 1.3 Agent: done already (done when it passes)\n');
    return { base, root };
  };
  it('says so when the record is empty, then lists runs and computes measures', async () => {
    const { base, root } = repo();
    const empty = await cli(['work', 'record', '--cwd', root]);
    expect(empty.code).toBe(0);
    expect(empty.out).toContain('No runs');
    const file = join(root, RECORD_PATH);
    appendRecord(file, { ...buildRecord(facts({ runId: 'a', pr: pr({ state: 'merged' }) })), endedAt: new Date().toISOString(), startedAt: new Date(Date.now() - 3_600_000).toISOString() });
    appendFileSync(file, 'garbage\n');
    const list = await cli(['work', 'record', '--cwd', root]);
    expect(list.out).toContain('wp-1 1.1');
    expect(list.out).toContain('merged');
    expect(list.out).toContain('1 unreadable line');
    const json = JSON.parse((await cli(['work', 'record', '--json', '--cwd', root])).out);
    expect(json.records).toHaveLength(1);
    expect(json.skippedLines).toBe(1);
    const ms = JSON.parse((await cli(['work', 'measures', '--json', '--cwd', root])).out);
    expect(ms.definitions).toHaveLength(MEASURES.length);
    expect(ms.values.find((v: { id: string }) => v.id === 'worker-takeable-share')).toMatchObject({ value: 0.5, n: 2 });
    const text = await cli(['work', 'measures', '--days', '3', '--cwd', root]);
    expect(text.out).toContain('Cost per task');
    expect(text.out).toContain('last 3 days');
    expect(existsSync(file)).toBe(true);
    cleanup(base);
  });
  it('refuses a bad --days and reads without a GitHub call', async () => {
    const { base, root } = repo();
    expect((await cli(['work', 'measures', '--days', '0', '--cwd', root])).code).toBe(1);
    expect((await cli(['scan', '--days', '3'])).err).toContain('--days works with learn, coverage and work');
    const err: string[] = [];
    const code = await workCommand({ cwd: root, io: { out: () => {}, err: (s: string) => err.push(s) }, sub: 'measures', days: 0 } as never);
    expect(code).toBe(1);
    expect(err.join('')).toContain('--days');
    cleanup(base);
  });
});
