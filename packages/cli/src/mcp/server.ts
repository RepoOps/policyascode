import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { renderBody } from '../targets/common.js';
import type { MergedPolicy } from '../types.js';

export interface ExplainResult {
  verdict: 'auto_approve' | 'require_approval' | 'deny';
  rule_id: string;
  approvers: string[];
  reason: string;
  policy: string;
  digest: string;
}

export interface ExplainInput {
  action: string;
  args?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

/** Evaluate one action against a merged policy and explain the result in the policy's own words. */
export function explain(policy: MergedPolicy, input: ExplainInput): ExplainResult {
  const d = evaluate(policy, input);
  let reason: string;
  if (d.matched) {
    const s = d.matched.section;
    const heading = s.heading !== null ? `${'#'.repeat(Math.max(1, s.level))} ${s.heading}` : '';
    reason = [heading, s.prose].filter(Boolean).join('\n\n') || `Rule ${d.matched.id} in ${d.matched.file}.`;
  } else if (d.rule === '(default)') {
    reason = `No rule matches ${input.action}, so the default of policy "${policy.default?.policy ?? policy.policy}" applies.`;
  } else {
    reason = `No rule matches ${input.action} and the policy sets no default, so the action needs approval.`;
  }
  return { verdict: d.effect, rule_id: d.rule, approvers: d.approvers, reason, policy: policy.policy, digest: policy.digest };
}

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
        action: z.string().min(1).describe('Action key, for example shell.exec, git.push or code.deploy.prod'),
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
