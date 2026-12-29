import { parseExpr, type Expr } from '../eval/expr.js';
import { canonicalAction } from '../eval/index.js';
import type { MergedRule } from '../types.js';

export interface PermissionMapping {
  list: 'deny' | 'ask';
  entries: string[];
}

/**
 * Map a rule to Claude Code permission entries, or undefined when no entry means the same thing.
 * Only deny and require_approval rules map; Claude Code has no first-match order, and an allow
 * entry could loosen a later rule. An entry is never broader than the rule as the hook applies
 * it: when Claude Code's pattern would also catch calls the rule does not, no entry is written
 * and the PreToolUse hook alone decides the rule.
 */
export function claudePermissions(rule: MergedRule, v01 = false): PermissionMapping | undefined {
  if (rule.effect === 'auto_approve') return undefined;
  const list = rule.effect === 'deny' ? 'deny' : 'ask';
  let expr: Expr | undefined;
  if (rule.match.when) {
    try {
      expr = parseExpr(rule.match.when);
    } catch {
      return undefined;
    }
  }
  const entries = entriesFor(rule.match.action, expr, v01);
  return entries && entries.length ? { list, entries } : undefined;
}

/**
 * What a rule's `when` names for one args field, when every `||` branch is an equality, an `in`
 * list, a `startsWith` or a `glob`; undefined when any branch is something else, or the rule has no
 * `when`. Other compilers that turn a rule into a list of values (the sandbox settings) read it.
 */
export function namedValues(rule: Pick<MergedRule, 'match'>, field: string): Array<{ kind: Kind; value: string }> | undefined {
  if (!rule.match.when) return undefined;
  let expr: Expr;
  try {
    expr = parseExpr(rule.match.when);
  } catch {
    return undefined;
  }
  const out: Array<{ kind: Kind; value: string }> = [];
  for (const b of flatten(expr, '||')) {
    const found = recognize(b, field);
    if (!found) return undefined;
    for (const [kind, value] of found) out.push({ kind, value });
  }
  return out.length ? out : undefined;
}

/** `v01` gives the entries version 0.1 wrote, so a build can find and replace them. */
function entriesFor(action: string, expr: Expr | undefined, v01 = false): string[] | undefined {
  switch (canonicalAction(action)) {
    case 'shell.command.run':
      if (!expr) return ['Bash'];
      return mapDisjuncts(expr, 'command', (kind, v) => (kind === 'eq' ? `Bash(${v})` : kind === 'prefix' ? `Bash(${v}:*)` : undefined));
    case 'file.read':
    case 'file.write': {
      const tool = action === 'file.read' ? 'Read' : 'Edit';
      if (!expr) return [tool];
      return mapDisjuncts(expr, 'path', (kind, v) => {
        if (v01) return kind === 'prefix' ? `${tool}(${v}**)` : `${tool}(${v})`;
        if (kind === 'prefix') return v.endsWith('/') ? pathEntry(tool, v + '**') : undefined;
        return pathEntry(tool, v);
      });
    }
    case 'code.branch.push':
      if (!expr) return ['Bash(git push:*)'];
      if (forcePush(expr, v01)) return ['Bash(git push --force*)'];
      return v01 ? undefined : forcePushTo(expr);
    default:
      return undefined;
  }
}

/**
 * A Read or Edit entry for a POLICY.md path pattern, anchored so it means the same thing.
 * POLICY.md paths are relative to the repo root, so they get a leading "/" (Claude Code reads
 * that as the project folder); an absolute path gets "//". Claude Code reads the pattern as a
 * gitignore pattern, where a pattern that matches a folder also matches every file under it, so
 * a last segment with a single "*" (such as "*.env") could match more than the rule does and is
 * left to the hook. So is any pattern with characters gitignore treats specially.
 */
function pathEntry(tool: string, pattern: string): string | undefined {
  let p = pattern.replace(/^\.\//, '');
  if (/[?[\]!#\\]/.test(p) || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return undefined;
  const last = p.split('/').filter(Boolean).pop() ?? '';
  if (last.includes('*') && last !== '**') return undefined;
  p = '/' + p; // "docs/x" becomes "/docs/x"; "/etc/x" becomes "//etc/x"
  return `${tool}(${p})`;
}

export type Kind = 'eq' | 'prefix' | 'glob';

/** Every `||` branch must be one recognized test on args.<field>; otherwise the rule is advice. */
function mapDisjuncts(expr: Expr, fieldName: string, make: (kind: Kind, value: string) => string | undefined): string[] | undefined {
  const out: string[] = [];
  const branches = flatten(expr, '||');
  for (const b of branches) {
    const values = recognize(b, fieldName);
    if (!values) return undefined;
    for (const [kind, v] of values) {
      const entry = make(kind, v);
      if (!entry) return undefined;
      if (!out.includes(entry)) out.push(entry);
    }
  }
  return out;
}

function recognize(e: Expr, fieldName: string): Array<[Kind, string]> | undefined {
  if (e.kind === 'binary' && e.op === '==') {
    if (isArgsField(e.left, fieldName) && isString(e.right)) return [['eq', e.right.value as string]];
    if (isArgsField(e.right, fieldName) && isString(e.left)) return [['eq', e.left.value as string]];
  }
  if (e.kind === 'binary' && e.op === 'in' && isArgsField(e.left, fieldName) && e.right.kind === 'list') {
    const vals: Array<[Kind, string]> = [];
    for (const item of e.right.items) {
      if (!isString(item)) return undefined;
      vals.push(['eq', item.value as string]);
    }
    return vals;
  }
  if (e.kind === 'call' && e.target && e.name === 'startsWith' && isArgsField(e.target, fieldName) && e.args.length === 1 && isString(e.args[0]!)) {
    return [['prefix', e.args[0].value as string]];
  }
  if (e.kind === 'call' && !e.target && e.name === 'glob' && e.args.length === 2 && isArgsField(e.args[0]!, fieldName) && isString(e.args[1]!)) {
    return [['glob', e.args[1].value as string]];
  }
  return undefined;
}

/**
 * `args.force` or `args.force == true` alone. A rule that also names a branch gets no entry:
 * Claude Code cannot see the branch, so `Bash(git push --force*)` would block force pushes to
 * every branch. The hook reads the branch and decides those rules.
 */
function forcePush(e: Expr, v01 = false): boolean {
  if (v01) {
    const parts = flatten(e, '&&');
    return parts.some((p) => forcePush(p)) && parts.every((p) => forcePush(p) || (p.kind === 'binary' && p.op === '==' && isArgsField(p.left, 'branch') && isString(p.right)));
  }
  return isArgsField(e, 'force') || (e.kind === 'binary' && e.op === '==' && isArgsField(e.left, 'force') && e.right.kind === 'lit' && e.right.value === true);
}

/**
 * `args.force && args.branch == '<b>'`: the exact commands that force push to <b> on origin.
 * Each matches one command only, so it is narrower than the rule; the hook covers the rest.
 */
function forcePushTo(e: Expr): string[] | undefined {
  const parts = flatten(e, '&&');
  if (parts.length !== 2 || !parts.some((p) => forcePush(p))) return undefined;
  const b = parts.find((p) => p.kind === 'binary' && p.op === '==' && isArgsField(p.left, 'branch') && isString(p.right));
  if (!b || b.kind !== 'binary') return undefined;
  const branch = (b.right as Extract<Expr, { kind: 'lit' }>).value as string;
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) return undefined;
  return [`Bash(git push --force origin ${branch})`, `Bash(git push -f origin ${branch})`, `Bash(git push --force-with-lease origin ${branch})`, `Bash(git push origin +${branch})`];
}

function flatten(e: Expr, op: '||' | '&&'): Expr[] {
  if (e.kind === 'binary' && e.op === op) return [...flatten(e.left, op), ...flatten(e.right, op)];
  return [e];
}

function isArgsField(e: Expr, name: string): boolean {
  return e.kind === 'member' && e.name === name && e.object.kind === 'ident' && e.object.name === 'args';
}

function isString(e: Expr): e is Extract<Expr, { kind: 'lit' }> {
  return e.kind === 'lit' && typeof e.value === 'string';
}
