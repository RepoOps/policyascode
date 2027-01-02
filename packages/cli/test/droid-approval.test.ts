import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELD_DIR, runDroidHookWithApprovals, type DroidApprovalContext } from '../src/hook/droid-approval.js';
import { tempDir } from './helpers.js';

const POLICY = `---
policy: "t"
spec: "0.2"
default:
  effect: auto_approve
---

# t

\`\`\`rules
- id: ask-before-rm-rf
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: ask-before-refund
  match:
    action: mcp.billing.refund
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`
`;

interface Row {
  id: string;
  status: string;
  action: unknown;
  args: unknown;
}

/** A PromptCompute that keeps requests by idempotency key, as POST /v1/approvals does. */
function server() {
  const rows: Row[] = [];
  const keys = new Map<string, Row>();
  const calls: string[] = [];
  let down = false;
  // POST /v1/approvals/{id}/use: 'off' is a server without the route, 'on' spends once, a number fails.
  let single: 'off' | 'on' | number = 'off';
  const used = new Set<string>();
  const fail = (status: number, code: string, message: string, detail?: string) =>
    new Response(JSON.stringify({ error: { code, message, ...(detail ? { details: { code: detail } } : {}) } }), { status });
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
    if (down) throw new Error('getaddrinfo ENOTFOUND api.promptcompute.ai');
    const use = /\/v1\/approvals\/([^/]+)\/use$/.exec(String(url));
    if (use) {
      if (single === 'off') return fail(404, 'not_found', 'Not found');
      if (typeof single === 'number') return fail(single, 'internal', 'boom');
      const row = rows.find((r) => r.id === use[1]);
      const body = JSON.parse(String(init!.body)) as { action: string; args: unknown };
      if (!row) return fail(404, 'not_found', 'Approval request not found');
      if (body.action !== row.action || JSON.stringify(body.args) !== JSON.stringify(row.args)) return fail(409, 'conflict', 'other call', 'approval_mismatch');
      if (used.has(row.id)) return fail(409, 'conflict', 'used', 'approval_used');
      used.add(row.id);
      return new Response(JSON.stringify({ id: row.id, status: 'approved', used_at: '2027-01-01T00:00:00.000Z' }));
    }
    if (init?.method === 'POST') {
      const key = (init.headers as Record<string, string>)['idempotency-key']!;
      let row = keys.get(key);
      if (!row) {
        const body = JSON.parse(String(init.body)) as { action: string; args: unknown };
        row = { id: `apr_${rows.length + 1}aaaa`, status: 'pending', action: body.action, args: body.args };
        rows.push(row);
        keys.set(key, row);
      }
      return new Response(JSON.stringify(row), { status: 201 });
    }
    const row = rows.find((r) => String(url).endsWith(r.id));
    return row ? new Response(JSON.stringify(row)) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { rows, calls, used, fetch: fetcher, setDown: (v: boolean) => (down = v), setSingle: (v: 'off' | 'on' | number) => (single = v) };
}

function setup(connected = true) {
  const root = tempDir();
  const home = tempDir();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(root, 'POLICY.md'), POLICY);
  if (connected) {
    mkdirSync(join(root, '.policyascode'));
    writeFileSync(join(root, '.policyascode', 'connection.json'), JSON.stringify({ format: 'policyascode-connection/v1', org: 'org_1', env: 'production' }));
  }
  const pc = server();
  const ctx: DroidApprovalContext = { env: { PROMPTCOMPUTE_API_KEY: 'pc_test_abcdefghijklmnopqrstuvwxyz' }, home, fetch: pc.fetch, userAgent: 'test' };
  const call = async (tool_name: string, tool_input: unknown, over: Partial<DroidApprovalContext> = {}) => {
    const r = await runDroidHookWithApprovals(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', cwd: root, tool_name, tool_input }), {}, { ...ctx, ...over });
    const out = r.out ? (JSON.parse(r.out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput : undefined;
    return { code: r.code ?? 0, decision: out?.permissionDecision, reason: out?.permissionDecisionReason ?? '' };
  };
  const run = (command: string, extra: Record<string, unknown> = {}, over: Partial<DroidApprovalContext> = {}) => call('Execute', { command, ...extra }, over);
  return { root, home, pc, run, call };
}

describe('a held Droid call in a connected repo', () => {
  it('files one request, names it, and passes once after approval', async () => {
    const { pc, run } = setup();
    const first = await run('rm -rf dist', { summary: 'clean', riskLevel: 'high' });
    expect(first).toMatchObject({ code: 2, decision: 'deny' });
    expect(first.reason).toContain('apr_1aaaa');
    // The model words its summary anew: the same call, and no second request.
    const again = await run('rm -rf dist', { summary: 'remove the build folder' });
    expect(again.reason).toContain('apr_1aaaa');
    expect(pc.rows).toHaveLength(1);
    pc.rows[0]!.status = 'approved';
    expect(await run('rm -rf dist')).toMatchObject({ code: 0, decision: 'allow' });
    const after = await run('rm -rf dist');
    expect(after).toMatchObject({ code: 2, decision: 'deny' });
    expect(after.reason).toContain('apr_2aaaa');
    expect(pc.rows).toHaveLength(2);
  });

  it('spends the approval in PromptCompute before it allows the call, and asks again once it is spent', async () => {
    const { pc, home, run } = setup();
    pc.setSingle('on');
    await run('rm -rf dist');
    pc.rows[0]!.status = 'approved';
    // A copy of the state file, as on a second machine: the server has the last word.
    const dir = join(home, HELD_DIR);
    const name = readdirSync(dir)[0]!;
    const copy = readFileSync(join(dir, name), 'utf8');
    expect(await run('rm -rf dist')).toMatchObject({ code: 0, decision: 'allow' });
    expect([...pc.used]).toEqual(['apr_1aaaa']);
    writeFileSync(join(dir, name), copy);
    const again = await run('rm -rf dist');
    expect(again).toMatchObject({ code: 2, decision: 'deny' });
    expect(again.reason).toContain('apr_2aaaa');
    expect(pc.rows).toHaveLength(2);
  });

  it('stays denied, and keeps the approval, when the use call fails', async () => {
    const { pc, run } = setup();
    pc.setSingle(500);
    await run('rm -rf dist');
    pc.rows[0]!.status = 'approved';
    const failed = await run('rm -rf dist');
    expect(failed.decision).toBe('deny');
    expect(failed.reason).toContain('answered 500');
    pc.setSingle('on');
    expect((await run('rm -rf dist')).decision).toBe('allow');
    expect(pc.rows).toHaveLength(1);
  });

  it('names the page where a person decides, and no link that is not a plain https address', async () => {
    const link = 'https://app.promptcompute.ai/approvals/apr_1aaaa';
    for (const [url, shown] of [[link, true], ['javascript:alert(1)', false], ['https://x.example/a b', false], ['https://user@x.example/', false]] as const) {
      const { pc, run } = setup();
      await run('rm -rf dist');
      Object.assign(pc.rows[0]!, { decide_url: url });
      expect((await run('rm -rf dist')).reason.includes(url)).toBe(shown);
    }
  });

  it('asks again when an argument changes, and keeps the file contents home', async () => {
    const { pc, run } = setup();
    await run('rm -rf dist');
    pc.rows[0]!.status = 'approved';
    const other = await run('rm -rf dist build');
    expect(other.decision).toBe('deny');
    expect(pc.rows).toHaveLength(2);
    expect(Object.keys(pc.rows[0]!.args as object).sort()).toEqual(['command', 'input_sha256', 'tool']);
  });

  it('binds every argument of an MCP call, also one named description, summary or riskLevel', async () => {
    for (const field of ['description', 'summary', 'riskLevel', 'risk_level', 'riskLevelReason']) {
      const { pc, call } = setup();
      await call('billing__refund', { amount: 5, [field]: 'order 1' });
      pc.rows[0]!.status = 'approved';
      expect((await call('billing__refund', { amount: 5, [field]: 'order 2' })).decision, field).toBe('deny');
      expect(pc.rows, field).toHaveLength(2);
      expect((await call('billing__refund', { amount: 5, [field]: 'order 1' })).decision, field).toBe('allow');
    }
  });

  it('shows the approver the arguments of an MCP call, without secrets and with long text cut', async () => {
    const { pc, call } = setup();
    await call('billing__refund', { amount: 5, description: 'order 1', note: 'x'.repeat(5000), zone: { to: 'acct_9', apiKey: 'hunter2' }, hint: 'Bearer abcdefghijklmnop' });
    const args = pc.rows[0]!.args as { arguments: string };
    expect(JSON.parse(args.arguments)).toEqual({ amount: 5, description: 'order 1', note: `${'x'.repeat(1000)} [cut]`, zone: { to: 'acct_9', apiKey: '[redacted]' }, hint: '[redacted]' });
  });

  it('does not pass auto_approved, an edited approval, a rejection or an approval of another call', async () => {
    for (const status of ['auto_approved', 'approved_with_edits', 'rejected']) {
      const { pc, run } = setup();
      await run('rm -rf dist');
      pc.rows[0]!.status = status;
      expect((await run('rm -rf dist')).decision).toBe('deny');
    }
    const { pc, run } = setup();
    await run('rm -rf dist');
    pc.rows[0]!.status = 'approved';
    pc.rows[0]!.args = { command: 'rm -rf /' };
    expect((await run('rm -rf dist')).decision).toBe('deny');
  });

  it('remembers a rejection without filing again', async () => {
    const { pc, run } = setup();
    await run('rm -rf dist');
    pc.rows[0]!.status = 'rejected';
    await run('rm -rf dist');
    expect((await run('rm -rf dist')).reason).toContain('was rejected');
    expect(pc.rows).toHaveLength(1);
  });

  it('files a new request for an expired one', async () => {
    const { pc, run } = setup();
    await run('rm -rf dist');
    pc.rows[0]!.status = 'expired';
    expect((await run('rm -rf dist')).reason).toContain('apr_2aaaa');
  });

  it('denies when PromptCompute cannot be reached, then finds the same request with the same key', async () => {
    const { pc, run, home } = setup();
    pc.setDown(true);
    const off = await run('rm -rf dist');
    expect(off.decision).toBe('deny');
    expect(off.reason).toContain('could not be filed');
    expect(readdirSync(join(home, HELD_DIR))).toHaveLength(1);
    pc.setDown(false);
    expect((await run('rm -rf dist')).reason).toContain('apr_1aaaa');
  });

  it('says why when no key is set, and never files a deny rule', async () => {
    const { pc, run } = setup();
    expect((await run('rm -rf dist', {}, { env: {} })).reason).toContain('PROMPTCOMPUTE_API_KEY is not set');
    expect((await run('npm publish')).decision).toBe('deny');
    expect(pc.calls).toEqual([]);
  });

  it('files nothing for a protected file, which no rule names', async () => {
    const { pc, run } = setup();
    expect((await run('rm -rf POLICY.md')).decision).toBe('deny');
    expect(pc.calls).toEqual([]);
  });

  it('behaves as before in a repo that is not connected', async () => {
    const { pc, run } = setup(false);
    const r = await run('rm -rf dist');
    expect(r).toMatchObject({ code: 2, decision: 'deny' });
    expect(r.reason).toContain('a Droid hook cannot ask');
    expect(pc.calls).toEqual([]);
  });
});
