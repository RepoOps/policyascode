import type { PlanTask } from '../plan/tasks.js';
import type { Adapter } from './adapter.js';
import type { ModelsSection, Risk, RouteDecl, Size } from './models.js';

/**
 * The routing table. A task has a class: its kind, its size (read from the length of its text), its repo and its risk (read from the words
 * it names). The `models` section maps a class to a model and an effort. With no section, or no route that matches and no default, no model
 * is chosen and the assistant uses its own default. A high risk task always gets the floor model, when one is set.
 */

export const SIZE_SMALL_MAX = 300;
export const SIZE_MEDIUM_MAX = 700;

/** Words that make a task high risk, and words that make it low. */
export const HIGH_RISK = /\b(auth\w*|permissions?|security|enforce\w*|hooks?|release|schema|policy file|ci|workflows?|billing|payments?|migrat\w+|delete|secrets?|credentials?)\b/i;
export const LOW_RISK = /\b(docs?|readme|typos?|copy|wording|changelog|comments?|tests?|fixtures?)\b/i;

const NOTE = /\s\((?:Note|Done|Evidence|Re-checked|Checked|Partly|\d{4}-\d{2}-\d{2})/;

export interface TaskClass {
  kind: string;
  size: Size;
  risk: Risk;
  repo: string;
  /** kind/size/risk/repo, the key the quality measures group by. */
  key: string;
}

export const classKey = (c: Pick<TaskClass, 'kind' | 'size' | 'risk' | 'repo'>): string => `${c.kind}/${c.size}/${c.risk}/${c.repo}`;

/** The class of a task. Pure: the same task gives the same class. */
export function classify(t: PlanTask, planRepo: string): TaskClass {
  const head = t.text.split(NOTE)[0] ?? t.text;
  const size: Size = head.length <= SIZE_SMALL_MAX ? 'small' : head.length <= SIZE_MEDIUM_MAX ? 'medium' : 'large';
  const risk: Risk = HIGH_RISK.test(head) ? 'high' : LOW_RISK.test(head) ? 'low' : 'medium';
  const kind = t.kind.toLowerCase().replace(/\s+/g, '-');
  const repo = t.repo || planRepo;
  const c = { kind, size, risk, repo };
  return { ...c, key: classKey(c) };
}

export type RouteSource = 'floor' | 'route' | 'default' | 'assistant';

export interface RouteDecision {
  class: TaskClass;
  model: string | null;
  effort: string | null;
  provider: string;
  source: RouteSource;
  /** Why the run must not start, or null. */
  refused: string | null;
}

const matches = (r: RouteDecl, c: TaskClass): boolean =>
  (r.kind === undefined || r.kind === c.kind) && (r.size === undefined || r.size === c.size) && (r.risk === undefined || r.risk === c.risk) && (r.repo === undefined || r.repo.toLowerCase() === c.repo.toLowerCase());

/** The model and effort for a task: the floor for a high risk class, else the first route that matches, else the default, else the assistant's own. A provider the policy does not allow is refused. */
export function chooseRoute(models: ModelsSection | null | undefined, t: PlanTask, planRepo: string, adapter: Adapter): RouteDecision {
  const c = classify(t, planRepo);
  const allowed = models?.providers ?? [adapter.vendor];
  let pick: { model: string; effort?: string; provider?: string } | null = null;
  let source: RouteSource = 'assistant';
  if (models) {
    if (c.risk === 'high' && models.floor) {
      pick = models.floor;
      source = 'floor';
    } else {
      const r = models.routes.find((x) => matches(x, c));
      if (r) {
        pick = r;
        source = 'route';
      } else if (models.default) {
        pick = models.default;
        source = 'default';
      }
    }
  }
  const provider = pick?.provider ?? adapter.vendor;
  const refused = pick && !allowed.includes(provider) ? `the route for ${c.key} names provider "${provider}", which the policy does not allow (allowed: ${allowed.join(', ')})` : null;
  return { class: c, model: pick?.model ?? null, effort: pick?.effort ?? null, provider, source, refused };
}
