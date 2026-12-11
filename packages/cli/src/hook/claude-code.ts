/**
 * The Claude Code PreToolUse hook. Claude Code sends one tool call as JSON on stdin; this maps
 * it to POLICY.md actions, evaluates them with the same engine as `policyascode test` and the
 * MCP `policy_explain` tool, and prints a hook decision.
 *
 * - A matching `deny` rule prints permissionDecision "deny".
 * - A matching `require_approval` rule prints permissionDecision "ask".
 * - `auto_approve`, the policy's `default`, and tool calls no action maps to print nothing, so
 *   Claude Code's own permission settings decide. The hook never prints "allow".
 * - When POLICY.md is missing or has errors, or the input cannot be read, it prints "ask" with
 *   the reason, so a broken policy never lets a call through unseen and never locks the person
 *   out of fixing it.
 *
 * It reads files only, makes no network calls, and keeps nothing between calls.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { explain } from '../explain.js';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import type { Decision, MergedPolicy } from '../types.js';
import { STRICTNESS } from '../types.js';
import { gitPush, simpleCommands, stripWrappers } from './shell.js';

export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
  [key: string]: unknown;
}

export interface HookOutput {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    permissionDecision: 'deny' | 'ask';
    permissionDecisionReason: string;
  };
}

/** One POLICY.md action derived from a tool call. `file` is an absolute path, made relative later. */
export interface ToolAction {
  action: string;
  args: Record<string, unknown>;
  /** For file.read and file.write: the absolute path the tool touches. */
  file?: string;
}

export { HOOK_ACTIONS, MCP_ARGS, hookChecks } from './actions.js';

const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const SHELL_TOOLS = ['Bash', 'PowerShell'];

// ---------------------------------------------------------------------------------------------
// Paths

const isWin = (p: string) => /^[A-Za-z]:([\\/]|$)/.test(p) || p.startsWith('\\\\');

/** Absolute form of `p`, resolved against `cwd` when it is relative. Windows paths stay Windows paths. */
export function absolute(p: string, cwd: string): string {
  if (isWin(p) || isWin(cwd)) return win32.resolve(cwd, p);
  return posix.resolve(cwd, p);
}

/**
 * The path as a POLICY.md rule sees it: relative to `root` with forward slashes, or the absolute
 * path with forward slashes when it lies outside `root`. Windows paths compare without case.
 */
export function policyPath(abs: string, root: string): string {
  const rel = relativeInside(abs, root);
  if (rel === undefined) return abs.replace(/\\/g, '/');
  return rel === '' ? '.' : rel;
}

/** `abs` relative to `root` with forward slashes, or undefined when it lies outside `root`. */
export function relativeInside(abs: string, root: string): string | undefined {
  const win = isWin(abs) || isWin(root);
  const rel = win ? win32.relative(root, abs) : posix.relative(root, abs);
  const outside = rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || (win ? win32.isAbsolute(rel) : posix.isAbsolute(rel));
  return outside ? undefined : rel.replace(/\\/g, '/');
}

// ---------------------------------------------------------------------------------------------
// Tool call to actions

export interface MapOptions {
  /** The current branch, for a git push that names no refspec. */
  currentBranch?: (cwd: string) => string | undefined;
}

/** The POLICY.md actions one tool call stands for. An empty list means the hook has nothing to check. */
export function actionsFor(input: HookInput, opts: MapOptions = {}): ToolAction[] {
  const tool = String(input.tool_name ?? '');
  const ti = (input.tool_input ?? {}) as Record<string, unknown>;
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  const out: ToolAction[] = [];
  const fileAction = (action: 'file.read' | 'file.write', p: string) => out.push({ action, args: {}, file: absolute(p, cwd) });

  if (SHELL_TOOLS.includes(tool)) {
    const command = str(ti.command);
    if (!command) return out;
    out.push({ action: 'shell.exec', args: { command } });
    const seen = new Set([command]);
    for (const c of simpleCommands(command)) {
      const bare = stripWrappers(c.words);
      for (const variant of [c.text, c.words.join(' '), bare.join(' ')]) {
        if (variant && !seen.has(variant)) {
          seen.add(variant);
          out.push({ action: 'shell.exec', args: { command: variant } });
        }
      }
      const push = gitPush(bare);
      if (push) {
        const base = { ...(push.remote !== undefined ? { remote: push.remote } : {}) };
        if (push.branches.length === 0) {
          const branch = opts.currentBranch?.(cwd);
          out.push({ action: 'git.push', args: { force: push.force, ...(branch ? { branch } : {}), ...base } });
        }
        for (const b of push.branches) {
          const branch = b.branch === 'HEAD' ? opts.currentBranch?.(cwd) : b.branch;
          out.push({ action: 'git.push', args: { force: push.force || b.force, ...(branch ? { branch } : {}), ...base } });
        }
      }
      for (const w of c.writes) fileAction('file.write', w);
    }
    return out;
  }
  if (WRITE_TOOLS.includes(tool)) {
    const p = str(ti.file_path) ?? str(ti.notebook_path);
    if (p) fileAction('file.write', p);
    return out;
  }
  if (tool === 'Read') {
    const p = str(ti.file_path);
    if (p) fileAction('file.read', p);
    return out;
  }
  if (tool === 'Grep' || tool === 'Glob' || tool === 'LS') {
    fileAction('file.read', str(ti.path) ?? cwd);
    return out;
  }
  if (tool === 'WebFetch') {
    const url = str(ti.url);
    if (!url) return out;
    let host: string | undefined;
    try {
      host = new URL(url).hostname;
    } catch {
      host = undefined;
    }
    out.push({ action: 'web.fetch', args: { url, ...(host ? { host } : {}) } });
    return out;
  }
  if (tool === 'WebSearch') {
    const query = str(ti.query);
    if (query) out.push({ action: 'web.search', args: { query } });
    return out;
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) {
    const seg = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');
    out.push({ action: `mcp.${seg(mcp[1]!)}.${seg(mcp[2]!)}`, args: { server: mcp[1], tool: mcp[2], input: ti } });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Finding the policy

/** Nearest POLICY.md from `dir` upward, stopping at the folder that holds `.git`. */
export function findPolicy(dir: string, file = 'POLICY.md'): string | undefined {
  let d = dir;
  for (let i = 0; i < 64; i++) {
    const p = absolute(file, d);
    if (isFile(p)) return p;
    if (existsSync(absolute('.git', d))) return undefined;
    const up = isWin(d) ? win32.dirname(d) : posix.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The branch HEAD points at, read from the .git folder or file; undefined when detached or unknown. */
export function currentBranch(cwd: string): string | undefined {
  let d = cwd;
  for (let i = 0; i < 64; i++) {
    const g = absolute('.git', d);
    try {
      const st = statSync(g);
      let gitDir = g;
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(g, 'utf8'));
        if (!m) return undefined;
        gitDir = absolute(m[1]!.trim(), d);
      }
      const head = readFileSync(absolute('HEAD', gitDir), 'utf8');
      const ref = /^ref:\s*refs\/heads\/(.+)$/m.exec(head);
      return ref ? ref[1]!.trim() : undefined;
    } catch {
      // keep walking up
    }
    const up = isWin(d) ? win32.dirname(d) : posix.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Deciding

export interface HookOptions {
  /** Start here instead of the input's cwd. */
  cwd?: string;
  /** Policy file name (default POLICY.md). */
  file?: string;
  /** CLAUDE_PROJECT_DIR, tried when nothing is found from the input's cwd. */
  projectDir?: string;
}

interface Loaded {
  policy: MergedPolicy;
  /** Folder of the org file (top of the extends chain): file paths are relative to it. */
  root: string;
}

function load(entry: string, cache: Map<string, Loaded | string>): Loaded | string {
  const hit = cache.get(entry);
  if (hit) return hit;
  const dir = isWin(entry) ? win32.dirname(entry) : posix.dirname(entry);
  const name = isWin(entry) ? win32.basename(entry) : posix.basename(entry);
  let result: Loaded | string;
  try {
    const policy = loadPolicy(name, { cwd: dir });
    if (hasErrors(policy)) {
      const first = policy.diagnostics.filter((d) => d.severity === 'error').slice(0, 3).map((d) => formatDiagnostic(d)).join('; ');
      result = `${entry} has errors (${first}). Run "npx policyascode validate" and fix it.`;
    } else {
      const org = absolute(policy.chain[0] ?? name, dir);
      result = { policy, root: isWin(org) ? win32.dirname(org) : posix.dirname(org) };
    }
  } catch (e) {
    result = `${entry} could not be read: ${(e as Error).message}`;
  }
  cache.set(entry, result);
  return result;
}

const ask = (reason: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason },
});

/** Decide one tool call. Returns undefined when the hook has no decision and Claude Code's own settings apply. */
export function decide(input: HookInput, opts: HookOptions = {}): HookOutput | undefined {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return undefined;
  const actions = actionsFor(input, { currentBranch });
  if (actions.length === 0) return undefined;

  const file = opts.file ?? 'POLICY.md';
  const starts = [opts.cwd, typeof input.cwd === 'string' ? input.cwd : undefined, opts.projectDir].filter((d): d is string => Boolean(d));
  let entry: string | undefined;
  for (const s of starts) {
    entry = findPolicy(s, file);
    if (entry) break;
  }
  if (!entry) {
    return ask(`policyascode: no ${file} found from ${starts[0] ?? 'the current folder'}, but .claude/settings.json runs the policyascode hook. Restore ${file}, or remove the hook entry, then try again.`);
  }

  const cache = new Map<string, Loaded | string>();
  const session = load(entry, cache);
  if (typeof session === 'string') return ask(`policyascode: ${session} Until then every tool call asks first.`);

  let best: { decision: Decision; action: ToolAction; args: Record<string, unknown>; loaded: Loaded } | undefined;
  for (const a of actions) {
    let loaded: Loaded = session;
    let args = a.args;
    if (a.file) {
      // A file inside the policy's tree uses the POLICY.md nearest to it, which extends the org file.
      if (relativeInside(a.file, session.root) !== undefined) {
        const dir = isWin(a.file) ? win32.dirname(a.file) : posix.dirname(a.file);
        const near = findPolicy(dir, file);
        if (near && near !== entry) {
          const l = load(near, cache);
          if (typeof l === 'string') return ask(`policyascode: ${l} Until then every tool call asks first.`);
          loaded = l;
        }
      }
      args = { ...a.args, path: policyPath(a.file, loaded.root) };
    }
    const d = evaluate(loaded.policy, { action: a.action, args });
    if (!d.matched || d.effect === 'auto_approve') continue;
    if (!best || STRICTNESS[d.effect] > STRICTNESS[best.decision.effect]) best = { decision: d, action: a, args, loaded };
    if (d.effect === 'deny') break;
  }
  if (!best) return undefined;

  const { decision: d, args, loaded } = best;
  const why = summary(explain(loaded.policy, { action: best.action.action, args }).reason);
  const what = `${best.action.action} ${describe(args)}`;
  const rule = d.matched!;
  if (d.effect === 'deny') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `Denied by POLICY.md rule "${rule.id}" (${rule.file}, policy "${rule.policy}") for ${what}.${why ? ' ' + why : ''}`,
      },
    };
  }
  const who = d.approvers.length ? ` from ${d.approvers.join(', ')}` : '';
  return ask(`POLICY.md rule "${rule.id}" (${rule.file}, policy "${rule.policy}") requires approval${who} for ${what}.${why ? ' ' + why : ''}`);
}

function describe(args: Record<string, unknown>): string {
  const parts = Object.entries(args)
    .filter(([k]) => k !== 'input')
    .map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v.length > 120 ? v.slice(0, 117) + '...' : v) : String(v)}`);
  return parts.length ? `(${parts.join(', ')})` : '';
}

/** The section prose, without its heading, cut to a few hundred characters. */
function summary(reason: string): string {
  const text = reason
    .split('\n')
    .filter((l) => !/^#{1,6}\s/.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 400 ? text.slice(0, 397) + '...' : text;
}

/** Read the hook input, decide, and return what to print (an empty string for no decision). */
export function runHook(stdin: string, opts: HookOptions = {}): string {
  let input: HookInput;
  try {
    input = JSON.parse(stdin) as HookInput;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('not a JSON object');
  } catch (e) {
    return JSON.stringify(ask(`policyascode: the hook input is not valid JSON (${(e as Error).message}), so the call was not checked against POLICY.md.`));
  }
  try {
    const out = decide(input, opts);
    return out ? JSON.stringify(out) : '';
  } catch (e) {
    return JSON.stringify(ask(`policyascode: the hook failed (${(e as Error).message}), so the call was not checked against POLICY.md.`));
  }
}
