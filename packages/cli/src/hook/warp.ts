/**
 * The hook for a Warp factory run (PromptReports wp-201 44.110). Warp reads hook directories in Cursor's hooks.json format, but what
 * it does with the answers differs, so this is a hook of its own and not `hook cursor`:
 *
 * - A source marked `strict` turns empty output into a denial, and `hook cursor` prints nothing for every call the policy does not
 *   stop. This hook always answers. Its "allow" cannot open anything: Warp documents that a hook "allow" never passes its own
 *   permission rules or denylists, and the strictest answer of all hooks wins.
 * - Nobody can answer a question in a cloud run, so a rule that needs approval is a denial that names the approvers.
 * - Warp does not fire `beforeReadFile`. File reads and edits arrive through `preToolUse`, one event for each file.
 * - Warp names an MCP server by its installation id, not by the name a rule uses. The call is then checked against every server the
 *   policy names and the strictest answer wins, so a rule is never missed for want of the name.
 *
 * Written from https://docs.warp.dev/factories/agent-hooks/ and the payload notes in Warp's public specs (read 2027-01-02). It has
 * not been run inside a Warp factory yet.
 */
import { check, failed, parseInput, type HookHost, type HookInput, type HookOptions } from './core.js';

export const WARP_HOST: HookHost = { hookFile: '.policyascode/warp/hooks.json' };

/** The events build registers, in the order it writes them. */
export const WARP_EVENTS = ['beforeShellExecution', 'beforeMCPExecution', 'preToolUse'] as const;

export type WarpOutput = { permission: 'allow' } | { permission: 'deny'; user_message: string; agent_message: string };

const ALLOW: WarpOutput = { permission: 'allow' };
const deny = (reason: string): WarpOutput => ({ permission: 'deny', user_message: reason, agent_message: reason });
const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const unread = (what: string) => ({ error: `policyascode: Warp sent ${what}, so POLICY.md was not checked against it and the call is denied. The event may have changed shape: update policyascode.` });

/** An MCP call's arguments: an object, or the JSON string the MCP events carry. */
function mcpArgs(raw: unknown): Record<string, unknown> {
  if (isMap(raw)) return raw;
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return isMap(v) ? v : { value: v };
  } catch {
    return { raw };
  }
}

/** A file edit as the patch text the shared check reads, or undefined when an edit names no file. */
function editPatch(name: string, ti: Record<string, unknown>): string | undefined {
  const lines: string[] = [];
  const top = str(ti.file_path);
  const edits = Array.isArray(ti.edits) ? ti.edits : [];
  for (const e of edits) {
    if (!isMap(e)) return undefined;
    const file = str(e.file_path) ?? top;
    if (!file) return undefined;
    lines.push(`*** ${e.kind === 'delete' || name === 'Delete' ? 'Delete' : 'Update'} File: ${file}`);
    const to = str(e.move_to);
    if (to) lines.push(`*** Move to: ${to}`);
  }
  if (!edits.length && top) lines.push(`*** ${name === 'Delete' ? 'Delete' : 'Update'} File: ${top}`);
  // A line break inside a path would read as another patch line.
  return lines.length && lines.every((l) => !/[\r\n]/.test(l)) ? lines.join('\n') : undefined;
}

/** The Warp event as a tool call in the shape the shared check reads; undefined for an event or a tool no rule can speak about. */
export function warpCall(input: HookInput, projectDir?: string): HookInput | { error: string } | undefined {
  const roots = Array.isArray(input.workspace_roots) ? (input.workspace_roots as unknown[]).filter((r): r is string => typeof r === 'string') : [];
  const cwd = str(input.cwd) ?? projectDir ?? roots[0];
  const call = (tool_name: string, tool_input: Record<string, unknown>, at = cwd): HookInput => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, ...(at ? { cwd: at } : {}) });
  const mcp = (tool: string | undefined, raw: unknown): HookInput | { error: string } => {
    if (!tool) return unread('an MCP call with no tool name');
    const server = str(input.mcp_server_name);
    return server ? call(`mcp__${server}__${tool}`, mcpArgs(raw)) : call('warp.mcp', { tool, server: str(input.mcp_server_id) ?? 'unknown', input: mcpArgs(raw) });
  };
  switch (input.hook_event_name) {
    case 'beforeShellExecution': {
      const command = str(input.command);
      return command ? call('Bash', { command }) : unread('a shell event with no readable command');
    }
    case 'beforeMCPExecution':
      return mcp(str(input.tool_name), input.tool_input);
    case 'preToolUse': {
      const name = str(input.tool_name);
      if (!name) return unread('a tool call with no name');
      const ti = isMap(input.tool_input) ? input.tool_input : {};
      if (name.startsWith('MCP:')) return mcp(str(name.slice(4)), input.tool_input);
      switch (name) {
        case 'Shell': {
          const command = str(ti.command);
          return command ? call('Bash', { command }, str(ti.cwd) ?? cwd) : unread('a Shell call with no readable command');
        }
        case 'ShellWrite': {
          // Text typed into a command that is already running, which may be a shell. The field is not documented.
          const text = str(ti.input) ?? str(ti.text) ?? str(ti.command);
          return text ? call('Bash', { command: text }) : unread('text for a running command that could not be read');
        }
        case 'Read': {
          const file = str(ti.file_path);
          return file ? call('Read', { file_path: file }) : unread('a Read call with no file path');
        }
        case 'Write':
        case 'Delete': {
          const patch = editPatch(name, ti);
          return patch ? call('apply_patch', { command: patch }) : unread(`a ${name} call with no readable file path`);
        }
        case 'Grep':
        case 'Glob':
        case 'SearchCodebase':
          return call(name === 'Glob' ? 'Glob' : 'Grep', { ...(str(ti.path) ? { path: ti.path } : {}), ...(str(ti.pattern) ? { pattern: ti.pattern } : {}), ...(str(ti.glob) ? { glob: ti.glob } : {}) });
        default:
          return undefined; // no POLICY.md action stands for it: Warp's own permissions decide
      }
    }
    default:
      return undefined;
  }
}

export function decideWarp(input: HookInput, opts: HookOptions = {}): WarpOutput {
  const call = warpCall(input, opts.projectDir);
  if (!call) return ALLOW;
  if ('error' in call) return deny(call.error as string);
  const v = check(call, { bothShells: process.platform === 'win32', ...opts }, WARP_HOST);
  if (!v) return ALLOW;
  if (v.effect === 'deny') return deny(v.reason);
  const who = v.approvers?.length ? ` from ${v.approvers.join(', ')}` : '';
  return deny(`This needs a person's approval${who}, and nobody can answer inside a factory run, so policyascode denies it. ${v.reason}`);
}

/** Read the hook input, decide, and return what to print. It always prints an answer, because a strict source denies on none. */
export function runWarpHook(stdin: string, opts: HookOptions = {}): string {
  const input = parseInput(stdin);
  if (typeof input === 'string') return JSON.stringify(deny(input));
  try {
    return JSON.stringify(decideWarp(input, opts));
  } catch (e) {
    return JSON.stringify(deny(failed(e).reason));
  }
}
