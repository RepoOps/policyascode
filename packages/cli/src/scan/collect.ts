import { existsSync, lstatSync, readdirSync, readFileSync, statSync, type Dirent } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import { hasSecret, looksLikeValue } from '../redact.js';
import { SERVICES } from './catalog.js';
import type { Connection, EnvFile, EnvName, McpServer, RepoFinding, ScanEnv } from './types.js';

const MAX_TEXT = 512 * 1024;

export function readText(p: string, max = MAX_TEXT): string | undefined {
  try {
    const s = statSync(p);
    if (!s.isFile() || s.size > max) return undefined;
    return readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return undefined;
  }
}

export function readJson(p: string): Record<string, unknown> | undefined {
  const t = readText(p, 8 * 1024 * 1024);
  if (t === undefined) return undefined;
  try {
    const v = parseJsonc(t) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The path with ~ for the home folder and forward slashes, for output. */
export function shown(home: string, p: string): string {
  const a = resolve(p);
  const h = resolve(home);
  const rel = a === h ? '~' : a.startsWith(h + sep) ? '~/' + a.slice(h.length + 1) : a;
  return rel.replace(/\\/g, '/');
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

// ---- MCP servers -----------------------------------------------------------------------------

const PLAIN_REF = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$|^\$\{[^}]*\}$|^<[^>]*>$|^$/;

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTHORIZATION|BEARER|CREDENTIAL)/i;

/** A value in a config that is not a reference to a variable and looks like a secret. An id or a path is not one. */
function inlineValue(name: string, v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const t = v.replace(/^Bearer\s+/i, '').trim();
  if (PLAIN_REF.test(t) || /\$\{[^}]*\}/.test(t)) return false;
  if (hasSecret(v)) return true;
  return SECRET_NAME.test(name) && !/_(FILE|PATH|DIR|ID)$/i.test(name) && t.length >= 8 && !/^(true|false)$/i.test(t);
}

function targetOf(o: Record<string, unknown>, home: string): { transport: McpServer['transport']; target: string } {
  const url = typeof o.url === 'string' ? o.url : typeof o.serverUrl === 'string' ? o.serverUrl : typeof o.httpUrl === 'string' ? o.httpUrl : undefined;
  if (url) {
    try {
      const u = new URL(url);
      return { transport: 'http', target: `${u.host}${u.pathname === '/' ? '' : u.pathname}` };
    } catch {
      return { transport: 'http', target: '(unreadable url)' };
    }
  }
  if (typeof o.command === 'string') {
    const prog = basename(o.command).replace(/\.(cmd|exe|bat)$/i, '');
    const args = Array.isArray(o.args) ? o.args.filter((a): a is string => typeof a === 'string') : [];
    const first = args.find((a) => !a.startsWith('-'));
    const safe = first && !hasSecret(first) && !looksLikeValue(first) ? (/^([A-Za-z]:[\\/]|\/)/.test(first) ? shown(home, first) : first) : first ? '(argument hidden)' : '';
    return { transport: 'stdio', target: `${prog}${safe ? ' ' + safe : ''}` };
  }
  return { transport: 'unknown', target: '' };
}

function serverFrom(name: string, v: unknown, source: string, scope: McpServer['scope'], home: string): McpServer | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const holds: string[] = [];
  let inline = false;
  for (const key of ['env', 'headers', 'http_headers']) {
    const m = o[key];
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      for (const [k, val] of Object.entries(m as Record<string, unknown>)) {
        holds.push(k);
        if (inlineValue(k, val)) inline = true;
      }
    }
  }
  if (Array.isArray(o.args) && o.args.some((a) => typeof a === 'string' && hasSecret(a))) inline = true;
  if (typeof o.url === 'string' && (hasSecret(o.url) || /[?&](key|token|api_key|apikey|access_token)=/i.test(o.url))) inline = true;
  return { name, source, scope, ...targetOf(o, home), holds: [...new Set(holds)].sort(), inlineSecret: inline };
}

function fromMap(map: unknown, source: string, scope: McpServer['scope'], out: McpServer[], home: string): void {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return;
  for (const [name, v] of Object.entries(map as Record<string, unknown>)) {
    const s = serverFrom(name, v, source, scope, home);
    if (s) out.push(s);
  }
}

/** [mcp_servers.name] tables in a Codex config.toml, read by line: names, urls, commands and the names of env keys. */
export function parseCodexMcp(text: string, source: string, home = ''): McpServer[] {
  const out: McpServer[] = [];
  let cur: { name: string; o: Record<string, unknown>; envNames: string[] } | undefined;
  let inEnv = false;
  const flush = () => {
    if (!cur) return;
    const s = serverFrom(cur.name, { ...cur.o, env: Object.fromEntries(cur.envNames.map((k) => [k, '${' + k + '}'])) }, source, 'user', home);
    if (s) out.push(s);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      const m = /^mcp_servers\.("[^"]+"|[A-Za-z0-9_-]+)(\.(env|http_headers|env_http_headers))?$/.exec(head[1]!);
      if (m) {
        const name = m[1]!.replace(/^"|"$/g, '');
        if (!m[2]) {
          flush();
          cur = { name, o: {}, envNames: [] };
          inEnv = false;
        } else {
          inEnv = true;
          if (!cur || cur.name !== name) {
            flush();
            cur = { name, o: {}, envNames: [] };
          }
        }
      } else {
        flush();
        cur = undefined;
        inEnv = false;
      }
      continue;
    }
    if (!cur || !line || line.startsWith('#')) continue;
    const kv = /^([A-Za-z0-9_.\-"]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.replace(/^"|"$/g, '');
    if (inEnv) cur.envNames.push(key);
    else if (key === 'url' || key === 'command') cur.o[key] = /^"(.*)"$/.exec(kv[2]!.trim())?.[1] ?? kv[2]!.trim();
    else if (key === 'args') cur.o.args = [...kv[2]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]!);
  }
  flush();
  return out;
}

export function collectMcp(env: ScanEnv, repoDirs: string[]): McpServer[] {
  const out: McpServer[] = [];
  const h = (p: string) => join(env.home, p);
  const sh = (p: string) => shown(env.home, p);
  const claude = readJson(h('.claude.json'));
  if (claude) {
    fromMap(claude.mcpServers, sh(h('.claude.json')), 'user', out, env.home);
    const projects = claude.projects;
    if (projects && typeof projects === 'object') {
      for (const [dir, p] of Object.entries(projects as Record<string, unknown>)) {
        if (p && typeof p === 'object') fromMap((p as Record<string, unknown>).mcpServers, `${sh(h('.claude.json'))} (project ${shown(env.home, dir)})`, 'repo', out, env.home);
      }
    }
  }
  const files: Array<[string, string, 'user' | 'repo']> = [
    [h('.cursor/mcp.json'), 'mcpServers', 'user'],
    [h('.gemini/settings.json'), 'mcpServers', 'user'],
    [h('.factory/mcp.json'), 'mcpServers', 'user'],
    [h('.codeium/windsurf/mcp_config.json'), 'mcpServers', 'user'],
    [h('.config/opencode/opencode.json'), 'mcp', 'user'],
    [h('AppData/Roaming/Claude/claude_desktop_config.json'), 'mcpServers', 'user'],
    [h('Library/Application Support/Claude/claude_desktop_config.json'), 'mcpServers', 'user'],
    [h('.config/Claude/claude_desktop_config.json'), 'mcpServers', 'user'],
    [h('AppData/Roaming/Code/User/mcp.json'), 'servers', 'user'],
  ];
  for (const d of repoDirs) {
    files.push([join(d, '.mcp.json'), 'mcpServers', 'repo'], [join(d, '.cursor/mcp.json'), 'mcpServers', 'repo'], [join(d, '.vscode/mcp.json'), 'servers', 'repo'], [join(d, '.factory/mcp.json'), 'mcpServers', 'repo']);
  }
  for (const [p, key, scope] of files) {
    const j = readJson(p);
    if (j) fromMap(j[key], sh(p), scope, out, env.home);
  }
  const codex = readText(h('.codex/config.toml'));
  if (codex) out.push(...parseCodexMcp(codex, sh(h('.codex/config.toml')), env.home));
  // The same server often sits in a user file and in a repo file; list each place once.
  const seen = new Set<string>();
  return out.filter((s) => {
    const k = `${s.source}|${s.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---- Environment -----------------------------------------------------------------------------

const KEY_MODE: Array<[RegExp, 'live' | 'test']> = [
  [/^(?:sk|rk|pk)_live_|^pc_live_|^whsec_live/, 'live'],
  [/^(?:sk|rk|pk)_test_|^pc_test_/, 'test'],
];

/** The mode a value's prefix names. The value is read here and goes no further. */
export function modeOf(value: string | undefined): 'live' | 'test' | undefined {
  if (!value) return undefined;
  for (const [re, m] of KEY_MODE) if (re.test(value)) return m;
  return undefined;
}

const SECRETISH = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_PAT$|DSN|CONNECTION_STRING)/i;
/** Names that look like secrets but carry nothing a policy can use. */
const NOISE = /^(npm_config_|npm_package_|npm_lifecycle_|PATH|PATHEXT|PSModulePath|LS_COLORS|TERM|SHELL|HOME|USER|LANG|PWD|OLDPWD|XDG_|GPG_|SSH_AUTH_SOCK|SSH_AGENT|WT_|VSCODE_|ELECTRON_|CLAUDE_CODE_|CLAUDECODE|COLORTERM|ProgramFiles|CommonProgramFiles|WINDIR|SystemRoot|OneDrive|ALLUSERSPROFILE|APPDATA|LOCALAPPDATA|PROCESSOR_|NUMBER_OF_|OS$|COMPUTERNAME|USERNAME|USERPROFILE|TMP|TEMP|NODE_ENV|GIT_|DISPLAY|WAYLAND|DBUS|SESSION_MANAGER|ChocolateyInstall|CHROME_|BROWSER)/i;

export function matchesName(def: string | RegExp, name: string): boolean {
  return typeof def === 'string' ? def === name : def.test(name);
}

export function serviceForEnv(name: string): string | undefined {
  for (const s of SERVICES) if (s.env?.some((e) => matchesName(e, name))) return s.id;
  return undefined;
}

export function collectProcessEnv(env: ScanEnv): { names: EnvName[]; other: number } {
  const names: EnvName[] = [];
  let other = 0;
  for (const [name, value] of Object.entries(env.env)) {
    if (value === undefined || value === '') continue;
    const svc = serviceForEnv(name);
    if (svc) {
      const mode = modeOf(value);
      names.push({ name, where: 'process', ...(mode ? { mode } : {}) });
    } else if (SECRETISH.test(name) && !NOISE.test(name)) other++;
  }
  return { names: names.sort((a, b) => a.name.localeCompare(b.name)), other };
}

/** Variable names in a .env file, and whether any value is a live key. Values are read in memory and dropped. */
export function parseEnvFile(text: string): { names: string[]; live: boolean } {
  const names: string[] = [];
  let live = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    names.push(m[1]!);
    const v = m[2]!.trim().replace(/^["']|["']$/g, '');
    if (modeOf(v) === 'live') live = true;
  }
  return { names: [...new Set(names)], live };
}

// ---- Logins and stores -----------------------------------------------------------------------

function section(text: string, re: RegExp): string[] {
  return [...text.matchAll(re)].map((m) => m[1]!).filter(Boolean);
}

/** Names inside a login store: hosts, profiles, contexts. Never a value. */
function namesIn(id: string, home: string): string[] {
  const h = (p: string) => join(home, p);
  switch (id) {
    case 'github': {
      const t = readText(h('.config/gh/hosts.yml')) ?? readText(h('AppData/Roaming/GitHub CLI/hosts.yml'));
      return t ? section(t, /^([A-Za-z0-9.-]+):\s*$/gm) : [];
    }
    case 'aws': {
      const t = readText(h('.aws/credentials')) ?? '';
      const c = readText(h('.aws/config')) ?? '';
      return [...new Set([...section(t, /^\[([^\]]+)\]/gm), ...section(c, /^\[(?:profile\s+)?([^\]]+)\]/gm)])];
    }
    case 'kubernetes': {
      const t = readText(h('.kube/config'));
      if (!t) return [];
      const cur = /^current-context:\s*(\S+)/m.exec(t)?.[1];
      const ctx = section(t, /^- (?:context:[\s\S]*?\n\s+)?name:\s*(\S+)/gm);
      return [...new Set([...(cur ? [`${cur} (current)`] : []), ...ctx.filter((c) => c !== cur)])].slice(0, 20);
    }
    case 'docker': {
      const j = readJson(h('.docker/config.json'));
      const auths = j?.auths;
      return auths && typeof auths === 'object' ? Object.keys(auths) : [];
    }
    case 'npm': {
      const t = readText(h('.npmrc')) ?? '';
      return section(t, /^\/\/([^:\s/]+)[^:\s]*:_authToken/gm);
    }
    default:
      return [];
  }
}

/** What this machine is signed in to, from the presence of login files and programs. Reads names, never keys. */
export function collectConnections(env: ScanEnv): Connection[] {
  const out: Connection[] = [];
  const h = (p: string) => join(env.home, p);
  for (const s of SERVICES) {
    const evidence: string[] = [];
    for (const p of s.home ?? []) if (existsSync(h(p))) evidence.push(`~/${p}`);
    for (const b of s.bins ?? []) if (env.onPath(b)) evidence.push(`${b} on PATH`);
    if (s.id === 'npm') {
      const rc = readText(h('.npmrc'));
      if (rc && /_authToken/.test(rc)) evidence.push('~/.npmrc has a login');
    }
    if (evidence.length) out.push({ id: s.id, label: s.label, evidence, names: namesIn(s.id, env.home) });
  }
  const ssh = h('.ssh');
  if (isDir(ssh)) {
    let keys = 0;
    try {
      keys = readdirSync(ssh).filter((f) => /^id_[a-z0-9_]+$/i.test(f)).length;
    } catch {
      // unreadable
    }
    const cfg = readText(join(ssh, 'config')) ?? '';
    const hosts = section(cfg, /^\s*Host\s+(.+)$/gim)
      .flatMap((x) => x.split(/\s+/))
      .filter((x) => x && !/[*?!]/.test(x));
    out.push({ id: 'ssh', label: 'SSH', evidence: [keys ? `${keys} private key file${keys === 1 ? '' : 's'} in ~/.ssh` : '~/.ssh'], names: [...new Set(hosts)].slice(0, 30) });
  }
  const netrc = readText(h('.netrc')) ?? readText(h('_netrc'));
  if (netrc) out.push({ id: 'netrc', label: '.netrc logins', evidence: ['~/.netrc'], names: [...new Set(section(netrc, /\bmachine\s+(\S+)/g))] });
  return out;
}

/** Where an administrator installs Factory's org settings file (docs.factory.com, hierarchical settings). */
export function droidManagedFile(platform: string): string {
  return platform === 'win32' ? 'C:/Program Files/Factory/settings.json' : platform === 'darwin' ? '/Library/Application Support/Factory/settings.json' : '/etc/factory/settings.json';
}

export function managedFiles(env: ScanEnv): { claudeCode: boolean; codex: boolean } {
  const cc = env.platform === 'win32' ? ['C:/Program Files/ClaudeCode/managed-settings.json'] : env.platform === 'darwin' ? ['/Library/Application Support/ClaudeCode/managed-settings.json'] : ['/etc/claude-code/managed-settings.json'];
  const cx = env.platform === 'win32' ? ['C:/ProgramData/OpenAI/Codex/requirements.toml', 'C:/Program Files/Codex/requirements.toml'] : ['/etc/codex/requirements.toml', '/Library/Application Support/Codex/requirements.toml'];
  return { claudeCode: cc.some(existsSync), codex: cx.some(existsSync) };
}

// ---- Repos -----------------------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', 'target', 'vendor', 'venv', '.venv', '__pycache__', 'AppData', 'Library', '.cache', '.npm', '.cargo', '.rustup', '.gradle', '.m2', 'Applications', 'Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', '$Recycle.Bin', '.Trash', 'Pictures', 'Music', 'Videos', 'Movies', '.vscode', '.vscode-server', '.idea', 'coverage', '.turbo', '.vercel', '.terraform']);

const CODE_FOLDERS = ['Projects', 'projects', 'code', 'Code', 'dev', 'Dev', 'src', 'repos', 'Repos', 'work', 'Work', 'git', 'GitHub', 'github', 'workspace', 'Workspace', 'source/repos', 'Documents/GitHub', 'Documents/Projects', 'OneDrive/Projects', 'OneDrive/Documents/GitHub'];

export function defaultRoots(env: ScanEnv): string[] {
  const roots = new Set<string>();
  for (const f of CODE_FOLDERS) if (isDir(join(env.home, f))) roots.add(resolve(join(env.home, f)));
  // On Windows people keep code at C:\Projects or D:\code as often as under their home folder.
  if (env.platform === 'win32') for (const d of ['C:/Projects', 'C:/code', 'C:/dev', 'C:/src', 'D:/Projects', 'D:/code', 'D:/dev']) if (isDir(d)) roots.add(resolve(d));
  roots.add(resolve(env.cwd, '..'));
  roots.add(resolve(env.cwd));
  return [...roots];
}

export function findRepos(env: ScanEnv): { repos: string[]; worktrees: number; truncated: boolean } {
  const roots = (env.roots ?? defaultRoots(env)).map((r) => resolve(r));
  const maxDepth = env.maxDepth ?? 3;
  const maxRepos = env.maxRepos ?? 150;
  const deadline = Date.now() + (env.budgetMs ?? 15_000);
  const found = new Set<string>();
  const seen = new Set<string>();
  let worktrees = 0;
  let truncated = false;
  const walk = (dir: string, depth: number): void => {
    if (found.size >= maxRepos || Date.now() > deadline) {
      truncated = true;
      return;
    }
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) return;
    seen.add(key);
    const git = join(dir, '.git');
    if (isDir(git)) {
      found.add(dir);
      return;
    }
    if (isFile(git)) {
      worktrees++;
      return;
    }
    if (depth >= maxDepth) return;
    let names: Dirent[];
    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.config')) continue;
      walk(join(dir, e.name), depth + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  return { repos: [...found].sort(), worktrees, truncated };
}

/** The paths of tracked files, from the git index (versions 2 and 3). Undefined when the index is another version or unreadable. */
export function trackedFiles(repo: string): string[] | undefined {
  let buf: Buffer;
  try {
    const p = join(repo, '.git', 'index');
    if (statSync(p).size > 64 * 1024 * 1024) return undefined;
    buf = readFileSync(p);
  } catch {
    return undefined;
  }
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'DIRC') return undefined;
  const version = buf.readUInt32BE(4);
  if (version !== 2 && version !== 3) return undefined;
  const count = buf.readUInt32BE(8);
  const out: string[] = [];
  let off = 12;
  for (let i = 0; i < count; i++) {
    if (off + 62 > buf.length) return out;
    const flags = buf.readUInt16BE(off + 60);
    let fixed = 62;
    if (version === 3 && flags & 0x4000) fixed += 2;
    let len = flags & 0xfff;
    if (len === 0xfff) {
      len = buf.indexOf(0, off + fixed) - (off + fixed);
      if (len < 0) return out;
    }
    out.push(buf.toString('utf8', off + fixed, off + fixed + len));
    off += Math.ceil((fixed + len + 1) / 8) * 8;
  }
  return out;
}

function gitignored(repo: string, rel: string): boolean {
  const text = readText(join(repo, '.gitignore')) ?? '';
  const base = basename(rel);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const pat = line.replace(/^\/+/, '').replace(/^\*\*\//, '').replace(/\/+$/, '');
    if (pat === rel || pat === base) return true;
    if (pat.includes('*') && !pat.includes('/')) {
      const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
      if (re.test(base)) return true;
    }
  }
  return false;
}

function remoteOf(repo: string): string | undefined {
  const cfg = readText(join(repo, '.git', 'config'));
  if (!cfg) return undefined;
  const url = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg)?.[1] ?? /url\s*=\s*(\S+)/.exec(cfg)?.[1];
  if (!url) return undefined;
  const scp = /^(?:[^@\s]+@)?([^:/\s]+):(.+?)(?:\.git)?$/.exec(url);
  if (scp && !url.includes('://')) return `${scp[1]}/${scp[2]}`;
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\.git$/, '')}`;
  } catch {
    return undefined;
  }
}

const AGENT_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', 'POLICY.md', '.cursorrules', '.github/copilot-instructions.md', '.cursor/rules', '.mcp.json', '.claude/settings.json', '.factory/settings.json', '.factory/hooks.json'];

function ciServices(repo: string): string[] {
  const dir = join(repo, '.github', 'workflows');
  const found = new Set<string>();
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  } catch {
    return [];
  }
  for (const f of files.slice(0, 40)) {
    const t = readText(join(dir, f), 256 * 1024);
    if (!t) continue;
    for (const s of SERVICES) if (s.ci?.test(t)) found.add(s.id);
  }
  return [...found];
}

export function inspectRepo(repo: string, env: ScanEnv): RepoFinding {
  const has = (p: string) => existsSync(join(repo, p));
  const agentFiles = AGENT_FILES.filter(has);
  const policy: RepoFinding['policy'] = has('.policyascode/policy.json') ? 'built' : has('POLICY.md') ? 'POLICY.md' : 'none';
  const settings = readJson(join(repo, '.claude', 'settings.json'));
  const perms = (settings?.permissions ?? {}) as Record<string, unknown>;
  const count = (k: string) => (Array.isArray(perms[k]) ? (perms[k] as unknown[]).length : 0);
  const hooks = JSON.stringify(settings?.hooks ?? '');
  const stack: string[] = [];
  const pkg = readJson(join(repo, 'package.json'));
  if (pkg) stack.push(pkg.private === true ? 'node (private)' : 'node (can be published)');
  if (has('pyproject.toml') || has('setup.py') || has('requirements.txt')) stack.push('python');
  if (has('go.mod')) stack.push('go');
  if (has('Cargo.toml')) stack.push('rust');
  if (has('Gemfile')) stack.push('ruby');
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) stack.push('jvm');
  if (has('composer.json')) stack.push('php');
  const services = new Set<string>();
  let rootNames: string[] = [];
  try {
    rootNames = readdirSync(repo);
  } catch {
    // unreadable
  }
  if (rootNames.some((n) => n.endsWith('.tf'))) services.add('terraform');
  for (const s of SERVICES) {
    for (const p of s.repo ?? []) {
      const dir = p.endsWith('/');
      if (dir ? isDir(join(repo, p.slice(0, -1))) : has(p)) services.add(s.id);
    }
  }
  const ci = ciServices(repo);
  for (const c of ci) services.add(c);
  const tracked = trackedFiles(repo);
  const trackedSet = tracked ? new Set(tracked) : undefined;
  const envFiles: EnvFile[] = [];
  const trackedSecrets: string[] = [];
  const fromEnv = (names: string[]) => {
    for (const n of names) {
      const id = serviceForEnv(n);
      if (id) services.add(id);
    }
  };
  const addEnv = (rel: string) => {
    if (/\.(example|sample|template|dist)$/i.test(rel)) return;
    // A .env that is a link can point at any file on the machine, such as an SSH key. A repo is not trusted to choose what is read.
    try {
      if (lstatSync(join(repo, rel)).isSymbolicLink()) return;
    } catch {
      return;
    }
    const t = readText(join(repo, rel), 128 * 1024);
    if (t === undefined) return;
    const p = parseEnvFile(t);
    const isTracked = trackedSet?.has(rel.replace(/\\/g, '/')) ?? false;
    fromEnv(p.names);
    envFiles.push({ file: rel.replace(/\\/g, '/'), names: p.names, ignored: gitignored(repo, rel), tracked: isTracked, live: p.live });
  };
  const scanDirs = ['', 'apps', 'packages', 'services', 'web', 'api', 'backend', 'frontend', 'server', 'client'];
  for (const d of scanDirs) {
    const base = d ? join(repo, d) : repo;
    let kids: string[] = [];
    try {
      kids = readdirSync(base);
    } catch {
      continue;
    }
    for (const n of kids) {
      if (/^\.env(\..+)?$/.test(n) && isFile(join(base, n))) addEnv(d ? `${d}/${n}` : n);
      else if (d && isDir(join(base, n))) {
        // one level deeper: apps/web/.env
        try {
          for (const m of readdirSync(join(base, n))) if (/^\.env(\..+)?$/.test(m) && isFile(join(base, n, m))) addEnv(`${d}/${n}/${m}`);
        } catch {
          // unreadable
        }
      }
    }
  }
  // A tracked key file counts only when its first lines say it is a private key (or it is an SSH key by name).
  for (const f of tracked ?? []) {
    if (/\.(pub|example|sample)$/.test(f)) continue;
    if (/(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/.test(f)) trackedSecrets.push(f);
    else if (/\.(pem|key)$/.test(f) && /PRIVATE KEY-----/.test(readText(join(repo, f), 16 * 1024)?.slice(0, 400) ?? '')) trackedSecrets.push(f);
  }
  const mcp = ['.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.factory/mcp.json'].flatMap((f) => {
    const j = readJson(join(repo, f));
    const m = (j?.mcpServers ?? j?.servers) as Record<string, unknown> | undefined;
    return m && typeof m === 'object' ? Object.keys(m) : [];
  });
  const remote = remoteOf(repo);
  return {
    path: shown(env.home, repo),
    name: basename(repo),
    ...(remote ? { remote } : {}),
    agentFiles,
    policy,
    claude: { hook: /policyascode/.test(hooks), deny: count('deny'), ask: count('ask') },
    ...(existsSync(join(repo, '.factory')) ? { droid: { hook: /hook droid/.test(readText(join(repo, '.factory', 'hooks.json'), 256 * 1024) ?? '') } } : {}),
    stack,
    services: [...services].sort(),
    ci: ci.sort(),
    envFiles,
    mcp: [...new Set(mcp)],
    trackedSecrets: trackedSecrets.slice(0, 10),
  };
}
