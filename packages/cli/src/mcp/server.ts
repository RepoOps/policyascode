import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { explain } from '../explain.js';
import { canonicalAction } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { renderBody } from '../targets/common.js';
import type { MergedPolicy } from '../types.js';

export { explain, type ExplainInput, type ExplainResult } from '../explain.js';

export interface ServerOptions {
  cwd: string;
  file?: string;
  version: string;
  /** The word a spec 0.2 policy reads as `env` when a question names none (--env). */
  env?: string;
  /** mcp --connect: ask PromptReports' policy_explain for the live org policy, and fall back to POLICY.md. */
  connect?: OrgPolicySource;
}

/** Where the live org policy comes from. ask() throws when it cannot answer. */
export interface OrgPolicySource {
  /** The host, for the note on a fallback answer. */
  label: string;
  ask(input: { action: string; args: Record<string, unknown>; agent?: string; workflow?: string }): Promise<Record<string, unknown>>;
}

/** Build the MCP server. It reads POLICY.md from disk on each request, so edits show up at once. */
export function createPolicyServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: 'policyascode', version: opts.version });
  const load = () => loadPolicy(opts.file ?? 'POLICY.md', { cwd: opts.cwd });
  const problems = (p: MergedPolicy) =>
    p.diagnostics.filter((d) => d.severity === 'error').map((d) => formatDiagnostic(d)).join('\n');

  type Local = { ok: true; result: Record<string, unknown> } | { ok: false; error: string };
  const answerLocal = (input: { action: string; args?: Record<string, unknown>; env?: Record<string, unknown> | string; context?: Record<string, unknown> }): Local => {
    const policy = load();
    if (hasErrors(policy)) return { ok: false, error: `POLICY.md has errors:\n${problems(policy)}` };
    // --env names the environment this server runs in, so a caller cannot change it.
    const env = opts.env ?? input.env;
    if (policy.spec !== '0.1' && env !== undefined && typeof env !== 'string') {
      return { ok: false, error: 'env is a word in this spec 0.2 POLICY.md, such as production. Send the map as context.' };
    }
    return { ok: true, result: explain(policy, { action: input.action, args: input.args ?? {}, ...(env !== undefined ? { env } : {}), ...(input.context ? { context: input.context } : {}) }) as unknown as Record<string, unknown> };
  };
  const answer = (value: Record<string, unknown>) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  });

  if (!opts.connect) {
    server.registerTool(
      'policy_explain',
      {
        title: 'Explain what POLICY.md decides for an action',
        description:
          'Evaluate an action against the merged POLICY.md in this repository. Returns the verdict (auto_approve, require_approval or deny), the rule that decided it, the approvers, the prose of the section the rule sits in, the policy name and its digest. Read only.',
        inputSchema: {
          action: z.string().min(1).describe('Action key, for example shell.command.run, code.branch.push or code.deploy.production'),
          args: z.record(z.string(), z.unknown()).optional().describe('Arguments of the action, read by match.when as args.<name>'),
          env: z.union([z.string(), z.record(z.string(), z.unknown())]).optional().describe('For a spec 0.2 POLICY.md, a word such as production or test. For a 0.1 file, a map of facts read as env.<name>'),
          context: z.record(z.string(), z.unknown()).optional().describe('Facts about where the action runs, read by a spec 0.2 POLICY.md as context.<name>'),
        },
        annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true, destructiveHint: false },
      },
      async ({ action, args, env, context }) => {
        const r = answerLocal({ action, ...(args ? { args } : {}), ...(env ? { env } : {}), ...(context ? { context } : {}) });
        if (!r.ok) return { isError: true, content: [{ type: 'text', text: r.error }] };
        return answer(r.result);
      },
    );
  } else {
    const org = opts.connect;
    server.registerTool(
      'policy_explain',
      {
        title: 'Explain what the organization policy decides for an action',
        description:
          `Ask the organization's live policy in PromptReports (${org.label}) what it decides for an action: verdict (allow, deny, require_approval or quarantine), the rule, the policy version and who approves. source is "org" for that answer. When PromptReports cannot answer, the answer comes from the merged POLICY.md in this repository (verdict auto_approve, require_approval or deny), with source "local" and a note saying why. Read only.`,
        inputSchema: {
          action: z.string().min(1).describe('Action key, for example code.branch.push, code.deploy.production or mcp.<server>.<tool>'),
          args: z.record(z.string(), z.unknown()).optional().describe('Arguments of the action, as you would send them'),
          env: z.union([z.string(), z.record(z.string(), z.unknown())]).optional().describe('For the local POLICY.md: a word such as production in spec 0.2, a map of facts in 0.1. The org policy does not read it'),
          context: z.record(z.string(), z.unknown()).optional().describe('Facts about where the action runs, read by a spec 0.2 POLICY.md as context.<name>; the org policy does not read it'),
          agent: z.string().max(64).optional().describe('Your agent id (agt_...) when your token names an agent'),
          workflow: z.string().max(80).optional().describe('The workflow you act in, if any'),
        },
        annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true, destructiveHint: false },
      },
      async ({ action, args, env, context, agent, workflow }) => {
        let why: string;
        try {
          const remote = await org.ask({ action: canonicalAction(action), args: args ?? {}, ...(agent ? { agent } : {}), ...(workflow ? { workflow } : {}) });
          return answer({ ...remote, source: 'org' });
        } catch (e) {
          why = (e as Error).message;
        }
        const r = answerLocal({ action, ...(args ? { args } : {}), ...(env ? { env } : {}), ...(context ? { context } : {}) });
        const note = `PromptReports did not answer (${why}), so this answer is from the local POLICY.md, not the live org policy.`;
        if (!r.ok) return { isError: true, content: [{ type: 'text', text: `${note}\n${r.error}` }] };
        return answer({ source: 'local', note, ...r.result });
      },
    );
  }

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
