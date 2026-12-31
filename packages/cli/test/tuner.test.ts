import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workCommand } from '../src/commands/work.js';
import { parseTuning } from '../src/plan/page/factory.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { costLean, costPerCleared, dispatchOrder, repoCost } from '../src/work/dispatch.js';
import { TUNABLE } from '../src/work/limits.js';
import { buildRecord, readRecords, type RunRecord } from '../src/work/record.js';
import { readFactory, readWork } from '../src/work/section.js';
import { selectWork } from '../src/work/select.js';
import { judgeChange, suggest, SUGGESTIONS_SCHEMA, type Judge } from '../src/work/suggest.js';
import { openChange, readTuning, setWorkValues, tune, TUNING_PATH } from '../src/work/tuner.js';
import { parsePolicy } from '../src/parse/index.js';
import { cleanup, tempDir } from './helpers.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-30T10:00:00Z');
let seq = 0;
const rec = (over: Partial<RunRecord> = {}): RunRecord => ({
  schema: 'policyascode-factory-run/v1', runId: `r-${seq++}`, taskRef: 'wp-1 1.1', outcomeRef: null, outcomeKind: null, rankAtStart: null, passedOver: [], repo: 'app', branch: 'b',
  pullRequest: { number: 1, url: 'https://github.com/o/app/pull/1' }, startedAt: new Date(T0 - 3_600_000).toISOString(), endedAt: new Date(T0).toISOString(), outcome: 'merged',
  checksFailedFirst: [], reworkRounds: 0, waitMs: { cap: null, review: null, redMain: null }, model: 'm', effort: null, turns: 1, modelCalls: 1, tokens: null, costUsd: 1,
  vendor: 'anthropic', costEstimated: false, machine: null, adapter: null, route: null, ...over,
});
/** n one hour runs that ended `daysAfter` days after T0. */
const runs = (n: number, daysAfter: number, over: Partial<RunRecord> = {}): RunRecord[] =>
  Array.from({ length: n }, (_, i) => rec({ startedAt: new Date(T0 + daysAfter * DAY + i * 4_000_000).toISOString(), endedAt: new Date(T0 + daysAfter * DAY + i * 4_000_000 + 3_600_000).toISOString(), ...over }));

const task = (ref: string, text: string, over: Partial<PlanTask> = {}): PlanTask => {
  const [change, num] = [ref.slice(0, ref.lastIndexOf(' ')), ref.slice(ref.lastIndexOf(' ') + 1)];
  return { ref, change, num, kind: 'agent', done: false, text, repo: '', file: `openspec/changes/${change}/tasks.md`, line: 1, launch: false, outcome: null, outcomeKind: null, ...over };
};

describe('workers pull from the list (30.8)', () => {
  const tasks = [task('wp-1 1.1', 'add the export option (done when the test passes)', { repo: 'app' }), task('wp-2 1.1', 'add the import option (done when the test passes)', { repo: 'site' })];
  const select = (records: RunRecord[] | null, max = 2) =>
    selectWork({
      tasks, max, repoOf: (t) => t.repo, hasClone: () => true, leased: new Set(), branched: new Set(), openPrNames: () => false, openPrCount: () => 0, cap: 6, green: () => true,
      ...(records ? { dispatch: { records, suggestions: [] } } : {}),
    });

  it('orders the same two tasks differently once a measure changes', () => {
    // app clears a task for $1 and site for $4 ...
    const appCheap = [...runs(3, -1, { repo: 'app', costUsd: 1 }), ...runs(3, -1, { repo: 'site', costUsd: 4 })];
    // ... then site gets cheaper and app dearer
    const siteCheap = [...runs(3, -1, { repo: 'app', costUsd: 4 }), ...runs(3, -1, { repo: 'site', costUsd: 1 })];
    expect(select(appCheap).picks.map((p) => p.task.ref)).toEqual(['wp-1 1.1', 'wp-2 1.1']);
    expect(select(siteCheap).picks.map((p) => p.task.ref)).toEqual(['wp-2 1.1', 'wp-1 1.1']);
    // with no record the order is the do-these-first order, and nothing says why
    const plain = select(null);
    expect(plain.picks.map((p) => p.task.ref)).toEqual(['wp-1 1.1', 'wp-2 1.1']);
    expect(plain.picks.every((p) => p.why === undefined)).toBe(true);
  });
  it('says why it chose each task, and keeps the do-these-first place of the task', () => {
    const picks = select([...runs(3, -1, { repo: 'app', costUsd: 4 }), ...runs(3, -1, { repo: 'site', costUsd: 1 })], 1).picks;
    expect(picks).toHaveLength(1);
    expect(picks[0]!.task.ref).toBe('wp-2 1.1');
    expect(picks[0]!.rank).toBe(2);
    expect(picks[0]!.why).toMatch(/place 2 of the do-these-first list.*site costs \$1\.00 a task to clear against 0\.40 of the usual, cheaper/);
  });
  it('takes the cheaper task when only one worker may start', () => {
    const picks = select([...runs(3, -1, { repo: 'app', costUsd: 6 }), ...runs(3, -1, { repo: 'site', costUsd: 1 })], 1).picks;
    expect(picks.map((p) => p.task.ref)).toEqual(['wp-2 1.1']);
  });
  it('does not move a task when the record has no reported cost for it', () => {
    const none = [...runs(3, -1, { repo: 'app', costUsd: null, costEstimated: true }), ...runs(3, -1, { repo: 'site', costUsd: null, costEstimated: true })];
    const s = select(none);
    expect(s.picks.map((p) => p.task.ref)).toEqual(['wp-1 1.1', 'wp-2 1.1']);
    expect(s.picks[0]!.why).toMatch(/no cost figure for app yet/);
  });
  it('never puts a launch critical task behind a cheaper one', () => {
    const rows = [{ ref: 'a', score: 1, critical: true }, { ref: 'b', score: 9, critical: false }];
    const ctx = { records: [...runs(3, -1, { repo: 'ra', costUsd: 9 }), ...runs(3, -1, { repo: 'rb', costUsd: 1 })], suggestions: [] };
    expect(dispatchOrder(rows, (r) => (r === 'a' ? 'ra' : 'rb'), ctx).map((r) => r.ref)).toEqual(['a', 'b']);
  });
  it('lets a suggestion that aims at a cost measure count cost double', () => {
    const records = [...runs(3, -1, { repo: 'ra', costUsd: 2 }), ...runs(3, -1, { repo: 'rb', costUsd: 1 })];
    const f = repoCost({ records }, 'ra').factor;
    const sug = suggest({ records: [...runs(4, -1, { outcome: 'failed', pullRequest: null }), ...runs(2, -1)], work: readWork({}), factory: readFactory({}), now: T0 });
    expect(sug.some((s) => s.measure === 'cost-per-task')).toBe(true);
    expect(costLean({ suggestions: sug })).toBe(2);
    expect(costLean({ suggestions: [] })).toBe(1);
    expect(f).toBeGreaterThan(1);
    // the dearer repo has the higher score, and loses its lead only when cost counts double
    const rows = [{ ref: 'a', score: 2.5, critical: false }, { ref: 'b', score: 1, critical: false }];
    const of = (r: string) => (r === 'a' ? 'ra' : 'rb');
    expect(dispatchOrder(rows, of, { records, suggestions: [] }).map((r) => r.ref)).toEqual(['a', 'b']);
    expect(dispatchOrder(rows, of, { records, suggestions: sug }).map((r) => r.ref)).toEqual(['b', 'a']);
  });
  it('counts failed runs in what a cleared task costs, and says nothing from one run', () => {
    expect(costPerCleared([rec({ costUsd: 1 }), rec({ costUsd: 3, outcome: 'failed', pullRequest: null })]).usdPerTask).toBe(4);
    expect(costPerCleared([rec({ costUsd: 1 })]).usdPerTask).toBeNull();
  });
  it('writes the reason into the factory record', () => {
    const r = buildRecord({
      runId: 'x', taskRef: 'wp-1 1.1', repo: 'app', branch: 'b', startedMs: T0, endedMs: T0 + 60_000, ran: 'finished', exitCode: 0, timedOut: false, pr: null,
      usage: { model: null, effort: null, turns: null, tokens: null, costUsd: null, costEstimated: true }, vendor: 'anthropic', machine: null, whyChosen: 'place 2; cheaper',
    });
    expect(r.whyChosen).toBe('place 2; cheaper');
    const dir = tempDir();
    writeFileSync(join(dir, 'runs.jsonl'), `${JSON.stringify(r)}\n`);
    expect(readRecords(join(dir, 'runs.jsonl')).records[0]!.whyChosen).toBe('place 2; cheaper');
    expect(buildRecord({ ...{ runId: 'y', taskRef: 't', repo: 'a', branch: 'b', startedMs: T0, endedMs: T0, ran: 'finished' as const, exitCode: 0, timedOut: false, pr: null, usage: r as never, vendor: 'v', machine: null } }).whyChosen).toBeUndefined();
    cleanup(dir);
  });
});

const POLICY = (o: { workers?: number; batch?: number; budget?: number; max?: number; tuner?: string; cap?: number } = {}) =>
  `---\npolicy: t\nwork:\n  schema: work/v1\n  workers: ${o.workers ?? 2}\n  batch_size: ${o.batch ?? 2}\n  budget_minutes: ${o.budget ?? 30}\n${o.cap ? `  pr_cap: ${o.cap}\n` : ''}factory:\n  schema: factory/v1\n  workers: { min: 1, max: ${o.max ?? 3} }\n  budget_minutes: { min: 20, max: 60 }\n  batch_size: { min: 1, max: ${o.max ?? 3} }\n  tuner: ${o.tuner ?? 'apply'}\n  window_days: 7\n---\n\n# Policy\n`;

function repo(policy: string, records: RunRecord[]): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), policy);
  mkdirSync(join(dir, 'openspec', 'factory'), { recursive: true });
  writeFileSync(join(dir, 'openspec', 'factory', 'runs.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return dir;
}
const addRuns = (dir: string, records: RunRecord[]) => writeFileSync(join(dir, 'openspec', 'factory', 'runs.jsonl'), readFileSync(join(dir, 'openspec', 'factory', 'runs.jsonl'), 'utf8') + records.map((r) => JSON.stringify(r)).join('\n') + '\n');
const log = (dir: string) => readTuning(join(dir, TUNING_PATH));
const policyOf = (dir: string) => readFileSync(join(dir, 'POLICY.md'), 'utf8');
const settings = (dir: string) => { const w = readWork(parsePolicy(policyOf(dir), 'POLICY.md').frontMatter); return [w.workers, w.batchSize, w.budgetMinutes]; };

describe('the ways to raise output as data (30.9)', () => {
  const sug = suggest({ records: runs(6, 0), work: readWork({}), factory: readFactory({}), now: T0 + 1 });
  it('gives each suggestion the measure, the setting, the size, the bound and the way it is judged', () => {
    expect(sug.length).toBeGreaterThan(0);
    for (const s of sug) {
      expect(typeof s.measure).toBe('string');
      expect(s.setting).toMatch(/^work\./);
      expect(Number.isFinite(s.change.from) && Number.isFinite(s.change.to) && s.change.delta === s.change.to - s.change.from).toBe(true);
      expect(s.bound.source.length).toBeGreaterThan(0);
      expect(s.bound.person !== undefined || (typeof s.bound.min === 'number' && typeof s.bound.max === 'number')).toBe(true);
      const j: Judge = s.judge;
      expect(j.measure.length).toBeGreaterThan(0);
      expect(['rise', 'fall']).toContain(j.direction);
      expect(['improve', 'hold']).toContain(j.kind);
      expect(j.minShift).toBeGreaterThan(0);
      expect(j.windowDays).toBeGreaterThan(0);
      expect(j.minRuns).toBeGreaterThan(0);
      expect(j.rule.length).toBeGreaterThan(10);
    }
  });
  it('takes its bound from the factory section, and says when a person owns the setting', () => {
    const f = readFactory({ factory: { schema: 'factory/v1', workers: { min: 1, max: 5 }, batch_size: { min: 1, max: 5 } } });
    const s = suggest({ records: runs(6, 0), work: readWork({}), factory: f, now: T0 + 1 }).find((x) => x.id === 'raise-parallelism')!;
    expect(s.bound).toMatchObject({ source: 'factory.workers', min: 1, max: 5 });
    expect(s.also[0]!.bound).toMatchObject({ source: 'factory.batch_size' });
    const cap = suggest({ records: runs(6, 0, { waitMs: { cap: 3 * 3_600_000, review: null, redMain: null } }), work: { ...readWork({}), prCap: 4 }, factory: f, now: T0 + 1 }).find((x) => x.id === 'raise-pr-cap')!;
    expect(cap.bound.person?.id).toBe('pr-cap');
  });
  it('suggests nothing from fewer than three runs, and prints JSON through the command', async () => {
    expect(suggest({ records: runs(2, 0), work: readWork({}), factory: readFactory({}), now: T0 + 1 })).toEqual([]);
    const dir = repo(POLICY(), runs(6, 0));
    const out: string[] = [];
    const code = await workCommand({ cwd: dir, io: { out: (s) => out.push(s), err: (s) => out.push(s) }, sub: 'suggest', json: true, days: 30 } as never, { git: () => ({ status: 1, stdout: '' }), spawn: async () => ({ code: 0, timedOut: false }), now: () => T0 + DAY, pid: 1 });
    expect(code).toBe(0);
    const j = JSON.parse(out.join('\n')) as { schema: string; suggestions: { id: string; judge: unknown; bound: unknown; change: unknown }[] };
    expect(j.schema).toBe(SUGGESTIONS_SCHEMA);
    expect(j.suggestions.map((s) => s.id)).toContain('raise-parallelism');
    cleanup(dir);
  });
});

describe('judging a change', () => {
  const j: Judge = { measure: 'm', direction: 'rise', kind: 'improve', minShift: 0.05, windowDays: 7, minRuns: 3, rule: 'r' };
  it('keeps a measure that moved the right way by enough, and reverts one that did not', () => {
    expect(judgeChange(j, { value: 1, n: 5 }, { value: 1.2, n: 4 }).verdict).toBe('keep');
    expect(judgeChange(j, { value: 1, n: 5 }, { value: 1.01, n: 4 }).verdict).toBe('revert');
    expect(judgeChange({ ...j, direction: 'fall' }, { value: 2, n: 5 }, { value: 1, n: 4 }).verdict).toBe('keep');
  });
  it('holds a measure that must not get worse', () => {
    const h: Judge = { ...j, kind: 'hold', minShift: 0.1 };
    expect(judgeChange(h, { value: 1, n: 5 }, { value: 0.95, n: 4 }).verdict).toBe('keep');
    expect(judgeChange(h, { value: 1, n: 5 }, { value: 0.5, n: 4 }).verdict).toBe('revert');
  });
  it('reverts a change it cannot show helped: too few runs, or nothing to compare with', () => {
    expect(judgeChange(j, { value: 1, n: 5 }, { value: 9, n: 2 }).note).toMatch(/only 2 runs/);
    expect(judgeChange(j, null, { value: 9, n: 9 }).verdict).toBe('revert');
    expect(judgeChange(j, { value: 1, n: 5 }, null).verdict).toBe('revert');
  });
});

describe('editing the work section', () => {
  it('changes only the numbers asked for and keeps comments, order and line endings', () => {
    const text = '---\r\npolicy: t\r\nwork:\r\n  schema: work/v1\r\n  workers: 2 # three at most\r\n  pr_cap: 4\r\n---\r\nbody\r\n';
    const out = setWorkValues(text, { workers: 3, budget_minutes: 40, batch_size: 3 }, ['workers', 'batch_size'])!;
    expect(out).toBe('---\r\npolicy: t\r\nwork:\r\n  schema: work/v1\r\n  batch_size: 3\r\n  workers: 3 # three at most\r\n  pr_cap: 4\r\n---\r\nbody\r\n');
  });
  it('adds a section with the three keys when there is none, and leaves an inline section alone', () => {
    expect(setWorkValues('---\npolicy: t\n---\nx\n', { workers: 2, budget_minutes: 40, batch_size: 2 }, ['workers'])).toBe('---\npolicy: t\nwork:\n  schema: work/v1\n  workers: 2\n  budget_minutes: 40\n  batch_size: 2\n---\nx\n');
    expect(setWorkValues('---\npolicy: t\nwork: { schema: work/v1, workers: 2 }\n---\n', { workers: 3, budget_minutes: 40, batch_size: 3 }, ['workers'])).toBeNull();
    expect(setWorkValues('no front matter', { workers: 3, budget_minutes: 40, batch_size: 3 }, ['workers'])).toBeNull();
  });
});

describe('the tuner (30.10)', () => {
  const before = (n = 6) => runs(n, 0);
  const NOW = T0 + 1;

  it('keeps one change, reverts one and refuses one that leaves its bounds, each a line in the tuning log', () => {
    // kept: the extra worker did not lower the finish rate
    const kept = repo(POLICY(), before());
    const applied = tune({ root: kept, now: NOW });
    expect(applied.status).toBe('applied');
    expect(settings(kept)).toEqual([3, 3, 30]);
    addRuns(kept, runs(4, 2));
    expect(tune({ root: kept, now: NOW + 3 * DAY }).status).toBe('waiting');
    const keptTick = tune({ root: kept, now: NOW + 8 * DAY });
    expect(keptTick.status).toBe('kept');
    expect(settings(kept)).toEqual([3, 3, 30]);
    expect(log(kept).map((l) => l.step)).toEqual(['applied', 'kept']);
    expect(log(kept)[1]).toMatchObject({ kept: true, id: log(kept)[0]!.id, measure: 'tasks-per-worker-hour' });

    // reverted: the runs after the change all failed, so the finish rate fell and POLICY.md goes back byte for byte
    const text = POLICY();
    const bad = repo(text, before());
    expect(tune({ root: bad, now: NOW }).status).toBe('applied');
    expect(policyOf(bad)).not.toBe(text);
    addRuns(bad, runs(4, 2, { outcome: 'failed', pullRequest: null, checksFailedFirst: null }));
    const revertTick = tune({ root: bad, now: NOW + 8 * DAY });
    expect(revertTick.status).toBe('reverted');
    expect(policyOf(bad)).toBe(text);
    expect(log(bad).map((l) => [l.step, l.kept])).toEqual([['applied', false], ['reverted', false]]);
    expect(log(bad)[1]!.note).toMatch(/put back to workers from 3 to 2 and batch_size from 3 to 2/);

    // refused: the factory range stops at 2 workers, so a third is outside its bounds and left to a person
    const tight = repo(POLICY({ max: 2 }), before());
    const text2 = policyOf(tight);
    const r = tune({ root: tight, now: NOW });
    expect(r.status).toBe('nothing');
    expect(policyOf(tight)).toBe(text2);
    expect(log(tight)).toHaveLength(1);
    expect(log(tight)[0]).toMatchObject({ step: 'refused', suggestion: 'raise-parallelism', proposal: { setting: 'work.workers', to: 3 } });
    expect(log(tight)[0]!.note).toMatch(/outside the range 1 to 2/);
    cleanup(kept);
    cleanup(bad);
    cleanup(tight);
  });
  it('suggests by default and changes nothing, and says it once for a window', () => {
    const dir = repo(POLICY({ tuner: 'suggest' }), before());
    const text = policyOf(dir);
    const a = tune({ root: dir, now: NOW });
    expect(a.status).toBe('suggested');
    expect(tune({ root: dir, now: NOW + DAY }).status).toBe('already-suggested');
    expect(policyOf(dir)).toBe(text);
    expect(log(dir).map((l) => l.step)).toEqual(['suggested']);
    // no tuner key at all is the same as suggest
    const none = repo(POLICY().replace('  tuner: apply\n', ''), before());
    expect(tune({ root: none, now: NOW }).mode).toBe('suggest');
    cleanup(dir);
    cleanup(none);
  });
  it('does nothing when it is off, and nothing without enough runs', () => {
    const off = repo(POLICY({ tuner: 'off' }), before());
    expect(tune({ root: off, now: NOW })).toMatchObject({ status: 'off', lines: [] });
    expect(existsSync(join(off, TUNING_PATH))).toBe(false);
    const thin = repo(POLICY(), runs(2, 0));
    expect(tune({ root: thin, now: NOW }).status).toBe('no-data');
    const bad = repo(POLICY().replace('workers: 2', 'workers: 99'), before());
    expect(tune({ root: bad, now: NOW }).status).toBe('invalid');
    expect(existsSync(join(bad, TUNING_PATH))).toBe(false);
    cleanup(off);
    cleanup(thin);
    cleanup(bad);
  });
  it('never changes a limit the gate refuses, whatever the record says', () => {
    // tasks wait on the cap, which asks for a higher cap: a limit of the package, so it is only ever a proposal
    const dir = repo(POLICY({ cap: 4 }), runs(6, 0, { waitMs: { cap: 3 * 3_600_000, review: null, redMain: null } }));
    const text = policyOf(dir);
    const r = tune({ root: dir, now: NOW });
    const refused = log(dir).filter((l) => l.step === 'refused');
    expect(refused.map((l) => l.suggestion)).toContain('raise-pr-cap');
    expect(refused.find((l) => l.suggestion === 'raise-pr-cap')!.proposal).toMatchObject({ setting: 'work.pr_cap', to: 5 });
    // the cap is untouched; only a tunable setting may have moved
    expect(policyOf(dir)).toContain('pr_cap: 4');
    for (const l of log(dir).filter((x) => x.step === 'applied')) for (const m of l.moves) expect(TUNABLE as readonly string[]).toContain(m.setting);
    if (r.status !== 'applied') expect(policyOf(dir)).toBe(text);
    cleanup(dir);
  });
  it('leaves a value a person changed in the window alone', () => {
    const dir = repo(POLICY(), before());
    expect(tune({ root: dir, now: NOW }).status).toBe('applied');
    writeFileSync(join(dir, 'POLICY.md'), policyOf(dir).replace('workers: 3', 'workers: 2'));
    addRuns(dir, runs(4, 2, { outcome: 'failed', pullRequest: null, checksFailedFirst: null }));
    const r = tune({ root: dir, now: NOW + 8 * DAY });
    expect(r.lines[0]!.note).toMatch(/a person changed it since/);
    expect(settings(dir)[0]).toBe(2);
    expect(openChange(log(dir))).toBeNull();
    cleanup(dir);
  });
  it('does not put a change back where the range no longer allows it', () => {
    const dir = repo(POLICY(), before());
    expect(tune({ root: dir, now: NOW }).status).toBe('applied');
    // a person narrows the factory range to 3 only, so the old value 2 is outside it
    writeFileSync(join(dir, 'POLICY.md'), policyOf(dir).replace('workers: { min: 1, max: 3 }', 'workers: { min: 3, max: 3 }').replace('batch_size: { min: 1, max: 3 }', 'batch_size: { min: 3, max: 3 }'));
    addRuns(dir, runs(4, 2, { outcome: 'failed', pullRequest: null, checksFailedFirst: null }));
    const r = tune({ root: dir, now: NOW + 8 * DAY });
    expect(r.lines[0]).toMatchObject({ step: 'refused' });
    expect(r.lines[0]!.note).toMatch(/not allowed now/);
    expect(settings(dir)).toEqual([3, 3, 30]);
    cleanup(dir);
  });
  it('is read by the plan page as a tuning log line', () => {
    const dir = repo(POLICY({ tuner: 'suggest' }), before());
    tune({ root: dir, now: NOW });
    const line = readFileSync(join(dir, TUNING_PATH), 'utf8').trim();
    expect(parseTuning(line)).toMatchObject({ step: 'suggested', kept: false });
    expect(parseTuning('{"at":"2026-12-30T10:00:00Z","change":"x","kept":true,"note":""}')).not.toHaveProperty('step');
    cleanup(dir);
  });
  it('runs through the command and prints what it did', async () => {
    const dir = repo(POLICY({ tuner: 'suggest' }), before());
    const out: string[] = [];
    const code = await workCommand({ cwd: dir, io: { out: (s) => out.push(s), err: (s) => out.push(s) }, sub: 'tune', json: false } as never, { git: () => ({ status: 1, stdout: '' }), spawn: async () => ({ code: 0, timedOut: false }), now: () => NOW, pid: 1 });
    expect(code).toBe(0);
    expect(out.join('\n')).toMatch(/Tuner suggest: suggested\./);
    expect(out.join('\n')).toContain(TUNING_PATH);
    cleanup(dir);
  });
});
