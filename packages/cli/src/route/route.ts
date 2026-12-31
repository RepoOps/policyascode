import type { PlanTask } from '../plan/tasks.js';
import type { Adapter } from './adapter.js';
import { PHASE_NAMES, SIZES, type ModelRef, type ModelsSection, type PhaseName, type Risk, type RouteDecl, type Size } from './models.js';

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

export type RouteSource = 'floor' | 'route' | 'default' | 'assistant' | 'learned' | 'explore';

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

export interface RouteOptions {
  /** Models the learner moved a class to, by class key. Used only for a class that is not high risk, and only when the tuner is not off. */
  overrides?: Readonly<Record<string, string>>;
  /** A number in [0, 1) for each low risk task, to decide whether it explores the next cheaper model. Left out, nothing explores. */
  random?: () => number;
}

/** The class a key names, kind/size/risk/repo. A repo name may hold a slash, so only the first three parts are split off. */
export function parseClassKey(key: string): TaskClass | null {
  const parts = key.split('/');
  if (parts.length < 4) return null;
  const [kind, size, risk] = parts as [string, string, string];
  if (!(SIZES as readonly string[]).includes(size) || !['low', 'medium', 'high'].includes(risk)) return null;
  return { kind, size: size as Size, risk: risk as Risk, repo: parts.slice(3).join('/'), key };
}

/** The model a class gets from the table alone: the floor for high risk, else the first matching route, else the default. */
export function tableChoice(models: ModelsSection, c: TaskClass): { pick: ModelRef | null; source: RouteSource } {
  if (c.risk === 'high' && models.floor) return { pick: models.floor, source: 'floor' };
  const r = models.routes.find((x) => matches(x, c));
  if (r) return { pick: r, source: 'route' };
  if (models.default) return { pick: models.default, source: 'default' };
  return { pick: null, source: 'assistant' };
}

/** The provider of a model the policy names: the ladder, a route, the default or the floor say; otherwise the adapter's vendor. */
export function providerOf(models: ModelsSection, model: string, vendor: string, providerFor?: Adapter['providerFor']): string {
  const refs: ModelRef[] = [...(models.learner?.ladder ?? []), ...models.routes, ...(models.default ? [models.default] : []), ...(models.floor ? [models.floor] : []), ...PHASE_NAMES.flatMap((p) => (models.phases?.[p] ? [models.phases[p]!] : []))];
  return refs.find((r) => r.model === model)?.provider ?? providerFor?.(model) ?? vendor;
}

/**
 * The providers a route may name: the policy's list, else the adapter's vendor. An adapter that runs models of several providers (Droid)
 * has no list of its own, so with none in the policy any model the person named runs.
 */
const allowedProviders = (models: ModelsSection | null | undefined, adapter: Adapter): readonly string[] | null => models?.providers ?? (adapter.providerFor ? null : [adapter.vendor]);

const providerFor = (ref: ModelRef, adapter: Adapter): string => ref.provider ?? adapter.providerFor?.(ref.model) ?? adapter.vendor;

/** The next cheaper model after `model` on the learner's ladder, or null. */
export function nextCheaper(models: ModelsSection, model: string): ModelRef | null {
  const ladder = models.learner?.ladder ?? [];
  const i = ladder.findIndex((m) => m.model === model);
  return i >= 0 && i + 1 < ladder.length ? ladder[i + 1]! : null;
}

/**
 * The model and effort for a task: the floor for a high risk class, else the model the learner moved the class to, else the first route
 * that matches, else the default, else the assistant's own. A low risk task may be sent, at the learner's explore share, to the next cheaper
 * model on its ladder to find out how that model does. A provider the policy does not allow is refused. A high risk class is never moved
 * or explored: it keeps the floor.
 */
export function chooseRoute(models: ModelsSection | null | undefined, t: PlanTask, planRepo: string, adapter: Adapter, opts: RouteOptions = {}): RouteDecision {
  const c = classify(t, planRepo);
  const allowed = allowedProviders(models, adapter);
  let pick: ModelRef | null = null;
  let source: RouteSource = 'assistant';
  if (models) {
    ({ pick, source } = tableChoice(models, c));
    const learned = opts.overrides?.[c.key];
    if (c.risk !== 'high' && learned && pick) {
      pick = { ...pick, model: learned, provider: providerOf(models, learned, adapter.vendor, adapter.providerFor) };
      source = 'learned';
    }
    const cheaper = pick && c.risk === 'low' && models.learner && models.learner.explore_share > 0 && opts.random ? nextCheaper(models, pick.model) : null;
    if (cheaper && (!allowed || allowed.includes(providerFor(cheaper, adapter))) && opts.random!() < models.learner!.explore_share) {
      pick = cheaper;
      source = 'explore';
    }
  }
  const provider = pick ? providerFor(pick, adapter) : adapter.vendor;
  const refused = pick && allowed && !allowed.includes(provider) ? `the route for ${c.key} names provider "${provider}", which the policy does not allow (allowed: ${allowed.join(', ')})` : null;
  return { class: c, model: pick?.model ?? null, effort: pick?.effort ?? null, provider, source, refused };
}

export interface PhasePlan {
  phase: PhaseName;
  model: string | null;
  effort: string | null;
  provider: string;
}

export interface PhaseDecision {
  /** The phases that run, in order. The plan phase is left out for a small, well specified task. */
  phases: PhasePlan[];
  skippedPlan: string | null;
  refused: string | null;
}

/**
 * The phases of one task and the model for each, in the manner of opusplan: a strong model plans, a cheaper one carries the plan out, and
 * a fresh session verifies. A high risk class uses the floor model in every phase. A small task with a done-when skips the plan phase,
 * unless it is high risk. A phase the policy names no model for uses the model the routing table chose for the task.
 */
export function choosePhases(models: ModelsSection | null | undefined, decision: RouteDecision, taskText: string, adapter: Adapter): PhaseDecision | null {
  const ph = models?.phases;
  if (!models || !ph) return null;
  const allowed = allowedProviders(models, adapter);
  const floor = decision.class.risk === 'high' ? models.floor : null;
  const pickFor = (name: PhaseName): PhasePlan => {
    const ref = floor ?? ph[name];
    return { phase: name, model: ref?.model ?? decision.model, effort: ref?.effort ?? (ref ? null : decision.effort), provider: ref ? providerFor(ref, adapter) : decision.provider };
  };
  const order: PhaseName[] = ['plan', 'execute', 'verify'];
  const limit = ph.skip_plan_up_to ?? 'small';
  const wellSpecified = /\(done when\b/i.test(taskText);
  const small = SIZES.indexOf(decision.class.size) <= SIZES.indexOf(limit);
  const skippedPlan = decision.class.risk !== 'high' && small && wellSpecified ? `the task is ${decision.class.size} and says when it is done, so it goes straight to a cheaper model` : null;
  const phases = order.filter((n) => !(n === 'plan' && skippedPlan)).map(pickFor);
  const bad = allowed ? phases.find((p) => !allowed.includes(p.provider)) : undefined;
  return { phases, skippedPlan, refused: bad ? `the ${bad.phase} phase names provider "${bad.provider}", which the policy does not allow (allowed: ${allowed!.join(', ')})` : null };
}
