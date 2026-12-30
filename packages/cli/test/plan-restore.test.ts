import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { restoreFiles, safePath, verifyHtml } from '../src/plan/page/verify.js';
import { cleanup, cli, tempDir } from './helpers.js';
import { git, planFolder, RUNS, withFactory } from './plan-fixture.js';

const put = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const PAGE = 'openspec/master-plan.html';

describe('plan verify and plan restore', () => {
  it('verifies a page it built, and prints the snapshot and hash', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const r = await cli(['plan', 'verify', PAGE, '--cwd', dir]);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toMatch(/ok: .* is intact\. Snapshot mp-[0-9a-f]{12}, content hash [0-9a-f]{64}, 7 tasks, 3 source files/);
    } finally { cleanup(dir); }
  });

  it('deleting the openspec folder and restoring from the file gives identical files', async () => {
    const dir = planFolder();
    try {
      put(dir, 'openspec/roles.json', '{"owner":["a"]}\r\n');
      put(dir, 'openspec/changes/wp-1-first/proposal.md', '# Ship the app\r\n\r\nWhy.\r\n');
      put(dir, 'POLICY.md', '---\npolicy: x\n---\n');
      withFactory(dir, { 'runs.jsonl': RUNS, 'measures.json': '{"a":1}' });
      git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'plan');
      await cli(['plan', 'page', '--cwd', dir, '--out', 'master-plan.html']);
      const before = buildData(dir).files;
      expect(Object.keys(before).length).toBe(8);
      const html = readFileSync(join(dir, 'master-plan.html'), 'utf8');
      const fresh = tempDir();
      try {
        writeFileSync(join(fresh, 'master-plan.html'), html);
        const r = await cli(['plan', 'restore', 'master-plan.html', 'out', '--cwd', fresh]);
        expect(r.code, r.err).toBe(0);
        expect(r.out).toContain('restored 8 file(s) into out');
        for (const [p, text] of Object.entries(before)) expect(readFileSync(join(fresh, 'out', p), 'utf8'), p).toBe(text);
        // and the rebuilt folder builds the same plan
        expect(Object.keys(buildData(join(fresh, 'out')).files)).toEqual(Object.keys(before));
        // restoring again over identical files is fine and writes nothing
        const again = await cli(['plan', 'restore', 'master-plan.html', 'out', '--cwd', fresh]);
        expect(again.out).toContain('restored 0 file(s) into out (8 already identical)');
      } finally { cleanup(fresh); }
      rmSync(join(dir, 'openspec'), { recursive: true, force: true });
      const here = await cli(['plan', 'restore', 'master-plan.html', '.', '--cwd', dir]);
      expect(here.code, here.err).toBe(0);
      expect(buildData(dir).files).toEqual(before);
    } finally { cleanup(dir); }
  });

  it('refuses a hand edited file: in the data, in the page, or with the block cut out', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const html = readFileSync(join(dir, PAGE), 'utf8');
      const edits: Record<string, string> = {
        'a task edited in the data block': html.split('pick the name').join('pick a name'),
        'the hash replaced': html.replace(/"hash":"[0-9a-f]{64}"/, `"hash":"${'0'.repeat(64)}"`),
        'the page text edited': html.replace('Master plan</h1>', 'Master plan, approved</h1>'),
        'the block removed': html.replace(/<script type="application\/json" id="master-plan-data">[\s\S]*<\/script>/, ''),
      };
      for (const [name, edited] of Object.entries(edits)) {
        expect(edited, name).not.toBe(html);
        writeFileSync(join(dir, 'edited.html'), edited);
        const v = await cli(['plan', 'verify', 'edited.html', '--cwd', dir]);
        expect(v.code, name).toBe(1);
        const r = await cli(['plan', 'restore', 'edited.html', 'out', '--cwd', dir]);
        expect(r.code, name).toBe(1);
        expect(r.err, name).toContain('error: edited.html:');
        expect(() => readFileSync(join(dir, 'out/openspec/changes/wp-1-first/tasks.md'))).toThrow();
      }
    } finally { cleanup(dir); }
  });

  it('says what is wrong in words a person can act on', () => {
    expect(verifyHtml('<p>none</p>').problems).toEqual(['the file has no master plan data block']);
    const dir = planFolder();
    try {
      const html = pageOf(buildData(dir));
      expect(verifyHtml(html.split('pick the name').join('pick a name')).problems[0]).toMatch(/content hash does not match/);
      expect(verifyHtml(html.replace('Master plan</h1>', 'Mine</h1>')).problems).toEqual(['the page was edited: it is not what its data block draws']);
      expect(verifyHtml(html).ok).toBe(true);
      // a file that CRLF line ends (a checkout with autocrlf) still verifies
      expect(verifyHtml(html.replace(/\n/g, '\r\n')).ok).toBe(true);
    } finally { cleanup(dir); }
  });

  it('refuses to overwrite a file that holds other content, and writes nothing', async () => {
    const dir = planFolder();
    const target = tempDir();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      put(target, 'openspec/changes/wp-2-second/tasks.md', 'other');
      const r = await cli(['plan', 'restore', join(dir, PAGE), target, '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('already have other content');
      expect(() => readFileSync(join(target, 'openspec/changes/wp-1-first/tasks.md'))).toThrow();
    } finally { cleanup(dir); cleanup(target); }
  });

  it('refuses a sealed record whose paths leave the folder, and a link in the way', () => {
    const dir = planFolder();
    const target = tempDir();
    try {
      for (const bad of ['openspec/../outside.txt', '/etc/x', 'C:/x', 'openspec\\x', 'docs/x.md', 'openspec//x', 'openspec/./x']) {
        expect(safePath(bad), bad).toBe(false);
        const d = buildData(dir);
        d.files[bad] = 'x';
        const v = verifyHtml(pageOf(d));
        expect(v.ok).toBe(true);
        expect(() => restoreFiles(v.data!, target), bad).toThrow(/will not write/);
      }
      expect(safePath('POLICY.md')).toBe(true);
      expect(safePath('openspec/a/b.md')).toBe(true);
      mkdirSync(join(target, 'openspec/changes/wp-1-first'), { recursive: true });
      try {
        symlinkSync(join(dir, 'x'), join(target, 'openspec/changes/wp-1-first/tasks.md'));
        expect(() => restoreFiles(buildData(dir), target)).toThrow(/is a link/);
      } catch (e) { if (!/link/.test((e as Error).message)) { /* no links on this machine */ } }
    } finally { cleanup(dir); cleanup(target); }
  });

  it('asks for what it needs', async () => {
    expect((await cli(['plan', 'verify'])).err).toContain('name the master plan file');
    expect((await cli(['plan', 'verify', 'nope.html'])).err).toContain('does not exist');
    expect((await cli(['plan', 'restore', 'x.html'])).err).toContain('name the file and the folder');
    expect((await cli(['plan', 'verify', 'a', 'b'])).err).toContain('unexpected argument');
  });
});
