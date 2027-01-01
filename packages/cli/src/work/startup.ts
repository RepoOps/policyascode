import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

// What a session loads before its task (wp-201 44.75): instruction files, the memory index, skills, tool servers and what start hooks
// print, measured from this machine's Claude Code logs and files. Only sizes, names of files, servers and skill groups, and counts of
// calls come out: no content of any file, prompt or hook. It reads and advises, and changes nothing.

export interface StartupPart {
  kind: 'instructions' | 'memory' | 'tools' | 'server-instructions' | 'skills' | 'agents' | 'hooks';
  /** A file path, a server name, a skill group or a hook event. */
  name: string;
  chars: number;
  /** Tools or skills in the part. */
  count?: number;
  /** Calls of this server or skill group in the sessions read. */
  used?: number;
}

export interface Startup {
  /** Session logs read for what was used. */
  sessions: number;
  /** Input tokens of the first response in the newest session: what was really loaded, plus the first prompt. Null with no log. */
  floorTokens: number | null;
  /** The parts, largest first. */
  parts: StartupPart[];
}

export interface Advice {
  text: string;
  /** Estimated tokens saved at the start of each session, and so on every turn after it. */
  savedTokens: number;
}

/** An estimate, and said as one wherever it is shown. */
export const tokensOf = (chars: number): number => Math.round(chars / 4);

/** An instruction file or memory index longer than this is worth cutting, in characters. */
export const LONG_FILE = 5000;

type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === 'object' ? (v as Row) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function eachRow(file: string, each: (row: Row) => void): void {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    const take = (line: string) => {
      try {
        if (line.trim()) each(obj(JSON.parse(line)));
      } catch {
        /* a torn line */
      }
    };
    for (let got = readSync(fd, buf, 0, buf.length, null); got > 0; got = readSync(fd, buf, 0, buf.length, null)) {
      const lines = (rest + decoder.write(buf.subarray(0, got))).split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(take);
    }
    take(rest + decoder.end());
  } finally {
    closeSync(fd);
  }
}

/** The folder Claude Code keeps the logs of a working folder in. The drive letter's case differs between launchers, so case is ignored. */
export function projectLogs(home: string, root: string): string[] {
  const base = join(home, '.claude', 'projects');
  if (!existsSync(base)) return [];
  const slug = resolve(root).replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
  return readdirSync(base)
    .filter((d) => d.toLowerCase() === slug)
    .flatMap((d) => readdirSync(join(base, d)).filter((f) => f.endsWith('.jsonl')).map((f) => join(base, d, f)))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

const serverOf = (tool: string): string => (tool.startsWith('mcp__') ? tool.split('__')[1]! : 'built in');
/** A plugin's skill is `plugin:skill`; the rest are the person's and the repo's own. */
const skillGroup = (skill: string): string => (skill.includes(':') ? skill.split(':')[0]! : 'your own and built in');

/** What the start of one session held, by part. Only the lines before the first response count. */
function loaded(file: string): { parts: Map<string, StartupPart>; floorTokens: number | null } {
  const parts = new Map<string, StartupPart>();
  let floorTokens: number | null = null;
  const add = (kind: StartupPart['kind'], name: string, chars: number, count?: number) => {
    const key = `${kind}\n${name}`;
    const p = parts.get(key) ?? { kind, name, chars: 0 };
    p.chars += chars;
    if (count !== undefined) p.count = (p.count ?? 0) + count;
    parts.set(key, p);
  };
  eachRow(file, (r) => {
    if (floorTokens !== null) return;
    if (r.type === 'assistant') {
      const m = obj(r.message);
      const u = obj(m.usage);
      const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0);
      const total = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens');
      if (m.model !== '<synthetic>' && total > 0) floorTokens = total;
      return;
    }
    if (r.type !== 'attachment') return;
    const a = obj(r.attachment);
    if (a.type === 'deferred_tools_delta') {
      const names = list(a.addedNames).map(str);
      list(a.addedLines).forEach((l, i) => add('tools', serverOf(names[i] ?? str(l)), str(l).length + 1, 1));
    } else if (a.type === 'mcp_instructions_delta') {
      const blocks = list(a.addedBlocks).map(str);
      list(a.addedNames).forEach((n, i) => add('server-instructions', str(n), blocks[i]?.length ?? 0));
    } else if (a.type === 'skill_listing') {
      for (const line of str(a.content).split('\n')) {
        const m = /^- ([\w.-]+(?::[\w.-]+)?)/.exec(line);
        if (m) add('skills', skillGroup(m[1]!), line.length + 1, 1);
      }
    } else if (a.type === 'agent_listing_delta') {
      for (const l of list(a.addedLines)) add('agents', 'subagent types', str(l).length + 1, 1);
    } else if (a.type === 'instructions') {
      for (const f of list(a.files).map(obj)) {
        const path = str(f.path);
        // a file loaded again later in the session replaces its first size
        const kind = /[\\/]memory[\\/]/.test(path) ? 'memory' : 'instructions';
        parts.set(`${kind}\n${path}`, { kind, name: path, chars: str(f.content).length });
      }
    } else if (a.type === 'hook_success' && a.hookEvent === 'SessionStart') {
      add('hooks', 'SessionStart', str(a.content).length);
    } else if (a.type === 'hook_additional_context' && a.hookEvent === 'SessionStart') {
      add('hooks', 'SessionStart', list(a.content).map(str).join('').length || str(a.content).length);
    }
  });
  return { parts, floorTokens };
}

/** The parts of the newest session of this repo, with how often each server and skill group was called in the sessions read. */
export function measureStartup(root: string, home: string, sessions = 20): Startup {
  const logs = projectLogs(home, root).slice(0, sessions);
  const used = new Map<string, number>();
  const count = (key: string) => used.set(key, (used.get(key) ?? 0) + 1);
  let first: ReturnType<typeof loaded> | null = null;
  for (const file of logs) {
    // the newest session that reached a response shows what is loaded now
    if (!first) {
      const l = loaded(file);
      if (l.floorTokens !== null) first = l;
    }
    eachRow(file, (r) => {
      if (r.type !== 'assistant') return;
      for (const b of list(obj(r.message).content).map(obj)) {
        if (b.type !== 'tool_use') continue;
        const name = str(b.name);
        if (name.startsWith('mcp__')) count(`server\n${serverOf(name)}`);
        else if (name === 'Skill') count(`skills\n${skillGroup(str(obj(b.input).skill))}`);
      }
    });
  }
  const parts = [...(first?.parts.values() ?? [])].map((p) => {
    // a server's instructions are listed under its display name, which may differ from its tool prefix in dots and spaces
    const server = p.name.replace(/[^A-Za-z0-9_-]/g, '_');
    if (p.kind === 'tools' && p.name !== 'built in') return { ...p, used: used.get(`server\n${p.name}`) ?? 0 };
    if (p.kind === 'server-instructions') return { ...p, used: used.get(`server\n${server}`) ?? 0 };
    if (p.kind === 'skills') return { ...p, used: used.get(`skills\n${p.name}`) ?? 0 };
    return p;
  });
  parts.sort((a, b) => b.chars - a.chars || a.name.localeCompare(b.name));
  return { sessions: logs.length, floorTokens: first?.floorTokens ?? null, parts };
}

const COPY = /[-_](agent|hosted|readonly|local|dev)$/;

/** What to trim, largest saving first. Advice only: each line says what to do, and the person does it. */
export function adviseStartup(s: Startup): Advice[] {
  const out: Advice[] = [];
  const add = (text: string, chars: number) => out.push({ text, savedTokens: tokensOf(chars) });
  const servers = new Map<string, { chars: number; used: number }>();
  for (const p of s.parts) {
    if ((p.kind !== 'tools' && p.kind !== 'server-instructions') || p.name === 'built in') continue;
    const key = p.name.replace(/[^A-Za-z0-9_-]/g, '_');
    const v = servers.get(key) ?? { chars: 0, used: 0 };
    servers.set(key, { chars: v.chars + p.chars, used: Math.max(v.used, p.used ?? 0) });
  }
  for (const [name, v] of servers) {
    const base = name.replace(COPY, '');
    const twin = [...servers.keys()].find((n) => n !== name && n.replace(COPY, '') === base);
    if (v.used === 0) add(`Turn off the tool server ${name} for this repo: none of its tools was called in ${s.sessions} sessions.`, v.chars);
    else if (twin && v.used < servers.get(twin)!.used) add(`${name} and ${twin} look like two copies of one server. Keep ${twin} (${servers.get(twin)!.used} calls) and turn off ${name} (${v.used} calls) for this repo.`, v.chars);
  }
  for (const p of s.parts) {
    if (p.kind === 'skills' && p.used === 0 && p.name !== 'your own and built in') add(`Turn off the plugin or skill group ${p.name} for this repo: none of its ${p.count} skills was called in ${s.sessions} sessions.`, p.chars);
    if (p.kind === 'memory' && p.chars > LONG_FILE) add(`Shorten the memory index ${p.name} (${p.chars} characters) to one short line for each entry, and merge or remove entries that no longer apply.`, p.chars - LONG_FILE);
    if (p.kind === 'instructions' && p.chars > LONG_FILE) add(`Cut ${p.name} (${p.chars} characters) to the rules that apply to every task, and move the rest to files read when a task needs them.`, p.chars - LONG_FILE);
    if (p.kind === 'hooks' && p.chars > 2000) add(`A start hook prints ${p.chars} characters. Have it print a line and a pointer to the detail.`, p.chars - 500);
  }
  return out.sort((a, b) => b.savedTokens - a.savedTokens);
}
