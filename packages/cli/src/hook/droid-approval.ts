/**
 * A held Droid call reaches a named person (PromptReports wp-201 44.33).
 *
 * A Droid hook cannot ask, so without this a `require_approval` rule only denies. In a repo connected to
 * an organization (`policyascode connect`, see approval.ts), this files one approval request in
 * PromptCompute, names it in the refusal, and lets the same call pass once after a person approved it.
 *
 * It uses the API the PromptCompute SDK uses, with the person's own key:
 * - `POST /v1/approvals` with an `Idempotency-Key` header (scope approvals:write), which answers the
 *   earlier request when the key was seen before;
 * - `GET /v1/approvals/{id}` (scope approvals:read);
 * - `POST /v1/approvals/{id}/use` with the action and args (scope approvals:write), which spends an
 *   approval once across machines. A server that does not offer it yet answers 404.
 *
 * What makes it fail closed:
 * - Only the status `approved` passes. `auto_approved` does not: POLICY.md says a person decides.
 *   `approved_with_edits` does not: a hook cannot change the call into the approved one.
 * - The request the server answers must hold the same action and arguments as the call, so a state
 *   file that points at another approval passes nothing.
 * - The arguments hold a SHA-256 of the whole tool input, so a changed argument is another request.
 * - A pass is used up in PromptCompute before the call is allowed, and any answer but a plain success or
 *   "no such route" keeps the call denied. Where the server does not offer that yet, removing the state
 *   file uses the pass up, and only one process on this machine can.
 * - No connection, no key, no answer or an answer it cannot read: the call is denied as without this.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ENV } from '../connect/promptcompute.js';
import { cleanKey, noRedirects, withoutKey } from '../connect/safe.js';
import { redact } from '../redact.js';
import { readConnection, approvalKey } from './approval.js';
import { gitRoot, type HookInput, type HookOptions, type HookVerdict } from './core.js';
import { checkDroid, deniedDroid, runDroidHook, type DroidRun } from './droid.js';
import { accountHome, refusalsHost } from './report.js';

export const HELD_DIR = join('.policyascode', 'held');
/** How long a rejection is remembered, so the same call does not file again and again. */
export const REJECTED_MS = 24 * 3600 * 1000;
const REQUEST_MS = 10_000;
/**
 * Fields of a built-in tool's input that the model words anew at each try and that change nothing that
 * runs. In any other tool, such as an MCP one that opens an issue, they can be what the call sends.
 */
const NARRATION = ['summary', 'riskLevel', 'description', 'risk_level', 'riskLevelReason'];

/** Droid's own tools that reach the check. Any other tool has arguments whose meaning is not known here. */
const BUILT_IN = new Set(['Execute', 'Create', 'Edit', 'ApplyPatch', 'Read', 'LS', 'Grep', 'Glob', 'FetchUrl', 'WebSearch']);
/** A field name that says its value is a secret, such as apiKey, access_token or password. */
const SECRET_FIELD = /api[-_]?key|(?:access|private|secret)[-_]?key|token|passw(?:or)?d|passphrase|secret|credential|authorization/i;

export interface DroidApprovalContext {
  env: Record<string, string | undefined>;
  /** The person's home folder. Default: from the account record, which a repository cannot change. */
  home?: string;
  fetch?: typeof fetch;
  userAgent: string;
  now?: () => number;
}

/** JSON with sorted keys, so equal values give equal text. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.entries(v as Record<string, unknown>)
    .filter(([, x]) => x !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, x]) => `${JSON.stringify(k)}:${stableJson(x)}`)
    .join(',')}}`;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const clip = (s: string, max = 2000) => (s.length > max ? `${s.slice(0, max)} [cut]` : s);

/** A tool's arguments for the approver to read: secrets left out, and each long text cut so it cannot hide the others. */
function shown(v: unknown): unknown {
  if (typeof v === 'string') return clip(redact(v), 1000);
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(shown);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [redact(k), SECRET_FIELD.test(k) && x !== null && typeof x !== 'boolean' ? '[redacted]' : shown(x)]));
}

/**
 * What the approver sees, and what an approval is bound to: the tool, a hash of its whole input and
 * working folder, and the command, file or URL. For a built-in tool, file contents are not sent. For
 * an MCP tool, or any other this file does not know, every argument counts and the approver sees them all.
 */
export function approvalArgs(input: HookInput): Record<string, unknown> {
  const ti = input.tool_input && typeof input.tool_input === 'object' && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  const builtIn = BUILT_IN.has(String(input.tool_name));
  const meaning = builtIn ? Object.fromEntries(Object.entries(ti).filter(([k]) => !NARRATION.includes(k))) : (input.tool_input ?? null);
  const show = (k: string) => (typeof ti[k] === 'string' ? { [k]: clip(redact(ti[k] as string)) } : {});
  return {
    tool: String(input.tool_name),
    input_sha256: sha(stableJson({ tool: input.tool_name, input: meaning, cwd: input.cwd ?? null })),
    ...(builtIn ? { ...show('command'), ...show('file_path'), ...show('url') } : { arguments: clip(stableJson(shown(input.tool_input ?? null)), 8000) }),
  };
}

interface Entry {
  key: string;
  id?: string;
  /** When a person rejected it. */
  rejectedAt?: number;
}

function readEntry(file: string): Entry | undefined {
  try {
    const e = JSON.parse(readFileSync(file, 'utf8')) as Partial<Entry>;
    return typeof e.key === 'string' && e.key.length <= 200 ? { key: e.key, ...(typeof e.id === 'string' && /^[A-Za-z0-9_-]{4,100}$/.test(e.id) ? { id: e.id } : {}), ...(typeof e.rejectedAt === 'number' ? { rejectedAt: e.rejectedAt } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** True when this process removed the file: the one that did gets to act on it. */
function take(file: string): boolean {
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

interface Answer {
  id?: unknown;
  status?: unknown;
  action?: unknown;
  args?: unknown;
  decide_url?: unknown;
}

/** The page where a person decides, when the server named one that is safe to repeat to the model. */
function decideLink(v: unknown): string {
  if (typeof v !== 'string' || v.length > 500 || !/^https:\/\/[\x21-\x7e]+$/.test(v)) return '';
  try {
    return new URL(v).username === '' ? ` A person decides it at ${v} .` : '';
  } catch {
    return '';
  }
}

/** What spending an approval gave. `local` is a server that does not offer it yet. */
type Used = 'spent' | 'local' | 'gone' | { refused: string };

const allow = (reason: string): DroidRun => ({ out: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: reason } }) });

/** The hook answer for one held call in a connected repo, or why it stays denied. */
async function decideHeld(input: HookInput, v: HookVerdict & { rule: string; action: string }, projectDir: string, ctx: DroidApprovalContext): Promise<DroidRun> {
  const conn = readConnection(projectDir)!;
  const no = (more: string): DroidRun => deniedDroid({ ...v, reason: `${v.reason}\n${more}` });
  if ('problem' in conn) return no(`No approval request was filed: ${conn.problem}`);
  const home = ctx.home ?? accountHome();
  if (home === undefined) return no('No approval request was filed: the home folder could not be read.');
  const host = refusalsHost(home);
  if ('problem' in host) return no(`No approval request was filed: ${host.problem}`);
  const raw = approvalKey(ctx.env, home, host.base, conn.org);
  if (raw === undefined) return no(`No approval request was filed: this repo is connected to ${conn.org}, ${ENV.apiKey} is not set in the shell that started Droid and there is no sign-in for that organization.`);
  const clean = cleanKey(raw, ENV.apiKey);
  if ('problem' in clean) return no(`No approval request was filed: ${clean.problem}`);
  const now = ctx.now ?? Date.now;
  const args = approvalArgs(input);
  const file = join(home, HELD_DIR, `${sha(stableJson({ org: conn.org, env: conn.env, rule: v.rule, action: v.action, args }))}.json`);
  const safe = (t: string) => withoutKey(t, clean.key).slice(0, 300);
  const f = noRedirects(ctx.fetch);

  const call = async (path: string, init: RequestInit): Promise<Answer> => {
    const res = await f(`${host.base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${clean.key}`, accept: 'application/json', 'user-agent': ctx.userAgent, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    if (!res.ok) throw new Error(`PromptCompute answered ${res.status}${res.status === 403 ? ' (the key needs approvals:write and approvals:read)' : ''}`);
    return (await res.json()) as Answer;
  };

  const spend = async (id: string): Promise<Used> => {
    const res = await f(`${host.base}/v1/approvals/${encodeURIComponent(id)}/use`, {
      method: 'POST',
      headers: { authorization: `Bearer ${clean.key}`, accept: 'application/json', 'user-agent': ctx.userAgent, 'content-type': 'application/json' },
      body: JSON.stringify({ action: v.action, args }),
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    const body = (await res.json().catch(() => undefined)) as { id?: unknown; used_at?: unknown; error?: { message?: unknown; details?: { code?: unknown } } } | undefined;
    if (res.ok) return body?.id === id && typeof body.used_at === 'string' ? 'spent' : { refused: 'gave an answer this version cannot read' };
    // A request this key did not file is "gone" to it; any other 404 is a server without the route.
    if (res.status === 404) return body?.error?.message === 'Approval request not found' ? 'gone' : 'local';
    const code = typeof body?.error?.details?.code === 'string' ? body.error.details.code : undefined;
    if (code === 'approval_used' || code === 'approval_expired') return 'gone';
    return { refused: `answered ${res.status}${code ? ` (${safe(code)})` : ''}` };
  };

  const create = async (entry: Entry): Promise<Answer> => {
    const session = typeof input.session_id === 'string' && /^[\x21-\x7e]{1,200}$/.test(input.session_id) ? input.session_id : undefined;
    return call('/v1/approvals', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': entry.key },
      body: JSON.stringify({
        action: v.action,
        args,
        reason: clip(`Factory Droid call held by POLICY.md rule ${v.rule}.`),
        requester: { agent: 'factory-droid', framework: 'policyascode', ...(session ? { session_id: session } : {}) },
      }),
    });
  };

  const save = (entry: Entry, flag: 'w' | 'wx') => writeFileSync(file, `${JSON.stringify(entry)}\n`, { flag, mode: 0o600 });

  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    let entry = readEntry(file);
    if (entry?.rejectedAt !== undefined && now() - entry.rejectedAt > REJECTED_MS) {
      take(file);
      entry = undefined;
    }
    // Two rounds at most: a request that expired or was canceled is replaced by a new one.
    for (let round = 0; round < 2; round++) {
      if (!entry) {
        entry = { key: `paac-${randomBytes(24).toString('hex')}` };
        // Saved before the request, so a try that gets no answer is repeated with the same key.
        try {
          save(entry, 'wx');
        } catch {
          entry = readEntry(file) ?? entry;
          save(entry, 'w');
        }
      }
      const filed = entry.id === undefined;
      const got = filed ? await create(entry) : await call(`/v1/approvals/${encodeURIComponent(entry.id!)}`, { method: 'GET' });
      const id = typeof got.id === 'string' && /^[A-Za-z0-9_-]{4,100}$/.test(got.id) ? got.id : undefined;
      if (!id || typeof got.status !== 'string') return no('PromptCompute gave an answer this version cannot read, so the call stays denied.');
      if (got.action !== v.action || stableJson(got.args) !== stableJson(args)) {
        take(file);
        return no(`Request ${id} is for another call, so it does not approve this one. Run the call again to file a new request.`);
      }
      if (filed) {
        entry = { key: entry.key, id };
        save(entry, 'w');
      }
      switch (got.status) {
        case 'approved': {
          const used = await spend(id);
          if (used === 'gone') {
            // Used, too old or filed with another key: this approval passes nothing, so ask again.
            take(file);
            entry = undefined;
            continue;
          }
          if (typeof used === 'object') return no(`Request ${id} was approved, but PromptCompute ${used.refused} when asked to use it, so the call stays denied.`);
          // Where PromptCompute recorded the use, only one call can get here. Elsewhere the state file decides.
          const mine = take(file);
          return used === 'spent' || mine ? allow(`Approval ${id} in PromptCompute allows this call once (POLICY.md rule ${v.rule}).`) : no(`Approval ${id} was already used. Run the call again to file a new request.`);
        }
        case 'pending':
        case 'info_requested':
          return no(`Approval request ${id} is ${got.status === 'pending' ? 'waiting for a person' : 'waiting for an answer to a question'} in PromptCompute.${decideLink(got.decide_url)} Once it is approved, run exactly the same call again.`);
        case 'rejected':
          save({ ...entry, rejectedAt: entry.rejectedAt ?? now() }, 'w');
          return no(`Approval request ${id} was rejected. Do not try this call again.`);
        case 'approved_with_edits':
          take(file);
          return no(`Approval request ${id} was approved with changed arguments, which a hook cannot apply. Run the call with the approved arguments to file it.`);
        case 'auto_approved':
          return no(`Approval request ${id} was approved by a policy in PromptCompute, not by a person, so the call stays denied. Push this POLICY.md there (promptcompute policy push) so the rule asks a person.`);
        case 'expired':
        case 'cancelled':
          take(file);
          entry = undefined;
          continue;
        default:
          return no(`Approval request ${id} has a status this version does not know, so the call stays denied.`);
      }
    }
    return no('No approval request could be filed.');
  } catch (e) {
    return no(`The approval request could not be filed or read: ${safe((e as Error).message)}`);
  }
}

/** The Droid hook with approvals: runDroidHook, except for a held call in a connected repo. Never throws. */
export async function runDroidHookWithApprovals(stdin: string, opts: HookOptions, ctx: DroidApprovalContext): Promise<DroidRun> {
  try {
    const input = JSON.parse(stdin.replace(/^\uFEFF/, '')) as HookInput;
    const v = checkDroid(input, opts);
    if (v?.effect === 'ask' && v.rule && v.action) {
      const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
      const projectDir = opts.cwd ?? opts.projectDir ?? (cwd ? gitRoot(cwd) ?? cwd : undefined) ?? process.cwd();
      if (readConnection(projectDir)) return await decideHeld(input, { ...v, rule: v.rule, action: v.action }, projectDir, ctx);
    }
  } catch {
    // runDroidHook answers for input it cannot read, and denies.
  }
  return runDroidHook(stdin, opts);
}

/** The default context of the CLI. */
export const droidApprovalContext = (env: Record<string, string | undefined>, userAgent: string): DroidApprovalContext => ({ env, userAgent, home: accountHome() });
