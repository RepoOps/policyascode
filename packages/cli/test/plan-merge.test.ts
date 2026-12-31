import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addIds, mergePlanText, renderCard, splitBlocks } from '../src/plan/merge.js';
import { readPlan } from '../src/plan/tasks.js';
import { cleanup, cli, tempDir } from './helpers.js';

// wp-201 32.8: task ids, and the three way merge by task. Two edits to different tasks never conflict, two edits to one task are a
// conflict card, and nothing is overwritten.

const BASE = `# Ship the app
- [ ] 1.1 Agent: app: build the page <!-- id: t-aaa111 -->
- [ ] 1.2 Agent: app: write the tests <!-- id: t-bbb222 -->
- [ ] 1.3 Owner: pick the name <!-- id: t-ccc333 -->
`;

describe('task ids', () => {
  it('reads an id marker off the task line and keeps it out of the task text', () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, 'openspec/changes/wp-1-x'), { recursive: true });
      writeFileSync(join(dir, 'openspec/changes/wp-1-x/tasks.md'), BASE + '- [ ] 1.4 Agent: app: no id here\n');
      const tasks = readPlan(dir);
      expect(tasks.map((t) => t.id)).toEqual(['t-aaa111', 't-bbb222', 't-ccc333', undefined]);
      expect(tasks[0]?.text).toBe('build the page');
      expect(tasks[0]).toMatchObject({ num: '1.1', repo: 'app', kind: 'agent' });
      expect('id' in (tasks[3] as object)).toBe(false);
    } finally { cleanup(dir); }
  });

  it('adds an id to each task that has none, keeps the ones there, and changes nothing else', () => {
    const text = '# T\n- [x] 1.1 Agent: done one\n- [ ] 1.2 Agent: open one <!-- id: t-keep01 -->\nsome note\n- [ ] 1.3 Owner: pick\n';
    const taken = new Set<string>();
    const r = addIds(text, 'wp-1-x', taken);
    expect(r.added).toBe(2);
    const lines = r.text.split('\n');
    expect(lines[0]).toBe('# T');
    expect(lines[1]).toMatch(/^- \[x\] 1\.1 Agent: done one <!-- id: t-[0-9a-f]{6} -->$/);
    expect(lines[2]).toBe('- [ ] 1.2 Agent: open one <!-- id: t-keep01 -->');
    expect(lines[3]).toBe('some note');
    expect(new Set([...taken]).size).toBe(3);
    // a second pass adds nothing
    expect(addIds(r.text, 'wp-1-x', new Set()).added).toBe(0);
    expect(addIds(r.text, 'wp-1-x', new Set()).text).toBe(r.text);
  });

  it('splits a file into blocks that join back to the file', () => {
    const text = `# Title\n\n## Group\n- [ ] 1.1 Agent: one <!-- id: t-1 -->\n  continues here\n\n- [ ] 1.2 Agent: two\nplain end\n`;
    const blocks = splitBlocks(text);
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'task', 'text', 'task', 'text']);
    expect(blocks[1]?.lines).toEqual(['- [ ] 1.1 Agent: one <!-- id: t-1 -->', '  continues here']);
    expect(blocks.flatMap((b) => b.lines).join('\n')).toBe(text);
  });
});

describe('the three way merge by task', () => {
  it('two edits to different tasks never conflict', () => {
    const ours = BASE.replace('- [ ] 1.1 Agent: app: build the page', '- [x] 1.1 Agent: app: build the page');
    const theirs = BASE.replace('write the tests', 'write the tests and the fixtures');
    const r = mergePlanText(BASE, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.text).toContain('- [x] 1.1 Agent: app: build the page <!-- id: t-aaa111 -->');
    expect(r.text).toContain('write the tests and the fixtures');
    expect(r.text).toContain('1.3 Owner: pick the name');
    expect(r.tookTheirs).toEqual(['t-bbb222']);
    expect(r.tookOurs).toEqual(['t-aaa111']);
  });

  it('two edits to one task are a conflict card with the base and both versions, and nothing is merged', () => {
    const ours = BASE.replace('build the page', 'build the page in React');
    const theirs = BASE.replace('build the page', 'build the page in Astro');
    const r = mergePlanText(BASE, ours, theirs, 'openspec/changes/wp-1-x/tasks.md');
    expect(r.text).toBeNull();
    expect(r.conflicts).toHaveLength(1);
    const c = r.conflicts[0]!;
    expect(c).toMatchObject({ key: 't-aaa111', num: '1.1', kind: 'both-edited', file: 'openspec/changes/wp-1-x/tasks.md' });
    expect(c.base).toContain('build the page <!--');
    expect(c.ours).toContain('in React');
    expect(c.theirs).toContain('in Astro');
    const card = renderCard(c);
    expect(card).toContain('both sides edited it');
    expect(card).toContain('base');
    expect(card).toContain('in React');
    expect(card).toContain('in Astro');
  });

  it('the same edit on both sides is not a conflict', () => {
    const both = BASE.replace('- [ ] 1.2', '- [x] 1.2');
    const r = mergePlanText(BASE, both, both);
    expect(r.conflicts).toEqual([]);
    expect(r.text).toBe(both);
  });

  it('an edit on one side and a removal on the other is a conflict; a removal alone is taken', () => {
    const removed = BASE.replace(/- \[ \] 1\.3[^\n]*\n/, '');
    const edited = BASE.replace('pick the name', 'pick the name and the logo');
    const clash = mergePlanText(BASE, edited, removed);
    expect(clash.text).toBeNull();
    expect(clash.conflicts[0]).toMatchObject({ key: 't-ccc333', kind: 'edited-and-removed' });
    const clean = mergePlanText(BASE, BASE, removed);
    expect(clean.conflicts).toEqual([]);
    expect(clean.text).toBe(removed);
  });

  it('two different tasks added with the same text do not collide; the same id added two ways does', () => {
    const o = BASE + '- [ ] 1.4 Agent: app: add search <!-- id: t-ddd444 -->\n';
    const t = BASE + '- [ ] 1.4 Agent: app: add export <!-- id: t-eee555 -->\n';
    const r = mergePlanText(BASE, o, t);
    expect(r.conflicts).toEqual([]);
    expect(r.text).toContain('add search');
    expect(r.text).toContain('add export');
    const same = mergePlanText(BASE, o, BASE + '- [ ] 1.4 Agent: app: add search again <!-- id: t-ddd444 -->\n');
    expect(same.text).toBeNull();
    expect(same.conflicts[0]).toMatchObject({ kind: 'both-added', key: 't-ddd444' });
  });

  it('a task moved or renumbered on one side stays one task, and an edit to another task still merges', () => {
    // ours renumbers 1.3 to 2.1 and moves it first; theirs ticks 1.1
    const ours = `# Ship the app\n- [ ] 2.1 Owner: pick the name <!-- id: t-ccc333 -->\n- [ ] 1.1 Agent: app: build the page <!-- id: t-aaa111 -->\n- [ ] 1.2 Agent: app: write the tests <!-- id: t-bbb222 -->\n`;
    const theirs = BASE.replace('- [ ] 1.1', '- [x] 1.1');
    const r = mergePlanText(BASE, ours, theirs);
    expect(r.conflicts).toEqual([]);
    const lines = (r.text ?? '').split('\n');
    expect(lines.filter((l) => l.startsWith('- ')).map((l) => /<!-- id: (\S+) -->/.exec(l)?.[1])).toEqual(['t-ccc333', 't-aaa111', 't-bbb222']);
    expect(r.text).toContain('- [x] 1.1 Agent: app: build the page');
    expect(r.text).toContain('2.1 Owner: pick the name');
  });

  it('takes the order of the side that reordered, and puts a task the other side added after the one before it', () => {
    const reordered = `# Ship the app\n- [ ] 1.3 Owner: pick the name <!-- id: t-ccc333 -->\n- [ ] 1.1 Agent: app: build the page <!-- id: t-aaa111 -->\n- [ ] 1.2 Agent: app: write the tests <!-- id: t-bbb222 -->\n`;
    const added = BASE.replace('<!-- id: t-aaa111 -->\n', '<!-- id: t-aaa111 -->\n- [ ] 1.1a Agent: app: new one <!-- id: t-fff666 -->\n');
    const r = mergePlanText(BASE, added, reordered);
    expect(r.conflicts).toEqual([]);
    const order = (r.text ?? '').split('\n').filter((l) => l.startsWith('- ')).map((l) => /id: (\S+) -->/.exec(l)?.[1]);
    expect(order).toEqual(['t-ccc333', 't-aaa111', 't-fff666', 't-bbb222']);
  });

  it('keeps text between tasks, and moves it to the task before when its own task is removed', () => {
    const base = '# T\n- [ ] 1.1 Agent: one <!-- id: t-1 -->\n## Part two\n- [ ] 2.1 Agent: two <!-- id: t-2 -->\n';
    const theirs = base.replace(/- \[ \] 2\.1[^\n]*\n/, '');
    const r = mergePlanText(base, base, theirs);
    expect(r.text).toContain('## Part two');
    const edited = base.replace('# T', '# Title now');
    expect(mergePlanText(base, edited, base.replace('one', 'uno')).text).toContain('# Title now');
  });

  it('knows a task with no id by its number', () => {
    const base = '- [ ] 1.1 Agent: a\n- [ ] 1.2 Agent: b\n';
    const r = mergePlanText(base, base.replace('a\n', 'a2\n'), base.replace('b\n', 'b2\n'));
    expect(r.conflicts).toEqual([]);
    expect(r.text).toBe('- [ ] 1.1 Agent: a2\n- [ ] 1.2 Agent: b2\n');
  });
});

describe('plan ids and plan merge', () => {
  const put = (dir: string, rel: string, text: string) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
  const get = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');
  const F = 'openspec/changes/wp-1-x/tasks.md';

  it('plan ids shows the count and writes only with --write', async () => {
    const dir = tempDir();
    try {
      put(dir, F, '- [ ] 1.1 Agent: one\n- [ ] 1.2 Agent: two\n');
      const a = await cli(['plan', 'ids', '--cwd', dir]);
      expect(a.code, a.err).toBe(0);
      expect(a.out).toContain('2 tasks in 1 file have no id');
      expect(get(dir, F)).toBe('- [ ] 1.1 Agent: one\n- [ ] 1.2 Agent: two\n');
      const b = await cli(['plan', 'ids', '--write', '--cwd', dir]);
      expect(b.out).toContain('added 2 ids');
      expect(get(dir, F)).toMatch(/one <!-- id: t-[0-9a-f]+ -->\n- \[ \] 1\.2 Agent: two <!-- id: t-[0-9a-f]+ -->\n/);
      expect((await cli(['plan', 'ids', '--cwd', dir])).out).toContain('already has an id');
    } finally { cleanup(dir); }
  });

  it('plan merge merges two plan folders by task and writes into ours only with --write', async () => {
    const base = tempDir(); const ours = tempDir(); const theirs = tempDir();
    try {
      put(base, F, BASE); put(ours, F, BASE.replace('- [ ] 1.1', '- [x] 1.1')); put(theirs, F, BASE.replace('pick the name', 'pick the name today'));
      const dry = await cli(['plan', 'merge', ours, theirs, '--base', base]);
      expect(dry.code, dry.err).toBe(0);
      expect(dry.out).toContain('no conflicts');
      expect(dry.out).toContain('would change');
      expect(get(ours, F)).not.toContain('today');
      const w = await cli(['plan', 'merge', ours, theirs, '--base', base, '--write']);
      expect(w.code, w.err).toBe(0);
      expect(get(ours, F)).toContain('- [x] 1.1');
      expect(get(ours, F)).toContain('pick the name today');
      expect(get(theirs, F)).toBe(BASE.replace('pick the name', 'pick the name today'));
      expect((await cli(['plan', 'merge', ours, theirs, '--base', base, '--write'])).out).toContain('Nothing to write');
    } finally { cleanup(base); cleanup(ours); cleanup(theirs); }
  });

  it('a conflict stops the merge: it prints the cards, exits 1 and writes nothing, not even the tasks that merged cleanly', async () => {
    const base = tempDir(); const ours = tempDir(); const theirs = tempDir();
    try {
      const o = BASE.replace('- [ ] 1.2', '- [x] 1.2').replace('build the page', 'build the page in React');
      const t = BASE.replace('build the page', 'build the page in Astro');
      put(base, F, BASE); put(ours, F, o); put(theirs, F, t);
      const r = await cli(['plan', 'merge', ours, theirs, '--base', base, '--write']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('1 task changed on both sides. Nothing was merged and nothing was written.');
      expect(r.err).toContain('in React');
      expect(r.err).toContain('in Astro');
      expect(get(ours, F)).toBe(o);
      expect(get(theirs, F)).toBe(t);
      const j = await cli(['plan', 'merge', ours, theirs, '--base', base, '--json']);
      expect(j.code).toBe(1);
      expect(JSON.parse(j.out)).toMatchObject({ ok: false, wrote: 0, conflicts: [{ key: 't-aaa111', kind: 'both-edited' }] });
    } finally { cleanup(base); cleanup(ours); cleanup(theirs); }
  });

  it('merges single tasks.md files, and refuses a mix of folders and files or a missing base', async () => {
    const dir = tempDir();
    try {
      put(dir, 'b.md', BASE); put(dir, 'o.md', BASE.replace('- [ ] 1.1', '- [x] 1.1')); put(dir, 't.md', BASE.replace('write the tests', 'write more tests'));
      const w = await cli(['plan', 'merge', join(dir, 'o.md'), join(dir, 't.md'), '--base', join(dir, 'b.md'), '--write']);
      expect(w.code, w.err).toBe(0);
      expect(get(dir, 'o.md')).toContain('write more tests');
      expect(get(dir, 'o.md')).toContain('- [x] 1.1');
      expect((await cli(['plan', 'merge', join(dir, 'o.md'), join(dir, 't.md')])).code).toBe(1);
      const mixed = await cli(['plan', 'merge', join(dir, 'o.md'), dir, '--base', join(dir, 'b.md')]);
      expect(mixed.code).toBe(1);
      expect(mixed.err).toContain('all be plan folders, or all be single tasks.md files');
    } finally { cleanup(dir); }
  });

  it('is offline: the merge reads and writes files only', () => {
    const src = readFileSync(join(import.meta.dirname, '../src/plan/merge.ts'), 'utf8') + readFileSync(join(import.meta.dirname, '../src/commands/plan-merge.ts'), 'utf8');
    expect(src).not.toMatch(/fetch\(|node:https?|node:net|child_process/);
  });
});
