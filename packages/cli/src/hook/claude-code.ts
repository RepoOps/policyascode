/**
 * The Claude Code PreToolUse hook. Claude Code sends one tool call as JSON on stdin; the shared
 * check in core.ts maps it to POLICY.md actions and decides, and this prints a hook decision.
 *
 * - A matching `deny` rule prints permissionDecision "deny".
 * - A matching `require_approval` rule prints permissionDecision "ask".
 * - A write to a file of the policy chain or to the settings that run agent hooks prints "ask"
 *   (built in).
 * - `auto_approve`, the policy's `default`, and tool calls no action maps to print nothing, so
 *   Claude Code's own permission settings decide. The hook never prints "allow".
 * - When POLICY.md is missing or has errors, or the input cannot be read, it prints "ask" with
 *   the reason, so a broken policy never lets a call through unseen and never locks the person
 *   out of fixing it.
 *
 * Cursor also runs the hooks in .claude/settings.json. When the input comes from Cursor (it
 * carries `cursor_version`, the camelCase event name or a Cursor tool name), the Cursor adapter
 * answers in Cursor's format instead.
 */
import { check, failed, parseInput, type HookInput, type HookOptions, type HookVerdict } from './core.js';
import { runCursorHook } from './cursor.js';

export * from './core.js';

export interface HookOutput {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    permissionDecision: 'deny' | 'ask';
    permissionDecisionReason: string;
  };
}

function toOutput(v: HookVerdict): HookOutput {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: v.effect, permissionDecisionReason: v.reason } };
}

/** Decide one tool call. Returns undefined when the hook has no decision and Claude Code's own settings apply. */
export function decide(input: HookInput, opts: HookOptions = {}): HookOutput | undefined {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return undefined;
  const v = check(input, opts);
  return v ? toOutput(v) : undefined;
}

/**
 * In bypassPermissions mode Claude Code runs a call the hook answers "ask" without asking
 * anyone (seen with Claude Code 2.1.321). No person can approve it there, so the hook denies it.
 */
export function forMode(out: HookOutput | undefined, mode: unknown): HookOutput | undefined {
  if (!out || mode !== 'bypassPermissions' || out.hookSpecificOutput.permissionDecision !== 'ask') return out;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `This needs a person's approval, and this session skips permission prompts (bypassPermissions), so policyascode denies it. ${out.hookSpecificOutput.permissionDecisionReason}`,
    },
  };
}

/** Input from Cursor, which runs the hooks in .claude/settings.json for its preToolUse event. */
function fromCursor(input: HookInput): boolean {
  const tool = String(input.tool_name ?? '');
  return typeof input.cursor_version === 'string' || input.hook_event_name === 'preToolUse' || tool === 'Shell' || tool.startsWith('MCP:');
}

/** Read the hook input, decide, and return what to print (an empty string for no decision). */
export function runHook(stdin: string, opts: HookOptions = {}): string {
  const input = parseInput(stdin);
  if (typeof input === 'string') return JSON.stringify(toOutput({ effect: 'ask', reason: input }));
  if (fromCursor(input)) return runCursorHook(stdin, opts);
  try {
    const out = forMode(decide(input, opts), input.permission_mode);
    return out ? JSON.stringify(out) : '';
  } catch (e) {
    return JSON.stringify(forMode(toOutput(failed(e)), input.permission_mode));
  }
}
