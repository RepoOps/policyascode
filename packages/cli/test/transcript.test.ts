import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeManagedSettings } from '../src/commands/managed.js';
import { decide } from '../src/hook/claude-code.js';
import { PERMISSION_REFUSAL, readTranscriptTail, refusalFor, refusedCalls, reportTranscriptRefusals } from '../src/hook/transcript.js';
import { cleanup, cli, policyFrom, tempDir } from './helpers.js';

const POLICY = `---
policy: transcript-test
---

# Transcript test

\`\`\`rules
- id: no-secrets-read
  match:
    action: file.read
    when: "glob(args.path, 'secrets/**')"
  effect: deny
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: locked
  match:
    action: file.write
    when: "args.path == 'locked.txt'"
  effect: deny
\`\`\`
`;

function repo(): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), POLICY);
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(dir, 'secrets'));
  writeFileSync(join(dir, 'secrets', 'db.txt'), 'x');
  return dir;
}

// Lines in the shape Claude Code 2.1.321 writes (seen in a live session), trimmed to the fields read.
const use = (id: string, name: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: 'assistant', uuid: `u-${id}`, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, content: unknown, promptId = 'p1', isError = true) =>
  JSON.stringify({ type: 'user', promptId, timestamp: '2026-12-14T10:00:00.000Z', message: { role: 'user', content: [{ type: 'tool_result', content, is_error: isError, tool_use_id: id }] } });
const refused = `<tool_use_error>${PERMISSION_REFUSAL}</tool_use_error>`;

function transcript(dir: string): string {
  return [
    JSON.stringify({ type: 'session-owner' }),
    use('toolu_read0001', 'Read', { file_path: join(dir, 'secrets', 'db.txt') }),
    result('toolu_read0001', refused),
    use('toolu_write001', 'Write', { file_path: join(dir, 'locked.txt'), content: 'x' }),
    result('toolu_write001', refused),
    // The same result again, as Claude Code sometimes writes it twice.
    result('toolu_write001', refused),
    // A refusal by the PreToolUse hook: reported when it happened, so not again here.
    use('toolu_bash0001', 'Bash', { command: 'npm publish' }),
    result('toolu_bash0001', 'PreToolUse:Bash hook error: Denied by POLICY.md rule "no-publish"'),
    // An allowed read.
    use('toolu_ok000001', 'Read', { file_path: join(dir, 'README.md') }),
    result('toolu_ok000001', '1\thello', 'p1', false),
    '{"type":"user","message": {not json',
    // A refusal from an earlier turn.
    use('toolu_old00001', 'Read', { file_path: join(dir, '.env') }),
    result('toolu_old00001', [{ type: 'text', text: refused }], 'p0'),
    // A refusal by an entry no POLICY.md rule explains.
    use('toolu_hand0001', 'Read', { file_path: join(dir, 'notes', 'private.md') }),
    result('toolu_hand0001', refused),
  ].join('\n') + '\n';
}

describe('refused calls in a transcript', () => {
  it('pairs each permission refusal with its call, once, and skips hook denies, allowed calls and bad lines', () => {
    const dir = repo();
    try {
      const calls = refusedCalls(transcript(dir));
      expect(calls.map((c) => [c.id, c.tool_name])).toEqual([
        ['toolu_read0001', 'Read'],
        ['toolu_write001', 'Write'],
        ['toolu_old00001', 'Read'],
        ['toolu_hand0001', 'Read'],
      ]);
      expect(calls[0]!.timestamp).toBe('2026-12-14T10:00:00.000Z');
    } finally {
      cleanup(dir);
    }
  });

  it('at Stop, keeps only the turn that ended', () => {
    const dir = repo();
    try {
      expect(refusedCalls(transcript(dir), { promptId: 'p0' }).map((c) => c.id)).toEqual(['toolu_old00001']);
    } finally {
      cleanup(dir);
    }
  });

  it('finds the deny rule the hook would apply, and none for a refusal no rule explains', () => {
    const dir = repo();
    try {
      const rules = refusedCalls(transcript(dir)).map((c) => refusalFor(c, dir, {}, 'sess-1')?.rule ?? null);
      expect(rules).toEqual(['no-secrets-read', 'locked', 'no-env-read', null]);
      const r = refusalFor(refusedCalls(transcript(dir))[0]!, dir, {}, 'sess-1');
      expect(r).toEqual({ action: 'file.read', rule: 'no-secrets-read', digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), callId: 'toolu_read0001', sessionId: 'sess-1', occurredAt: '2026-12-14T10:00:00.000Z' });
    } finally {
      cleanup(dir);
    }
  });
});

describe('reading the transcript', () => {
  it('reads at most the cap from the end, starting at a whole line', () => {
    const dir = tempDir();
    try {
      const f = join(dir, 't.jsonl');
      writeFileSync(f, '{"a":"' + 'x'.repeat(100) + '"}\n{"b":1}\n{"c":2}\n');
      expect(readTranscriptTail(f, 10)).toBe('{"c":2}\n');
      // A cut exactly at a line start keeps that line.
      expect(readTranscriptTail(f, 8)).toBe('{"c":2}\n');
      expect(readTranscriptTail(f, 16)).toBe('{"b":1}\n{"c":2}\n');
      expect(readTranscriptTail(f, 20)).toBe('{"b":1}\n{"c":2}\n');
      expect(readTranscriptTail(f)).toContain('"a"');
    } finally {
      cleanup(dir);
    }
  });

  it('reads only a regular .jsonl file', () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 't.txt'), '{}\n');
      expect(readTranscriptTail(join(dir, 't.txt'))).toBeUndefined();
      mkdirSync(join(dir, 'd.jsonl'));
      expect(readTranscriptTail(join(dir, 'd.jsonl'))).toBeUndefined();
      expect(readTranscriptTail(join(dir, 'missing.jsonl'))).toBeUndefined();
      writeFileSync(join(dir, 'real.jsonl'), '{}\n');
      let linked = true;
      try {
        symlinkSync(join(dir, 'real.jsonl'), join(dir, 'link.jsonl'));
      } catch {
        linked = false; // Windows without the right to make links
      }
      if (linked) expect(readTranscriptTail(join(dir, 'link.jsonl'))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });
});

describe('reporting at the end of a turn or a session', () => {
  const KEY = 'pc_live_abcdefghijklmnop';

  it('does nothing, and reads nothing, while reporting is off', async () => {
    let calls = 0;
    const f = (async () => {
      calls += 1;
      return new Response('', { status: 202 });
    }) as typeof fetch;
    const r = await reportTranscriptRefusals({ hook_event_name: 'SessionEnd', transcript_path: '/nowhere/t.jsonl' }, {}, { env: {}, fetch: f, userAgent: 'test' });
    expect(r).toEqual({ reported: 0 });
    expect(calls).toBe(0);
  });

  it('sends the refusals a deny rule explains in one report, with the call ids and no paths', async () => {
    const dir = repo();
    const home = tempDir();
    try {
      const t = join(dir, 'session.jsonl');
      writeFileSync(t, transcript(dir));
      const bodies: string[] = [];
      const f = (async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return new Response('{"recorded":3}', { status: 202 });
      }) as unknown as typeof fetch;
      const env = { POLICYASCODE_REPORT_REFUSALS: '1', PROMPTCOMPUTE_API_KEY: KEY };
      const end = await reportTranscriptRefusals({ hook_event_name: 'SessionEnd', transcript_path: t, cwd: dir, session_id: 'sess-1' }, {}, { env, fetch: f, userAgent: 'test', home });
      expect(end).toEqual({ reported: 3 });
      expect(bodies).toHaveLength(1);
      const body = JSON.parse(bodies[0]!);
      expect(body.refusals.map((x: { id: string; rule_id: string }) => [x.id, x.rule_id])).toEqual([
        ['toolu_read0001', 'no-secrets-read'],
        ['toolu_write001', 'locked'],
        ['toolu_old00001', 'no-env-read'],
      ]);
      expect(bodies[0]).not.toContain('secrets/');
      expect(bodies[0]).not.toContain('locked.txt');

      // Stop reports only its own turn.
      bodies.length = 0;
      const stop = await reportTranscriptRefusals({ hook_event_name: 'Stop', prompt_id: 'p0', transcript_path: t, cwd: dir }, {}, { env, fetch: f, userAgent: 'test', home });
      expect(stop).toEqual({ reported: 1 });
      expect(JSON.parse(bodies[0]!).refusals[0].id).toBe('toolu_old00001');
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });
});

describe('a search of a folder', () => {
  it('is denied when a rule covers every file in the folder, and not for a rule about some files', () => {
    const dir = repo();
    try {
      for (const tool of ['Grep', 'Glob']) {
        const input = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { pattern: 'x', path: join(dir, 'secrets') }, cwd: dir };
        const out = decide(input);
        expect(out?.hookSpecificOutput.permissionDecision, tool).toBe('deny');
        expect(out!.hookSpecificOutput.permissionDecisionReason).toContain('no-secrets-read');
      }
      // The repository root holds .env files, but **/.env* does not cover every file in it.
      expect(decide({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'x', path: dir }, cwd: dir })).toBeUndefined();
      expect(decide({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'x' }, cwd: dir })).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('folds case like the rest of the hook on a case-insensitive disk', () => {
    const dir = repo();
    try {
      mkdirSync(join(dir, 'Vault'));
      writeFileSync(join(dir, 'POLICY.md'), POLICY.replace("glob(args.path, 'secrets/**')", "glob(args.path, 'vault/**')"));
      const input = { hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'x', path: join(dir, 'Vault') }, cwd: dir };
      expect(decide(input, { caseInsensitive: true })?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(input, { caseInsensitive: false })).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });
});

describe('build writes the Stop and SessionEnd entries', () => {
  const CMD = 'node tools/cli.js hook claude-code';
  const settings = (dir: string) => JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8')) as { hooks?: Record<string, Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>> };

  it('only with --report-refusals, next to a Read or Edit deny entry, with no onFailure; kept until --no-report-refusals', async () => {
    const dir = repo();
    try {
      mkdirSync(join(dir, '.claude'));
      const plain = await cli(['build', '--cwd', dir, '--target', 'claude-code', '--hook-command', CMD]);
      expect(plain.code, plain.err).toBe(0);
      expect(settings(dir).hooks!.Stop).toBeUndefined();
      expect(settings(dir).hooks!.SessionEnd).toBeUndefined();
      const r = await cli(['build', '--cwd', dir, '--target', 'claude-code', '--hook-command', CMD, '--report-refusals']);
      expect(r.code, r.err).toBe(0);
      const s = settings(dir);
      for (const ev of ['Stop', 'SessionEnd']) {
        expect(s.hooks![ev], ev).toEqual([{ matcher: '*', hooks: [{ type: 'command', command: CMD, timeout: 10 }] }]);
      }
      // A later build without the flag keeps them (CLAUDE.md records the choice), byte for byte.
      const before = readFileSync(join(dir, '.claude', 'settings.json'), 'utf8');
      expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('"reportRefusals":true');
      await cli(['build', '--cwd', dir, '--target', 'claude-code', '--hook-command', CMD]);
      expect(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8')).toBe(before);
      // --no-report-refusals takes them out.
      await cli(['build', '--cwd', dir, '--target', 'claude-code', '--hook-command', CMD, '--no-report-refusals']);
      expect(settings(dir).hooks!.Stop).toBeUndefined();
      expect(settings(dir).hooks!.SessionEnd).toBeUndefined();
      await cli(['build', '--cwd', dir, '--target', 'claude-code', '--hook-command', CMD, '--report-refusals']);
      expect(settings(dir).hooks!.Stop).toBeDefined();
      // Without a rule that gives a Read or Edit entry, they go.
      writeFileSync(join(dir, 'POLICY.md'), POLICY.replace("glob(args.path, 'secrets/**')", "glob(args.path, 'secrets/*.key')").replace("args.path == 'locked.txt'", "args.path.contains('locked')"));
      const again = await cli(['build', '--cwd', dir, '--target', 'claude-code', '--hook-command', CMD]);
      expect(again.code, again.err).toBe(0);
      const t = settings(dir);
      expect(t.hooks!.PreToolUse).toBeDefined();
      expect(t.hooks!.Stop).toBeUndefined();
      expect(t.hooks!.SessionEnd).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('in the managed file too', () => {
    const policy = policyFrom({ 'POLICY.md': POLICY });
    const exec = { command: '/usr/bin/env', args: ['/opt/node', '/opt/pac/cli.js', 'hook', 'claude-code', '--managed'] };
    expect((claudeManagedSettings(policy, exec) as { hooks: Record<string, unknown> }).hooks.Stop).toBeUndefined();
    const s = claudeManagedSettings(policy, exec, true) as { hooks: Record<string, unknown> };
    expect(s.hooks.Stop).toEqual([{ matcher: '*', hooks: [{ type: 'command', ...exec, timeout: 10 }] }]);
    expect(s.hooks.SessionEnd).toEqual(s.hooks.Stop);
    const none = claudeManagedSettings(policyFrom({ 'POLICY.md': POLICY.replace(/action: file\.(read|write)/g, 'action: shell.command.run').replace(/args\.path/g, 'args.command') }), exec, true) as { hooks: Record<string, unknown> };
    expect(none.hooks.Stop).toBeUndefined();
  });
});
