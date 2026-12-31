import type { RunRecord } from './record.js';
import { checkLoad } from './load.js';
import { HARD_LIMITS, protectedReason, TUNABLE, type TunableSetting } from './limits.js';
import type { ModelsSection } from '../route/models.js';
import { parseClassKey, providerOf } from '../route/route.js';

/**
 * The `work` and `factory` sections of POLICY.md (PromptReports wp-201 29.1 and 30.12).
 *
 * `work` is what the dispatcher obeys: how many workers, which repos, extra risky words, the pull request cap, the time budget, the batch
 * size, working hours and a cost ceiling a day. `factory` is what bounds the tuner: a range for each tunable setting, the telemetry
 * sources turned on, the tuner mode (off, suggest, apply) and its window. A section that is absent gives the defaults below, so a repo
 * with neither section behaves as `work` always has. The package's own limits (limits.ts) stay above both: a file can lower or add to
 * them, never raise or remove one.
 */

export const WORK_SCHEMA = 'work/v1';
export const FACTORY_SCHEMA = 'factory/v1';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const FACTORY_SOURCES = ['ci', 'deploys', 'errors', 'costs', 'sessions', 'repoops'] as const;
export type FactorySource = (typeof FACTORY_SOURCES)[number];
export const TUNER_MODES = ['off', 'suggest', 'apply'] as const;
export type TunerMode = (typeof TUNER_MODES)[number];

export interface WorkingHours { start: string; end: string; days: Weekday[] }

export interface WorkSettings {
  workers: number;
  /** Repos a worker may take a task in. Empty means any. */
  repos: string[];
  /** Words added to the package's risky words. A task that names one is not safe to take alone. */
  riskyWords: string[];
  prCap: number;
  budgetMinutes: number;
  batchSize: number;
  workingHours: WorkingHours | null;
  /** Dollars of reported cost a day, across the factory record. null means no ceiling. */
  costCeilingUsdPerDay: number | null;
}

export const WORK_DEFAULTS: Readonly<WorkSettings> = Object.freeze({
  workers: 3, repos: [], riskyWords: [], prCap: HARD_LIMITS.prCap, budgetMinutes: 40, batchSize: 3, workingHours: null, costCeilingUsdPerDay: null,
});

export interface Range { min: number; max: number }
export interface FactorySettings {
  workers: Range;
  budgetMinutes: Range;
  batchSize: Range;
  sources: FactorySource[];
  tuner: TunerMode;
  windowDays: number;
}

/** The default ranges are the owner's three worker trial: nothing outside it moves until a person widens it. The default tuner mode is suggest. */
export const FACTORY_DEFAULTS: Readonly<FactorySettings> = Object.freeze({
  workers: { min: 1, max: 3 }, budgetMinutes: { min: 20, max: 60 }, batchSize: { min: 1, max: 3 }, sources: [], tuner: 'suggest', windowDays: 7,
});

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const WORD = /^[a-z0-9][a-z0-9 _.-]{0,39}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function intField(out: string[], path: string, v: unknown, min: number, max: number, why = ''): void {
  if (v === undefined) return;
  if (!isInt(v)) return void out.push(`${path} must be a whole number from ${min} to ${max}`);
  if (v < min) out.push(`${path} is ${v}, below the least allowed, ${min}`);
  else if (v > max) out.push(`${path} is ${v}, above the most the package allows, ${max}${why}`);
}

/** Problems with a `work` section, as "path: what is wrong". */
export function checkWork(v: unknown, path = 'work'): string[] {
  if (!isMap(v)) return [`${path} must be a map`];
  const out: string[] = [];
  const allowed = ['schema', 'workers', 'repos', 'risky_words', 'pr_cap', 'budget_minutes', 'batch_size', 'working_hours', 'cost_ceiling_usd_per_day', 'load'];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) out.push(`${path}.${k} is not a field of the work section; allowed: ${allowed.join(', ')}. The package's own limits (the pull request ceiling, the safe-task rules, the bans) cannot be set or turned off here`);
  if (v.schema !== WORK_SCHEMA) out.push(`${path}.schema must be ${WORK_SCHEMA}`);
  if (v.load !== undefined) out.push(...checkLoad(v.load, `${path}.load`));
  intField(out, `${path}.workers`, v.workers, 1, HARD_LIMITS.maxWorkers);
  intField(out, `${path}.pr_cap`, v.pr_cap, 1, HARD_LIMITS.prCap, '; a POLICY.md can lower the cap and never raise it');
  intField(out, `${path}.budget_minutes`, v.budget_minutes, HARD_LIMITS.budgetMinutes.min, HARD_LIMITS.budgetMinutes.max);
  intField(out, `${path}.batch_size`, v.batch_size, 1, HARD_LIMITS.maxBatch);
  if (v.repos !== undefined) {
    if (!Array.isArray(v.repos)) out.push(`${path}.repos must be a list of repo names; empty means any repo`);
    else {
      if (v.repos.length > 200) out.push(`${path}.repos has more than 200 entries`);
      for (const r of v.repos) if (typeof r !== 'string' || !REPO.test(r)) out.push(`${path}.repos has "${String(r)}", which is not a repo name`);
    }
  }
  if (v.risky_words !== undefined) {
    if (!Array.isArray(v.risky_words)) out.push(`${path}.risky_words must be a list of lowercase words; they are added to the package's risky words and cannot remove one`);
    else {
      if (v.risky_words.length > 200) out.push(`${path}.risky_words has more than 200 entries`);
      for (const w of v.risky_words) if (typeof w !== 'string' || !WORD.test(w)) out.push(`${path}.risky_words has "${String(w)}", which is not a lowercase word or short phrase`);
    }
  }
  if (v.working_hours !== undefined) {
    const h = v.working_hours;
    const at = `${path}.working_hours`;
    if (!isMap(h)) out.push(`${at} must be a map with start, end and optionally days`);
    else {
      for (const k of Object.keys(h)) if (!['start', 'end', 'days'].includes(k)) out.push(`${at}.${k} is not a field; allowed: start, end, days`);
      if (typeof h.start !== 'string' || !TIME.test(h.start)) out.push(`${at}.start must be a time such as "09:00" (24 hour, this machine's clock)`);
      if (typeof h.end !== 'string' || !TIME.test(h.end)) out.push(`${at}.end must be a time such as "17:00" (24 hour, this machine's clock)`);
      if (typeof h.start === 'string' && typeof h.end === 'string' && TIME.test(h.start) && TIME.test(h.end) && h.start >= h.end) out.push(`${at}.start must be before end; hours that run past midnight are two days' hours`);
      if (h.days !== undefined) {
        if (!Array.isArray(h.days) || h.days.length === 0) out.push(`${at}.days must be a list of ${WEEKDAYS.join(', ')}`);
        else for (const d of h.days) if (!(WEEKDAYS as readonly unknown[]).includes(d)) out.push(`${at}.days has "${String(d)}"; the days are ${WEEKDAYS.join(', ')}`);
      }
    }
  }
  if (v.cost_ceiling_usd_per_day !== undefined && !(typeof v.cost_ceiling_usd_per_day === 'number' && Number.isFinite(v.cost_ceiling_usd_per_day) && v.cost_ceiling_usd_per_day > 0)) {
    out.push(`${path}.cost_ceiling_usd_per_day must be a number of dollars above zero; leave it out for no ceiling`);
  }
  return out;
}

/** A `factory` section's problems. `work` is the file's work section, when it has one, so a current value outside its range is caught. */
export function checkFactory(v: unknown, path = 'factory', work?: unknown): string[] {
  if (!isMap(v)) return [`${path} must be a map`];
  const out: string[] = [];
  const allowed = ['schema', 'workers', 'budget_minutes', 'batch_size', 'sources', 'tuner', 'window_days'];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) out.push(`${path}.${k} is not a field of the factory section; allowed: ${allowed.join(', ')}`);
  if (v.schema !== FACTORY_SCHEMA) out.push(`${path}.schema must be ${FACTORY_SCHEMA}`);
  const range = (key: 'workers' | 'budget_minutes' | 'batch_size', lo: number, hi: number, current: unknown): void => {
    const r = v[key];
    if (r === undefined) return;
    const at = `${path}.${key}`;
    if (!isMap(r)) return void out.push(`${at} must be a range such as { min: 1, max: 3 }`);
    for (const k of Object.keys(r)) if (k !== 'min' && k !== 'max') out.push(`${at}.${k} is not a field; allowed: min, max`);
    intField(out, `${at}.min`, r.min, lo, hi);
    intField(out, `${at}.max`, r.max, lo, hi);
    if (r.min === undefined) out.push(`${at}.min is required`);
    if (r.max === undefined) out.push(`${at}.max is required`);
    if (isInt(r.min) && isInt(r.max) && r.min > r.max) out.push(`${at}.min (${r.min}) is above max (${r.max})`);
    if (isInt(r.min) && isInt(r.max) && isInt(current) && (current < r.min || current > r.max)) out.push(`${at} is ${r.min} to ${r.max}, and work.${key} is ${current}, outside it`);
  };
  const w = isMap(work) ? work : {};
  range('workers', 1, HARD_LIMITS.maxWorkers, w.workers);
  range('budget_minutes', HARD_LIMITS.budgetMinutes.min, HARD_LIMITS.budgetMinutes.max, w.budget_minutes);
  range('batch_size', 1, HARD_LIMITS.maxBatch, w.batch_size);
  if (v.sources !== undefined) {
    if (!Array.isArray(v.sources)) out.push(`${path}.sources must be a list; the sources are ${FACTORY_SOURCES.join(', ')}. Each is off until it is listed`);
    else {
      const seen = new Set<unknown>();
      for (const s of v.sources) {
        if (!(FACTORY_SOURCES as readonly unknown[]).includes(s)) out.push(`${path}.sources has "${String(s)}"; the sources are ${FACTORY_SOURCES.join(', ')}`);
        else if (seen.has(s)) out.push(`${path}.sources lists "${String(s)}" twice`);
        seen.add(s);
      }
    }
  }
  if (v.tuner !== undefined && !(TUNER_MODES as readonly unknown[]).includes(v.tuner)) out.push(`${path}.tuner must be one of ${TUNER_MODES.join(', ')} (default suggest)`);
  intField(out, `${path}.window_days`, v.window_days, 1, 90);
  return out;
}

const ints = (x: unknown, fallback: number): number => (isInt(x) ? x : fallback);
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** The work settings of a parsed front matter, with a default for everything the file leaves out and every value held under the package's limits. Call it on a section that passed checkWork; a bad value falls back to the default. */
export function readWork(frontMatter: Record<string, unknown>): WorkSettings & { present: boolean } {
  const v = frontMatter.work;
  const d = WORK_DEFAULTS;
  if (!isMap(v)) return { ...d, repos: [], riskyWords: [], present: false };
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
  const workers = clamp(ints(v.workers, d.workers), 1, HARD_LIMITS.maxWorkers);
  const h = isMap(v.working_hours) && typeof v.working_hours.start === 'string' && typeof v.working_hours.end === 'string' && TIME.test(v.working_hours.start) && TIME.test(v.working_hours.end)
    ? { start: v.working_hours.start, end: v.working_hours.end, days: (Array.isArray(v.working_hours.days) ? v.working_hours.days.filter((x): x is Weekday => (WEEKDAYS as readonly unknown[]).includes(x)) : [...WEEKDAYS]) as Weekday[] }
    : null;
  const ceiling = typeof v.cost_ceiling_usd_per_day === 'number' && v.cost_ceiling_usd_per_day > 0 ? v.cost_ceiling_usd_per_day : null;
  return {
    present: true,
    workers,
    repos: strings(v.repos),
    riskyWords: strings(v.risky_words).map((w) => w.toLowerCase()),
    prCap: clamp(ints(v.pr_cap, d.prCap), 1, HARD_LIMITS.prCap),
    budgetMinutes: clamp(ints(v.budget_minutes, d.budgetMinutes), HARD_LIMITS.budgetMinutes.min, HARD_LIMITS.budgetMinutes.max),
    batchSize: clamp(ints(v.batch_size, workers), 1, HARD_LIMITS.maxBatch),
    workingHours: h && h.days.length ? h : null,
    costCeilingUsdPerDay: ceiling,
  };
}

/** The factory settings of a parsed front matter, defaults filled in. */
export function readFactory(frontMatter: Record<string, unknown>): FactorySettings & { present: boolean } {
  const v = frontMatter.factory;
  const d = FACTORY_DEFAULTS;
  if (!isMap(v)) return { ...d, workers: { ...d.workers }, budgetMinutes: { ...d.budgetMinutes }, batchSize: { ...d.batchSize }, sources: [], present: false };
  const rng = (x: unknown, fallback: Range, lo: number, hi: number): Range => {
    if (!isMap(x)) return { ...fallback };
    const min = clamp(ints(x.min, fallback.min), lo, hi);
    const max = clamp(ints(x.max, fallback.max), lo, hi);
    return min <= max ? { min, max } : { ...fallback };
  };
  return {
    present: true,
    workers: rng(v.workers, d.workers, 1, HARD_LIMITS.maxWorkers),
    budgetMinutes: rng(v.budget_minutes, d.budgetMinutes, HARD_LIMITS.budgetMinutes.min, HARD_LIMITS.budgetMinutes.max),
    batchSize: rng(v.batch_size, d.batchSize, 1, HARD_LIMITS.maxBatch),
    sources: Array.isArray(v.sources) ? FACTORY_SOURCES.filter((s) => (v.sources as unknown[]).includes(s)) : [],
    tuner: (TUNER_MODES as readonly unknown[]).includes(v.tuner) ? (v.tuner as TunerMode) : d.tuner,
    windowDays: clamp(ints(v.window_days, d.windowDays), 1, 90),
  };
}

export interface Flags { workers?: number | undefined; budgetMinutes?: number | undefined; cap?: number | undefined; repos?: string[] | undefined }

export interface Effective {
  /** Workers one run starts at most: the lesser of workers and batch size. */
  max: number;
  budgetMinutes: number;
  cap: number;
  /** Repos a worker may take a task in; empty means any. */
  allowRepos: string[];
  /** Words added to the package's risky words. */
  riskyWords: string[];
  /** What the file or the package held a flag to, in plain words. */
  notes: string[];
}

/** The `--repos` value that allows no repo, used when the flag and the file share none. */
export const NO_REPO = '(no repo is allowed)';

/**
 * What `work plan` and `work run` use. A flag may lower a limit and never raise one the file or the package sets; with no work section
 * the defaults are the ones `work` always had, and the package's ceilings still apply.
 */
export function effectiveWork(w: WorkSettings & { present: boolean }, f: Flags): Effective {
  const notes: string[] = [];
  const held = (name: string, asked: number, limit: number, from: string): number => {
    if (asked > limit) {
      notes.push(`${name} ${asked} is held to ${limit} by ${from}`);
      return limit;
    }
    return asked;
  };
  const workers = f.workers === undefined ? w.workers : w.present ? held('--workers', f.workers, w.workers, 'the work section') : f.workers;
  const max = Math.min(workers, w.present ? w.batchSize : HARD_LIMITS.maxWorkers);
  const budgetMinutes = f.budgetMinutes === undefined ? w.budgetMinutes : w.present ? held('--budget-minutes', f.budgetMinutes, w.budgetMinutes, 'the work section') : f.budgetMinutes;
  const capAsked = f.cap ?? w.prCap;
  const capLimit = w.present ? Math.min(w.prCap, HARD_LIMITS.prCap) : HARD_LIMITS.prCap;
  const cap = capAsked > capLimit ? held('--cap', capAsked, capLimit, w.present && w.prCap < HARD_LIMITS.prCap ? 'the work section' : 'the package') : capAsked;
  let allowRepos = w.repos;
  if (f.repos?.length) {
    if (w.repos.length) {
      const lower = new Set(w.repos.map((r) => r.toLowerCase()));
      const kept = f.repos.filter((r) => lower.has(r.toLowerCase()));
      const dropped = f.repos.filter((r) => !lower.has(r.toLowerCase()));
      if (dropped.length) notes.push(`--repos ${dropped.join(', ')} not in the work section's repos, so dropped`);
      allowRepos = kept.length ? kept : [NO_REPO];
    } else allowRepos = f.repos;
  }
  return { max, budgetMinutes, cap, allowRepos, riskyWords: w.riskyWords, notes };
}

const DAY_OF: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Whether `now` falls inside the working hours, on this machine's clock. No hours means always. */
export function inWorkingHours(h: WorkingHours | null, now: Date): boolean {
  if (!h) return true;
  const day = DAY_OF[now.getDay()]!;
  if (!h.days.includes(day)) return false;
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return hhmm >= h.start && hhmm < h.end;
}

/** Dollars of reported cost for runs that ended on `now`'s day, on this machine's clock. A run with no reported cost adds nothing. */
export function spentToday(records: readonly RunRecord[], now: Date): number {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const end = start + 86_400_000;
  let sum = 0;
  for (const r of records) {
    const t = Date.parse(r.endedAt);
    if (t >= start && t < end && r.costUsd !== null) sum += r.costUsd;
  }
  return Math.round(sum * 1e6) / 1e6;
}

/** Why a run would start nothing right now, or null when it may start. */
export function blockedNow(w: WorkSettings, records: readonly RunRecord[], now: Date): string | null {
  if (!inWorkingHours(w.workingHours, now)) {
    const h = w.workingHours!;
    return `outside working hours (${h.start} to ${h.end}, ${h.days.join(' ')})`;
  }
  if (w.costCeilingUsdPerDay !== null) {
    const spent = spentToday(records, now);
    if (spent >= w.costCeilingUsdPerDay) return `the cost ceiling of $${w.costCeilingUsdPerDay.toFixed(2)} a day is reached ($${spent.toFixed(2)} spent today)`;
  }
  return null;
}

export type TunerAction = 'none' | 'suggest' | 'apply' | 'refused';
export interface TunerDecision {
  action: TunerAction;
  reason: string;
  /** Set when the change is refused: what a person is asked to decide. The tuner records it and changes nothing. */
  proposal?: { setting: string; from?: unknown; to: unknown; reason: string };
}

/**
 * The gate every tuner change goes through. Off does nothing, suggest records the change and applies nothing, and apply changes a
 * setting only when it is one of TUNABLE and the new value is inside the factory section's range. A change to a limit in limits.ts, or
 * to a setting a person owns, is refused whatever the mode and becomes a proposal for a person.
 */
export const ROUTE_SETTING = 'models.routes.';

/** What the model learner may do to a route: the policy's models section and the adapter's vendor, so a provider and a floor can be checked. */
export interface RouteBounds { models: ModelsSection | null | undefined; vendor: string; providerFor?: ((model: string) => string | null) | undefined }

export function reviewTunerChange(change: { setting: string; from?: unknown; to: unknown }, f: FactorySettings, bounds?: RouteBounds): TunerDecision {
  const refuse = (reason: string): TunerDecision => ({ action: 'refused', reason, proposal: { setting: change.setting, ...(change.from !== undefined ? { from: change.from } : {}), to: change.to, reason } });
  const prot = protectedReason(change.setting);
  if (prot) return refuse(`${change.setting} is protected (${prot.id}): ${prot.why}. A person decides it.`);
  if (change.setting.startsWith(ROUTE_SETTING)) return reviewRouteChange(change, f, bounds, refuse);
  if (!(TUNABLE as readonly string[]).includes(change.setting)) return refuse(`${change.setting} is not a setting the tuner may change; it may change ${TUNABLE.join(', ')}. A person decides it.`);
  const range = change.setting === 'work.workers' ? f.workers : change.setting === 'work.budget_minutes' ? f.budgetMinutes : f.batchSize;
  if (!isInt(change.to) || change.to < range.min || change.to > range.max) return refuse(`${String(change.to)} is outside the range ${range.min} to ${range.max} that the factory section allows for ${change.setting}. A person decides it.`);
  const lim = change.setting as TunableSetting;
  if (f.tuner === 'off') return { action: 'none', reason: 'the tuner is off' };
  if (f.tuner === 'suggest') return { action: 'suggest', reason: `suggest only: ${lim} would move to ${change.to}; nothing changes until the tuner is set to apply` };
  return { action: 'apply', reason: `${lim} moves to ${change.to}, inside ${range.min} to ${range.max}` };
}

/**
 * A change to the model of one task class, by the learner. The class is named in the setting, `models.routes.<kind>/<size>/<risk>/<repo>`.
 * It is refused for a high risk class (the floor model serves it), for a model the policy does not name, and for a model of a provider the
 * policy does not allow. The floor, the ceilings and the providers themselves are protected settings and are refused before this point.
 */
function reviewRouteChange(change: { setting: string; from?: unknown; to: unknown }, f: FactorySettings, bounds: RouteBounds | undefined, refuse: (r: string) => TunerDecision): TunerDecision {
  const key = change.setting.slice(ROUTE_SETTING.length);
  const c = parseClassKey(key);
  if (!c) return refuse(`${change.setting} does not name a task class (kind/size/risk/repo). A person decides it.`);
  if (c.risk === 'high') return refuse(`${key} is a high risk class: the floor model serves it, and the tuner does not move it. A person decides it.`);
  const m = bounds?.models;
  if (!m) return refuse(`there is no models section, so there is no route to change for ${key}. A person decides it.`);
  if (typeof change.to !== 'string' || !change.to) return refuse(`${String(change.to)} is not a model name. A person decides it.`);
  const named = new Set<string>([...(m.learner?.ladder ?? []).map((x) => x.model), ...m.routes.map((x) => x.model), ...(m.default ? [m.default.model] : [])]);
  if (!named.has(change.to)) return refuse(`${change.to} is not a model the policy names (its ladder, routes or default), so the learner does not move ${key} to it. A person decides it.`);
  const provider = providerOf(m, change.to, bounds!.vendor, bounds!.providerFor);
  const allowed = m.providers ?? (bounds!.providerFor ? [provider] : [bounds!.vendor]);
  if (!allowed.includes(provider)) return refuse(`${change.to} is a ${provider} model, and the policy allows ${allowed.join(', ')}. A person decides it.`);
  if (f.tuner === 'off') return { action: 'none', reason: 'the tuner is off' };
  if (f.tuner === 'suggest') return { action: 'suggest', reason: `suggest only: ${key} would move to ${change.to}; nothing changes until the tuner is set to apply` };
  return { action: 'apply', reason: `${key} moves to ${change.to}, a ${provider} model the policy names` };
}

/** The sources the factory section turned on, in a fixed order. */
export const sourcesOn = (f: FactorySettings): FactorySource[] => FACTORY_SOURCES.filter((s) => f.sources.includes(s));
