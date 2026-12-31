import type { History } from '../plan/history.js';
import { freeing } from '../plan/rank.js';
import type { Kind, PlanTask } from '../plan/tasks.js';
import type { RunRecord } from './record.js';

// The focus and flow measures: are the workers on the right work, and how long does a task take. They read the plan, the plan's git
// history (when each task was added, by whom, finished or removed) and the factory record. Offline and pure: the history is read by the
// caller. A value is null when nothing can say yet, never zero, and an open task that is still young is never counted as slow, because
// the days from added to finished are taken only from tasks that finished.

const DAY = 86_400_000;
/** The do-these-first list the focus measures look at: the first this many tasks. */
export const TOP_N = 20;

export type AuthorClass = 'anyone' | 'me' | 'workers' | 'others';
export const AUTHOR_CLASSES: readonly AuthorClass[] = ['anyone', 'me', 'workers', 'others'];
/** The commit authors read as a worker: a name with "worker", "bot" or "claude" in it. A person's own name is never matched by it. */
export const WORKER_AUTHOR = /\b(worker|bot|claude)\b|\[bot\]/i;

export const AGE_BUCKETS = ['under 1 day', '1 to 3 days', '3 to 7 days', '7 to 14 days', '14 days or more'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export interface FlowInput {
  tasks: readonly PlanTask[];
  /** The plan's git history. Null when the clone is shallow or there is no git: the history figures are then null and say so. */
  history: History | null;
  records: readonly RunRecord[];
  /** Tasks added in the last this many days. Left out, all the history read. */
  windowDays?: number;
  /** Milliseconds to count back from. Left out, now. */
  now?: number;
  author?: AuthorClass;
  /** The name that counts as "me" for author me: the git user.name of whoever asks. */
  me?: string;
}

export interface KindFlow {
  added: number;
  finished: number;
  /** finished / added, null when nothing was added. */
  finishedShare: number | null;
  /** Days from added to finished, over the tasks that finished. null when none did. */
  medianDays: number | null;
  p90Days: number | null;
  /** Tasks added in the window that are still open, by age. */
  openByAge: Record<AgeBucket, number>;
  open: number;
  /** Tasks added in the window whose line was taken out of the plan. */
  removed: number;
}

export interface PlanFlow {
  plan: string;
  finished: number;
  added: number;
  open: number;
  /** Tasks the finished ones were holding back, counted once (read from the dependencies written in the text). */
  cleared: number;
  costUsd: number | null;
  outcomes: string[];
  /** Nothing cleared and no outcome named. */
  noEffect: boolean;
}

export interface PassedOverRow {
  /** The task the worker took. */
  taken: string;
  ref: string;
  rank: number;
  reason: string;
}

export interface FlowReport {
  window: { days: number | null; from: string | null; to: string };
  author: AuthorClass;
  /** False when there was no history to read; every history figure is then empty. */
  historyRead: boolean;
  all: KindFlow;
  byKind: Record<Kind, KindFlow>;
  focus: {
    /** Share of worker hours on a task that was in the top 20 of the do-these-first list when the run started. */
    topHoursShare: number | null;
    /** Runs that know their rank, and runs left out because they do not. */
    topHoursRuns: number;
    runsWithoutRank: number;
    /** Of the runs that started on a top 20 task, the share whose task is finished now. */
    bestFinishedShare: number | null;
    bestRuns: number;
    passedOver: PassedOverRow[];
    /** Share of the tasks finished in the window that name an outcome. */
    outcomeNamedShare: number | null;
    finishedInWindow: number;
  };
  plans: PlanFlow[];
  noEffectPlans: string[];
}

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
/** Nearest rank: the smallest value that at least p of the values are at or below. */
const percentile = (xs: number[], p: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
};

export function authorMatches(by: string | undefined, cls: AuthorClass, me: string | undefined): boolean {
  if (cls === 'anyone') return true;
  if (!by) return false;
  const mine = !!me && by.toLowerCase() === me.toLowerCase();
  const worker = WORKER_AUTHOR.test(by);
  if (cls === 'me') return mine;
  if (cls === 'workers') return worker && !mine;
  return !mine && !worker;
}

/** Share of worker hours on a task in the top 20 when the run started. Runs with no rank are left out and counted. Pure. */
export function topHoursShare(records: readonly RunRecord[]): { value: number | null; runs: number; withoutRank: number } {
  let top = 0;
  let all = 0;
  let runs = 0;
  let without = 0;
  for (const r of records) {
    if (r.rankAtStart === null) {
      without++;
      continue;
    }
    const h = Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt));
    all += h;
    runs++;
    if (r.rankAtStart <= TOP_N) top += h;
  }
  return { value: all > 0 ? top / all : null, runs, withoutRank: without };
}

/** Of the runs that began on a top 20 task, the share whose task is now finished (done in the plan, or the run merged). Pure. */
export function bestFinishedShare(records: readonly RunRecord[], tasks: readonly PlanTask[]): { value: number | null; runs: number } {
  const done = new Set(tasks.filter((t) => t.done).map((t) => t.ref));
  const best = records.filter((r) => r.rankAtStart !== null && r.rankAtStart <= TOP_N);
  const fin = best.filter((r) => done.has(r.taskRef) || r.outcome === 'merged').length;
  return { value: best.length ? fin / best.length : null, runs: best.length };
}

/** Of the tasks the history says finished between `from` and `to` (ISO times), the share that name an outcome. Pure. */
export function outcomeNamedShare(tasks: readonly PlanTask[], history: History | null, fromMs: number, toMs: number): { value: number | null; finished: number } {
  if (!history) return { value: null, finished: 0 };
  const byRef = new Map(tasks.map((t) => [t.ref, t]));
  const refs = Object.entries(history.finished).filter(([, f]) => Date.parse(f.at) >= fromMs && Date.parse(f.at) <= toMs).map(([r]) => r);
  const named = refs.filter((r) => byRef.get(r)?.outcome).length;
  return { value: refs.length ? named / refs.length : null, finished: refs.length };
}

const emptyAges = (): Record<AgeBucket, number> => Object.fromEntries(AGE_BUCKETS.map((b) => [b, 0])) as Record<AgeBucket, number>;
const emptyKind = (): KindFlow => ({ added: 0, finished: 0, finishedShare: null, medianDays: null, p90Days: null, openByAge: emptyAges(), open: 0, removed: 0 });

function ageBucket(days: number): AgeBucket {
  if (days < 1) return 'under 1 day';
  if (days < 3) return '1 to 3 days';
  if (days < 7) return '3 to 7 days';
  if (days < 14) return '7 to 14 days';
  return '14 days or more';
}

/** The whole focus and flow report. Pure given its input. */
export function flowReport(input: FlowInput): FlowReport {
  const now = input.now ?? Date.now();
  const cls = input.author ?? 'anyone';
  const from = input.windowDays === undefined ? null : now - input.windowDays * DAY;
  const h = input.history;
  const byRef = new Map(input.tasks.map((t) => [t.ref, t]));
  const inWin = (iso: string) => {
    const t = Date.parse(iso);
    return t <= now && (from === null || t >= from);
  };

  const durations: Record<'all' | Kind, number[]> = { all: [], agent: [], operator: [], owner: [] };
  const flows: Record<'all' | Kind, KindFlow> = { all: emptyKind(), agent: emptyKind(), operator: emptyKind(), owner: emptyKind() };
  const addedRefs: string[] = [];
  if (h) {
    for (const [ref, at] of Object.entries(h.added)) {
      if (!inWin(at) || !authorMatches(h.addedBy[ref], cls, input.me)) continue;
      addedRefs.push(ref);
      const t = byRef.get(ref);
      const kind: Kind = t?.kind ?? h.removed[ref]?.kind ?? 'agent';
      for (const key of ['all', kind] as const) {
        const f = flows[key];
        f.added++;
        const fin = h.finished[ref];
        if (fin) {
          f.finished++;
          durations[key].push(Math.max(0, (Date.parse(fin.at) - Date.parse(at)) / DAY));
        } else if (h.removed[ref] && !t) {
          f.removed++;
        } else if (t && !t.done) {
          f.open++;
          f.openByAge[ageBucket((now - Date.parse(at)) / DAY)]++;
        }
      }
    }
  }
  for (const key of ['all', 'agent', 'operator', 'owner'] as const) {
    const f = flows[key];
    f.finishedShare = f.added ? f.finished / f.added : null;
    f.medianDays = median(durations[key]);
    f.p90Days = percentile(durations[key], 0.9);
  }

  const recs = input.records.filter((r) => inWin(r.endedAt));
  const top = topHoursShare(recs);
  const best = bestFinishedShare(recs, input.tasks);
  const onr = outcomeNamedShare(input.tasks, h, from ?? 0, now);
  const passedOver: PassedOverRow[] = recs.flatMap((r) => r.passedOver.map((p) => ({ taken: r.taskRef, ref: p.ref, rank: p.rank, reason: p.reason })));

  // plans with a task finished in the window
  const plans: PlanFlow[] = [];
  if (h) {
    const links = freeing(input.tasks.map((t) => ({ ...t, done: false })));
    const finishedBy = new Map<string, string[]>();
    for (const [ref, f] of Object.entries(h.finished)) {
      const t = byRef.get(ref);
      if (!t || !inWin(f.at) || !authorMatches(h.addedBy[ref], cls, input.me)) continue;
      finishedBy.set(t.change, [...(finishedBy.get(t.change) ?? []), ref]);
    }
    for (const [plan, refs] of [...finishedBy.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const mine = input.tasks.filter((t) => t.change === plan);
      const cleared = new Set<string>();
      for (const r of refs) for (const y of links.get(r) ?? []) cleared.add(y);
      const costed = recs.filter((r) => byRef.get(r.taskRef)?.change === plan && r.costUsd !== null && !r.costEstimated);
      const outcomes = [...new Set(refs.map((r) => byRef.get(r)?.outcome).filter((o): o is string => !!o))].sort();
      plans.push({
        plan,
        finished: refs.length,
        added: mine.filter((t) => h.added[t.ref] && inWin(h.added[t.ref]!)).length,
        open: mine.filter((t) => !t.done).length,
        cleared: cleared.size,
        costUsd: costed.length ? costed.reduce((s, r) => s + r.costUsd!, 0) : null,
        outcomes,
        noEffect: cleared.size === 0 && outcomes.length === 0,
      });
    }
  }

  return {
    window: { days: input.windowDays ?? null, from: from === null ? null : new Date(from).toISOString(), to: new Date(now).toISOString() },
    author: cls,
    historyRead: h !== null,
    all: flows.all,
    byKind: { agent: flows.agent, operator: flows.operator, owner: flows.owner },
    focus: {
      topHoursShare: top.value,
      topHoursRuns: top.runs,
      runsWithoutRank: top.withoutRank,
      bestFinishedShare: best.value,
      bestRuns: best.runs,
      passedOver,
      outcomeNamedShare: onr.value,
      finishedInWindow: onr.finished,
    },
    plans,
    noEffectPlans: plans.filter((p) => p.noEffect).map((p) => p.plan),
  };
}
