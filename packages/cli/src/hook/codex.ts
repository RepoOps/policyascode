/**
 * The Codex PreToolUse hook. Codex sends one tool call as JSON on stdin, in the same shape as
 * Claude Code (`tool_name`, `tool_input`, `cwd`): `Bash` with `tool_input.command`, `apply_patch`
 * with the patch text in `tool_input.command`, and MCP tools as `mcp__<server>__<tool>`. The
 * shared check in core.ts decides, and this prints Codex's hook output.
 *
 * Codex hooks can deny a call but cannot ask a person (Codex fails a hook that answers "ask"
 * and runs the call). So a `require_approval` rule, a built-in protection and a broken policy
 * all print "deny", with the approvers and the reason. Calls the policy does not stop print
 * nothing, so Codex's own approval settings decide.
 */
import { check, failed, parseInput, type HookHost, type HookInput, type HookOptions, type HookVerdict } from './core.js';

export const CODEX_HOST: HookHost = { hookFile: '.codex/hooks.json' };

export interface CodexOutput {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    permissionDecision: 'deny';
    permissionDecisionReason: string;
  };
}

/** The deny Codex gets for a verdict: an "ask" becomes a deny that says who would approve. */
export function codexOutput(v: HookVerdict): CodexOutput {
  let reason = v.reason;
  if (v.effect === 'ask') {
    const who = v.approvers && v.approvers.length ? ` from ${v.approvers.join(', ')}` : '';
    reason = `This needs a person's approval${who}, and a Codex hook cannot ask for it, so policyascode denies the call. ${v.reason}`;
  }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/** A shell command Codex gives as a list of words, joined into one command line. */
function commandLine(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.every((w) => typeof w === 'string')) {
    return (v as string[]).map((w) => (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ');
  }
  return undefined;
}

/** The tool call in the shape the shared check reads. */
export function codexCall(input: HookInput): HookInput {
  const ti = (input.tool_input && typeof input.tool_input === 'object' && !Array.isArray(input.tool_input) ? input.tool_input : {}) as Record<string, unknown>;
  if (input.tool_name === 'Bash' || input.tool_name === 'apply_patch') {
    const command = commandLine(ti.command);
    return { ...input, tool_input: command === undefined ? {} : { ...ti, command } };
  }
  return { ...input, tool_input: ti };
}

/** Decide one Codex tool call. Undefined when Codex's own settings decide. */
export function decideCodex(input: HookInput, opts: HookOptions = {}): CodexOutput | undefined {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return undefined;
  const call = codexCall(input);
  const o = { bothShells: process.platform === 'win32', ...opts };
  let v = check(call, o, CODEX_HOST);
  // Codex can also run apply_patch as a shell command, with the patch after it (often as a
  // here-document). Check the patch's files as well, and keep the stricter answer.
  const command = call.tool_name === 'Bash' ? (call.tool_input as { command?: unknown } | undefined)?.command : undefined;
  if (typeof command === 'string' && /^\s*apply_patch\b/.test(command) && v?.effect !== 'deny') {
    const p = check({ ...call, tool_name: 'apply_patch', tool_input: { command } }, o, CODEX_HOST);
    if (p && (!v || p.effect === 'deny')) v = p;
  }
  return v ? codexOutput(v) : undefined;
}

/** Read the hook input, decide, and return what to print (an empty string for no decision). */
export function runCodexHook(stdin: string, opts: HookOptions = {}): string {
  const input = parseInput(stdin);
  if (typeof input === 'string') return JSON.stringify(codexOutput({ effect: 'ask', reason: input }));
  try {
    const out = decideCodex(input, opts);
    return out ? JSON.stringify(out) : '';
  } catch (e) {
    return JSON.stringify(codexOutput(failed(e)));
  }
}
