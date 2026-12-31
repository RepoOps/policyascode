import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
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
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
    if (down) throw new Error('getaddrinfo ENOTFOUND api.promptcompute.ai');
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
  return { rows, calls, fetch: fetcher, setDown: (v: boolean) => (down = v) };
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
  const run = async (command: string, extra: Record<string, unknown> = {}, over: Partial<DroidApprovalContext> = {}) => {
    const r = await runDroidHookWithApprovals(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', cwd: root, tool_name: 'Execute', tool_input: { command, ...extra } }), {}, { ...ctx, ...over });
    const out = r.out ? (JSON.parse(r.out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput : undefined;
    return { code: r.code ?? 0, decision: out?.permissionDecision, reason: out?.permissionDecisionReason ?? '' };
  };
  return { root, home, pc, run };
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

  it('asks again when an argument changes, and keeps the file contents home', async () => {
    const { pc, run } = setup();
    await run('rm -rf dist');
    pc.rows[0]!.status = 'approved';
    const other = await run('rm -rf dist build');
    expect(other.decision).toBe('deny');
    expect(pc.rows).toHaveLength(2);
    expect(Object.keys(pc.rows[0]!.args as object).sort()).toEqual(['command', 'input_sha256', 'tool']);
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
