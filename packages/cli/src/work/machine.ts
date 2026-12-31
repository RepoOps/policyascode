import type { ClaimRecord } from './claims.js';
import { SESSION_PREFIX } from './claims.js';
import type { Proc, SessionFile } from './procs.js';
import { pauseOrder, type WorkerEntry } from './workers.js';

/**
 * One list of the assistant sessions, subagents and workers on this machine, whoever started them (PromptReports wp-201 42.1), from the
 * process table, the session claims and the pool's worker registry. Each process appears once: a session's CPU and memory are its own
 * and those of what it started, except another assistant, which is its own row. Only a worker the pool started has a pause order; a
 * session a person types in is never paused. Pure: every input is handed in.
 */

export type SessionKind = 'person' | 'worker' | 'subagent';
export type SessionState = 'running' | 'paused' | 'waiting to start';

export interface SessionRow {
  id: string;
  tool: string;
  kind: SessionKind;
  /** "repo: task", from the worker registry or the claim, or '' when neither says. */
  task: string;
  pid: number | null;
  /** Share of all cores. null when not measured. */
  cpuPercent: number | null;
  memoryMb: number;
  ageSeconds: number | null;
  /** 1 is paused first; "never" for a person's session and for a worker this pool did not start; "with <id>" for a subagent. */
  pauseOrder: number | 'never' | string;
  state: SessionState;
  /** The claim of the task or session, as a git style ref, or null. */
  claimRef: string | null;
  handoffFile: string | null;
  /** Why it has no pause order, in words. */
  note: string;
}

const tokens = (command: string): string[] => [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
const base = (path: string): string => (path.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd)$/, '');

/** The Claude desktop app itself is not a session; the Claude Code it starts is, and lives elsewhere. */
const DESKTOP_APP = /[\\/]windowsapps[\\/]claude_|anthropicclaude[\\/]|claude\.app[\\/]contents[\\/]macos[\\/]claude(\s|"|$)/i;

/** Subcommands of `droid` that are not a session: servers, one off reports and settings. */
const DROID_NOT_SESSIONS = ['daemon', 'search', 'rules', 'analytics', 'plugin', 'computer', 'acp'];

export interface Assistant { tool: 'claude' | 'codex' | 'cursor' | 'gemini' | 'droid'; headless: boolean; wrapper: boolean }

/** Whether a command line is an assistant session, and which. A hook, an MCP server or a helper of an app is not one. Pure. */
export function assistantOf(command: string): Assistant | null {
  const t = tokens(command);
  if (!t.length) return null;
  // Windows gives an unquoted path with spaces as it is, so the program is looked for up to its .exe
  const exePath = /^([^"]*?\.exe)(\s|$)/i.exec(command)?.[1] ?? t[0]!;
  const exe = base(exePath);
  let tool: Assistant['tool'] | null = null;
  let args = t.slice(1);
  let wrapper = false;
  if (exe === 'claude') tool = 'claude';
  else if (exe === 'codex') tool = 'codex';
  else if (exe === 'cursor-agent') tool = 'cursor';
  else if (exe === 'gemini') tool = 'gemini';
  else if (exe === 'droid') tool = 'droid';
  else if (exe === 'node' || exe === 'bun') {
    const i = t.findIndex((x, n) => n > 0 && !x.startsWith('-'));
    const script = (t[i] ?? '').replace(/\\/g, '/').toLowerCase();
    wrapper = true;
    args = t.slice(i + 1);
    if (/claude-code\/cli\.[mc]?js$|\/bin\/claude(\.js)?$/.test(script)) tool = 'claude';
    else if (/@openai\/codex\/|\/bin\/codex(\.js)?$/.test(script)) tool = 'codex';
    else if (/gemini-cli\/|\/bin\/gemini(\.js)?$/.test(script)) tool = 'gemini';
    else if (/cursor-agent/.test(script)) tool = 'cursor';
    else if (/node_modules\/(droid|@factory\/cli)\/|\/bin\/droid(\.js)?$/.test(script)) tool = 'droid';
  }
  if (!tool) return null;
  if (DESKTOP_APP.test(command)) return null;
  const first = args.find((a) => !a.startsWith('-'));
  if (args.some((a) => a.startsWith('--type=')) || ['mcp', 'mcp-server', 'doctor', 'update', 'hook'].includes(args[0] ?? '')) return null;
  if (tool === 'droid' && DROID_NOT_SESSIONS.includes(args[0] ?? '')) return null;
  // the Factory app and daemon drive `droid exec` over JSON-RPC for a person who types there, so that is not a headless run
  const driven = tool === 'droid' && args.includes('stream-jsonrpc');
  const headless = args.includes('-p') || args.includes('--print') || (!driven && (tool === 'codex' || tool === 'droid') && first === 'exec');
  return { tool, headless, wrapper };
}

export interface InventoryInput {
  procs: readonly (Proc & { cpuPercent?: number | null })[];
  claims: readonly { repo: string; claim: ClaimRecord }[];
  workers: readonly WorkerEntry[];
  sessionFiles: readonly SessionFile[];
  now: number;
}

export interface Inventory {
  sessions: SessionRow[];
  /** Live claims that no process could be matched to: a session on another machine, or one of the rows above that does not say which. */
  unmatchedClaims: { repo: string; ref: string; session: string; tasks: string[]; ageMinutes: number }[];
  totals: { sessions: number; running: number; paused: number; waiting: number; cpuPercent: number | null; memoryMb: number };
}

interface Found { proc: Proc & { cpuPercent?: number | null }; a: Assistant; pids: Set<number>; cpu: number | null; mem: number }

export function inventory(i: InventoryInput): Inventory {
  const byPid = new Map(i.procs.map((p) => [p.pid, p] as const));
  // a parent that started after its child is a reused pid, not the parent
  const parentOf = (p: Proc): Proc | undefined => {
    const q = byPid.get(p.ppid);
    if (!q || q.pid === p.pid) return undefined;
    return q.startedMs !== null && p.startedMs !== null && q.startedMs > p.startedMs ? undefined : q;
  };
  const chain = (p: Proc): Proc[] => {
    const out: Proc[] = [p];
    const seen = new Set([p.pid]);
    for (let q = parentOf(p); q && !seen.has(q.pid) && out.length < 64; q = parentOf(q)) {
      out.push(q);
      seen.add(q.pid);
    }
    return out;
  };

  const assistants = new Map<number, Found>();
  for (const p of i.procs) {
    const a = assistantOf(p.command);
    if (a) assistants.set(p.pid, { proc: p, a, pids: new Set([p.pid]), cpu: null, mem: 0 });
  }
  // a node program that only starts the native one of the same assistant is that session, not a second one
  for (const [pid, f] of [...assistants]) {
    const up = assistants.get(f.proc.ppid);
    if (up && up.a.wrapper && !f.a.wrapper && up.a.tool === f.a.tool) {
      up.a = { ...up.a, headless: up.a.headless || f.a.headless };
      up.pids.add(pid);
      assistants.delete(pid);
    }
  }
  const ownerOf = new Map<number, Found>();
  for (const f of assistants.values()) for (const pid of f.pids) ownerOf.set(pid, f);
  // every process counts once: for the nearest assistant at or above it
  for (const p of i.procs) {
    const owner = chain(p).map((q) => ownerOf.get(q.pid)).find(Boolean);
    if (!owner) continue;
    owner.mem += p.memoryMb;
    if (p.cpuPercent !== undefined && p.cpuPercent !== null) owner.cpu = Math.min(100, (owner.cpu ?? 0) + p.cpuPercent);
  }

  const running = i.workers.filter((w) => w.state === 'running');
  const workerOf = (f: Found): WorkerEntry | undefined => {
    for (const q of chain(f.proc)) {
      // an assistant above this one that is not the worker's own wrapper makes this a subagent of it
      if (q.pid !== f.proc.pid && ownerOf.has(q.pid) && ownerOf.get(q.pid) !== f) return undefined;
      const w = running.find((x) => x.pid === q.pid);
      if (w) return w;
    }
    return undefined;
  };

  const age = (ms: number | null | undefined) => (ms ? Math.max(0, Math.round((i.now - ms) / 1000)) : null);
  const used = new Set<ClaimRecord>();
  const claimFor = (pred: (c: ClaimRecord) => boolean) => i.claims.filter((c) => pred(c.claim)).map((c) => (used.add(c.claim), c));
  const taskText = (repo: string, tasks: readonly string[]) => (tasks.length ? `${repo ? `${repo}: ` : ''}${tasks.join(', ')}` : '');

  const order = pauseOrder(running);
  const placeOf = new Map(order.map((w, n) => [w.ref, n + 1] as const));

  interface Draft { row: Omit<SessionRow, 'id'>; found: Found | null; parent: Found | null; rank: number; started: number }
  const drafts: Draft[] = [];
  const taken = new Set<string>();
  for (const f of [...assistants.values()].sort((a, b) => (a.proc.startedMs ?? 0) - (b.proc.startedMs ?? 0) || a.proc.pid - b.proc.pid)) {
    const entry = workerOf(f);
    const worker = entry && !taken.has(entry.ref) ? entry : undefined;
    if (worker) taken.add(worker.ref);
    const file = i.sessionFiles.find((s) => f.pids.has(s.pid));
    const mine = claimFor((c) => {
      const id = c.meta?.session;
      if (worker && c.ref === worker.ref) return true;
      return Boolean(id && (id === file?.sessionId || f.proc.command.includes(id)));
    });
    const up = chain(f.proc).slice(1).map((q) => ownerOf.get(q.pid)).find((o) => o && o !== f) ?? null;
    const kind: SessionKind = worker ? 'worker' : up ? 'subagent' : f.a.headless && file?.kind !== 'interactive' ? 'worker' : 'person';
    const session = mine.find((c) => c.claim.ref.startsWith(SESSION_PREFIX));
    const meta = (session ?? mine[0])?.claim.meta;
    const repo = worker?.repo ?? meta?.repo ?? (file?.cwd ? file.cwd.split(/[\\/]/).pop()! : '');
    const tasks = worker ? [worker.ref] : [...new Set(mine.flatMap((c) => c.claim.meta?.tasks ?? []))];
    const claim = mine.find((c) => !c.claim.ref.startsWith(SESSION_PREFIX)) ?? session;
    drafts.push({
      found: f, parent: kind === 'subagent' ? up : null, rank: worker?.rank ?? 0, started: f.proc.startedMs ?? 0,
      row: {
        tool: f.a.tool, kind, task: taskText(repo, tasks), pid: f.proc.pid, cpuPercent: f.cpu === null ? null : Math.round(f.cpu * 10) / 10, memoryMb: f.mem, ageSeconds: age(f.proc.startedMs),
        pauseOrder: worker ? placeOf.get(worker.ref)! : 'never', state: 'running', claimRef: claim ? `refs/policyascode/claims/${claim.claim.ref.replace(/[^A-Za-z0-9._-]+/g, '_')}` : null, handoffFile: null,
        note: worker ? '' : kind === 'person' ? 'a person types in this session, so it is never stopped' : kind === 'worker' ? 'this pool did not start it, so it is never paused' : 'a subagent pauses with the session that started it',
      },
    });
  }
  // paused and waiting workers have no process
  for (const w of i.workers.filter((x) => x.state !== 'running')) {
    claimFor((c) => c.ref === w.ref);
    drafts.push({
      found: null, parent: null, rank: w.rank, started: Date.parse(w.startedAt) || 0,
      row: {
        tool: w.tool ?? 'claude', kind: 'worker', task: `${w.repo}: ${w.ref}`, pid: null, cpuPercent: 0, memoryMb: 0, ageSeconds: age(Date.parse(w.startedAt) || null),
        pauseOrder: 'never', state: w.state === 'paused' ? 'paused' : 'waiting to start', claimRef: null, handoffFile: w.paused?.handoffFile ?? null,
        note: w.state === 'paused' ? (w.paused?.why ?? 'paused') : 'starts when the load is under the low mark',
      },
    });
  }

  const ids = new Map<Draft, string>();
  const counter = { s: 0, w: 0, a: 0 };
  const persons = drafts.filter((d) => d.row.kind === 'person');
  const workers = drafts.filter((d) => d.row.kind === 'worker').sort((a, b) => (a.rank || Number.MAX_SAFE_INTEGER) - (b.rank || Number.MAX_SAFE_INTEGER) || a.started - b.started);
  const subs = drafts.filter((d) => d.row.kind === 'subagent');
  for (const d of persons) ids.set(d, `s${++counter.s}`);
  for (const d of workers) ids.set(d, `w${++counter.w}`);
  for (const d of subs) ids.set(d, `a${++counter.a}`);
  const idOfFound = (f: Found) => ids.get(drafts.find((d) => d.found === f)!)!;
  const sessions: SessionRow[] = [...persons, ...workers, ...subs].map((d) => ({ id: ids.get(d)!, ...d.row, ...(d.parent ? { pauseOrder: `with ${idOfFound(d.parent)}` } : {}) }));

  const unmatchedClaims = i.claims
    .filter((c) => !used.has(c.claim) && c.claim.ref.startsWith(SESSION_PREFIX))
    .map((c) => ({ repo: c.repo, ref: c.claim.ref, session: c.claim.meta?.session ?? c.claim.holder, tasks: c.claim.meta?.tasks ?? [], ageMinutes: c.claim.ageMinutes }));
  const live = sessions.filter((s) => s.state === 'running');
  return {
    sessions,
    unmatchedClaims,
    totals: {
      sessions: sessions.length, running: live.length, paused: sessions.filter((s) => s.state === 'paused').length, waiting: sessions.filter((s) => s.state === 'waiting to start').length,
      cpuPercent: live.some((s) => s.cpuPercent !== null) ? Math.round(Math.min(100, live.reduce((n, s) => n + (s.cpuPercent ?? 0), 0)) * 10) / 10 : null,
      memoryMb: live.reduce((n, s) => n + s.memoryMb, 0),
    },
  };
}

