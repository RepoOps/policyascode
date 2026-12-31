import type { RunRecord } from './record.js';
import type { Suggestion } from './suggest.js';

// Workers pull from the list (PromptReports wp-201 30.8). The do-these-first rank already says what a task clears and how much its outcome
// is worth (plan/rank.ts). The dispatcher adds two things from the factory record: which repo the measures say is cheapest to clear a
// task in, and the open ways to raise output (suggest.ts). It reorders the list, never drops a task from it, and says why it took the one
// it took, so the reason lands in the factory record. A launch critical task still goes first.

export interface DispatchContext {
  /** The runs the cost figures come from. */
  records: readonly RunRecord[];
  /** The open ways to raise output. A suggestion that aims at a cost measure makes cost count for more. */
  suggestions: readonly Suggestion[];
}

export interface CostRead {
  /** Dollars the reported runs in the repo spent for each task they finished, or null when no run there can say yet. */
  usdPerTask: number | null;
  /** Runs the figure rests on. */
  runs: number;
}

const COST_MEASURES = new Set(['cost-per-task', 'cost-per-pull-request', 'cost-per-outcome']);
/** A repo with fewer reported runs than this is not told apart from the rest. */
export const MIN_COST_RUNS = 2;
/** The most a repo's cost can change the order, up or down. */
const FACTOR_LIMITS = { min: 0.25, max: 4 };

const costed = (r: RunRecord) => r.costUsd !== null && !r.costEstimated;

/** Dollars spent per finished task, over the runs that reported a cost: failed and stopped runs spend money too, so they count in the spend. Pure. */
export function costPerCleared(records: readonly RunRecord[]): CostRead {
  const rs = records.filter(costed);
  const finished = rs.filter((r) => r.outcome === 'merged' || r.outcome === 'open').length;
  if (rs.length < MIN_COST_RUNS || finished === 0) return { usdPerTask: null, runs: rs.length };
  return { usdPerTask: rs.reduce((s, r) => s + r.costUsd!, 0) / finished, runs: rs.length };
}

export interface RepoCost {
  repo: string;
  read: CostRead;
  /** The repo's cost over the cost of all runs: under 1 is cheaper than usual. 1 when either cannot be said. */
  factor: number;
}

/** How much a task in `repo` costs to clear against all repos. Pure. */
export function repoCost(ctx: Pick<DispatchContext, 'records'>, repo: string): RepoCost {
  const here = costPerCleared(ctx.records.filter((r) => r.repo === repo));
  const all = costPerCleared(ctx.records);
  if (here.usdPerTask === null || all.usdPerTask === null || all.usdPerTask === 0) return { repo, read: here, factor: 1 };
  return { repo, read: here, factor: Math.min(FACTOR_LIMITS.max, Math.max(FACTOR_LIMITS.min, here.usdPerTask / all.usdPerTask)) };
}

/** 2 when an open suggestion aims at a cost measure, else 1: how hard cost leans on the order. */
export function costLean(ctx: Pick<DispatchContext, 'suggestions'>): number {
  return ctx.suggestions.some((s) => COST_MEASURES.has(s.measure)) ? 2 : 1;
}

export interface Dispatched {
  ref: string;
  /** The rank score of the do-these-first list divided by the cost factor to the power of the lean. */
  adjusted: number;
  factor: number;
}

/** Words for the record: why the dispatcher took this task. Pure. */
export function whyChosen(args: { rank: number; frees: number; score: number; critical: boolean; repo: string; cost: RepoCost; lean: number; suggestionIds: readonly string[]; passed: number }): string {
  const parts = [`${args.critical ? 'launch critical, so first' : `place ${args.rank} of the do-these-first list`}; it clears ${1 + args.frees} task${args.frees === 0 ? '' : 's'}, score ${args.score.toFixed(2)}`];
  if (args.cost.read.usdPerTask === null) parts.push(`no cost figure for ${args.repo || 'this repo'} yet (${args.cost.read.runs} reported run${args.cost.read.runs === 1 ? '' : 's'}), so cost did not change the order`);
  else parts.push(`${args.repo || 'this repo'} costs $${args.cost.read.usdPerTask.toFixed(2)} a task to clear against ${args.cost.factor.toFixed(2)} of the usual, ${args.cost.factor < 1 ? 'cheaper' : args.cost.factor > 1 ? 'dearer' : 'level'}${args.lean > 1 ? ', and cost counts double while a suggestion aims at a cost measure' : ''}`);
  if (args.suggestionIds.length) parts.push(`open ways to raise output: ${args.suggestionIds.join(', ')}`);
  if (args.passed) parts.push(`${args.passed} higher ranked task${args.passed === 1 ? '' : 's'} passed over`);
  return parts.join('; ');
}

/**
 * Orders ranked rows for the dispatcher: launch critical first, then the score over the cost factor to the lean, then the do-these-first
 * order. With no cost figure anywhere the factor is 1 for every row and the order is the do-these-first order. Pure.
 */
export function dispatchOrder<T extends { ref: string; score: number; critical: boolean }>(rows: readonly T[], repoOf: (ref: string) => string, ctx: DispatchContext): T[] {
  const lean = costLean(ctx);
  const memo = new Map<string, RepoCost>();
  const factorOf = (ref: string) => {
    const repo = repoOf(ref);
    if (!memo.has(repo)) memo.set(repo, repoCost(ctx, repo));
    return memo.get(repo)!.factor;
  };
  const adjusted = (r: T) => r.score / factorOf(r.ref) ** lean;
  return rows.map((r, i) => ({ r, i })).sort((a, b) => Number(b.r.critical) - Number(a.r.critical) || adjusted(b.r) - adjusted(a.r) || a.i - b.i).map((x) => x.r);
}
