/**
 * The Cursor hook. Cursor runs it for three events, each with its own input:
 *
 * - `beforeShellExecution`: `command` and `cwd`. Checked as a shell command.
 * - `beforeMCPExecution`: `tool_name`, `tool_input` (a JSON string) and `mcp_server_name`.
 *   Checked as `mcp.<server>.<tool>`.
 * - `beforeReadFile`: `file_path`. Checked as `file.read`.
 *
 * The shared check in core.ts decides, and this prints Cursor's output: `permission` "deny" or
 * "ask" with `user_message` and `agent_message`. When the policy does not stop the call it
 * prints nothing: Cursor documents no "no decision" answer, and lets the action proceed when a
 * hook without failClosed prints nothing, so Cursor's own approval settings should decide. The hook never prints "allow", so it can only make
 * Cursor stricter. For the same reason the entries build writes have no `failClosed` (with it,
 * printing nothing would block every call): a hook that cannot run lets the call through.
 * `beforeReadFile` (and `preToolUse`) cannot ask a person, so there an "ask" becomes "deny".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { askBecause, check, failed, parseInput, type HookHost, type HookInput, type HookOptions, type HookVerdict } from './core.js';

export const CURSOR_HOST: HookHost = { hookFile: '.cursor/hooks.json' };

export { CURSOR_EVENTS } from './actions.js';

export interface CursorOutput {
  permission: 'deny' | 'ask';
  user_message?: string;
  agent_message?: string;
}

/**
 * The output for a verdict, or undefined (print nothing) for none. `canAsk` is false for events
 * where Cursor does not ask a person. `agentMessage` is false for beforeReadFile, whose output
 * has only `permission` and `user_message` (Cursor blocks a reply that does not fit the schema).
 */
export function cursorOutput(v: HookVerdict | undefined, canAsk: boolean, agentMessage = true): CursorOutput | undefined {
  if (!v) return undefined;
  let reason = v.reason;
  let permission: 'deny' | 'ask' = v.effect;
  if (v.effect === 'ask' && !canAsk) {
    const who = v.approvers && v.approvers.length ? ` from ${v.approvers.join(', ')}` : '';
    reason = `This needs a person's approval${who}, and Cursor cannot ask for it before this kind of call, so policyascode denies it. ${v.reason}`;
    permission = 'deny';
  }
  return agentMessage ? { permission, user_message: reason, agent_message: reason } : { permission, user_message: reason };
}

/**
 * True when the project's .cursor/hooks.json runs `policyascode hook cursor` before shell
 * commands. Then the claude-code hook, which Cursor also runs for preToolUse, leaves shell
 * commands to it: that entry can ask, where an answer to preToolUse can only deny.
 */
export function cursorShellHookInstalled(root: string | undefined): boolean {
  if (!root) return false;
  try {
    const hooks = (JSON.parse(readFileSync(join(root, '.cursor', 'hooks.json'), 'utf8').replace(/^\uFEFF/, '')) as { hooks?: Record<string, unknown> }).hooks;
    const list = hooks?.beforeShellExecution;
    return Array.isArray(list) && list.some((h) => h !== null && typeof h === 'object' && typeof (h as { command?: unknown }).command === 'string' && /\bhook\s+cursor$/.test(((h as { command: string }).command).trim()));
  } catch {
    return false;
  }
}

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * The Cursor event as a tool call in the shape the shared check reads, whether Cursor may ask a
 * person for this event, or undefined for an event the hook does not check.
 */
export function cursorCall(input: HookInput, projectDir: string | undefined): { call: HookInput; canAsk: boolean } | { error: string } | undefined {
  const roots = Array.isArray(input.workspace_roots) ? (input.workspace_roots as unknown[]).filter((r): r is string => typeof r === 'string') : [];
  const root = projectDir ?? roots[0];
  const base = { hook_event_name: 'PreToolUse', ...(root ? { cwd: root } : {}) };
  switch (input.hook_event_name) {
    case 'beforeShellExecution': {
      const command = str(input.command);
      if (!command) return { error: 'policyascode: Cursor sent a shell event with no readable command, so POLICY.md was not checked against it. The event may have changed shape: update policyascode, or check the call yourself.' };
      return { call: { ...base, tool_name: 'Bash', tool_input: { command }, ...(str(input.cwd) ? { cwd: input.cwd } : {}) }, canAsk: true };
    }
    case 'beforeMCPExecution': {
      const server = str(input.mcp_server_name);
      const tool = str(input.tool_name);
      if (!server || !tool) return { error: `policyascode: Cursor did not say which MCP server or tool this call uses (mcp_server_name "${String(input.mcp_server_name ?? '')}", tool_name "${String(input.tool_name ?? '')}"), so it cannot be checked against POLICY.md.` };
      let args: Record<string, unknown> = {};
      const raw: unknown = input.tool_input;
      if (typeof raw === 'string' && raw.trim() !== '') {
        try {
          const parsed = JSON.parse(raw) as unknown;
          args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed };
        } catch {
          args = { raw };
        }
      } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        args = raw as Record<string, unknown>;
      }
      return { call: { ...base, tool_name: `mcp__${server}__${tool}`, tool_input: args }, canAsk: true };
    }
    case 'beforeReadFile': {
      const file = str(input.file_path);
      if (!file) return undefined;
      return { call: { ...base, tool_name: 'Read', tool_input: { file_path: file } }, canAsk: false };
    }
    case 'preToolUse':
    case 'PreToolUse': {
      // Not an event build registers, but Cursor runs the hooks in .claude/settings.json for
      // preToolUse. Only the shell tool's input is documented ("command", "working_directory").
      const ti = (input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}) as Record<string, unknown>;
      const name = String(input.tool_name ?? '');
      const cwd = str(ti.working_directory) ?? str(input.cwd);
      if (name === 'Shell' || name === 'Bash') {
        const command = str(ti.command);
        if (!command || cursorShellHookInstalled(root)) return undefined;
        return { call: { ...base, tool_name: 'Bash', tool_input: { command }, ...(cwd ? { cwd } : {}) }, canAsk: false };
      }
      return { call: { ...base, tool_name: name, tool_input: ti, ...(cwd ? { cwd } : {}) }, canAsk: false };
    }
    default:
      return undefined;
  }
}

/** Decide one Cursor event. Undefined when the hook has no decision, or for an event it does not check. */
export function decideCursor(input: HookInput, opts: HookOptions = {}): CursorOutput | undefined {
  const mapped = cursorCall(input, opts.projectDir);
  if (!mapped) return undefined;
  const agentMessage = input.hook_event_name !== 'beforeReadFile';
  if ('error' in mapped) return cursorOutput(askBecause(mapped.error), input.hook_event_name === 'beforeMCPExecution', agentMessage);
  const v = check(mapped.call, { bothShells: process.platform === 'win32', ...opts }, CURSOR_HOST);
  return cursorOutput(v, mapped.canAsk, agentMessage);
}

/** Read the hook input, decide, and return what to print. */
export function runCursorHook(stdin: string, opts: HookOptions = {}): string {
  const input = parseInput(stdin);
  if (typeof input === 'string') return JSON.stringify(cursorOutput({ effect: 'deny', reason: input }, false, false));
  const canAsk = input.hook_event_name === 'beforeShellExecution' || input.hook_event_name === 'beforeMCPExecution';
  try {
    const out = decideCursor(input, opts);
    return out ? JSON.stringify(out) : '';
  } catch (e) {
    return JSON.stringify(cursorOutput(failed(e), canAsk, input.hook_event_name !== 'beforeReadFile'));
  }
}
