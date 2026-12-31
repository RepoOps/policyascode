import { HARD_LIMITS, protectedReason, TUNABLE } from './limits.js';
import { computeMeasures, type MeasureOptions, type Measures, type MeasureValue } from './measures.js';
import type { RunRecord } from './record.js';
import type { FactorySettings, Range, WorkSettings } from './section.js';

// The ways to raise output, as data. Each suggestion names the measure it moves, the setting it would change in POLICY.md, the size of
// the change, the bound it must stay inside and how it is judged (PromptReports wp-201 30.9). The dispatcher leans on the open ones
// (dispatch.ts) and the tuner picks among them (tuner.ts). A suggestion only describes a change: nothing here writes a file, and the
// bound it carries is the factory section's range or, for a setting a person owns, the reason the tuner may not touch it.

export const SUGGESTIONS_SCHEMA = 'policyascode-suggestions/v1';

/** Runs in the window before a suggestion is made at all, and the runs a judgment needs after a change. */
export const MIN_RUNS = 3;

/** The share of runs that stopped at the budget, or failed, that makes a suggestion worth making. */
const STOPPED_SHARE = 0.25;
const FAILED_SHARE = 0.4;
/** Hours a task waits on the pull request cap before fewer workers or a higher cap is suggested. */
const CAP_WAIT_HOURS = 2;
const PASS_HIGH = 0.6;
const PASS_LOW = 0.4;
const REVIEW_WAIT_HOURS = 24;

export interface Judge {
  /** The measure compared before and after. */
  measure: string;
  /** Which way the measure should go. */
  direction: 'rise' | 'fall';
  /** improve: it must move in `direction` by at least `minShift`. hold: it must not move against `direction` by more than `minShift`. */
  kind: 'improve' | 'hold';
  /** A relative change: 0.05 is 5 percent of the value before. */
  minShift: number;
  /** Days of runs the judgment reads after the change. */
  windowDays: number;
  /** Fewest runs after the change that the measure must rest on. */
  minRuns: number;
  /** In plain words. */
  rule: string;
}

export interface Move {
  setting: string;
  from: number;
  to: number;
}

export interface Bound {
  /** Where the bound comes from: a range in the factory section, or the person who owns the setting. */
  source: string;
  min?: number;
  max?: number;
  /** Set when the setting is one the tuner can never change; the suggestion is then a proposal for a person. */
  person?: { id: string; why: string };
}

export interface Suggestion {
  id: string;
  /** The measure the change is meant to move. */
  measure: string;
  /** The setting it would change in POLICY.md, as a dotted path. */
  setting: string;
  /** The size of the change to that setting. */
  change: { from: number; to: number; delta: number };
  /** The bound the change must stay inside. */
  bound: Bound;
  /** How it is judged. */
  judge: Judge;
  /** Further settings that must move with it (more workers need a larger batch to start). Each one goes through the same gate. */
  also: (Move & { bound: Bound })[];
  /** The share of the measure the change is expected to move, from the record. Used only to order suggestions. */
  expectedGain: number;
  because: string;
}

export interface SuggestInput {
  records: readonly RunRecord[];
  work: WorkSettings;
  factory: FactorySettings;
  /** Days of runs to read. Default: the factory section's window_days. */
  windowDays?: number;
  now?: number;
  /** Passed to the measures, for the one that reads the plan. */
  plan?: MeasureOptions['plan'];
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const mval = (m: Measures, id: string): MeasureValue => m.values.find((x) => x.id === id) ?? { id, value: null, n: 0 };

const rangeOf = (setting: string, f: FactorySettings): Range | null => (setting === 'work.workers' ? f.workers : setting === 'work.budget_minutes' ? f.budgetMinutes : setting === 'work.batch_size' ? f.batchSize : null);

/** The bound a setting carries: the factory range, or the person who owns it. Pure. */
export function boundOf(setting: string, f: FactorySettings): Bound {
  const prot = protectedReason(setting);
  if (prot) return { source: 'owned by a person', person: prot };
  const r = rangeOf(setting, f);
  if (!(TUNABLE as readonly string[]).includes(setting) || !r) return { source: 'not a setting the tuner may change', person: { id: 'not-tunable', why: `the tuner may change ${TUNABLE.join(', ')}` } };
  return { source: `factory.${setting.replace('work.', '')}`, min: r.min, max: r.max };
}

const move = (setting: string, from: number, to: number, f: FactorySettings) => ({ setting, from, to, bound: boundOf(setting, f) });

/** The ways to raise output that the factory record supports right now, largest expected gain first. Pure. */
export function suggest(input: SuggestInput): Suggestion[] {
  const { work: w, factory: f } = input;
  const windowDays = input.windowDays ?? f.windowDays;
  const now = input.now ?? Date.now();
  const measures = computeMeasures(input.records, { windowDays, now, ...(input.plan ? { plan: input.plan } : {}) });
  const runs = input.records.filter((r) => Date.parse(r.endedAt) >= now - windowDays * 86_400_000);
  if (runs.length < MIN_RUNS) return [];
  const n = runs.length;
  const stopped = runs.filter((r) => r.outcome === 'stopped-at-budget').length / n;
  const failed = runs.filter((r) => r.outcome === 'failed').length / n;
  const capWait = mval(measures, 'hours-waiting-on-cap').value;
  const reviewWait = mval(measures, 'hours-waiting-on-review').value;
  const pass = mval(measures, 'first-time-check-pass-rate').value;
  const out: Suggestion[] = [];
  const judge = (measure: string, direction: Judge['direction'], kind: Judge['kind'], minShift: number, rule: string): Judge => ({ measure, direction, kind, minShift, windowDays, minRuns: MIN_RUNS, rule });
  const add = (s: Omit<Suggestion, 'change' | 'bound' | 'setting' | 'also'> & { primary: Move & { bound: Bound }; rest: (Move & { bound: Bound })[] }) => {
    const { primary, rest, ...base } = s;
    out.push({ ...base, setting: primary.setting, change: { from: primary.from, to: primary.to, delta: primary.to - primary.from }, bound: primary.bound, also: rest });
  };

  // how many workers a run starts: the lesser of workers and batch size
  const p = Math.min(w.workers, w.batchSize);
  const settle = (target: number): (Move & { bound: Bound })[] => {
    const moves: (Move & { bound: Bound })[] = [];
    if (w.workers !== target) moves.push(move('work.workers', w.workers, target, f));
    if (w.batchSize !== target) moves.push(move('work.batch_size', w.batchSize, target, f));
    return moves;
  };

  // more workers at once, when nothing holds them back and what they open passes its checks
  if (p < HARD_LIMITS.maxWorkers && (capWait === null || capWait < 1) && pass !== null && pass >= PASS_HIGH && (reviewWait === null || reviewWait < REVIEW_WAIT_HOURS)) {
    const moves = settle(p + 1);
    const [primary, ...rest] = moves;
    if (primary) {
      add({
        id: 'raise-parallelism', measure: 'tasks-per-worker-hour', judge: judge('tasks-per-worker-hour', 'rise', 'hold', 0.1, 'kept when tasks finished per worker hour does not fall by more than 10 percent, so the extra worker adds output'),
        expectedGain: (1 / p) * pass, primary, rest,
        because: `${p} worker${p === 1 ? '' : 's'} start at once, ${pct(pass)} of pull requests pass their checks the first time and tasks wait ${capWait === null ? 'no measured time' : `${capWait.toFixed(1)} hours`} on the pull request cap, so one more worker is likely to add output`,
      });
    }
  }
  // fewer workers when they wait on the cap or their pull requests fail checks
  if (p > 1 && ((capWait !== null && capWait >= CAP_WAIT_HOURS) || (pass !== null && pass < PASS_LOW))) {
    const onCap = capWait !== null && capWait >= CAP_WAIT_HOURS;
    const target = p - 1;
    const moves: (Move & { bound: Bound })[] = [];
    if (w.workers > target) moves.push(move('work.workers', w.workers, target, f));
    if (w.batchSize > target) moves.push(move('work.batch_size', w.batchSize, target, f));
    const [primary, ...rest] = moves;
    if (primary) {
      add({
        id: onCap ? 'lower-parallelism-cap' : 'lower-parallelism-checks', measure: onCap ? 'hours-waiting-on-cap' : 'first-time-check-pass-rate',
        judge: onCap ? judge('hours-waiting-on-cap', 'fall', 'improve', 0.1, 'kept when the hours a task waits on the pull request cap fall by at least 10 percent') : judge('first-time-check-pass-rate', 'rise', 'improve', 0.1, 'kept when the first time check pass rate rises by at least 10 percent'),
        expectedGain: onCap ? Math.min(0.5, (capWait ?? 0) / (capWait! + 8)) : Math.min(0.5, PASS_LOW - (pass ?? 0) + 0.1), primary, rest,
        because: onCap ? `tasks wait ${capWait!.toFixed(1)} hours on the pull request cap, so fewer workers at once waste less of it` : `only ${pct(pass ?? 0)} of pull requests pass their checks the first time, so fewer workers at once leave more care for each`,
      });
    }
  }
  // a longer budget when runs run out of time
  if (stopped >= STOPPED_SHARE && w.budgetMinutes < HARD_LIMITS.budgetMinutes.max) {
    const to = Math.min(HARD_LIMITS.budgetMinutes.max, w.budgetMinutes + 10);
    add({
      id: 'raise-budget', measure: 'tasks-per-worker-hour', judge: judge('tasks-per-worker-hour', 'rise', 'improve', 0.05, 'kept when tasks finished per worker hour rises by at least 5 percent'),
      expectedGain: stopped * 0.5, primary: move('work.budget_minutes', w.budgetMinutes, to, f), rest: [],
      because: `${pct(stopped)} of runs stopped at the ${w.budgetMinutes} minute budget before they finished, so a little more time may turn them into pull requests`,
    });
  }
  // a shorter budget when many runs fail and burn it
  if (failed >= FAILED_SHARE && w.budgetMinutes > HARD_LIMITS.budgetMinutes.min) {
    const to = Math.max(HARD_LIMITS.budgetMinutes.min, w.budgetMinutes - 10);
    add({
      id: 'lower-budget', measure: 'cost-per-task', judge: judge('cost-per-task', 'fall', 'improve', 0.05, 'kept when the cost of a finished task falls by at least 5 percent'),
      expectedGain: failed * 0.25, primary: move('work.budget_minutes', w.budgetMinutes, to, f), rest: [],
      because: `${pct(failed)} of runs failed, and each one spends the whole budget, so a shorter budget spends less on the ones that fail`,
    });
  }
  // a higher pull request cap helps when tasks wait on it, but the cap is a limit of the package, so this is only ever a proposal for a person
  if (capWait !== null && capWait >= CAP_WAIT_HOURS && w.prCap < HARD_LIMITS.prCap) {
    add({
      id: 'raise-pr-cap', measure: 'hours-waiting-on-cap', judge: judge('hours-waiting-on-cap', 'fall', 'improve', 0.1, 'kept when the hours a task waits on the pull request cap fall by at least 10 percent'),
      expectedGain: Math.min(0.5, capWait / (capWait + 8)) + 0.01, primary: move('work.pr_cap', w.prCap, w.prCap + 1, f), rest: [],
      because: `tasks wait ${capWait.toFixed(1)} hours on the pull request cap of ${w.prCap}; only a person may raise it`,
    });
  }
  // one suggestion for each change: the larger gain wins
  const best = new Map<string, Suggestion>();
  for (const s of out) {
    const key = `${s.setting}>${s.change.to}`;
    const have = best.get(key);
    if (!have || s.expectedGain > have.expectedGain) best.set(key, s);
  }
  return [...best.values()].sort((a, b) => b.expectedGain - a.expectedGain || a.id.localeCompare(b.id));
}

/** What a change did to its measure, in the words of its judge. Pure. */
export function judgeChange(j: Judge, before: Pick<MeasureValue, 'value' | 'n'> | null, after: Pick<MeasureValue, 'value' | 'n'> | null): { verdict: 'keep' | 'revert'; note: string } {
  if (!after || after.value === null || after.n < j.minRuns) return { verdict: 'revert', note: `only ${after?.n ?? 0} runs after the change, and the judgment needs ${j.minRuns}, so it is not shown to help` };
  if (!before || before.value === null) return { verdict: 'revert', note: 'there is no figure from before the change to compare with, so it is not shown to help' };
  const diff = after.value - before.value;
  const rel = before.value === 0 ? (diff === 0 ? 0 : diff > 0 ? Infinity : -Infinity) : diff / Math.abs(before.value);
  const shown = (v: number) => (Math.abs(v) === Infinity ? 'a change from zero' : `${(v * 100).toFixed(1)}%`);
  const moved = `${j.measure} went from ${before.value.toFixed(3)} to ${after.value.toFixed(3)} (${shown(rel)})`;
  const sign = j.direction === 'rise' ? 1 : -1;
  const along = rel * sign;
  if (j.kind === 'improve') return along >= j.minShift ? { verdict: 'keep', note: `${moved}, at least ${(j.minShift * 100).toFixed(0)}% the right way` } : { verdict: 'revert', note: `${moved}, short of the ${(j.minShift * 100).toFixed(0)}% the right way that the change had to show` };
  return along >= -j.minShift ? { verdict: 'keep', note: `${moved}, not worse by more than ${(j.minShift * 100).toFixed(0)}%` } : { verdict: 'revert', note: `${moved}, worse by more than the ${(j.minShift * 100).toFixed(0)}% allowed` };
}
