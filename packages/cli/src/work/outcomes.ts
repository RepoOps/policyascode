import type { OutcomeKind, PlanTask } from '../plan/tasks.js';
import type { RunRecord } from './record.js';

// Outcomes, not only tasks. A task line may name the outcome it serves, "(outcome: name)" for software work or
// "(knowledge outcome: name)" for a doc, a decision record or a research note. The factory record carries that name on every run, so the
// cost of the runs behind one outcome adds up the same way for the software factory and the knowledge factory.

export interface OutcomeCost {
  outcome: string;
  kind: OutcomeKind;
  /** Dollars the assistant reported across the runs behind it. null when no run reported a cost. */
  costUsd: number | null;
  /** Runs behind it, and how many of them reported a cost. */
  runs: number;
  costedRuns: number;
  /** The tasks that name it, and how many of those are done. */
  tasks: string[];
  tasksDone: number;
  /** A task naming it has finished: the outcome has moved. */
  reached: boolean;
}

export interface OutcomeReport {
  outcomes: OutcomeCost[];
  /** Mean dollars per outcome that has a reported cost, for each kind. null when none has. */
  perKind: Record<OutcomeKind, { outcomes: number; costUsd: number | null; meanUsd: number | null }>;
  /** Runs on tasks that name no outcome: left out, and counted. */
  runsWithoutOutcome: number;
}

/** The cost of each outcome the plan or the record names, joined on the outcome name. A run is joined by its own outcomeRef, or by its task's line when the record has none. Pure. */
export function outcomeCosts(records: readonly RunRecord[], tasks: readonly PlanTask[]): OutcomeReport {
  const byRef = new Map(tasks.map((t) => [t.ref, t]));
  const rows = new Map<string, OutcomeCost>();
  const row = (name: string, kind: OutcomeKind): OutcomeCost => {
    let r = rows.get(name);
    if (!r) rows.set(name, (r = { outcome: name, kind, costUsd: null, runs: 0, costedRuns: 0, tasks: [], tasksDone: 0, reached: false }));
    return r;
  };
  for (const t of tasks) {
    if (!t.outcome) continue;
    const r = row(t.outcome, t.outcomeKind ?? 'software');
    r.tasks.push(t.ref);
    if (t.done) {
      r.tasksDone++;
      r.reached = true;
    }
  }
  let without = 0;
  for (const rec of records) {
    const t = byRef.get(rec.taskRef);
    const name = rec.outcomeRef ?? t?.outcome ?? null;
    if (!name) {
      without++;
      continue;
    }
    const r = row(name, rec.outcomeKind ?? t?.outcomeKind ?? 'software');
    r.runs++;
    if (rec.costUsd !== null && !rec.costEstimated) {
      r.costedRuns++;
      r.costUsd = (r.costUsd ?? 0) + rec.costUsd;
    }
  }
  const outcomes = [...rows.values()].sort((a, b) => a.outcome.localeCompare(b.outcome));
  const per = (kind: OutcomeKind) => {
    const costed = outcomes.filter((o) => o.kind === kind && o.costUsd !== null);
    const total = costed.reduce((s, o) => s + o.costUsd!, 0);
    return { outcomes: costed.length, costUsd: costed.length ? total : null, meanUsd: costed.length ? total / costed.length : null };
  };
  return { outcomes, perKind: { software: per('software'), knowledge: per('knowledge') }, runsWithoutOutcome: without };
}
