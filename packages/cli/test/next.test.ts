import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHistory, pace } from '../src/plan/history.js';
import { burnDown, freeing, priority } from '../src/plan/rank.js';
import { renderNextJson, renderNextMd, recentlyFinished, NEXT_MARKER } from '../src/plan/render.js';
import { parseTaskLine, readPlan, shortChange, type PlanTask } from '../src/plan/tasks.js';
import { cleanup, cli, tempDir } from './helpers.js';

function plan(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [change, text] of Object.entries(files)) {
    mkdirSync(join(dir, 'openspec', 'changes', change), { recursive: true });
    writeFileSync(join(dir, 'openspec', 'changes', change, 'tasks.md'), text);
  }
  return dir;
}

const WP1 = `# wp-1
- [x] 1.1 Agent: app: already built
- [ ] 1.2 Operator: sign in at the console. Unlocks 1.3 and 1.4
- [ ] 1.3 Agent: app: build the page after 1.2
- [ ] 1.4 Agent: app: check it, which waits on 1.2
- [ ] 1.5 Agent: api: a ready task (done when the test passes)
- [ ] 1.6 Agent: api: wait for the \`wp-2\` 2.1 decision, blocked by it
`;
const WP2 = `- [ ] 2.1 Owner: pick the name
- [ ] 2.2 Owner only: sign the terms
`;
const LAUNCH = `- [ ] 1.1 Operator: turn the switch on
`;

describe('reading the plan', () => {
  it('reads the kind, the repo and the text of a task line', () => {
    expect(parseTaskLine('2.3 Agent: promptcompute.ai: do it')).toEqual({ num: '2.3', kind: 'agent', repo: 'promptcompute.ai', text: 'do it' });
    expect(parseTaskLine('4.1 Operator: sign in')).toEqual({ num: '4.1', kind: 'operator', repo: '', text: 'sign in' });
    expect(parseTaskLine('9.2 Owner only: approve the mockup').kind).toBe('owner');
    expect(parseTaskLine('5.1 a line with no kind')).toEqual({ num: '5.1', kind: 'agent', repo: '', text: 'a line with no kind' });
    expect(parseTaskLine('not a task')).toBeNull();
    expect(shortChange('wp-184-switch-on-what-is-built')).toBe('wp-184');
    expect(shortChange('add-thing')).toBe('add-thing');
  });

  it('reads every change folder in order, with file and line, done and launch', () => {
    const dir = plan({ 'wp-1-first': WP1, 'wp-2-second': WP2, 'wp-199-launch': LAUNCH });
    try {
      const tasks = readPlan(dir);
      expect(tasks).toHaveLength(9);
      expect(tasks[0]).toMatchObject({ ref: 'wp-1 1.1', done: true, kind: 'agent', repo: 'app', file: 'openspec/changes/wp-1-first/tasks.md', line: 2 });
      expect(tasks.find((t) => t.ref === 'wp-199 1.1')?.launch).toBe(true);
      expect(readPlan(tempDir())).toEqual([]);
    } finally {
      cleanup(dir);
    }
  });
});

describe('what a task frees', () => {
  const tasks = (): PlanTask[] => {
    const dir = plan({ 'wp-1-first': WP1, 'wp-2-second': WP2 });
    try {
      return readPlan(dir);
    } finally {
      cleanup(dir);
    }
  };

  it('counts Unlocks, same change waits and a named wait, and only written ones', () => {
    const f = freeing(tasks());
    expect([...(f.get('wp-1 1.2') ?? [])].sort()).toEqual(['wp-1 1.3', 'wp-1 1.4']);
    expect([...(f.get('wp-2 2.1') ?? [])]).toEqual(['wp-1 1.6']);
    expect(f.get('wp-1 1.5')).toBeUndefined();
  });

  it('ranks a person task that frees others first, finds the ready agent tasks and the sittings', () => {
    const p = priority(tasks());
    expect(p).toMatchObject({ total: 8, done: 1, open: 7, people: 3, dependenciesWritten: 3 });
    expect(p.personFrees.map((r) => [r.ref, r.frees])).toEqual([['wp-1 1.2', 2], ['wp-2 2.1', 1]]);
    // 1.3, 1.4 and 1.6 wait on something written; 1.5 does not
    expect(p.startNext.map((r) => r.ref)).toEqual(['wp-1 1.5']);
    expect(p).toMatchObject({ ready: 1, waiting: 3 });
    expect(p.sittings.find((s) => s.kind === 'owner')).toMatchObject({ count: 2, where: 'wp-2' });
  });

  it('puts launch tasks first among equals and says what clearing the list takes', () => {
    const dir = plan({ 'wp-199-launch': `- [ ] 1.1 Operator: first\n- [ ] 1.2 Operator: second\n`, 'wp-3-x': `- [ ] 1.1 Operator: third\n` });
    try {
      const p = priority(readPlan(dir));
      expect(p.personLaunch.map((r) => r.ref)).toEqual(['wp-199 1.1', 'wp-199 1.2']);
      expect(p.personFrees).toEqual([]);
    } finally {
      cleanup(dir);
    }
    const b = burnDown(1000, 50, 100, 30);
    expect(Math.round(b.need)).toBe(133);
    expect(b.clearsInDays).toBeNull();
    expect(burnDown(600, 100, 40, 30).clearsInDays).toBe(10);
  });
});

describe('the history', () => {
  const file = (change: string, ...lines: string[]) => `--- a/openspec/changes/${change}/tasks.md\n+++ b/openspec/changes/${change}/tasks.md\n@@ -1 +1 @@\n${lines.join('\n')}`;
  const log = (...c: [string, string, string, string][]) => c.map(([sha, iso, subject, body]) => `@@@${sha}\t${iso}\t${subject}\n${body}`).join('\n');

  it('dates the tick, counts a task added already ticked, ignores a text change and drops a reopened task', () => {
    const h = parseHistory(log(
      ['aaaaaaaaaaaa', '2026-12-01T10:00:00+00:00', 'add', file('wp-1-x', '+- [ ] 1.1 Agent: a', '+- [x] 1.2 Agent: born done', '+- [x] 1.3 Agent: reopened later')],
      ['bbbbbbbbbbbb', '2026-12-03T12:30:00+00:00', 'wp-1 1.1: a (#7)', file('wp-1-x', '-- [ ] 1.1 Agent: a', '+- [x] 1.1 Agent: a')],
      ['cccccccccccc', '2026-12-04T10:00:00+00:00', 'edit', file('wp-1-x', '-- [x] 1.2 Agent: born done', '+- [x] 1.2 Agent: born done, with a note')],
      ['dddddddddddd', '2026-12-05T10:00:00+00:00', 'reopen', file('wp-1-x', '-- [x] 1.3 Agent: reopened later', '+- [ ] 1.3 Agent: reopened later')],
    ));
    expect(h.finished['wp-1 1.1']).toEqual({ at: '2026-12-03T12:30:00.000Z', sha: 'bbbbbbbbbb', subject: 'wp-1 1.1: a (#7)' });
    expect(h.finished['wp-1 1.2']?.at).toBe('2026-12-01T10:00:00.000Z');
    expect(h.finished['wp-1 1.3']).toBeUndefined();
    expect(h.added['wp-1 1.1']).toBe('2026-12-01T10:00:00.000Z');
    expect(h.added['wp-1 1.2']).toBeUndefined();
    const p = pace(h, 7);
    expect(p).toMatchObject({ end: '2026-12-03', finished: 2, added: 1 });
  });
});

describe('the files for an assistant', () => {
  const model = () => {
    const dir = plan({ 'wp-1-first': WP1, 'wp-2-second': WP2 });
    try {
      const tasks = readPlan(dir);
      const history = { added: { 'wp-1 1.2': '2026-12-01T00:00:00.000Z' }, finished: { 'wp-1 1.1': { at: '2026-12-02T09:00:00.000Z', sha: 'abc', subject: 'wp-1 1.1: built it (#3)' } } };
      return { tasks, priority: priority(tasks), history, pace: pace(history), commit: { sha: 'abcdef1234', at: '2026-12-02T09:00:00.000Z', subject: 'built it' } };
    } finally {
      cleanup(dir);
    }
  };

  it('NEXT.md says what is done, what to start, who to tell, and how to work', () => {
    const md = renderNextMd(model());
    expect(md.startsWith(NEXT_MARKER)).toBe(true);
    expect(md).toContain('1 of 8 tasks are done and 7 are open.');
    expect(md).toContain('## Finished recently');
    expect(md).toContain('**wp-1 1.1**');
    expect(md).toMatch(/## Start these next[\s\S]*1\. \*\*wp-1 1\.5\*\* \[api\]/);
    expect(md).toMatch(/## Tasks only a person can do[\s\S]*\*\*wp-1 1\.2\*\*[\s\S]*Frees 2: wp-1 1\.3, wp-1 1\.4/);
    expect(md).toContain('## How to work');
    expect(md).toContain('undercounts');
    expect(/[\u2013\u2014]/.test(md)).toBe(false);
  });

  it('next.json carries the same facts for a tool', () => {
    const j = JSON.parse(renderNextJson(model())) as { schema: string; counts: { open: number; readyAgent: number }; startNext: { ref: string }[]; recentlyFinished: { ref: string }[] };
    expect(j.schema).toBe('policyascode-next/v1');
    expect(j.counts).toMatchObject({ open: 7, readyAgent: 1 });
    expect(j.startNext.map((r) => r.ref)).toEqual(['wp-1 1.5']);
    expect(j.recentlyFinished.map((r) => r.ref)).toEqual(['wp-1 1.1']);
    expect(recentlyFinished(model().tasks, null)).toEqual([]);
  });
});

describe('policyascode next', () => {
  it('prints the ranking, in one side or both, and as json', async () => {
    const dir = plan({ 'wp-1-first': WP1, 'wp-2-second': WP2 });
    try {
      const all = await cli(['next', '--cwd', dir]);
      expect(all.code).toBe(0);
      expect(all.out).toContain('1 of 8 tasks are done; 7 are open: 1 ready for an agent, 3 held back by a written wait, 3 for a person.');
      expect(all.out).toContain('wp-1 1.2');
      expect(all.out).toContain('For an agent to start now:');
      const owner = await cli(['next', '--cwd', dir, '--owner']);
      expect(owner.out).toContain('For a person');
      expect(owner.out).not.toContain('For an agent to start now');
      const agent = await cli(['next', '--cwd', dir, '--agent']);
      expect(agent.out).toContain('wp-1 1.5');
      expect(agent.out).not.toContain('For a person');
      const json = await cli(['next', '--cwd', dir, '--json']);
      expect(JSON.parse(json.out).schema).toBe('policyascode-next/v1');
      expect((await cli(['next', '--cwd', dir, '--owner', '--agent'])).code).toBe(1);
      expect((await cli(['next', '--cwd', dir, '--top', '0'])).err).toContain('--top');
      expect((await cli(['build', '--cwd', dir, '--owner'])).err).toContain('--owner, --agent and --top work with next');
    } finally {
      cleanup(dir);
    }
  });

  it('says so when there is no plan', async () => {
    const dir = tempDir();
    try {
      const r = await cli(['next', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('no plan found');
    } finally {
      cleanup(dir);
    }
  });

  it('--write saves both files, again without change, and never replaces a file it did not write or writes through a link', async () => {
    const dir = plan({ 'wp-1-first': WP1 });
    try {
      const first = await cli(['next', '--cwd', dir, '--write']);
      expect(first.code).toBe(0);
      expect(first.out).toContain('wrote openspec/NEXT.md and openspec/next.json');
      const md1 = readFileSync(join(dir, 'openspec/NEXT.md'), 'utf8');
      expect((await cli(['next', '--cwd', dir, '--write'])).code).toBe(0);
      expect(readFileSync(join(dir, 'openspec/NEXT.md'), 'utf8')).toBe(md1);
      writeFileSync(join(dir, 'openspec/NEXT.md'), '# my own notes\n');
      const refused = await cli(['next', '--cwd', dir, '--write']);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain('was not written by policyascode next');
      expect(readFileSync(join(dir, 'openspec/NEXT.md'), 'utf8')).toBe('# my own notes\n');
    } finally {
      cleanup(dir);
    }
    const dir2 = plan({ 'wp-1-first': WP1 });
    try {
      writeFileSync(join(dir2, 'target.md'), 'x');
      try {
        symlinkSync(join(dir2, 'target.md'), join(dir2, 'openspec/NEXT.md'));
      } catch {
        return; // a platform that will not make links here
      }
      const r = await cli(['next', '--cwd', dir2, '--write']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('is a link');
      expect(readFileSync(join(dir2, 'target.md'), 'utf8')).toBe('x');
    } finally {
      cleanup(dir2);
    }
  });

  it('reads the pace and the finish times from git history when there is one', async () => {
    const dir = plan({ 'wp-1-first': '- [ ] 1.1 Agent: a\n- [ ] 1.2 Agent: b\n' });
    try {
      const g = (...args: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
      g('init', '-q');
      g('add', '-A');
      g('commit', '-q', '-m', 'add the plan');
      writeFileSync(join(dir, 'openspec/changes/wp-1-first/tasks.md'), '- [x] 1.1 Agent: a (Done)\n- [ ] 1.2 Agent: b\n');
      g('add', '-A');
      g('commit', '-q', '-m', 'wp-1 1.1: a (#4)');
      const r = await cli(['next', '--cwd', dir, '--json']);
      const j = JSON.parse(r.out) as { pace: { finished: number; added: number }; recentlyFinished: { ref: string; subject: string }[] };
      expect(j.pace).toMatchObject({ finished: 1, added: 2 });
      expect(j.recentlyFinished[0]).toMatchObject({ ref: 'wp-1 1.1', subject: 'wp-1 1.1: a (#4)' });
      expect(existsSync(join(dir, 'openspec/NEXT.md'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });
});
