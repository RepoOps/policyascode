import { parseExpr, type Expr } from '../eval/expr.js';
import type { MergedRule } from '../types.js';

export interface PermissionMapping {
  list: 'deny' | 'ask';
  entries: string[];
}

/**
 * Map a rule to Claude Code permission entries, or undefined when the rule can only be advice.
 * Only deny and require_approval rules map; Claude Code has no first-match order, and an allow
 * entry could loosen a later rule.
 */
export function claudePermissions(rule: MergedRule): PermissionMapping | undefined {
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
  const entries = entriesFor(rule.match.action, expr);
  return entries && entries.length ? { list, entries } : undefined;
}

function entriesFor(action: string, expr: Expr | undefined): string[] | undefined {
  switch (action) {
    case 'shell.exec':
      if (!expr) return ['Bash'];
      return mapDisjuncts(expr, 'command', (kind, v) => (kind === 'eq' ? `Bash(${v})` : kind === 'prefix' ? `Bash(${v}:*)` : undefined));
    case 'file.read':
    case 'file.write': {
      const tool = action === 'file.read' ? 'Read' : 'Edit';
      if (!expr) return [tool];
      return mapDisjuncts(expr, 'path', (kind, v) => {
        if (kind === 'eq' || kind === 'glob') return `${tool}(${v})`;
        if (kind === 'prefix') return `${tool}(${v}**)`;
        return undefined;
      });
    }
    case 'git.push':
      if (!expr) return ['Bash(git push:*)'];
      return forcePush(expr) ? ['Bash(git push --force*)'] : undefined;
    default:
      return undefined;
  }
}

type Kind = 'eq' | 'prefix' | 'glob';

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

/** `args.force`, `args.force == true`, optionally `&& args.branch == '<name>'`. */
function forcePush(e: Expr): boolean {
  const parts = flatten(e, '&&');
  let force = false;
  for (const p of parts) {
    if (isArgsField(p, 'force') || (p.kind === 'binary' && p.op === '==' && isArgsField(p.left, 'force') && p.right.kind === 'lit' && p.right.value === true)) {
      force = true;
    } else if (p.kind === 'binary' && p.op === '==' && isArgsField(p.left, 'branch') && isString(p.right)) {
      // Claude Code cannot see the branch; the entry blocks every force push, which is stricter.
    } else {
      return false;
    }
  }
  return force;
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
