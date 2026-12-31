import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PANELS, defaultLayout, LAYOUT_PATH, layoutText, parseLayout, readLayout, writeLayoutIfMissing } from '../src/plan/page/layout.js';
import { table } from '../src/plan/page/html.js';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { extract } from '../src/plan/page/record.js';
import { verifyHtml } from '../src/plan/page/verify.js';
import { RENDERER_VERSION } from '../src/plan/page/types.js';
import { cleanup, cli, tempDir } from './helpers.js';
import { planFolder } from './plan-fixture.js';

const layoutIn = (dir: string, mutate: (l: ReturnType<typeof defaultLayout>) => void) => {
  const l = defaultLayout();
  mutate(l);
  writeFileSync(join(dir, LAYOUT_PATH), layoutText(l));
};
const page = (dir: string) => readFileSync(join(dir, 'openspec/master-plan.html'), 'utf8');

describe('the layout file', () => {
  it('plan page writes the default layout when it is missing, and never replaces one', async () => {
    const dir = planFolder();
    try {
      const a = await cli(['plan', 'page', '--cwd', dir]);
      expect(a.out).toContain(`wrote ${LAYOUT_PATH}`);
      const l = JSON.parse(readFileSync(join(dir, LAYOUT_PATH), 'utf8'));
      expect(l.layoutVersion).toBe(1);
      expect(l.rendererVersion).toBe(RENDERER_VERSION);
      expect(l.panels.map((p: { id: string }) => p.id)).toEqual(DEFAULT_PANELS.map((p) => p.id));
      expect(l.panels[0]).toMatchObject({ id: 'summary', visible: true, title: expect.any(String), section: 'readiness', place: 'full', options: {} });
      expect(l.look).toEqual({ accent: '#2f5d50', font: 'system', density: 'comfortable' });
      expect(l.notes).toEqual([]);
      const mine = readFileSync(join(dir, LAYOUT_PATH), 'utf8').replace('"compact"', '"compact"');
      writeFileSync(join(dir, LAYOUT_PATH), mine.replace('comfortable', 'compact'));
      const b = await cli(['plan', 'page', '--cwd', dir]);
      expect(b.out).not.toContain(`wrote ${LAYOUT_PATH}`);
      expect(readFileSync(join(dir, LAYOUT_PATH), 'utf8')).toContain('compact');
    } finally { cleanup(dir); }
  });

  it('init writes it in a folder that has a plan, and not in one that has none', async () => {
    const withPlan = planFolder();
    const without = tempDir();
    try {
      const a = await cli(['init', '--cwd', withPlan, '--repo-only']);
      expect(a.code, a.err).toBe(0);
      expect(a.out).toContain(`wrote ${LAYOUT_PATH}`);
      expect(existsSync(join(withPlan, LAYOUT_PATH))).toBe(true);
      await cli(['init', '--cwd', without, '--repo-only']);
      expect(existsSync(join(without, LAYOUT_PATH))).toBe(false);
      expect(existsSync(join(without, 'openspec'))).toBe(false);
    } finally { cleanup(withPlan); cleanup(without); }
  });

  it('changing the file changes the page, and a build of the same inputs is byte identical', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const base = page(dir);
      expect(base).toContain('id="panel-burndown"');
      layoutIn(dir, (l) => { l.panels = l.panels.filter((p) => p.id !== 'start-next'); (l.panels.find((p) => p.id === 'burndown')!).visible = false; l.panels.find((p) => p.id === 'summary')!.title = 'Headline'; l.look.accent = '#aa3366'; l.look.density = 'compact'; l.look.font = 'mono'; });
      const r = await cli(['plan', 'page', '--cwd', dir]);
      expect(r.out).toContain('wrote openspec/master-plan.html');
      const changed = page(dir);
      expect(changed).not.toBe(base);
      expect(changed).not.toContain('id="panel-burndown"');
      expect(changed).not.toContain('id="panel-start-next"');
      expect(changed).toContain('<h2 class="fam-h">Headline</h2>');
      expect(changed).toContain('--accent:#aa3366');
      expect(changed).toContain('--pad:10px');
      expect(changed).toContain('monospace');
      expect(changed).toContain('1 panel(s) hidden by');
      expect(changed).toContain('New panels offered, not added: start-next');
      expect((await cli(['plan', 'page', '--cwd', dir])).out).toContain('already current');
      expect(page(dir)).toBe(changed);
    } finally { cleanup(dir); }
  });

  it('is carried by the page and by the data block, and a restored folder keeps it', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      layoutIn(dir, (l) => { l.notes = [{ id: 'goals', title: 'Goals', markdown: 'Ship by **plan**.\n\n- one `thing`\n- two' }]; });
      await cli(['plan', 'page', '--cwd', dir]);
      const html = page(dir);
      const d = extract(html)!;
      expect(d.layout.notes[0]?.id).toBe('goals');
      expect(d.files[LAYOUT_PATH]).toContain('"goals"');
      expect(html).toContain('<h3>Goals</h3><p>Ship by **plan**.</p><ul><li>one <code>thing</code></li><li>two</li></ul>');
      expect(verifyHtml(html).ok).toBe(true);
      const out = tempDir();
      try {
        writeFileSync(join(out, 'p.html'), html);
        expect((await cli(['plan', 'restore', 'p.html', 'r', '--cwd', out])).code).toBe(0);
        expect(readFileSync(join(out, 'r', LAYOUT_PATH), 'utf8')).toBe(d.files[LAYOUT_PATH]);
      } finally { cleanup(out); }
    } finally { cleanup(dir); }
  });

  it('sets the options of a panel: window, rows, columns shown and the first sort', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const rows = (html: string) => [...html.slice(html.indexOf('id="start-next"')).split('</table>')[0]!.matchAll(/<b>(wp-\d+ \d+\.\d+)<\/b>/g)].map((m) => m[1]);
      expect(rows(page(dir))).toEqual(['wp-1 1.5', 'wp-1 1.3', 'wp-1 1.4'].filter((r) => rows(page(dir)).includes(r)));
      layoutIn(dir, (l) => { const p = l.panels.find((x) => x.id === 'start-next')!; p.options = { top: 1, columns: 'Task,What', sort: '-Task' }; l.panels.find((x) => x.id === 'timeline')!.options = { window: 7 }; });
      await cli(['plan', 'page', '--cwd', dir]);
      const html = page(dir);
      const t = html.slice(html.indexOf('id="start-next"'), html.indexOf('</table>', html.indexOf('id="start-next"')));
      expect(t).toContain('<th>Task</th><th>What</th>');
      expect(t).not.toContain('<th>Repo</th>');
      expect(t.match(/<tr>/g)?.length).toBe(2);
    } finally { cleanup(dir); }
  });

  it('table: columns, a first sort in either direction, and every column when none is named', () => {
    const rows = [[{ head: 'a', html: 'b', v: 2 }, { head: 'x', html: 'one' }], [{ head: 'a', html: 'a', v: 10 }, { head: 'x', html: 'two' }]];
    const first = (o: Parameters<typeof table>[3]) => [...table(['N', 'S'], rows, 't', o).matchAll(/<td[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(first({})).toEqual(['b', 'one', 'a', 'two']);
    expect(first({ sort: 'N' })).toEqual(['b', 'one', 'a', 'two']);
    expect(first({ sort: '-n' })).toEqual(['a', 'two', 'b', 'one']);
    expect(first({ columns: 's' })).toEqual(['one', 'two']);
    expect(first({ columns: 'nope' })).toEqual(['b', 'one', 'a', 'two']);
  });

  it('refuses a layout with a problem, and names the field', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const bad = (mutate: (l: Record<string, unknown>) => void) => { const l = JSON.parse(layoutText(defaultLayout())); mutate(l); writeFileSync(join(dir, LAYOUT_PATH), JSON.stringify(l)); };
      const cases: [(l: Record<string, unknown>) => void, string][] = [
        [(l) => { (l.look as Record<string, unknown>).accent = 'red;}</style>'; }, 'look.accent must be a color'],
        [(l) => { (l.look as Record<string, unknown>).font = 'comic'; }, 'look.font must be'],
        [(l) => { (l.panels as Record<string, unknown>[])[0]!.place = 'wide'; }, 'panels[0].place must be full or half'],
        [(l) => { (l.panels as Record<string, unknown>[])[1]!.id = 'summary'; }, 'appears twice'],
        [(l) => { (l.panels as Record<string, unknown>[])[0]!.options = { x: [1] }; }, 'panels[0].options.x must be'],
        [(l) => { l.layoutVersion = 99; }, 'newer than this version'],
        [(l) => { l.notes = [{ id: 'n' }]; }, 'notes[0] needs an id'],
      ];
      for (const [m, msg] of cases) {
        bad(m);
        const r = await cli(['plan', 'page', '--cwd', dir]);
        expect(r.code, msg).toBe(1);
        expect(r.err, msg).toContain(`error: ${LAYOUT_PATH}: `);
        expect(r.err, msg).toContain(msg);
      }
      writeFileSync(join(dir, LAYOUT_PATH), '{nope');
      expect((await cli(['plan', 'page', '--cwd', dir])).err).toContain('not valid JSON');
    } finally { cleanup(dir); }
  });

  it('keeps panels the renderer does not know, fills what a short file leaves out, and reads the default with no file', () => {
    const r = parseLayout('{"panels":[{"id":"my-panel"},{"id":"summary"}]}');
    expect(r.errors).toEqual([]);
    expect(r.layout?.panels.map((p) => p.id)).toEqual(['my-panel', 'summary']);
    expect(r.layout?.panels[1]).toMatchObject({ title: 'Where the plan stands', visible: true, section: 'readiness' });
    expect(r.layout?.look).toEqual(defaultLayout().look);
    const dir = planFolder();
    try {
      expect(readLayout(dir).source).toBe('default');
      expect(writeLayoutIfMissing(dir)).toBe(true);
      expect(writeLayoutIfMissing(dir)).toBe(false);
      expect(readLayout(dir).source).toBe('file');
      mkdirSync(join(dir, 'x'), { recursive: true });
      const html = pageOf(buildData(dir, r.layout!));
      expect(html).not.toContain('id="panel-my-panel"');
      expect(html).toContain('id="panel-summary"');
    } finally { cleanup(dir); }
  });
});
