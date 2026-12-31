import { priority } from '../plan/rank.js';
import type { PlanTask } from '../plan/tasks.js';
import { costLean, dispatchOrder, repoCost, whyChosen, type DispatchContext } from './dispatch.js';
import { HARD_LIMITS } from './limits.js';
import type { ValueFile } from './value.js';

// Which tasks a worker may take alone. The rule is the owner's of 2026-12-30 (PromptReports wp-201 28.1): a task a worker takes alone is
//   - ready (nothing written holds it back),
//   - in one repo that has green tests on its main branch,
//   - free of any secret, credential, token, key, grant, approval, publish, switch, migration, deploy, production or billing step,
//   - given a "done when" it can check,
//   - and not waiting on an owner's approval of a mockup.
// Everything else a worker leaves for a person. The words are a first pass: a task can name none of them and still be risky, so a
// person reads the plan the run prints before `--go`.

export const RISKY = /\b(secrets?|credentials?|tokens?|api keys?|keys?|grants?|approvals?|publish(?:es|ed|ing)?|switch(?:es)?|migrat\w+|deploy\w*|production|prod|billing|stripe|payments?|delete|drop|revoke|rotate|passkeys?|dns|domains?|signing|ledger|workers?|dispatcher|trial)\b/i;
const OWNER_GATE = /\bowner (?:approves|approval|decides|says|signs)\b/i;
const DONE_WHEN = /\bdone when\b/i;
/** Where a dated note starts: what follows says what happened, not what the task is. */
const NOTE = /\s\((?:Note|Done|Evidence|Re-checked|Checked|Partly|\d{4}-\d{2}-\d{2})/;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The package's risky words with the words a POLICY.md work section adds. A file adds to the list and cannot take one away. */
export function riskyWith(extra: readonly string[] = []): RegExp {
  const words = extra.map((w) => w.trim()).filter(Boolean);
  if (!words.length) return RISKY;
  const key = words.join('\u0000');
  const hit = riskyCache.get(key);
  if (hit) return hit;
  const re = new RegExp(`\\b(${[RISKY.source.replace(/^\\b\(/, '').replace(/\)\\b$/, ''), ...words.map(escapeRe)].join('|')})\\b`, 'i');
  riskyCache.set(key, re);
  return re;
}
const riskyCache = new Map<string, RegExp>();

/** Why a task is not safe to take alone, or null when it is. Pure. `extraRisky` is the work section's risky_words. */
export function unsafeReason(t: PlanTask, extraRisky: readonly string[] = []): string | null {
  const head = t.text.split(NOTE)[0] ?? t.text;
  const risky = riskyWith(extraRisky).exec(head);
  if (risky) return `names "${risky[1]?.toLowerCase()}"`;
  if (OWNER_GATE.test(head)) return 'waits on an owner decision';
  if (!DONE_WHEN.test(t.text)) return 'has no done-when to check';
  return null;
}

export interface SelectInput {
  tasks: readonly PlanTask[];
  /** At most this many workers. */
  max: number;
  /** The repo a task builds in: its own repo name, or the plan's repo when it names none. */
  repoOf: (t: PlanTask) => string;
  /** Whether the repo has a clone on this machine to put a worktree in. */
  hasClone: (repo: string) => boolean;
  /** Refs another worker already holds. */
  leased: ReadonlySet<string>;
  /** Refs a worker branch already exists for. */
  branched: ReadonlySet<string>;
  /** Whether an open pull request already names the task; null when that could not be read. */
  openPrNames: (t: PlanTask, repo: string) => boolean | null;
  /** The author's open pull requests in the repo, null when unknown. */
  openPrCount: (repo: string) => number | null;
  /** The cap on open pull requests per author in a repo. A worker is not started within one of it. */
  cap: number;
  /** Whether the repo's main branch has green tests; null when that could not be read. */
  green: (repo: string) => boolean | null;
  /** Only these repos; empty means any. */
  allowRepos?: readonly string[];
  /** Only these tasks, in this order, when the person names them. */
  only?: readonly string[];
  /** Words the work section adds to the risky words. */
  extraRisky?: readonly string[];
  /** The value weights, launch flags and dates (openspec/value.json). Left out, every task has weight 1. */
  value?: ValueFile;
  /** Today, YYYY-MM-DD, for the rise of a needed-by date. */
  today?: string;
  /** The factory record and the open ways to raise output. With it, the list is ordered for the dispatcher (dispatch.ts) and each pick says why it was chosen. */
  dispatch?: DispatchContext;
}

/** A higher ranked task a worker went past, and why. */
export interface PassedOver {
  ref: string;
  /** Its place in the do-these-first list (1 is first). */
  rank: number;
  reason: string;
}

export interface Pick {
  task: PlanTask;
  repo: string;
  frees: number;
  /** The task's place in the do-these-first list when it was picked (1 is first). */
  rank: number;
  /** The tasks ranked above it that were passed over, with the reason for each. */
  passedOver: PassedOver[];
  /** Why the dispatcher took this one, in words. Set only when the dispatcher had the factory record. */
  why?: string;
}

export interface Selection {
  picks: Pick[];
  /** How many candidate tasks were skipped for each reason, and the first few refs. */
  skipped: { reason: string; count: number; examples: string[] }[];
  candidates: number;
}

/** How many passed over tasks a pick carries into the record. */
const PASSED_KEPT = 10;

/** Chooses up to `max` tasks, ranked by what they free, one per repo and one per change. Pure given the inputs. */
export function selectWork(input: SelectInput): Selection {
  const base = priority(input.tasks, { top: 1000, startTop: 100000, ...(input.value ? { value: input.value } : {}), ...(input.today ? { today: input.today } : {}) }).startNext;
  const repoByRef = new Map(input.tasks.map((t) => [t.ref, input.repoOf(t)]));
  const ranked = input.dispatch ? dispatchOrder(base, (ref) => repoByRef.get(ref) ?? '', input.dispatch) : base;
  const byRef = new Map(input.tasks.map((t) => [t.ref, t]));
  // the place in the do-these-first list, not in the dispatcher's order: the factory record measures the first against the work done
  const rankOf = new Map(base.map((r, i) => [r.ref, i + 1]));
  const rowOf = new Map(ranked.map((r) => [r.ref, r]));
  let order = ranked.map((r) => ({ task: byRef.get(r.ref), frees: r.frees })).filter((x): x is { task: PlanTask; frees: number } => !!x.task);
  if (input.only?.length) {
    const want = new Map(input.only.map((r, i) => [r, i]));
    order = order.filter((x) => want.has(x.task.ref)).sort((a, b) => (want.get(a.task.ref) ?? 0) - (want.get(b.task.ref) ?? 0));
  }
  const skips = new Map<string, string[]>();
  const passed: PassedOver[] = [];
  const skip = (reason: string, ref: string) => {
    skips.set(reason, [...(skips.get(reason) ?? []), ref]);
    passed.push({ ref, rank: rankOf.get(ref) ?? 0, reason });
  };
  const picks: Pick[] = [];
  // the package's own ceiling: no caller, flag or POLICY.md raises it (limits.ts)
  const cap = Math.min(input.cap, HARD_LIMITS.prCap);
  const repos = new Set<string>();
  const changes = new Set<string>();
  const greenMemo = new Map<string, boolean | null>();
  const capMemo = new Map<string, number | null>();
  for (const { task, frees } of order) {
    if (picks.length >= input.max) break;
    const repo = input.repoOf(task);
    const why = unsafeReason(task, input.extraRisky);
    if (why) { skip(`not safe to take alone: ${why.replace(/"[^"]*"/, 'a risky word')}`, task.ref); continue; }
    if (input.allowRepos?.length && !input.allowRepos.includes(repo)) { skip('repo not in --repos', task.ref); continue; }
    if (!input.hasClone(repo)) { skip('no clone of the repo on this machine', task.ref); continue; }
    if (input.leased.has(task.ref)) { skip('another worker holds it', task.ref); continue; }
    if (input.branched.has(task.ref)) { skip('a worker branch for it already exists', task.ref); continue; }
    if (repos.has(repo)) { skip('one worker per repo: this repo has one', task.ref); continue; }
    if (changes.has(task.change)) { skip('one worker per change: this change has one', task.ref); continue; }
    if (!greenMemo.has(repo)) greenMemo.set(repo, input.green(repo));
    const green = greenMemo.get(repo);
    if (green !== true) { skip(green === false ? 'tests are not green on main' : 'could not read whether tests are green on main', task.ref); continue; }
    if (!capMemo.has(repo)) capMemo.set(repo, input.openPrCount(repo));
    const open = capMemo.get(repo);
    if (open === null || open === undefined) { skip('could not read the open pull requests', task.ref); continue; }
    if (open >= cap - 1) { skip(`open pull requests are at ${open} of the cap of ${cap}`, task.ref); continue; }
    const named = input.openPrNames(task, repo);
    if (named === null) { skip('could not read whether a pull request names it', task.ref); continue; }
    if (named) { skip('an open pull request already names it', task.ref); continue; }
    const rank = rankOf.get(task.ref) ?? 0;
    const passedOver = passed.filter((p) => p.rank < rank);
    const chosen = input.dispatch ? chooseWhy(input.dispatch, rowOf.get(task.ref), repo, rank, frees, passedOver.length) : undefined;
    picks.push({ task, repo, frees, rank, passedOver: passedOver.slice(0, PASSED_KEPT), ...(chosen ? { why: chosen } : {}) });
    repos.add(repo);
    changes.add(task.change);
  }
  return {
    picks,
    candidates: order.length,
    skipped: [...skips.entries()].map(([reason, refs]) => ({ reason, count: refs.length, examples: refs.slice(0, 3) })).sort((a, b) => b.count - a.count),
  };
}

function chooseWhy(ctx: DispatchContext, row: { score: number; critical: boolean } | undefined, repo: string, rank: number, frees: number, passed: number): string {
  return whyChosen({ rank, frees, score: row?.score ?? 0, critical: row?.critical ?? false, repo, cost: repoCost(ctx, repo), lean: costLean(ctx), suggestionIds: ctx.suggestions.map((s) => s.id), passed });
}
