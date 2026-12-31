import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultLayout } from '../src/plan/page/layout.js';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { embed, extract, seal } from '../src/plan/page/record.js';
import { refreshHtml } from '../src/plan/page/refresh.js';
import { RENDERER_VERSION } from '../src/plan/page/types.js';
import { verifyHtml } from '../src/plan/page/verify.js';
import { cleanup, cli, tempDir } from './helpers.js';
import { planFolder } from './plan-fixture.js';

/** A file as an older renderer wrote it: its own page, the same kind of sealed data block, an older renderer version. */
function olderFile(dir: string, version: number): string {
  const layout = defaultLayout();
  layout.rendererVersion = version;
  layout.look.accent = '#aa3366';
  layout.panels = layout.panels.filter((p) => p.id !== 'timeline');
  layout.panels.find((p) => p.id === 'summary')!.title = 'Headline';
  layout.notes = [{ id: 'goals', title: 'Goals', markdown: 'Ship it.' }];
  const data = seal({ ...buildData(dir, layout), rendererVersion: version });
  return `<!DOCTYPE html>\n<html><head><meta name="generator" content="policyascode plan page"><title>Old page</title></head><body><h1>Old renderer ${version}</h1>\n${embed(data)}</body></html>\n`;
}

describe('plan page --from', () => {
  it('draws a file made by an older renderer again, from the file alone, and keeps its data and layout', async () => {
    const repo = planFolder();
    const away = tempDir();
    try {
      const old = olderFile(repo, 0);
      writeFileSync(join(away, 'master-plan.html'), old);
      const before = extract(old)!;
      expect(verifyHtml(old).ok).toBe(true);
      expect(verifyHtml(old).notes[0]).toContain('renderer version 0');
      const r = await cli(['plan', 'page', '--from', 'master-plan.html', '--cwd', away]);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('drawn again by renderer version');
      const html = readFileSync(join(away, 'master-plan.html'), 'utf8');
      expect(html).not.toContain('Old renderer');
      expect(html).toContain('<h2 class="fam-h">Headline</h2>');
      expect(html).toContain('--accent:#aa3366');
      expect(html).toContain('<h3>Goals</h3>');
      expect(html).not.toContain('id="panel-timeline"');
      const v = verifyHtml(html);
      expect(v.ok, v.problems.join()).toBe(true);
      expect(v.notes).toEqual([]);
      const after = extract(html)!;
      expect(after.rendererVersion).toBe(RENDERER_VERSION);
      const { hash: _h, snapshot: _s, rendererVersion: _r, ...keptBefore } = before;
      const { hash: _h2, snapshot: _s2, rendererVersion: _r2, ...keptAfter } = after;
      expect(keptAfter).toEqual(keptBefore);
      expect(after.layout).toEqual(before.layout);
      expect(after.files).toEqual(before.files);
      expect(after.hash).not.toBe(before.hash);
    } finally { cleanup(repo); cleanup(away); }
  });

  it('needs no repo: the folder it runs in holds no plan and no git', async () => {
    const repo = planFolder();
    const away = tempDir();
    try {
      writeFileSync(join(away, 'a.html'), olderFile(repo, 0));
      const r = await cli(['plan', 'page', '--from', 'a.html', '--out', 'b.html', '--cwd', away]);
      expect(r.code, r.err).toBe(0);
      expect(verifyHtml(readFileSync(join(away, 'b.html'), 'utf8')).ok).toBe(true);
      expect(readFileSync(join(away, 'a.html'), 'utf8')).toContain('Old renderer');
      expect(() => readFileSync(join(away, 'openspec/master-plan.layout.json'))).toThrow();
    } finally { cleanup(repo); cleanup(away); }
  });

  it('a second refresh changes nothing, and a file the installed renderer made is already current', async () => {
    const repo = planFolder();
    try {
      mkdirSync(join(repo, 'x'), { recursive: true });
      const fresh = pageOf(buildData(repo));
      writeFileSync(join(repo, 'x', 'p.html'), fresh);
      const a = await cli(['plan', 'page', '--from', 'x/p.html', '--cwd', repo]);
      expect(a.out).toContain(`already drawn by renderer version ${RENDERER_VERSION}`);
      expect(a.out).toContain('is already current');
      expect(readFileSync(join(repo, 'x', 'p.html'), 'utf8')).toBe(fresh);
      writeFileSync(join(repo, 'x', 'o.html'), olderFile(repo, 0));
      await cli(['plan', 'page', '--from', 'x/o.html', '--cwd', repo]);
      const once = readFileSync(join(repo, 'x', 'o.html'), 'utf8');
      const b = await cli(['plan', 'page', '--from', 'x/o.html', '--cwd', repo]);
      expect(b.out).toContain('is already current');
      expect(readFileSync(join(repo, 'x', 'o.html'), 'utf8')).toBe(once);
    } finally { cleanup(repo); }
  });

  it('refuses a file that was edited, one with no block, one from a newer renderer, a missing file and a layout the guardrails refuse', async () => {
    const repo = planFolder();
    const away = tempDir();
    try {
      const old = olderFile(repo, 0);
      writeFileSync(join(away, 'edited.html'), old.replace('"title":"Headline"', '"title":"Edited"'));
      const e = await cli(['plan', 'page', '--from', 'edited.html', '--cwd', away]);
      expect(e.code).toBe(1);
      expect(e.err).toContain('content hash does not match');
      writeFileSync(join(away, 'none.html'), '<html></html>');
      expect((await cli(['plan', 'page', '--from', 'none.html', '--cwd', away])).err).toContain('no master plan data block');
      writeFileSync(join(away, 'newer.html'), olderFile(repo, RENDERER_VERSION + 1));
      expect((await cli(['plan', 'page', '--from', 'newer.html', '--cwd', away])).err).toContain('Update policyascode');
      expect((await cli(['plan', 'page', '--from', 'ghost.html', '--cwd', away])).err).toContain('does not exist');
      const layout = defaultLayout();
      layout.panels[0]!.visible = false;
      const hidden = seal({ ...buildData(repo, layout), rendererVersion: 0 });
      const html = `<html><head><meta name="generator" content="policyascode plan page"></head><body>${embed(hidden)}</body></html>`;
      expect(refreshHtml(html).problems[0]).toContain('layout saved in the file is refused');
      writeFileSync(join(away, 'hidden.html'), html);
      expect((await cli(['plan', 'page', '--from', 'hidden.html', '--cwd', away])).code).toBe(1);
      expect(readFileSync(join(away, 'hidden.html'), 'utf8')).toBe(html);
      writeFileSync(join(away, 'foreign.html'), olderFile(repo, 0).replace('<meta name="generator" content="policyascode plan page">', ''));
      const f = await cli(['plan', 'page', '--from', 'foreign.html', '--cwd', away]);
      expect(f.err).toContain('not written by policyascode plan page');
      expect((await cli(['plan', 'verify', 'x.html', '--from', 'y', '--cwd', away])).err).toContain('--from works with plan page');
      expect((await cli(['next', '--from', 'y', '--cwd', away])).err).toContain('work with plan');
    } finally { cleanup(repo); cleanup(away); }
  });
});
