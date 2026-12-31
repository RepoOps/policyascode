import { priceFor } from '../route/adapter.js';
import type { ContextDecl, PriceEntry } from '../route/models.js';
import type { UsageFacts } from './record.js';

/**
 * The context measures of one run, read from the stream the assistant printed (`claude -p --output-format stream-json --verbose`): the
 * size of the context on each turn, the cache hit rate, the cost of each turn, and the biggest contributors (the fixed floor, big tool
 * outputs, files read more than once), with the share of the tokens spent on things that were never used again.
 *
 * The stream gives exact token counts for each turn and the text of each tool result. A tool result's size in tokens is not in the stream, so it is
 * estimated as one token for every four characters, and the measures that rest on it say so. A turn is one model response; the stream may
 * repeat a response's usage on each content block, so a response counts once, by its message id.
 *
 * "Never used again" is judged only where it can be judged from the stream: a file read whose path no later message mentions, and a file
 * read again after it was already in the context (the earlier copy is dead weight). Other tool outputs are not judged, so the share is a
 * floor, not the whole waste. The share is taken over the tokens the run carried: each token in the context counts once for every turn
 * it stays in.
 */

export const CHARS_PER_TOKEN = 4;
export const estimateTokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

export interface Turn {
  index: number;
  model: string | null;
  /** The whole prompt of the turn: new input, cache reads and cache writes. */
  contextTokens: number;
  newTokens: number;
  cachedTokens: number;
  cacheWrittenTokens: number;
  outputTokens: number;
  /** Cache reads over the whole prompt, 0 to 1. */
  cacheHitRate: number;
  /** Dollars for the turn from the price table, or null when there is no price for its model. */
  costUsd: number | null;
}

export interface ToolOutput {
  tool: string;
  /** The file path for a read, else the first short argument. */
  target: string | null;
  tokens: number;
  turn: number;
}

export interface RepeatedRead {
  path: string;
  count: number;
  /** Tokens of the copies after the first. */
  wastedTokens: number;
}

export interface Contributor {
  kind: 'floor' | 'tool-output' | 'repeated-read';
  label: string;
  tokens: number;
}

export interface ContextMeasures {
  turns: number;
  perTurn: Turn[];
  peakContextTokens: number;
  lastContextTokens: number;
  /** Cache reads over all input, over the whole run. null with no turns. */
  cacheHitRate: number | null;
  /** The tokens of the first turn, the fixed floor of the session. null with no turns. */
  floorTokens: number | null;
  /** Dollars summed over the turns that have a price; null when none has. */
  costUsd: number | null;
  /** The mean cost of a turn over the turns that have a price. */
  costPerTurn: number | null;
  contributors: Contributor[];
  repeatedReads: RepeatedRead[];
  /** Tokens carried that were never used again, over all tokens carried. null with no turns. */
  unusedShare: number | null;
  unusedTokens: number;
  carriedTokens: number;
  /** Tool result sizes are estimates of one token per four characters. */
  toolSizesEstimated: true;
}

interface RawTurn { id: string; model: string | null; usage: { n: number; c: number; w: number; o: number }; texts: string[]; reads: { id: string; path: string }[]; tools: { id: string; name: string; target: string | null }[] }

interface Result { id: string; tokens: number; turn: number }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const READ_TOOLS = new Set(['Read', 'NotebookRead']);

function targetOf(name: string, input: unknown): string | null {
  if (!isMap(input)) return null;
  const v = input.file_path ?? input.path ?? input.notebook_path ?? input.pattern ?? input.command ?? input.url;
  return typeof v === 'string' ? v.slice(0, 200) : null;
}

function resultChars(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (Array.isArray(content)) return content.reduce((s: number, b) => s + (isMap(b) && typeof b.text === 'string' ? b.text.length : 0), 0);
  return 0;
}

/** Reads a stream, one JSON object a line, and keeps going past a line that is not JSON. */
export class StreamMeter {
  private buffer = '';
  private turns: RawTurn[] = [];
  private byId = new Map<string, RawTurn>();
  private results: (Result & { name: string; target: string | null })[] = [];
  private toolById = new Map<string, { name: string; target: string | null; turn: number }>();
  /** Text of each assistant message, in order, with the turn it came in: what later messages mention. */
  private mentions: { turn: number; text: string }[] = [];

  /** Adds what the assistant printed since the last call. A line that is not whole yet waits for the rest. */
  push(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const l of lines) this.line(l);
  }

  /** The whole text at once, including a last line with no newline. */
  static of(text: string): StreamMeter {
    const m = new StreamMeter();
    m.push(text.endsWith('\n') ? text : `${text}\n`);
    return m;
  }

  private line(raw: string): void {
    const s = raw.trim();
    if (!s.startsWith('{')) return;
    let v: unknown;
    try {
      v = JSON.parse(s);
    } catch {
      return;
    }
    if (!isMap(v)) return;
    if (v.type === 'assistant' && isMap(v.message)) this.assistant(v.message);
    else if (v.type === 'user' && isMap(v.message) && Array.isArray(v.message.content)) {
      for (const b of v.message.content) {
        if (!isMap(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
        const t = this.toolById.get(b.tool_use_id);
        this.results.push({ id: b.tool_use_id, tokens: estimateTokens(resultChars(b.content)), turn: this.turns.length, name: t?.name ?? 'unknown', target: t?.target ?? null });
      }
    }
  }

  private assistant(m: Record<string, unknown>): void {
    const id = typeof m.id === 'string' ? m.id : `turn-${this.turns.length + 1}`;
    let t = this.byId.get(id);
    if (!t) {
      t = { id, model: typeof m.model === 'string' ? m.model : null, usage: { n: 0, c: 0, w: 0, o: 0 }, texts: [], reads: [], tools: [] };
      this.byId.set(id, t);
      this.turns.push(t);
    }
    if (isMap(m.usage)) {
      const u = m.usage;
      // the usage repeats on each block of one response: keep the largest figure seen
      t.usage = { n: Math.max(t.usage.n, num(u.input_tokens)), c: Math.max(t.usage.c, num(u.cache_read_input_tokens)), w: Math.max(t.usage.w, num(u.cache_creation_input_tokens)), o: Math.max(t.usage.o, num(u.output_tokens)) };
    }
    const turnNo = this.turns.indexOf(t) + 1;
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (!isMap(b)) continue;
        if (b.type === 'text' && typeof b.text === 'string') this.mentions.push({ turn: turnNo, text: b.text });
        if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
          const target = targetOf(b.name, b.input);
          t.tools.push({ id: b.id, name: b.name, target });
          this.toolById.set(b.id, { name: b.name, target, turn: turnNo });
          if (isMap(b.input)) this.mentions.push({ turn: turnNo, text: JSON.stringify(b.input) });
          if (READ_TOOLS.has(b.name) && target) t.reads.push({ id: b.id, path: target });
        }
      }
    }
  }

  get turnCount(): number {
    return this.turns.length;
  }

  /** The turns so far, with costs from the price table when it has the model's price for `date`. */
  perTurn(prices: readonly PriceEntry[] = [], date = '9999-12-31'): Turn[] {
    return this.turns.map((t, i) => {
      const ctx = t.usage.n + t.usage.c + t.usage.w;
      const p = t.model ? priceFor(prices, t.model, date) : null;
      const cost = p ? (t.usage.n * p.per_million.new + t.usage.c * p.per_million.cached + t.usage.w * p.per_million.cache_written + t.usage.o * p.per_million.output) / 1_000_000 : null;
      return { index: i + 1, model: t.model, contextTokens: ctx, newTokens: t.usage.n, cachedTokens: t.usage.c, cacheWrittenTokens: t.usage.w, outputTokens: t.usage.o, cacheHitRate: ctx > 0 ? t.usage.c / ctx : 0, costUsd: cost === null ? null : Math.round(cost * 1e6) / 1e6 };
    });
  }

  measures(o: { prices?: readonly PriceEntry[]; date?: string; floorTokens?: number | null; top?: number } = {}): ContextMeasures {
    const turns = this.perTurn(o.prices, o.date);
    const top = o.top ?? 5;
    const ctxSum = turns.reduce((s, t) => s + t.contextTokens, 0);
    const cachedSum = turns.reduce((s, t) => s + t.cachedTokens, 0);
    const costed = turns.filter((t) => t.costUsd !== null);
    const cost = costed.reduce((s, t) => s + t.costUsd!, 0);

    // files read more than once: the copies after the first were already in the context
    const reads = this.results.filter((r) => READ_TOOLS.has(r.name) && r.target);
    const byPath = new Map<string, typeof reads>();
    for (const r of reads) byPath.set(r.target!, [...(byPath.get(r.target!) ?? []), r]);
    const repeatedReads: RepeatedRead[] = [...byPath.entries()]
      .filter(([, rs]) => rs.length > 1)
      .map(([path, rs]) => ({ path, count: rs.length, wastedTokens: rs.slice(1).reduce((s, r) => s + r.tokens, 0) }))
      .sort((a, b) => b.wastedTokens - a.wastedTokens || a.path.localeCompare(b.path));

    // tokens never used again: the earlier copies of a re-read file, and a read whose path nothing later mentions
    const total = turns.length;
    let unused = 0;
    const carried = ctxSum;
    const dead = new Set<string>();
    for (const rs of byPath.values()) for (const r of rs.slice(0, -1)) dead.add(r.id);
    for (const r of reads) {
      const later = this.mentions.some((m) => m.turn > r.turn && m.text.includes(r.target!));
      const reread = (byPath.get(r.target!)?.length ?? 0) > 1;
      // a path that a later message mentions was used again; one read again is judged by its later copy
      if (!later && !reread) dead.add(r.id);
    }
    for (const r of reads) {
      if (!dead.has(r.id)) continue;
      unused += r.tokens * Math.max(0, total - r.turn + 1);
    }

    const floor = o.floorTokens ?? turns[0]?.contextTokens ?? null;
    const contributors: Contributor[] = [];
    if (floor !== null) contributors.push({ kind: 'floor', label: o.floorTokens != null ? 'the fixed floor (measured by work floor)' : 'the first turn: the fixed floor', tokens: floor });
    for (const r of [...this.results].sort((a, b) => b.tokens - a.tokens).slice(0, top)) contributors.push({ kind: 'tool-output', label: `${r.name}${r.target ? ` ${r.target}` : ''} (turn ${r.turn}, estimated)`, tokens: r.tokens });
    for (const r of repeatedReads.slice(0, top)) contributors.push({ kind: 'repeated-read', label: `${r.path} read ${r.count} times`, tokens: r.wastedTokens });
    contributors.sort((a, b) => b.tokens - a.tokens);

    return {
      turns: turns.length,
      perTurn: turns,
      peakContextTokens: turns.reduce((m, t) => Math.max(m, t.contextTokens), 0),
      lastContextTokens: turns[turns.length - 1]?.contextTokens ?? 0,
      cacheHitRate: ctxSum > 0 ? cachedSum / ctxSum : null,
      floorTokens: floor,
      costUsd: costed.length ? Math.round(cost * 1e6) / 1e6 : null,
      costPerTurn: costed.length ? Math.round((cost / costed.length) * 1e6) / 1e6 : null,
      contributors,
      repeatedReads,
      unusedShare: carried > 0 ? Math.min(1, unused / carried) : null,
      unusedTokens: unused,
      carriedTokens: carried,
      toolSizesEstimated: true,
    };
  }

  /**
   * What the turns so far used and cost, for a session that was stopped before it printed its result line. The tokens are the sums over the
   * turns, and the cost comes from the price table, so it is an estimate. With no turn, nothing is known.
   */
  usage(prices: readonly PriceEntry[] = [], date = '9999-12-31'): UsageFacts {
    const turns = this.perTurn(prices, date);
    if (turns.length === 0) return { model: null, effort: null, turns: null, tokens: null, costUsd: null, costEstimated: true };
    const costed = turns.filter((t) => t.costUsd !== null);
    return {
      model: turns[turns.length - 1]!.model, effort: null, turns: turns.length,
      tokens: { new: turns.reduce((s, t) => s + t.newTokens, 0), cached: turns.reduce((s, t) => s + t.cachedTokens, 0), cacheWritten: turns.reduce((s, t) => s + t.cacheWrittenTokens, 0), output: turns.reduce((s, t) => s + t.outputTokens, 0) },
      costUsd: costed.length === turns.length ? Math.round(costed.reduce((s, t) => s + t.costUsd!, 0) * 1e6) / 1e6 : null, costEstimated: true,
    };
  }

  /** The last assistant text so far: what the worker was doing, for a handoff the dispatcher writes. */
  lastText(): string {
    for (let i = this.mentions.length - 1; i >= 0; i--) {
      const m = this.mentions[i]!;
      if (!m.text.startsWith('{')) return m.text.slice(0, 1500);
    }
    return '';
  }

  /**
   * Whether the run passed a limit: the last turn used more than the allowed share of the window, or its cost grew past a multiple of its
   * start. The start is the second turn, because the first one writes the floor to the cache. The cost test needs a price and four turns.
   */
  check(limits: Pick<ContextDecl, 'window_tokens' | 'max_share' | 'cost_per_turn_multiple'>, prices: readonly PriceEntry[] = [], date = '9999-12-31'): LimitHit | null {
    const turns = this.perTurn(prices, date);
    const last = turns[turns.length - 1];
    if (!last) return null;
    const share = last.contextTokens / limits.window_tokens;
    if (share >= limits.max_share) return { kind: 'window', reason: `the context reached ${(share * 100).toFixed(0)}% of the ${limits.window_tokens} token window, past the limit of ${(limits.max_share * 100).toFixed(0)}%`, turn: last.index };
    const start = turns[1];
    if (turns.length >= 4 && start?.costUsd && last.costUsd !== null && last.costUsd >= start.costUsd * limits.cost_per_turn_multiple) {
      return { kind: 'cost-per-turn', reason: `a turn costs $${last.costUsd.toFixed(4)}, ${(last.costUsd / start.costUsd).toFixed(1)} times the $${start.costUsd.toFixed(4)} it started at, past the limit of ${limits.cost_per_turn_multiple} times`, turn: last.index };
    }
    return null;
  }
}

export interface LimitHit {
  kind: 'window' | 'cost-per-turn';
  reason: string;
  turn: number;
}

export function parseStream(text: string, o: Parameters<StreamMeter['measures']>[0] = {}): ContextMeasures {
  return StreamMeter.of(text).measures(o);
}

/** A short form of the measures for the factory record. */
export interface ContextSummary {
  turns: number;
  peakContextTokens: number;
  cacheHitRate: number | null;
  floorTokens: number | null;
  costPerTurn: number | null;
  unusedShare: number | null;
  repeatedReads: number;
}

export const summarize = (m: ContextMeasures): ContextSummary => ({ turns: m.turns, peakContextTokens: m.peakContextTokens, cacheHitRate: m.cacheHitRate, floorTokens: m.floorTokens, costPerTurn: m.costPerTurn, unusedShare: m.unusedShare, repeatedReads: m.repeatedReads.length });
