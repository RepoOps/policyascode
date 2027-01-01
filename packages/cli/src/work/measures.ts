import type { History } from '../plan/history.js';
import type { PlanTask } from '../plan/tasks.js';
import { bestFinishedShare, outcomeNamedShare, TOP_N, topHoursShare } from './flow.js';
import type { RunRecord, SessionRecord } from './record.js';

// The measures: one list of definitions that the plan page, the dashboards and the tuner all read, and one function that computes them from
// the factory record. A measure is a number or null (null means no run can say yet, never zero). Each carries how many runs it rests on,
// so a thin sample shows.

export interface MeasureDef {
  id: string;
  name: string;
  /** What the unit is, for example "tasks per hour". */
  unit: string;
  /** In words, so a person and a tool read the same thing. */
  definition: string;
  /** How it is computed from the record's fields. */
  formula: string;
  /** The fields it reads, so a hover can name its source. */
  source: string[];
}

export const MEASURES: readonly MeasureDef[] = [
  {
    id: 'tasks-per-worker-hour',
    name: 'Tasks finished per worker hour',
    unit: 'tasks per hour',
    definition: 'Tasks a worker finished for each hour workers ran. A task is finished when its run ended with a pull request, open or merged.',
    formula: 'count(outcome in merged, open) / sum(endedAt - startedAt) in hours',
    source: ['outcome', 'startedAt', 'endedAt'],
  },
  {
    id: 'merge-unchanged-share',
    name: 'Pull requests that merge unchanged',
    unit: 'share of merged pull requests',
    definition: 'Of the pull requests that merged, the share that merged with no review asking for changes. Open pull requests are not counted until they merge.',
    formula: 'count(outcome = merged and reworkRounds = 0) / count(outcome = merged and reworkRounds known)',
    source: ['outcome', 'reworkRounds'],
  },
  {
    id: 'first-time-check-pass-rate',
    name: 'First time check pass rate',
    unit: 'share of pull requests',
    definition: 'Of the pull requests whose first checks are known, the share where no check failed on the first run.',
    formula: 'count(pullRequest and checksFailedFirst = []) / count(pullRequest and checksFailedFirst known)',
    source: ['pullRequest', 'checksFailedFirst'],
  },
  {
    id: 'hours-waiting-on-cap',
    name: 'Hours a task waits on the pull request cap',
    unit: 'hours per task',
    definition: 'The mean time a task was ready but held back because open pull requests were at the cap. Only runs that measured it count.',
    formula: 'mean(waitMs.cap) / 3,600,000 over runs where it is known',
    source: ['waitMs.cap'],
  },
  {
    id: 'hours-waiting-on-review',
    name: 'Hours a task waits on review',
    unit: 'hours per task',
    definition: 'The mean time from a pull request being opened to it merging. Only merged pull requests count.',
    formula: 'mean(waitMs.review) / 3,600,000 over runs where it is known',
    source: ['waitMs.review'],
  },
  {
    id: 'hours-waiting-on-red-main',
    name: 'Hours a task waits on a red main',
    unit: 'hours per task',
    definition: 'The mean time a task was ready but held back because the tests on main were red. Only runs that measured it count.',
    formula: 'mean(waitMs.redMain) / 3,600,000 over runs where it is known',
    source: ['waitMs.redMain'],
  },
  {
    id: 'cost-per-task',
    name: 'Cost per task',
    unit: 'dollars per finished task',
    definition: 'Dollars the assistant reported for runs that finished a task, divided by those tasks. Runs with no reported cost are left out and counted apart.',
    formula: 'sum(costUsd where not costEstimated and outcome in merged, open) / count of those runs',
    source: ['costUsd', 'costEstimated', 'outcome'],
  },
  {
    id: 'cost-per-pull-request',
    name: 'Cost per pull request',
    unit: 'dollars per pull request',
    definition: 'Dollars reported across every run that has a pull request, divided by the distinct pull requests, so a pull request worked on by two runs counts once. Runs with no pull request are not in it.',
    formula: 'sum(costUsd where not costEstimated and pullRequest) / count(distinct pullRequest.url)',
    source: ['costUsd', 'costEstimated', 'pullRequest'],
  },
  {
    id: 'cost-per-outcome',
    name: 'Cost per outcome',
    unit: 'dollars per outcome',
    definition: 'Dollars reported across every run on tasks that name an outcome, divided by the distinct outcomes. Tasks that name none are left out.',
    formula: 'sum(costUsd where not costEstimated and outcomeRef) / count(distinct outcomeRef)',
    source: ['costUsd', 'costEstimated', 'outcomeRef'],
  },
  {
    id: 'worker-takeable-share',
    name: 'Share of the open list a worker can take alone',
    unit: 'share of open tasks',
    definition: 'Of the open tasks in the plan, the share that is an Agent task with a done-when and none of the risky words, so a worker may take it without a person.',
    formula: 'takeable open tasks / open tasks, read from the plan, not from the record',
    source: ['plan: openspec/changes/*/tasks.md'],
  },
  {
    id: 'top-ranked-hours-share',
    name: `Worker hours on the top ${TOP_N} of the do-these-first list`,
    unit: 'share of worker hours',
    definition: `Of the hours workers ran, the share spent on a task that was in the top ${TOP_N} of the do-these-first list when its run started. Runs that did not record their rank are left out and counted apart.`,
    formula: `sum(endedAt - startedAt where rankAtStart <= ${TOP_N}) / sum(endedAt - startedAt where rankAtStart is known)`,
    source: ['rankAtStart', 'startedAt', 'endedAt'],
  },
  {
    id: 'best-tasks-finished-share',
    name: 'Best tasks a worker could take that were finished',
    unit: 'share of runs on top ranked tasks',
    definition: `Of the runs that started on a task in the top ${TOP_N} of the list, the share whose task is finished now: ticked in the plan, or its pull request merged.`,
    formula: `count(rankAtStart <= ${TOP_N} and (task done in the plan or outcome = merged)) / count(rankAtStart <= ${TOP_N})`,
    source: ['rankAtStart', 'taskRef', 'outcome', 'plan: openspec/changes/*/tasks.md'],
  },
  {
    id: 'runs-with-task-share',
    name: 'Runs and sessions that name a plan task',
    unit: 'share of runs and sessions',
    definition: 'Of the worker runs and the recorded assistant sessions and subagents, the share that carries a plan task id. Without one, their cost cannot be traced to a task.',
    formula: 'count(runs with taskRef and sessions with taskRefs) / count(runs and sessions)',
    source: ['taskRef', 'taskRefs'],
  },
  {
    id: 'finished-name-outcome-share',
    name: 'Finished tasks that name an outcome',
    unit: 'share of finished tasks',
    definition: 'Of the tasks the plan history says were finished in the window, the share whose task line names an outcome.',
    formula: 'count(finished in the window and the line has "(outcome: ...)" or "(knowledge outcome: ...)") / count(finished in the window)',
    source: ['plan history: git log of openspec/changes/*/tasks.md', 'plan: openspec/changes/*/tasks.md'],
  },
];

export interface MeasureValue {
  id: string;
  /** null when no run in the window can say. */
  value: number | null;
  /** The runs (or tasks, for the plan measure) the value rests on. */
  n: number;
}

export interface Measures {
  windowDays: number | null;
  runs: number;
  /** Runs left out of the cost measures because the assistant reported no cost. */
  costEstimatedRuns: number;
  values: MeasureValue[];
}

export interface PlanCounts {
  open: number;
  takeable: number;
}

export interface MeasureOptions {
  /** Only runs that ended in the last n days. */
  windowDays?: number;
  /** The time to count back from, in milliseconds. Left out, now. */
  now?: number;
  /** From the plan, for the one measure the record cannot give. */
  plan?: PlanCounts;
  /** The recorded assistant sessions, for the share that names a plan task. They are in no other measure. */
  sessions?: readonly SessionRecord[];
  /** The plan's tasks, for the measures that read the plan. */
  tasks?: readonly PlanTask[];
  /** The plan's git history, for the measures of when tasks finished. Null or left out, those measures have no data. */
  history?: History | null;
}

const HOUR = 3_600_000;
const FINISHED = new Set(['merged', 'open']);
const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Computes every measure in MEASURES from the record, the same way for the page, the dashboards and the tuner. */
export function computeMeasures(records: readonly RunRecord[], o: MeasureOptions = {}): Measures {
  const now = o.now ?? Date.now();
  const days = o.windowDays;
  const inWindow = days === undefined ? [...records] : records.filter((r) => Date.parse(r.endedAt) >= now - days * 24 * HOUR);
  const out = new Map<string, MeasureValue>();
  const set = (id: string, value: number | null, n: number) => out.set(id, { id, value, n });

  const finished = inWindow.filter((r) => FINISHED.has(r.outcome));
  const hours = inWindow.reduce((s, r) => s + Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt)), 0) / HOUR;
  set('tasks-per-worker-hour', hours > 0 ? finished.length / hours : null, inWindow.length);

  const merged = inWindow.filter((r) => r.outcome === 'merged' && r.reworkRounds !== null);
  set('merge-unchanged-share', merged.length ? merged.filter((r) => r.reworkRounds === 0).length / merged.length : null, merged.length);

  const checked = inWindow.filter((r) => r.pullRequest && r.checksFailedFirst !== null);
  set('first-time-check-pass-rate', checked.length ? checked.filter((r) => r.checksFailedFirst!.length === 0).length / checked.length : null, checked.length);

  for (const [id, key] of [['hours-waiting-on-cap', 'cap'], ['hours-waiting-on-review', 'review'], ['hours-waiting-on-red-main', 'redMain']] as const) {
    const xs = inWindow.map((r) => r.waitMs[key]).filter((x): x is number => x !== null);
    const m = mean(xs);
    set(id, m === null ? null : m / HOUR, xs.length);
  }

  const costed = (r: RunRecord) => r.costUsd !== null && !r.costEstimated;
  const costedFinished = finished.filter(costed);
  set('cost-per-task', costedFinished.length ? costedFinished.reduce((s, r) => s + r.costUsd!, 0) / costedFinished.length : null, costedFinished.length);

  const prRuns = inWindow.filter((r) => r.pullRequest && costed(r));
  const prs = new Set(prRuns.map((r) => r.pullRequest!.url || `${r.repo}#${r.pullRequest!.number}`));
  set('cost-per-pull-request', prs.size ? prRuns.reduce((s, r) => s + r.costUsd!, 0) / prs.size : null, prs.size);

  const outRuns = inWindow.filter((r) => r.outcomeRef && costed(r));
  const outs = new Set(outRuns.map((r) => r.outcomeRef!));
  set('cost-per-outcome', outs.size ? outRuns.reduce((s, r) => s + r.costUsd!, 0) / outs.size : null, outs.size);

  set('worker-takeable-share', o.plan && o.plan.open > 0 ? o.plan.takeable / o.plan.open : null, o.plan?.open ?? 0);

  const top = topHoursShare(inWindow);
  set('top-ranked-hours-share', top.value, top.runs);
  const best = o.tasks ? bestFinishedShare(inWindow, o.tasks) : { value: null, runs: 0 };
  set('best-tasks-finished-share', best.value, best.runs);
  const sessions = (o.sessions ?? []).filter((s) => days === undefined || Date.parse(s.endedAt) >= now - days * 24 * HOUR);
  const all = inWindow.length + sessions.length;
  const withTask = inWindow.filter((r) => Boolean(r.taskRef)).length + sessions.filter((s) => s.taskRefs.length > 0).length;
  set('runs-with-task-share', all ? withTask / all : null, all);
  const named = o.tasks ? outcomeNamedShare(o.tasks, o.history ?? null, days === undefined ? 0 : now - days * 24 * HOUR, now) : { value: null, finished: 0 };
  set('finished-name-outcome-share', named.value, named.finished);

  return {
    windowDays: o.windowDays ?? null,
    runs: inWindow.length,
    costEstimatedRuns: inWindow.filter((r) => !costed(r)).length,
    values: MEASURES.map((d) => out.get(d.id)!),
  };
}
