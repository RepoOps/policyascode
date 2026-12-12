import type { Decision, MergedPolicy, MergedRule } from '../types.js';
import { STRICTNESS } from '../types.js';
import { evaluateExpr, parseExpr, type Expr } from './expr.js';

export * from './expr.js';

const SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Returns an error message when the pattern is not a valid action key pattern. */
export function checkActionPattern(pattern: string): string | undefined {
  if (typeof pattern !== 'string' || pattern.length === 0) return 'the action key is empty';
  const parts = pattern.split('.');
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

function keyMatches(pattern: string, action: string): boolean {
  if (!pattern.endsWith('*')) return pattern === action;
  const prefix = pattern.slice(0, -1); // keeps the trailing dot, or "" for "*"
  if (!action.startsWith(prefix)) return false;
  const rest = action.slice(prefix.length);
  return rest.length > 0 && rest.split('.').every((s) => s.length > 0);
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

export function ruleMatches(rule: Pick<MergedRule, 'match'>, action: string, args: Record<string, unknown>, env: Record<string, unknown>): boolean {
  if (!matchAction(rule.match.action, action)) return false;
  if (rule.match.when === undefined || rule.match.when === null || String(rule.match.when).trim() === '') return true;
  return evaluateExpr(compiled(String(rule.match.when)), { args, env });
}

export interface EvalInput {
  action: string;
  args?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

/**
 * Each file is checked on its own and its first matching rule is that file's answer. Across the
 * extends chain the strictest answer wins; on a tie the deepest file's rule is reported and the
 * approver lists are combined. With no match anywhere, the org file's `default` applies, then
 * require_approval with rule "(no rule)".
 */
export function evaluate(
  policy: Pick<MergedPolicy, 'rules' | 'default'> & { layers?: MergedPolicy['layers'] },
  input: EvalInput,
): Decision {
  const args = input.args ?? {};
  const env = input.env ?? {};
  const layers = policy.layers ?? [{ rules: policy.rules }];
  const matches: MergedRule[] = [];
  for (const layer of layers) {
    const hit = layer.rules.find((rule) => ruleMatches(rule, input.action, args, env));
    if (hit) matches.push(hit);
  }
  if (matches.length > 0) {
    let best = matches[0]!;
    for (const m of matches) if (STRICTNESS[m.effect] >= STRICTNESS[best.effect]) best = m;
    const approvers: string[] = [];
    for (const m of [...matches].reverse()) {
      if (m.effect !== best.effect) continue;
      for (const a of m.approvers ?? []) if (!approvers.includes(a)) approvers.push(a);
    }
    return { effect: best.effect, rule: best.id, approvers, matched: best, matches };
  }
  if (policy.default) {
    return { effect: policy.default.effect, rule: '(default)', approvers: policy.default.approvers ?? [] };
  }
  return { effect: 'require_approval', rule: '(no rule)', approvers: [] };
}
