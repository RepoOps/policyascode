/**
 * The two calls policyascode makes to the PromptReports family, both only when a person asks:
 * `init --from-org` reads the organization's starter file from PromptCompute, and
 * `mcp --connect` asks PromptReports' policy_explain. The key or token comes from an
 * environment variable or a flag for that one run. The CLI never writes it to disk and never
 * prints it.
 */

import { noRedirects, withoutKey } from './safe.js';

export const PROMPTCOMPUTE_API_URL = 'https://api.promptcompute.ai';
export const PROMPTREPORTS_MCP_URL = 'https://mcp.promptreports.ai/mcp';
export const EXPORT_FORMAT = 'promptcompute-policy-export/v1';

/** Environment variables the two calls read. */
export const ENV = {
  apiKey: 'PROMPTCOMPUTE_API_KEY',
  apiUrl: 'PROMPTCOMPUTE_API_URL',
  token: 'PROMPTREPORTS_TOKEN',
  mcpUrl: 'PROMPTREPORTS_MCP_URL',
} as const;

export interface PolicyExport {
  format: typeof EXPORT_FORMAT;
  policy_version: { id: string; number: number } | null;
  env: string;
  policy_yaml: string;
  policy_md: string;
  left_out: Array<{ rule: string; reason: string }>;
  changed: Array<{ rule: string; change: string }>;
  sections: string[];
}

export class ConnectError extends Error {}

/** The API host, without a trailing slash. PROMPTCOMPUTE_API_URL changes it, as it does for the promptcompute CLI. */
export function apiUrl(env: Record<string, string | undefined>): string {
  return (env[ENV.apiUrl] || PROMPTCOMPUTE_API_URL).replace(/\/+$/, '');
}

export function mcpUrl(env: Record<string, string | undefined>): string {
  return env[ENV.mcpUrl] || PROMPTREPORTS_MCP_URL;
}

/**
 * GET /v1/policies/export with one of the organization's own API keys (approvals:read). Answers
 * the key's environment as a starter file. Throws ConnectError with a sentence a person can act on.
 */
export async function fetchPolicyExport(o: { key: string; baseUrl: string; fetch?: typeof fetch; userAgent: string }): Promise<PolicyExport> {
  const f = noRedirects(o.fetch);
  const safe = (text: string) => withoutKey(text, o.key);
  const url = `${o.baseUrl}/v1/policies/export`;
  let res: Response;
  try {
    res = await f(url, {
      headers: { authorization: `Bearer ${o.key}`, accept: 'application/json', 'user-agent': o.userAgent },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new ConnectError(safe(`could not reach ${o.baseUrl}: ${(e as Error).message}`));
  }
  const body = await res.text();
  if (!res.ok) throw new ConnectError(safe(exportRefusal(res.status, body, o.baseUrl)));
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new ConnectError(`${url} answered ${res.status} with something that is not JSON`);
  }
  try {
    return checkExport(data);
  } catch (e) {
    if (e instanceof ConnectError) throw new ConnectError(safe(e.message));
    throw e;
  }
}

function exportRefusal(status: number, body: string, base: string): string {
  let code = '';
  let message = '';
  try {
    const e = (JSON.parse(body) as { error?: { code?: string; message?: string; details?: { code?: string } } }).error;
    code = e?.details?.code ?? e?.code ?? '';
    message = e?.message ?? '';
  } catch {
    // not JSON; the status says enough
  }
  if (status === 401) return `${base} did not accept the key (401). Check ${ENV.apiKey}: it must be a live key of your organization.`;
  if (status === 403) {
    if (code === 'own_key_required') return 'the export needs one of your organization\'s own API keys, not a connected product\'s key, a partner token or an agent token (403).';
    return `the key cannot read approval policies (403${code ? ` ${code}` : ''}). Use a key with the approvals:read scope.`;
  }
  if (status === 404) return 'PromptCompute answered 404: the policy file export is not on for your organization yet (POLICY_FILE is off). Run "policyascode init" without --from-org for a starter from this repository.';
  return `${base} answered ${status}${message ? `: ${message.slice(0, 200)}` : ''}`;
}

/** Check the answer has the shape the format names, so a changed API fails loudly here. */
export function checkExport(data: unknown): PolicyExport {
  const d = data as Partial<PolicyExport> | null;
  if (!d || typeof d !== 'object') throw new ConnectError('the export answer is not an object');
  if (d.format !== EXPORT_FORMAT) throw new ConnectError(`the export answer has format ${JSON.stringify(d.format)}; this version of policyascode reads ${EXPORT_FORMAT}. Update policyascode.`);
  if (typeof d.policy_md !== 'string' || !d.policy_md.trim()) throw new ConnectError('the export answer has no policy_md');
  const list = <T>(v: unknown, keys: string[]): T[] =>
    Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object' && keys.every((k) => typeof (x as Record<string, unknown>)[k] === 'string')) as T[]) : [];
  return {
    format: EXPORT_FORMAT,
    policy_version: d.policy_version && typeof d.policy_version === 'object' && typeof d.policy_version.id === 'string' ? { id: d.policy_version.id, number: Number(d.policy_version.number) } : null,
    env: typeof d.env === 'string' ? d.env : 'production',
    policy_yaml: typeof d.policy_yaml === 'string' ? d.policy_yaml : '',
    policy_md: d.policy_md,
    left_out: list(d.left_out, ['rule', 'reason']),
    changed: list(d.changed, ['rule', 'change']),
    sections: Array.isArray(d.sections) ? d.sections.filter((s): s is string => typeof s === 'string') : [],
  };
}
