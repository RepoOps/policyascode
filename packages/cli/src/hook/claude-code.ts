/**
 * The Claude Code PreToolUse hook. Claude Code sends one tool call as JSON on stdin; this maps
 * it to POLICY.md actions, evaluates them with the same engine as `policyascode test` and the
 * MCP `policy_explain` tool, and prints a hook decision.
 *
 * - A matching `deny` rule prints permissionDecision "deny".
 * - A matching `require_approval` rule prints permissionDecision "ask".
 * - A write to a file of the policy chain or to .claude/settings*.json prints "ask" (built in).
 * - `auto_approve`, the policy's `default`, and tool calls no action maps to print nothing, so
 *   Claude Code's own permission settings decide. The hook never prints "allow".
 * - When POLICY.md is missing or has errors, or the input cannot be read, it prints "ask" with
 *   the reason, so a broken policy never lets a call through unseen and never locks the person
 *   out of fixing it.
 *
 * It reads the policy files, the .git HEAD file to learn the current branch, and the folders on
 * the way to a path (to resolve links). It makes no network calls and keeps nothing between calls.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { explain } from '../explain.js';
import { evaluate, parseExpr, type Expr } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import type { Decision, MergedPolicy } from '../types.js';
import { STRICTNESS } from '../types.js';
import { defaultCaseInsensitive, gitPush, simpleCommands } from './shell.js';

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

/** One POLICY.md action derived from a tool call. */
export interface ToolAction {
  action: string;
  args: Record<string, unknown>;
  /** For file.read and file.write: the absolute path the tool touches. */
  file?: string;
  /** git.push whose branch the command does not say: checked against every branch a rule names. */
  uncertainBranch?: boolean;
  /** Found inside code another program runs (python -c and the like). */
  indirect?: boolean;
  /** The folder the action happens in, for finding a folder POLICY.md. */
  dir?: string;
}

export { HOOK_ACTIONS, MCP_ARGS, hookChecks } from './actions.js';

const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const SHELL_TOOLS = ['Bash', 'PowerShell', 'Monitor'];

// ---------------------------------------------------------------------------------------------
// Paths

const isWin = (p: string) => /^[A-Za-z]:([\\/]|$)/.test(p) || p.startsWith('\\\\');
const pathApi = (p: string) => (isWin(p) ? win32 : posix);

/** Absolute form of `p`, resolved against `cwd` when it is relative. Windows paths stay Windows paths. */
export function absolute(p: string, cwd: string): string {
  if (isWin(p) || isWin(cwd)) return win32.resolve(cwd, p);
  return posix.resolve(cwd, p);
}

/**
 * The file a Windows path really names: NTFS stream suffixes (`::$DATA`, `:name`) and trailing
 * dots and spaces of each part are dropped, as Windows does. Other paths are returned as is.
 */
export function windowsCanonical(p: string): string {
  if (!isWin(p)) return p;
  const m = /^([A-Za-z]:|\\\\[^\\/]+[\\/][^\\/]+)(.*)$/s.exec(p);
  if (!m) return p;
  const parts = m[2]!.split(/[\\/]/).map((seg) => {
    if (seg === '.' || seg === '..') return seg;
    const noStream = seg.includes(':') ? seg.slice(0, seg.indexOf(':')) : seg;
    return noStream.replace(/[. ]+$/, '') || noStream;
  });
  return win32.normalize(m[1] + parts.join('\\'));
}

/**
 * Resolve links (symlinks, junctions) and short names in the deepest part of the path that
 * exists, so a link into secrets/ is checked as secrets/. Only on the platform the path is for.
 */
export function realFile(p: string): string {
  const api = pathApi(p);
  if (isWin(p) !== (process.platform === 'win32')) return p;
  let head = p;
  const tail: string[] = [];
  for (let i = 0; i < 64; i++) {
    if (existsSync(head)) {
      try {
        const real = realpathSync.native(head);
        return tail.length ? api.join(real, ...tail.reverse()) : real;
      } catch {
        return p;
      }
    }
    const up = api.dirname(head);
    if (up === head) return p;
    tail.push(api.basename(head));
    head = up;
  }
  return p;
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

function samePath(a: string, b: string, ci: boolean): boolean {
  const n = (p: string) => (ci ? p.replace(/\\/g, '/').toLowerCase() : p.replace(/\\/g, '/'));
  return n(a) === n(b);
}

// ---------------------------------------------------------------------------------------------
// Tool call to actions

export interface MapOptions {
  /** The current branch in a folder, for a push of HEAD; undefined when it cannot be read. */
  currentBranch?: (dir: string) => string | undefined;
  /** Program names and paths ignore case (Windows and macOS). */
  caseInsensitive?: boolean;
}

/** The POLICY.md actions one tool call stands for. An empty list means the hook has nothing to check. */
export function actionsFor(input: HookInput, opts: MapOptions = {}): ToolAction[] {
  const tool = String(input.tool_name ?? '');
  const ti = (input.tool_input ?? {}) as Record<string, unknown>;
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const ci = opts.caseInsensitive ?? defaultCaseInsensitive();
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  const out: ToolAction[] = [];
  const fileAction = (action: 'file.read' | 'file.write', p: string, base: string, extra: Partial<ToolAction> = {}) => {
    const file = absolute(p, base);
    out.push({ action, args: {}, file, ...extra });
  };

  if (SHELL_TOOLS.includes(tool)) {
    const command = str(ti.command);
    if (!command) return out;
    out.push({ action: 'shell.exec', args: { command }, dir: cwd });
    const seen = new Set([command]);
    let here = cwd;
    for (const c of simpleCommands(command, { powershell: tool === 'PowerShell', caseInsensitive: ci || tool === 'PowerShell' })) {
      const extra: Partial<ToolAction> = { dir: here, ...(c.indirect ? { indirect: true } : {}) };
      for (const words of [[c.text], c.words, c.core, ...c.alts]) {
        const variant = words.join(' ').trim();
        if (variant && !seen.has(variant)) {
          seen.add(variant);
          out.push({ action: 'shell.exec', args: { command: variant }, ...extra });
        }
      }
      const push = gitPush(c.core, ci) ?? c.alts.map((a) => gitPush(a, ci)).find(Boolean);
      if (push) {
        const dir = push.dir !== undefined ? absolute(push.dir, here) : here;
        const remote = push.remote !== undefined ? { remote: push.remote } : {};
        for (const t of push.targets) {
          const branch = t.current ? opts.currentBranch?.(dir) : t.branch;
          if (branch === undefined || t.uncertain) {
            out.push({ action: 'git.push', args: { force: t.force, ...remote }, uncertainBranch: true, ...extra });
          } else {
            out.push({ action: 'git.push', args: { force: t.force, branch, ...remote }, ...extra });
          }
        }
      }
      for (const w of c.writes) fileAction('file.write', w, here, extra);
      for (const r of c.reads) fileAction('file.read', r, here, extra);
      if (c.cd !== undefined) here = absolute(c.cd, here);
    }
    return out;
  }
  if (WRITE_TOOLS.includes(tool)) {
    const p = str(ti.file_path) ?? str(ti.notebook_path);
    if (p) fileAction('file.write', p, cwd);
    return out;
  }
  if (tool === 'Read') {
    const p = str(ti.file_path);
    if (p) fileAction('file.read', p, cwd);
    return out;
  }
  if (tool === 'Grep' || tool === 'Glob' || tool === 'LS') {
    const dir = str(ti.path) ?? cwd;
    fileAction('file.read', dir, cwd);
    // The files the search reads: the glob filter or pattern, under the folder.
    const pattern = tool === 'Glob' ? str(ti.pattern) : str(ti.glob);
    if (pattern) fileAction('file.read', pattern, absolute(dir, cwd));
    return out;
  }
  if (tool === 'WebFetch') {
    const url = str(ti.url);
    if (!url) return out;
    let host: string | undefined;
    try {
      host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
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
    const server = mcp[1]!;
    const name = mcp[2]!;
    out.push({ action: `mcp.${seg(server)}.${seg(name)}`, args: { server, tool: name, input: ti } });
    // Plugin servers are named plugin_<plugin>_<server>. Names can hold "_", so try each split:
    // a rule on mcp.github.* also covers mcp__plugin_github_github__create_issue.
    if (server.startsWith('plugin_')) {
      const parts = server.slice('plugin_'.length).split('_');
      for (let i = 1; i < parts.length; i++) {
        const s = parts.slice(i).join('_');
        out.push({ action: `mcp.${seg(s)}.${seg(name)}`, args: { server: s, tool: name, input: ti } });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Finding the policy

/** The folder that holds `.git`, from `dir` upward. */
export function gitRoot(dir: string): string | undefined {
  const api = pathApi(dir);
  let d = dir;
  for (let i = 0; i < 64; i++) {
    if (existsSync(api.join(d, '.git'))) return d;
    const up = api.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

/** Nearest POLICY.md from `dir` upward, stopping at the folder that holds `.git`. */
export function findPolicy(dir: string, file = 'POLICY.md'): string | undefined {
  const api = pathApi(dir);
  let d = dir;
  for (let i = 0; i < 64; i++) {
    const p = api.join(d, file);
    if (isFile(p)) return p;
    if (existsSync(api.join(d, '.git'))) return undefined;
    const up = api.dirname(d);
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
export function currentBranch(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const root = gitRoot(dir);
  if (!root) return undefined;
  const api = pathApi(root);
  const g = api.join(root, '.git');
  try {
    let gitDir = g;
    if (statSync(g).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(g, 'utf8'));
      if (!m) return undefined;
      gitDir = absolute(m[1]!.trim(), root);
    }
    const head = readFileSync(api.join(gitDir, 'HEAD'), 'utf8');
    const ref = /^ref:\s*refs\/heads\/(.+)$/m.exec(head);
    return ref ? ref[1]!.trim() : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Deciding

export interface HookOptions {
  /** The session folder, instead of CLAUDE_PROJECT_DIR or the git root of the input's cwd. */
  cwd?: string;
  /** Policy file name (default POLICY.md). */
  file?: string;
  /** CLAUDE_PROJECT_DIR: the folder the session started in. */
  projectDir?: string;
  /** Program names and paths ignore case. Default: true on Windows and macOS. */
  caseInsensitive?: boolean;
}

interface Loaded {
  entry: string;
  policy: MergedPolicy;
  /** Folder of the org file (top of the extends chain): file paths are relative to it. */
  root: string;
  /** Absolute paths of every file in the extends chain, org file first. */
  files: string[];
}

function load(entry: string, cache: Map<string, Loaded | string>): Loaded | string {
  const hit = cache.get(entry);
  if (hit) return hit;
  const api = pathApi(entry);
  const dir = api.dirname(entry);
  const name = api.basename(entry);
  let result: Loaded | string;
  try {
    const policy = loadPolicy(name, { cwd: dir });
    if (hasErrors(policy)) {
      const first = policy.diagnostics.filter((d) => d.severity === 'error').slice(0, 3).map((d) => formatDiagnostic(d)).join('; ');
      result = `${entry} has errors (${first}). Run "npx policyascode validate" and fix it.`;
    } else {
      const files = policy.chain.map((f) => realFile(absolute(f, dir)));
      result = { entry, policy, root: api.dirname(files[0] ?? entry), files };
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

/** Every string a git.push rule compares to, so an unknown branch is checked against each. */
function branchCandidates(policy: MergedPolicy, current: string | undefined): Array<string | undefined> {
  const out = new Set<string | undefined>([undefined, 'main', 'master']);
  if (current) out.add(current);
  const walk = (e: Expr): void => {
    if (e.kind === 'lit' && typeof e.value === 'string') out.add(e.value);
    if (e.kind === 'list') e.items.forEach(walk);
    if (e.kind === 'binary') {
      walk(e.left);
      walk(e.right);
    }
    if (e.kind === 'unary') walk(e.arg);
    if (e.kind === 'call') {
      if (e.target) walk(e.target);
      e.args.forEach(walk);
    }
  };
  for (const r of policy.rules) {
    if (!r.match.when || !(r.match.action === 'git.push' || r.match.action === 'git.*' || r.match.action === '*')) continue;
    try {
      walk(parseExpr(r.match.when));
    } catch {
      // a rule that does not parse cannot match
    }
  }
  return [...out];
}

interface Verdict {
  decision: Decision;
  action: ToolAction;
  args: Record<string, unknown>;
  loaded: Loaded;
}

/** Decide one tool call. Returns undefined when the hook has no decision and Claude Code's own settings apply. */
export function decide(input: HookInput, opts: HookOptions = {}): HookOutput | undefined {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return undefined;
  const ci = opts.caseInsensitive ?? defaultCaseInsensitive();
  const actions = actionsFor(input, { currentBranch, caseInsensitive: ci });
  if (actions.length === 0) return undefined;

  const file = opts.file ?? 'POLICY.md';
  const inputCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  // The session's policy comes from where the session started, not from wherever Claude has
  // moved to: CLAUDE_PROJECT_DIR, else the git root of the working folder.
  const start = opts.cwd ?? opts.projectDir ?? (inputCwd ? gitRoot(inputCwd) ?? inputCwd : undefined) ?? process.cwd();
  const entry = findPolicy(start, file);
  if (!entry) {
    return ask(`policyascode: no ${file} found from ${start}, but .claude/settings.json runs the policyascode hook. Restore ${file}, or remove the hook entry, then try again.`);
  }
  const cache = new Map<string, Loaded | string>();
  const session = load(entry, cache);
  if (typeof session === 'string') return ask(`policyascode: ${session} Until then every tool call asks first.`);
  const sessionOrg = session.files[0]!;

  // A folder POLICY.md counts only when its extends chain reaches the session's org file, so a
  // file dropped into a folder can add rules but never replace the policy.
  const policyFor = (dir: string | undefined): Loaded => {
    if (!dir || relativeInside(dir, session.root) === undefined) return session;
    const near = findPolicy(dir, file);
    if (!near || samePath(near, entry, ci)) return session;
    const l = load(near, cache);
    if (typeof l === 'string') return session;
    return l.files.some((f) => samePath(f, sessionOrg, ci)) ? l : session;
  };

  // Files only a person should change: every POLICY.md in the chains, and Claude Code settings.
  const protectedFiles = new Set<string>();
  const protect = (l: Loaded) => l.files.forEach((f) => protectedFiles.add(f));
  protect(session);
  const settingsDir = pathApi(session.root).join(realFile(opts.projectDir ?? session.root), '.claude');
  protectedFiles.add(pathApi(settingsDir).join(settingsDir, 'settings.json'));
  protectedFiles.add(pathApi(settingsDir).join(settingsDir, 'settings.local.json'));
  protectedFiles.add(pathApi(session.root).join(session.root, '.claude', 'settings.json'));
  protectedFiles.add(pathApi(session.root).join(session.root, '.claude', 'settings.local.json'));

  let best: Verdict | undefined;
  let builtIn: { action: ToolAction; path: string } | undefined;
  const consider = (v: Verdict) => {
    if (!best || STRICTNESS[v.decision.effect] > STRICTNESS[best.decision.effect]) best = v;
  };
  for (const a of actions) {
    let target = a.file ? realFile(windowsCanonical(a.file)) : undefined;
    const loaded = policyFor(target ? pathApi(target).dirname(target) : a.dir);
    if (loaded !== session) protect(loaded);
    const argSets: Array<Record<string, unknown>> = [];
    if (target) {
      const rel = policyPath(target, loaded.root);
      argSets.push({ ...a.args, path: rel });
      if (ci && rel.toLowerCase() !== rel) argSets.push({ ...a.args, path: rel.toLowerCase() });
      if (a.action === 'file.write' && [...protectedFiles].some((f) => samePath(f, target!, ci))) builtIn ??= { action: a, path: rel };
    } else if (a.uncertainBranch) {
      for (const b of branchCandidates(loaded.policy, currentBranch(a.dir ?? start))) argSets.push(b === undefined ? a.args : { ...a.args, branch: b });
    } else {
      argSets.push(a.args);
    }
    for (const args of argSets) {
      const d = evaluate(loaded.policy, { action: a.action, args });
      if (!d.matched || d.effect === 'auto_approve') continue;
      consider({ decision: d, action: a, args, loaded });
    }
    if (best?.decision.effect === 'deny') break;
    target = undefined;
  }

  if (best?.decision.effect === 'deny') return output(best);
  if (builtIn) {
    return ask(`policyascode: ${builtIn.action.action} (path="${builtIn.path}") changes a POLICY.md file or Claude Code settings. These decide what agents may do, so a person approves each change.`);
  }
  return best ? output(best) : undefined;
}

function output(v: Verdict): HookOutput {
  const { decision: d, args, loaded, action } = v;
  const why = summary(explain(loaded.policy, { action: action.action, args }).reason);
  const what = `${action.action} ${describe(args)}`;
  const how = action.uncertainBranch
    ? ' The command does not say which branch it pushes, so it was checked against each branch the policy names.'
    : action.indirect
      ? ' The command was found inside code another program runs.'
      : '';
  const rule = d.matched!;
  if (d.effect === 'deny') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `Denied by POLICY.md rule "${rule.id}" (${rule.file}, policy "${rule.policy}") for ${what}.${how}${why ? ' ' + why : ''}`,
      },
    };
  }
  const who = d.approvers.length ? ` from ${d.approvers.join(', ')}` : '';
  return ask(`POLICY.md rule "${rule.id}" (${rule.file}, policy "${rule.policy}") requires approval${who} for ${what}.${how}${why ? ' ' + why : ''}`);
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
