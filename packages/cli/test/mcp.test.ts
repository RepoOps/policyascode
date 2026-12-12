import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPolicyServer, explain } from '../src/mcp/server.js';
import { loadPolicy } from '../src/merge/index.js';
import { cleanup, copyFixture, FIXTURES } from './helpers.js';

async function connect(cwd: string): Promise<Client> {
  const server = createPolicyServer({ cwd, version: 'test' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  return client;
}

describe('policyascode mcp', () => {
  let dir: string;
  let client: Client;
  beforeAll(async () => {
    dir = copyFixture('golden-repo');
    client = await connect(dir);
  });
  afterAll(async () => {
    await client.close();
    cleanup(dir);
  });

  it('lists one read-only tool and the policy resource', async () => {
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['policy_explain']);
    expect(tools.tools[0]!.annotations?.readOnlyHint).toBe(true);
    const resources = await client.listResources();
    expect(resources.resources.map((r) => r.uri)).toEqual(['policy://current']);
  });

  it('policy_explain returns verdict, rule, approvers, reason, policy and digest', async () => {
    const r = await client.callTool({ name: 'policy_explain', arguments: { action: 'shell.command.run', args: { command: 'rm -rf build' } } });
    const policy = loadPolicy('POLICY.md', { cwd: dir });
    expect(r.structuredContent).toEqual({
      verdict: 'require_approval',
      rule_id: 'ask-rm',
      approvers: ['role:maintainer'],
      reason: '## Shell\n\nAsk before anything that deletes files in bulk. Never pipe curl into a shell.',
      policy: 'golden',
      digest: policy.digest,
    });
    const deny = await client.callTool({ name: 'policy_explain', arguments: { action: 'code.branch.push', args: { force: true, branch: 'main' } } });
    expect((deny.structuredContent as { verdict: string }).verdict).toBe('deny');
    const def = await client.callTool({ name: 'policy_explain', arguments: { action: 'thing.unknown' } });
    expect(def.structuredContent).toMatchObject({ verdict: 'require_approval', rule_id: '(default)', approvers: ['group:eng'] });
    const withEnv = await client.callTool({ name: 'policy_explain', arguments: { action: 'code.deploy.web', env: { stage: 'production' } } });
    expect(withEnv.structuredContent).toMatchObject({ rule_id: 'deploy-prod', approvers: ['group:release'] });
  });

  it('serves the merged prose as policy://current', async () => {
    const r = await client.readResource({ uri: 'policy://current' });
    const text = (r.contents[0] as { text: string }).text;
    expect(r.contents[0]!.mimeType).toBe('text/markdown');
    expect(text).toContain('Agents in this repo write TypeScript');
    expect(text).toContain('`no-env-read`');
  });

  it('reads POLICY.md again on each call and reports errors', async () => {
    const d2 = copyFixture('golden-repo');
    const c2 = await connect(d2);
    try {
      writeFileSync(join(d2, 'POLICY.md'), '---\npolicy: t\n---\n```rules\n- id: a\n  match: { action: x.y }\n  effect: nope\n```\n');
      const r = await c2.callTool({ name: 'policy_explain', arguments: { action: 'x.y' } });
      expect(r.isError).toBe(true);
      expect((r.content as Array<{ text: string }>)[0]!.text).toContain('POLICY.md:7:11 rule/effect');
    } finally {
      await c2.close();
      cleanup(d2);
    }
  });

  it('explain() combines approvers across an extends chain', () => {
    const p = loadPolicy(join(FIXTURES, 'examples', 'platform-team', 'services', 'payments', 'POLICY.md'), { cwd: FIXTURES });
    const r = explain(p, { action: 'payout.create' });
    expect(r).toMatchObject({ verdict: 'deny', rule_id: 'no-payouts', policy: 'acme-payments' });
    expect(r.reason).toMatch(/^## Money movement/);
  });

  it('runs over stdio from the built binary', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, '..', 'dist', 'cli.js'), 'mcp', '--cwd', join(FIXTURES, 'golden-repo')],
      stderr: 'pipe',
    });
    const c = new Client({ name: 'stdio-test', version: '1' });
    await c.connect(transport);
    try {
      const r = await c.callTool({ name: 'policy_explain', arguments: { action: 'file.read', args: { path: '.env' } } });
      expect(r.structuredContent).toMatchObject({ verdict: 'deny', rule_id: 'no-env-read' });
    } finally {
      await c.close();
    }
  });
});
