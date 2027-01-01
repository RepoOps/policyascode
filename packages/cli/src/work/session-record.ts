import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import { readPlan, type PlanTask } from '../plan/tasks.js';
import { applyPrices } from '../route/adapter.js';
import { readModels, type PriceEntry } from '../route/models.js';
import { fileLeases } from './lease-store.js';
import { liveClaims, tasksNamed } from './claims.js';
import { appendRecord, readRecords, RECORD_PATH, SESSION_SCHEMA, type SessionRecord } from './record.js';
import type { SessionFacts } from './session-read.js';

// Turns what a session log says into a line of the factory record, when the person has turned recording on. Everything stays on this
// machine: no call here uses the network.

export interface RecordSettings {
  on: boolean;
  /** The repo whose openspec/factory/runs.jsonl takes the lines. */
  root: string;
  /** Record sessions of every repo, not only `root` and its worktrees. */
  allRepos: boolean;
  user?: string;
  organization?: string;
}

export const settingsPath = (home: string): string => join(home, '.policyascode', 'session-record.json');

export function readSettings(home: string): RecordSettings | null {
  try {
    const v = JSON.parse(readFileSync(settingsPath(home), 'utf8')) as Partial<RecordSettings>;
    if (typeof v.root !== 'string' || !v.root) return null;
    return { on: v.on === true, root: v.root, allRepos: v.allRepos === true, ...(typeof v.user === 'string' ? { user: v.user } : {}), ...(typeof v.organization === 'string' ? { organization: v.organization } : {}) };
  } catch {
    return null;
  }
}

export function writeSettings(home: string, s: RecordSettings): void {
  mkdirSync(dirname(settingsPath(home)), { recursive: true });
  writeFileSync(settingsPath(home), `${JSON.stringify(s, null, 2)}\n`);
}

const EVENTS = ['Stop', 'SubagentStop', 'SessionEnd'] as const;
const MARK = 'work record hook ';

/**
 * Adds or removes the record hooks in the user settings of one assistant, leaving every other hook as it was. Returns what happened;
 * a file that is not plain JSON is left alone. `command` null removes.
 */
export function setHooks(file: string, command: string | null, wrapped: boolean): 'changed' | 'unchanged' | 'unreadable' {
  let doc: Record<string, unknown> = {};
  let before = '';
  if (existsSync(file)) {
    before = readFileSync(file, 'utf8');
    try {
      doc = JSON.parse(before.replace(/^\uFEFF/, '')) as Record<string, unknown>;
    } catch {
      return 'unreadable';
    }
  } else if (command === null) return 'unchanged';
  const had = JSON.stringify(doc);
  const events = (wrapped ? (doc.hooks ?? {}) : doc) as Record<string, { hooks?: { command?: string }[] }[]>;
  for (const e of EVENTS) {
    const list = Array.isArray(events[e]) ? events[e] : [];
    // our entry holds our one hook, so dropping the entry drops nothing else
    const rest = list.flatMap((entry) => {
      const hooks = (entry.hooks ?? []).filter((h) => !h.command?.includes(MARK));
      return hooks.length === (entry.hooks ?? []).length ? [entry] : hooks.length ? [{ ...entry, hooks }] : [];
    });
    if (command !== null) rest.push({ hooks: [{ type: 'command', command, timeout: 30 } as { command: string }] });
    if (rest.length) events[e] = rest;
    else delete events[e];
  }
  if (wrapped) {
    if (Object.keys(events).length) doc.hooks = events;
    else delete doc.hooks;
  }
  if (JSON.stringify(doc) === had) return 'unchanged';
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(tmp, file);
  return 'changed';
}

const git = (cwd: string, args: string[]): string => {
  if (!cwd || !existsSync(cwd)) return '';
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 1 << 24 });
  return r.status === 0 ? r.stdout.trim() : '';
};

const same = (a: string): string => (process.platform === 'win32' ? resolve(a).toLowerCase() : resolve(a));

/** A worker the factory started already writes its own line. */
export const isWorkerFolder = (cwd: string): boolean => /[\\/]_policyascode-workers([\\/]|$)/.test(cwd);

/** What recording needs to know about the record's repo, read once for many sessions. */
export interface Recorder {
  settings: RecordSettings;
  file: string;
  user: string;
  refs: string[];
  /** Every task of the plan, ticked ones too: a past session may name a task that is done now. */
  plan: PlanTask[];
  /** The task ids a prompt names, for the session readers. */
  tasksIn: (prompt: string) => string[];
  prices: readonly PriceEntry[];
  common: string;
  folders: Map<string, { repo: string; mine: boolean }>;
}

export function openRecorder(settings: RecordSettings, policyFile = 'POLICY.md'): Recorder {
  const root = settings.root;
  let prices: readonly PriceEntry[] = [];
  try {
    prices = readModels(parsePolicy(readFileSync(join(root, policyFile), 'utf8'), policyFile).frontMatter)?.prices ?? [];
  } catch {
    prices = [];
  }
  const common = git(root, ['rev-parse', '--git-common-dir']);
  let user = settings.user || git(root, ['config', 'user.name']);
  try {
    user ||= userInfo().username;
  } catch {
    /* no user database entry */
  }
  const plan = readPlan(root);
  const asOpen = plan.map((t) => ({ ...t, done: false }));
  const tasksIn = (prompt: string) => tasksNamed(prompt, asOpen).map((t) => t.ref);
  return { settings, file: join(root, RECORD_PATH), user, refs: plan.map((t) => t.ref), plan, tasksIn, prices, common: common ? same(resolve(root, common)) : '', folders: new Map() };
}

function folderOf(rec: Recorder, cwd: string): { repo: string; mine: boolean } {
  let f = rec.folders.get(cwd);
  if (!f) {
    const c = git(cwd, ['rev-parse', '--git-common-dir']);
    const common = c ? resolve(cwd, c) : '';
    const under = same(cwd || '.').startsWith(same(rec.settings.root));
    f = { repo: common ? basename(dirname(common)) : basename(cwd), mine: common ? same(common) === rec.common : under };
    rec.folders.set(cwd, f);
  }
  return f;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The plan task refs a text names: the change id and the number, so "wp-1 2.3 and 2.4" gives both. Pure. */
export function refsIn(text: string, refs: readonly string[]): string[] {
  const t = text.toLowerCase();
  return refs.filter((ref) => {
    const i = ref.lastIndexOf(' ');
    const change = ref.slice(0, i).toLowerCase();
    const num = ref.slice(i + 1).toLowerCase();
    return t.includes(change) && t.includes(num) && new RegExp(`(^|[^a-z0-9])${escape(change)}([^a-z0-9]|$)`).test(t) && new RegExp(`(^|[^0-9.])${escape(num)}($|[^0-9.]|\\.(?![0-9]))`).test(t);
  });
}

/**
 * The tasks a session worked on: the ids its prompts name, its claims, its branch name, and the subjects of the commits made on that
 * branch while it ran. Only ids are kept. A session on main takes nothing from commits, since the commits there are everyone's. A
 * subagent whose own prompt names a task is on that task, so it does not also take the claims of its session.
 */
function tasksOf(rec: Recorder, f: SessionFacts): string[] {
  const out = new Set<string>((f.promptTasks ?? []).filter((t) => rec.refs.includes(t)));
  const common = f.agentId && out.size ? '' : git(f.cwd, ['rev-parse', '--git-common-dir']);
  if (common) {
    for (const c of liveClaims(fileLeases(join(resolve(f.cwd, common), 'policyascode', 'leases')), f.endedMs)) {
      // a task claim is held under the task's ref; a session claim lists the tasks it named
      if (c.meta?.session !== f.sessionId) continue;
      for (const t of [c.ref, ...c.meta.tasks]) if (rec.refs.includes(t)) out.add(t);
    }
  }
  if (f.branch && f.branch !== 'main' && f.branch !== 'master') {
    const log = git(f.cwd, ['log', '--format=%s', `--since=${new Date(f.startedMs).toISOString()}`, `--until=${new Date(f.endedMs + 60_000).toISOString()}`, f.branch, '--']);
    for (const r of refsIn(`${f.branch}\n${log}`.split('\n').join(' ; '), rec.refs)) out.add(r);
  }
  return [...out].sort();
}

/** The line for one session, or null when it is not recorded: a worker's, or another repo's without allRepos. */
export function sessionRecord(rec: Recorder, f: SessionFacts): SessionRecord | null {
  if (isWorkerFolder(f.cwd)) return null;
  const folder = folderOf(rec, f.cwd);
  if (!folder.mine && !rec.settings.allRepos) return null;
  let costUsd = f.costUsd;
  let costSource: SessionRecord['costSource'] = costUsd === null ? null : 'assistant';
  if (costUsd === null) {
    const priced = applyPrices({ model: f.model, effort: null, turns: null, tokens: f.tokens, costUsd: null, costEstimated: true }, rec.prices, new Date(f.startedMs).toISOString().slice(0, 10));
    if (priced.costUsd !== null) [costUsd, costSource] = [priced.costUsd, 'price'];
  }
  return {
    schema: SESSION_SCHEMA,
    runId: [f.assistant, f.sessionId, ...(f.agentId ? [f.agentId] : [])].join(':'),
    kind: f.isAgent ? 'agent' : 'interactive',
    assistant: f.assistant,
    user: rec.user,
    organization: rec.settings.organization || f.organization,
    sessionId: f.sessionId,
    parentSessionId: f.parentSessionId,
    agentId: f.agentId,
    agentType: f.agentType,
    model: f.model,
    tokens: f.tokens,
    turns: f.turns,
    startedAt: new Date(f.startedMs).toISOString(),
    endedAt: new Date(f.endedMs).toISOString(),
    durationMs: Math.max(0, f.endedMs - f.startedMs),
    repo: folder.repo,
    branch: f.branch,
    taskRefs: tasksOf(rec, f),
    pullRequests: f.pullRequests,
    result: f.pullRequests.length ? 'pull-request' : f.unfinished ? 'unfinished' : 'ended',
    costUsd,
    costSource,
    ...(f.factoryCredits === null ? {} : { factoryCredits: f.factoryCredits }),
  };
}

/**
 * Appends the lines that say something new. A later read of a session can know less than an earlier one (a claim released, a branch
 * deleted), so tasks and pull requests add up and a reported cost is kept.
 */
export function saveSessions(rec: Recorder, records: readonly SessionRecord[]): { added: number; updated: number; unchanged: number } {
  const have = new Map(readRecords(rec.file).sessions.map((s) => [s.runId, s]));
  const out = { added: 0, updated: 0, unchanged: 0 };
  for (const r of records) {
    const old = have.get(r.runId);
    let next = r;
    if (old) {
      const prs = new Map([...old.pullRequests, ...r.pullRequests].map((p) => [p.url || String(p.number), p]));
      const keepCost = old.costSource === 'assistant' && r.costSource !== 'assistant';
      next = {
        ...r,
        taskRefs: [...new Set([...old.taskRefs, ...r.taskRefs])].sort(),
        pullRequests: [...prs.values()],
        result: prs.size ? 'pull-request' : r.result,
        ...(keepCost ? { costUsd: old.costUsd, costSource: old.costSource } : {}),
      };
      // the stored line went through the reader, so both are compared in the reader's field order
      if (JSON.stringify(old, Object.keys(old).sort()) === JSON.stringify(next, Object.keys(next).sort())) {
        out.unchanged++;
        continue;
      }
      out.updated++;
    } else out.added++;
    // a subagent that names no task is part of its session's work
    if (next.agentId && !next.taskRefs.length) {
      const parent = have.get(`${next.assistant}:${next.sessionId}`);
      if (parent?.taskRefs.length) next = { ...next, taskRefs: parent.taskRefs };
    }
    appendRecord(rec.file, next);
    have.set(next.runId, next);
  }
  return out;
}

export interface SessionTotals {
  interactive: number;
  agents: number;
  /** Sessions and subagents that carry a plan task id. */
  withTask: number;
  tokens: number;
  /** Null when no session says. A session figure the assistant reported includes its subagents, so theirs are not added to it. */
  costUsd: number | null;
}

export function sessionTotals(sessions: readonly SessionRecord[]): SessionTotals {
  const covered = new Set(sessions.filter((s) => !s.agentId && s.costSource === 'assistant').map((s) => `${s.assistant}:${s.sessionId}`));
  const costs = sessions.filter((s) => s.costUsd !== null && !(s.agentId && covered.has(`${s.assistant}:${s.sessionId}`)));
  return {
    interactive: sessions.filter((s) => s.kind === 'interactive').length,
    agents: sessions.filter((s) => s.kind === 'agent').length,
    withTask: sessions.filter((s) => s.taskRefs.length > 0).length,
    tokens: sessions.reduce((a, s) => a + (s.tokens ? s.tokens.new + s.tokens.cached + s.tokens.cacheWritten + s.tokens.output : 0), 0),
    costUsd: costs.length ? costs.reduce((a, s) => a + s.costUsd!, 0) : null,
  };
}
