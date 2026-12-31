import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import { evaluate, parseExpr } from '../eval/index.js';
import { claudePermissions } from '../targets/permissions.js';
import type { Effect, MergedRule } from '../types.js';
import { hasSecret, looksLikeValue, redact } from '../redact.js';
import { commandPrefix, holdsNoValue } from '../learn/prefix.js';
import { onPath } from './shared.js';

/** An AI coding tool init looks for on this machine. */
interface ToolSpec {
  /** The build target for this tool, when there is one. */
  target?: string;
  label: string;
  /** Folders or files under the home folder that only this tool creates. */
  home: string[];
  /** Program names on PATH. */
  bins: string[];
  /** VS Code extension id prefixes, matched in ~/.vscode/extensions. */
  extensions?: string[];
}

export const MACHINE_TOOLS: ToolSpec[] = [
  { target: 'claude-code', label: 'Claude Code', home: ['.claude', '.claude.json'], bins: ['claude'] },
  { target: 'codex', label: 'Codex', home: ['.codex'], bins: ['codex'] },
  { target: 'cursor', label: 'Cursor', home: ['.cursor'], bins: ['cursor', 'cursor-agent'] },
  { target: 'droid', label: 'Factory Droid', home: ['.factory'], bins: ['droid'] },
  { target: 'copilot', label: 'GitHub Copilot', home: ['.copilot', '.config/github-copilot'], bins: ['copilot'], extensions: ['github.copilot'] },
  { label: 'Gemini CLI', home: ['.gemini/settings.json'], bins: ['gemini'] },
  { label: 'goose', home: ['.config/goose', 'AppData/Roaming/Block/goose'], bins: ['goose'] },
  { label: 'Aider', home: ['.aider.conf.yml'], bins: ['aider'] },
  { label: 'OpenCode', home: ['.config/opencode', '.local/share/opencode'], bins: ['opencode'] },
  { label: 'Continue', home: ['.continue'], bins: ['cn'], extensions: ['continue.continue'] },
  { label: 'Cline', home: [], bins: [], extensions: ['saoudrizwan.claude-dev'] },
];

export interface FoundTool {
  label: string;
  target?: string;
  /** What showed it: "~/.codex", "codex on PATH", "VS Code extension github.copilot". */
  evidence: string[];
}

export interface MachineEnv {
  home: string;
  onPath: (name: string) => boolean;
}

export function machineEnv(): MachineEnv {
  return { home: homedir(), onPath };
}

/** AI tools installed on this machine, from their config folders, programs on PATH and editor extensions. Reads names only. */
export function findMachineTools(env: MachineEnv): FoundTool[] {
  let extensions: string[] = [];
  try {
    extensions = readdirSync(join(env.home, '.vscode', 'extensions')).map((e) => e.toLowerCase());
  } catch {
    // no VS Code extensions folder
  }
  const out: FoundTool[] = [];
  for (const t of MACHINE_TOOLS) {
    const evidence: string[] = [];
    for (const h of t.home) if (existsSync(join(env.home, h))) evidence.push(`~/${h}`);
    for (const b of t.bins) if (env.onPath(b)) evidence.push(`${b} on PATH`);
    for (const x of t.extensions ?? []) if (extensions.some((e) => e.startsWith(x + '-') || e === x)) evidence.push(`VS Code extension ${x}`);
    if (evidence.length) out.push({ label: t.label, ...(t.target ? { target: t.target } : {}), evidence });
  }
  return out;
}

/** One starter rule made from a setting, with a test that shows what it decides. */
export interface SettingRule {
  id: string;
  action: string;
  when?: string;
  effect: Effect;
  /** Where the setting came from, for the prose. */
  from: string;
  /** The setting as written. */
  entry: string;
  test: { action: string; args: Record<string, unknown> };
}

export interface SettingsImport {
  rules: SettingRule[];
  /** Files read, relative to the repo or under ~. */
  read: string[];
  /** Entries no rule says exactly, by file. */
  skipped: Array<{ from: string; entry: string; why: string }>;
  /** Allow entries left out because they sit in one person's settings. */
  personalAllows: number;
  /** Entries left out because they sit in one person's settings and init was not asked to include them. */
  personal: { files: string[]; entries: number };
  /** Entries left out because they look like they hold a secret. Never printed as written. */
  secrets: number;
}

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * The POLICY.md match for one Claude Code permission entry, or a reason it has none. An entry
 * becomes a rule only when it means exactly what the rule means: for Bash, Read and Edit entries
 * the rule must compile back to the same entry; an mcp__server__tool entry becomes the action the
 * hook sends for that tool.
 */
export function matchForClaudeEntry(entry: string): { action: string; when?: string; sample: { action: string; args: Record<string, unknown> } } | { why: string } {
  const mcp = /^mcp__([A-Za-z0-9_-]+?)(?:__([A-Za-z0-9_-]+))?$/.exec(entry);
  if (mcp) {
    const [, server, tool] = mcp;
    if (server!.includes('__')) return { why: 'the server name is unclear' };
    return tool ? { action: `mcp.${server}.${tool}`, sample: { action: `mcp.${server}.${tool}`, args: {} } } : { action: `mcp.${server}.*`, sample: { action: `mcp.${server}.any_tool`, args: {} } };
  }
  const m = /^(Bash|Read|Edit)(?:\(([\s\S]*)\))?$/.exec(entry);
  if (!m) return { why: 'no POLICY.md action means the same thing' };
  const [, tool, arg] = m;
  let action: string;
  let when: string | undefined;
  let args: Record<string, unknown> = {};
  let windows = false;
  if (tool === 'Bash') {
    action = 'shell.command.run';
    if (arg === undefined || arg === '') args = { command: 'any command' };
    else if (arg.endsWith(':*') && !arg.slice(0, -2).includes('*')) {
      when = `args.command.startsWith(${quote(arg.slice(0, -2))})`;
      args = { command: arg.slice(0, -2) };
    } else if (!arg.includes('*')) {
      when = `args.command == ${quote(arg)}`;
      args = { command: arg };
    } else return { why: 'a wildcard inside a command has no exact POLICY.md form' };
  } else {
    action = tool === 'Read' ? 'file.read' : 'file.write';
    if (arg === undefined || arg === '') args = { path: 'any/file' };
    else {
      let p: string;
      const drive = /^\/\/([A-Za-z])(\/|$)/.exec(arg);
      // Claude Code on Windows writes C:\Users\x as //c/Users/x; the hook sends C:/Users/x.
      if (drive) {
        p = `${drive[1]!.toUpperCase()}:/${arg.slice(drive[0].length)}`;
        windows = true;
        if (/[?[\]!#\\]/.test(p)) return { why: 'a Windows path with these characters has no exact POLICY.md form' };
        // As with other paths, Claude Code reads "*.env" as a gitignore pattern that also matches folders.
        const last = p.split('/').filter(Boolean).pop() ?? '';
        if (last.includes('*') && last !== '**') return { why: 'a single * in the last part of a path has no exact POLICY.md form' };
      } else if (arg.startsWith('//')) p = arg.slice(1);
      else if (arg.startsWith('/')) p = arg.slice(1);
      else return { why: 'a path that is not anchored to the project or the disk root has no exact POLICY.md form' };
      const test = (x: string) => (x.includes('*') ? `glob(args.path, ${quote(x)})` : `args.path == ${quote(x)}`);
      when = test(p);
      // On Windows the hook also sends the path in lower case, so a rule that names the lower-case
      // form too matches whatever case the drive letter and folders were written in.
      if (windows && p.toLowerCase() !== p) when = `${when} || ${test(p.toLowerCase())}`;
      args = { path: p.replace(/\*\*/g, 'a/b').replace(/\*/g, 'x') };
    }
  }
  if (when) {
    try {
      parseExpr(when);
    } catch {
      return { why: 'the entry could not be written as a match.when expression' };
    }
  }
  // A Windows drive path has no entry of its own form to compile back to; the hook enforces it.
  const back = windows ? undefined : claudePermissions({ id: 'x', match: { action, ...(when ? { when } : {}) }, effect: 'deny' } as MergedRule);
  if (!windows && (!back || back.entries.length !== 1 || back.entries[0] !== entry)) return { why: 'the rule it would make does not compile back to the same entry' };
  return { action, ...(when ? { when } : {}), sample: { action, args } };
}

/** True when a personal entry holds no value: see rulesFromSettings. */
function plainEntry(entry: string): boolean {
  const bash = /^Bash\(([\s\S]*)\)$/.exec(entry);
  if (bash) return holdsNoValue(bash[1]!.replace(/:\*$/, ''));
  return !looksLikeValue(entry);
}

function readJson(p: string): Record<string, unknown> | undefined {
  try {
    if (!statSync(p).isFile()) return undefined;
    const v = parseJsonc(readFileSync(p, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'all'
  );
}

/**
 * Starter rules from Claude Code permission settings: deny entries become deny rules, ask
 * entries require_approval rules, and allow entries in the shared project settings become
 * auto_approve rules. Personal settings (.claude/settings.local.json and ~/.claude/settings.json)
 * belong to one person, so their entries are read only with includePersonal; even then their
 * allow entries are left out: they pile up one approval at a time and the starter already allows
 * what no rule covers. An entry that looks like it holds a secret is never copied.
 */
export function rulesFromSettings(cwd: string, home: string | undefined, opts: { includePersonal?: boolean } = {}): SettingsImport {
  const files: Array<{ path: string; shown: string; shared: boolean }> = [
    { path: join(cwd, '.claude', 'settings.json'), shown: '.claude/settings.json', shared: true },
    { path: join(cwd, '.claude', 'settings.local.json'), shown: '.claude/settings.local.json', shared: false },
  ];
  if (home) files.push({ path: join(home, '.claude', 'settings.json'), shown: '~/.claude/settings.json', shared: false });
  const out: SettingsImport = { rules: [], read: [], skipped: [], personalAllows: 0, personal: { files: [], entries: 0 }, secrets: 0 };
  const ids = new Set<string>();
  const seen = new Set<string>();
  const lists: Array<['deny' | 'ask' | 'allow', Effect]> = [['deny', 'deny'], ['ask', 'require_approval'], ['allow', 'auto_approve']];
  // Deny first, then ask, then allow, across every file: in Claude Code a deny entry wins over
  // ask and allow wherever it is written, and in POLICY.md the first matching rule wins.
  const parsed = files.map((f) => ({ ...f, json: readJson(f.path) }));
  for (const f of parsed) {
    if (!f.json) continue;
    if (f.shared || opts.includePersonal) out.read.push(f.shown);
    else out.personal.files.push(f.shown);
  }
  for (const [list, effect] of lists) {
    for (const f of parsed) {
      const perms = f.json?.permissions as Record<string, unknown> | undefined;
      const entries = perms && Array.isArray(perms[list]) ? (perms[list] as unknown[]).filter((e): e is string => typeof e === 'string') : [];
      // Personal settings belong to one person and may name their own paths and hosts; POLICY.md
      // is shared. Their entries come in only when init is asked to include them.
      if (!f.shared && !opts.includePersonal) {
        out.personal.entries += entries.length;
        continue;
      }
      if (list === 'allow' && !f.shared) {
        out.personalAllows += entries.length;
        continue;
      }
      for (const entry of entries) {
        if (hasSecret(entry)) {
          out.secrets++;
          continue;
        }
        // A personal entry can hold a value no pattern knows. Copy a command only when it is a
        // program, a subcommand and plain flags, and any other entry only when nothing in it looks random.
        if (!f.shared && !plainEntry(entry)) {
          const program = /^Bash\(/.test(entry) ? commandPrefix(entry.slice(5).replace(/\)$/, '')) : '';
          out.skipped.push({ from: f.shown, entry: program ? `Bash(${program} ...)` : `a ${/^[A-Za-z]+/.exec(entry)?.[0] ?? 'permission'} entry`, why: 'it may hold a private value, and POLICY.md is shared' });
          continue;
        }
        if (seen.has(`${list} ${entry}`)) continue;
        seen.add(`${list} ${entry}`);
        const m = matchForClaudeEntry(entry);
        if ('why' in m) {
          out.skipped.push({ from: f.shown, entry: redact(entry), why: m.why });
          continue;
        }
        const base = `claude-${list}-${slug(entry)}`;
        let id = base;
        for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
        ids.add(id);
        out.rules.push({ id, action: m.action, ...(m.when ? { when: m.when } : {}), effect, from: f.shown, entry, test: m.sample });
      }
    }
  }
  return out;
}

/** Keep only the tests that pass with the rules in order, so a later rule hidden by an earlier one gets no failing test. */
export function passingTests(rules: SettingRule[], fallback: Effect): SettingRule[] {
  const merged = rules.map((r) => ({ id: r.id, match: { action: r.action, ...(r.when ? { when: r.when } : {}) }, effect: r.effect })) as MergedRule[];
  return rules.filter((r) => {
    const d = evaluate({ rules: merged, default: { id: '(default)', match: { action: '*' }, effect: fallback, file: '', policy: '' } }, r.test);
    return d.effect === r.effect && d.rule === r.id;
  });
}
