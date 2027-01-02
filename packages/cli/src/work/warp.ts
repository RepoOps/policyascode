import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildRecord, type PullRequestFacts, type RunRecord } from './record.js';

// A plan task sent to a Warp factory, and what its run did, for the factory record (PromptReports wp-201 44.109). The calls are the ones
// Warp documents in https://docs.warp.dev/openapi.json (read 2027-01-02). The key is the person's own WARP_API_KEY: it is read from the
// environment, sent to one fixed host, and never stored or printed. Nothing here has been run against a live Warp account.

export const WARP_API = 'https://app.warp.dev/api/v1';
export const WARP_KEY = 'WARP_API_KEY';
const TIMEOUT_MS = 30_000;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

export const isWarpId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const link = (v: unknown): string | null => (typeof v === 'string' && /^https:\/\/[^\s\x00-\x1f\x7f]{1,500}$/.test(v) ? v : null);

/** `sent` is false only when Warp surely did not take the request, so a run cannot have started. */
export class WarpError extends Error {
  constructor(message: string, readonly refused: boolean) { super(message); }
}

export type WarpFetch = (url: string, init: RequestInit) => Promise<Response>;

/** One call. An error names the status and Warp's error code only: a body is never printed, because it is another service's text. */
async function call(f: WarpFetch, key: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await f(`${WARP_API}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new WarpError('Warp did not answer', false);
  }
  let v: unknown;
  try { v = await res.json(); } catch { v = undefined; }
  if (!res.ok) {
    const code = isMap(v) && typeof v.type === 'string' ? /\/([a-z_-]{1,60})\/?$/.exec(v.type)?.[1] : undefined;
    throw new WarpError(`Warp answered ${res.status}${code ? ` (${code})` : ''}`, res.status >= 400 && res.status < 500 && res.status !== 408);
  }
  if (!isMap(v)) throw new WarpError('Warp sent an answer that is not a JSON object', false);
  return v;
}

/** The repositories a factory holds, as owner/name. */
export async function factoryRepos(f: WarpFetch, key: string, factory: string): Promise<string[]> {
  const v = await call(f, key, 'GET', `/factory/${factory}`);
  return (Array.isArray(v.repositories) ? v.repositories : []).flatMap((r: unknown) => (isMap(r) && str(r.owner) && str(r.repo) ? [`${r.owner as string}/${r.repo as string}`] : []));
}

export interface SentRun { runId: string; url: string | null }

/** Starts a run. It is never tried twice: Warp documents no way to tell a repeat from a second run. */
export async function sendRun(f: WarpFetch, key: string, factory: string, req: { prompt: string; title: string; ticketRef: string }): Promise<SentRun> {
  const v = await call(f, key, 'POST', `/factory/${factory}/runs`, { prompt: req.prompt, title: req.title, ticket_ref: req.ticketRef });
  if (!isWarpId(v.run_id)) throw new WarpError('Warp took the task and named no run', false);
  return { runId: v.run_id, url: link(v.run_url) };
}

export const DONE_STATES = ['SUCCEEDED', 'FAILED', 'ERROR', 'CANCELLED'];

export interface WarpPull { number: number; url: string; branch: string; state: 'merged' | 'open' | 'closed' }

export interface WarpRun {
  runId: string;
  state: string;
  done: boolean;
  errorCode: string | null;
  startedAt: string;
  endedAt: string;
  url: string | null;
  model: string | null;
  /** Dollars over the run and the runs it started, or null when Warp gave none. */
  costUsd: number | null;
  /** True when a run in the tree had no dollar figure, so the sum may be short. */
  costPartial: boolean;
  totalTokens: number | null;
  /** Runs in the tree, this one included. */
  runs: number;
  pulls: WarpPull[];
}

function dollars(run: Record<string, unknown>): number | null {
  const u = isMap(run.request_usage) ? run.request_usage : {};
  const parts = [u.inference_cost_usd, u.compute_cost_usd, u.platform_cost_usd].map(num).filter((n): n is number => n !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

/** What a run and the runs it started add up to. Pure. */
export function foldRun(root: Record<string, unknown>, children: readonly Record<string, unknown>[]): WarpRun {
  const tree = [root, ...children];
  const costs = tree.map(dollars);
  const known = costs.filter((n): n is number => n !== null);
  const usage = (r: Record<string, unknown>) => (isMap(r.request_usage) ? r.request_usage : {});
  const tokens = tree.map((r) => num(usage(r).total_tokens)).filter((n): n is number => n !== null);
  const models = new Map<string, number>();
  for (const r of tree) for (const m of Array.isArray(usage(r).model_token_usage) ? (usage(r).model_token_usage as unknown[]) : []) {
    if (isMap(m) && str(m.model_id)) models.set(m.model_id as string, (models.get(m.model_id as string) ?? 0) + (num(m.total_tokens) ?? 0));
  }
  const pulls = new Map<string, WarpPull>();
  for (const r of tree) for (const a of Array.isArray(r.artifacts) ? r.artifacts : []) {
    const d = isMap(a) && a.artifact_type === 'PULL_REQUEST' && isMap(a.data) ? a.data : null;
    const url = link(d?.url);
    const n = url ? /\/(?:pull|merge_requests|pullrequest)\/(\d+)/.exec(url)?.[1] : undefined;
    if (d && url && n) pulls.set(url, { number: Number(n), url, branch: str(d.branch) ?? '', state: d.status === 'merged' ? 'merged' : d.status === 'closed' ? 'closed' : 'open' });
  }
  const state = str(root.state) ?? 'UNKNOWN';
  const started = str(root.started_at) ?? str(root.created_at) ?? '';
  const config = isMap(root.agent_config) ? root.agent_config : {};
  return {
    runId: str(root.run_id) ?? '', state, done: DONE_STATES.includes(state),
    errorCode: isMap(root.status_message) ? str(root.status_message.error_code) : null,
    startedAt: started, endedAt: str(root.finished_at) ?? str(root.updated_at) ?? started,
    url: link(root.session_link),
    model: [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? str(config.model_id),
    costUsd: known.length ? Math.round(known.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : null,
    costPartial: known.length !== tree.length,
    totalTokens: tokens.length ? tokens.reduce((a, b) => a + b, 0) : null,
    runs: tree.length,
    pulls: [...pulls.values()],
  };
}

/** Reads a run and every run it started. Prompts are left out of the answer. */
export async function readRun(f: WarpFetch, key: string, runId: string): Promise<WarpRun> {
  const root = await call(f, key, 'GET', `/agent/runs/${runId}?include_prompt=false`);
  if (root.run_id !== runId) throw new WarpError('Warp answered about another run', false);
  const children: Record<string, unknown>[] = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const v = await call(f, key, 'GET', `/agent/runs?ancestor_run_id=${runId}&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const r of Array.isArray(v.runs) ? v.runs : []) if (isMap(r) && r.run_id !== runId) children.push(r);
    const info = isMap(v.page_info) ? v.page_info : {};
    cursor = info.has_next_page === true ? (str(info.next_cursor) ?? '') : '';
    if (!cursor) return foldRun(root, children);
  }
  throw new WarpError('the run started more runs than can be read', false);
}

/** One task Warp has, kept outside the repo until its run ends and its pull request is merged or closed. */
export interface WarpSent {
  ref: string;
  repo: string;
  branch: string;
  factory: string;
  runId: string;
  url: string | null;
  sentAt: string;
  /** The line last written to the record, so the same answer is not written twice. */
  recorded?: string;
}

export const sentPath = (leaseDir: string): string => join(dirname(leaseDir), 'warp-runs.json');

/** Throws when the file is there and cannot be read, so a run is never forgotten by writing over it. */
export function readSent(file: string): WarpSent[] {
  if (!existsSync(file)) return [];
  const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!Array.isArray(v)) throw new Error(`${file} is not a list`);
  return v.filter((x): x is WarpSent => isMap(x) && typeof x.ref === 'string' && isWarpId(x.runId) && isWarpId(x.factory));
}

export function writeSent(file: string, list: readonly WarpSent[]): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(list, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** The record line of a finished run. `pr` is what GitHub says about its pull request; without it, Warp's own status is used. */
export function recordOf(s: WarpSent, r: WarpRun, pr: PullRequestFacts | null, task?: { outcomeRef: string | null }): RunRecord {
  const p = r.pulls.find((x) => x.state === 'merged') ?? r.pulls.find((x) => x.state === 'open') ?? r.pulls[0];
  const facts: PullRequestFacts | null = pr ?? (p ? { number: p.number, url: p.url, state: p.state, failedChecksFirst: null, reworkRounds: 0 } : null);
  const rec = buildRecord({
    runId: `warp-${s.runId}`, taskRef: s.ref, outcomeRef: task?.outcomeRef ?? null, repo: s.repo, branch: p?.branch || s.branch,
    startedMs: Date.parse(r.startedAt) || Date.parse(s.sentAt), endedMs: Date.parse(r.endedAt) || Date.parse(s.sentAt),
    ran: r.errorCode === 'budget_exceeded' || r.errorCode === 'insufficient_credits' ? 'stopped-at-budget' : 'finished',
    exitCode: r.state === 'FAILED' || r.state === 'ERROR' ? 1 : 0, timedOut: false, pr: facts,
    usage: { model: r.model, effort: null, turns: null, tokens: null, costUsd: r.costUsd, costEstimated: r.costUsd === null || r.costPartial },
    vendor: 'warp', machine: null, adapter: 'warp-factory',
  });
  // Warp says nothing about reviews, so without GitHub's answer the count is not known, which is not the same as none.
  return { ...rec, ...(pr ? {} : { reworkRounds: null }), outside: { system: 'warp', runId: s.runId, url: r.url ?? s.url, state: r.state, totalTokens: r.totalTokens, runs: r.runs } };
}
