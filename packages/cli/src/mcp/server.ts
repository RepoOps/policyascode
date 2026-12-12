import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { explain } from '../explain.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { renderBody } from '../targets/common.js';
import type { MergedPolicy } from '../types.js';

export { explain, type ExplainInput, type ExplainResult } from '../explain.js';

export interface ServerOptions {
  cwd: string;
  file?: string;
  version: string;
}

/** Build the MCP server. It reads POLICY.md from disk on each request, so edits show up at once. */
export function createPolicyServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: 'policyascode', version: opts.version });
  const load = () => loadPolicy(opts.file ?? 'POLICY.md', { cwd: opts.cwd });
  const problems = (p: MergedPolicy) =>
    p.diagnostics.filter((d) => d.severity === 'error').map((d) => formatDiagnostic(d)).join('\n');

  server.registerTool(
    'policy_explain',
    {
      title: 'Explain what POLICY.md decides for an action',
      description:
        'Evaluate an action against the merged POLICY.md in this repository. Returns the verdict (auto_approve, require_approval or deny), the rule that decided it, the approvers, the prose of the section the rule sits in, the policy name and its digest. Read only.',
      inputSchema: {
        action: z.string().min(1).describe('Action key, for example shell.command.run, code.branch.push or code.deploy.prod'),
        args: z.record(z.string(), z.unknown()).optional().describe('Arguments of the action, read by match.when as args.<name>'),
        env: z.record(z.string(), z.unknown()).optional().describe('Environment facts, read by match.when as env.<name>'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true, destructiveHint: false },
    },
    async ({ action, args, env }) => {
      const policy = load();
      if (hasErrors(policy)) {
        return { isError: true, content: [{ type: 'text', text: `POLICY.md has errors:\n${problems(policy)}` }] };
      }
      const result = explain(policy, { action, args: args ?? {}, env: env ?? {} });
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerResource(
    'policy',
    'policy://current',
    {
      title: 'Current POLICY.md',
      description: 'The merged POLICY.md for this repository: prose of every section, the rules in each, and the digest.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const policy = load();
      const text = hasErrors(policy) ? `POLICY.md has errors:\n${problems(policy)}\n` : renderBody(policy) + '\n';
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] };
    },
  );

  return server;
}

export async function runStdioServer(opts: ServerOptions): Promise<void> {
  const server = createPolicyServer(opts);
  await server.connect(new StdioServerTransport());
}
