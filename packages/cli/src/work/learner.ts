import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_THIN_BELOW, DEFAULT_TOLERANCE_POINTS, type ModelsSection } from '../route/models.js';
import { parseClassKey, tableChoice } from '../route/route.js';
import { computeQuality, type QualityRow } from './quality.js';
import type { RunRecord } from './record.js';
import { compareSameMoney, type SameMoney } from './same-money.js';
import { ROUTE_SETTING, reviewTunerChange, type FactorySettings, type TunerDecision } from './section.js';

/**
 * The model learner (PromptReports wp-201 33.7). For each task class it picks the cheapest model whose quality is within the owner's
 * tolerance of the best, and sends a small share of low risk tasks to the next cheaper model on its ladder to find out how it does (the
 * exploring is in route.ts). It is a setting of the tuner: it only suggests while the tuner is on `suggest`, applies only inside the bounds
 * the tuner gate allows when it is on `apply`, and reverts a change that made a measure worse.
 *
 * It reads the factory record and nothing else. It changes nothing it was not allowed to: the floor model, the cost ceilings and the
 * allowed providers are protected settings the gate refuses, a high risk class always keeps the floor, and a model the policy does not name
 * is refused. An applied change is not written into POLICY.md, which a person owns; it is kept in `openspec/factory/learner.json` as an
 * override that `work` reads and that this module can take back.
 *
 * Quality is measured the way `work quality` measures it, on merge unchanged, first time check pass and cost per merged task, and a thin
 * sample is never acted on.
 */

export const LEARNER_SCHEMA = 'policyascode-learner/v1';
export const LEARNER_PATH = join('openspec', 'factory', 'learner.json');

export interface Snapshot {
  model: string;
  runs: number;
  mergeUnchanged: number | null;
  firstTimeCheckPass: number | null;
  costPerMergedTask: number | null;
  creditsPerMergedTask?: number | null;
}

export interface AppliedChange {
  class: string;
  from: string;
  to: string;
  appliedAt: string;
  /** How the model it replaced was doing when the change was made. */
  before: Snapshot;
}

export interface LearnerState {
  schema: typeof LEARNER_SCHEMA;
  /** The class key to the model the learner moved it to. */
  overrides: Record<string, AppliedChange>;
  /** Changes that were reverted, kept so a class is not moved again to the model that did worse. */
  reverted: (AppliedChange & { revertedAt: string; why: string })[];
  /** Changes the gate refused, each a proposal for a person. */
  proposals: { class: string; to: string; reason: string; at: string }[];
}

export const emptyState = (): LearnerState => ({ schema: LEARNER_SCHEMA, overrides: {}, reverted: [], proposals: [] });

export function readState(root: string): LearnerState {
  const path = join(root, LEARNER_PATH);
  if (!existsSync(path)) return emptyState();
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<LearnerState>;
    return v && v.schema === LEARNER_SCHEMA ? { ...emptyState(), ...v, schema: LEARNER_SCHEMA } : emptyState();
  } catch {
    return emptyState();
  }
}

export function writeState(root: string, s: LearnerState): void {
  const path = join(root, LEARNER_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(s, null, 2)}\n`);
}

/** The overrides `work` applies: class key to model. */
export const overridesOf = (s: LearnerState): Record<string, string> => Object.fromEntries(Object.entries(s.overrides).map(([k, v]) => [k, v.to]));

export type Verdict = 'keep' | 'switch' | 'revert' | 'refused' | 'hold' | 'kept' | 'reverted' | 'pending';

export interface ClassReport {
  class: string;
  /** The model the class uses now: the learner's override, else the table's. */
  current: string | null;
  verdict: Verdict;
  to?: string;
  reason: string;
  decision?: TunerDecision;
}

export interface LearnerReport {
  mode: FactorySettings['tuner'];
  tolerancePoints: number;
  classes: ClassReport[];
  /** For each low risk class, the strongest ladder model against the cheaper ones for the same money. It changes nothing. */
  sameMoney: SameMoney[];
  /** Overrides added or removed by this run (only when the tuner is on apply). */
  changed: boolean;
}

const snap = (r: QualityRow): Snapshot => ({ model: r.model, runs: r.runs, mergeUnchanged: r.mergeUnchanged, firstTimeCheckPass: r.firstTimeCheckPass, costPerMergedTask: r.costPerMergedTask, creditsPerMergedTask: r.creditsPerMergedTask });
const pts = (v: number | null): string => (v === null ? 'no data' : `${(v * 100).toFixed(0)}%`);

/** Whether a measure got worse by more than the tolerance (a rate) or at all (cost). null measures are not compared. */
function worse(before: Snapshot, now: QualityRow, tol: number): string | null {
  if (before.mergeUnchanged !== null && now.mergeUnchanged !== null && now.mergeUnchanged < before.mergeUnchanged - tol) return `merge unchanged fell from ${pts(before.mergeUnchanged)} to ${pts(now.mergeUnchanged)}`;
  if (before.firstTimeCheckPass !== null && now.firstTimeCheckPass !== null && now.firstTimeCheckPass < before.firstTimeCheckPass - tol) return `first time check pass fell from ${pts(before.firstTimeCheckPass)} to ${pts(now.firstTimeCheckPass)}`;
  if (before.costPerMergedTask !== null && now.costPerMergedTask !== null) {
    if (now.costPerMergedTask > before.costPerMergedTask) return `cost per merged task rose from $${before.costPerMergedTask.toFixed(2)} to $${now.costPerMergedTask.toFixed(2)}`;
  } else if (typeof before.creditsPerMergedTask === 'number' && now.creditsPerMergedTask !== null && now.creditsPerMergedTask > before.creditsPerMergedTask) {
    return `Factory credits per merged task rose from ${Math.round(before.creditsPerMergedTask)} to ${Math.round(now.creditsPerMergedTask)}`;
  }
  return null;
}

export interface LearnInput {
  records: readonly RunRecord[];
  models: ModelsSection;
  factory: FactorySettings;
  state: LearnerState;
  vendor: string;
  /** For an assistant that runs models of several providers. */
  providerFor?: ((model: string) => string | null) | undefined;
  nowMs: number;
}

/**
 * Reads the record and says, for each class, whether to keep its model, switch to a cheaper one, revert an earlier switch or leave it. Every
 * change goes through `reviewTunerChange`; the returned state has the changes that mode `apply` allowed, and the proposals the gate refused.
 */
export function learn(i: LearnInput): { report: LearnerReport; state: LearnerState } {
  const { models: m, factory: f } = i;
  const tol = (m.learner?.tolerance_points ?? DEFAULT_TOLERANCE_POINTS) / 100;
  const thin = m.thin_below ?? DEFAULT_THIN_BELOW;
  const state: LearnerState = { ...i.state, overrides: { ...i.state.overrides }, reverted: [...i.state.reverted], proposals: [...i.state.proposals] };
  const at = new Date(i.nowMs).toISOString();
  const quality = computeQuality(i.records, { thinBelow: thin });
  const classes = [...new Set(quality.rows.map((r) => r.class).filter((c) => c !== 'unclassified' && parseClassKey(c)))].sort();
  const out: ClassReport[] = [];
  let changed = false;

  const gate = (cls: string, from: string | null, to: string) => reviewTunerChange({ setting: `${ROUTE_SETTING}${cls}`, ...(from ? { from } : {}), to }, f, { models: m, vendor: i.vendor, providerFor: i.providerFor });

  for (const cls of classes) {
    const c = parseClassKey(cls)!;
    const rows = quality.rows.filter((r) => r.class === cls);
    const table = tableChoice(m, c).pick?.model ?? null;
    const applied = state.overrides[cls];
    const current = applied?.to ?? table;

    // 1. a change already made: keep it or take it back
    if (applied) {
      const since = i.records.filter((r) => Date.parse(r.endedAt) >= Date.parse(applied.appliedAt));
      const now = computeQuality(since, { thinBelow: thin }).rows.find((r) => r.class === cls && r.model === applied.to);
      if (!now || now.thin) {
        out.push({ class: cls, current, verdict: 'pending', reason: `${applied.to} has ${now?.runs ?? 0} run${now?.runs === 1 ? '' : 's'} since the change, under the ${thin} it needs to be judged` });
        continue;
      }
      const bad = worse(applied.before, now, tol);
      if (bad) {
        const d = gate(cls, applied.to, applied.from);
        out.push({ class: cls, current, verdict: 'revert', to: applied.from, reason: `${bad} after the move to ${applied.to}`, decision: d });
        if (d.action === 'apply') {
          delete state.overrides[cls];
          state.reverted.push({ ...applied, revertedAt: at, why: bad });
          changed = true;
        }
        continue;
      }
      out.push({ class: cls, current, verdict: 'kept', reason: `${applied.to} is within ${(tol * 100).toFixed(0)} points of ${applied.from} on merge unchanged and first time check pass, and costs no more per merged task, over ${now.runs} runs` });
      continue;
    }

    // 2. a class that has not been moved: look for a cheaper model within the tolerance of the best
    const judged = rows.filter((r) => !r.thin && r.mergeUnchanged !== null);
    if (judged.length < 2) {
      out.push({ class: cls, current, verdict: 'hold', reason: judged.length === 0 ? `no model has ${thin} runs with a known result yet` : 'only one model has enough runs to compare' });
      continue;
    }
    const best = Math.max(...judged.map((r) => r.mergeUnchanged!));
    // dollars when the runs have them; else Factory credits, which is all Droid reports
    const inBest = judged.filter((r) => r.mergeUnchanged! >= best - tol);
    const unit = inBest.some((r) => r.costPerMergedTask !== null) ? 'dollars' : 'credits';
    const price = (r: QualityRow): number | null => (unit === 'dollars' ? r.costPerMergedTask : r.creditsPerMergedTask);
    const near = inBest.filter((r) => price(r) !== null);
    const cheapest = [...near].sort((a, b) => price(a)! - price(b)! || a.model.localeCompare(b.model))[0];
    if (!cheapest || cheapest.model === current) {
      out.push({ class: cls, current, verdict: 'keep', reason: cheapest ? `${current} is already the cheapest model within ${(tol * 100).toFixed(0)} points of the best (${pts(best)} merge unchanged)` : 'no model within the tolerance has a known cost per merged task' });
      continue;
    }
    const wasRevertedTo = state.reverted.some((r) => r.class === cls && r.to === cheapest.model);
    if (wasRevertedTo) {
      out.push({ class: cls, current, verdict: 'hold', reason: `${cheapest.model} was tried and taken back; it is not tried again until a person clears learner.json` });
      continue;
    }
    const d = gate(cls, current, cheapest.model);
    const why = `${cheapest.model} merges unchanged ${pts(cheapest.mergeUnchanged)} against the best ${pts(best)} and costs ${unit === 'dollars' ? `$${cheapest.costPerMergedTask!.toFixed(2)}` : `${Math.round(cheapest.creditsPerMergedTask!)} Factory credits`} per merged task`;
    if (d.action === 'refused') {
      out.push({ class: cls, current, verdict: 'refused', to: cheapest.model, reason: d.reason, decision: d });
      if (d.proposal) state.proposals.push({ class: cls, to: cheapest.model, reason: d.reason, at });
      continue;
    }
    out.push({ class: cls, current, verdict: 'switch', to: cheapest.model, reason: why, decision: d });
    if (d.action === 'apply') {
      const from = rows.find((r) => r.model === current);
      state.overrides[cls] = { class: cls, from: current ?? '', to: cheapest.model, appliedAt: at, before: from ? snap(from) : { model: current ?? '', runs: 0, mergeUnchanged: best, firstTimeCheckPass: null, costPerMergedTask: null } };
      changed = true;
    }
  }
  const sameMoney = compareSameMoney({ quality, models: m, tolerancePoints: tol * 100, vendor: i.vendor, providerFor: i.providerFor });
  return { report: { mode: f.tuner, tolerancePoints: tol * 100, classes: out, sameMoney, changed }, state };
}
