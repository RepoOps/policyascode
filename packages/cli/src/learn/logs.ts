import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionsFor, relativeInside } from '../hook/claude-code.js';
import { gitPush, simpleCommands } from '../hook/shell.js';

/** What happened to one tool call, as far as the session log says. */
export type Outcome =
  /** A person was asked and said no. */
  | 'rejected'
  /** The tool's own settings, a hook or a safety check stopped it. */
  | 'blocked'
  /** A person was asked and said yes. */
  | 'approved'
  /** It ran with no one asked, or the log does not say. */
  | 'ran';

/** One POLICY.md action an agent took or tried, read from a local session log. */
export interface SeenAction {
  agent: 'claude-code' | 'codex' | 'droid';
  session: string;
  /** Which tool call, counted across the scan: actions from one call share it. */
  call: number;
  time?: string;
  action: string;
  args: Record<string, unknown>;
  outcome: Outcome;
  /** For blocked: who stopped it, such as "hook" or "classifier". */
  by?: string;
}

export interface LogScan {
  actions: SeenAction[];
  /** Session files read, by agent. */
  sessions: Record<string, number>;
  /** Tool calls read. */
  calls: number;
}

export interface ScanOptions {
  /** The repository root: only sessions that ran inside it count. */
  root: string;
  home: string;
  /** Only sessions with activity after this time. */
  since: Date;
  /** Bytes read at a time from each log. Default CHUNK_BYTES; tests set a small one. */
  chunkBytes?: number;
  /** Keep every action, not only the ones that may be risky or that someone was asked about. `coverage` reads this way. */
  all?: boolean;
  /** Read Factory Droid's sessions too. Only after the person said yes. */
  droid?: boolean;
}

/** Folders on the way down that hold .jsonl files, up to a few levels deep. */
function jsonlFiles(dir: string, depth: number, since: Date): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (depth > 0) out.push(...jsonlFiles(p, depth - 1, since));
    } else if (n.endsWith('.jsonl') && st.mtime >= since) out.push(p);
  }
  return out;
}

/** Bytes read at a time. Lines are read in pieces, so a log of any size is read. */
export const CHUNK_BYTES = 1 << 20;

/**
 * Call `each` with every line of the file, read in chunks of `chunkBytes` so a log larger than
 * one string can hold (about 512 MB) is still read. Lines are split on the newline byte before
 * they are decoded, so a character cut across two chunks stays whole. A single line too long
 * to decode is skipped.
 */
export function eachLine(file: string, each: (line: string) => void, chunkBytes = CHUNK_BYTES): void {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return;
  }
  const emit = (parts: Buffer[]) => {
    try {
      each(Buffer.concat(parts).toString('utf8'));
    } catch {
      // a line longer than a string can hold
    }
  };
  try {
    const buf = Buffer.alloc(Math.max(1, chunkBytes));
    let pending: Buffer[] = [];
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      let start = 0;
      for (let i = buf.indexOf(10, 0); i !== -1 && i < n; i = buf.indexOf(10, start)) {
        pending.push(Buffer.from(buf.subarray(start, i)));
        emit(pending);
        pending = [];
        start = i + 1;
      }
      if (start < n) pending.push(Buffer.from(buf.subarray(start, n)));
    }
    if (pending.length) emit(pending);
  } catch {
    // the file went away while it was read
  } finally {
    closeSync(fd);
  }
}

export function lines(file: string, keep: (line: string) => boolean = () => true, chunkBytes = CHUNK_BYTES): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  eachLine(
    file,
    (line) => {
      if (!line.trim() || !keep(line)) return;
      try {
        const v = JSON.parse(line) as unknown;
        if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>);
      } catch {
        // a line cut off while the session was writing it
      }
    },
    chunkBytes,
  );
  return out;
}

const inside = (dir: unknown, root: string): dir is string => typeof dir === 'string' && dir !== '' && relativeInside(dir, root) !== undefined;

const SHELL_TOOLS = ['Bash', 'PowerShell'];

/**
 * A call that ran with no one asked matters to learn only when it could be a risky action, so
 * the rest is not parsed. This is a cheap first look at the raw text; the shell reader and the
 * suggestion rules decide.
 */
const RISKY_WORDS = /publish|\brm\b|reset|clean|terraform|kubectl|--prod|release|delete|push|\.env|workflows/i;
export function mayBeRisky(tool: string, input: Record<string, unknown>): boolean {
  if (SHELL_TOOLS.includes(tool)) return typeof input.command === 'string' && RISKY_WORDS.test(input.command);
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const p = String(input.file_path ?? input.notebook_path ?? '');
    return /(^|[\\/])\.env|\.github[\\/]workflows/.test(p);
  }
  return false;
}

/**
 * The actions a tool call stands for, with paths relative to the repo as POLICY.md rules see
 * them. A shell line becomes one shell.command.run per command in it, with wrappers such as timeout and
 * env removed, plus code.branch.push for each git push. Other tools go through the hook's own
 * mapping. Files outside the repo are left out.
 */
function toActions(tool: string, input: Record<string, unknown>, cwd: string, root: string): Array<{ action: string; args: Record<string, unknown> }> {
  const out: Array<{ action: string; args: Record<string, unknown> }> = [];
  if (SHELL_TOOLS.includes(tool)) {
    const command = typeof input.command === 'string' ? input.command : '';
    if (!command) return out;
    let cmds;
    try {
      cmds = simpleCommands(command, { powershell: tool === 'PowerShell', pwd: cwd });
    } catch {
      return out;
    }
    for (const c of cmds) {
      if (c.indirect) continue;
      // The body of a loop or an if reads as "do make x" or "then make x": drop the keyword.
      let core = c.core;
      while (core.length && /^(do|then|else|elif|time|!)$/.test(core[0]!)) core = core.slice(1);
      if (core.length === 0) continue;
      const push = gitPush(core);
      // A word that was quoted because it holds a space keeps its quotes, so it is not read as two.
      // A git push is read as code.branch.push, which says more than the command line.
      if (!push) out.push({ action: 'shell.command.run', args: { command: core.map((w) => (/\s/.test(w) ? JSON.stringify(w) : w)).join(' ') } });
      for (const t of push?.targets ?? []) {
        out.push({ action: 'code.branch.push', args: { force: t.force, ...(t.branch !== undefined && !t.current && !t.uncertain ? { branch: t.branch } : {}) } });
      }
    }
    return out;
  }
  let mapped;
  try {
    mapped = actionsFor({ tool_name: tool, tool_input: input, cwd });
  } catch {
    return out;
  }
  for (const a of mapped) {
    if (a.builtin || a.unresolved || a.pattern || a.indirect) continue;
    if (a.file !== undefined) {
      const rel = relativeInside(a.file, root);
      if (rel === undefined || rel === '') continue;
      out.push({ action: a.action, args: { ...a.args, path: rel } });
    } else out.push({ action: a.action, args: a.args });
  }
  return out;
}

/**
 * Claude Code writes one JSON line per message to ~/.claude/projects/<folder>/<session>.jsonl.
 * An assistant line holds tool_use blocks; the user line after it holds the tool_result, and
 * (in the versions read here) a permissionDecision with the decision and who made it.
 */
export function scanClaudeCode(opts: ScanOptions, scan: LogScan): void {
  const base = join(opts.home, '.claude', 'projects');
  if (!existsSync(base)) return;
  // Claude Code names each project folder after its working folder, with every character that
  // is not a letter or digit turned into "-". Read only the folders for this repo and below.
  const want = projectFolder(opts.root);
  let folders: string[] = [];
  try {
    folders = readdirSync(base).filter((f) => f.toLowerCase().startsWith(want));
  } catch {
    return;
  }
  // A tool result line holds the tool's whole output, so it is parsed only when it may say a
  // person or a rule decided the call. Every other call ran with no one asked.
  const decided = /"decision":"reject"|"source":"user|User rejected tool use|doesn't want to proceed/;
  for (const file of folders.flatMap((f) => jsonlFiles(join(base, f), 2, opts.since))) {
    const entries = lines(file, (l) => l.includes('"tool_use"') || (l.includes('"tool_result"') && decided.test(l)), opts.chunkBytes);
    type Call = { tool: string; input: Record<string, unknown>; cwd: string; time?: string; session: string };
    const calls = new Map<string, Call>();
    let counted = false;
    const record = (call: Call, outcome: Outcome, by?: string) => {
      if (!counted) scan.sessions['claude-code'] = (scan.sessions['claude-code'] ?? 0) + 1;
      counted = true;
      scan.calls++;
      if (outcome === 'ran' && !opts.all && !mayBeRisky(call.tool, call.input)) return;
      for (const a of toActions(call.tool, call.input, call.cwd, opts.root)) {
        scan.actions.push({ agent: 'claude-code', session: call.session, call: scan.calls, ...(call.time ? { time: call.time } : {}), ...a, outcome, ...(by ? { by } : {}) });
      }
    };
    for (const e of entries) {
      const msg = e.message as { content?: unknown } | undefined;
      const content = Array.isArray(msg?.content) ? (msg!.content as Array<Record<string, unknown>>) : [];
      if (e.type === 'assistant') {
        if (!inside(e.cwd, opts.root)) continue;
        if (typeof e.timestamp === 'string' && new Date(e.timestamp) < opts.since) continue;
        for (const c of content) {
          if (c.type !== 'tool_use' || typeof c.id !== 'string' || typeof c.name !== 'string') continue;
          calls.set(c.id, { tool: c.name, input: (c.input as Record<string, unknown>) ?? {}, cwd: e.cwd, ...(typeof e.timestamp === 'string' ? { time: e.timestamp } : {}), session: String(e.sessionId ?? file) });
        }
      } else if (e.type === 'user') {
        for (const c of content) {
          if (c.type !== 'tool_result' || typeof c.tool_use_id !== 'string') continue;
          const call = calls.get(c.tool_use_id);
          if (!call) continue;
          calls.delete(c.tool_use_id);
          const { outcome, by } = claudeOutcome(e, c);
          record(call, outcome, by);
        }
      }
    }
    for (const call of calls.values()) record(call, 'ran');
  }
}

export function projectFolder(dir: string): string {
  return dir.replace(/[\\/]+$/, '').replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
}

function claudeOutcome(entry: Record<string, unknown>, result: Record<string, unknown>): { outcome: Outcome; by?: string } {
  const pd = entry.permissionDecision as { decision?: string; source?: string; reasonType?: string } | undefined;
  const text = typeof result.content === 'string' ? result.content : '';
  const said = typeof entry.toolUseResult === 'string' ? entry.toolUseResult : '';
  if (said === 'User rejected tool use' || text.startsWith("The user doesn't want to proceed with this tool use")) return { outcome: 'rejected' };
  if (pd?.decision === 'reject') {
    if (pd.source?.startsWith('user')) return { outcome: 'rejected' };
    return { outcome: 'blocked', by: pd.reasonType ?? pd.source ?? 'settings' };
  }
  if (pd?.decision === 'accept' && pd.source?.startsWith('user')) return { outcome: 'approved' };
  return { outcome: 'ran' };
}

/**
 * Codex writes ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. The first line (session_meta) has
 * the working folder; item_completed events hold each CommandExecution (the argv it ran) and
 * FileChange (the paths it changed). The logs read here record no approvals, so every Codex
 * action counts as taken; a command whose status says it was declined counts as rejected.
 */
export function scanCodex(opts: ScanOptions, scan: LogScan): void {
  const base = join(opts.home, '.codex', 'sessions');
  if (!existsSync(base)) return;
  for (const file of jsonlFiles(base, 4, opts.since)) {
    if (!/rollout-.*\.jsonl$/.test(file)) continue;
    if (!firstLineInside(file, opts.root)) continue;
    const entries = lines(file, (l) => l.includes('"session_meta"') || l.includes('"item_completed"'), opts.chunkBytes);
    const meta = entries.find((e) => e.type === 'session_meta')?.payload as { cwd?: string; id?: string } | undefined;
    let counted = false;
    const count = () => {
      if (!counted) scan.sessions.codex = (scan.sessions.codex ?? 0) + 1;
      counted = true;
      scan.calls++;
    };
    for (const e of entries) {
      const p = e.payload as { type?: string; item?: Record<string, unknown> } | undefined;
      if (e.type !== 'event_msg' || p?.type !== 'item_completed' || !p.item) continue;
      if (typeof e.timestamp === 'string' && new Date(e.timestamp) < opts.since) continue;
      const item = p.item;
      const cwd = codexCwd(item.cwd) ?? meta?.cwd;
      if (!inside(cwd, opts.root)) continue;
      let found: Array<{ action: string; args: Record<string, unknown> }> = [];
      let outcome: Outcome = 'ran';
      if (item.type === 'CommandExecution' && Array.isArray(item.command)) {
        const command = commandLine(item.command as string[]);
        if (!command) continue;
        const status = String(item.status ?? '');
        if (/declin|reject|denied/i.test(status)) outcome = 'rejected';
        if (outcome === 'ran' && !opts.all && !mayBeRisky('Bash', { command })) {
          count();
          continue;
        }
        found = toActions('Bash', { command }, cwd, opts.root);
      } else if (item.type === 'FileChange' && item.changes && typeof item.changes === 'object') {
        if (!opts.all && !Object.keys(item.changes as object).some((path) => mayBeRisky('Write', { file_path: path }))) {
          count();
          continue;
        }
        found = Object.keys(item.changes as object).flatMap((path) => toActions('Write', { file_path: path }, cwd, opts.root));
      } else continue;
      count();
      for (const a of found) scan.actions.push({ agent: 'codex', session: String(meta?.id ?? file), call: scan.calls, ...(typeof e.timestamp === 'string' ? { time: e.timestamp } : {}), ...a, outcome });
    }
  }
}

/** True when the session_meta line at the top of a Codex log names a folder inside root. */
function firstLineInside(file: string, root: string): boolean {
  let head: string;
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = readSync(fd, buf, 0, buf.length, 0);
      head = buf.subarray(0, n).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
  try {
    const first = JSON.parse(head.split('\n')[0]!) as { type?: string; payload?: { cwd?: string } };
    return first.type !== 'session_meta' || inside(first.payload?.cwd, root);
  } catch {
    return true;
  }
}

function codexCwd(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v) return undefined;
  if (v.startsWith('file://')) {
    try {
      return fileURLToPath(v);
    } catch {
      return undefined;
    }
  }
  return v;
}

/** The command line inside [shell, "-c" | "-lc" | "-Command", line], or the argv joined. */
export function commandLine(argv: string[]): string {
  const i = argv.findIndex((a) => /^(-l?c|-Command|\/c)$/i.test(a));
  if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1]!;
  return argv.join(' ');
}

/** True when a Droid session's first line (session_start) names a folder inside root. */
function droidSessionInside(file: string, root: string): boolean {
  let head: string;
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = readSync(fd, buf, 0, buf.length, 0);
      head = buf.subarray(0, n).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
  try {
    const first = JSON.parse(head.split('\n')[0]!) as { type?: string; cwd?: unknown };
    return first.type === 'session_start' && inside(first.cwd, root);
  } catch {
    return false;
  }
}

/** The Droid session files of this repository, newest or not. Reads the first line of each only. */
export function droidSessions(opts: Pick<ScanOptions, 'home' | 'root' | 'since'>): string[] {
  const base = join(opts.home, '.factory', 'sessions');
  return existsSync(base) ? jsonlFiles(base, 2, opts.since).filter((f) => droidSessionInside(f, opts.root)) : [];
}

/**
 * Droid writes ~/.factory/sessions/<folder>/<session>.jsonl (seen with Droid 1.44.1; Factory does
 * not document the format, so a line it does not read is left out). The first line names the folder,
 * an assistant message holds tool_use blocks, and a hook that exits 2 leaves a message with
 * hookToolCallId and hookResults. A call a hook blocked counts as blocked; every other call counts
 * as run, since the log does not say who was asked.
 */
export function scanDroid(opts: ScanOptions, scan: LogScan): void {
  for (const file of droidSessions(opts)) {
    const entries = lines(file, (l) => l.includes('"session_start"') || l.includes('"tool_use"') || l.includes('"hookToolCallId"'), opts.chunkBytes);
    const cwd = entries.find((e) => e.type === 'session_start')?.cwd as string;
    const id = String(entries.find((e) => e.type === 'session_start')?.id ?? file);
    const calls = new Map<string, { tool: string; input: Record<string, unknown>; time?: string }>();
    const blocked = new Set<string>();
    for (const e of entries) {
      const msg = e.message as { content?: unknown; hookToolCallId?: unknown; hookResults?: unknown; hookEventName?: unknown } | undefined;
      if (!msg) continue;
      if (typeof msg.hookToolCallId === 'string' && msg.hookEventName === 'PreToolUse' && Array.isArray(msg.hookResults)) {
        if (msg.hookResults.some((r) => (r as { exitCode?: unknown }).exitCode === 2)) blocked.add(msg.hookToolCallId);
      }
      if (typeof e.timestamp === 'string' && new Date(e.timestamp) < opts.since) continue;
      for (const c of Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : []) {
        if (c.type === 'tool_use' && typeof c.id === 'string' && typeof c.name === 'string') {
          calls.set(c.id, { tool: c.name, input: (c.input as Record<string, unknown>) ?? {}, ...(typeof e.timestamp === 'string' ? { time: e.timestamp } : {}) });
        }
      }
    }
    let counted = false;
    for (const [callId, call] of calls) {
      // The tool names policyascode reads, as hook/droid.ts maps them. Script is the program that made the calls, which are listed themselves.
      const tool = call.tool === 'Execute' ? 'Bash' : call.tool === 'Create' ? 'Write' : call.tool === 'Edit' ? 'Edit' : call.tool === 'FetchUrl' ? 'WebFetch' : call.tool;
      if (!counted) scan.sessions.droid = (scan.sessions.droid ?? 0) + 1;
      counted = true;
      scan.calls++;
      const outcome: Outcome = blocked.has(callId) ? 'blocked' : 'ran';
      if (outcome === 'ran' && !opts.all && !mayBeRisky(tool, call.input)) continue;
      for (const a of toActions(tool, call.input, cwd, opts.root)) {
        scan.actions.push({ agent: 'droid', session: id, call: scan.calls, ...(call.time ? { time: call.time } : {}), ...a, outcome, ...(outcome === 'blocked' ? { by: 'hook' } : {}) });
      }
    }
  }
}

export function scanLogs(opts: ScanOptions): LogScan {
  const scan: LogScan = { actions: [], sessions: {}, calls: 0 };
  scanClaudeCode(opts, scan);
  scanCodex(opts, scan);
  if (opts.droid) scanDroid(opts, scan);
  return scan;
}
