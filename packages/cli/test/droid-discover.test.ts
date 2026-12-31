import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findMachineTools } from '../src/commands/discover.js';
import { initCommand } from '../src/commands/init.js';
import { learnCommand } from '../src/commands/learn.js';
import { inspectRepo } from '../src/scan/collect.js';
import { read, tempDir } from './helpers.js';

const now = new Date().toISOString();

function droidRepo(): { root: string; home: string } {
  const root = tempDir();
  const home = tempDir();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(root, '.factory'));
  const dir = join(home, '.factory', 'sessions', '-some-folder');
  mkdirSync(dir, { recursive: true });
  const call = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'message', id, timestamp: now, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const hook = (id: string, exitCode: number) => ({ type: 'message', timestamp: now, message: { role: 'user', content: [], hookEventName: 'PreToolUse', hookToolCallId: id, hookResults: [{ exitCode, stdout: '', stderr: '' }] } });
  writeFileSync(
    join(dir, 's1.jsonl'),
    [
      { type: 'session_start', id: 's1', cwd: root },
      call('c1', 'Execute', { command: 'npm publish', summary: 'publish', riskLevel: 'high' }),
      hook('c1', 2),
      call('c2', 'Execute', { command: 'npm publish --tag next' }),
      hook('c2', 2),
      call('c3', 'Execute', { command: 'git push --force origin main' }),
      call('c4', 'Create', { file_path: join(root, '.env'), content: 'X=1' }),
    ]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n',
  );
  return { root, home };
}

const capture = () => {
  const lines: string[] = [];
  return { lines, io: { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) } };
};

describe('init and scan know Droid', () => {
  it('finds Droid on the machine and in the repo, and says what it enforces', () => {
    const { root, home } = droidRepo();
    expect(findMachineTools({ home, onPath: (n) => n === 'droid' })).toEqual([{ label: 'Factory Droid', target: 'droid', evidence: ['~/.factory', 'droid on PATH'] }]);
    const c = capture();
    initCommand({ cwd: root, io: c.io, machine: { home, onPath: () => false }, github: { currentLogin: () => null, collaborators: () => null } });
    expect(c.lines.join('\n')).toContain('found in the repo: droid');
    expect(c.lines.join('\n')).toContain('.factory/hooks.json');
    expect(read(root, 'POLICY.md')).toContain('applies_to: [droid]');
  });

  it('reports whether a repo with .factory runs the hook', () => {
    const { root, home } = droidRepo();
    const env = { home, cwd: root, platform: process.platform, env: {}, onPath: () => false };
    expect(inspectRepo(root, env).droid).toEqual({ hook: false });
    writeFileSync(join(root, '.factory', 'hooks.json'), '{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"policyascode hook droid"}]}]}');
    expect(inspectRepo(root, env).droid).toEqual({ hook: true });
  });
});

describe('learn and Droid sessions', () => {
  it('does not read them without a yes, and says they are there', async () => {
    const { root, home } = droidRepo();
    const c = capture();
    expect(await learnCommand({ cwd: root, home, io: c.io })).toBe(0);
    expect(c.lines.join('\n')).toContain('policyascode learn --droid-sessions');
    expect(c.lines.join('\n')).not.toContain('npm publish');
  });

  it('suggests a rule from a sample session with --droid-sessions', async () => {
    const { root, home } = droidRepo();
    const c = capture();
    expect(await learnCommand({ cwd: root, home, io: c.io, droidSessions: true })).toBe(0);
    const out = c.lines.join('\n');
    expect(out).toContain('read 1 droid session: 4 tool calls');
    expect(out).toContain('npm publish');
    expect(out).toContain('suggested rule');
  });
});
