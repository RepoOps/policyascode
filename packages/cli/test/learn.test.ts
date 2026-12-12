import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { starterPolicy } from '../src/commands/init.js';
import { learnCommand } from '../src/commands/learn.js';
import { commandLine, projectFolder, scanLogs } from '../src/learn/logs.js';
import { commandPrefix, patternFor } from '../src/learn/suggest.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

const now = new Date().toISOString();

function claudeSession(root: string, calls: Array<{ tool: string; input: Record<string, unknown>; result?: Record<string, unknown>; cwd?: string }>): string {
  const lines: string[] = [JSON.stringify({ type: 'session-owner', sessionId: 's' })];
  calls.forEach((c, i) => {
    const id = `toolu_${i}`;
    const cwd = c.cwd ?? root;
    lines.push(JSON.stringify({ type: 'assistant', cwd, sessionId: 'sess-1', timestamp: now, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: c.tool, input: c.input }] } }));
    lines.push(JSON.stringify({ type: 'user', cwd, sessionId: 'sess-1', timestamp: now, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, ...(c.result ?? { permissionDecision: { decision: 'accept', source: 'config', reasonType: 'mode' } }) }));
  });
  return lines.join('\n') + '\n';
}

const REJECTED = { toolUseResult: 'User rejected tool use', permissionDecision: undefined };
const RULE_BLOCK = { permissionDecision: { decision: 'reject', source: 'config', reasonType: 'rule', ruleSource: 'projectSettings', reasonCode: 'rule:projectSettings' } };
const HOOK_BLOCK = { permissionDecision: { decision: 'reject', source: 'hook', reasonType: 'hook', reasonCode: 'hook:PreToolUse' } };
const CLASSIFIER_BLOCK = { permissionDecision: { decision: 'reject', source: 'config', reasonType: 'classifier', reasonCode: 'classifier:auto-mode' } };
const APPROVED = { permissionDecision: { decision: 'accept', source: 'user_temporary', grantScope: 'once' } };

function fakeMachine(): { root: string; home: string } {
  const root = tempDir();
  const home = tempDir();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const dir = join(home, '.claude', 'projects', projectFolder(root));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'sess-1.jsonl'),
    claudeSession(root, [
      { tool: 'Bash', input: { command: 'npm publish' }, result: REJECTED },
      { tool: 'Bash', input: { command: 'cd packages/cli && npm publish --tag next' }, result: REJECTED },
      { tool: 'Bash', input: { command: 'git push --force origin main' }, result: RULE_BLOCK },
      { tool: 'Bash', input: { command: 'node scripts/x.mjs' }, result: HOOK_BLOCK },
      { tool: 'Bash', input: { command: 'make deploy' }, result: CLASSIFIER_BLOCK },
      { tool: 'Bash', input: { command: 'for f in a b; do make $f; done' }, result: REJECTED },
      { tool: 'Bash', input: { command: 'rm -rf dist' } },
      { tool: 'Bash', input: { command: 'npm test' } },
      { tool: 'Bash', input: { command: 'gh pr merge 12 --squash' }, result: APPROVED },
      { tool: 'Write', input: { file_path: join(root, '.env'), content: 'X=1' } },
      { tool: 'Bash', input: { command: 'kubectl delete pod x' }, result: REJECTED, cwd: join(home, 'elsewhere') },
    ]),
  );
  // A line cut off mid-write is skipped.
  writeFileSync(join(dir, 'sess-2.jsonl'), '{"type":"assistant","cwd":');
  const codex = join(home, '.codex', 'sessions', '2026', '12', '10');
  mkdirSync(codex, { recursive: true });
  writeFileSync(
    join(codex, 'rollout-2026-12-10T10-00-00-abc.jsonl'),
    [
      JSON.stringify({ timestamp: now, type: 'session_meta', payload: { id: 'codex-1', cwd: root } }),
      JSON.stringify({ timestamp: now, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/bash', '-lc', 'terraform apply -auto-approve'], cwd: root, status: 'completed' } } }),
      JSON.stringify({ timestamp: now, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', changes: { [join(root, 'src', 'a.ts')]: { type: 'add' } } } } }),
    ].join('\n') + '\n',
  );
  return { root, home };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

describe('learn', () => {
  it('reads Claude Code and Codex sessions that ran in the repo, with what happened to each call', () => {
    const { root, home } = fakeMachine();
    try {
      const scan = scanLogs({ root, home, since: new Date(Date.now() - 86400000) });
      expect(scan.sessions).toEqual({ 'claude-code': 1, codex: 1 });
      expect(scan.calls).toBe(12);
      const pick = (a: string, k: string, v: unknown) => scan.actions.find((x) => x.action === a && x.args[k] === v);
      expect(pick('shell.command.run', 'command', 'npm publish')?.outcome).toBe('rejected');
      expect(pick('code.branch.push', 'branch', 'main')).toMatchObject({ outcome: 'blocked', by: 'rule', args: { force: true } });
      expect(pick('shell.command.run', 'command', 'node scripts/x.mjs')).toMatchObject({ outcome: 'blocked', by: 'hook' });
      expect(pick('shell.command.run', 'command', 'gh pr merge 12 --squash')?.outcome).toBe('approved');
      expect(pick('file.write', 'path', '.env')?.outcome).toBe('ran');
      expect(pick('shell.command.run', 'command', 'terraform apply -auto-approve')).toMatchObject({ agent: 'codex', outcome: 'ran' });
      // Calls that ran with no one asked are read only when they could be risky.
      expect(pick('file.write', 'path', 'src/a.ts')).toBeUndefined();
      expect(pick('shell.command.run', 'command', 'npm test')).toBeUndefined();
      expect(scan.actions.some((a) => String(a.args.command ?? '').startsWith('kubectl'))).toBe(false);
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('suggests rules with tests and prints them; nothing is written without --write', async () => {
    const { root, home } = fakeMachine();
    try {
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io })).toBe(0);
      const text = c.out.join('\n');
      expect(text).toContain('from the last 14 days that ran in');
      expect(text).toContain('read 1 claude-code session and 1 codex session: 12 tool calls');
      expect(text).toContain('Nothing is sent.');
      expect(text).toContain('- learn-deny-force-push: A Claude Code permission entry stopped a force push 1 time in 1 session; a rule here stops it for every agent.');
      expect(text).toContain('- learn-ask-npm-publish: A person said no to `npm publish` 2 times in 1 session (claude-code).');
      expect(text).toContain('- learn-ask-rm-rf: No rule covers `rm -rf`, which agents did 1 time');
      expect(text).toContain('- learn-ask-env:');
      expect(text).toContain('- learn-ask-terraform-apply:');
      expect(text).toContain(`when: "args.command == 'npm publish' || args.command.startsWith('npm publish ')"`);
      expect(text).toContain('- action: shell.command.run\n  args: {"command":"npm publish"}\n  expect: require_approval');
      expect(text).not.toContain('npm test');
      // Hook and classifier blocks make no rule; loop keywords are not commands.
      expect(text).not.toContain('node scripts');
      expect(text).not.toContain('make deploy');
      expect(text).not.toContain('learn-ask-for');
      expect(text).toContain('- learn-ask-make: A person said no to `make` 1 time');
      expect(text).not.toContain('gh pr merge');
      expect(text).toContain('policyascode learn --write');
      expect(() => read(root, 'POLICY.md')).toThrow();
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('leaves out what POLICY.md already decides, and --write adds a section whose tests pass', async () => {
    const { root, home } = fakeMachine();
    try {
      writeFileSync(join(root, 'POLICY.md'), starterPolicy('repo', [], []));
      const before = read(root, 'POLICY.md');
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io, write: true })).toBe(0);
      const text = c.out.join('\n');
      // The starter already denies a force push to main and asks before rm -rf.
      expect(text).not.toContain('learn-deny-force-push');
      expect(text).not.toContain('learn-ask-rm-rf');
      expect(text).toContain('added 4 rules to POLICY.md');
      const after = read(root, 'POLICY.md');
      expect(after.startsWith(before.trimEnd())).toBe(true);
      expect(after).toContain('## Suggested by policyascode learn');
      const t = await cli(['test', '--cwd', root]);
      expect(t.code).toBe(0);
      expect(t.out).toMatch(/\d+ passed, 0 failed/);

      const again = io();
      expect(await learnCommand({ cwd: root, home, io: again.io, write: true })).toBe(0);
      expect(again.out.join('\n')).toContain('No suggestions: POLICY.md already decides everything');
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('--write needs a POLICY.md, and --days must be a number', async () => {
    const { root, home } = fakeMachine();
    try {
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io, write: true })).toBe(1);
      expect(c.err.join('\n')).toContain('run "policyascode init" first');
      const d = await cli(['learn', '--cwd', root, '--days', 'soon']);
      expect(d.code).toBe(1);
      expect(d.err).toContain('--days must be a number');
      const w = await cli(['build', '--write']);
      expect(w.code).toBe(1);
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('turns actions into rule matches', () => {
    expect(commandPrefix('git push origin x')).toBe('git push');
    expect(commandPrefix('make build')).toBe('make');
    expect(commandPrefix('npm -w x test')).toBe('npm');
    expect(patternFor({ action: 'file.write', args: { path: 'infra/prod/main.tf' } })?.when).toBe("glob(args.path, 'infra/prod/**')");
    expect(patternFor({ action: 'mcp.github.delete_repo', args: {} })).toMatchObject({ action: 'mcp.github.delete_repo' });
    expect(commandLine(['powershell.exe', '-Command', 'Get-Content a'])).toBe('Get-Content a');
    expect(commandLine(['git', 'status'])).toBe('git status');
  });
});
