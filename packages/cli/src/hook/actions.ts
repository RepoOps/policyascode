import { HOSTED_FUNCTIONS, matchAction, parseExpr, patternsOverlap, type Expr } from '../eval/index.js';
import type { Rule } from '../types.js';

/**
 * Action keys the Claude Code hook sends, with the args fields each one carries. MCP tool calls
 * become `mcp.<server>.<tool>` with the MCP_ARGS fields.
 */
export const HOOK_ACTIONS: Record<string, readonly string[]> = {
  'shell.command.run': ['command'],
  'code.branch.push': ['force', 'branch', 'remote'],
  'file.read': ['path'],
  'file.write': ['path'],
  'web.fetch': ['url', 'host'],
  'web.search': ['query'],
  // wp-201 25.7: a prompt that would take a task another session holds. Decided at UserPromptSubmit (hook/claims.ts), not at a tool call.
  'session.claim': ['task', 'holder', 'branch', 'repo', 'minutes'],
};
export const MCP_ARGS: readonly string[] = ['server', 'tool', 'input'];

/** The Cursor hook events build registers, in the order it writes them. */
export const CURSOR_EVENTS = ['beforeShellExecution', 'beforeMCPExecution', 'beforeReadFile'] as const;

/**
 * The actions the Codex hook checks. Codex runs PreToolUse for shell commands, apply_patch and
 * MCP tools; its web search is a hosted tool that runs no hook, and it documents no fetch tool.
 */
export const CODEX_ACTIONS: Record<string, readonly string[]> = {
  'shell.command.run': HOOK_ACTIONS['shell.command.run']!,
  'code.branch.push': HOOK_ACTIONS['code.branch.push']!,
  'file.read': HOOK_ACTIONS['file.read']!,
  'file.write': HOOK_ACTIONS['file.write']!,
};

/**
 * The actions the Cursor hook checks: shell commands (beforeShellExecution), file reads
 * (beforeReadFile) and MCP tools (beforeMCPExecution). Cursor documents no hook input for its
 * file edit tool, so file.write stays advice there even though shell commands that write a
 * file are checked.
 */
export const CURSOR_ACTIONS: Record<string, readonly string[]> = {
  'shell.command.run': HOOK_ACTIONS['shell.command.run']!,
  'code.branch.push': HOOK_ACTIONS['code.branch.push']!,
  'file.read': HOOK_ACTIONS['file.read']!,
};

/**
 * The actions the Factory Droid hook checks: all a tool call can stand for. It answers
 * PreToolUse only, so it decides no session.claim rule.
 */
export const DROID_ACTIONS: Record<string, readonly string[]> = Object.fromEntries(Object.entries(HOOK_ACTIONS).filter(([k]) => k !== 'session.claim'));

/**
 * True when the hook can decide this rule: its action is one the hook sends, every `args` field
 * its `when` reads is one the hook fills in for that action, and it reads nothing else: no `env`,
 * no `context` and no name only the hub fills in (the hook sends none). `auto_approve` rules are left to the tool's own settings, so they are not
 * counted here. `actions` is the set one tool's hook checks (Claude Code's by default); every
 * tool's hook checks MCP calls.
 */
export function hookChecks(rule: Pick<Rule, 'effect' | 'match'>, actions: Record<string, readonly string[]> = HOOK_ACTIONS): boolean {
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
  for (const [key, fields] of Object.entries(actions)) {
    if (matchAction(rule.match.action, key) && covers(fields)) return true;
  }
  const p = rule.match.action;
  const mcp = p === '*' || p === 'mcp.*' || (p.startsWith('mcp.') && (p.endsWith('.*') || p.split('.').length === 3)) || (p.includes('*') && patternsOverlap(p, 'mcp.*.*'));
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
          if (o.name !== 'args') out.env = true;
          return;
        }
        walk(o);
        return;
      }
      case 'ident':
        if (n.name !== 'args') out.env = true;
        if (n.name === 'args') out.args.add('*');
        return;
      case 'index':
        walk(n.object);
        walk(n.index);
        return;
      case 'call':
        // A function only the hub runs decides nothing here.
        if ((HOSTED_FUNCTIONS as readonly string[]).includes(n.name)) out.env = true;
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
