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
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { explain } from '../explain.js';
import { evaluate, globToRegExp, matchAction, parseExpr, type Expr } from '../eval/index.js';
import { packageRoot } from '../version.js';
import { CONFIG_FILES } from '../config/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import type { Decision, MergedPolicy } from '../types.js';
import { STRICTNESS } from '../types.js';
import { defaultCaseInsensitive, expandBraces, gitPush, simpleCommands, type Copy, type GitCheck } from './shell.js';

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
  /** code.branch.push whose branch the command does not say: checked against every branch a rule names. */
  uncertainBranch?: boolean;
  /** Found inside code another program runs (python -c and the like). */
  indirect?: boolean;
  /** The folder the action happens in, for finding a folder POLICY.md. */
  dir?: string;
  /** The file or folder is deleted or moved away, so everything inside it is touched too. */
  remove?: boolean;
  /** The path holds wildcards (a Grep or Glob filter, or a shell glob). */
  pattern?: boolean;
  /** The path holds $ or a backtick the hook could not expand. */
  unresolved?: boolean;
  /** A built-in ask, with its reason: no POLICY.md rule needed. */
  builtin?: string;
  /** A git command whose effect on the protected files the hook checks by running git. */
  gitCheck?: { dir: string; check: GitCheck };
  /** The path is replaced as a whole (a cp, mv or rsync destination): everything inside counts. */
  replace?: boolean;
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
    if (!p) return;
    const fromShell = extra.dir !== undefined;
    for (const one of fromShell ? expandBraces(p) : [p]) {
      const flags: Partial<ToolAction> = {};
      // Only a shell path can hold an unexpanded variable or a glob; a tool's path is literal.
      if (fromShell && /[$`]/.test(windowsCanonical(one))) flags.unresolved = true;
      else if (fromShell && /[*?[]/.test(one)) {
        flags.pattern = true;
        // A glob names what is on disk now: check each match as itself, folders included.
        for (const m of globOnDisk(absolute(one, base))) out.push({ action, args: {}, file: m, ...extra });
      }
      out.push({ action, args: {}, file: absolute(one, base), ...extra, ...flags });
    }
  };

  if (SHELL_TOOLS.includes(tool)) {
    const command = str(ti.command);
    if (!command) return out;
    out.push({ action: 'shell.exec', args: { command }, dir: cwd });
    const seen = new Set([command]);
    let here = cwd;
    for (const c of simpleCommands(command, { powershell: tool === 'PowerShell', caseInsensitive: ci || tool === 'PowerShell', home: homedir(), pwd: cwd })) {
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
            out.push({ action: 'code.branch.push', args: { force: t.force, ...remote }, uncertainBranch: true, ...extra });
          } else {
            out.push({ action: 'code.branch.push', args: { force: t.force, branch, ...remote }, ...extra });
          }
        }
      }
      for (const w of c.writes) fileAction('file.write', w, here, extra);
      for (const r of c.removes) fileAction('file.write', r, here, { ...extra, remove: true });
      for (const copy of c.copies) for (const t of copyTargets(copy, here)) fileAction('file.write', t, here, { ...extra, replace: true });
      for (const r of c.reads) fileAction('file.read', r, here, extra);
      if (c.git) {
        for (const p of c.git.paths) fileAction('file.write', p, here, { ...extra, ...(c.git.remove ? { remove: true } : {}) });
        const root = gitRoot(here) ?? here;
        for (const patch of c.git.patches ?? []) for (const t of patchTargets(absolute(patch, here))) fileAction('file.write', t, root, extra);
        if (c.git.check) out.push({ action: 'builtin', args: {}, gitCheck: { dir: here, check: c.git.check }, ...extra });
      }
      if (c.policyBuild) out.push({ action: 'builtin', args: {}, builtin: 'policyascode build rewrites the Claude Code hook entry and permission entries, so a person approves each run.', ...extra });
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
    for (const one of pattern ? expandBraces(pattern) : []) {
      // A filter without a slash matches a file name at any depth.
      const p = one.includes('/') || one.includes('\\') ? one : `**/${one}`;
      fileAction('file.read', p, absolute(dir, cwd), { pattern: true });
    }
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

/** Files and folders that a shell glob matches on disk now, at most a few hundred. */
export function globOnDisk(pattern: string): string[] {
  const api = pathApi(pattern);
  const parts = pattern.split(/[\\/]/);
  const first = parts.findIndex((x) => /[*?[]/.test(x));
  if (first <= 0) return [];
  let found = [parts.slice(0, first).join(api.sep) || api.sep];
  for (let i = first; i < parts.length && found.length; i++) {
    const seg = parts[i]!;
    const next: string[] = [];
    for (const dir of found) {
      if (!/[*?[]/.test(seg)) {
        next.push(api.join(dir, seg));
        continue;
      }
      const re = new RegExp(globToRegExp(seg.replace(/\*\*/g, '*')).source, process.platform === 'win32' ? 'i' : '');
      let names: string[] = [];
      try {
        names = readdirSync(dir);
      } catch {
        names = [];
      }
      for (const n of names) if (re.test(n)) next.push(api.join(dir, n));
      if (next.length > 300) break;
    }
    found = next.filter((f) => existsSync(f));
  }
  return found.slice(0, 300);
}

/**
 * The paths a cp, mv or rsync replaces. A source copied into an existing folder lands at
 * folder/name; a source ending in "/." (or "/" for rsync) puts its contents into the folder,
 * so each entry of it lands there; -T replaces the destination itself.
 */
export function copyTargets(copy: Copy, base: string): string[] {
  const api = pathApi(base);
  const dest = absolute(copy.dest, base);
  const isDir = (p: string) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const into = copy.intoDir || (!copy.noTargetDir && (isDir(dest) || /[\\/]$/.test(copy.dest) || copy.sources.length > 1));
  const out: string[] = [];
  for (const src of copy.sources) {
    const contents = /[\\/]\.?$/.test(src) && src !== '/' && src !== '.';
    if (contents || copy.noTargetDir) {
      if (copy.noTargetDir && !contents) {
        out.push(dest);
        continue;
      }
      let names: string[] | undefined;
      try {
        names = readdirSync(absolute(src, base));
      } catch {
        names = undefined;
      }
      // Too many entries to list one by one: count the whole destination as replaced.
      if (names && names.length <= 300) out.push(...names.map((n) => api.join(dest, n)));
      else out.push(dest);
    } else if (into) {
      out.push(api.join(dest, api.basename(absolute(src, base))));
    } else {
      out.push(dest);
    }
  }
  return out;
}

/** The files a patch changes, from its diff headers. Unreadable or large patches give none. */
function patchTargets(file: string): string[] {
  try {
    if (statSync(file).size > 4_000_000) return [];
    const out = new Set<string>();
    for (const m of readFileSync(file, 'utf8').matchAll(/^(?:\+\+\+ b\/|--- a\/|diff --git a\/\S+ b\/)(\S+)/gm)) out.add(m[1]!);
    for (const m of readFileSync(file, 'utf8').matchAll(/^diff --git a\/(\S+) /gm)) out.add(m[1]!);
    return [...out];
  } catch {
    return [];
  }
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

/** Every string a code.branch.push rule compares to, so an unknown branch is checked against each. */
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
    if (!r.match.when || !matchAction(r.match.action, 'code.branch.push')) continue;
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
  const nearCache = new Map<string, string>();
  const policyFor = (dir: string | undefined): Loaded => {
    if (!dir || relativeInside(dir, session.root) === undefined) return session;
    let near = nearCache.get(dir);
    if (near === undefined) {
      near = findPolicy(dir, file) ?? '';
      nearCache.set(dir, near);
    }
    if (!near || samePath(near, entry, ci)) return session;
    const l = load(near, cache);
    if (typeof l === 'string') return session;
    return l.files.some((f) => samePath(f, sessionOrg, ci)) ? l : session;
  };

  // Files only a person should change: every POLICY.md in the chains, the project's and the
  // user's Claude Code settings, and the code of the hook itself.
  const protectedFiles = new Set<string>();
  const protectedDirs = new Set<string>();
  const protect = (l: Loaded) => l.files.forEach((f) => protectedFiles.add(f));
  protect(session);
  const api = pathApi(session.root);
  for (const base of new Set([realFile(opts.projectDir ?? session.root), session.root])) {
    protectedFiles.add(api.join(base, '.claude', 'settings.json'));
    protectedFiles.add(api.join(base, '.claude', 'settings.local.json'));
    // A policy written as code is the source build renders POLICY.md from.
    for (const c of CONFIG_FILES) protectedFiles.add(api.join(base, c));
    protectedDirs.add(api.join(base, 'node_modules', 'policyascode', 'dist'));
    protectedDirs.add(api.join(base, 'node_modules', '@policyascode', 'cli', 'dist'));
  }
  const home = realFile(homedir());
  protectedFiles.add(pathApi(home).join(home, '.claude', 'settings.json'));
  protectedFiles.add(pathApi(home).join(home, '.claude', 'settings.local.json'));
  // The code of the running hook. Deleting it only stops the hook, which then blocks calls
  // ("onFailure": "block"); changing it could make the hook pass everything.
  protectedDirs.add(pathApi(packageRoot()).join(realFile(packageRoot()), 'dist'));
  // One listing of the POLICY.md files in the repo per tool call, matched in memory, so a
  // command that touches thousands of paths costs one git run, not one per path.
  let policyIndex: string[] | undefined;
  const policyFilesUnder = (dir: string): string[] => {
    if (policyIndex === undefined) policyIndex = listPolicyFiles(session.root, file);
    return policyIndex.filter((f) => insideOf(f, dir, ci));
  };
  const touchesProtected = (target: string, removeOnly: boolean, replace = false): boolean => {
    const remove = removeOnly || replace;
    // Any file with the policy's name inside the repo: a new one can join the chain.
    const base = pathApi(target).basename(target);
    if ((ci ? base.toLowerCase() === file.toLowerCase() : base === file) && relativeInside(target, session.root) !== undefined) return true;
    if (remove && relativeInside(target, session.root) !== undefined && isDirectory(target) && policyFilesUnder(target).length) return true;
    for (const f of protectedFiles) {
      if (samePath(f, target, ci)) return true;
      if (remove && insideOf(f, target, ci)) return true;
    }
    for (const d of protectedDirs) {
      if (samePath(d, target, ci) || insideOf(target, d, ci)) return true;
      // Replacing a folder that holds the hook's code replaces the code.
      if (replace && insideOf(d, target, ci)) return true;
    }
    return false;
  };
  const patternHitsProtected = (pattern: string): boolean => {
    const re = globToRegExp(pattern.replace(/\\/g, '/'));
    const reCi = new RegExp(re.source, 'i');
    return [...protectedFiles].some((f) => (ci ? reCi : re).test(f.replace(/\\/g, '/')));
  };

  let best: Verdict | undefined;
  let builtIn: { action: ToolAction; reason: string } | undefined;
  const protectedReason = (a: ToolAction, rel: string) =>
    `policyascode: ${a.action} (path="${rel}") ${a.remove ? 'deletes or moves' : a.replace ? 'replaces' : 'changes'} a POLICY.md file, Claude Code settings, or the policyascode hook itself. These decide what agents may do, so a person approves each change.`;
  const consider = (v: Verdict) => {
    if (!best || STRICTNESS[v.decision.effect] > STRICTNESS[best.decision.effect]) best = v;
  };
  for (const a of actions) {
    if (a.action === 'builtin') {
      if (a.builtin) builtIn ??= { action: a, reason: `policyascode: ${a.builtin}` };
      if (a.gitCheck) {
        const hit = gitChangesProtected(a.gitCheck.dir, a.gitCheck.check, [...protectedFiles], file);
        if (hit.length) builtIn ??= { action: a, reason: `policyascode: this git command would change ${hit.join(', ')}, which decide what agents may do, so a person approves it.` };
      }
      continue;
    }
    if (a.unresolved) {
      // Ask only when the written parts of the path could name a protected file or a path a
      // rule names: $TMPDIR/x or "$F" alone could be anything, and asking about them all would
      // only teach people to approve.
      const re = unresolvedPattern(a.file ?? '');
      if (re) {
        const prot = a.action === 'file.write' && [...protectedFiles, ...protectedDirs].some((f) => re.test(f.replace(/\\/g, '/')));
        // The path with its unknown parts left out, as a guess a rule can be tried on.
        const guess = policyPath((a.file ?? '').replace(/\$\{[^}]*\}|\$\([^)]*\)|`[^`]*`|\$[A-Za-z_][A-Za-z0-9_]*/g, '').replace(/([\\/])[\\/]+/g, '$1'), session.root);
        const guessed = evaluate(session.policy, { action: a.action, args: { path: guess } });
        const ruleHit = guessed.matched !== undefined && guessed.effect !== 'auto_approve';
        const policyName = a.action === 'file.write' && re.test(`${session.root.replace(/\\/g, '/')}/x/${file}`);
        if (prot || ruleHit || policyName) {
          builtIn ??= { action: a, reason: `policyascode: ${a.action} names a path with $ or a backtick (${a.file}) that the hook cannot expand, and it could be a file the policy protects. A person approves it.` };
        }
      }
      continue;
    }
    let target = a.file ? realFile(windowsCanonical(a.file)) : undefined;
    const loaded = policyFor(target ? pathApi(target).dirname(target) : a.dir);
    if (loaded !== session) protect(loaded);
    const argSets: Array<Record<string, unknown>> = [];
    if (target) {
      const rel = policyPath(target, loaded.root);
      argSets.push({ ...a.args, path: rel });
      if (ci && rel.toLowerCase() !== rel) argSets.push({ ...a.args, path: rel.toLowerCase() });
      if (a.action === 'file.write' && (a.pattern ? patternHitsProtected(target) : touchesProtected(target, a.remove === true, a.replace === true))) builtIn ??= { action: a, reason: protectedReason(a, rel) };
      if (a.pattern) for (const sample of samplesFor(loaded.policy, a.action, rel)) argSets.push({ ...a.args, path: sample });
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
  if (builtIn) return ask(builtIn.reason);
  return best ? output(best) : undefined;
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Every file with the policy's name in the repo, as absolute paths. In a git repo one
 * `git ls-files` run lists them (tracked and untracked, not ignored folders such as
 * node_modules); elsewhere a walk a few levels deep that skips node_modules and .git and stops
 * after a few thousand entries.
 */
function listPolicyFiles(root: string, name: string): string[] {
  const api = pathApi(root);
  const top = gitRoot(root);
  if (top) {
    const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', `:(glob)**/${name}`], { cwd: top, encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (r.status === 0) return r.stdout.split(/\r?\n/).filter(Boolean).map((l) => api.join(top, l));
  }
  let budget = 5000;
  const found: string[] = [];
  const walk = (d: string, depth: number): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (--budget < 0) return;
      if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) found.push(api.join(d, e.name));
      if (e.isDirectory() && depth < 6 && e.name !== 'node_modules' && e.name !== '.git') walk(api.join(d, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

/**
 * Which protected files a git command would change, found by asking git. Any failure or a
 * run over 5 seconds counts as a change, so the call asks.
 */
function gitChangesProtected(dir: string, check: GitCheck, protectedFiles: string[], name: string): string[] {
  const root = gitRoot(dir);
  if (!root) return [];
  const git = (args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000, windowsHide: true });
  const tracked = git(['ls-files', '--cached', '--others', '--exclude-standard', '--', `:(glob)**/${name}`, '.claude/settings.json', '.claude/settings.local.json']);
  const candidates = new Set<string>();
  for (const f of protectedFiles) {
    const rel = relativeInside(f, root);
    if (rel !== undefined) candidates.add(rel);
  }
  if (tracked.status === 0) for (const l of tracked.stdout.split(/\r?\n/)) if (l) candidates.add(l);
  let files = [...candidates];
  if (check.kind === 'diff' && check.paths?.length) {
    const scopes = check.paths.map((p) => policyPath(absolute(p, dir), root));
    files = files.filter((f) => scopes.some((s) => s === '.' || f === s || f.startsWith(s.replace(/\/$/, '') + '/')));
  }
  if (!files.length) return [];
  // Each helper lists the protected files the git output names; a failed or timed-out git
  // run counts as naming all of them.
  const changed = (args: string[]): string[] => named(['diff', '--name-only', ...args]);
  const named = (args: string[]): string[] => {
    const r = git(args);
    if (r.status !== 0) return files;
    const out = r.stdout.split(/\r?\n/).filter(Boolean);
    return files.filter((f) => out.includes(f));
  };
  // Does a ref name a commit? true, false, or undefined when git failed or timed out.
  const resolves = (ref: string): boolean | undefined => {
    const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (r.status === 0) return true;
    if (r.error || r.signal) return undefined; // timed out or could not run
    // git ran and found no such commit (exit 1), or no upstream / not a revision (exit 128).
    if (r.status === 1 || (r.status === 128 && /no upstream|upstream branch|unknown revision|bad revision|not a valid|needed a single revision|does not point to a branch/i.test(r.stderr ?? ''))) return false;
    return undefined;
  };
  switch (check.kind) {
    case 'diff': {
      // `git checkout x` with no `--`: x is a commit if it names one, else a path.
      if (check.ref && check.refOrPath) {
        const isRef = resolves(check.ref);
        if (isRef === undefined) return files;
        if (!isRef) {
          const scopes = [check.ref, ...(check.paths ?? [])].map((p) => policyPath(absolute(p, dir), root));
          const inScope = files.filter((f) => scopes.some((s) => s === '.' || f === s || f.startsWith(s.replace(/\/$/, '') + '/')));
          return inScope.length ? named(['diff', '--name-only', '--', ...inScope]).filter((f) => inScope.includes(f)) : [];
        }
      }
      if (check.ref) {
        const ok = resolves(check.ref);
        if (ok === undefined) return files;
        if (!ok) return []; // git will refuse the command: nothing changes
      }
      // Working tree against the ref (or the index): a difference means the command rewrites it.
      return changed([...(check.ref ? [check.ref] : []), '--', ...files]);
    }
    case 'merge': {
      const head = resolves('HEAD');
      if (head === undefined) return files;
      if (!head) return []; // no commit yet: nothing to merge into
      const dirty = changed(['HEAD', '--', ...files]);
      if (dirty.length) return dirty;
      const target = check.ref ?? '@{upstream}';
      const ok = resolves(target);
      if (ok === undefined) return files;
      if (!ok) return []; // no upstream or no such branch: git will refuse
      return changed(['HEAD', target, '--', ...files]);
    }
    case 'commits': {
      const out: string[] = [];
      for (const c of check.commits) {
        const ok = resolves(c);
        if (ok === undefined) return files;
        if (!ok) continue;
        for (const f of named(['show', '--name-only', '--format=', c])) if (!out.includes(f)) out.push(f);
      }
      return out;
    }
    case 'stash': {
      const ref = check.stash ?? 'refs/stash';
      const ok = resolves(/^\d+$/.test(ref) ? `stash@{${ref}}` : ref);
      if (ok === undefined) return files;
      if (!ok) return []; // no stash: git will refuse
      return named(['stash', 'show', '--name-only', '--include-untracked', ...(check.stash ? [check.stash] : [])]);
    }
    case 'clean':
      return named(['ls-files', '--others', '--exclude-standard', '--', ...files]);
  }
}

function insideOf(child: string, parent: string, ci: boolean): boolean {
  const n = (p: string) => {
    const x = p.replace(/\\/g, '/').replace(/\/+$/, '');
    return ci ? x.toLowerCase() : x;
  };
  const c = n(child);
  const pr = n(parent);
  return c !== pr && c.startsWith(pr + '/');
}

/** Protected files inside the git repo around `dir` that have uncommitted changes. */
function dirtyProtected(dir: string, files: string[]): string[] {
  const root = gitRoot(dir);
  if (!root) return [];
  const inRepo = files.filter((f) => relativeInside(f, root) !== undefined && existsSync(f));
  if (!inRepo.length) return [];
  const r = spawnSync('git', ['status', '--porcelain', '--', ...inRepo], { cwd: root, encoding: 'utf8', timeout: 5000, windowsHide: true });
  if (r.status !== 0) return inRepo.map((f) => policyPath(f, root)); // cannot tell: assume changed
  return r.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.slice(3).trim());
}

/**
 * A regular expression for a path with unexpanded parts ($VAR, $(cmd), backticks), each
 * standing for anything. Undefined when nothing in the path is written out, as in "$F".
 */
export function unresolvedPattern(path: string): RegExp | undefined {
  const norm = path.replace(/\\/g, '/');
  const parts = norm.split(/\$\{[^}]*\}|\$\([^)]*\)|`[^`]*`|\$[A-Za-z_][A-Za-z0-9_]*|\$/);
  const literal = parts.join('').replace(/[/.]/g, '');
  // The absolute base the hook added for a relative path is not written by the command.
  const written = norm.slice(norm.search(/\$|`/)).replace(/\$\{[^}]*\}|\$\([^)]*\)|`[^`]*`|\$[A-Za-z_][A-Za-z0-9_]*|\$/g, '');
  if (!literal || !written.replace(/[/.]/g, '')) return undefined;
  const source = parts
    .map((p) => p.replace(/[.+^${}()|[\]\\*?]/g, '\\$&'))
    .join('.*')
    .replace(/\/\.\*\//g, '/(?:.*/)?');
  return new RegExp(`^${source}$`, 'i');
}

/**
 * Paths a wildcard path could stand for, taken from the strings in the policy's rules for this
 * action: a Grep filter such as *env* is checked as if it read .env when a rule names .env*.
 */
function samplesFor(policy: MergedPolicy, action: string, patternRel: string): string[] {
  const re = globToRegExp(patternRel);
  const reCi = new RegExp(re.source, 'i');
  const lits = new Set<string>();
  const walk = (e: Expr): void => {
    if (e.kind === 'lit' && typeof e.value === 'string') lits.add(e.value);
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
    if (r.effect === 'auto_approve' || !r.match.when || !matchAction(r.match.action, action)) continue;
    try {
      walk(parseExpr(r.match.when));
    } catch {
      // cannot match
    }
  }
  const prefix = patternRel.includes('/') ? patternRel.slice(0, patternRel.search(/[*?[]/)).replace(/[^/]*$/, '') : '';
  const out: string[] = [];
  for (const lit of lits) {
    for (const fill of ['', 'x']) {
      const sample = lit.replace(/\*\*\//g, '').replace(/\*\*/g, fill || 'x').replace(/\*/g, fill).replace(/\?/g, 'x');
      for (const cand of [sample, prefix + sample]) if (cand && (re.test(cand) || reCi.test(cand)) && !out.includes(cand)) out.push(cand);
    }
  }
  return out;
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
    const out = forMode(decide(input, opts), input.permission_mode);
    return out ? JSON.stringify(out) : '';
  } catch (e) {
    return JSON.stringify(forMode(ask(`policyascode: the hook failed (${(e as Error).message}), so the call was not checked against POLICY.md.`), input.permission_mode));
  }
}
