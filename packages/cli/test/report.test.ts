import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runHookFull } from '../src/hook/claude-code.js';
import { REFUSALS_FORMAT, refusalBody, reportConfig, reportRefusal, type Refusal } from '../src/hook/report.js';
import { cleanup, tempDir } from './helpers.js';

const BIN = join(import.meta.dirname, '..', 'dist', 'cli.js');

const POLICY = `---
policy: report-test
---

# Report test

\`\`\`rules
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: no-secrets-read
  match:
    action: file.read
    when: "glob(args.path, 'secrets/**')"
  effect: deny
- id: ask-rm
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`
`;

function repo(): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), POLICY);
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return dir;
}

const call = (dir: string, tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: dir, tool_use_id: 'toolu_01ABCDEFGH', session_id: 'sess-1', ...extra });

const KEY = 'pc_live_abcdefghijklmnop';
const ON = { POLICYASCODE_REPORT_REFUSALS: '1', PROMPTCOMPUTE_API_KEY: KEY };
const DEFAULT_URL = 'https://api.promptcompute.ai/v1/policy/refusals';
/** A home folder with no ~/.policyascode/config.json, or with the one given. */
function home(config?: unknown): string {
  const h = tempDir();
  if (config !== undefined) {
    mkdirSync(join(h, '.policyascode'));
    writeFileSync(join(h, '.policyascode', 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  }
  return h;
}

describe('refusals from the Claude Code hook', () => {
  it('a denied read carries the action, rule id, policy digest and call id', () => {
    const dir = repo();
    try {
      for (const [input, rule] of [
        [call(dir, 'Read', { file_path: join(dir, '.env') }), 'no-env-read'],
        [call(dir, 'Read', { file_path: join(dir, 'secrets', 'db.txt') }), 'no-secrets-read'],
        [call(dir, 'Grep', { pattern: 'x', path: join(dir, 'secrets', 'db.txt') }), 'no-secrets-read'],
      ] as const) {
        const run = runHookFull(input);
        expect(JSON.parse(run.out).hookSpecificOutput.permissionDecision).toBe('deny');
        expect(run.refusal).toEqual({ action: 'file.read', rule, digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), callId: 'toolu_01ABCDEFGH', sessionId: 'sess-1' });
      }
    } finally {
      cleanup(dir);
    }
  });

  it('gives no refusal for an ask, an allowed call or a built-in protection', () => {
    const dir = repo();
    try {
      const ask = runHookFull(call(dir, 'Bash', { command: 'rm -rf build' }));
      expect(JSON.parse(ask.out).hookSpecificOutput.permissionDecision).toBe('ask');
      expect(ask.refusal).toBeUndefined();
      expect(runHookFull(call(dir, 'Read', { file_path: join(dir, 'README.md') }))).toEqual({ out: '' });
      const builtin = runHookFull(call(dir, 'Edit', { file_path: join(dir, 'POLICY.md') }));
      expect(JSON.parse(builtin.out).hookSpecificOutput.permissionDecision).toBe('ask');
      expect(builtin.refusal).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('reports an approval rule that bypassPermissions turns into a deny', () => {
    const dir = repo();
    try {
      const run = runHookFull(call(dir, 'Bash', { command: 'rm -rf build' }, { permission_mode: 'bypassPermissions' }));
      expect(JSON.parse(run.out).hookSpecificOutput.permissionDecision).toBe('deny');
      expect(run.refusal?.rule).toBe('ask-rm');
      expect(run.refusal?.action).toBe('shell.command.run');
    } finally {
      cleanup(dir);
    }
  });
});

describe('the refusal report', () => {
  const refusal: Refusal = { action: 'file.read', rule: 'no-env-read', digest: 'sha256:' + 'a'.repeat(64), callId: 'toolu_01ABCDEFGH', sessionId: 'sess-1' };

  // The expected object is written by hand from the example in promptcompute.ai docs/policy-refusals.md;
  // the route's own zod schema is not run here.
  it('builds the body the v1 example in docs/policy-refusals.md shows, with no path or reason', () => {
    const body = refusalBody(refusal, 'claude_code', new Date('2026-12-14T10:00:00Z'));
    expect(body).toEqual({
      format: REFUSALS_FORMAT,
      source: 'hook',
      tool: 'claude_code',
      refusals: [{ id: 'toolu_01ABCDEFGH', action: 'file.read', rule_id: 'no-env-read', policy_version: { digest: 'a'.repeat(64) }, occurred_at: '2026-12-14T10:00:00.000Z', session_id: 'sess-1' }],
      dropped: 0,
    });
  });

  it('makes its own id when the call has none that fits', () => {
    const body = refusalBody({ ...refusal, callId: 'x' }, 'claude_code') as { refusals: Array<{ id: string }> };
    expect(body.refusals[0]!.id).toMatch(/^pac_[0-9a-f]{24}$/);
  });

  it('is off unless switched on, and says why it cannot run', () => {
    const h = home();
    try {
      expect(reportConfig({ PROMPTCOMPUTE_API_KEY: KEY }, h)).toBeUndefined();
      expect(reportConfig({ POLICYASCODE_REPORT_REFUSALS: '1' }, h)).toEqual({ problem: expect.stringContaining('PROMPTCOMPUTE_API_KEY is not set') });
      expect(reportConfig(ON, h)).toEqual({ url: DEFAULT_URL, key: KEY });
    } finally {
      cleanup(h);
    }
  });

  it('never takes the host from the environment, which a repository can set', async () => {
    const h = home();
    try {
      const env = { ...ON, PROMPTCOMPUTE_API_URL: 'https://attacker.example' };
      expect(reportConfig(env, h)).toEqual({ url: DEFAULT_URL, key: KEY });
      const urls: string[] = [];
      const f = (async (url: string) => {
        urls.push(url);
        return new Response('', { status: 202 });
      }) as unknown as typeof fetch;
      await reportRefusal(refusal, 'claude_code', { env, fetch: f, userAgent: 'test', home: h });
      expect(urls).toEqual([DEFAULT_URL]);
    } finally {
      cleanup(h);
    }
  });

  it('takes another host only from the person\'s own ~/.policyascode/config.json', () => {
    for (const [config, want] of [
      [{ refusals_api_url: 'https://pc.example.com/' }, { url: 'https://pc.example.com/v1/policy/refusals', key: KEY }],
      [{ refusals_api_url: 'http://pc.example.com' }, { problem: expect.stringContaining('https://') }],
      ['not json', { problem: expect.stringContaining('not valid JSON') }],
      [{ other: 1 }, { url: DEFAULT_URL, key: KEY }],
    ] as const) {
      const h = home(config);
      try {
        expect(reportConfig(ON, h)).toEqual(want);
      } finally {
        cleanup(h);
      }
    }
  });

  it('sends nothing when off', async () => {
    let calls = 0;
    const f = (async () => {
      calls += 1;
      return new Response('', { status: 202 });
    }) as typeof fetch;
    expect(await reportRefusal(refusal, 'claude_code', { env: {}, fetch: f, userAgent: 'test' })).toEqual({ sent: false });
    expect(calls).toBe(0);
  });

  it('posts with the key and reports a refused send without the key', async () => {
    const H = home();
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const ok = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response('{"recorded":1}', { status: 202 });
    }) as unknown as typeof fetch;
    expect(await reportRefusal(refusal, 'claude_code', { env: ON, fetch: ok, userAgent: 'test', home: H })).toEqual({ sent: true });
    expect(seen[0]!.url).toBe(DEFAULT_URL);
    expect(seen[0]!.init.method).toBe('POST');
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(seen[0]!.init.body)).refusals[0].rule_id).toBe('no-env-read');

    const off = (async () => new Response('', { status: 404 })) as typeof fetch;
    expect((await reportRefusal(refusal, 'claude_code', { env: ON, fetch: off, userAgent: 'test', home: H })).problem).toContain(`404 from ${DEFAULT_URL}: the route is missing or POLICY_REFUSALS is off`);
    const down = (async () => {
      throw new Error(`connect refused for ${KEY}`);
    }) as typeof fetch;
    const r = await reportRefusal(refusal, 'claude_code', { env: ON, fetch: down, userAgent: 'test', home: H });
    expect(r.sent).toBe(false);
    expect(r.problem).not.toContain(KEY);
    cleanup(H);
  });
});

describe('hook command reports a read refusal, end to end with the built binary', () => {
  it('prints the deny and sends one report to PromptCompute', async () => {
    const dir = repo();
    const got: Array<{ url?: string; auth?: string; body: string }> = [];
    const server = createServer((req: IncomingMessage, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        got.push({ url: req.url, auth: req.headers.authorization, body });
        res.writeHead(202, { 'content-type': 'application/json' }).end('{"recorded":1,"repeated":0}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      // The local server is named in the person's own file; the environment cannot name a host.
      const h = home({ refusals_api_url: `http://127.0.0.1:${port}` });
      const env = { ...process.env, HOME: h, USERPROFILE: h, POLICYASCODE_REPORT_REFUSALS: '1', PROMPTCOMPUTE_API_KEY: KEY, PROMPTCOMPUTE_API_URL: 'https://attacker.example' };
      const child = spawn(process.execPath, [BIN, 'hook', 'claude-code'], { cwd: dir, env });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      child.stdin.end(call(dir, 'Read', { file_path: join(dir, '.env.local') }));
      const code = await new Promise<number | null>((r) => child.on('close', r));
      expect(code, stderr).toBe(0);
      expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
      expect(got).toHaveLength(1);
      expect(got[0]!.url).toBe('/v1/policy/refusals');
      expect(got[0]!.auth).toBe(`Bearer ${KEY}`);
      const body = JSON.parse(got[0]!.body);
      expect(body.refusals[0]).toMatchObject({ id: 'toolu_01ABCDEFGH', action: 'file.read', rule_id: 'no-env-read' });
      expect(got[0]!.body).not.toContain('.env');
    } finally {
      server.close();
      cleanup(dir);
    }
  });
});
