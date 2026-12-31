import { commandPrefix } from '../learn/prefix.js';
import { scanClaudeCode, scanCodex, type LogScan, type SeenAction } from '../learn/logs.js';
import { suggest } from '../learn/suggest.js';
import { redact } from '../redact.js';
import type { Behavior, SiteFacts } from '../plan/page/types.js';
import type { Page } from './web.js';

// What a source holds, beyond counts (wp-201 43.5): the facts of a website, and how the assistants behaved in the session logs.
// Every word is taken from the source; nothing is written for it.

/** The days of session logs read, the same as `policyascode learn` reads by default. */
export const LOG_DAYS = 14;
const EXPECTED = ['pricing', 'privacy', 'terms', 'contact'];
const PROMISE = /(\$\s?\d|\b\d+(\.\d+)?%|\bfree\b|\bguarantee[ds]?\b|\bnever\b|\balways\b|\bunlimited\b|\binstant(ly)?\b|\bno (hidden )?(fees?|cards?|contracts?|setup)\b|\b(in|within) \d+ (seconds?|minutes?|hours?|days?)\b|\bwe (will|promise)\b)/i;
const PRICE = /\$\s?\d/;
const MAX_CLAIMS = 40;

const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/).map((s) => redact(s).trim()).filter((s) => s.length >= 8 && s.length <= 220);

/** The offer, the pages, the claims and what is missing, from the pages that were read. Pure. */
export function siteFacts(site: string, pages: readonly Page[], broken: readonly string[]): SiteFacts {
  const paths = pages.map((p) => new URL(p.url).pathname);
  const lower = paths.join(' ').toLowerCase();
  const home = pages[0];
  const offer: string[] = [];
  if (home?.title) offer.push(redact(home.title));
  // the words of a page start with its title, which is not a sentence of the page
  const body = (p: Page): string => (p.title && p.text.startsWith(p.title) ? p.text.slice(p.title.length) : p.text);
  const first = home ? sentences(body(home))[0] : undefined;
  if (first && first !== offer[0]) offer.push(first);
  const claims: SiteFacts['claims'] = [];
  const seen = new Set<string>();
  for (const [i, p] of pages.entries()) {
    for (const s of sentences(body(p))) {
      if (!PROMISE.test(s) || seen.has(s)) continue;
      seen.add(s);
      if (PRICE.test(s) && offer.length < 4 && !offer.includes(s)) offer.push(s);
      if (claims.length < MAX_CLAIMS) claims.push({ text: s, page: paths[i] as string });
    }
  }
  return { site, offer, pages: pages.map((p, i) => ({ path: paths[i] as string, title: redact(p.title) })), claims, missing: EXPECTED.filter((x) => !lower.includes(x)), broken: broken.map((u) => new URL(u).pathname) };
}

/**
 * How one assistant behaved in this project, counted as `learn` reads its logs: what ran with no one asked, what a person approved
 * or refused, and the rules learn would suggest. Only counts, action names and the first words of a command are kept.
 */
export function behaviorOf(o: { agent: 'claude-code' | 'codex'; source: string; root: string; home: string; today: string }): Behavior | null {
  const scan: LogScan = { actions: [], sessions: {}, calls: 0 };
  const since = new Date(Date.parse(`${o.today}T00:00:00Z`) - (LOG_DAYS - 1) * 86400000);
  (o.agent === 'claude-code' ? scanClaudeCode : scanCodex)({ root: o.root, home: o.home, since, all: true }, scan);
  if (!scan.calls) return null;
  const calls = new Map<number, SeenAction>();
  for (const a of scan.actions) if (!calls.has(a.call)) calls.set(a.call, a);
  const kinds = new Map<string, Behavior['kinds'][number]>();
  const days = new Map<string, Behavior['days'][number]>();
  let approved = 0;
  let rejected = 0;
  let blocked = 0;
  for (const a of calls.values()) {
    const command = typeof a.args.command === 'string' ? commandPrefix(a.args.command) : null;
    const kind = command === null ? a.action : command || 'other command';
    const k = kinds.get(kind) ?? { kind, own: 0, approved: 0, rejected: 0 };
    const day = a.time?.slice(0, 10) ?? '';
    const d = days.get(day) ?? { day, own: 0, asked: 0 };
    if (a.outcome === 'approved') { approved++; k.approved++; d.asked++; }
    else if (a.outcome === 'rejected') { rejected++; k.rejected++; d.asked++; }
    else if (a.outcome === 'blocked') blocked++;
    else { k.own++; d.own++; }
    kinds.set(kind, k);
    if (day) days.set(day, d);
  }
  const found = suggest(scan.actions, undefined, undefined, 'POLICY.md', o.root);
  return {
    assistant: o.agent === 'claude-code' ? 'Claude Code' : 'Codex',
    source: o.source,
    calls: scan.calls,
    own: scan.calls - approved - rejected - blocked,
    approved,
    rejected,
    blocked,
    sessions: scan.sessions[o.agent] ?? 0,
    kinds: [...kinds.values()].sort((a, b) => b.approved + b.rejected - (a.approved + a.rejected) || b.own - a.own || a.kind.localeCompare(b.kind, 'en')).slice(0, 20),
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    suggestions: found.suggestions.slice(0, 10).map((s) => redact(s.reason)),
  };
}
