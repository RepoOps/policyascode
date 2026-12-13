/**
 * The `gtm` section of POLICY.md (spec 0.2, section schema gtm/v1): routing rules that a sales
 * tool runs in code before any model call. The CLI checks the section's shape, merges it across
 * an extends chain (a folder file may only add rules that do less), runs its tests, and the
 * `salesascode` target compiles it to the rule set the Sales as Code router reads.
 *
 * Nothing here calls a model. `routeItem` is the reference router: an item a rule decides gets
 * that rule's action, and only an item no rule decides goes on to a model.
 */

import { createHash } from 'node:crypto';
import { checkExpr, evaluateExpr, parseExpr, rootNames, ExprError, type Expr } from '../eval/expr.js';

export const GTM_SCHEMA = 'gtm/v1';

/** The kinds of item a rule can match. */
export const GTM_ITEM_KINDS = ['inbound', 'outbound', '*'] as const;
export type GtmItemKind = (typeof GTM_ITEM_KINDS)[number];

/** What a rule does with an item it decides. */
export const GTM_ACTIONS = ['route', 'reply', 'nurture', 'merge', 'drop', 'hold_enrichment', 'stop'] as const;
export type GtmActionType = (typeof GTM_ACTIONS)[number];

/**
 * The actions a folder file may use: each one sends nothing and spends nothing, so a folder
 * rule can only make the router do less than the org file says.
 */
export const GTM_OVERLAY_ACTIONS: readonly GtmActionType[] = ['merge', 'drop', 'hold_enrichment', 'stop'];

/** Where `route` may send an item. */
export const GTM_ROUTE_TARGETS = ['opportunity_owner', 'account_owner', 'customer_success', 'support', 'sales'] as const;
const ROUTE_TO = /^(opportunity_owner|account_owner|customer_success|support|sales|queue:[a-z0-9][a-z0-9_-]{0,62}|group:[A-Za-z0-9_.@+-]{1,120})$/;
const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const ID = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const LIST_ITEM = /^[^\s]{1,253}$/;

/** The names a `when` may start with. */
export const GTM_ROOTS = ['item', 'lists'] as const;

/**
 * The item facts a router fills in. A path outside this list is an error, so a typing mistake
 * cannot leave a rule that never fires. `item.fields.<name>` holds a tool's own fields.
 */
export const GTM_ITEM_FACTS = [
  'id',
  'kind',
  'channel',
  'topic',
  'touches',
  'person',
  'person.email',
  'person.email_domain',
  'person.free_email',
  'person.title',
  'person.days_since_last_item',
  'account',
  'account.name',
  'account.domain',
  'account.employees',
  'account.fit',
  'account.customer',
  'account.open_opportunity',
  'account.known',
  'fields',
] as const;

export const MAX_GTM_RULES = 200;
const MAX_LISTS = 50;
const MAX_LIST_ITEMS = 5000;
const MAX_NOTE = 200;
const MAX_WHEN = 2000;
const MAX_VERSION = 1_000_000;

export interface GtmAction {
  type: GtmActionType;
  /** route: who gets the item. */
  to?: string;
  /** reply: the template the reply uses. */
  template?: string;
  /** nurture: the program the person joins. */
  program?: string;
}

export interface GtmRule {
  id: string;
  /** Rises by one or more with every change to the rule's match, action or the lists it reads. */
  version: number;
  match: { item: GtmItemKind; when?: string };
  action: GtmAction;
  note?: string;
}

export interface GtmTest {
  name?: string;
  item: Record<string, unknown>;
  /** The id of the rule that should decide the item, or `model` when no rule should. */
  expect: string;
}

export interface GtmSection {
  schema: string;
  lists?: Record<string, string[]>;
  rules?: GtmRule[];
  tests?: GtmTest[];
}

export interface MergedGtmRule extends GtmRule {
  /** sha256 of the match, the action and the lists the rule reads. */
  fingerprint: string;
  file: string;
  policy: string;
}

export interface MergedGtm {
  schema: string;
  lists: Record<string, string[]>;
  /** Folder file rules first (deepest file first), then the org file's, each in file order. */
  rules: MergedGtmRule[];
  tests: GtmTest[];
}

/** The part of a rule set the router needs. The compiled file has this shape. */
export interface GtmRuleSet {
  lists?: Record<string, string[]>;
  rules: Array<Pick<GtmRule, 'id' | 'version' | 'match' | 'action'>>;
}

export type GtmDecision =
  | { decided: true; rule: string; version: number; action: GtmAction }
  | { decided: false; rule: null };

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Shape problems in a `gtm` section, each a sentence that names the field. */
export function checkGtm(value: unknown, opts: { overlay?: boolean } = {}): string[] {
  const out: string[] = [];
  if (!isMap(value)) return ['gtm must be a map with schema, lists, rules and tests'];
  for (const k of Object.keys(value)) {
    if (!['schema', 'lists', 'rules', 'tests'].includes(k)) out.push(`gtm has no field "${k}"; the fields are schema, lists, rules, tests`);
  }
  if (value.schema !== GTM_SCHEMA) out.push(`gtm.schema must be "${GTM_SCHEMA}"`);

  const lists = value.lists;
  if (lists !== undefined) {
    if (!isMap(lists)) out.push('gtm.lists must be a map of list name to a list of values');
    else {
      const names = Object.keys(lists);
      if (names.length > MAX_LISTS) out.push(`gtm.lists has ${names.length} lists; at most ${MAX_LISTS}`);
      for (const [name, items] of Object.entries(lists)) {
        const path = `gtm.lists.${name}`;
        if (!NAME.test(name)) out.push(`${path}: a list name is lower case letters, digits, _ and -`);
        if (!Array.isArray(items)) out.push(`${path} must be a list of values`);
        else if (items.length > MAX_LIST_ITEMS) out.push(`${path} has ${items.length} values; at most ${MAX_LIST_ITEMS}`);
        else items.forEach((x, i) => typeof x === 'string' && LIST_ITEM.test(x) ? undefined : out.push(`${path}[${i}] must be text with no spaces, such as a domain`));
      }
    }
  }

  const rules = value.rules;
  if (rules !== undefined) {
    if (!Array.isArray(rules)) out.push('gtm.rules must be a list');
    else {
      if (rules.length > MAX_GTM_RULES) out.push(`gtm.rules has ${rules.length} rules; at most ${MAX_GTM_RULES}`);
      const seen = new Set<string>();
      rules.forEach((r, i) => {
        const id = isMap(r) && typeof r.id === 'string' ? r.id : undefined;
        if (id && seen.has(id)) out.push(`gtm.rules[${i}]: the id "${id}" is used twice`);
        if (id) seen.add(id);
        out.push(...checkRule(r, `gtm.rules[${i}]${id ? ` (${id})` : ''}`, opts.overlay === true));
      });
    }
  }

  const tests = value.tests;
  if (tests !== undefined) {
    if (!Array.isArray(tests)) out.push('gtm.tests must be a list');
    else
      tests.forEach((t, i) => {
        const path = `gtm.tests[${i}]`;
        if (!isMap(t)) return out.push(`${path} must be a map with item and expect`);
        for (const k of Object.keys(t)) if (!['name', 'item', 'expect'].includes(k)) out.push(`${path} has no field "${k}"; the fields are name, item, expect`);
        if (t.name !== undefined && typeof t.name !== 'string') out.push(`${path}.name must be text`);
        if (!isMap(t.item)) out.push(`${path}.item must be a map of item facts`);
        else if (!GTM_ITEM_KINDS.includes(t.item.kind as GtmItemKind) || t.item.kind === '*') out.push(`${path}.item.kind must be inbound or outbound`);
        if (typeof t.expect !== 'string' || !(t.expect === 'model' || ID.test(t.expect))) out.push(`${path}.expect must be a rule id, or model when no rule should decide`);
        return undefined;
      });
  }
  return out;
}

function checkRule(r: unknown, path: string, overlay: boolean): string[] {
  const out: string[] = [];
  if (!isMap(r)) return [`${path} must be a map with id, version, match and action`];
  for (const k of Object.keys(r)) if (!['id', 'version', 'match', 'action', 'note'].includes(k)) out.push(`${path} has no field "${k}"; the fields are id, version, match, action, note`);
  if (typeof r.id !== 'string' || !ID.test(r.id)) out.push(`${path}.id must be lower case letters, digits, _ and -, up to 80 characters`);
  if (typeof r.version !== 'number' || !Number.isInteger(r.version) || r.version < 1 || r.version > MAX_VERSION) out.push(`${path}.version must be a whole number from 1, raised with every change to the rule`);
  if (r.note !== undefined && (typeof r.note !== 'string' || r.note.length > MAX_NOTE)) out.push(`${path}.note must be text of up to ${MAX_NOTE} characters`);

  const m = r.match;
  if (!isMap(m)) out.push(`${path}.match must be a map with item and when`);
  else {
    for (const k of Object.keys(m)) if (!['item', 'when'].includes(k)) out.push(`${path}.match has no field "${k}"; the fields are item, when`);
    if (!GTM_ITEM_KINDS.includes(m.item as GtmItemKind)) out.push(`${path}.match.item must be inbound, outbound or *`);
    if (m.when !== undefined) {
      if (typeof m.when !== 'string' || m.when.trim() === '' || m.when.length > MAX_WHEN) out.push(`${path}.match.when must be an expression of up to ${MAX_WHEN} characters`);
      else out.push(...whenProblems(m.when).map((p) => `${path}.match.when: ${p}`));
    }
  }

  const a = r.action;
  if (!isMap(a)) out.push(`${path}.action must be a map with a type`);
  else {
    const type = a.type as GtmActionType;
    if (!GTM_ACTIONS.includes(type)) out.push(`${path}.action.type must be ${GTM_ACTIONS.join(', ')}`);
    const allowed = ['type', ...(type === 'route' ? ['to'] : type === 'reply' ? ['template'] : type === 'nurture' ? ['program'] : [])];
    for (const k of Object.keys(a)) if (!allowed.includes(k)) out.push(`${path}.action: "${k}" does not go with type ${String(a.type)}`);
    if (type === 'route' && (typeof a.to !== 'string' || !ROUTE_TO.test(a.to))) out.push(`${path}.action.to must be ${GTM_ROUTE_TARGETS.join(', ')}, queue:<name> or group:<name>`);
    if (type === 'reply' && (typeof a.template !== 'string' || !NAME.test(a.template))) out.push(`${path}.action.template must name a reply template: lower case letters, digits, _ and -`);
    if (type === 'nurture' && a.program !== undefined && (typeof a.program !== 'string' || !NAME.test(a.program))) out.push(`${path}.action.program must be lower case letters, digits, _ and -`);
    if (overlay && GTM_ACTIONS.includes(type) && !GTM_OVERLAY_ACTIONS.includes(type)) {
      out.push(`${path}.action.type is ${type}, but this file extends another; a folder file may only use ${GTM_OVERLAY_ACTIONS.join(', ')}, which send nothing and spend nothing`);
    }
  }
  return out;
}

/** Parse and check a `when`: known names, known item facts. */
function whenProblems(when: string): string[] {
  let e: Expr;
  try {
    e = parseExpr(when);
  } catch (err) {
    return [err instanceof ExprError ? err.message : String(err)];
  }
  const out = checkExpr(e, '0.2', GTM_ROOTS).map((x) => x.message);
  for (const p of itemPaths(e)) {
    if (p === '' || p.startsWith('fields.') || (GTM_ITEM_FACTS as readonly string[]).includes(p)) continue;
    out.push(`item.${p} is not an item fact; the facts are ${GTM_ITEM_FACTS.map((f) => `item.${f}`).join(', ')} and item.fields.<name>`);
  }
  return out;
}

/** The dotted paths under `item` an expression reads, without the leading `item.`. */
function itemPaths(e: Expr): string[] {
  const out: string[] = [];
  const walk = (n: Expr): void => {
    if (n.kind === 'member' || n.kind === 'ident') {
      const parts: string[] = [];
      let cur: Expr = n;
      while (cur.kind === 'member') {
        parts.unshift(cur.name);
        cur = cur.object;
      }
      if (cur.kind === 'ident') {
        if (cur.name === 'item') out.push(parts.join('.'));
        return;
      }
      walk(cur);
      return;
    }
    if (n.kind === 'index') {
      walk(n.object);
      walk(n.index);
    } else if (n.kind === 'unary') walk(n.arg);
    else if (n.kind === 'list') n.items.forEach(walk);
    else if (n.kind === 'binary') {
      walk(n.left);
      walk(n.right);
    } else if (n.kind === 'call') {
      if (n.target) walk(n.target);
      n.args.forEach(walk);
    }
  };
  walk(e);
  return out;
}

/** The list names a `when` reads; `*` when it reads lists by index, so it may read any. */
export function listsRead(when: string | undefined): string[] {
  if (!when) return [];
  let e: Expr;
  try {
    e = parseExpr(when);
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const n of rootNames(e)) if (n.name === 'lists') out.add(n.object === undefined || n.object === '[]' ? '*' : n.object);
  return [...out].sort();
}

/** sha256 of what decides a rule's outcome: its match, its action and the lists it reads. */
export function gtmFingerprint(rule: Pick<GtmRule, 'match' | 'action'>, lists: Record<string, string[]>): string {
  const read = listsRead(rule.match.when);
  const names = read.includes('*') ? Object.keys(lists).sort() : read;
  const used: Record<string, string[]> = {};
  for (const n of names) used[n] = lists[n] ?? [];
  const body = stable({ match: rule.match, action: rule.action, lists: used });
  return 'sha256:' + createHash('sha256').update(body).digest('hex');
}

function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  const keys = Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable((v as Record<string, unknown>)[k])).join(',') + '}';
}

/** A rule as the section holds it, with only its own fields. */
export function pickGtmRule(r: GtmRule): GtmRule {
  const match: GtmRule['match'] = { item: r.match.item };
  if (typeof r.match.when === 'string' && r.match.when.trim() !== '') match.when = r.match.when;
  const action: GtmAction = { type: r.action.type };
  if (r.action.to !== undefined) action.to = r.action.to;
  if (r.action.template !== undefined) action.template = r.action.template;
  if (r.action.program !== undefined) action.program = r.action.program;
  return { id: r.id, version: r.version, match, action, ...(r.note !== undefined ? { note: r.note } : {}) };
}

const parsed = new Map<string, Expr | null>();
function compiled(when: string): Expr | null {
  let e = parsed.get(when);
  if (e === undefined) {
    try {
      e = parseExpr(when);
    } catch {
      e = null;
    }
    parsed.set(when, e);
  }
  return e;
}

/**
 * The reference router. Rules are checked in order and the first that matches decides the item.
 * A rule matches when its `match.item` is the item's kind (or `*`) and its `when`, if any, is
 * true. With no match the item is undecided and goes on to a model. Pure: no I/O, no model.
 */
export function routeItem(set: GtmRuleSet, item: Record<string, unknown>): GtmDecision {
  const roots = { item, lists: set.lists ?? {} };
  for (const r of set.rules) {
    if (r.match.item !== '*' && r.match.item !== item.kind) continue;
    if (r.match.when) {
      const e = compiled(r.match.when);
      if (!e || !evaluateExpr(e, { args: {}, env: null, spec: '0.2', roots })) continue;
    }
    return { decided: true, rule: r.id, version: r.version, action: r.action };
  }
  return { decided: false, rule: null };
}

/**
 * Route an item, and call the model only when no rule decides it. `model` is the caller's own
 * model call; this function never makes one of its own.
 */
export async function routeOrModel<T>(set: GtmRuleSet, item: Record<string, unknown>, model: (item: Record<string, unknown>) => Promise<T>): Promise<{ decision: GtmDecision; model?: T }> {
  const decision = routeItem(set, item);
  if (decision.decided) return { decision };
  return { decision, model: await model(item) };
}

export interface GtmReplayRow {
  index: number;
  id?: string;
  before: GtmDecision;
  after: GtmDecision;
}

/**
 * Replay past items under two rule sets and list those routed differently: a different action,
 * or decided by a rule under one and left to the model under the other. A version that rose with
 * no change in outcome is not listed. The Sales as Code `/rules` page runs this over the last 30
 * days of items before a rule change merges.
 */
export function replayGtm(before: GtmRuleSet, after: GtmRuleSet, items: Array<Record<string, unknown>>): GtmReplayRow[] {
  const out: GtmReplayRow[] = [];
  items.forEach((item, index) => {
    const b = routeItem(before, item);
    const a = routeItem(after, item);
    const same = b.decided === a.decided && (!b.decided || !a.decided || stable(b.action) === stable(a.action));
    if (!same) out.push({ index, ...(typeof item.id === 'string' ? { id: item.id } : {}), before: b, after: a });
  });
  return out;
}

export interface GtmTestResult {
  test: GtmTest;
  pass: boolean;
  /** The rule that decided the item, or `model`. */
  got: string;
}

export function runGtmTests(gtm: MergedGtm): GtmTestResult[] {
  return gtm.tests.map((test) => {
    const d = routeItem(gtm, test.item);
    const got = d.decided ? d.rule : 'model';
    return { test, pass: got === test.expect, got };
  });
}

export interface GtmVersionProblem {
  id: string;
  message: string;
}

/**
 * Compare a rule set with the one built before it. A rule whose outcome can change (its
 * fingerprint differs) must carry a higher version, and no version may go down.
 */
export function gtmVersionProblems(previous: Array<{ id: string; version: number; fingerprint?: string }>, next: Array<{ id: string; version: number; fingerprint: string }>): GtmVersionProblem[] {
  const out: GtmVersionProblem[] = [];
  const old = new Map(previous.map((r) => [r.id, r]));
  for (const r of next) {
    const p = old.get(r.id);
    if (!p) continue;
    if (r.version < p.version) out.push({ id: r.id, message: `gtm rule "${r.id}" is version ${r.version}, lower than version ${p.version} built before; a version only rises` });
    else if (r.version === p.version && p.fingerprint !== undefined && p.fingerprint !== r.fingerprint) {
      out.push({ id: r.id, message: `gtm rule "${r.id}" changed but is still version ${r.version}; set version: ${p.version + 1}, so the router and the replay can tell the two apart` });
    }
  }
  return out;
}
