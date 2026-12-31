/**
 * The Factory Droid PreToolUse hook (https://docs.factory.com/harness/hooks.md). Droid sends one
 * tool call as JSON on stdin (`tool_name`, `tool_input`, `cwd`) with its own tool names: `Execute`,
 * `Create`, `Edit`, `ApplyPatch`, `FetchUrl` and, for MCP, `<server>__<tool>` (or `<server>___<tool>`). This turns each call
 * into the shape the shared check in core.ts reads.
 *
 * - A deny rule, a require_approval rule, a built-in protection and a broken policy all deny. A
 *   Droid hook that answers "ask" does not prompt anyone: normal permissions apply.
 * - A call to a known tool whose input cannot be read is denied.
 * - A tool this file does not know is denied, unless a droid.tool.<name> rule allows it.
 * - A call no rule matches prints nothing, so Droid's own settings decide.
 *
 * A deny is written as JSON on stdout and also ends with exit code 2 and the reason on stderr.
 * Droid reads stdout as plain text, and so passes the call, when anything else is printed before
 * the JSON; exit code 2 blocks whatever stdout holds.
 */
import { check, failed, parseInput, patchFiles, type HookHost, type HookInput, type HookOptions, type HookVerdict } from './core.js';

export const DROID_HOST: HookHost = { hookFile: '.factory/hooks.json', launchers: true };

/** The exit code that blocks a tool call in Droid. */
export const DROID_BLOCK = 2;

/**
 * Tools that change and read nothing POLICY.md names. Script runs a program whose tool calls each
 * reach this hook; Task starts a subagent, which is its own session on the same machine.
 */
export const DROID_UNCHECKED_TOOLS = ['Task', 'TaskOutput', 'TaskStop', 'TodoWrite', 'AskUser', 'ExitSpecMode', 'Skill', 'ToolSearch', 'Script', 'WaitForScript', 'ReadTask', 'ListTasks'];

export interface DroidRun {
  out: string;
  err?: string;
  code?: number;
}

/** True for input only Factory Droid sends: its tool names, or its permission modes. */
export function fromDroid(input: HookInput): boolean {
  const tool = String(input.tool_name ?? '');
  if (['Execute', 'Create', 'ApplyPatch', 'FetchUrl'].includes(tool)) return true;
  if (!tool.startsWith('mcp__') && /.__./.test(tool)) return true;
  return typeof input.permission_mode === 'string' && /^(off|spec|auto-(low|medium|high))$/.test(input.permission_mode);
}

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);

/** Every string in a value, however deep, with the key it sits under. */
function strings(v: unknown, key = '', depth = 0): Array<[string, string]> {
  if (typeof v === 'string') return v === '' ? [] : [[key, v]];
  if (depth > 6 || v === null || typeof v !== 'object') return [];
  if (Array.isArray(v)) return v.flatMap((x) => strings(x, key, depth + 1));
  return Object.entries(v).flatMap(([k, x]) => strings(x, k, depth + 1));
}

/**
 * A command line as cmd.exe reads it, for the PowerShell reader, which keeps backslashes as they
 * are: `^` escapes are dropped and so are the switches of the file commands (del /f /q x).
 */
export function cmdReading(command: string): string {
  return command
    .replace(/\^(\r?\n)?/g, '')
    .replace(/(^|[&|(]\s*)(del|erase|rd|rmdir|copy|move|ren|rename|type)((?:\s+\/[A-Za-z](?::[^\s&|]*)?)+)(?=\s|$)/gi, '$1$2')
    .replace(/(^|[&|(]\s*)rd(?=\s)/gi, '$1rmdir');
}

type Mapped = { calls: Array<{ call: HookInput; bothShells?: boolean }> } | { deny: string };

/** The calls one Droid call stands for, in the shape the shared check reads, or why it is denied. */
export function droidCalls(input: HookInput): Mapped {
  const tool = str(input.tool_name);
  if (!tool) return { deny: 'policyascode: Droid sent a tool call with no tool name, so POLICY.md was not checked against it.' };
  if (DROID_UNCHECKED_TOOLS.includes(tool)) return { calls: [] };
  const unreadable = (what: string): Mapped => ({
    deny: `policyascode: could not read the ${what} of this ${tool} call, so POLICY.md was not checked against it. The tool's input may have changed shape: update policyascode, or make the change yourself.`,
  });
  const raw: unknown = input.tool_input;
  const ti = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const as = (tool_name: string, tool_input: Record<string, unknown>) => ({ call: { ...input, tool_name, tool_input } });
  switch (tool) {
    case 'Execute': {
      const command = str(ti.command);
      if (!command) return unreadable('command');
      // Droid's shell depends on the machine, so the line is read as POSIX, PowerShell and cmd.
      const cmd = cmdReading(command);
      return { calls: [{ ...as('Bash', { command }), bothShells: true }, ...(cmd === command ? [] : [as('PowerShell', { command: cmd })])] };
    }
    case 'Create':
    case 'Edit': {
      const file = str(ti.file_path);
      return file ? { calls: [as('Edit', { file_path: file })] } : unreadable('file path');
    }
    case 'ApplyPatch': {
      // Droid does not document the field that holds the patch, so every string is searched.
      const patches = strings(raw).map(([, v]) => v).filter((v) => patchFiles(v).length > 0);
      if (!patches.length) return unreadable('patch');
      const file = str(ti.file_path);
      return { calls: [...patches.map((command) => as('apply_patch', { command })), ...(file ? [as('Edit', { file_path: file })] : [])] };
    }
    case 'Read': {
      const file = str(ti.file_path) ?? str(ti.path);
      return file ? { calls: [as('Read', { file_path: file })] } : unreadable('file path');
    }
    case 'LS':
    case 'Grep':
    case 'Glob': {
      // Droid does not document these inputs: every string but a search expression is checked, as
      // a file filter when its field name says so and as a path otherwise.
      if (raw === null || typeof raw !== 'object') return unreadable('input');
      const all = strings(raw).filter(([k]) => !/exclude/i.test(k) && !(tool === 'Grep' && /^(pattern|query|regex)$/i.test(k)));
      const isFilter = (k: string) => /glob|pattern|include/i.test(k);
      const paths = all.filter(([k]) => !isFilter(k)).map(([, v]) => v);
      const filters = all.filter(([k]) => isFilter(k)).map(([, v]) => v);
      const roots = all.filter(([k]) => /^(path|folder|directory|directory_path)$/.test(k)).map(([, v]) => v);
      return {
        calls: [
          ...(paths.length ? paths : ['.']).map((path) => as('LS', { path })),
          ...(roots.length ? roots : ['.']).flatMap((path) => filters.map((pattern) => as('Glob', { path, pattern }))),
        ],
      };
    }
    case 'FetchUrl': {
      const url = str(ti.url);
      return url ? { calls: [as('WebFetch', { url })] } : unreadable('URL');
    }
    case 'WebSearch': {
      const query = str(ti.query);
      return query ? { calls: [as('WebSearch', { query })] } : unreadable('query');
    }
    default:
      if (/.__./.test(tool)) return { calls: [as(tool, ti)] };
      return { calls: [as('droid.tool', { tool })] };
  }
}

export function deniedDroid(v: HookVerdict): DroidRun {
  let reason = v.reason;
  if (v.effect === 'ask') {
    const who = v.approvers && v.approvers.length ? ` from ${v.approvers.join(', ')}` : '';
    reason = `This needs a person's approval${who}, and a Droid hook cannot ask for it, so policyascode denies the call. ${v.reason}`;
  }
  return {
    out: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }),
    err: reason,
    code: DROID_BLOCK,
  };
}

/** The verdict for one Droid call: a deny before an ask, and undefined when nothing holds it. */
export function checkDroid(input: HookInput, opts: HookOptions = {}): HookVerdict | undefined {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return undefined;
  const mapped = droidCalls(input);
  if ('deny' in mapped) return { effect: 'deny', reason: mapped.deny };
  let held: HookVerdict | undefined;
  for (const { call, bothShells } of mapped.calls) {
    const v = check(call, { ...opts, ...(bothShells ? { bothShells } : {}) }, DROID_HOST);
    if (v?.effect === 'deny') return v;
    // A built-in ask (no rule) wins over a rule's ask: an approval of the rule must not pass it.
    if (v && (!held || (held.rule && !v.rule))) held = v;
  }
  return held;
}

/** Read the hook input, decide, and return what to print and how to exit. */
export function runDroidHook(stdin: string, opts: HookOptions = {}): DroidRun {
  const input = parseInput(stdin);
  if (typeof input === 'string') return deniedDroid({ effect: 'deny', reason: input });
  try {
    const v = checkDroid(input, opts);
    return v ? deniedDroid(v) : { out: '' };
  } catch (e) {
    return deniedDroid(failed(e));
  }
}
