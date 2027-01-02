import type { ModelsSection } from '../route/models.js';
import { parseClassKey, providerOf } from '../route/route.js';
import type { Quality, QualityRow } from './quality.js';

/**
 * One strong model against several cheaper ones, for the same money (PromptReports wp-201 33.17). For each low risk task class, the
 * first model on the learner's ladder is set against the models below it. The money held equal is what the strong model spends for one
 * merged task, and each cheaper model is shown with the tasks it merges for that. Cost per merged task counts every run, merged or not,
 * so a model that fails often pays for it here.
 *
 * With too few runs on the strong model, or on every cheaper one, it says so and picks neither. It only reads the factory record and
 * changes no route: a change of model is the learner's, through the tuner's gate.
 */

export interface SameMoneyModel {
  model: string;
  runs: number;
  mergeUnchanged: number | null;
  firstTimeCheckPass: number | null;
  costPerMergedTask: number | null;
  creditsPerMergedTask: number | null;
  /** Tasks it merges for what the strong model spends on one. 0 when it merged none; null when not compared. */
  mergedForSameMoney: number | null;
  /** Enough runs with known figures to be compared. */
  compared: boolean;
  /** Merge unchanged and first time check pass are within the tolerance of the strong model. Null when not compared. */
  withinTolerance: boolean | null;
}

export interface SameMoney {
  class: string;
  /** What the costs are counted in. */
  unit: 'dollars' | 'credits';
  strong: SameMoneyModel;
  cheaper: SameMoneyModel[];
  /** The model picked, or null: neither. */
  pick: string | null;
  reason: string;
}

export interface SameMoneyInput {
  quality: Quality;
  models: ModelsSection;
  /** Percentage points of merge unchanged and first time check pass a cheaper model may give up. */
  tolerancePoints: number;
  vendor: string;
  providerFor?: ((model: string) => string | null) | undefined;
}

const count = (n: number): string => `${n} run${n === 1 ? '' : 's'}`;

export function compareSameMoney(i: SameMoneyInput): SameMoney[] {
  const { models: m, quality } = i;
  const thin = quality.thinBelow;
  const tol = i.tolerancePoints / 100;
  // the same rule as a route: the policy's providers, else the adapter's vendor, and any provider for an adapter that runs several
  const allowed = m.providers ?? (i.providerFor ? null : [i.vendor]);
  const ladder = [...new Set((m.learner?.ladder ?? []).map((x) => x.model))].filter((x) => !allowed || allowed.includes(providerOf(m, x, i.vendor, i.providerFor)));
  const [top, ...below] = ladder;
  // a ladder whose strongest model is of a provider not allowed has no strong model to set the others against
  if (!top || top !== m.learner?.ladder[0]?.model || below.length === 0) return [];

  const classes = [...new Set(quality.rows.map((r) => r.class))].filter((c) => parseClassKey(c)?.risk === 'low').sort();
  return classes.map((cls) => {
    const row = (model: string): QualityRow | undefined => quality.rows.find((r) => r.class === cls && r.model === model);
    const unit: SameMoney['unit'] = (row(top)?.costPerMergedTask ?? null) === null && (row(top)?.creditsPerMergedTask ?? null) !== null ? 'credits' : 'dollars';
    const price = (r: QualityRow): number | null => (unit === 'dollars' ? r.costPerMergedTask : r.creditsPerMergedTask);
    const money = (v: number): string => (unit === 'dollars' ? `$${v.toFixed(2)}` : `${Math.round(v)} Factory credits`);
    const enough = (r: QualityRow | undefined): r is QualityRow => r !== undefined && r.runs >= thin && (unit !== 'dollars' || r.costedRuns >= thin);
    /** Nothing merged in enough runs is a result, not a thin sample. */
    const priced = (r: QualityRow): boolean => r.merged === 0 || (r.mergeUnchanged !== null && price(r) !== null);

    const s = row(top);
    const budget = enough(s) && s.mergeUnchanged !== null ? price(s) : null;
    const entry = (model: string): SameMoneyModel => {
      const r = row(model);
      const compared = budget !== null && enough(r) && priced(r);
      const within = compared && r.mergeUnchanged !== null && r.mergeUnchanged >= s!.mergeUnchanged! - tol && (r.firstTimeCheckPass === null || s!.firstTimeCheckPass === null || r.firstTimeCheckPass >= s!.firstTimeCheckPass - tol);
      return {
        model,
        runs: r?.runs ?? 0,
        mergeUnchanged: r?.mergeUnchanged ?? null,
        firstTimeCheckPass: r?.firstTimeCheckPass ?? null,
        costPerMergedTask: r?.costPerMergedTask ?? null,
        creditsPerMergedTask: r?.creditsPerMergedTask ?? null,
        mergedForSameMoney: !compared ? null : r.merged === 0 ? 0 : budget / price(r)!,
        compared,
        withinTolerance: compared ? within : null,
      };
    };
    const strong: SameMoneyModel = { ...entry(top), compared: budget !== null, withinTolerance: budget === null ? null : true, mergedForSameMoney: budget === null ? null : 1 };
    const cheaper = below.map(entry);
    const done = (pick: string | null, reason: string): SameMoney => ({ class: cls, unit, strong, cheaper, pick, reason });

    if (budget === null) {
      const why = strong.runs < thin ? `has ${count(strong.runs)} of the ${thin} it needs` : 'has no known cost per merged task and merge result over enough runs';
      return done(null, `too few runs to compare: the strong model ${top} ${why}. Neither is picked`);
    }
    const judged = cheaper.filter((c) => c.compared);
    if (judged.length === 0) return done(null, `too few runs to compare: no cheaper model has ${thin} runs with a known cost and result. Neither is picked`);

    const better = judged.filter((c) => c.withinTolerance && c.mergedForSameMoney! > 1).sort((a, b) => b.mergedForSameMoney! - a.mergedForSameMoney! || a.model.localeCompare(b.model));
    const untested = cheaper.filter((c) => !c.compared).map((c) => `${c.model} (${count(c.runs)})`);
    const rest = untested.length ? `. Not compared, too few runs or figures: ${untested.join(', ')}` : '';
    const win = better[0];
    if (win) return done(win.model, `for the ${money(budget)} ${top} spends on one merged task, ${win.model} merges ${win.mergedForSameMoney!.toFixed(1)}, within ${i.tolerancePoints} points on quality${rest}`);
    return done(top, `no cheaper model compared is both within ${i.tolerancePoints} points on quality and cheaper per merged task than ${top} (${money(budget)})${rest}`);
  });
}
