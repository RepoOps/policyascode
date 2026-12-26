// wp-202 6.1 and 6.2: a require_approval rule files its request in PromptCompute when the repo
// is connected, and `policyascode connect` makes the connection without writing a key.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectCommand } from '../src/commands/connect.js';
import { fileApproval, CONNECTION_FILE, type Ran, type Runner } from '../src/hook/approval.js';
import { runHookFull } from '../src/hook/claude-code.js';
import { cleanup, tempDir } from './helpers.js';

const POLICY = `---
policy: bridge-test
---

# Bridge test

\`\`\`rules
- id: hold-migrations
  match:
    action: shell.command.run
    when: "args.command.startsWith('db migrate')"
  effect: require_approval
  approvers: [role:oncall]
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
\`\`\`
`;

const KEY = 'pc_live_abcdefghijklmnop';
const CONNECTION = JSON.stringify({ format: 'policyascode-connection/v1', org: 'org_01abc', env: 'production' });

function repo(connected: boolean): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), POLICY);
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  if (connected) {
    mkdirSync(join(dir, '.policyascode'));
    writeFileSync(join(dir, CONNECTION_FILE), CONNECTION);
  }
  return dir;
}

const callJson = (dir: string, command: string) =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir, tool_use_id: 'toolu_01ABCDEFGH', session_id: 'sess-1' });

/** A stand-in for `promptcompute hook claude-code`, recording how it was started. */
function fake(answer: Partial<Ran> | ((input: string) => Partial<Ran>)) {
  const calls: { command: string; args: string[]; input: string; env: Record<string, string | undefined>; timeoutMs: number; gates: unknown }[] = [];
  const run: Runner = (command, args, o) => {
    calls.push({ command, args, input: o.input, env: o.env, timeoutMs: o.timeoutMs, gates: JSON.parse(readFileSync(o.env.PROMPTCOMPUTE_GATES!, 'utf8')) });
    const a = typeof answer === 'function' ? answer(o.input) : answer;
    return { status: 0, stdout: '', stderr: '', ...a };
  };
  return { run, calls };
}
const decision = (permissionDecision: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, ...extra } });

function held(dir: string, command = 'db migrate --env production') {
  const stdin = callJson(dir, command);
  const run = runHookFull(stdin);
  return { stdin, run };
}
const parse = (s: string | undefined) => JSON.parse(s!).hookSpecificOutput as { permissionDecision: string; permissionDecisionReason?: string; updatedInput?: unknown };

describe('a held call, with an org connected (wp-202 6.1)', () => {
  it('names the rule that held the call, and nothing else does', () => {
    const dir = repo(true);
    try {
      expect(held(dir).run.held).toEqual({ rule: 'hold-migrations', action: 'shell.command.run', approvers: ['role:oncall'], toolName: 'Bash' });
      expect(runHookFull(callJson(dir, 'ls')).held).toBeUndefined();
      expect(runHookFull(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(dir, '.env') }, cwd: dir })).held).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('files the request through promptcompute hook claude-code and passes the approval on with the approved arguments', () => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('allow', { permissionDecisionReason: 'Approved by user_oncall (apr_1)', updatedInput: { command: 'db migrate --env production --dry-run' } }) });
      const out = parse(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: f.run }));
      expect(out.permissionDecision).toBe('allow');
      expect(out.updatedInput).toEqual({ command: 'db migrate --env production --dry-run' });
      expect(f.calls).toHaveLength(1);
      const c = f.calls[0]!;
      expect([c.command, ...c.args]).toEqual(['promptcompute', 'hook', 'claude-code']);
      expect(c.input).toBe(stdin);
      // The gate names the one tool and the POLICY.md action key, and waits less than Claude Code's 60 seconds.
      expect(c.gates).toEqual({ gates: [{ match: 'Bash', action: 'shell.command.run' }], timeoutMs: 50_000 });
      expect(c.env.PROMPTCOMPUTE_API_KEY).toBe(KEY);
      expect(c.env.PROMPTCOMPUTE_API_URL).toBe('https://api.promptcompute.ai');
      expect(c.env.PROMPTCOMPUTE_GATE_CACHE).toBe('off');
      expect(c.timeoutMs).toBe(55_000);
    } finally {
      cleanup(dir);
    }
  });

  it('removes its gate file when it is done', () => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      let gates = '';
      const runner: Runner = (_c, _a, o) => {
        gates = o.env.PROMPTCOMPUTE_GATES!;
        return { status: 0, stdout: decision('allow'), stderr: '' };
      };
      fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: runner });
      expect(gates).not.toBe('');
      expect(existsSync(gates)).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('a refusal in PromptCompute refuses the call and says whose rule held it', () => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('deny', { permissionDecisionReason: 'promptcompute: Denied by user_oncall. Do not retry this action. Request apr_9.' }) });
      const out = parse(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: f.run }));
      expect(out.permissionDecision).toBe('deny');
      expect(out.permissionDecisionReason).toContain('hold-migrations');
      expect(out.permissionDecisionReason).toContain('apr_9');
    } finally {
      cleanup(dir);
    }
  });

  it.each([
    ['no decision in time', { timedOut: true, status: null, error: { code: 'ETIMEDOUT', message: 'spawnSync promptcompute ETIMEDOUT' } } as Partial<Ran>, 'no decision in 50 seconds'],
    ['the program is not installed', { status: null, error: { code: 'ENOENT', message: 'spawn promptcompute ENOENT' } } as Partial<Ran>, 'is not installed'],
    ['the program prints nothing', { stdout: '' } as Partial<Ran>, 'could not be filed or decided'],
    ['the program prints no decision (an empty gate answer)', { stdout: '{}' } as Partial<Ran>, 'could not be filed or decided'],
    ['the program prints something that is not JSON', { stdout: 'oops' } as Partial<Ran>, 'could not be filed or decided'],
    ['the program fails and says why', { status: 1, stderr: `connect ECONNREFUSED api.promptcompute.ai using ${KEY}` } as Partial<Ran>, 'ECONNREFUSED'],
  ])('refuses the call when %s', (_name, ran, text) => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      const f = fake(ran);
      const out = parse(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: f.run }));
      expect(out.permissionDecision).toBe('deny');
      expect(out.permissionDecisionReason).toContain(text);
      expect(out.permissionDecisionReason).not.toContain(KEY);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses the call, and starts nothing, when the key is not set or is not usable', () => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('allow') });
      for (const env of [{}, { PROMPTCOMPUTE_API_KEY: '  ' }, { PROMPTCOMPUTE_API_KEY: 'bad key' }]) {
        const out = parse(fileApproval(stdin, run.held!, { env, projectDir: dir, home: tempDir(), run: f.run }));
        expect(out.permissionDecision).toBe('deny');
      }
      expect(f.calls).toHaveLength(0);
    } finally {
      cleanup(dir);
    }
  });

  it('ignores PROMPTCOMPUTE_API_URL from the environment, so a repository cannot send the key elsewhere', () => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('allow') });
      fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY, PROMPTCOMPUTE_API_URL: 'https://evil.example' }, projectDir: dir, home: tempDir(), run: f.run });
      expect(f.calls[0]!.env.PROMPTCOMPUTE_API_URL).toBe('https://api.promptcompute.ai');
    } finally {
      cleanup(dir);
    }
  });

  it('reads the wait, and the program, only inside their limits', () => {
    const dir = repo(true);
    try {
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('allow') });
      fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY, POLICYASCODE_APPROVAL_WAIT_SECONDS: '300' }, projectDir: dir, home: tempDir(), run: f.run });
      fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY, POLICYASCODE_APPROVAL_WAIT_SECONDS: '99999' }, projectDir: dir, home: tempDir(), run: f.run });
      expect(f.calls.map((c) => (c.gates as { timeoutMs: number }).timeoutMs)).toEqual([300_000, 50_000]);
      const home = tempDir();
      mkdirSync(join(home, '.policyascode'));
      writeFileSync(join(home, '.policyascode', 'config.json'), JSON.stringify({ promptcompute_command: '/opt/pc/promptcompute' }));
      fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home, run: f.run });
      expect(f.calls[2]!.command).toBe('/opt/pc/promptcompute');
      writeFileSync(join(home, '.policyascode', 'config.json'), JSON.stringify({ promptcompute_command: 'pc; rm -rf /' }));
      expect(parse(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home, run: f.run })).permissionDecision).toBe('deny');
      expect(f.calls).toHaveLength(3);
    } finally {
      cleanup(dir);
    }
  });
});

describe('a held call, with no org connected (wp-202 6.1)', () => {
  it('changes nothing: no program starts and the rule still asks at the terminal', () => {
    const dir = repo(false);
    try {
      const { stdin, run } = held(dir);
      expect(parse(run.out).permissionDecision).toBe('ask');
      const f = fake({ stdout: decision('allow') });
      expect(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: f.run })).toBeUndefined();
      expect(f.calls).toHaveLength(0);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses when the connection file cannot be read, since the repo meant to be connected', () => {
    const dir = repo(false);
    try {
      mkdirSync(join(dir, '.policyascode'));
      writeFileSync(join(dir, CONNECTION_FILE), '{not json');
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('allow') });
      expect(parse(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: f.run })).permissionDecision).toBe('deny');
      expect(f.calls).toHaveLength(0);
    } finally {
      cleanup(dir);
    }
  });
});

describe('policyascode connect (wp-202 6.2)', () => {
  const me = (status = 200, body: unknown = { key_id: 'key_1', org_id: 'org_01abc', env: 'production' }) => {
    const calls: { url: string; auth: string | null }[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    return { f, calls };
  };
  const io = () => {
    const lines: string[] = [];
    return { lines, io: { out: (l: string) => lines.push(`out ${l}`), err: (l: string) => lines.push(`err ${l}`) } };
  };

  it('says what it will send before it sends it, then writes the connection without the key', async () => {
    const dir = repo(false);
    try {
      const m = me();
      const o = io();
      const f: typeof fetch = async (u, i) => {
        o.lines.push('FETCH');
        return m.f(u, i);
      };
      const code = await connectCommand({ cwd: dir, io: o.io, env: { PROMPTCOMPUTE_API_KEY: KEY }, home: tempDir(), fetch: f });
      expect(code).toBe(0);
      const at = o.lines.indexOf('FETCH');
      const before = o.lines.slice(0, at).join('\n');
      expect(before).toContain('GET https://api.promptcompute.ai/v1/me');
      expect(before).toContain('sends no file from this repository and none of POLICY.md');
      expect(before).toContain('the call\'s arguments');
      expect(m.calls).toEqual([{ url: 'https://api.promptcompute.ai/v1/me', auth: `Bearer ${KEY}` }]);
      const written = readFileSync(join(dir, CONNECTION_FILE), 'utf8');
      expect(JSON.parse(written)).toEqual({ format: 'policyascode-connection/v1', org: 'org_01abc', env: 'production' });
      // The key is nowhere in the repo or in the output.
      expect(o.lines.join('\n')).not.toContain(KEY);
      for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
        try {
          expect(readFileSync(join(dir, rel), 'utf8')).not.toContain(KEY);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EISDIR') throw e;
        }
      }
    } finally {
      cleanup(dir);
    }
  });

  it('with no key, prints what it would send, sends nothing and writes nothing', async () => {
    const dir = repo(false);
    try {
      const m = me();
      const o = io();
      expect(await connectCommand({ cwd: dir, io: o.io, env: {}, home: tempDir(), fetch: m.f })).toBe(1);
      expect(m.calls).toHaveLength(0);
      expect(existsSync(join(dir, CONNECTION_FILE))).toBe(false);
      expect(o.lines.join('\n')).toContain('Nothing was sent');
    } finally {
      cleanup(dir);
    }
  });

  it.each([[401], [403], [500]])('writes nothing when PromptCompute answers %i', async (status) => {
    const dir = repo(false);
    try {
      const o = io();
      expect(await connectCommand({ cwd: dir, io: o.io, env: { PROMPTCOMPUTE_API_KEY: KEY }, home: tempDir(), fetch: me(status, {}).f })).toBe(1);
      expect(existsSync(join(dir, CONNECTION_FILE))).toBe(false);
      expect(o.lines.join('\n')).not.toContain(KEY);
    } finally {
      cleanup(dir);
    }
  });

  it('writes nothing when the answer names no organization, or the service cannot be reached', async () => {
    const dir = repo(false);
    try {
      const o = io();
      expect(await connectCommand({ cwd: dir, io: o.io, env: { PROMPTCOMPUTE_API_KEY: KEY }, home: tempDir(), fetch: me(200, { key_id: 'k' }).f })).toBe(1);
      const down = (async () => {
        throw new Error(`getaddrinfo ENOTFOUND ${KEY}`);
      }) as unknown as typeof fetch;
      expect(await connectCommand({ cwd: dir, io: o.io, env: { PROMPTCOMPUTE_API_KEY: KEY }, home: tempDir(), fetch: down })).toBe(1);
      expect(existsSync(join(dir, CONNECTION_FILE))).toBe(false);
      expect(o.lines.join('\n')).not.toContain(KEY);
    } finally {
      cleanup(dir);
    }
  });

  it('needs a POLICY.md, and a second run changes nothing', async () => {
    const empty = tempDir();
    const dir = repo(false);
    try {
      const o = io();
      expect(await connectCommand({ cwd: empty, io: o.io, env: { PROMPTCOMPUTE_API_KEY: KEY }, home: tempDir(), fetch: me().f })).toBe(1);
      const env = { PROMPTCOMPUTE_API_KEY: KEY };
      await connectCommand({ cwd: dir, io: o.io, env, home: tempDir(), fetch: me().f });
      const o2 = io();
      expect(await connectCommand({ cwd: dir, io: o2.io, env, home: tempDir(), fetch: me().f })).toBe(0);
      expect(o2.lines.join('\n')).toContain('already connected');
    } finally {
      cleanup(empty);
      cleanup(dir);
    }
  });

  it('a connected repo then files a held call (6.1 and 6.2 together)', async () => {
    const dir = repo(false);
    try {
      await connectCommand({ cwd: dir, io: io().io, env: { PROMPTCOMPUTE_API_KEY: KEY }, home: tempDir(), fetch: me().f });
      const { stdin, run } = held(dir);
      const f = fake({ stdout: decision('allow') });
      expect(parse(fileApproval(stdin, run.held!, { env: { PROMPTCOMPUTE_API_KEY: KEY }, projectDir: dir, home: tempDir(), run: f.run })).permissionDecision).toBe('allow');
      expect(f.calls).toHaveLength(1);
    } finally {
      cleanup(dir);
    }
  });
});
