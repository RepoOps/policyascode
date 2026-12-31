import type { History } from '../plan/history.js';
import { median } from './flow.js';
import type { MergedPull } from './github.js';

// Pull requests merged and tasks closed in a period against the period before it, with how long each took. Pure: the caller reads the
// plan history and GitHub. A figure is null when nothing can say, never zero.

const DAY = 86_400_000;
const HOUR = 3_600_000;

export interface PullPeriod {
  merged: number;
  /** Hours from opened to merged. */
  medianHours: number | null;
  meanHours: number | null;
}

export interface TaskPeriod {
  closed: number;
  /** Closed tasks whose line was added inside the history read, which the times rest on. */
  timed: number;
  /** Days from added to ticked. */
  medianDays: number | null;
  meanDays: number | null;
}

export interface Period {
  from: string;
  to: string;
  pulls: PullPeriod | null;
  tasks: TaskPeriod | null;
  /** Each pull request merged in the period. */
  pullList: { repo: string; number: number; hours: number }[];
  /** Each task closed in the period; days is null when its add was not read. */
  taskList: { ref: string; days: number | null }[];
}

export interface Comparison {
  days: number;
  current: Period;
  previous: Period;
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function comparePeriods(i: { days: number; now: number; history: History | null; pulls: readonly (MergedPull & { repo: string })[] | null }): Comparison {
  const period = (fromMs: number, toMs: number): Period => {
    // the start is left out and the end kept, so an event on the line counts once
    const inside = (iso: string) => Date.parse(iso) > fromMs && Date.parse(iso) <= toMs;
    const pullList = (i.pulls ?? [])
      .filter((p) => inside(p.mergedAt))
      .map((p) => ({ repo: p.repo, number: p.number, hours: Math.max(0, Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / HOUR }));
    const h = i.history;
    const taskList = h
      ? Object.entries(h.finished)
          .filter(([, f]) => inside(f.at))
          .map(([ref, f]) => ({ ref, days: h.added[ref] ? Math.max(0, Date.parse(f.at) - Date.parse(h.added[ref]!)) / DAY : null }))
      : [];
    const hours = pullList.map((p) => p.hours);
    const days = taskList.flatMap((t) => (t.days === null ? [] : [t.days]));
    return {
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      pulls: i.pulls ? { merged: pullList.length, medianHours: median(hours), meanHours: mean(hours) } : null,
      tasks: h ? { closed: taskList.length, timed: days.length, medianDays: median(days), meanDays: mean(days) } : null,
      pullList,
      taskList,
    };
  };
  const span = i.days * DAY;
  return { days: i.days, current: period(i.now - span, i.now), previous: period(i.now - 2 * span, i.now - span) };
}
