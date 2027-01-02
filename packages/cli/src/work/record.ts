import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The factory record: one JSON line for every worker run, appended to openspec/factory/runs.jsonl by `work` itself. It is a plain file in
// the repo, so a user with no other telemetry still has it. The measures in measures.ts are computed from these lines and from nothing else.

export const RECORD_SCHEMA = 'policyascode-factory-run/v1';
export const RECORD_VERSION = 1;
export const RECORD_PATH = join('openspec', 'factory', 'runs.jsonl');

export type RunOutcome = 'merged' | 'open' | 'stopped-at-budget' | 'failed' | 'abandoned';
export const OUTCOMES: readonly RunOutcome[] = ['merged', 'open', 'stopped-at-budget', 'failed', 'abandoned'];

export interface TokenCounts {
  /** Input tokens that were not read from the cache. */
  new: number;
  /** Input tokens read from the cache. */
  cached: number;
  /** Input tokens written to the cache. */
  cacheWritten: number;
  output: number;
}

export interface MachineUse {
  cores: number;
  memoryTotalMb: number;
  memoryUsedMb: number;
}

export interface PullRequestFacts {
  number: number;
  url: string;
  /** 'merged', 'open' or 'closed'. */
  state: 'merged' | 'open' | 'closed';
  createdAt?: string;
  mergedAt?: string | null;
  /** Names of the checks that failed on the first run of the checks, or null when that is not known. */
  failedChecksFirst: string[] | null;
  /** Reviews that asked for changes, so work done after review. */
  reworkRounds: number;
}

/** How the routing table chose the model for a run. */
export interface RouteNote {
  /** The task class, kind/size/risk/repo. */
  class: string;
  model: string | null;
  effort: string | null;
  provider: string;
  /** floor, route, default, or assistant (no model was chosen: the assistant used its own). */
  source: 'floor' | 'route' | 'default' | 'assistant' | 'learned' | 'explore';
}

/** Who did the work of a line: a worker the factory started, a person's interactive session, or an agent (a subagent or a headless run). */
export type RunKind = 'worker' | 'interactive' | 'agent';

export const SESSION_SCHEMA = 'policyascode-factory-session/v1';

export interface SessionPullRequest {
  number: number;
  url: string;
  /** owner/name, or '' when not known. */
  repo: string;
}

/**
 * One assistant session or subagent that a person turned recording on for (work/session-record.ts). It sits in the same file as the
 * worker runs under its own schema, and readRecords returns it apart, so no worker measure ever counts it. A version that does not know
 * the schema skips the line.
 */
export interface SessionRecord {
  schema: typeof SESSION_SCHEMA;
  /** assistant:session, or assistant:session:agent. A later line with the same id replaces an earlier one. */
  runId: string;
  kind: 'interactive' | 'agent';
  assistant: 'claude-code' | 'droid';
  user: string;
  organization: string | null;
  sessionId: string;
  parentSessionId: string | null;
  agentId: string | null;
  agentType: string | null;
  model: string | null;
  tokens: TokenCounts | null;
  /** Model responses. */
  turns: number | null;
  startedAt: string;
  endedAt: string;
  /** Wall clock from the first to the last line of the session, idle time included. */
  durationMs: number;
  repo: string;
  branch: string;
  taskRefs: string[];
  pullRequests: SessionPullRequest[];
  /** pull-request when one is linked, unfinished for a subagent the assistant says did not finish, else ended. Whether the work was good is not known. */
  result: 'pull-request' | 'ended' | 'unfinished';
  /** Dollars, or null. Never guessed. */
  costUsd: number | null;
  /** assistant: the assistant reported it (a session figure includes its subagents). price: a configured price times the tokens. */
  costSource: 'assistant' | 'price' | null;
  factoryCredits?: number;
}

export interface RunRecord {
  schema: typeof RECORD_SCHEMA;
  /** Left out of a line written before sessions were recorded: it is a worker run. */
  kind?: 'worker';
  /** One id per run. A later line with the same runId replaces an earlier one when the record is read, so a run can be updated by appending. */
  runId: string;
  taskRef: string;
  /** The outcome this task serves (a capability shipped, a switch on, a figure moved), when the task line names one. */
  outcomeRef: string | null;
  /** software, or knowledge for a doc, a decision record or a research note. null when the task names no outcome. */
  outcomeKind: 'software' | 'knowledge' | null;
  /** The task's place in the do-these-first list when the run started (1 is first), or null when not known. */
  rankAtStart: number | null;
  /** Higher ranked tasks the dispatcher went past to take this one, with the reason for each. */
  passedOver: { ref: string; rank: number; reason: string }[];
  /** Why the dispatcher chose this task: its place in the list, what it clears, what the measures said about the cost of the repo, and the open ways to raise output. Left out of a line from before the dispatcher used the record. */
  whyChosen?: string;
  repo: string;
  branch: string;
  pullRequest: { number: number; url: string } | null;
  startedAt: string;
  endedAt: string;
  outcome: RunOutcome;
  /** The checks that failed first on the pull request, [] when none did, null when not known. */
  checksFailedFirst: string[] | null;
  /** Reviews that asked for changes before the pull request merged, or null when not known. */
  reworkRounds: number | null;
  /** Milliseconds a task waited, by cause, when the run knows it. null means not measured for this run. */
  waitMs: { cap: number | null; review: number | null; redMain: number | null };
  model: string | null;
  effort: string | null;
  turns: number | null;
  /** Model calls. The assistant reports turns, so this is the same number until a finer count exists. */
  modelCalls: number | null;
  tokens: TokenCounts | null;
  /** Dollars, as the assistant reported them. null when it reported none. */
  costUsd: number | null;
  /** Factory credits, as Droid reported them. Left out for any other assistant. */
  factoryCredits?: number;
  vendor: string;
  /** True when the assistant reported no cost, so costUsd is not a reading. */
  costEstimated: boolean;
  machine: MachineUse | null;
  /** Protected files the worker changed (POLICY.md, a hook file, the lease folder), put back after the run. Left out when there were none. */
  guardrailViolations?: string[];
  /** The adapter that ran the assistant, or null for a line written before adapters. */
  adapter: string | null;
  /** The routing choice for the run, or null when none was recorded. */
  route: RouteNote | null;
  /** The phases the task ran in (plan, execute, verify), each with its model and cost. Left out for a run of one session. */
  phases?: { phase: string; model: string | null; effort: string | null; sessions: number; costUsd: number | null; turns: number | null }[];
  /** Fresh sessions started after a context limit was passed. Left out when there were none. */
  restarts?: number;
  /** Times the worker was paused for machine load and resumed. Left out when there were none. */
  pauses?: number;
  /** The context measures of the last execute session. Left out when no stream was read. */
  context?: { turns: number; peakContextTokens: number; cacheHitRate: number | null; floorTokens: number | null; costPerTurn: number | null; unusedShare: number | null; repeatedReads: number };
  /** True when the task was too large for the sessions it got and was left for a person to split. */
  needsSplit?: boolean;
  /** True when the worker started with the lean flags. */
  lean?: boolean;
  /** The run in another service that did the work, such as a Warp factory. Left out for a worker this machine ran. */
  outside?: { system: string; runId: string; url: string | null; state: string; totalTokens: number | null; runs: number };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export interface UsageFacts {
  model: string | null;
  effort: string | null;
  turns: number | null;
  tokens: TokenCounts | null;
  costUsd: number | null;
  costEstimated: boolean;
  /** Factory credits, when the assistant reports them. */
  factoryCredits?: number;
}

/**
 * Reads what `claude -p --output-format json` printed. The output is one JSON object (a `result` message); stderr may share the log, so
 * the last line that parses as a result object is used. A missing field stays null, and a run with no cost field is marked estimated.
 */
export function parseClaudeOutput(text: string): UsageFacts {
  const empty: UsageFacts = { model: null, effort: null, turns: null, tokens: null, costUsd: null, costEstimated: true };
  const candidates = [text.trim(), ...text.split('\n').map((l) => l.trim()).filter(Boolean).reverse()];
  for (const c of candidates) {
    let v: unknown;
    try {
      v = JSON.parse(c);
    } catch {
      continue;
    }
    // stream-json style output is a list of messages: take the result one
    const obj = Array.isArray(v) ? [...v].reverse().find((m) => m && typeof m === 'object' && (m as { type?: unknown }).type === 'result') : v;
    if (!obj || typeof obj !== 'object') continue;
    const r = obj as Record<string, unknown>;
    if (r.type !== undefined && r.type !== 'result') continue;
    if (r.usage === undefined && r.total_cost_usd === undefined && r.num_turns === undefined && r.modelUsage === undefined) continue;
    const u = (r.usage && typeof r.usage === 'object' ? r.usage : {}) as Record<string, unknown>;
    // Droid reports what its subagents used beside its own, not inside it
    const child = (r.child_usage && typeof r.child_usage === 'object' ? r.child_usage : {}) as Record<string, unknown>;
    const both = (k: string) => (num(u[k]) ?? 0) + (num(child[k]) ?? 0);
    const hasTokens = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'].some((k) => num(u[k]) !== null);
    const byModel = (u.by_model && typeof u.by_model === 'object' ? u.by_model : {}) as Record<string, { factory_credits?: unknown }>;
    const droidModel = Object.keys(byModel).sort((a, b) => (num(byModel[b]?.factory_credits) ?? 0) - (num(byModel[a]?.factory_credits) ?? 0))[0];
    const mu = (r.modelUsage && typeof r.modelUsage === 'object' ? r.modelUsage : {}) as Record<string, { costUSD?: unknown }>;
    // the model that cost the most is the worker's model; the others are helpers such as a small model for tool summaries
    const model = Object.keys(mu).sort((a, b) => (num(mu[b]?.costUSD) ?? 0) - (num(mu[a]?.costUSD) ?? 0))[0] ?? droidModel ?? str(r.model);
    const cost = num(r.total_cost_usd) ?? num(r.cost_usd);
    return {
      model: model ?? null,
      effort: str(r.effort),
      turns: num(r.num_turns),
      tokens: hasTokens ? { new: both('input_tokens'), cached: both('cache_read_input_tokens'), cacheWritten: both('cache_creation_input_tokens'), output: both('output_tokens') } : null,
      costUsd: cost,
      costEstimated: cost === null,
      ...(num(u.factory_credits) === null ? {} : { factoryCredits: both('factory_credits') }),
    };
  }
  return empty;
}

/** Appends one line. The line is written in one call to a file opened for append, so two workers finishing together do not mix their lines. A torn last line is closed first. */
export function appendRecord(file: string, rec: RunRecord | SessionRecord): void {
  mkdirSync(dirname(file), { recursive: true });
  let prefix = '';
  if (existsSync(file)) {
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      if (size > 0) {
        const b = Buffer.alloc(1);
        readSync(fd, b, 0, 1, size - 1);
        if (b[0] !== 0x0a) prefix = '\n';
      }
    } finally {
      closeSync(fd);
    }
  }
  appendFileSync(file, `${prefix}${JSON.stringify(rec)}\n`, { encoding: 'utf8', flag: 'a' });
}

export interface ReadResult {
  /** Worker runs only. Every worker measure reads these. */
  records: RunRecord[];
  /** Interactive sessions and their agents, kept apart. */
  sessions: SessionRecord[];
  /** Lines that were not read: blank lines are not counted, a line that is not JSON, not a run record or from a newer schema is. */
  skipped: number;
}

/** Reads the record, one line at a time, and keeps going past a bad line. Where two lines share a runId the later one wins. */
export function readRecords(file: string): ReadResult {
  if (!existsSync(file)) return { records: [], sessions: [], skipped: 0 };
  const byId = new Map<string, RunRecord>();
  const sessions = new Map<string, SessionRecord>();
  let skipped = 0;
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    const session = coerceSession(v);
    if (session) {
      sessions.set(session.runId, session);
      continue;
    }
    const rec = coerceRun(v);
    if (!rec) {
      skipped++;
      continue;
    }
    byId.set(rec.runId, rec);
  }
  return { records: [...byId.values()], sessions: [...sessions.values()], skipped };
}

/** A session line of this schema version, or null. */
export function coerceSession(v: unknown): SessionRecord | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (r.schema !== SESSION_SCHEMA) return null;
  const runId = str(r.runId);
  const sessionId = str(r.sessionId);
  const startedAt = str(r.startedAt);
  const endedAt = str(r.endedAt);
  if (!runId || !sessionId || !startedAt || !endedAt || Number.isNaN(Date.parse(startedAt)) || Number.isNaN(Date.parse(endedAt))) return null;
  const t = r.tokens && typeof r.tokens === 'object' ? (r.tokens as Record<string, unknown>) : null;
  return {
    schema: SESSION_SCHEMA,
    runId,
    kind: r.kind === 'agent' ? 'agent' : 'interactive',
    assistant: r.assistant === 'droid' ? 'droid' : 'claude-code',
    user: str(r.user) ?? '',
    organization: str(r.organization),
    sessionId,
    parentSessionId: str(r.parentSessionId),
    agentId: str(r.agentId),
    agentType: str(r.agentType),
    model: str(r.model),
    tokens: t ? { new: num(t.new) ?? 0, cached: num(t.cached) ?? 0, cacheWritten: num(t.cacheWritten) ?? 0, output: num(t.output) ?? 0 } : null,
    turns: num(r.turns),
    startedAt,
    endedAt,
    durationMs: num(r.durationMs) ?? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)),
    repo: str(r.repo) ?? '',
    branch: str(r.branch) ?? '',
    taskRefs: Array.isArray(r.taskRefs) ? r.taskRefs.filter((x): x is string => typeof x === 'string') : [],
    pullRequests: Array.isArray(r.pullRequests)
      ? r.pullRequests.flatMap((p: unknown) => {
          const q = p && typeof p === 'object' ? (p as Record<string, unknown>) : null;
          return q && num(q.number) !== null ? [{ number: q.number as number, url: str(q.url) ?? '', repo: str(q.repo) ?? '' }] : [];
        })
      : [],
    result: r.result === 'pull-request' || r.result === 'unfinished' ? r.result : 'ended',
    costUsd: num(r.costUsd),
    costSource: r.costSource === 'assistant' || r.costSource === 'price' ? r.costSource : null,
    ...(num(r.factoryCredits) === null ? {} : { factoryCredits: num(r.factoryCredits)! }),
  };
}

/** Accepts a line of this schema version or an earlier one, and fills fields an earlier version did not have. Anything else is null. */
export function coerceRun(v: unknown): RunRecord | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const m = typeof r.schema === 'string' ? /^policyascode-factory-run\/v(\d+)$/.exec(r.schema) : null;
  if (!m || Number(m[1]) > RECORD_VERSION) return null;
  const outcome = OUTCOMES.find((o) => o === r.outcome);
  const startedAt = str(r.startedAt);
  const endedAt = str(r.endedAt);
  const taskRef = str(r.taskRef);
  if (!outcome || !startedAt || !endedAt || !taskRef || Number.isNaN(Date.parse(startedAt)) || Number.isNaN(Date.parse(endedAt))) return null;
  const w = (r.waitMs && typeof r.waitMs === 'object' ? r.waitMs : {}) as Record<string, unknown>;
  const pr = r.pullRequest && typeof r.pullRequest === 'object' ? (r.pullRequest as Record<string, unknown>) : null;
  const t = r.tokens && typeof r.tokens === 'object' ? (r.tokens as Record<string, unknown>) : null;
  const mach = r.machine && typeof r.machine === 'object' ? (r.machine as Record<string, unknown>) : null;
  return {
    schema: RECORD_SCHEMA,
    ...(r.kind === 'worker' ? { kind: 'worker' as const } : {}),
    runId: str(r.runId) ?? `${taskRef}@${startedAt}`,
    taskRef,
    outcomeRef: str(r.outcomeRef),
    outcomeKind: r.outcomeKind === 'knowledge' ? 'knowledge' : str(r.outcomeRef) ? 'software' : null,
    rankAtStart: num(r.rankAtStart),
    passedOver: Array.isArray(r.passedOver)
      ? r.passedOver.flatMap((p: unknown) => {
          const q = p && typeof p === 'object' ? (p as Record<string, unknown>) : null;
          return q && str(q.ref) && str(q.reason) ? [{ ref: str(q.ref)!, rank: num(q.rank) ?? 0, reason: str(q.reason)! }] : [];
        })
      : [],
    repo: str(r.repo) ?? '',
    branch: str(r.branch) ?? '',
    pullRequest: pr && num(pr.number) !== null ? { number: pr.number as number, url: str(pr.url) ?? '' } : null,
    startedAt,
    endedAt,
    outcome,
    checksFailedFirst: Array.isArray(r.checksFailedFirst) ? r.checksFailedFirst.filter((x): x is string => typeof x === 'string') : null,
    reworkRounds: num(r.reworkRounds),
    waitMs: { cap: num(w.cap), review: num(w.review), redMain: num(w.redMain) },
    model: str(r.model),
    effort: str(r.effort),
    turns: num(r.turns),
    modelCalls: num(r.modelCalls),
    tokens: t ? { new: num(t.new) ?? 0, cached: num(t.cached) ?? 0, cacheWritten: num(t.cacheWritten) ?? 0, output: num(t.output) ?? 0 } : null,
    costUsd: num(r.costUsd),
    ...(num(r.factoryCredits) === null ? {} : { factoryCredits: num(r.factoryCredits)! }),
    vendor: str(r.vendor) ?? 'unknown',
    costEstimated: r.costEstimated === true || num(r.costUsd) === null,
    machine: mach ? { cores: num(mach.cores) ?? 0, memoryTotalMb: num(mach.memoryTotalMb) ?? 0, memoryUsedMb: num(mach.memoryUsedMb) ?? 0 } : null,
    ...(str(r.whyChosen) ? { whyChosen: str(r.whyChosen)! } : {}),
    ...(Array.isArray(r.guardrailViolations) && r.guardrailViolations.length ? { guardrailViolations: r.guardrailViolations.filter((x): x is string => typeof x === 'string') } : {}),
    adapter: str(r.adapter),
    route: coerceRoute(r.route),
    ...(Array.isArray(r.phases) ? { phases: r.phases.flatMap((p: unknown) => (p && typeof p === 'object' && str((p as Record<string, unknown>).phase) ? [{ phase: str((p as Record<string, unknown>).phase)!, model: str((p as Record<string, unknown>).model), effort: str((p as Record<string, unknown>).effort), sessions: num((p as Record<string, unknown>).sessions) ?? 0, costUsd: num((p as Record<string, unknown>).costUsd), turns: num((p as Record<string, unknown>).turns) }] : [])) } : {}),
    ...(num(r.restarts) ? { restarts: num(r.restarts)! } : {}),
    ...(num(r.pauses) ? { pauses: num(r.pauses)! } : {}),
    ...(r.context && typeof r.context === 'object' ? { context: r.context as NonNullable<RunRecord['context']> } : {}),
    ...(r.needsSplit === true ? { needsSplit: true } : {}),
    ...(r.lean === true ? { lean: true } : {}),
    ...coerceOutside(r.outside),
  };
}

function coerceOutside(v: unknown): Pick<RunRecord, 'outside'> {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  const system = str(o?.system);
  const runId = str(o?.runId);
  return o && system && runId ? { outside: { system, runId, url: str(o.url), state: str(o.state) ?? '', totalTokens: num(o.totalTokens), runs: num(o.runs) ?? 1 } } : {};
}

const SOURCES = ['floor', 'route', 'default', 'assistant', 'learned', 'explore'] as const;
function coerceRoute(v: unknown): RouteNote | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const cls = str(r.class);
  const source = SOURCES.find((s) => s === r.source);
  if (!cls || !source) return null;
  return { class: cls, model: str(r.model), effort: str(r.effort), provider: str(r.provider) ?? 'unknown', source };
}

export interface RunFacts {
  runId: string;
  taskRef: string;
  outcomeRef?: string | null;
  outcomeKind?: 'software' | 'knowledge' | null;
  rankAtStart?: number | null;
  passedOver?: { ref: string; rank: number; reason: string }[];
  whyChosen?: string | undefined;
  repo: string;
  branch: string;
  startedMs: number;
  endedMs: number;
  /** What the run itself did. */
  ran: 'finished' | 'stopped-at-budget' | 'failed-to-start';
  exitCode: number | null;
  timedOut: boolean;
  pr: PullRequestFacts | null;
  usage: UsageFacts;
  vendor: string;
  machine: MachineUse | null;
  /** Protected files the run changed, so it ends failed. */
  violations?: string[];
  adapter?: string | null;
  route?: RouteNote | null;
  phases?: RunRecord['phases'];
  restarts?: number;
  pauses?: number;
  context?: RunRecord['context'];
  needsSplit?: boolean;
  lean?: boolean;
}

/** Turns what a run did into the one line it writes. A finished run with a merged pull request is merged, with an open one is open, with none is abandoned; a non zero exit is failed. */
export function buildRecord(f: RunFacts): RunRecord {
  let outcome: RunOutcome;
  if (f.violations?.length) outcome = 'failed';
  else if (f.ran === 'stopped-at-budget' || f.timedOut) outcome = 'stopped-at-budget';
  else if (f.ran === 'failed-to-start' || f.exitCode !== 0) outcome = 'failed';
  else if (!f.pr || f.pr.state === 'closed') outcome = 'abandoned';
  else outcome = f.pr.state === 'merged' ? 'merged' : 'open';
  const reviewWait = f.pr?.createdAt && f.pr.mergedAt ? Date.parse(f.pr.mergedAt) - Date.parse(f.pr.createdAt) : null;
  return {
    schema: RECORD_SCHEMA,
    kind: 'worker',
    runId: f.runId,
    taskRef: f.taskRef,
    outcomeRef: f.outcomeRef ?? null,
    outcomeKind: f.outcomeRef ? (f.outcomeKind ?? 'software') : null,
    rankAtStart: f.rankAtStart ?? null,
    passedOver: f.passedOver ?? [],
    ...(f.whyChosen ? { whyChosen: f.whyChosen } : {}),
    repo: f.repo,
    branch: f.branch,
    pullRequest: f.pr ? { number: f.pr.number, url: f.pr.url } : null,
    startedAt: new Date(f.startedMs).toISOString(),
    endedAt: new Date(f.endedMs).toISOString(),
    outcome,
    checksFailedFirst: f.pr ? f.pr.failedChecksFirst : null,
    reworkRounds: f.pr ? f.pr.reworkRounds : null,
    waitMs: { cap: null, review: reviewWait !== null && Number.isFinite(reviewWait) && reviewWait >= 0 ? reviewWait : null, redMain: null },
    model: f.usage.model,
    effort: f.usage.effort,
    turns: f.usage.turns,
    modelCalls: f.usage.turns,
    tokens: f.usage.tokens,
    costUsd: f.usage.costUsd,
    ...(f.usage.factoryCredits === undefined ? {} : { factoryCredits: f.usage.factoryCredits }),
    vendor: f.vendor,
    costEstimated: f.usage.costEstimated,
    machine: f.machine,
    ...(f.violations?.length ? { guardrailViolations: [...f.violations] } : {}),
    adapter: f.adapter ?? null,
    route: f.route ?? null,
    ...(f.phases?.length ? { phases: f.phases } : {}),
    ...(f.restarts ? { restarts: f.restarts } : {}),
    ...(f.pauses ? { pauses: f.pauses } : {}),
    ...(f.context ? { context: f.context } : {}),
    ...(f.needsSplit ? { needsSplit: true } : {}),
    ...(f.lean ? { lean: true } : {}),
  };
}
