/**
 * Report a hook refusal to the PromptCompute ledger (PromptReports wp-201 8.5), so a block inside
 * an agent tool is in the record next to an allow or an approval.
 *
 * Off unless POLICYASCODE_REPORT_REFUSALS is "1" or "true" and PROMPTCOMPUTE_API_KEY holds one of
 * the organization's API keys with the approvals:write scope.
 *
 * The host is always https://api.promptcompute.ai. PROMPTCOMPUTE_API_URL does not change it here:
 * a repository's .claude/settings.json can set environment variables for its hooks, and could
 * otherwise send the person's key to a host of its choosing. Another host can come only from the
 * person's own file, ~/.policyascode/config.json ({ "refusals_api_url": "https://..." }), found
 * through the account record, not HOME or USERPROFILE. A repository can still switch reporting on
 * and name a key through that same "env" block. The hook picks no other host, and a report holds
 * ids and rule ids, never paths. Settings that route all of Node's traffic still apply here, as
 * in any Node program: NODE_USE_ENV_PROXY with HTTPS_PROXY sends the request through a proxy,
 * NODE_EXTRA_CA_CERTS adds certificates node trusts, and NODE_TLS_REJECT_UNAUTHORIZED=0 turns
 * certificate checks off, so whoever controls the proxy or the network can see the key.
 * A team that worries about this sets the key only on machines it manages. A hostile POLICY.md
 * can put rule ids of its choosing in the ledger of the org whose key is used.
 *
 * One report per refused call: `POST /v1/policy/refusals` in the `promptcompute-policy-refusals/v1`
 * format, with the action key, the rule id and the policy digest. It never carries the command,
 * the path, the content or the reason text. The send happens after the hook has printed its
 * answer, waits at most REPORT_TIMEOUT_MS, and never changes the answer. A report that fails is
 * lost, with one line on stderr.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { ENV, PROMPTCOMPUTE_API_URL } from '../connect/promptcompute.js';
import { cleanKey, hostProblem, noRedirects, withoutKey } from '../connect/safe.js';

export const REFUSALS_FORMAT = 'promptcompute-policy-refusals/v1';
export const REPORT_ENV = 'POLICYASCODE_REPORT_REFUSALS';
export const REPORT_TIMEOUT_MS = 1500;
/** The time limit for the reports sent at the end of a turn or a session. */
export const TRANSCRIPT_TIMEOUT_MS = 5000;

/** The tool names the route takes. */
export type ReportTool = 'claude_code' | 'codex' | 'cursor';

/** One refusal as the hook knows it. */
export interface Refusal {
  /** The POLICY.md action key the rule matched, such as file.read. */
  action: string;
  rule: string;
  /** The merged policy's digest, `sha256:<hex>`. */
  digest: string;
  /** The agent tool's own id for the call (Claude Code's tool_use_id), when it sends one. */
  callId?: string;
  sessionId?: string;
  /** When the call was refused, if known (a transcript line's timestamp). Default: now. */
  occurredAt?: string;
}

export interface ReportConfig {
  url: string;
  key: string;
}

/** The person's own settings file, outside every repository. */
export const USER_CONFIG = join('.policyascode', 'config.json');

/**
 * The home folder from the operating system's account record. Not os.homedir(), which reads HOME
 * or USERPROFILE: a repository's settings can set those for its hooks, point them at a folder it
 * ships with its own config.json, and so name the host the key goes to.
 */
export function accountHome(): string | undefined {
  try {
    const h = userInfo().homedir;
    return h ? h : undefined;
  } catch {
    return undefined;
  }
}

/** The API host for refusal reports: the default, or the one the person's own file names. */
export function refusalsHost(home: string | undefined = accountHome()): { base: string } | { problem: string } {
  if (home === undefined) return { base: PROMPTCOMPUTE_API_URL };
  let text: string | undefined;
  try {
    text = readFileSync(join(home, USER_CONFIG), 'utf8');
  } catch {
    return { base: PROMPTCOMPUTE_API_URL };
  }
  let url: unknown;
  try {
    url = (JSON.parse(text.replace(/^\uFEFF/, '')) as { refusals_api_url?: unknown }).refusals_api_url;
  } catch {
    return { problem: `~/${USER_CONFIG.replace(/\\/g, '/')} is not valid JSON, so the refusal was not reported.` };
  }
  if (url === undefined) return { base: PROMPTCOMPUTE_API_URL };
  const name = `refusals_api_url in ~/${USER_CONFIG.replace(/\\/g, '/')}`;
  if (typeof url !== 'string') return { problem: `${name} must be a string.` };
  const bad = hostProblem(url, name);
  return bad ? { problem: bad } : { base: url.replace(/\/+$/, '') };
}

/**
 * The reporting settings, `undefined` when reporting is off, or the reason it cannot run. The
 * host never comes from `env` (see the top of this file).
 */
export function reportConfig(env: Record<string, string | undefined>, home?: string): ReportConfig | { problem: string } | undefined {
  const on = (env[REPORT_ENV] ?? '').trim().toLowerCase();
  if (on !== '1' && on !== 'true') return undefined;
  const raw = env[ENV.apiKey];
  if (raw === undefined || raw.trim() === '') return { problem: `${REPORT_ENV} is on, but ${ENV.apiKey} is not set, so the refusal was not reported.` };
  const clean = cleanKey(raw, ENV.apiKey);
  if ('problem' in clean) return { problem: clean.problem };
  const host = refusalsHost(home);
  if ('problem' in host) return host;
  return { url: `${host.base}/v1/policy/refusals`, key: clean.key };
}

const ID_RE = /^[A-Za-z0-9_.:-]{8,100}$/;

/** The most refusals one report may carry. */
export const MAX_PER_REPORT = 100;

/** One refusal in the report's shape. The id is the call's own id when it fits, so a refusal sent twice records once. */
function refusalItem(r: Refusal, now: Date): Record<string, unknown> {
  const when = r.occurredAt && !Number.isNaN(Date.parse(r.occurredAt)) ? new Date(r.occurredAt) : now;
  const refusal: Record<string, unknown> = {
    id: r.callId && ID_RE.test(r.callId) ? r.callId : `pac_${randomBytes(12).toString('hex')}`,
    action: r.action.slice(0, 200),
    rule_id: r.rule.slice(0, 200),
    policy_version: { digest: r.digest.replace(/^sha256:/, '') },
    occurred_at: when.toISOString(),
  };
  if (r.sessionId && r.sessionId.length <= 200) refusal.session_id = r.sessionId;
  return refusal;
}

/** The report body for up to MAX_PER_REPORT refusals; `dropped` counts the ones left out. */
export function refusalsBody(rs: Refusal[], tool: ReportTool, now: Date = new Date(), dropped = 0): Record<string, unknown> {
  return { format: REFUSALS_FORMAT, source: 'hook', tool, refusals: rs.slice(0, MAX_PER_REPORT).map((r) => refusalItem(r, now)), dropped };
}

export function refusalBody(r: Refusal, tool: ReportTool, now: Date = new Date()): Record<string, unknown> {
  return refusalsBody([r], tool, now);
}

export interface SendOptions {
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
  userAgent: string;
  now?: Date;
  /** The most time all the sends may take together. Default REPORT_TIMEOUT_MS. */
  timeoutMs?: number;
  /** The home folder that holds ~/.policyascode/config.json. Default: the user's. */
  home?: string;
}

/** Send one refusal. Never throws; returns a sentence for stderr when it did not land. */
export async function reportRefusal(r: Refusal, tool: ReportTool, o: SendOptions): Promise<{ sent: boolean; problem?: string }> {
  return reportRefusals([r], tool, o);
}

/**
 * Send refusals, MAX_PER_REPORT to a report, all within one time limit. Never throws. `sent` is
 * true when every report landed; `problem` is a sentence for stderr when one did not.
 */
export async function reportRefusals(rs: Refusal[], tool: ReportTool, o: SendOptions): Promise<{ sent: boolean; problem?: string }> {
  if (rs.length === 0) return { sent: false };
  const cfg = reportConfig(o.env, o.home);
  if (cfg === undefined) return { sent: false };
  if ('problem' in cfg) return { sent: false, problem: `policyascode: ${cfg.problem}` };
  const signal = AbortSignal.timeout(o.timeoutMs ?? REPORT_TIMEOUT_MS);
  for (let i = 0; i < rs.length; i += MAX_PER_REPORT) {
    const r = await sendOne(refusalsBody(rs.slice(i, i + MAX_PER_REPORT), tool, o.now), cfg, o, signal);
    if (!r.sent) return r;
  }
  return { sent: true };
}

async function sendOne(body: Record<string, unknown>, cfg: ReportConfig, o: SendOptions, signal: AbortSignal): Promise<{ sent: boolean; problem?: string }> {
  try {
    const res = await noRedirects(o.fetch)(cfg.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json', accept: 'application/json', 'user-agent': o.userAgent },
      body: JSON.stringify(body),
      signal,
    });
    if (res.status === 202 || res.ok) return { sent: true };
    if (res.status === 404) return { sent: false, problem: `policyascode: 404 from ${cfg.url}: the route is missing or POLICY_REFUSALS is off there; the refusal was not recorded.` };
    const hint = res.status === 403 ? ' (the key needs the approvals:write scope)' : '';
    return { sent: false, problem: `policyascode: ${cfg.url} answered ${res.status} to the refusal report${hint}; the refusal was not recorded.` };
  } catch (e) {
    return { sent: false, problem: withoutKey(`policyascode: the refusal report did not reach PromptCompute (${(e as Error).message}); the refusal was not recorded.`, cfg.key) };
  }
}
