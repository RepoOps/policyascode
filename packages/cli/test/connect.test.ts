// init --from-org (PromptCompute's GET /v1/policies/export) and mcp --connect (PromptReports'
// policy_explain). Both talk to local stand-ins over real HTTP, so the request the CLI sends is
// what is checked: the path, the bearer key, and that the key is never written or printed.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { initFromOrgCommand } from '../src/commands/init-org.js';
import { checkExport, ConnectError } from '../src/connect/promptcompute.js';
import { promptReportsPolicySource } from '../src/connect/promptreports.js';
import { createPolicyServer, type OrgPolicySource } from '../src/mcp/server.js';
import { cleanup, cli, copyFixture, FIXTURES, tempDir } from './helpers.js';

const KEY = 'pc_live_test_key_do_not_print';
const TOKEN = 'pr_token_test_do_not_print';

// What PromptCompute's exporter writes (packages/policy/src/policy-export.ts in promptcompute.ai).
const POLICY_MD = `---
policy: production
spec: "0.1"
default:
  effect: require_approval
  approvers: [role:owner, role:admin, role:approver]
---

# production

Written by PromptCompute from the production environment's current settings, policy version 7. Rules are checked in order and the first match decides.

1 rule(s) need more than POLICY.md 0.1 can say and are only in policy.yaml: verified-agents.

\`\`\`rules
- id: refunds
  match:
    action: payment.refund
    when: "args.amount <= 100"
  effect: auto_approve
- id: no-force-push
  match:
    action: code.branch.push
    when: "args.force"
  effect: deny
\`\`\`

## Tests

\`\`\`tests
- action: payment.refund
  args: { amount: 50 }
  expect: auto_approve
- action: code.branch.push
  args: { force: true }
  expect: deny
\`\`\`
`;

const EXPORT = {
  format: 'promptcompute-policy-export/v1',
  policy_version: { id: 'pv_123', number: 7 },
  env: 'production',
  policy_yaml: '# Written by PromptCompute\nname: production\n',
  policy_md: POLICY_MD,
  left_out: [{ rule: 'verified-agents', reason: 'its condition reads agent, and POLICY.md 0.1 reads only args and env' }],
  changed: [{ rule: 'refunds', change: 'risk medium left out; POLICY.md 0.1 takes high or critical' }],
  sections: ['agent_policy', 'spend'],
};

interface Seen {
  method?: string;
  url?: string;
  auth?: string;
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; url: string }> {
  return new Promise((ok) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name));
}

describe('init --from-org', () => {
  let api: { server: Server; url: string };
  let seen: Seen = {};
  let reply: { status: number; body: unknown } = { status: 200, body: EXPORT };
  beforeAll(async () => {
    api = await listen((req, res) => {
      seen = { method: req.method!, url: req.url!, auth: req.headers.authorization! };
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
    });
  });
  afterAll(() => api.server.close());
  afterEach(() => {
    reply = { status: 200, body: EXPORT };
    seen = {};
    vi.unstubAllEnvs();
  });

  const run = async (dir: string, env: Record<string, string | undefined>, extra: { key?: string } = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await initFromOrgCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => err.push(l) }, env: { PROMPTCOMPUTE_API_URL: api.url, ...env }, ...extra });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('writes policy_md from GET /v1/policies/export with the key as a bearer token, and prints what was left out and changed', async () => {
    const dir = tempDir();
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: KEY });
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(seen).toEqual({ method: 'GET', url: '/v1/policies/export', auth: `Bearer ${KEY}` });
      expect(readFileSync(join(dir, 'POLICY.md'), 'utf8')).toBe(POLICY_MD);
      expect(r.out).toContain('wrote POLICY.md from the production policy, version 7 (pv_123)');
      expect(r.out).toContain('left out 1 rule POLICY.md 0.1 cannot say with the same meaning');
      expect(r.out).toContain('  verified-agents: its condition reads agent');
      expect(r.out).toContain('changed 1 rule to fit POLICY.md 0.1:');
      expect(r.out).toContain('  refunds: risk medium left out');
      expect(r.out).toContain('settings that stay in PromptCompute and are not in POLICY.md: agent_policy, spend');
      // The key is used for the call and nowhere else.
      expect(`${r.out}\n${r.err}`).not.toContain(KEY);
      for (const f of filesUnder(dir)) expect(readFileSync(f, 'utf8')).not.toContain(KEY);
      // What it wrote passes its own tests.
      const t = await cli(['test', '--cwd', dir]);
      expect(t.code).toBe(0);
    } finally {
      cleanup(dir);
    }
  });

  it('takes the key from --key before the environment', async () => {
    const dir = tempDir();
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: 'pc_live_other' }, { key: KEY });
      expect(r.code).toBe(0);
      expect(seen.auth).toBe(`Bearer ${KEY}`);
    } finally {
      cleanup(dir);
    }
  });

  it('runs from the command line with --from-org, reading PROMPTCOMPUTE_API_KEY', async () => {
    const dir = tempDir();
    vi.stubEnv('PROMPTCOMPUTE_API_URL', api.url);
    vi.stubEnv('PROMPTCOMPUTE_API_KEY', KEY);
    try {
      const r = await cli(['init', '--from-org', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(existsSync(join(dir, 'POLICY.md'))).toBe(true);
      expect(r.out).not.toContain(KEY);
    } finally {
      cleanup(dir);
    }
  });

  it('with no key, says what to set, calls nothing and writes nothing', async () => {
    const dir = tempDir();
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: undefined });
      expect(r.code).toBe(1);
      expect(r.err).toContain('Set PROMPTCOMPUTE_API_KEY');
      expect(r.err).toContain('never stores it');
      expect(seen).toEqual({});
      expect(existsSync(join(dir, 'POLICY.md'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('never overwrites an existing POLICY.md and makes no call', async () => {
    const dir = copyFixture('golden-repo');
    try {
      const before = readFileSync(join(dir, 'POLICY.md'), 'utf8');
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: KEY });
      expect(r.code).toBe(1);
      expect(r.err).toContain('already exists');
      expect(seen).toEqual({});
      expect(readFileSync(join(dir, 'POLICY.md'), 'utf8')).toBe(before);
    } finally {
      cleanup(dir);
    }
  });

  it.each([
    [404, { error: { code: 'not_found', message: 'Not found' } }, 'POLICY_FILE is off'],
    [401, { error: { code: 'unauthorized', message: 'bad key' } }, 'did not accept the key (401)'],
    [403, { error: { code: 'forbidden', message: 'x', details: { code: 'own_key_required' } } }, "your organization's own API keys"],
    [403, { error: { code: 'insufficient_scope', message: 'x' } }, 'approvals:read'],
    [500, { error: { code: 'internal', message: 'boom' } }, 'answered 500: boom'],
  ])('a %i answer prints a plain reason and writes nothing', async (status, body, text) => {
    const dir = tempDir();
    reply = { status, body };
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: KEY });
      expect(r.code).toBe(1);
      expect(r.err).toContain(text);
      expect(r.err).not.toContain(KEY);
      expect(existsSync(join(dir, 'POLICY.md'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses an answer in another format', async () => {
    const dir = tempDir();
    reply = { status: 200, body: { ...EXPORT, format: 'promptcompute-policy-export/v2' } };
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: KEY });
      expect(r.code).toBe(1);
      expect(r.err).toContain('this version of policyascode reads promptcompute-policy-export/v1');
      expect(existsSync(join(dir, 'POLICY.md'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('says when PromptCompute cannot be reached', async () => {
    const dir = tempDir();
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: KEY, PROMPTCOMPUTE_API_URL: 'http://127.0.0.1:1' });
      expect(r.code).toBe(1);
      expect(r.err).toContain('could not reach http://127.0.0.1:1');
    } finally {
      cleanup(dir);
    }
  });

  it('reports problems in what it wrote, as validate would', async () => {
    const dir = tempDir();
    reply = { status: 200, body: { ...EXPORT, policy_md: '---\npolicy: p\nspec: "0.1"\n---\n```rules\n- id: a\n  match: { action: x.y }\n  effect: nope\n```\n' } };
    try {
      const r = await run(dir, { PROMPTCOMPUTE_API_KEY: KEY });
      expect(r.code).toBe(1);
      expect(r.err).toContain('POLICY.md:8:11 rule/effect');
    } finally {
      cleanup(dir);
    }
  });

  it('checkExport keeps only well formed list entries', () => {
    const e = checkExport({ ...EXPORT, left_out: [{ rule: 'a', reason: 'b' }, { rule: 1 }, 'x'], sections: ['spend', 3] });
    expect(e.left_out).toEqual([{ rule: 'a', reason: 'b' }]);
    expect(e.sections).toEqual(['spend']);
    expect(() => checkExport({ ...EXPORT, policy_md: '' })).toThrow(ConnectError);
  });

  it('flags go only where they work', async () => {
    expect((await cli(['build', '--from-org'])).err).toContain('--from-org works with init');
    expect((await cli(['init', '--key', 'x'])).err).toContain('--key works with init --from-org and mcp --connect');
    expect((await cli(['init', '--from-org', '--repo-only'])).err).toContain('do not go together');
  });
});

/** A stand-in for the PromptReports family MCP server: policy_explain behind a bearer token. */
async function familyHost(opts: { withTool: boolean }) {
  const calls: Array<Record<string, unknown>> = [];
  const host = await listen(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const server = new McpServer({ name: 'family', version: '1' });
    if (opts.withTool) {
      server.registerTool(
        'policy_explain',
        { inputSchema: { agent: z.string(), workflow: z.string().optional(), action: z.string(), arguments: z.record(z.string(), z.unknown()).optional() } },
        async (a) => {
          calls.push(a);
          if (a.action === 'bad') return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code: 'validation_failed', message: 'action is an action key' } }) }] };
          const v = { verdict: 'require_approval', rule: 'deploys', policy_version: { id: 'pv_9', number: 9 }, approvers: ['role:approver'], action: a.action, agent: a.agent, agent_verified: false, workflow: null, critical_class: 'code', context: [] };
          return { content: [{ type: 'text', text: JSON.stringify(v) }], structuredContent: v };
        },
      );
    } else {
      server.registerTool('list_workflows', { inputSchema: {} }, async () => ({ content: [{ type: 'text', text: '[]' }] }));
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  return { ...host, calls };
}

async function connectLocal(cwd: string, source: OrgPolicySource): Promise<Client> {
  const server = createPolicyServer({ cwd, version: 'test', connect: source });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  return client;
}

describe('mcp --connect', () => {
  let dir: string;
  beforeAll(() => {
    dir = copyFixture('golden-repo');
  });
  afterAll(() => cleanup(dir));

  it('answers from the org policy through policy_explain, sending the token, the action and its arguments', async () => {
    const host = await familyHost({ withTool: true });
    const source = promptReportsPolicySource({ url: `${host.url}/mcp`, token: TOKEN, version: 'test' });
    const client = await connectLocal(dir, source);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual(['policy_explain']);
      expect(tools.tools[0]!.annotations?.readOnlyHint).toBe(true);
      const r = await client.callTool({ name: 'policy_explain', arguments: { action: 'code.deploy.production', args: { service: 'api' }, workflow: 'release' } });
      expect(r.structuredContent).toMatchObject({ source: 'org', verdict: 'require_approval', rule: 'deploys', policy_version: { number: 9 }, approvers: ['role:approver'] });
      expect(host.calls).toEqual([{ agent: 'policyascode-mcp', action: 'code.deploy.production', workflow: 'release', arguments: { service: 'api' } }]);
      await client.callTool({ name: 'policy_explain', arguments: { action: 'code.branch.push', agent: 'agt_1' } });
      expect(host.calls[1]).toEqual({ agent: 'agt_1', action: 'code.branch.push' });
    } finally {
      await client.close();
      await source.close();
      host.server.close();
    }
  });

  it('falls back to the local POLICY.md with a note when the token is refused', async () => {
    const host = await familyHost({ withTool: true });
    const source = promptReportsPolicySource({ url: `${host.url}/mcp`, token: 'wrong', version: 'test' });
    const client = await connectLocal(dir, source);
    try {
      const r = await client.callTool({ name: 'policy_explain', arguments: { action: 'file.read', args: { path: '.env' } } });
      const s = r.structuredContent as Record<string, unknown>;
      expect(s).toMatchObject({ source: 'local', verdict: 'deny', rule_id: 'no-env-read' });
      expect(s.note).toMatch(/^PromptReports did not answer \(could not connect to .*\), so this answer is from the local POLICY\.md, not the live org policy\.$/);
      expect(host.calls).toEqual([]);
    } finally {
      await client.close();
      host.server.close();
    }
  });

  it('falls back when the server has no policy_explain (POLICY_EXPLAIN off)', async () => {
    const host = await familyHost({ withTool: false });
    const source = promptReportsPolicySource({ url: `${host.url}/mcp`, token: TOKEN, version: 'test' });
    const client = await connectLocal(dir, source);
    try {
      const r = await client.callTool({ name: 'policy_explain', arguments: { action: 'code.branch.push', args: { force: true, branch: 'main' } } });
      const s = r.structuredContent as Record<string, unknown>;
      expect(s).toMatchObject({ source: 'local', verdict: 'deny' });
      expect(s.note).toContain('no policy_explain tool for this token (POLICY_EXPLAIN may be off)');
    } finally {
      await client.close();
      await source.close();
      host.server.close();
    }
  });

  it('falls back when the server cannot be reached, and when it refuses the question', async () => {
    const down = promptReportsPolicySource({ url: 'http://127.0.0.1:1/mcp', token: TOKEN, version: 'test' });
    const c1 = await connectLocal(dir, down);
    const host = await familyHost({ withTool: true });
    const up = promptReportsPolicySource({ url: `${host.url}/mcp`, token: TOKEN, version: 'test' });
    const c2 = await connectLocal(dir, up);
    try {
      const r1 = await c1.callTool({ name: 'policy_explain', arguments: { action: 'shell.command.run', args: { command: 'rm -rf build' } } });
      expect(r1.structuredContent).toMatchObject({ source: 'local', verdict: 'require_approval', rule_id: 'ask-rm' });
      const r2 = await c2.callTool({ name: 'policy_explain', arguments: { action: 'bad' } });
      expect((r2.structuredContent as { note: string }).note).toContain('validation_failed: action is an action key');
    } finally {
      await c1.close();
      await c2.close();
      await up.close();
      host.server.close();
    }
  });

  it('without a token, says it needs PromptReports and exits 1', async () => {
    vi.stubEnv('PROMPTREPORTS_TOKEN', '');
    try {
      const r = await cli(['mcp', '--connect']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('Set PROMPTREPORTS_TOKEN');
      expect(r.err).toContain('https://promptreports.ai/signin/');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('runs over stdio from the built binary with a token', async () => {
    const host = await familyHost({ withTool: true });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, '..', 'dist', 'cli.js'), 'mcp', '--connect', '--cwd', join(FIXTURES, 'golden-repo')],
      env: { ...(process.env as Record<string, string>), PROMPTREPORTS_TOKEN: TOKEN, PROMPTREPORTS_MCP_URL: `${host.url}/mcp` },
      stderr: 'pipe',
    });
    const c = new Client({ name: 'stdio-test', version: '1' });
    await c.connect(transport);
    try {
      const r = await c.callTool({ name: 'policy_explain', arguments: { action: 'code.deploy.production' } });
      expect(r.structuredContent).toMatchObject({ source: 'org', rule: 'deploys' });
      expect(host.calls).toHaveLength(1);
    } finally {
      await c.close();
      host.server.close();
    }
  });
});

describe('the key never reaches a file the CLI writes', () => {
  it('init --from-org leaves no copy of the key in the repo or the starter', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'CLAUDE.md'), '# notes\n');
    const api = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(EXPORT));
    });
    try {
      const r = await initFromOrgCommand({ cwd: dir, io: { out: () => {}, err: () => {} }, env: { PROMPTCOMPUTE_API_URL: api.url, PROMPTCOMPUTE_API_KEY: KEY } });
      expect(r).toBe(0);
      for (const f of filesUnder(dir)) expect(readFileSync(f, 'utf8')).not.toContain(KEY);
    } finally {
      api.server.close();
      cleanup(dir);
    }
  });
});
