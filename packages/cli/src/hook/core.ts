/**
 * The part of the policyascode hook every agent tool shares. An adapter for one tool (Claude
 * Code, Codex, Cursor) turns that tool's input into a tool call in Claude Code's shape
 * (`tool_name`, `tool_input`, `cwd`), and `check` maps the call to POLICY.md actions, evaluates
 * them with the same engine as `policyascode test` and the MCP `policy_explain` tool, and
 * returns a verdict the adapter prints in the tool's own format.
 *
 * - A matching `deny` rule gives "deny".
 * - A matching `require_approval` rule gives "ask", with the approvers in the reason.
 * - A write to a file of the policy chain, to the settings that run agent hooks, or to the
 *   hook's own code gives "ask" (built in).
 * - `auto_approve`, the policy's `default`, and tool calls no action maps to give no verdict,
 *   so the tool's own permission settings decide.
 * - When POLICY.md is missing or has errors it gives "ask" with the reason, so a broken policy
 *   never lets a call through unseen.
 *
 * It reads the policy files, the .git HEAD file to learn the current branch, and the folders on
 * the way to a path (to resolve links). It makes no network calls and keeps nothing between calls.
 * (The CLI can report a refusal to PromptCompute after the hook has answered: see report.ts.)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { evaluate, globToRegExp, matchAction, parseExpr, type Expr } from '../eval/index.js';
import { packageRoot } from '../version.js';
import { CONFIG_FILES } from '../config/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import type { Decision, MergedPolicy, MergedRule } from '../types.js';
import { STRICTNESS } from '../types.js';
import { defaultCaseInsensitive, expandBraces, gitPush, simpleCommands, type Copy, type GitCheck } from './shell.js';

export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
  [key: string]: unknown;
}

/** One POLICY.md action derived from a tool call. */
export interface ToolAction {
  action: string;
  args: Record<string, unknown>;
  /** For file.read and file.write: the absolute path the tool touches. */
  file?: string;
  /** code.branch.push whose branch the command does not say: checked against every branch a rule names. */
  uncertainBranch?: boolean;
  /** An MCP call whose server the tool gives only as an id: checked against every server a rule names. */
  uncertainServer?: boolean;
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
  /**
   * The folder a Grep, Glob or LS searches. When it is a folder on disk, it also counts as a read
   * of a file inside it, so a rule whose glob covers the whole folder (such as secrets/**)
   * refuses the search, as Claude Code's Read entries do.
   */
  folder?: boolean;
  /** A tool the adapter does not know: held unless a droid.tool.* rule allows it. */
  closed?: boolean;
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
  /**
   * A `Bash` command may run in either a POSIX shell or PowerShell (Codex and Cursor on
   * Windows run commands through PowerShell): read it both ways and keep every action found.
   */
  bothShells?: boolean;
}

/** The POLICY.md actions one tool call stands for. An empty list means the hook has nothing to check. */
export function actionsFor(input: HookInput, opts: MapOptions = {}): ToolAction[] {
  const tool = String(input.tool_name ?? '');
  if (opts.bothShells && tool === 'Bash') {
    const one = { ...opts, bothShells: false };
    return [...actionsFor(input, one), ...actionsFor({ ...input, tool_name: 'PowerShell' }, one)];
  }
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
    out.push({ action: 'shell.command.run', args: { command }, dir: cwd });
    const seen = new Set([command]);
    let here = cwd;
    for (const c of simpleCommands(command, { powershell: tool === 'PowerShell', caseInsensitive: ci || tool === 'PowerShell', home: homedir(), pwd: cwd })) {
      const extra: Partial<ToolAction> = { dir: here, ...(c.indirect ? { indirect: true } : {}) };
      for (const words of [[c.text], c.words, c.core, ...c.alts]) {
        const variant = words.join(' ').trim();
        if (variant && !seen.has(variant)) {
          seen.add(variant);
          out.push({ action: 'shell.command.run', args: { command: variant }, ...extra });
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
      if (c.policyBuild) out.push({ action: 'builtin', args: {}, builtin: 'policyascode build rewrites the hook entries and permission entries that agent tools run, so a person approves each run.', ...extra });
      if (c.cd !== undefined) here = absolute(c.cd, here);
    }
    return out;
  }
  if (tool === 'apply_patch') {
    // Codex's file edit tool: the patch text names each file it adds, changes, deletes or moves.
    const patch = str(ti.command);
    if (!patch) return out;
    for (const f of patchFiles(patch)) fileAction('file.write', f.path, cwd, f.remove ? { remove: true } : {});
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
    fileAction('file.read', dir, cwd, { folder: true });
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
  if (tool === 'droid.tool') {
    // A Droid tool the adapter does not know (hook/droid.ts).
    const name = str(ti.tool) ?? '';
    const key = name.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^([^a-z])/, 't$1') || 'unnamed';
    out.push({ action: `droid.tool.${key}`, args: { tool: name }, dir: cwd, closed: true });
    return out;
  }
  if (tool === 'warp.mcp') {
    // A Warp MCP call: the event carries the installation id of the server, not its name (hook/warp.ts).
    const name = str(ti.tool) ?? 'unnamed';
    out.push({ action: `mcp.unknown.${name.replace(/[^A-Za-z0-9_-]/g, '_')}`, args: { server: str(ti.server) ?? 'unknown', tool: name, input: ti.input ?? {} }, uncertainServer: true });
    return out;
  }
  // Each way the name reads is checked as its own action, so the strictest rule over all of them decides.
  const seg = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');
  for (const [server, name] of mcpReadings(tool)) {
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

const MAX_READINGS = 24;

/**
 * The server and tool an MCP tool name can stand for. Claude Code and Codex send mcp__<server>__<tool>. Factory documents
 * <server>___<tool> and Droid 1.44.1 sends <server>__<tool>, and either part may hold "_", so such a name can read more than one
 * way: every way is returned, for the caller to hold to the strictest rule.
 */
export function mcpReadings(tool: string): Array<[string, string]> {
  const prefixed = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (prefixed) return [[prefixed[1]!, prefixed[2]!]];
  const out: Array<[string, string]> = [];
  for (let i = tool.indexOf('__', 1); i > 0 && out.length < MAX_READINGS; i = tool.indexOf('__', i + 1)) {
    for (const width of [3, 2]) {
      if (width === 3 && tool[i + 2] !== '_') continue;
      const name = tool.slice(i + width);
      if (name) out.push([tool.slice(0, i), name]);
    }
  }
  return out;
}

/**
 * The files a Codex apply_patch patch touches, from its `*** Add File:`, `*** Update File:`,
 * `*** Delete File:` and `*** Move to:` lines. A deleted file, and the source of a move, count
 * as removed.
 */
export function patchFiles(patch: string): Array<{ path: string; remove: boolean }> {
  const out: Array<{ path: string; remove: boolean }> = [];
  let last: { path: string; remove: boolean } | undefined;
  for (const raw of patch.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const m = /^\*\*\* (Add|Update|Delete) File:\s*(.+)$/.exec(line);
    if (m) {
      last = { path: m[2]!.trim(), remove: m[1] === 'Delete' };
      out.push(last);
      continue;
    }
    const mv = /^\*\*\* Move to:\s*(.+)$/.exec(line);
    if (mv) {
      if (last) last.remove = true;
      out.push({ path: mv[1]!.trim(), remove: false });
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
  /** Read a Bash command as both a POSIX shell and a PowerShell command line. */
  bothShells?: boolean;
  /**
   * Installed through device management (build --managed) for every session on the machine:
   * a repository with no POLICY.md gets no decision, and the managed deny and ask entries apply.
   */
  managed?: boolean;
  /** The word a spec 0.2 policy reads as `env` (--env). */
  env?: string;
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

/** What the hook decided about one tool call. Each adapter prints it in its tool's format. */
export interface HookVerdict {
  effect: 'deny' | 'ask';
  reason: string;
  /** The POLICY.md rule that matched, when one did (not for built-in protections or a broken policy). */
  rule?: string;
  /** For a require_approval rule: the approvers it names. */
  approvers?: string[];
  /** With `rule`: the POLICY.md action key the rule matched, such as file.read. */
  action?: string;
  /** With `rule`: the digest of the merged policy that decided, `sha256:<hex>`. */
  digest?: string;
}

/** The agent tool a hook runs in, for the words of its messages. */
export interface HookHost {
  /** The file whose hook entry runs the hook, as a person would look for it. */
  hookFile: string;
  /**
   * The hook command names a program without a path, and the shell that runs it (cmd.exe) looks in
   * the working folder first: protect a file in the repo that would be run in its place.
   */
  launchers?: boolean;
}

export const CLAUDE_HOST: HookHost = { hookFile: '.claude/settings.json' };

const ask = (reason: string): HookVerdict => ({ effect: 'ask', reason });

/** The tools whose input is a shell command line. */
const SHELL_TOOL_NAMES = new Set(['Bash', 'PowerShell', 'Monitor']);

/**
 * True when a POLICY.md that does not load is meant for policyascode: its front matter names a
 * policy, a parent or a spec, or it has a rules block. Another document with the same name, such
 * as a privacy policy, is left alone. A file that cannot be read counts, because it could be one,
 * and so does one in UTF-16 or with NUL bytes, which ">" in Windows PowerShell 5 writes.
 */
function looksLikePolicy(abs: string): boolean {
  let text: string;
  try {
    const bytes = readFileSync(abs);
    if (bytes.includes(0) || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return true;
    text = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  } catch {
    return true;
  }
  const front = text.startsWith('---\n') ? (text.slice(4).split(/^---\s*$/m)[0] ?? '') : '';
  return /(^|[{,])\s*["']?(policy|extends|spec)["']?\s*:/m.test(front) || /^\s*(`{3,}|~{3,})\s*rules\b/im.test(text);
}

/**
 * Every MCP server a rule could mean: the server part of each action pattern, with a wildcard read as nothing, and each string a
 * `when` of an MCP rule compares to.
 */
function serverCandidates(policy: MergedPolicy): string[] {
  const out = new Set<string>();
  const walk = (e: Expr): void => {
    if (e.kind === 'lit' && typeof e.value === 'string' && e.value) out.add(e.value);
    if (e.kind === 'list') e.items.forEach(walk);
    if (e.kind === 'binary') { walk(e.left); walk(e.right); }
    if (e.kind === 'unary') walk(e.arg);
    if (e.kind === 'call') { if (e.target) walk(e.target); e.args.forEach(walk); }
  };
  for (const r of policy.rules) {
    const a = r.match.action;
    if (!a.startsWith('mcp.') && !a.includes('*')) continue;
    const server = a.startsWith('mcp.') ? a.split('.')[1]!.replace(/\*/g, '') : '';
    if (server) out.add(server);
    if (!r.match.when) continue;
    try { walk(parseExpr(r.match.when)); } catch { /* a rule that does not parse cannot match */ }
  }
  return [...out];
}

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

interface Match {
  decision: Decision;
  action: ToolAction;
  args: Record<string, unknown>;
  loaded: Loaded;
  env?: string;
}

/**
 * Check one tool call, given in Claude Code's shape, against POLICY.md. Returns undefined when
 * the hook has no decision and the tool's own settings apply.
 */
export function check(input: HookInput, opts: HookOptions = {}, host: HookHost = CLAUDE_HOST): HookVerdict | undefined {
  const ci = opts.caseInsensitive ?? defaultCaseInsensitive();
  const actions = actionsFor(input, { currentBranch, caseInsensitive: ci, ...(opts.bothShells ? { bothShells: true } : {}) });
  if (actions.length === 0) {
    // A shell tool call whose command the hook cannot read is a call it cannot check, and silence
    // would let it through. That is what a vendor renaming the field would look like, so it asks.
    const tool = String(input.tool_name ?? '');
    const ti = input.tool_input;
    if (SHELL_TOOL_NAMES.has(tool) && !(ti && typeof ti === 'object' && typeof (ti as { command?: unknown }).command === 'string')) {
      return ask(`policyascode: could not read the command of this ${tool} call, so POLICY.md was not checked against it. The tool's input may have changed shape: update policyascode, or check the call yourself.`);
    }
    return undefined;
  }

  const file = opts.file ?? 'POLICY.md';
  const inputCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  // The session's policy comes from where the session started, not from wherever Claude has
  // moved to: CLAUDE_PROJECT_DIR, else the git root of the working folder.
  const start = opts.cwd ?? opts.projectDir ?? (inputCwd ? gitRoot(inputCwd) ?? inputCwd : undefined) ?? process.cwd();
  const entry = findPolicy(start, file);
  if (!entry) {
    if (opts.managed) return undefined;
    return ask(`policyascode: no ${file} found from ${start}, but ${host.hookFile} runs the policyascode hook. Restore ${file}, or remove the hook entry, then try again.`);
  }
  const cache = new Map<string, Loaded | string>();
  const session = load(entry, cache);
  if (typeof session === 'string') return ask(`policyascode: ${session} Until then every tool call asks first.`);
  const sessionOrg = session.files[0]!;

  // A folder POLICY.md counts only when its extends chain reaches the session's org file, so a
  // file dropped into a folder can add rules but never replace the policy.
  // One that cannot be loaded may hold a rule for this call, so the call asks first, as it does
  // when the session's own file is broken. Its reason is kept here.
  let broken: string | undefined;
  const nearCache = new Map<string, Loaded>();
  const policyFor = (dir: string | undefined): Loaded => {
    if (!dir || relativeInside(dir, session.root) === undefined) return session;
    const known = nearCache.get(dir);
    if (known) return known;
    // A file that is not part of this policy does not hide the folder rules above it, so look on
    // upward. The same goes for a broken one: a rule above it may deny what it only asks about.
    let found = session;
    let from = dir;
    for (;;) {
      const near = findPolicy(from, file);
      if (!near || samePath(near, entry, ci)) break;
      const l = load(near, cache);
      if (typeof l === 'string') {
        if (looksLikePolicy(near)) broken ??= `policyascode: ${l} Until then every tool call in that folder asks first.`;
      } else if (l.files.some((f) => samePath(f, sessionOrg, ci))) {
        found = l;
        break;
      }
      const here = pathApi(near).dirname(near);
      const up = pathApi(here).dirname(here);
      if (up === here || relativeInside(up, session.root) === undefined) break;
      from = up;
    }
    if (!broken) nearCache.set(dir, found);
    return found;
  };

  // Files only a person should change: every POLICY.md in the chains, the project's and the
  // user's settings that run agent hooks (Claude Code, Codex, Cursor, Droid), and the hook's own code.
  const protectedFiles = new Set<string>();
  const protectedDirs = new Set<string>();
  const protect = (l: Loaded) => l.files.forEach((f) => protectedFiles.add(f));
  protect(session);
  const api = pathApi(session.root);
  for (const base of new Set([realFile(opts.projectDir ?? session.root), session.root])) {
    protectedFiles.add(api.join(base, '.claude', 'settings.json'));
    protectedFiles.add(api.join(base, '.claude', 'settings.local.json'));
    protectedFiles.add(api.join(base, '.codex', 'hooks.json'));
    protectedFiles.add(api.join(base, '.codex', 'config.toml'));
    protectedFiles.add(api.join(base, '.cursor', 'hooks.json'));
    protectedFiles.add(api.join(base, '.policyascode', 'warp', 'hooks.json'));
    for (const f of FACTORY_SETTINGS) protectedFiles.add(api.join(base, '.factory', f));
    // A policy written as code is the source build renders POLICY.md from.
    for (const c of CONFIG_FILES) protectedFiles.add(api.join(base, c));
    protectedDirs.add(api.join(base, 'node_modules', 'policyascode', 'dist'));
    protectedDirs.add(api.join(base, 'node_modules', '@policyascode', 'cli', 'dist'));
  }
  const home = realFile(homedir());
  const homeApi = pathApi(home);
  protectedFiles.add(homeApi.join(home, '.claude', 'settings.json'));
  protectedFiles.add(homeApi.join(home, '.claude', 'settings.local.json'));
  const codexHome = process.env.CODEX_HOME ? realFile(process.env.CODEX_HOME) : homeApi.join(home, '.codex');
  for (const d of new Set([codexHome, homeApi.join(home, '.codex')])) {
    protectedFiles.add(pathApi(d).join(d, 'hooks.json'));
    protectedFiles.add(pathApi(d).join(d, 'config.toml'));
  }
  protectedFiles.add(homeApi.join(home, '.cursor', 'hooks.json'));
  // The state of held Droid calls (droid-approval.ts): a restored file could use an approval twice.
  protectedDirs.add(homeApi.join(home, '.policyascode', 'held'));
  for (const f of FACTORY_SETTINGS) protectedFiles.add(homeApi.join(home, '.factory', f));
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
    if (host.launchers && isLauncher(target) && relativeInside(target, session.root) !== undefined) return true;
    if (remove && base.toLowerCase() === '.factory' && relativeInside(target, session.root) !== undefined) return true;
    // A Codex or Factory settings file in any folder of the repo (see isHookSettings).
    if (isHookSettings(target, ci) && relativeInside(target, session.root) !== undefined) return true;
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

  let best: Match | undefined;
  let builtIn: { action: ToolAction; reason: string } | undefined;
  const protectedReason = (a: ToolAction, rel: string) => {
    const verb = a.remove ? 'deletes or moves' : a.replace ? 'replaces' : 'changes';
    const name = rel.replace(/^.*[\\/]/, '');
    if (CONFIG_FILES.includes(name.toLowerCase())) {
      return `policyascode: ${a.action} (path="${rel}") ${verb} ${name}, the policy written as code that build renders POLICY.md from. It decides what agents may do, so a person approves each change.`;
    }
    return `policyascode: ${a.action} (path="${rel}") ${verb} a POLICY.md file, the settings that run agent hooks (Claude Code, Codex, Cursor, Factory Droid), or the policyascode hook itself. These decide what agents may do, so a person approves each change.`;
  };
  const consider = (v: Match) => {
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
        const guessed = evaluate(session.policy, { action: a.action, args: { path: guess }, env: opts.env });
        const ruleHit = guessed.matches !== undefined && guessed.effect !== 'auto_approve';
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
      // A file inside the searched folder with a name no rule names: it matches only a rule that
      // covers everything in the folder, never one about some files in it (such as **/.env*).
      if (a.folder && isDirectory(target)) {
        const inside = rel === '.' ? ANY_FILE : `${rel.replace(/\/$/, '')}/${ANY_FILE}`;
        argSets.push({ ...a.args, path: inside });
        if (ci && inside.toLowerCase() !== inside) argSets.push({ ...a.args, path: inside.toLowerCase() });
      }
      if (a.action === 'file.write' && (a.pattern ? patternHitsProtected(target) : touchesProtected(target, a.remove === true, a.replace === true))) builtIn ??= { action: a, reason: protectedReason(a, rel) };
      if (a.pattern) for (const sample of samplesFor(loaded.policy, a.action, rel)) argSets.push({ ...a.args, path: sample });
    } else if (a.uncertainBranch) {
      for (const b of branchCandidates(loaded.policy, currentBranch(a.dir ?? start))) argSets.push(b === undefined ? a.args : { ...a.args, branch: b });
    } else {
      argSets.push(a.args);
    }
    const tries = argSets.map((args) => ({ action: a.action, args }));
    if (a.uncertainServer) {
      const name = a.action.slice(a.action.lastIndexOf('.') + 1);
      for (const s of serverCandidates(loaded.policy)) tries.push({ action: `mcp.${s.replace(/[^A-Za-z0-9_-]/g, '_')}.${name}`, args: { ...a.args, server: s } });
    }
    for (const { action, args } of tries) {
      const d = evaluate(loaded.policy, { action, args, env: opts.env });
      // An unknown tool is opened only by an auto_approve rule that names droid.tool, so that a
      // catch-all rule or the policy default never lets one through.
      if (a.closed && (!d.matches || d.effect === 'auto_approve')) {
        const by = d.matched ? loaded.policy.rules.find((r) => r.id === d.matched!.id) : undefined;
        if (!(d.effect === 'auto_approve' && by?.match.action.startsWith('droid.tool.'))) {
          builtIn ??= { action: a, reason: `policyascode: it does not know the Droid tool "${String(a.args.tool)}", so it cannot check the call against POLICY.md. To allow the tool, add an auto_approve rule for ${a.action}.` };
        }
        continue;
      }
      // With no matching rule the hook stays silent, default or not. In spec 0.2 the org default can
      // be stricter than the rule that matched in a folder file, and then it decides.
      if (!d.matches || d.effect === 'auto_approve') continue;
      consider({ decision: d, action: action === a.action ? a : { ...a, action }, args, loaded, ...(opts.env ? { env: opts.env } : {}) });
    }
    if (best?.decision.effect === 'deny') break;
    target = undefined;
  }

  if (best?.decision.effect === 'deny') return output(best);
  if (broken) return ask(broken);
  if (builtIn) return ask(builtIn.reason);
  return best ? output(best) : undefined;
}

/** The name of a file inside a searched folder, as the hook checks it and names it in a refusal. */
export const ANY_FILE = '(any file)';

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
  const tracked = git(['ls-files', '--cached', '--others', '--exclude-standard', '--', `:(glob)**/${name}`, ...HOOK_SETTINGS_GLOBS]);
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

/** Every hook settings file in a repo, as git pathspecs. */
const HOOK_SETTINGS_GLOBS = ['.claude/settings.json', '.claude/settings.local.json', '.cursor/hooks.json', ':(glob)**/.codex/hooks.json', ':(glob)**/.codex/config.toml', ':(glob)**/.factory/settings.json', ':(glob)**/.factory/settings.local.json', ':(glob)**/.factory/hooks.json', ':(glob)**/.factory/hooks/**'];

/** The files of a .factory folder that run hooks or turn them off. */
const FACTORY_SETTINGS = ['settings.json', 'settings.local.json', 'hooks.json'];

/** A file that cmd.exe would run for `npx`, `node` or `policyascode`, or the hook's own npm shim. */
function isLauncher(p: string): boolean {
  const s = p.replace(/\\/g, '/').toLowerCase();
  return /(^|\/)(npx|npm|node|policyascode)\.(cmd|bat|exe|com|ps1)$/.test(s) || /(^|\/)node_modules\/\.bin\/policyascode(\.[a-z0-9]+)?$/.test(s);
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

function output(v: Match): HookVerdict {
  const { decision: d, args, loaded, action } = v;
  const why = d.matched ? whyOf(d.matched) : '';
  const what = `${action.action} ${describe(args)}`;
  const how = action.uncertainBranch
    ? ' The command does not say which branch it pushes, so it was checked against each branch the policy names.'
    : action.uncertainServer
      ? ' Warp names the MCP server by an id, so the call was checked against each server the policy names.'
    : action.indirect
      ? ' The command was found inside code another program runs.'
      : '';
  const org = loaded.policy.layers[0]!;
  const rule = d.matched ?? { id: d.rule, file: org.file, policy: org.policy };
  const named = d.matched ? `rule "${rule.id}"` : 'org default, which is stricter than the folder rule that matched,';
  if (d.effect === 'deny') {
    return { effect: 'deny', rule: rule.id, action: action.action, digest: loaded.policy.digest, reason: `Denied by POLICY.md ${named} (${rule.file}, policy "${rule.policy}") for ${what}.${how}${why ? ' ' + why : ''}` };
  }
  const who = d.approvers.length ? ` from ${d.approvers.join(', ')}` : '';
  return {
    effect: 'ask',
    rule: rule.id,
    action: action.action,
    digest: loaded.policy.digest,
    approvers: [...d.approvers],
    reason: `POLICY.md ${named} (${rule.file}, policy "${rule.policy}") requires approval${who} for ${what}.${how}${why ? ' ' + why : ''}`,
  };
}

function describe(args: Record<string, unknown>): string {
  const parts = Object.entries(args)
    .filter(([k]) => k !== 'input')
    .map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v.length > 120 ? v.slice(0, 117) + '...' : v) : String(v)}`);
  return parts.length ? `(${parts.join(', ')})` : '';
}

/**
 * The words a refusal carries: the matched rule's own note, else the text of its section, said to be the section's. A section holds
 * several rules, and its text is not all about the one that matched.
 */
function whyOf(rule: MergedRule): string {
  if (rule.note) return summary(rule.note);
  const text = summary(rule.section.prose);
  if (!text) return '';
  const name = rule.section.heading ? ` "${rule.section.heading}"` : '';
  return `The note of its POLICY.md section${name}, which is about the whole section and not this rule alone: ${text}`;
}

/** Text without its headings, on one line, cut to a few hundred characters. */
function summary(value: string): string {
  const text = value
    .split('\n')
    .filter((l) => !/^#{1,6}\s/.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 400 ? text.slice(0, 397) + '...' : text;
}

/** Parse hook input: a JSON object, or an error message. */
export function parseInput(stdin: string): HookInput | string {
  try {
    // A UTF-8 byte order mark, which some Windows shells add when they pipe text, is not JSON.
    const input = JSON.parse(stdin.replace(/^\uFEFF/, '')) as HookInput;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('not a JSON object');
    return input;
  } catch (e) {
    return `policyascode: the hook input is not valid JSON (${(e as Error).message}), so the call was not checked against POLICY.md.`;
  }
}

/** The verdict for a hook that failed while checking a call. */
export function failed(e: unknown): HookVerdict {
  return ask(`policyascode: the hook failed (${(e as Error).message}), so the call was not checked against POLICY.md.`);
}

/** A verdict for a call the hook could not map, with the reason. */
export function askBecause(reason: string): HookVerdict {
  return ask(reason);
}

/**
 * A Codex settings file in any folder: Codex reads `.codex` folders from the project root down
 * to the working folder, so a nested hooks.json or config.toml can change or turn off hooks.
 * Claude Code and Cursor read their settings only at the project root, which the protected
 * file list covers.
 */
export function isHookSettings(p: string, ci = defaultCaseInsensitive()): boolean {
  const parts = p.replace(/\\/g, '/').split('/');
  const name = parts[parts.length - 1] ?? '';
  const dir = parts[parts.length - 2] ?? '';
  const n = (x: string) => (ci ? x.toLowerCase() : x);
  if (n(dir) === '.codex' && (n(name) === 'hooks.json' || n(name) === 'config.toml')) return true;
  // Factory Droid reads .factory folders from the working folder up, and runs scripts from hooks/.
  if (n(dir) === '.factory' && FACTORY_SETTINGS.includes(n(name))) return true;
  return parts.slice(0, -1).some((x, i) => n(x) === '.factory' && n(parts[i + 1]!) === 'hooks');
}
