/**
 * The `models` section of POLICY.md (section schema models/v1): which assistant `work` runs, the
 * flag that sets its model, how to read its cost and usage, a dated price table the user sets, the
 * routing table from a kind of task to a model, a floor model for risky tasks, cost ceilings and the
 * providers the organization allows. Nothing here calls a model or the network. No price and no model
 * name is built in: a price is a dated entry the user writes, and a cost with no price is estimated.
 */

export const MODELS_SCHEMA = 'models/v1';

export const SIZES = ['small', 'medium', 'large'] as const;
export const RISKS = ['low', 'medium', 'high'] as const;
export type Size = (typeof SIZES)[number];
export type Risk = (typeof RISKS)[number];

/** Where an adapter finds each figure in the JSON its assistant prints, as dotted paths such as `usage.output_tokens`. */
export interface OutputPaths {
  model?: string;
  turns?: string;
  cost?: string;
  tokens_new?: string;
  tokens_cached?: string;
  tokens_cache_written?: string;
  tokens_output?: string;
}

export interface AdapterDecl {
  id: string;
  vendor: string;
  command: string;
  /** Fixed arguments. The prompt goes to the assistant's standard input. */
  args: string[];
  /** The flag that sets the model, such as --model. */
  model_flag?: string;
  effort_flag?: string;
  /** A flag that caps one run's spend in dollars, when the assistant has one. */
  budget_flag?: string;
  /** `claude-json` reads the result of `claude -p --output-format json`; `json` reads the paths in `output`. */
  format: 'claude-json' | 'json';
  output?: OutputPaths;
}

export interface PriceEntry {
  model: string;
  /** The day the price was set, YYYY-MM-DD. A run uses the newest entry on or before its day. */
  date: string;
  /** Dollars per million tokens. */
  per_million: { new: number; cached: number; cache_written: number; output: number };
}

export interface RouteDecl {
  kind?: string;
  size?: Size;
  risk?: Risk;
  repo?: string;
  model: string;
  effort?: string;
  /** The provider of the model. Left out, the selected adapter's vendor. */
  provider?: string;
}

export interface ModelsSection {
  schema: string;
  /** The adapter `work` uses. Left out: claude. */
  assistant: string;
  /** Providers the organization allows. Left out: only the selected adapter's vendor. */
  providers: string[] | null;
  adapters: AdapterDecl[];
  prices: PriceEntry[];
  routes: RouteDecl[];
  default: { model: string; effort?: string; provider?: string } | null;
  /** The model every high risk task uses, whatever a route says. */
  floor: { model: string; effort?: string; provider?: string } | null;
  ceilings: { task_usd: number | null; day_usd: number | null };
  /** A class or model with fewer runs than this is marked thin. */
  thin_below: number;
}

export const DEFAULT_THIN_BELOW = 5;

const WORD = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/;
const ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const FLAG = /^--?[A-Za-z0-9][A-Za-z0-9-]{0,62}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;
const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonNeg = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const text = (x: unknown, re: RegExp): x is string => typeof x === 'string' && re.test(x);

const TOP = ['schema', 'assistant', 'providers', 'adapters', 'prices', 'routes', 'default', 'floor', 'ceilings', 'thin_below'];
const OUTPUT_KEYS = ['model', 'turns', 'cost', 'tokens_new', 'tokens_cached', 'tokens_cache_written', 'tokens_output'];

/** Returns problems with the section as "path: what is wrong". */
export function checkModels(v: unknown, path = 'models'): string[] {
  if (!isMap(v)) return [`${path} must be a map`];
  const out: string[] = [];
  for (const k of Object.keys(v)) if (!TOP.includes(k)) out.push(`${path}.${k} is not a field of the models section; allowed: ${TOP.join(', ')}`);
  if (v.schema !== MODELS_SCHEMA) out.push(`${path}.schema must be ${MODELS_SCHEMA}`);
  if (v.assistant !== undefined && !text(v.assistant, ID)) out.push(`${path}.assistant must be an adapter id such as claude`);
  if (v.providers !== undefined) {
    if (!Array.isArray(v.providers) || v.providers.length === 0 || !v.providers.every((p) => text(p, ID))) out.push(`${path}.providers must be a list of provider names such as anthropic`);
  }
  if (v.thin_below !== undefined && !(Number.isInteger(v.thin_below) && (v.thin_below as number) >= 1)) out.push(`${path}.thin_below must be a whole number of 1 or more`);

  const ids = new Set<string>();
  if (v.adapters !== undefined) {
    if (!Array.isArray(v.adapters)) out.push(`${path}.adapters must be a list`);
    else
      v.adapters.forEach((a, i) => {
        const at = `${path}.adapters[${i}]`;
        if (!isMap(a)) return void out.push(`${at} must be a map`);
        const allowed = ['id', 'vendor', 'command', 'args', 'model_flag', 'effort_flag', 'budget_flag', 'format', 'output'];
        for (const k of Object.keys(a)) if (!allowed.includes(k)) out.push(`${at}.${k} is not a field; allowed: ${allowed.join(', ')}`);
        if (!text(a.id, ID)) out.push(`${at}.id must be a lowercase id such as acme`);
        else if (ids.has(a.id)) out.push(`${at}.id "${a.id}" is used twice`);
        else ids.add(a.id);
        if (a.id === 'claude') out.push(`${at}.id "claude" is the built in adapter; pick another id`);
        if (!text(a.vendor, ID)) out.push(`${at}.vendor must be a lowercase name such as acme`);
        if (typeof a.command !== 'string' || a.command.trim() === '' || a.command.length > 200) out.push(`${at}.command must be the program to run`);
        if (!Array.isArray(a.args) || !a.args.every((x) => typeof x === 'string' && x.length <= 200)) out.push(`${at}.args must be a list of text arguments (it may be empty)`);
        for (const f of ['model_flag', 'effort_flag', 'budget_flag']) if (a[f] !== undefined && !text(a[f], FLAG)) out.push(`${at}.${f} must be a flag such as --model`);
        if (a.format !== 'claude-json' && a.format !== 'json') out.push(`${at}.format must be claude-json or json`);
        if (a.format === 'json') {
          if (!isMap(a.output)) out.push(`${at}.output must say where each figure is when format is json`);
          else {
            for (const k of Object.keys(a.output)) if (!OUTPUT_KEYS.includes(k)) out.push(`${at}.output.${k} is not a field; allowed: ${OUTPUT_KEYS.join(', ')}`);
            for (const [k, p] of Object.entries(a.output)) if (!text(p, PATH)) out.push(`${at}.output.${k} must be a dotted path such as usage.output_tokens`);
          }
        } else if (a.output !== undefined) out.push(`${at}.output is only for format json`);
      });
  }

  if (v.prices !== undefined) {
    if (!Array.isArray(v.prices)) out.push(`${path}.prices must be a list`);
    else {
      const seen = new Set<string>();
      v.prices.forEach((p, i) => {
        const at = `${path}.prices[${i}]`;
        if (!isMap(p)) return void out.push(`${at} must be a map`);
        for (const k of Object.keys(p)) if (!['model', 'date', 'per_million'].includes(k)) out.push(`${at}.${k} is not a field; allowed: model, date, per_million`);
        if (!text(p.model, WORD)) out.push(`${at}.model must be a model name`);
        if (!text(p.date, DATE)) out.push(`${at}.date must be the day the price was set, such as 2026-12-30`);
        if (text(p.model, WORD) && text(p.date, DATE)) {
          const key = `${p.model}@${p.date}`;
          if (seen.has(key)) out.push(`${at} repeats the price for ${p.model} on ${p.date}`);
          seen.add(key);
        }
        const pm = p.per_million;
        if (!isMap(pm)) out.push(`${at}.per_million must give new, cached, cache_written and output, in dollars per million tokens`);
        else {
          for (const k of Object.keys(pm)) if (!['new', 'cached', 'cache_written', 'output'].includes(k)) out.push(`${at}.per_million.${k} is not a field; allowed: new, cached, cache_written, output`);
          for (const k of ['new', 'cached', 'cache_written', 'output']) if (!nonNeg(pm[k])) out.push(`${at}.per_million.${k} must be a number of dollars, 0 or more`);
        }
      });
    }
  }

  const modelRef = (x: unknown, at: string, withMatch: boolean): void => {
    if (!isMap(x)) return void out.push(`${at} must be a map`);
    const allowed = ['model', 'effort', 'provider', ...(withMatch ? ['kind', 'size', 'risk', 'repo'] : [])];
    for (const k of Object.keys(x)) if (!allowed.includes(k)) out.push(`${at}.${k} is not a field; allowed: ${allowed.join(', ')}`);
    if (!text(x.model, WORD)) out.push(`${at}.model must be a model name`);
    if (x.effort !== undefined && !text(x.effort, ID)) out.push(`${at}.effort must be a word such as low`);
    if (x.provider !== undefined && !text(x.provider, ID)) out.push(`${at}.provider must be a provider name such as anthropic`);
    if (withMatch) {
      if (x.kind !== undefined && !text(x.kind, ID)) out.push(`${at}.kind must be a task kind such as agent`);
      if (x.size !== undefined && !(SIZES as readonly unknown[]).includes(x.size)) out.push(`${at}.size must be one of ${SIZES.join(', ')}`);
      if (x.risk !== undefined && !(RISKS as readonly unknown[]).includes(x.risk)) out.push(`${at}.risk must be one of ${RISKS.join(', ')}`);
      if (x.repo !== undefined && !text(x.repo, WORD)) out.push(`${at}.repo must be a repo name`);
    }
  };
  if (v.routes !== undefined) {
    if (!Array.isArray(v.routes)) out.push(`${path}.routes must be a list`);
    else v.routes.forEach((r, i) => modelRef(r, `${path}.routes[${i}]`, true));
  }
  if (v.default !== undefined) modelRef(v.default, `${path}.default`, false);
  if (v.floor !== undefined) modelRef(v.floor, `${path}.floor`, false);
  if (v.ceilings !== undefined) {
    if (!isMap(v.ceilings)) out.push(`${path}.ceilings must be a map`);
    else {
      for (const k of Object.keys(v.ceilings)) if (!['task_usd', 'day_usd'].includes(k)) out.push(`${path}.ceilings.${k} is not a field; allowed: task_usd, day_usd`);
      for (const k of ['task_usd', 'day_usd']) if (v.ceilings[k] !== undefined && !(nonNeg(v.ceilings[k]) && (v.ceilings[k] as number) > 0)) out.push(`${path}.ceilings.${k} must be a number of dollars above 0`);
    }
  }
  return out;
}

/** The section as a value the commands work on, or undefined when POLICY.md has none. Call it on a section that passed checkModels. */
export function readModels(frontMatter: Record<string, unknown>): ModelsSection | undefined {
  const v = frontMatter.models;
  if (!isMap(v)) return undefined;
  const list = <T>(x: unknown): T[] => (Array.isArray(x) ? (x.filter(isMap) as unknown as T[]) : []);
  const ref = (x: unknown): { model: string; effort?: string; provider?: string } | null => (isMap(x) && typeof x.model === 'string' ? (x as { model: string; effort?: string; provider?: string }) : null);
  const c = isMap(v.ceilings) ? v.ceilings : {};
  return {
    schema: MODELS_SCHEMA,
    assistant: typeof v.assistant === 'string' ? v.assistant : 'claude',
    providers: Array.isArray(v.providers) ? v.providers.filter((p): p is string => typeof p === 'string') : null,
    adapters: list<AdapterDecl>(v.adapters),
    prices: list<PriceEntry>(v.prices),
    routes: list<RouteDecl>(v.routes),
    default: ref(v.default),
    floor: ref(v.floor),
    ceilings: { task_usd: nonNeg(c.task_usd) ? c.task_usd : null, day_usd: nonNeg(c.day_usd) ? c.day_usd : null },
    thin_below: typeof v.thin_below === 'number' && v.thin_below >= 1 ? Math.floor(v.thin_below) : DEFAULT_THIN_BELOW,
  };
}
