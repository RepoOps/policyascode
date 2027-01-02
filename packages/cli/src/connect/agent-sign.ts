import { createHash, createPrivateKey, randomBytes, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * Signs a call to PromptCompute as one registered agent: an RFC 9421 signature over the method, the address, the body's digest and the agent
 * version. The names of the environment variables and the shape of the key are those of `promptcompute hook claude-code`, so one agent works for both.
 * The key is read for the run, never written and never printed.
 */

export const AGENT_ENV = { id: 'PROMPTCOMPUTE_AGENT_ID', version: 'PROMPTCOMPUTE_AGENT_VERSION', key: 'PROMPTCOMPUTE_AGENT_KEY', keyFile: 'PROMPTCOMPUTE_AGENT_KEY_FILE' } as const;

export interface AgentIdentity {
  agentId: string;
  version: string;
  keyId: string;
  key: KeyObject;
  /** The file the key came from, so an assistant can be kept from reading it. */
  keyFile: string | null;
}

/** The agent of this machine, or what is missing. The problem never quotes the key. */
export function readAgent(env: Readonly<Record<string, string | undefined>>): AgentIdentity | { problem: string } {
  const agentId = env[AGENT_ENV.id]?.trim() ?? '';
  const version = env[AGENT_ENV.version]?.trim() ?? '';
  if (!/^agt_[0-9a-z]{26}$/.test(agentId)) return { problem: `set ${AGENT_ENV.id} to the id of the agent you registered for this machine (agt_...)` };
  if (!/^[a-z]+_[0-9a-z]{26}$/.test(version)) return { problem: `set ${AGENT_ENV.version} to the version id of that agent` };
  const file = env[AGENT_ENV.keyFile] || null;
  let text = env[AGENT_ENV.key];
  if (!text && file) {
    try { text = readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return { problem: `the file ${AGENT_ENV.keyFile} names cannot be read` }; }
  }
  if (!text) return { problem: `set ${AGENT_ENV.keyFile} to the file with the agent's private key, or ${AGENT_ENV.key} to its JSON` };
  try {
    const v = JSON.parse(text) as { key_id?: unknown; private_jwk?: { kty?: unknown; crv?: unknown; x?: unknown; d?: unknown } };
    const j = v.private_jwk;
    if (typeof v.key_id !== 'string' || !/^[\x21\x23-\x5b\x5d-\x7e]{1,100}$/.test(v.key_id) || j?.kty !== 'OKP' || j.crv !== 'Ed25519' || typeof j.x !== 'string' || typeof j.d !== 'string') throw new Error('shape');
    return { agentId, version, keyId: v.key_id, key: createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: j.x, d: j.d }, format: 'jwk' }), keyFile: env[AGENT_ENV.key] ? null : file };
  } catch {
    return { problem: 'the agent key is not the JSON PromptCompute gives for an agent: {"key_id":"...","private_jwk":{...}} with an Ed25519 key' };
  }
}

/** The headers that sign one call. */
export function signedHeaders(a: AgentIdentity, call: { method: string; url: string; body: string }, at: { nowMs: number; nonce?: string }): Record<string, string> {
  const digest = `sha-256=:${createHash('sha256').update(call.body).digest('base64')}:`;
  const params = `("@method" "@target-uri" "content-digest" "pc-agent-version");created=${Math.floor(at.nowMs / 1000)};nonce="${at.nonce ?? randomBytes(18).toString('base64url')}";keyid="${a.keyId}";alg="ed25519";tag="promptcompute-agent"`;
  const base = [`"@method": ${call.method}`, `"@target-uri": ${call.url}`, `"content-digest": ${digest}`, `"pc-agent-version": ${a.version}`, `"@signature-params": ${params}`].join('\n');
  return { 'content-digest': digest, 'pc-agent-version': a.version, 'signature-input': `sig=${params}`, signature: `sig=:${sign(null, Buffer.from(base), a.key).toString('base64')}:` };
}
