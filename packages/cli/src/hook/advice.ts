import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import { CONTEXT_DEFAULTS, readModels, type ContextDecl, type PriceEntry } from '../route/models.js';
import { StreamMeter } from '../work/context.js';
import { HANDOFF_FILE } from '../work/handoff.js';
import { readTranscriptTail } from './transcript.js';

/**
 * Advice for a person's own interactive session (wp-201 33.11). A UserPromptSubmit hook reads the session's transcript, measures
 * the context of the last turn and the cost of the turns with the same meter the workers use (work/context.ts), and when the session
 * is near or past its limit it prints one line to the person: compact now, or start fresh from a handoff.
 *
 * It only reads and advises. It never ends a session, never blocks or changes a prompt or a tool call, never writes a file (the
 * handoff is something the person asks for), and prints no decision field. The limits are the `models.context` section of POLICY.md
 * (the window, the share, the cost multiple), with the same defaults a worker has. A transcript it cannot read gives no advice.
 */

export interface Advice {
  kind: 'near' | 'compact' | 'fresh';
  /** The line printed to the person. */
  message: string;
  /** The context of the last turn over the window, 0 to 1 and more. */
  share: number;
  turns: number;
  /** Dollars for the session so far from the price table, or null without a price. */
  costUsd: number | null;
}

export interface AdviceOptions {
  limits?: Partial<Pick<ContextDecl, 'window_tokens' | 'max_share' | 'cost_per_turn_multiple'>>;
  prices?: readonly PriceEntry[];
  date?: string;
}

/** Share of the limit at which the first warning comes. */
const NEAR = 0.8;
/** Past the limit by this much of the window, the advice is a fresh start and not a compact. */
const FRESH_MARGIN = 0.25;

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** Lines of a subagent's own context are left out: they are not the session's. */
const mainLines = (text: string): string => text.split('\n').filter((l) => !l.includes('"isSidechain":true')).join('\n');

/** The advice for the text of a session transcript, or null when the session is well inside its limits or has no turns. Pure. */
export function adviseSession(transcript: string, o: AdviceOptions = {}): Advice | null {
  const limits = { window_tokens: CONTEXT_DEFAULTS.window_tokens, max_share: CONTEXT_DEFAULTS.max_share, cost_per_turn_multiple: CONTEXT_DEFAULTS.cost_per_turn_multiple, ...o.limits };
  const meter = StreamMeter.of(mainLines(transcript));
  const turns = meter.perTurn(o.prices ?? [], o.date);
  const last = turns[turns.length - 1];
  if (!last) return null;
  const share = last.contextTokens / limits.window_tokens;
  const usage = meter.usage(o.prices ?? [], o.date);
  const hit = meter.check(limits, o.prices ?? [], o.date);
  const spent = usage.costUsd === null ? '' : ` The session has cost about $${usage.costUsd.toFixed(2)} so far.`;
  const base = { share, turns: turns.length, costUsd: usage.costUsd };
  if (hit) {
    const fresh = hit.kind === 'cost-per-turn' || share >= Math.min(1, limits.max_share + FRESH_MARGIN);
    if (fresh) {
      return { kind: 'fresh', ...base, message: `policyascode advice: ${hit.reason}. Start fresh from a handoff. Ask for a handoff with the sections Done, Remaining, Files and Decisions, save it as ${HANDOFF_FILE}, and begin a new session that reads only that file and the task.${spent} This is advice only: nothing was changed and the session goes on.` };
    }
    return { kind: 'compact', ...base, message: `policyascode advice: ${hit.reason}. Compact now (/compact), and say what to keep: the task, the files in play and the decisions made.${spent} This is advice only: nothing was changed and the session goes on.` };
  }
  if (share >= limits.max_share * NEAR) {
    return { kind: 'near', ...base, message: `policyascode advice: the context is at ${pct(share)} of the ${limits.window_tokens} token window, close to the limit of ${pct(limits.max_share)}. Plan to compact at a good stopping point.${spent}` };
  }
  return null;
}

/** The limits and prices of the repo's POLICY.md models section, or empty when it has none or cannot be read. */
export function adviceOptionsFor(root: string, policyFile = 'POLICY.md'): AdviceOptions {
  try {
    const file = join(root, policyFile);
    if (!existsSync(file)) return {};
    const models = readModels(parsePolicy(readFileSync(file, 'utf8')).frontMatter);
    return { ...(models?.context ? { limits: models.context } : {}), ...(models?.prices ? { prices: models.prices } : {}) };
  } catch {
    return {};
  }
}

/**
 * What the UserPromptSubmit hook prints for one event: a `systemMessage` with the advice, shown to the person, or an empty string.
 * Nothing else is ever printed, so the prompt goes through as it was.
 */
export function adviceOutput(input: Record<string, unknown>, root: string, policyFile?: string): string {
  const path = typeof input.transcript_path === 'string' ? input.transcript_path : undefined;
  if (!path) return '';
  const text = readTranscriptTail(path);
  if (text === undefined) return '';
  const a = adviseSession(text, adviceOptionsFor(root, policyFile));
  return a ? JSON.stringify({ systemMessage: a.message }) : '';
}
