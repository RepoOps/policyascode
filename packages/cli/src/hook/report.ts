/**
 * Report a hook refusal to the PromptCompute ledger (PromptReports wp-201 8.5), so a block inside
 * an agent tool is in the record next to an allow or an approval.
 *
 * Off unless POLICYASCODE_REPORT_REFUSALS is "1" or "true" and PROMPTCOMPUTE_API_KEY holds one of
 * the organization's API keys with the approvals:write scope. PROMPTCOMPUTE_API_URL changes the
 * host, as it does for `init --from-org`.
 *
 * One report per refused call: `POST /v1/policy/refusals` in the `promptcompute-policy-refusals/v1`
 * format, with the action key, the rule id and the policy digest. It never carries the command,
 * the path, the content or the reason text. The send happens after the hook has printed its
 * answer, waits at most REPORT_TIMEOUT_MS, and never changes the answer. A report that fails is
 * lost, with one line on stderr.
 */
import { randomBytes } from 'node:crypto';
import { ENV, apiUrl } from '../connect/promptcompute.js';
import { cleanKey, hostProblem, noRedirects, withoutKey } from '../connect/safe.js';

export const REFUSALS_FORMAT = 'promptcompute-policy-refusals/v1';
export const REPORT_ENV = 'POLICYASCODE_REPORT_REFUSALS';
export const REPORT_TIMEOUT_MS = 1500;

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
}

export interface ReportConfig {
  url: string;
  key: string;
}

/** The reporting settings, `undefined` when reporting is off, or the reason it cannot run. */
export function reportConfig(env: Record<string, string | undefined>): ReportConfig | { problem: string } | undefined {
  const on = (env[REPORT_ENV] ?? '').trim().toLowerCase();
  if (on !== '1' && on !== 'true') return undefined;
  const raw = env[ENV.apiKey];
  if (raw === undefined || raw.trim() === '') return { problem: `${REPORT_ENV} is on, but ${ENV.apiKey} is not set, so the refusal was not reported.` };
  const clean = cleanKey(raw, ENV.apiKey);
  if ('problem' in clean) return { problem: clean.problem };
  const base = apiUrl(env);
  const bad = hostProblem(base, ENV.apiUrl);
  if (bad) return { problem: bad };
  return { url: `${base}/v1/policy/refusals`, key: clean.key };
}

const ID_RE = /^[A-Za-z0-9_.:-]{8,100}$/;

/** The report body. The id is the call's own id when it fits, so a report sent twice records once. */
export function refusalBody(r: Refusal, tool: ReportTool, now: Date = new Date(), id?: string): Record<string, unknown> {
  const digest = r.digest.replace(/^sha256:/, '');
  const refusal: Record<string, unknown> = {
    id: id ?? (r.callId && ID_RE.test(r.callId) ? r.callId : `pac_${randomBytes(12).toString('hex')}`),
    action: r.action.slice(0, 200),
    rule_id: r.rule.slice(0, 200),
    policy_version: { digest },
    occurred_at: now.toISOString(),
  };
  if (r.sessionId && r.sessionId.length <= 200) refusal.session_id = r.sessionId;
  return { format: REFUSALS_FORMAT, source: 'hook', tool, refusals: [refusal], dropped: 0 };
}

/** Send one refusal. Never throws; returns a sentence for stderr when it did not land. */
export async function reportRefusal(
  r: Refusal,
  tool: ReportTool,
  o: { env: Record<string, string | undefined>; fetch?: typeof fetch; userAgent: string; now?: Date },
): Promise<{ sent: boolean; problem?: string }> {
  const cfg = reportConfig(o.env);
  if (cfg === undefined) return { sent: false };
  if ('problem' in cfg) return { sent: false, problem: `policyascode: ${cfg.problem}` };
  try {
    const res = await noRedirects(o.fetch)(cfg.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json', accept: 'application/json', 'user-agent': o.userAgent },
      body: JSON.stringify(refusalBody(r, tool, o.now)),
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });
    if (res.status === 202 || res.ok) return { sent: true };
    const hint = res.status === 404 ? ' (refusal reporting is not on for this organization yet: POLICY_REFUSALS is off)' : res.status === 403 ? ' (the key needs the approvals:write scope)' : '';
    return { sent: false, problem: `policyascode: PromptCompute answered ${res.status} to the refusal report${hint}; the refusal was not recorded.` };
  } catch (e) {
    return { sent: false, problem: withoutKey(`policyascode: the refusal report did not reach PromptCompute (${(e as Error).message}); the refusal was not recorded.`, cfg.key) };
  }
}
