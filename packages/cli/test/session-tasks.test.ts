import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { sessionRecordCommand, type SessionRecordOptions } from '../src/commands/session-record.js';
import { startupCommand } from '../src/commands/startup.js';
import { claimsHook, realDeps } from '../src/hook/claims.js';
import { computeMeasures } from '../src/work/measures.js';
import { readRecords, RECORD_PATH } from '../src/work/record.js';
import { adviseStartup, measureStartup } from '../src/work/startup.js';
import { cleanup, tempDir } from './helpers.js';

const at = (m: number) => new Date(Date.parse('2026-12-31T10:00:00Z') + m * 60_000).toISOString();
const lines = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
const usage = { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 2 };

function world(branch = 'main') {
  const home = tempDir();
  // its own parent folder: the claims hook reads the repos next to this one, and another test file may be running beside it
  const parent = tempDir();
  const root = join(parent, 'repo');
  spawnSync('git', ['init', '-q', '-b', branch, root]);
  mkdirSync(join(root, 'openspec', 'changes', 'wp-1-thing'), { recursive: true });
  writeFileSync(join(root, 'openspec', 'changes', 'wp-1-thing', 'tasks.md'), '- [ ] 2.3 Agent: do it (done when done)\n- [x] 2.4 Agent: more (done when done)\n- [ ] 2.5 Agent: other (done when done)\n');
  const proj = join(home, '.claude', 'projects', resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(join(proj, 's1', 'subagents'), { recursive: true });
  const io = { out: [] as string[], err: [] as string[] };
  const sink = { out: (l: string) => io.out.push(l), err: (l: string) => io.err.push(l) };
  const record = (o: Partial<SessionRecordOptions> & Pick<SessionRecordOptions, 'action'>) => sessionRecordCommand({ cwd: root, io: sink, ...o } as SessionRecordOptions, { home, script: '/x/cli.js' });
  return { home, root, proj, io, sink, record, done: () => { cleanup(home); cleanup(parent); } };
}

const log = (root: string, prompt: string, extra: object = {}) => [
  { type: 'user', sessionId: 's1', cwd: root, timestamp: at(0), message: { role: 'user', content: prompt }, ...extra },
  { type: 'assistant', sessionId: 's1', cwd: root, timestamp: at(1), ...extra, message: { id: 'm1', model: 'claude-x', content: [], usage } },
];

describe('plan task ids on sessions and subagents', () => {
  it('reads the ids prompts name, keeps a subagent to its own, and hands down the session id to one that names none', () => {
    const w = world();
    writeFileSync(join(w.proj, 's1.jsonl'), lines(log(w.root, 'SECRET do task wp-1 2.4 <system-reminder>wp-1 2.5</system-reminder>')));
    writeFileSync(join(w.proj, 's1', 'subagents', 'agent-a1.jsonl'), lines(log(w.root, 'SECRET build wp-1 2.3', { isSidechain: true })));
    writeFileSync(join(w.proj, 's1', 'subagents', 'agent-a2.jsonl'), lines(log(w.root, 'SECRET look around', { isSidechain: true })));
    expect(w.record({ action: 'import', since: '2026-12-30' })).toBe(0);
    const file = join(w.root, RECORD_PATH);
    const { sessions } = readRecords(file);
    expect(Object.fromEntries(sessions.map((s) => [s.runId, s.taskRefs]))).toEqual({ 'claude-code:s1': ['wp-1 2.4'], 'claude-code:s1:a1': ['wp-1 2.3'], 'claude-code:s1:a2': ['wp-1 2.4'] });
    expect(readFileSync(file, 'utf8')).not.toContain('SECRET');
    const share = computeMeasures([], { sessions }).values.find((v) => v.id === 'runs-with-task-share')!;
    expect(share).toMatchObject({ value: 1, n: 3 });
    w.done();
  });

  it('claims the task a branch names at session start, and asks once when recording is on and there is none', { timeout: 120_000 }, () => {
    const w = world('build/wp-1-2.3');
    const deps = { ...realDeps(), home: w.home };
    const start = (id: string) => claimsHook({ hook_event_name: 'SessionStart', session_id: id }, w.root, 'POLICY.md', deps);
    expect(start('a')).toBeNull();
    spawnSync('git', ['-C', w.root, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
    expect(start('b')?.context ?? '').not.toContain('no plan task');
    w.record({ action: 'on' });
    const asked = start('c')!;
    expect(asked.context).toContain('This session has no plan task yet');
    expect(asked.block).toBeUndefined();
    w.done();
  });
});

describe('work startup', () => {
  it('gives each size and what to trim, and none of the content', () => {
    const w = world();
    const attach = (a: object) => ({ type: 'attachment', attachment: a });
    writeFileSync(join(w.proj, 's1.jsonl'), lines([
      attach({ type: 'instructions', files: [{ path: '/h/.claude/projects/p/memory/MEMORY.md', content: `SECRET ${'x'.repeat(9000)}` }] }),
      attach({ type: 'deferred_tools_delta', addedNames: ['mcp__used__a', 'mcp__idle__b'], addedLines: ['mcp__used__a', 'mcp__idle__b'] }),
      attach({ type: 'skill_listing', content: '- plug:one: SECRET\n- mine: SECRET' }),
      { type: 'assistant', message: { model: 'claude-x', usage, content: [{ type: 'tool_use', name: 'mcp__used__a', input: { q: 'SECRET' } }] } },
    ]));
    const s = measureStartup(w.root, w.home);
    expect(s.floorTokens).toBe(115);
    expect(s.parts.map((p) => p.kind)).toEqual(expect.arrayContaining(['memory', 'tools', 'skills']));
    const advice = adviseStartup(s).map((a) => a.text).join('\n');
    expect(advice).toContain('tool server idle');
    expect(advice).not.toContain('tool server used');
    expect(advice).toContain('group plug');
    expect(advice).toContain('memory index');
    expect(startupCommand({ cwd: w.root, io: w.sink }, w.home)).toBe(0);
    expect(w.io.out.join('\n')).not.toContain('SECRET');
    w.done();
  });
});
