import type { Decision, MergedPolicy, MergedRule, Spec } from '../types.js';
import { STRICTNESS } from '../types.js';
import { evaluateExpr, parseExpr, type Expr, type Scope } from './expr.js';

export * from './expr.js';

const SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Spec 0.2: the hub's key grammar, and MCP server and tool names as MCP clients write them. */
const SEGMENT_V02 = /^[a-z][a-z0-9_]*$/;
const MCP_SERVER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const MCP_TOOL = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/** Returns an error message when the pattern is not a valid action key pattern. */
export function checkActionPattern(pattern: string, spec: Spec = '0.1'): string | undefined {
  if (typeof pattern !== 'string' || pattern.length === 0) return 'the action key is empty';
  const parts = pattern.split('.');
  if (spec !== '0.1') return checkActionPatternV02(parts);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p === '*') {
      if (i !== parts.length - 1) return '"*" may only be the last segment, as in code.deploy.*';
      continue;
    }
    if (!SEGMENT.test(p)) {
      if (p.includes('*')) return '"*" must be a whole segment at the end, as in code.deploy.*';
      return `"${p}" is not a valid segment; use letters, digits, "_" and "-" between dots`;
    }
  }
  return undefined;
}

function checkActionPatternV02(parts: string[]): string | undefined {
  // mcp.<server>.<tool>: the names keep the case and the characters the MCP server uses.
  if (parts[0] === 'mcp' && parts.length >= 3) {
    const tool = parts.slice(2).join('.');
    if (parts[1] !== '*' && !MCP_SERVER.test(parts[1]!)) return `"${parts[1]}" is not an MCP server name; use letters, digits, "_" and "-", up to 63 characters`;
    if (tool !== '*' && !MCP_TOOL.test(tool)) return `"${tool}" is not an MCP tool name or "*"; use letters, digits, "_", "-" and ".", up to 128 characters`;
    return undefined;
  }
  for (const p of parts) {
    if (p === '*' || SEGMENT_V02.test(p)) continue;
    if (p.includes('*')) return '"*" must be a whole segment, as in code.*.production';
    return `"${p}" is not a valid segment; in spec 0.2 use lower case letters, digits and "_", starting with a letter (mcp.<server>.<tool> keeps the names the MCP server uses)`;
  }
  return undefined;
}

/**
 * Old action keys and the key that replaced each one. A rule or test written with the old key
 * still matches, and `validate` warns so the file can move to the new one. The new keys are the
 * PromptReports action catalog's, so one rule means the same thing in the hook and in PromptCompute.
 */
export const OLD_ACTION_KEYS: Readonly<Record<string, string>> = {
  'git.push': 'code.branch.push',
  'shell.exec': 'shell.command.run',
};

/** The current key for an action key: the replacement for an old key, else the key itself. */
export function canonicalAction(action: string): string {
  return OLD_ACTION_KEYS[action] ?? action;
}

/**
 * The renamed keys a rule pattern reaches only through an old name: `git.push` itself, or a
 * wildcard such as `git.*` that matches `git.push` but not `code.branch.push`. `validate` and
 * `build` warn about each one. `shell.*` reaches `shell.command.run` directly, so it is not listed.
 */
export function oldKeysIn(pattern: string): Array<{ old: string; now: string }> {
  return Object.entries(OLD_ACTION_KEYS)
    .filter(([old, now]) => keyMatches(pattern, old) && !keyMatches(pattern, now))
    .map(([old, now]) => ({ old, now }));
}

/**
 * `code.deploy.*` matches `code.deploy.prod` and `code.deploy.prod.eu` but not `code.deploy`.
 * A pattern without `*` matches only the same key. `*` alone matches every action.
 * Old keys count as their replacements on both sides, so `git.push` and `git.*` still match a
 * `code.branch.push` call.
 */
export function matchAction(pattern: string, action: string): boolean {
  const current = canonicalAction(action);
  if (keyMatches(canonicalAction(pattern), current)) return true;
  for (const [old, now] of Object.entries(OLD_ACTION_KEYS)) {
    if (now === current && keyMatches(pattern, old)) return true;
  }
  return false;
}

/**
 * Each `*` segment matches one or more segments. Spec 0.1 allows one only at the end; 0.2 allows
 * any segment (`code.*.production`).
 */
function keyMatches(pattern: string, action: string): boolean {
  if (!pattern.includes('*')) return pattern === action;
  return segmentsMatch(pattern.split('.'), action.split('.'), false);
}

/** True when one key can match both patterns. Both may hold `*`. */
export function patternsOverlap(a: string, b: string): boolean {
  return segmentsMatch(a.split('.'), b.split('.'), true);
}

function segmentsMatch(p: string[], a: string[], both: boolean): boolean {
  // ok[i][j]: the first i segments of p can match the first j segments of a.
  const n = p.length;
  const m = a.length;
  const ok: boolean[][] = Array.from({ length: n + 1 }, () => new Array<boolean>(m + 1).fill(false));
  ok[0]![0] = true;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const ps = p[i - 1]!;
      const as = a[j - 1]!;
      if (as === '' || ps === '') continue;
      const starP = ps === '*';
      const starA = both && as === '*';
      if (!starP && !starA) ok[i]![j] = ps === as && ok[i - 1]![j - 1]!;
      else ok[i]![j] = ok[i - 1]![j - 1]! || (starP && ok[i]![j - 1]!) || (starA && ok[i - 1]![j]!);
    }
  }
  return ok[n]![m]!;
}

const exprCache = new Map<string, Expr>();

function compiled(when: string): Expr {
  let e = exprCache.get(when);
  if (!e) {
    e = parseExpr(when);
    exprCache.set(when, e);
  }
  return e;
}

export interface EvalInput {
  action: string;
  args?: Record<string, unknown>;
  /** A map for a 0.1 policy, a word for a 0.2 policy. The other kind is ignored. */
  env?: Record<string, unknown> | string | undefined;
  /** Read by 0.2 policies. */
  context?: Record<string, unknown> | undefined;
}

/** What a rule's `when` reads, for the policy's spec version. */
export function scopeFor(spec: Spec, input: EvalInput): Scope {
  const args = input.args ?? {};
  if (spec === '0.1') return { args, env: typeof input.env === 'object' && input.env !== null ? input.env : {} };
  return { args, env: typeof input.env === 'string' ? input.env : null, context: input.context ?? {}, spec };
}

/** True when a spec 0.1 rule matches. `evaluate` reads the policy's own spec version. */
export function ruleMatches(rule: Pick<MergedRule, 'match'>, action: string, args: Record<string, unknown>, env: Record<string, unknown>): boolean {
  return matchesIn({ ...rule, effect: 'auto_approve' }, action, { args, env });
}

function matchesIn(rule: Pick<MergedRule, 'match' | 'effect'>, action: string, scope: Scope): boolean {
  if (!matchAction(rule.match.action, action)) return false;
  if (rule.match.when === undefined || rule.match.when === null || String(rule.match.when).trim() === '') return true;
  const when = compiled(String(rule.match.when));
  const kept = evaluateExpr(when, scope);
  if (scope.spec !== '0.2') return kept;
  // glob() reads an absolute path two ways, with its leading slash and without it. A rule that
  // denies or asks matches on either, and one that approves only on both, also under a "!". So
  // a slash is never a way around a hold and never a way into an approval.
  const dropped = evaluateExpr(when, { ...scope, dropSlash: true });
  return rule.effect === 'auto_approve' ? kept && dropped : kept || dropped;
}

/**
 * Each file is checked on its own and its first matching rule is that file's answer. Across the
 * extends chain the strictest answer wins; on a tie the deepest file's rule is reported. In spec
 * 0.1 the approver lists are then combined. In 0.2 the rule's own list is used, because validation
 * holds a child rule to the approvers of every rule above it (see routeLoosening in merge/).
 *
 * The org file's `default` (or require_approval with rule "(no rule)" when it sets none) answers
 * when no rule does. In spec 0.1 that is only when no file has a matching rule. In spec 0.2 the
 * org file always answers, so its default also counts when only a child file has a matching rule,
 * and a child rule can never loosen it.
 */
export function evaluate(
  policy: Pick<MergedPolicy, 'rules' | 'default'> & { layers?: MergedPolicy['layers']; spec?: Spec },
  input: EvalInput,
): Decision {
  const spec = policy.spec ?? '0.1';
  const scope = scopeFor(spec, input);
  const layers = policy.layers ?? [{ rules: policy.rules }];
  const matches: MergedRule[] = [];
  let orgAnswered = false;
  layers.forEach((layer, depth) => {
    const hit = layer.rules.find((rule) => matchesIn(rule, input.action, scope));
    if (hit) matches.push(hit);
    if (hit && depth === 0) orgAnswered = true;
  });
  const fallback: Decision = policy.default
    ? { effect: policy.default.effect, rule: '(default)', approvers: policy.default.approvers ?? [] }
    : { effect: 'require_approval', rule: '(no rule)', approvers: [] };
  if (matches.length === 0) return fallback;
  let best = matches[0]!;
  for (const m of matches) if (STRICTNESS[m.effect] >= STRICTNESS[best.effect]) best = m;
  const orgDefault = spec !== '0.1' && !orgAnswered ? fallback : undefined;
  if (orgDefault && STRICTNESS[orgDefault.effect] > STRICTNESS[best.effect]) return { ...orgDefault, matches };
  if (spec !== '0.1') return { effect: best.effect, rule: best.id, approvers: [...(best.approvers ?? [])], matched: best, matches };
  const approvers: string[] = [];
  for (const m of [...matches].reverse()) {
    if (m.effect !== best.effect) continue;
    for (const a of m.approvers ?? []) if (!approvers.includes(a)) approvers.push(a);
  }
  return { effect: best.effect, rule: best.id, approvers, matched: best, matches };
}
