import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sayCommand } from '../src/commands/say.js';
import { RULE_FIELDS, checkDraft, parseDraft } from '../src/say/index.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

const GOOD = {
  rule: { id: 'no-billing-tables', match: { action: 'shell.command.run', when: "args.command.contains('billing')" }, effect: 'deny' },
  tests: [
    { name: 'a billing query is blocked', action: 'shell.command.run', args: { command: 'psql -c "delete from billing"' }, expect: 'deny' },
    { action: 'shell.command.run', args: { command: 'npm test' }, expect: 'auto_approve' },
  ],
  note: '',
};

function anthropicReply(json: unknown) {
  return { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(json) }] };
}

function fakeFetch(reply: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('say', () => {
  it('sends only the sentence and the rule field definitions, then prints a checked draft', async () => {
    const { f, calls } = fakeFetch(anthropicReply(GOOD));
    const c = io();
    const code = await sayCommand({ cwd: tempDir(), io: c.io, sentence: 'never let agents touch billing tables', env: { ANTHROPIC_API_KEY: 'k-test' }, fetch: f });
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('k-test');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.system).toBe(RULE_FIELDS);
    expect(body.messages).toEqual([{ role: 'user', content: 'never let agents touch billing tables' }]);
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
    const text = c.out.join('\n');
    expect(text).toContain('```rules\n- id: "no-billing-tables"');
    expect(text).toContain('The draft is valid and its 2 tests pass');
  });

  it('uses OpenAI when only its key is set, and --model', async () => {
    const { f, calls } = fakeFetch({ choices: [{ message: { content: JSON.stringify(GOOD) } }] });
    const c = io();
    const code = await sayCommand({ cwd: tempDir(), io: c.io, sentence: 'no billing', model: 'some-model', env: { OPENAI_API_KEY: 'o-test' }, fetch: f });
    expect(code).toBe(0);
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer o-test');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe('some-model');
    expect(body.messages).toEqual([{ role: 'system', content: RULE_FIELDS }, { role: 'user', content: 'no billing' }]);
  });

  it('asks for a model with OpenAI and no --model, and calls nothing', async () => {
    const { f, calls } = fakeFetch({});
    const c = io();
    expect(await sayCommand({ cwd: tempDir(), io: c.io, sentence: 'x', env: { OPENAI_API_KEY: 'o' }, fetch: f })).toBe(1);
    expect(calls).toHaveLength(0);
    expect(c.err.join('\n')).toContain('pass --model <id> or set POLICYASCODE_MODEL');
  });

  it('says clearly what to do when no key is set, and calls nothing', async () => {
    const { f, calls } = fakeFetch({});
    const c = io();
    expect(await sayCommand({ cwd: tempDir(), io: c.io, sentence: 'x', env: {}, fetch: f })).toBe(1);
    expect(calls).toHaveLength(0);
    expect(c.err.join('\n')).toContain('Set ANTHROPIC_API_KEY (Anthropic) or OPENAI_API_KEY (OpenAI)');
    const p = io();
    expect(await sayCommand({ cwd: tempDir(), io: p.io, sentence: 'x', provider: 'openai', env: { ANTHROPIC_API_KEY: 'k' }, fetch: f })).toBe(1);
    expect(p.err.join('\n')).toContain('needs OPENAI_API_KEY');
  });

  it('refuses a draft that fails validation or its own tests', async () => {
    const bad = { ...GOOD, tests: [{ action: 'shell.command.run', args: { command: 'npm test' }, expect: 'deny' }] };
    const c = io();
    expect(await sayCommand({ cwd: tempDir(), io: c.io, sentence: 'x', env: { ANTHROPIC_API_KEY: 'k' }, fetch: fakeFetch(anthropicReply(bad)).f })).toBe(1);
    expect(c.err.join('\n')).toContain('expects deny but the rule gives auto_approve');
    expect(checkDraft({ rule: { id: 'r', match: { action: 'shell.command.run' }, effect: 'require_approval' }, tests: [{ action: 'shell.command.run', expect: 'require_approval' }] }).join('\n')).toContain('approvers');
    expect(checkDraft({ rule: { id: 'r', match: { action: 'shell.command.run', when: 'args.command.matches("x")' }, effect: 'deny' }, tests: [{ action: 'shell.command.run', expect: 'deny' }] }).length).toBeGreaterThan(0);
    expect(() => parseDraft('I cannot help')).toThrow('JSON');
  });

  it('reports provider errors and refusals', async () => {
    const c = io();
    expect(await sayCommand({ cwd: tempDir(), io: c.io, sentence: 'x', env: { ANTHROPIC_API_KEY: 'k' }, fetch: fakeFetch({ error: { message: 'invalid x-api-key' } }, 401).f })).toBe(1);
    expect(c.err.join('\n')).toContain('anthropic answered 401: invalid x-api-key');
    const r = io();
    expect(await sayCommand({ cwd: tempDir(), io: r.io, sentence: 'x', env: { ANTHROPIC_API_KEY: 'k' }, fetch: fakeFetch({ stop_reason: 'refusal', content: [] }).f })).toBe(1);
    expect(r.err.join('\n')).toContain('declined');
  });

  it('--write adds the rule and tests to POLICY.md, and test passes', async () => {
    const dir = tempDir();
    try {
      await cli(['init', '--repo-only', '--cwd', dir, '--quiet']);
      const c = io();
      expect(await sayCommand({ cwd: dir, io: c.io, sentence: 'Never let agents touch billing tables', write: true, env: { ANTHROPIC_API_KEY: 'k' }, fetch: fakeFetch(anthropicReply(GOOD)).f })).toBe(0);
      const policy = read(dir, 'POLICY.md');
      expect(policy).toContain('## Never let agents touch billing tables');
      expect(policy).toContain('- id: "no-billing-tables"');
      const t = await cli(['test', '--cwd', dir]);
      expect(t.code).toBe(0);
      expect(t.out).toContain('5 passed, 0 failed');
    } finally {
      cleanup(dir);
    }
  });

  it('needs a sentence, and its flags work only with say', async () => {
    expect((await cli(['say'])).err).toContain('say needs a sentence');
    expect((await cli(['build', '--model', 'x'])).code).toBe(1);
  });
});

describe('no network calls', () => {
  it('every other command runs with fetch turned off', async () => {
    const dir = tempDir();
    const f = vi.fn(() => {
      throw new Error('network call');
    });
    vi.stubGlobal('fetch', f);
    try {
      writeFileSync(join(dir, 'CLAUDE.md'), '# Notes\n');
      vi.stubEnv('PROMPTCOMPUTE_API_KEY', '');
      vi.stubEnv('PROMPTREPORTS_TOKEN', '');
      // init --from-org and mcp --connect with no key or token stop before any call.
      for (const args of [['init', '--repo-only'], ['validate'], ['test'], ['build'], ['diff'], ['preview'], ['mcp', '--connect']]) {
        await cli([...args, '--cwd', dir]);
      }
      const fresh = tempDir();
      try {
        await cli(['init', '--from-org', '--cwd', fresh]);
      } finally {
        cleanup(fresh);
      }
      expect(f).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      cleanup(dir);
    }
  });
});
