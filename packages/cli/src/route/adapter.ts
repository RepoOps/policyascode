import { parseClaudeOutput, type UsageFacts } from '../work/record.js';
import { DROID_ID, droidAdapter } from './droid.js';
import type { AdapterDecl, ModelsSection, OutputPaths, PriceEntry } from './models.js';

/**
 * An assistant adapter: how `work` starts one assistant, the flag that sets its model, and how to read the cost and usage from what it
 * printed. Claude Code and Factory Droid are built in; any other is declared in the `models` section of POLICY.md. The prompt always goes
 * to the assistant's standard input.
 */
export interface Adapter {
  id: string;
  vendor: string;
  command: string;
  /** Fixed arguments, before any flag the route adds. */
  args: string[];
  modelFlag: string | null;
  effortFlag: string | null;
  budgetFlag: string | null;
  builtin: boolean;
  /** The arguments that make the assistant print each turn as it goes (stream-json for Claude Code), or null when it has no such form. A context limit needs it. */
  streamArgs?: string[] | null;
  parse: (output: string) => UsageFacts;
  /** Built in, but used for a run only after a probe passed on this machine. */
  needsProbe?: boolean;
  /** False when the output does not name the model that ran. */
  reportsModel?: boolean;
  /** False when the output has no dollar figure (Droid reports Factory credits). */
  reportsDollars?: boolean;
  /** For an assistant that runs models of several providers: the provider of a model id, or null when the id does not say. */
  providerFor?: (model: string) => string | null;
  /** Why a run failed, in plain words, or null. */
  failure?: (output: string, code: number | null) => AdapterFailure | null;
  /** Why a worker must not start in this worktree, or null. */
  preflight?: (i: PreflightInput) => string | null;
  /** The arguments that stop a worker from running these commands, writing any file they need into `dir`. */
  banArgs?: (dir: string, commands: readonly (readonly string[])[]) => string[];
}

export interface AdapterFailure {
  message: string;
  /** The next worker would fail the same way, so none starts. */
  blocksAll: boolean;
}

export interface PreflightInput {
  dir: string;
  policyFile: string;
  env?: Readonly<Record<string, string | undefined>> | undefined;
  home?: string | undefined;
}

export { DROID_ID, droidAdapter };

export const CLAUDE_ID = 'claude';

/** Claude Code, run headless with its result as one JSON object. The command and permission mode are the ones `work` was given. */
export function claudeAdapter(command = 'claude', permissionMode = 'auto'): Adapter {
  return {
    id: CLAUDE_ID,
    vendor: 'anthropic',
    command,
    args: ['-p', '--output-format', 'json', '--permission-mode', permissionMode],
    modelFlag: '--model',
    effortFlag: null,
    budgetFlag: null,
    builtin: true,
    streamArgs: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', permissionMode],
    parse: parseClaudeOutput,
  };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function dig(root: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  let cur: unknown = root;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Reads a declared adapter's output: the last JSON object in the text, and the figures at the paths the adapter names. A missing figure is null. */
export function parseDeclared(text: string, paths: OutputPaths): UsageFacts {
  const empty: UsageFacts = { model: null, effort: null, turns: null, tokens: null, costUsd: null, costEstimated: true };
  const candidates = [text.trim(), ...text.split('\n').map((l) => l.trim()).filter(Boolean).reverse()];
  for (const c of candidates) {
    let v: unknown;
    try {
      v = JSON.parse(c);
    } catch {
      continue;
    }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) continue;
    const cost = num(dig(v, paths.cost));
    const parts = [num(dig(v, paths.tokens_new)), num(dig(v, paths.tokens_cached)), num(dig(v, paths.tokens_cache_written)), num(dig(v, paths.tokens_output))];
    const any = parts.some((p) => p !== null);
    const turns = num(dig(v, paths.turns));
    const model = str(dig(v, paths.model));
    if (cost === null && !any && turns === null && model === null) continue;
    return {
      model,
      effort: null,
      turns,
      tokens: any ? { new: parts[0] ?? 0, cached: parts[1] ?? 0, cacheWritten: parts[2] ?? 0, output: parts[3] ?? 0 } : null,
      costUsd: cost,
      costEstimated: cost === null,
    };
  }
  return empty;
}

export function declaredAdapter(d: AdapterDecl): Adapter {
  return {
    id: d.id,
    vendor: d.vendor,
    command: d.command,
    args: [...d.args],
    modelFlag: d.model_flag ?? null,
    effortFlag: d.effort_flag ?? null,
    budgetFlag: d.budget_flag ?? null,
    builtin: false,
    parse: d.format === 'claude-json' ? parseClaudeOutput : (t) => parseDeclared(t, d.output ?? {}),
  };
}

export interface AdapterChoice {
  adapter: Adapter;
  /** A problem with the choice, for example an unknown adapter id. When set, nothing should start. */
  error: string | null;
}

/** The adapter the policy selects. With no models section, or no `assistant` in it, that is Claude Code with the command and mode `work` was given. */
export function selectAdapter(models: ModelsSection | null | undefined, claude: { command?: string; permissionMode?: string } = {}): AdapterChoice {
  const builtin = claudeAdapter(claude.command, claude.permissionMode);
  const want = models?.assistant ?? CLAUDE_ID;
  if (want === CLAUDE_ID) return { adapter: builtin, error: null };
  if (want === DROID_ID) return { adapter: droidAdapter(), error: null };
  const d = models?.adapters.find((a) => a.id === want);
  if (!d) return { adapter: builtin, error: `models.assistant names "${want}", and models.adapters declares no adapter with that id (declared: ${models?.adapters.map((a) => a.id).join(', ') || 'none'})` };
  return { adapter: declaredAdapter(d), error: null };
}

/** An adapter by id, from the built in one or the policy's declarations; null when there is none. */
export function findAdapter(models: ModelsSection | null | undefined, id: string, claude: { command?: string; permissionMode?: string } = {}): Adapter | null {
  if (id === CLAUDE_ID) return claudeAdapter(claude.command, claude.permissionMode);
  if (id === DROID_ID) return droidAdapter();
  const d = models?.adapters.find((a) => a.id === id);
  return d ? declaredAdapter(d) : null;
}

export interface Invocation {
  command: string;
  args: string[];
}

/** The command line for one run: the adapter's own arguments, then the model flag and effort flag when the adapter has them and a value is chosen, then the cost flag. */
export function invocation(a: Adapter, o: { model?: string | null; effort?: string | null; maxUsd?: number | null } = {}): Invocation {
  const args = [...a.args];
  if (o.model && a.modelFlag) args.push(a.modelFlag, o.model);
  if (o.effort && a.effortFlag) args.push(a.effortFlag, o.effort);
  if (o.maxUsd && a.budgetFlag) args.push(a.budgetFlag, String(o.maxUsd));
  return { command: a.command, args };
}

/** The newest price for a model set on or before `date`, or null. A price never applies to a day before it was set. */
export function priceFor(prices: readonly PriceEntry[], model: string, date: string): PriceEntry | null {
  let best: PriceEntry | null = null;
  for (const p of prices) if (p.model === model && p.date <= date && (!best || p.date > best.date)) best = p;
  return best;
}

/**
 * Fills the cost of a run the assistant reported no cost for, from the user's dated price table. A cost read from a price is an estimate, so
 * `costEstimated` stays true. With no price for the model on that day, nothing is invented: the cost stays null and estimated.
 */
export function applyPrices(usage: UsageFacts, prices: readonly PriceEntry[], date: string, modelHint?: string | null): UsageFacts {
  if (usage.costUsd !== null) return usage;
  const model = usage.model ?? modelHint ?? null;
  if (!model || !usage.tokens) return usage;
  const p = priceFor(prices, model, date);
  if (!p) return usage;
  const t = usage.tokens;
  const m = p.per_million;
  const cost = (t.new * m.new + t.cached * m.cached + t.cacheWritten * m.cache_written + t.output * m.output) / 1_000_000;
  return { ...usage, costUsd: Math.round(cost * 1e6) / 1e6, costEstimated: true };
}
