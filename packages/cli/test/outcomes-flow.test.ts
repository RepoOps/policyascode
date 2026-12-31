import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planCommand } from '../src/commands/plan.js';
import { workCommand } from '../src/commands/work.js';
import { parseHistory } from '../src/plan/history.js';
import { priority } from '../src/plan/rank.js';
import { parseOutcome, readPlan, type PlanTask } from '../src/plan/tasks.js';
import { authorMatches, flowReport } from '../src/work/flow.js';
import { describeSetup, FLOOR_PATH, measureFloor, readFloor, setupId, storeFloor, type ProbeRun } from '../src/work/floor.js';
import { computeMeasures } from '../src/work/measures.js';
import { outcomeCosts } from '../src/work/outcomes.js';
import { buildRecord, parseClaudeOutput, readRecords, RECORD_PATH, type RunRecord } from '../src/work/record.js';
import type { WorkDeps } from '../src/work/run.js';
import { selectWork } from '../src/work/select.js';
import { emptyValue, loadValue, readValue, tunerRefusal, valueFileFromPolicy, VALUE_PATH, writeProposals, type ValueFile } from '../src/work/value.js';
import { cleanup, tempDir } from './helpers.js';

const T0 = Date.parse('2026-12-30T10:00:00Z');
const task = (ref: string, text: string, over: Partial<PlanTask> = {}): PlanTask => {
  const [change, num] = [ref.slice(0, ref.lastIndexOf(' ')), ref.slice(ref.lastIndexOf(' ') + 1)];
  const oc = parseOutcome(text);
  return { ref, change, num, kind: 'agent', done: false, text, repo: '', file: `openspec/changes/${change}/tasks.md`, line: 1, launch: false, outcome: oc?.outcome ?? null, outcomeKind: oc?.kind ?? null, ...over };
};
let seq = 0;
const rec = (over: Partial<RunRecord> = {}): RunRecord => ({
  schema: 'policyascode-factory-run/v1', runId: `r-${seq++}`, taskRef: 'wp-1 1.1', outcomeRef: null, outcomeKind: null, rankAtStart: null, passedOver: [], repo: 'app', branch: 'b', pullRequest: null,
  startedAt: new Date(T0 - 3_600_000).toISOString(), endedAt: new Date(T0).toISOString(), outcome: 'merged', checksFailedFirst: [], reworkRounds: 0, waitMs: { cap: null, review: null, redMain: null },
  model: 'm', effort: null, turns: 1, modelCalls: 1, tokens: null, costUsd: 1, vendor: 'anthropic', costEstimated: false, machine: null, ...over,
});
const quiet = (out: string[]) => ({ out: (s: string) => out.push(s), err: (s: string) => out.push(s) });

describe('outcomes on task lines (30.3)', () => {
  it('reads a software outcome and a knowledge outcome from the line', () => {
    expect(parseOutcome('ship the page (outcome: pricing-page-live) (done when it renders)')).toEqual({ outcome: 'pricing-page-live', kind: 'software' });
    expect(parseOutcome('write the note (knowledge outcome: routing-research) (done when it is filed)')).toEqual({ outcome: 'routing-research', kind: 'knowledge' });
    expect(parseOutcome('no outcome here')).toBeNull();
    expect(parseOutcome('(outcome: )')).toBeNull();
  });
  it('puts the outcome on the task read from a plan file', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    writeFileSync(join(dir, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), '- [ ] 1.1 Agent: build it (outcome: cap-x) (done when it passes)\n- [x] 1.2 Agent: write it up (knowledge outcome: note-y)\n- [ ] 1.3 Agent: plain\n');
    expect(readPlan(dir).map((x) => [x.outcome, x.outcomeKind])).toEqual([['cap-x', 'software'], ['note-y', 'knowledge'], [null, null]]);
    cleanup(dir);
  });
  it('shows the cost per outcome for one software and one knowledge outcome', () => {
    const tasks = [
      task('wp-1 1.1', 'build the capability (outcome: cap-x) (done when it passes)', { done: true }),
      task('wp-1 1.2', 'fix the rest of it (outcome: cap-x)'),
      task('wp-1 1.3', 'write the research note (knowledge outcome: note-y)', { done: true }),
      task('wp-1 1.4', 'plain task'),
    ];
    const records = [
      rec({ taskRef: 'wp-1 1.1', outcomeRef: 'cap-x', outcomeKind: 'software', costUsd: 2 }),
      rec({ taskRef: 'wp-1 1.2', outcomeRef: 'cap-x', outcomeKind: 'software', costUsd: 1 }),
      rec({ taskRef: 'wp-1 1.3', outcomeRef: 'note-y', outcomeKind: 'knowledge', costUsd: 0.5 }),
      rec({ taskRef: 'wp-1 1.4', costUsd: 9 }),
      rec({ taskRef: 'wp-1 1.1', outcomeRef: 'cap-x', outcomeKind: 'software', costUsd: null, costEstimated: true }),
    ];
    const r = outcomeCosts(records, tasks);
    expect(r.outcomes.find((o) => o.outcome === 'cap-x')).toMatchObject({ kind: 'software', costUsd: 3, runs: 3, costedRuns: 2, tasksDone: 1, reached: true });
    expect(r.outcomes.find((o) => o.outcome === 'note-y')).toMatchObject({ kind: 'knowledge', costUsd: 0.5, runs: 1, reached: true });
    expect(r.perKind.software.meanUsd).toBe(3);
    expect(r.perKind.knowledge.meanUsd).toBe(0.5);
    expect(r.runsWithoutOutcome).toBe(1);
    // the same join feeds the cost per outcome measure
    expect(computeMeasures(records, { now: T0 }).values.find((v) => v.id === 'cost-per-outcome')).toMatchObject({ value: 1.75, n: 2 });
  });
  it('joins a run by its task line when the record has no outcome, and lists an outcome with no run yet', () => {
    const r = outcomeCosts([rec({ taskRef: 'wp-1 1.1', costUsd: 4 })], [task('wp-1 1.1', 'a (outcome: cap-x)'), task('wp-1 1.2', 'b (outcome: later)')]);
    expect(r.outcomes.map((o) => [o.outcome, o.costUsd, o.runs])).toEqual([['cap-x', 4, 1], ['later', null, 0]]);
  });
  it('is carried into the record by a run, and old lines without the fields still read', () => {
    const t = task('wp-1 1.1', 'x (knowledge outcome: note-y) (done when ok)');
    const line = buildRecord({ runId: 'a', taskRef: t.ref, outcomeRef: t.outcome!, outcomeKind: t.outcomeKind!, rankAtStart: 3, passedOver: [{ ref: 'wp-1 9.9', rank: 1, reason: 'a risky word' }], repo: 'app', branch: 'b', startedMs: T0, endedMs: T0 + 1000, ran: 'finished', exitCode: 0, timedOut: false, pr: null, usage: parseClaudeOutput(''), vendor: 'anthropic', machine: null });
    expect(line).toMatchObject({ outcomeRef: 'note-y', outcomeKind: 'knowledge', rankAtStart: 3, passedOver: [{ ref: 'wp-1 9.9', rank: 1, reason: 'a risky word' }] });
    const dir = tempDir();
    mkdirSync(join(dir, 'openspec', 'factory'), { recursive: true });
    writeFileSync(join(dir, RECORD_PATH), `${JSON.stringify(line)}\n{"schema":"policyascode-factory-run/v1","runId":"old","taskRef":"wp-1 1.1","startedAt":"2026-12-01T00:00:00Z","endedAt":"2026-12-01T01:00:00Z","outcome":"merged","outcomeRef":"cap-x"}\n`);
    expect(readRecords(join(dir, RECORD_PATH)).records.find((r) => r.runId === 'old')).toMatchObject({ outcomeKind: 'software', rankAtStart: null, passedOver: [] });
    cleanup(dir);
  });
});

describe('the value weight in the ranking (30.19)', () => {
  const value = (v: Partial<ValueFile>): ValueFile => ({ ...emptyValue(), ...v });
  // two ready tasks that each clear nothing else
  const two = [task('wp-1 1.1', 'low value work (outcome: nice-to-have) (done when ok)'), task('wp-1 1.2', 'high value work (outcome: launch-ready) (done when ok)')];
  const order = (t: PlanTask[], v?: ValueFile, today = '2026-12-30') => priority(t, { ...(v ? { value: v } : {}), today }).startNext.map((r) => r.ref);

  it('keeps the old order with no value file', () => {
    expect(order(two)).toEqual(['wp-1 1.1', 'wp-1 1.2']);
  });
  it('ranks two tasks that clear the same number of others by the weight of their outcomes', () => {
    const v = value({ outcomes: { 'nice-to-have': { weight: 1 }, 'launch-ready': { weight: 4 } } });
    expect(order(two, v)).toEqual(['wp-1 1.2', 'wp-1 1.1']);
    const p = priority(two, { value: v, today: '2026-12-30' }).startNext;
    expect(p[0]).toMatchObject({ weight: 4, frees: 0, score: 4 });
    expect(p[1]).toMatchObject({ weight: 1, frees: 0, score: 1 });
  });
  it('lets what a task frees count along with the weight', () => {
    const t = [task('wp-1 1.1', 'a (outcome: low) (done when ok)'), task('wp-1 1.2', 'b (outcome: low) (done when ok) Unlocks 1.3, 1.4'), task('wp-1 1.3', 'c (done when ok)'), task('wp-1 1.4', 'd (done when ok)'), task('wp-1 1.5', 'e (outcome: big) (done when ok)')];
    expect(order(t, value({ outcomes: { low: { weight: 1 }, big: { weight: 2 } } }))[0]).toBe('wp-1 1.2');
    expect(order(t, value({ outcomes: { low: { weight: 1 }, big: { weight: 5 } } }))[0]).toBe('wp-1 1.5');
  });
  it('puts a launch critical task first whatever its score', () => {
    const t = [...two, task('wp-1 1.3', 'critical but small (outcome: must-ship) (done when ok)')];
    const v = value({ outcomes: { 'launch-ready': { weight: 5 }, 'must-ship': { weight: 1, launchCritical: true } } });
    expect(order(t, v)[0]).toBe('wp-1 1.3');
  });
  it('lifts a task with a needed-by date as the date nears', () => {
    const t = [task('wp-1 1.1', 'a (done when ok)'), task('wp-1 1.2', 'b (done when ok)')];
    const far = value({ neededBy: { 'wp-1 1.2': '2027-03-01' } });
    const near = value({ neededBy: { 'wp-1 1.2': '2027-01-05' } });
    const due = value({ neededBy: { 'wp-1 1.2': '2026-12-30' } });
    const score = (v: ValueFile) => priority(t, { value: v, today: '2026-12-30' }).startNext.find((r) => r.ref === 'wp-1 1.2')!.score;
    expect(order(t, far)).toEqual(['wp-1 1.1', 'wp-1 1.2']);
    expect(score(far)).toBe(1);
    expect(score(near)).toBeGreaterThan(1);
    expect(score(due)).toBeGreaterThan(score(near));
    expect(order(t, due)).toEqual(['wp-1 1.2', 'wp-1 1.1']);
    // a date long past ranks no higher than the day itself
    expect(score(value({ neededBy: { 'wp-1 1.2': '2026-01-01' } }))).toBe(score(due));
  });
  it('reads the weights file, reports bad entries and still uses the good ones', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'openspec'), { recursive: true });
    writeFileSync(join(dir, VALUE_PATH), JSON.stringify({ outcomes: { good: { weight: 3, launchCritical: true }, bad: { weight: 9 }, worse: { weight: 2.5 } }, neededBy: { 'wp-1 1.1': '2026-12-31', 'wp-1 1.2': 'soon' } }));
    const r = readValue(dir);
    expect(r.value.outcomes).toEqual({ good: { weight: 3, launchCritical: true } });
    expect(r.value.neededBy).toEqual({ 'wp-1 1.1': '2026-12-31' });
    expect(r.errors).toHaveLength(3);
    writeFileSync(join(dir, VALUE_PATH), 'not json');
    expect(readValue(dir).errors[0]).toMatch(/not valid JSON/);
    expect(readValue(tempDir()).present).toBe(false);
    cleanup(dir);
  });
  it('names the file in a section of POLICY.md', () => {
    expect(valueFileFromPolicy('## Value of work\n\nValue file: `plan/my-value.json`.\n')).toBe('plan/my-value.json');
    expect(valueFileFromPolicy('nothing about it')).toBe(VALUE_PATH);
    expect(valueFileFromPolicy('Value file: `../escape.json`')).toBe(VALUE_PATH);
    const dir = tempDir();
    writeFileSync(join(dir, 'POLICY.md'), 'Value file: `v/w.json`\n');
    expect(loadValue(dir).path).toBe('v/w.json');
    cleanup(dir);
  });
  it('has `plan value` write proposals only, and leave every weight, flag and date as it was', async () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    writeFileSync(join(dir, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), '- [ ] 1.1 Agent: a (outcome: set-one) (done when ok)\n- [ ] 1.2 Agent: b (outcome: new-one) (done when ok)\n- [x] 1.3 Agent: c (outcome: done-one)\n');
    const mine = { schema: 'policyascode-value/v1', outcomes: { 'set-one': { weight: 5, launchCritical: true } }, neededBy: { 'wp-1 1.1': '2027-01-02' } };
    writeFileSync(join(dir, VALUE_PATH), JSON.stringify(mine));
    const out: string[] = [];
    expect(await planCommand({ cwd: dir, io: quiet(out), sub: 'value' } as never)).toBe(0);
    const after = JSON.parse(readFileSync(join(dir, VALUE_PATH), 'utf8')) as ValueFile;
    expect(after.outcomes).toEqual(mine.outcomes);
    expect(after.neededBy).toEqual(mine.neededBy);
    expect(Object.keys(after.proposals)).toEqual(['new-one']);
    expect(after.proposals['new-one']).toMatchObject({ weight: 1 });
    // running it again changes nothing, and a weight a person then sets removes the proposal
    expect(writeProposals(dir, readPlan(dir))).toBe(1);
    writeFileSync(join(dir, VALUE_PATH), JSON.stringify({ ...after, outcomes: { ...after.outcomes, 'new-one': { weight: 2 } } }));
    expect(writeProposals(dir, readPlan(dir))).toBe(0);
    cleanup(dir);
  });
  it('refuses a tuner change to a weight, a launch flag or a date, and allows another setting', () => {
    for (const key of ['value.outcomes.launch-ready.weight', 'openspec/value.json', 'value.outcomes.x.launchCritical', 'value.neededBy.wp-1 1.1', 'factory.launch-flag']) {
      expect(tunerRefusal(key), key).toMatch(/person's call/);
    }
    for (const key of ['factory.workers', 'factory.budget_minutes', 'factory.batch_size']) expect(tunerRefusal(key), key).toBeNull();
  });
  it('lets the dispatcher use the weights and records the rank and the tasks passed over', () => {
    const t = [
      task('wp-1 1.1', 'rotate the signing key (outcome: launch-ready) (done when ok)'),
      task('wp-2 2.1', 'low (outcome: nice) (done when ok)'),
      task('wp-3 3.1', 'high (outcome: launch-ready) (done when ok)'),
    ];
    const sel = selectWork({
      tasks: t, max: 1, repoOf: () => 'app', hasClone: () => true, leased: new Set(), branched: new Set(), openPrNames: () => false, openPrCount: () => 0, cap: 6, green: () => true,
      value: value({ outcomes: { 'launch-ready': { weight: 5 }, nice: { weight: 1 } } }), today: '2026-12-30',
    });
    expect(sel.picks).toHaveLength(1);
    const p = sel.picks[0]!;
    expect(p.task.ref).toBe('wp-3 3.1');
    // wp-1 1.1 ranked at least as high and was passed over because it names a risky word
    expect(p.rank).toBeGreaterThan(0);
    expect(p.passedOver.map((x) => x.ref)).toEqual(['wp-1 1.1']);
    expect(p.passedOver[0]!.reason).toMatch(/not safe to take alone/);
  });
});

describe('the focus and flow measures (30.16)', () => {
  const file = (change: string, ...lines: string[]) => `--- a/openspec/changes/${change}/tasks.md\n+++ b/openspec/changes/${change}/tasks.md\n@@ -1 +1 @@\n${lines.join('\n')}`;
  const log = (...c: [string, string, string, string, string][]) => c.map(([sha, iso, subject, by, body]) => `@@@${sha}\t${iso}\t${subject}\t\x01${by}\n${body}`).join('\n');
  // Alice adds 1.1 to 1.4 on 12-10; a worker adds 1.5 on 12-12 and 1.6 on 12-29; Bob adds 2.1 on 12-20. 1.1 is finished on 12-12 (2 days), 1.2
  // on 12-20 (10 days), 1.5 on 12-13 (1 day), 1.3 stays open (20 days old), 1.4 is removed, 1.6 is open and young.
  const history = parseHistory(log(
    ['aaaaaaaaaa', '2026-12-10T10:00:00Z', 'plan', 'Alice', file('wp-1-a', '+- [ ] 1.1 Agent: a (outcome: cap-x)', '+- [ ] 1.2 Agent: b', '+- [ ] 1.3 Agent: c', '+- [ ] 1.4 Operator: d')],
    ['bbbbbbbbbb', '2026-12-12T10:00:00Z', 'tick and add', 'policyascode worker', file('wp-1-a', '-- [ ] 1.1 Agent: a (outcome: cap-x)', '+- [x] 1.1 Agent: a (outcome: cap-x)', '+- [ ] 1.5 Agent: e')],
    ['cccccccccc', '2026-12-13T10:00:00Z', 'tick', 'Alice', file('wp-1-a', '-- [ ] 1.5 Agent: e', '+- [x] 1.5 Agent: e')],
    ['dddddddddd', '2026-12-15T10:00:00Z', 'drop', 'Alice', file('wp-1-a', '-- [ ] 1.4 Operator: d')],
    ['eeeeeeeeee', '2026-12-20T10:00:00Z', 'tick and add', 'Bob', `${file('wp-1-a', '-- [ ] 1.2 Agent: b', '+- [x] 1.2 Agent: b')}\n${file('wp-2-b', '+- [ ] 2.1 Owner: pick the name')}`],
    ['ffffffffff', '2026-12-29T10:00:00Z', 'add', 'claude worker', file('wp-1-a', '+- [ ] 1.6 Agent: f')],
  ));
  const tasks = [
    task('wp-1 1.1', 'a (outcome: cap-x)', { done: true }),
    task('wp-1 1.2', 'b', { done: true }),
    task('wp-1 1.3', 'c after 1.2, and it waits on 1.1'),
    task('wp-1 1.5', 'e', { done: true }),
    task('wp-1 1.6', 'f'),
    task('wp-2 2.1', 'pick the name', { kind: 'owner' }),
  ];
  const now = Date.parse('2026-12-30T10:00:00Z');

  it('reads the author and the removal from the log', () => {
    expect(history.addedBy['wp-1 1.1']).toBe('Alice');
    expect(history.addedBy['wp-1 1.5']).toBe('policyascode worker');
    expect(history.removed['wp-1 1.4']).toMatchObject({ by: 'Alice', wasDone: false, kind: 'operator' });
    expect(history.removed['wp-1 1.1']).toBeUndefined();
    expect(history.finished['wp-1 1.2']?.at).toBe('2026-12-20T10:00:00.000Z');
  });
  it('counts what was added, finished, open and removed, by kind, with the days it took', () => {
    const f = flowReport({ tasks, history, records: [], windowDays: 30, now });
    expect(f.all).toMatchObject({ added: 7, finished: 3, removed: 1, open: 3 });
    expect(f.all.finishedShare).toBeCloseTo(3 / 7);
    // 1.1 took 2 days, 1.5 took 1, 1.2 took 10
    expect(f.all.medianDays).toBe(2);
    expect(f.all.p90Days).toBe(10);
    expect(f.byKind.operator).toMatchObject({ added: 1, finished: 0, removed: 1 });
    expect(f.byKind.owner).toMatchObject({ added: 1, open: 1 });
    expect(f.byKind.agent.added).toBe(5);
  });
  it('never counts an open young task as slow, and splits the open ones by age', () => {
    const f = flowReport({ tasks, history, records: [], windowDays: 30, now });
    // 1.6 is one day old, 2.1 is 10 days old, 1.3 is 20 days old; none of them is in the days from added to finished
    expect(f.all.openByAge['1 to 3 days']).toBe(1);
    expect(f.all.openByAge['7 to 14 days']).toBe(1);
    expect(f.all.openByAge['14 days or more']).toBe(1);
    expect(f.all.p90Days).toBe(10);
    const young = flowReport({ tasks, history, records: [], windowDays: 3, now });
    expect(young.all).toMatchObject({ added: 1, finished: 0, open: 1, medianDays: null, p90Days: null });
  });
  it('limits the count to the window and to the author', () => {
    expect(flowReport({ tasks, history, records: [], windowDays: 15, now }).all.added).toBe(2);
    const by = (author: 'me' | 'workers' | 'others') => flowReport({ tasks, history, records: [], windowDays: 30, now, author, me: 'alice' }).all.added;
    expect(by('me')).toBe(4);
    expect(by('workers')).toBe(2);
    expect(by('others')).toBe(1);
    expect(authorMatches('Alice', 'me', 'alice')).toBe(true);
    expect(authorMatches('', 'others', 'alice')).toBe(false);
    expect(authorMatches('Bob', 'workers', 'alice')).toBe(false);
  });
  it('gives the focus figures and passes over with reasons', () => {
    const records = [
      rec({ taskRef: 'wp-1 1.1', rankAtStart: 2, costUsd: 2, passedOver: [{ ref: 'wp-9 9.1', rank: 1, reason: 'tests are not green on main' }], outcome: 'merged' }),
      rec({ taskRef: 'wp-1 1.6', rankAtStart: 40, startedAt: new Date(T0 - 3 * 3_600_000).toISOString(), endedAt: new Date(T0).toISOString(), outcome: 'open', costUsd: 1 }),
      rec({ taskRef: 'wp-1 1.3', rankAtStart: 5, outcome: 'stopped-at-budget', costUsd: 1 }),
      rec({ taskRef: 'wp-1 1.5', rankAtStart: null }),
    ];
    const f = flowReport({ tasks, history, records, windowDays: 30, now });
    // 1 hour on rank 2, 1 hour on rank 5, 3 hours on rank 40; the run with no rank is left out and counted
    expect(f.focus.topHoursShare).toBeCloseTo(2 / 5);
    expect(f.focus.runsWithoutRank).toBe(1);
    // two runs started in the top 20: 1.1 is done, 1.3 is not
    expect(f.focus.bestFinishedShare).toBeCloseTo(1 / 2);
    expect(f.focus.passedOver).toEqual([{ taken: 'wp-1 1.1', ref: 'wp-9 9.1', rank: 1, reason: 'tests are not green on main' }]);
    // of the three finished tasks, only 1.1 names an outcome
    expect(f.focus.outcomeNamedShare).toBeCloseTo(1 / 3);
    // the same figures come out of the measures file
    const m = computeMeasures(records, { now, windowDays: 30, tasks, history });
    expect(m.values.find((v) => v.id === 'top-ranked-hours-share')!.value).toBeCloseTo(2 / 5);
    expect(m.values.find((v) => v.id === 'best-tasks-finished-share')!.value).toBeCloseTo(1 / 2);
    expect(m.values.find((v) => v.id === 'finished-name-outcome-share')!.value).toBeCloseTo(1 / 3);
    expect(computeMeasures([], { now }).values.find((v) => v.id === 'top-ranked-hours-share')).toMatchObject({ value: null, n: 0 });
  });
  it('lists each plan with a task finished, what it cleared and cost, and the plans that did nothing', () => {
    const t = [...tasks, task('wp-3 3.1', 'a lone task', { done: true }), task('wp-3 3.2', 'another')];
    const h3 = parseHistory(`${log(['1111111111', '2026-12-25T10:00:00Z', 'x', 'Alice', file('wp-3-c', '+- [ ] 3.1 Agent: a lone task', '+- [ ] 3.2 Agent: another')])}\n${log(['2222222222', '2026-12-26T10:00:00Z', 'y', 'Alice', file('wp-3-c', '-- [ ] 3.1 Agent: a lone task', '+- [x] 3.1 Agent: a lone task')])}`);
    const merged = { added: { ...history.added, ...h3.added }, addedBy: { ...history.addedBy, ...h3.addedBy }, finished: { ...history.finished, ...h3.finished }, removed: history.removed };
    const f = flowReport({ tasks: t, history: merged, records: [rec({ taskRef: 'wp-1 1.1', costUsd: 2 }), rec({ taskRef: 'wp-1 1.2', costUsd: 1.5 })], windowDays: 30, now });
    // 1.1 and 1.2 both free 1.3 (written in its text), which counts once
    expect(f.plans.find((p) => p.plan === 'wp-1')).toMatchObject({ finished: 3, cleared: 1, costUsd: 3.5, outcomes: ['cap-x'], noEffect: false, open: 2 });
    expect(f.plans.find((p) => p.plan === 'wp-3')).toMatchObject({ finished: 1, added: 2, open: 1, cleared: 0, costUsd: null, outcomes: [], noEffect: true });
    expect(f.noEffectPlans).toEqual(['wp-3']);
    expect(f.plans.find((p) => p.plan === 'wp-2')).toBeUndefined();
  });
  it('has no history figures when the history cannot be read, and says so', () => {
    const f = flowReport({ tasks, history: null, records: [], now });
    expect(f.historyRead).toBe(false);
    expect(f.all).toMatchObject({ added: 0, finishedShare: null, medianDays: null });
    expect(f.focus.outcomeNamedShare).toBeNull();
  });
  it('runs as `work focus`, `work outcomes` and `work measures --days` over a real git history', async () => {
    const dir = tempDir();
    const g = (...a: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=Alice', '-c', 'user.email=a@a', '-c', 'core.autocrlf=false', ...a], { encoding: 'utf8' });
    g('init', '-q');
    g('config', 'user.name', 'Alice');
    mkdirSync(join(dir, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    const tf = join(dir, 'openspec', 'changes', 'wp-1-a', 'tasks.md');
    writeFileSync(tf, '- [ ] 1.1 Agent: a (outcome: cap-x) (done when ok)\n- [ ] 1.2 Agent: b (knowledge outcome: note-y)\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'plan');
    writeFileSync(tf, '- [x] 1.1 Agent: a (outcome: cap-x) (done when ok)\n- [ ] 1.2 Agent: b (knowledge outcome: note-y)\n');
    g('commit', '-q', '-am', 'tick 1.1');
    mkdirSync(join(dir, 'openspec', 'factory'), { recursive: true });
    writeFileSync(join(dir, RECORD_PATH), `${JSON.stringify(rec({ taskRef: 'wp-1 1.1', outcomeRef: 'cap-x', outcomeKind: 'software', rankAtStart: 1, endedAt: new Date().toISOString(), startedAt: new Date(Date.now() - 3_600_000).toISOString() }))}\n`);
    const run = async (sub: string, extra: object = {}) => {
      const out: string[] = [];
      const code = await workCommand({ cwd: dir, io: quiet(out), sub, ...extra } as never);
      return { code, text: out.join('\n') };
    };
    const focus = await run('focus', { days: 30, author: 'me' });
    expect(focus.code).toBe(0);
    expect(focus.text).toMatch(/all: added 2, finished 1 \(50%\)/);
    expect(focus.text).toMatch(/Worker hours on the top 20 of the list: 100%/);
    expect((await run('focus', { days: 30, author: 'nobody' })).code).toBe(1);
    expect((JSON.parse((await run('focus', { days: 30, json: true })).text) as { all: { added: number } }).all.added).toBe(2);
    const oc = await run('outcomes');
    expect(oc.text).toMatch(/cap-x \[software\]/);
    expect(oc.text).toMatch(/note-y \[knowledge\]  no runs yet/);
    expect((await run('measures', { days: 30 })).text).toMatch(/Finished tasks that name an outcome: 100%/);
    cleanup(dir);
  });
});

describe('the fixed floor (33.2)', () => {
  const OUT = (cost: number, model: string) => JSON.stringify({
    type: 'result', num_turns: 1, total_cost_usd: cost,
    usage: { input_tokens: 4, cache_read_input_tokens: 24_000, cache_creation_input_tokens: 57_000, output_tokens: 3 }, modelUsage: { [model]: { costUSD: cost } },
  });
  const fake = (calls: { model: string | null; prompt: string }[]): ProbeRun => async (a) => {
    calls.push(a);
    return { code: 0, output: OUT(a.model === 'small' ? 0.012 : 0.09, a.model ?? 'default') };
  };

  it('runs a one word probe on each model and reads the tokens and cost', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'CLAUDE.md'), 'be careful\n');
    const calls: { model: string | null; prompt: string }[] = [];
    const entry = await measureFloor(describeSetup(dir, 'claude', 'auto'), ['small', 'large'], fake(calls), T0);
    expect(calls.map((c) => c.model)).toEqual(['small', 'large']);
    expect(calls.every((c) => c.prompt.split(/\s+/).length === 1)).toBe(true);
    expect(entry.models[0]).toMatchObject({ asked: 'small', ok: true, floorTokens: 81_004, costUsd: 0.012 });
    expect(entry.models[1]).toMatchObject({ asked: 'large', floorTokens: 81_004, costUsd: 0.09 });
    cleanup(dir);
  });
  it('stores the floor with the setup it was measured on, and a changed setup is a new one', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'CLAUDE.md'), 'v1\n');
    const a = describeSetup(dir, 'claude', 'auto');
    storeFloor(dir, await measureFloor(a, ['small'], fake([]), T0));
    const file = readFloor(dir);
    expect(Object.keys(file.setups)).toEqual([setupId(a)]);
    expect(file.setups[setupId(a)]!.setup.files).toEqual(a.files);
    expect(existsSync(join(dir, FLOOR_PATH))).toBe(true);
    writeFileSync(join(dir, 'CLAUDE.md'), 'v2 is longer\n');
    const b = describeSetup(dir, 'claude', 'auto');
    expect(setupId(b)).not.toBe(setupId(a));
    expect(setupId(describeSetup(dir, 'claude', 'plan'))).not.toBe(setupId(b));
    storeFloor(dir, await measureFloor(b, ['small', 'large'], fake([]), T0));
    expect(Object.keys(readFloor(dir).setups).sort()).toEqual([setupId(a), setupId(b)].sort());
    // measuring one more model keeps the ones measured before
    storeFloor(dir, await measureFloor(b, ['tiny'], fake([]), T0));
    expect(readFloor(dir).setups[setupId(b)]!.models.map((m) => m.asked).sort()).toEqual(['large', 'small', 'tiny']);
    cleanup(dir);
  });
  it('records a failed probe as failed, never as zero tokens', async () => {
    const setup = describeSetup(tempDir(), 'claude', 'auto');
    const bad: ProbeRun = async ({ model }) => (model === 'a' ? { code: 1, output: '' } : model === 'b' ? { code: 0, output: 'no json' } : Promise.reject(new Error('spawn failed')));
    const e = await measureFloor(setup, ['a', 'b', 'c'], bad, T0);
    expect(e.models.map((m) => [m.ok, m.floorTokens])).toEqual([[false, null], [false, null], [false, null]]);
    expect(e.models[2]!.error).toBe('spawn failed');
  });
  it('runs through `work floor --probe` with an injected spawn, stores it, and shows it without the flag', async () => {
    const dir = tempDir();
    const d: WorkDeps = {
      git: () => ({ status: 0, stdout: '' }),
      spawn: async (_c, args, o) => {
        const m = args.includes('--model') ? args[args.indexOf('--model') + 1]! : 'default';
        expect(o.input).toBe('ok');
        writeFileSync(o.logFile, OUT(0.012, m));
        return { code: 0, timedOut: false };
      },
      now: () => T0,
      pid: 1,
    };
    const run = async (extra: object) => {
      const out: string[] = [];
      const code = await workCommand({ cwd: dir, io: quiet(out), sub: 'floor', ...extra } as never, d);
      return { code, text: out.join('\n') };
    };
    expect((await run({})).text).toMatch(/not been measured/);
    const probed = await run({ probe: true, models: ['small'] });
    expect(probed.code).toBe(0);
    expect(probed.text).toMatch(/small: 81004 tokens before work/);
    expect((await run({})).text).toMatch(/small: 81004 tokens before work, \$0\.0120/);
    const js = JSON.parse((await run({ json: true })).text) as { measured: { models: { asked: string }[] } };
    expect(js.measured.models[0]!.asked).toBe('small');
    cleanup(dir);
  });
});
