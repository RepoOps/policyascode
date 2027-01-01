import { describe, expect, it } from 'vitest';
import { freeing } from '../src/plan/rank.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { restartPrompt } from '../src/work/handoff.js';
import { workerPrompt } from '../src/work/prompt.js';
import type { RunRecord } from '../src/work/record.js';
import { selectWork, type SelectInput } from '../src/work/select.js';

const task = (num: string, text: string, done = false): PlanTask => ({ ref: `wp-1 ${num}`, change: `c-${num}`, num, kind: 'agent', done, text: `${text} (done when the test passes)`, repo: '', file: 'openspec/changes/wp-1/tasks.md', line: 1, launch: false });

const select = (tasks: PlanTask[], over: Partial<SelectInput> = {}) =>
  selectWork({ tasks, max: 5, repoOf: (t) => `repo-${t.num}`, hasClone: () => true, leased: new Set(), branched: new Set(), openPrNames: () => false, openPrCount: () => 0, cap: 6, green: () => true, today: '2027-01-02', ...over });

const picked = (s: ReturnType<typeof select>) => s.picks.map((p) => p.task.ref);
const reasons = (s: ReturnType<typeof select>) => s.skipped.map((x) => [x.reason, x.examples]);

const run = (num: string, outcome: RunRecord['outcome'], day: string) => ({ taskRef: `wp-1 ${num}`, outcome, endedAt: `${day}T10:00:00.000Z` }) as RunRecord;

describe('the picker and written dependencies', () => {
  const tasks = [
    task('1.1', 'the store'),
    task('1.2', 'the panels', true),
    task('1.3', 'the page, after 1.1 and 1.2'),
    task('1.4', 'the lease (builds on 1.1)'),
    task('1.5', 'the deploy note after 1.3 passes'),
    task('1.6', 'the sync, builds on 1.2'),
  ];

  it('skips a task whose dependency is open and says why', () => {
    const s = select(tasks);
    expect(picked(s).sort()).toEqual(['wp-1 1.1', 'wp-1 1.6']);
    expect(reasons(s)).toContainEqual(['waits on a task that is not finished', ['wp-1 1.3', 'wp-1 1.4', 'wp-1 1.5']]);
  });

  it('names what a task the person asked for waits on', () => {
    const s = select(tasks, { only: ['wp-1 1.3'] });
    expect(s.picks).toEqual([]);
    expect(reasons(s)).toEqual([['waits on unfinished wp-1 1.1', ['wp-1 1.3']]]);
  });

  it('reads builds on as a dependency, as next does', () => {
    expect([...(freeing(tasks).get('wp-1 1.1') ?? [])].sort()).toEqual(['wp-1 1.3', 'wp-1 1.4']);
  });
});

describe('the picker and a run that built nothing', () => {
  const note = (day: string) => ({ ...task('2.1', 'the page'), text: `the page (done when it matches). (${day} worker: not started, no page built. It belongs elsewhere.)` });
  const plain = task('2.2', 'the sort option');

  it('skips a task with a recent note that nothing was built', () => {
    const s = select([note('2027-01-01'), plain]);
    expect(picked(s)).toEqual(['wp-1 2.2']);
    expect(reasons(s)).toEqual([['a recent worker run built nothing (the note on the task line)', ['wp-1 2.1']]]);
  });

  it('takes it again after a week, or when the person names it', () => {
    expect(picked(select([note('2026-12-20')]))).toEqual(['wp-1 2.1']);
    expect(picked(select([note('2027-01-01')], { only: ['wp-1 2.1'] }))).toEqual(['wp-1 2.1']);
  });

  it('skips a task whose latest recorded run ended without a pull request or at its budget', () => {
    for (const outcome of ['abandoned', 'stopped-at-budget'] as const) {
      const s = select([plain], { records: [run('2.2', outcome, '2027-01-01')] });
      expect(reasons(s)).toEqual([['a recent worker run ended without building it (the factory record)', ['wp-1 2.2']]]);
    }
  });

  it('does not hold a task for an old run, a failed run or an earlier run a later one replaced', () => {
    for (const records of [[run('2.2', 'abandoned', '2026-12-20')], [run('2.2', 'failed', '2027-01-01')], [run('2.2', 'abandoned', '2026-12-31'), run('2.2', 'open', '2027-01-01')]]) {
      expect(picked(select([plain], { records }))).toEqual(['wp-1 2.2']);
    }
  });
});

describe('the worker prompt', () => {
  const p = workerPrompt(task('3.1', 'x'), { branch: 'worker/x', budgetMinutes: 40, date: '2027-01-02' });

  it('requires lint and typecheck before the pull request', () => {
    expect(p).toContain('lint and typecheck where the repo defines them');
    expect(p).toContain('before you open the pull request');
    expect(p.indexOf('lint and typecheck')).toBeLessThan(p.indexOf('open a pull request. Its title'));
    expect(restartPrompt('Your task: x', 'handoff', 1, 40)).toContain('lint and typecheck');
  });

  it('asks for the note the picker reads', () => {
    expect(p).toContain('(2027-01-02 worker: not built: ');
  });
});
