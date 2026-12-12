import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OrgPolicySource } from '../mcp/server.js';
import { noRedirects, withoutKey } from './safe.js';

/** The agent name sent when the caller gives none. A token with no agent gets agent_verified false either way. */
export const DEFAULT_AGENT = 'policyascode-mcp';

/**
 * policy_explain on the PromptReports family MCP server, over streamable HTTP with the token
 * given for this run. It connects on the first question and again after a failure, so a
 * server that comes back is used again. Every failure throws, and the caller falls back to
 * the local POLICY.md.
 */
export function promptReportsPolicySource(o: { url: string; token: string; version: string; timeoutMs?: number }): OrgPolicySource & { close(): Promise<void> } {
  let client: Client | undefined;
  const timeout = o.timeoutMs ?? 15_000;

  const connect = async (): Promise<Client> => {
    if (client) return client;
    const c = new Client({ name: 'policyascode', version: o.version });
    const transport = new StreamableHTTPClientTransport(new URL(o.url), {
      requestInit: { headers: { authorization: `Bearer ${o.token}`, 'user-agent': `policyascode/${o.version}` } },
      fetch: noRedirects(),
    });
    try {
      await c.connect(transport, { timeout });
    } catch (e) {
      await c.close().catch(() => {});
      throw new Error(`could not connect to ${o.url}: ${short(e)}`);
    }
    client = c;
    return c;
  };

  const source = {
    label: o.url,
    async ask(input: Parameters<OrgPolicySource['ask']>[0]): Promise<Record<string, unknown>> {
      const c = await connect();
      let r;
      try {
        r = await c.callTool(
          {
            name: 'policy_explain',
            arguments: {
              agent: input.agent ?? DEFAULT_AGENT,
              action: input.action,
              ...(input.workflow ? { workflow: input.workflow } : {}),
              ...(Object.keys(input.args).length ? { arguments: input.args } : {}),
            },
          },
          undefined,
          { timeout },
        );
      } catch (e) {
        // Drop the connection so the next question connects again.
        client = undefined;
        await c.close().catch(() => {});
        const msg = short(e);
        if (/not found|unknown tool|-32602|-32601/i.test(msg)) throw new Error(`${o.url} has no policy_explain tool for this token (POLICY_EXPLAIN may be off)`);
        throw new Error(msg);
      }
      const text = (r.content as Array<{ type: string; text?: string }> | undefined)?.find((x) => x.type === 'text')?.text ?? '';
      if (r.isError) {
        let reason = text.slice(0, 300);
        try {
          const e = (JSON.parse(text) as { error?: { code?: string; message?: string } }).error;
          if (e) reason = `${e.code ?? 'error'}: ${e.message ?? ''}`.trim();
        } catch {
          // plain text error
        }
        if (/unknown tool|not found/i.test(reason)) reason = `${o.url} has no policy_explain tool for this token (POLICY_EXPLAIN may be off)`;
        throw new Error(reason);
      }
      if (r.structuredContent && typeof r.structuredContent === 'object') return r.structuredContent as Record<string, unknown>;
      try {
        const v = JSON.parse(text) as unknown;
        if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
      } catch {
        // fall through
      }
      throw new Error('policy_explain answered something that is not a JSON object');
    },
    async close(): Promise<void> {
      await client?.close().catch(() => {});
      client = undefined;
    },
  };
  // The answer and every error reach the MCP client, and so the model. Neither may hold the token.
  return {
    ...source,
    async ask(input) {
      try {
        return JSON.parse(withoutKey(JSON.stringify(await source.ask(input)), o.token)) as Record<string, unknown>;
      } catch (e) {
        throw new Error(withoutKey((e as Error).message, o.token));
      }
    },
  };
}

function short(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 300);
}
