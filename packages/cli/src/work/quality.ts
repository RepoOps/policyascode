import { DEFAULT_THIN_BELOW } from '../route/models.js';
import type { RunRecord } from './record.js';

/**
 * Quality per class and model, from the factory record and nothing else. Each row is one task class (kind/size/risk/repo) run on one model,
 * with the number of runs it rests on beside each figure, and a row with too few runs marked thin. A figure with nothing to rest on is null,
 * never zero. A run with no recorded route is in the class "unclassified"; one with no model is on "unknown".
 */

export interface QualityRow {
  class: string;
  model: string;
  runs: number;
  /** Runs whose pull request merged. */
  merged: number;
  /** Of the merged runs with rework known: the share that merged with no review asking for changes. */
  mergeUnchanged: number | null;
  mergeUnchangedN: number;
  /** Of the runs with a pull request and first checks known: the share where no check failed first. */
  firstTimeCheckPass: number | null;
  firstTimeCheckPassN: number;
  /** Of the merged runs with rework known: the share that needed at least one round of changes after review. */
  reworkAfterReview: number | null;
  reworkAfterReviewN: number;
  /** All the dollars spent on the class and model, including runs that did not merge, divided by the tasks that merged. Null when none merged or no run had a cost. */
  costPerMergedTask: number | null;
  /** The same in Factory credits, over the runs that reported them. Null when none merged or no run did. */
  creditsPerMergedTask: number | null;
  /** Runs whose cost is counted. */
  costedRuns: number;
  /** Counted costs that were estimated from a price table, not reported by the assistant. */
  estimatedCostRuns: number;
  /** Fewer runs than the thin limit: read the figures as a guess. */
  thin: boolean;
}

export interface Quality {
  windowDays: number | null;
  thinBelow: number;
  runs: number;
  rows: QualityRow[];
}

export interface QualityOptions {
  now?: number;
  windowDays?: number;
  thinBelow?: number;
}

const rate = (hit: number, of: number): number | null => (of > 0 ? hit / of : null);

export function computeQuality(records: readonly RunRecord[], o: QualityOptions = {}): Quality {
  const thinBelow = o.thinBelow ?? DEFAULT_THIN_BELOW;
  const cutoff = o.windowDays !== undefined && o.now !== undefined ? o.now - o.windowDays * 86_400_000 : null;
  const inWindow = records.filter((r) => cutoff === null || Date.parse(r.endedAt) >= cutoff);
  const groups = new Map<string, { cls: string; model: string; runs: RunRecord[] }>();
  for (const r of inWindow) {
    const cls = r.route?.class ?? 'unclassified';
    const model = r.model ?? r.route?.model ?? 'unknown';
    const key = `${cls}\u0000${model}`;
    const g = groups.get(key) ?? { cls, model, runs: [] };
    g.runs.push(r);
    groups.set(key, g);
  }
  const rows: QualityRow[] = [];
  for (const g of groups.values()) {
    const merged = g.runs.filter((r) => r.outcome === 'merged');
    const reworkKnown = merged.filter((r) => r.reworkRounds !== null);
    const checked = g.runs.filter((r) => r.pullRequest && r.checksFailedFirst !== null);
    const costed = g.runs.filter((r) => r.costUsd !== null);
    const credited = g.runs.filter((r) => r.factoryCredits !== undefined);
    const mergedTasks = new Set(merged.map((r) => r.taskRef)).size;
    rows.push({
      class: g.cls,
      model: g.model,
      runs: g.runs.length,
      merged: merged.length,
      mergeUnchanged: rate(reworkKnown.filter((r) => r.reworkRounds === 0).length, reworkKnown.length),
      mergeUnchangedN: reworkKnown.length,
      firstTimeCheckPass: rate(checked.filter((r) => r.checksFailedFirst!.length === 0).length, checked.length),
      firstTimeCheckPassN: checked.length,
      reworkAfterReview: rate(reworkKnown.filter((r) => r.reworkRounds! > 0).length, reworkKnown.length),
      reworkAfterReviewN: reworkKnown.length,
      costPerMergedTask: mergedTasks > 0 && costed.length > 0 ? costed.reduce((s, r) => s + r.costUsd!, 0) / mergedTasks : null,
      creditsPerMergedTask: mergedTasks > 0 && credited.length > 0 ? credited.reduce((s, r) => s + r.factoryCredits!, 0) / mergedTasks : null,
      costedRuns: costed.length,
      estimatedCostRuns: costed.filter((r) => r.costEstimated).length,
      thin: g.runs.length < thinBelow,
    });
  }
  rows.sort((a, b) => a.class.localeCompare(b.class) || a.model.localeCompare(b.model));
  return { windowDays: o.windowDays ?? null, thinBelow, runs: inWindow.length, rows };
}
