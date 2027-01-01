import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { SessionPullRequest, TokenCounts } from './record.js';

// Reads the figures of one assistant session from its own log. Only the fields named here are taken: ids, times, the model, token
// counts, the reported cost, the folder, the branch and linked pull requests. No message text, prompt, tool input or output is kept.
//
// Claude Code: ~/.claude/projects/<folder>/<session>.jsonl, with each subagent in <session>/subagents/agent-<id>.jsonl (with a
// .meta.json). The hooks reference gives the paths and does not document the lines; they were read from Claude Code 2.1.321 to 2.1.358.
// Droid: <session>.jsonl with <session>.settings.json beside it (seen with Droid 1.44.1; Factory does not document the format).
// A line that does not read is left out.

export interface SessionFacts {
  assistant: 'claude-code' | 'droid';
  sessionId: string;
  parentSessionId: string | null;
  agentId: string | null;
  agentType: string | null;
  /** True for a subagent, or a run with no person at the keyboard. */
  isAgent: boolean;
  organization: string | null;
  cwd: string;
  branch: string;
  model: string | null;
  tokens: TokenCounts | null;
  turns: number | null;
  startedMs: number;
  endedMs: number;
  pullRequests: SessionPullRequest[];
  unfinished: boolean;
  /** Dollars the assistant reported for the whole session, or null. */
  costUsd: number | null;
  factoryCredits: number | null;
  /** The plan task ids the prompts of this session or subagent name, as `ReadOptions.tasksIn` finds them. Only ids, never the text. */
  promptTasks?: string[];
}

export interface ReadOptions {
  /** Called with the text of each prompt; returns the task ids in it. The text is not kept. Left out, prompts are not read at all. */
  tasksIn?: (prompt: string) => readonly string[];
}

/** The text of a prompt as typed or as handed to a subagent. Empty for a tool result and for what the assistant itself adds. */
function promptText(content: unknown): string {
  const raw = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (obj(b).type === 'text' ? str(obj(b).text) : '')).join('\n') : '';
  const t = raw.replace(/<system-reminder\b[\s\S]*?<\/system-reminder\b[^>]*>/g, '').trim();
  // commands, notifications and other wrappers start with a tag
  return t.startsWith('<') ? '' : t;
}

type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === 'object' ? (v as Row) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Calls `each` for every line that parses, reading in pieces so a large log does not have to fit in one string. */
function eachRow(file: string, each: (row: Row) => void): void {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    const take = (line: string) => {
      if (!line.trim()) return;
      try {
        each(obj(JSON.parse(line)));
      } catch {
        /* a torn or foreign line */
      }
    };
    for (let got = readSync(fd, buf, 0, buf.length, null); got > 0; got = readSync(fd, buf, 0, buf.length, null)) {
      const parts = (rest + decoder.write(buf.subarray(0, got))).split('\n');
      rest = parts.pop() ?? '';
      parts.forEach(take);
    }
    take(rest + decoder.end());
  } finally {
    closeSync(fd);
  }
}

class Span {
  from = Infinity;
  to = -Infinity;
  see(v: unknown): void {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isNaN(t)) {
      this.from = Math.min(this.from, t);
      this.to = Math.max(this.to, t);
    }
  }
}

/** The subagent logs of a Claude Code session log, at any depth under <session>/subagents. */
export function claudeSubagentFiles(sessionFile: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 3) walk(join(dir, e.name), depth + 1);
      else if (e.isFile() && /^agent-.+\.jsonl$/.test(e.name)) out.push(join(dir, e.name));
    }
  };
  const base = join(sessionFile.replace(/\.jsonl$/, ''), 'subagents');
  if (existsSync(base)) walk(base, 0);
  return out;
}

/** One Claude Code log, a session or a subagent. Null when it holds no model response, so there is nothing to record. */
export function readClaudeSession(file: string, o: ReadOptions = {}): SessionFacts | null {
  const agentFile = /^agent-(.+)\.jsonl$/.exec(basename(file));
  // a session log that has subagent files also repeats nothing of theirs; an older one holds them inline, and they are then its own
  const hasAgents = !agentFile && claudeSubagentFiles(file).length > 0;
  const span = new Span();
  // one response is written as several lines with the same id and usage, so usage is kept once per id
  const usage = new Map<string, { model: string; t: TokenCounts }>();
  const prs = new Map<string, SessionPullRequest>();
  const named = new Set<string>();
  let sessionId = '';
  let cwd = '';
  let branch = '';
  let entry = '';
  let organization = '';
  let cost: number | null = null;
  eachRow(file, (r) => {
    span.see(r.timestamp);
    sessionId ||= str(r.sessionId);
    cwd ||= str(r.cwd);
    entry ||= str(r.entrypoint);
    // the last branch seen: a session often starts on main and then makes its own
    if (str(r.gitBranch) && str(r.gitBranch) !== 'HEAD') branch = str(r.gitBranch);
    if (o.tasksIn && r.type === 'user' && r.isMeta !== true && r.isCompactSummary !== true && !(hasAgents && r.isSidechain === true)) {
      const t = promptText(obj(r.message).content);
      if (t) for (const ref of o.tasksIn(t)) named.add(ref);
    }
    if (r.type === 'session-owner') organization = str(r.organizationUuid) || organization;
    else if (r.type === 'pr-link' && typeof r.prNumber === 'number') {
      prs.set(str(r.prUrl) || String(r.prNumber), { number: r.prNumber, url: str(r.prUrl), repo: str(r.prRepository) });
    } else if (r.type === 'cost-state') {
      // cumulative for the session, subagents included: the last line stands
      cost = r.hasUnknownModelCost === true || typeof r.totalCostUSD !== 'number' ? null : r.totalCostUSD;
    } else if (r.type === 'assistant' && !(hasAgents && r.isSidechain === true)) {
      const m = obj(r.message);
      const u = obj(m.usage);
      const model = str(m.model);
      if (!model || model === '<synthetic>' || !m.usage) return;
      const id = str(m.id) || str(r.requestId) || str(r.uuid);
      const was = usage.get(id)?.t;
      const most = (k: keyof TokenCounts, v: number) => Math.max(was?.[k] ?? 0, v);
      usage.set(id, { model, t: { new: most('new', n(u.input_tokens)), cached: most('cached', n(u.cache_read_input_tokens)), cacheWritten: most('cacheWritten', n(u.cache_creation_input_tokens)), output: most('output', n(u.output_tokens)) } });
    }
  });
  if (!usage.size || !Number.isFinite(span.from)) return null;
  const tokens: TokenCounts = { new: 0, cached: 0, cacheWritten: 0, output: 0 };
  const byModel = new Map<string, number>();
  for (const { model, t } of usage.values()) {
    for (const k of Object.keys(tokens) as (keyof TokenCounts)[]) tokens[k] += t[k];
    byModel.set(model, (byModel.get(model) ?? 0) + t.output);
  }
  let agentId: string | null = null;
  let parentAgent = '';
  let agentType = '';
  let unfinished = false;
  if (agentFile) {
    agentId = agentFile[1]!;
    // the folder above subagents/ is the session
    let dir = dirname(file);
    while (basename(dir) !== 'subagents' && dirname(dir) !== dir) dir = dirname(dir);
    sessionId ||= basename(dirname(dir));
    try {
      const meta = obj(JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')));
      agentType = str(meta.agentType);
      parentAgent = str(meta.parentAgentId);
      unfinished = meta.finished === false;
    } catch {
      /* an older subagent has no meta file */
    }
  }
  sessionId ||= basename(file, '.jsonl');
  return {
    assistant: 'claude-code', sessionId, agentId,
    parentSessionId: agentFile ? (parentAgent ? `${sessionId}:${parentAgent}` : sessionId) : null,
    agentType: agentType || null, isAgent: Boolean(agentFile) || entry.startsWith('sdk'),
    organization: organization || null, cwd, branch,
    model: [...byModel.entries()].sort((a, b) => b[1] - a[1])[0]![0],
    tokens, turns: usage.size, startedMs: span.from, endedMs: span.to, pullRequests: [...prs.values()], unfinished,
    costUsd: agentFile ? null : cost, factoryCredits: null, promptTasks: [...named],
  };
}

/** One Droid session. Its settings file holds the model and the session's own token counts (children are counted in their own files). */
export function readDroidSession(file: string, o: ReadOptions = {}): SessionFacts | null {
  const span = new Span();
  let sessionId = '';
  let cwd = '';
  let organization = '';
  let calling = '';
  let turns = 0;
  const named = new Set<string>();
  eachRow(file, (r) => {
    span.see(r.timestamp);
    if (r.type === 'session_start') {
      sessionId = str(r.id);
      cwd = str(r.cwd);
      organization = str(r.organizationId);
      calling = str(r.callingSessionId);
    } else if (r.type === 'message' && obj(r.message).role === 'assistant') turns++;
    else if (o.tasksIn && r.type === 'message' && obj(r.message).role === 'user') {
      const t = promptText(obj(r.message).content);
      if (t) for (const ref of o.tasksIn(t)) named.add(ref);
    }
  });
  if (!sessionId || !Number.isFinite(span.from)) return null;
  let settings: Row = {};
  try {
    settings = obj(JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.settings.json'), 'utf8')));
  } catch {
    /* no settings file: no model and no tokens */
  }
  const u = settings.tokenUsage ? obj(settings.tokenUsage) : null;
  if (!turns && !u) return null;
  return {
    assistant: 'droid', sessionId, agentId: null, parentSessionId: calling || null, agentType: null, isAgent: Boolean(calling),
    organization: organization || str(settings.organizationId) || null, cwd, branch: '',
    model: str(settings.model) || null,
    tokens: u ? { new: n(u.inputTokens), cached: n(u.cacheReadTokens), cacheWritten: n(u.cacheCreationTokens), output: n(u.outputTokens) } : null,
    turns: turns || null, startedMs: span.from, endedMs: span.to, pullRequests: [], unfinished: false, costUsd: null,
    factoryCredits: u && typeof u.factoryCredits === 'number' ? u.factoryCredits : null, promptTasks: [...named],
  };
}

/** The session logs under a home folder that changed on or after `sinceMs`: Claude Code sessions with their subagents, and Droid's. */
export function sessionLogs(home: string, sinceMs: number): { file: string; assistant: 'claude-code' | 'droid' }[] {
  const out: { file: string; assistant: 'claude-code' | 'droid' }[] = [];
  const changed = (f: string) => statSync(f).mtimeMs >= sinceMs;
  for (const [base, assistant] of [[join(home, '.claude', 'projects'), 'claude-code'], [join(home, '.factory', 'sessions'), 'droid']] as const) {
    if (!existsSync(base)) continue;
    for (const folder of readdirSync(base, { withFileTypes: true })) {
      const dir = join(base, folder.name);
      const files = folder.isDirectory() ? readdirSync(dir).map((f) => join(dir, f)) : [dir];
      for (const file of files) {
        if (!file.endsWith('.jsonl') || !statSync(file).isFile()) continue;
        if (changed(file)) out.push({ file, assistant });
        if (assistant === 'claude-code') for (const a of claudeSubagentFiles(file)) if (changed(a)) out.push({ file: a, assistant });
      }
    }
  }
  return out;
}
