import { matchAction, parseExpr, type Expr } from '../eval/index.js';
import type { Rule } from '../types.js';

/**
 * Action keys the Claude Code hook sends, with the args fields each one carries. MCP tool calls
 * become `mcp.<server>.<tool>` with the MCP_ARGS fields.
 */
export const HOOK_ACTIONS: Record<string, readonly string[]> = {
  'shell.exec': ['command'],
  'code.branch.push': ['force', 'branch', 'remote'],
  'file.read': ['path'],
  'file.write': ['path'],
  'web.fetch': ['url', 'host'],
  'web.search': ['query'],
};
export const MCP_ARGS: readonly string[] = ['server', 'tool', 'input'];

/**
 * True when the hook can decide this rule: its action is one the hook sends, every `args` field
 * its `when` reads is one the hook fills in for that action, and it reads no `env` (the hook
 * sends none). `auto_approve` rules are left to Claude Code's own settings, so they are not
 * counted here.
 */
export function hookChecks(rule: Pick<Rule, 'effect' | 'match'>): boolean {
  if (rule.effect === 'auto_approve') return false;
  let reads: { args: Set<string>; env: boolean } = { args: new Set(), env: false };
  if (rule.match.when) {
    try {
      reads = fieldsRead(parseExpr(rule.match.when));
    } catch {
      return false;
    }
  }
  if (reads.env) return false;
  const covers = (fields: readonly string[]) => [...reads.args].every((f) => fields.includes(f));
  for (const [key, fields] of Object.entries(HOOK_ACTIONS)) {
    if (matchAction(rule.match.action, key) && covers(fields)) return true;
  }
  const p = rule.match.action;
  const mcp = p === '*' || p === 'mcp.*' || (p.startsWith('mcp.') && (p.endsWith('.*') || p.split('.').length === 3));
  return mcp && covers(MCP_ARGS);
}

function fieldsRead(e: Expr): { args: Set<string>; env: boolean } {
  const out = { args: new Set<string>(), env: false };
  const walk = (n: Expr): void => {
    switch (n.kind) {
      case 'member': {
        let o: Expr = n;
        let first: string | undefined;
        while (o.kind === 'member') {
          first = o.name;
          o = o.object;
        }
        if (o.kind === 'ident') {
          if (o.name === 'args' && first) out.args.add(first);
          if (o.name === 'env') out.env = true;
          return;
        }
        walk(o);
        return;
      }
      case 'ident':
        if (n.name === 'env') out.env = true;
        if (n.name === 'args') out.args.add('*');
        return;
      case 'index':
        walk(n.object);
        walk(n.index);
        return;
      case 'call':
        if (n.target) walk(n.target);
        n.args.forEach(walk);
        return;
      case 'unary':
        walk(n.arg);
        return;
      case 'binary':
        walk(n.left);
        walk(n.right);
        return;
      case 'list':
        n.items.forEach(walk);
        return;
      default:
        return;
    }
  };
  walk(e);
  return out;
}
