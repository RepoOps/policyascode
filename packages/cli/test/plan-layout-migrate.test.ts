import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { migrateCommand } from '../src/commands/migrate.js';
import { updateCommand } from '../src/commands/update.js';
import { buildData } from '../src/plan/page/model.js';
import { defaultLayout, LAYOUT_PATH, layoutText, parseLayout, readLayout } from '../src/plan/page/layout.js';
import { applyOp } from '../src/plan/page/layoutops.js';
import { describeChanges, migrateLayout, pageChanges, pageManifest, readManifest } from '../src/plan/page/changes.js';
import { REGISTRY, type PanelDef } from '../src/plan/page/registry.js';
import { renderPage } from '../src/plan/page/render.js';
import { checkForUpdate } from '../src/update/index.js';
import { cleanup, cli, tempDir } from './helpers.js';
import { planFolder } from './plan-fixture.js';

// wp-201 40.5: updates carry the layout forward. `update --check` lists what a release changes in the page; `migrate` adds new panels at
// the end, marked New, in the state the person chooses, maps a renamed panel through its alias, and never moves or removes the
// person's arrangement. The "next release" is a made-up registry one renderer version ahead, so no real panel has to change.

const base = REGISTRY[0] as PanelDef;
const fake = (id: string, arrived: number, extra: Partial<PanelDef> = {}): PanelDef => ({ ...base, id, title: `The ${id} panel`, arrived, aliases: [], defaults: { ...base.defaults, id, title: `The ${id} panel`, section: 'plan', place: 'full', options: {} }, ...extra });
// version 2: two panels are new, and for-a-person is now called owner-tasks
const NEXT: PanelDef[] = [
  ...REGISTRY.map((d) => (d.id === 'for-a-person' ? { ...d, id: 'owner-tasks', aliases: ['for-a-person'], renamedIn: 5, defaults: { ...d.defaults, id: 'owner-tasks' } } : d)),
  fake('cost-by-model', 5),
  fake('time-to-done', 5),
];

// the layout of a person who made version 1 their own: reordered, retitled, one panel hidden, one removed, one custom
function older() {
  const l = defaultLayout();
  l.panels = l.panels.filter((p) => p.id !== 'timeline');
  l.panels.reverse();
  const hid = l.panels.find((p) => p.id === 'burndown');
  if (hid) hid.visible = false;
  const fp = l.panels.find((p) => p.id === 'for-a-person');
  if (fp) { fp.title = 'Only me'; fp.options = { top: 3, columns: 'Task', sort: '' }; }
  l.panels.splice(2, 0, { id: 'mine', visible: true, title: 'My panel', section: 'plan', place: 'half', options: {}, custom: { show: 'tile', sources: ['plan:open'] } });
  l.notes = [{ id: 'n1', title: 'Note', markdown: 'kept' }];
  l.look = { accent: '#112233', font: 'serif', density: 'compact' };
  return l;
}

describe('what a release changes in the page', () => {
  it('counts new panels, renamed panels and fixes between two renderer versions', () => {
    const c = pageChanges(4, 5, NEXT, [{ renderer: 5, text: 'the burndown no longer rounds the last day' }, { renderer: 6, text: 'later' }]);
    expect(c.added.map((a) => a.id)).toEqual(['cost-by-model', 'time-to-done']);
    expect(c.renamed).toEqual([{ from: 'for-a-person', to: 'owner-tasks' }]);
    expect(c.fixes).toEqual(['the burndown no longer rounds the last day']);
    const lines = describeChanges(c);
    expect(lines[0]).toBe('The master plan page: 2 new panels (cost-by-model, time-to-done), 1 renamed (for-a-person is now owner-tasks), 1 fix.');
    expect(lines.join('\n')).toContain('fix: the burndown no longer rounds the last day');
    expect(lines.join('\n')).toContain('Your layout file is not touched by the update');
    // nothing for a page that is already at the release's version
    expect(describeChanges(pageChanges(5, 5, NEXT, []))).toEqual([]);
    expect(pageChanges(1, 1).added).toEqual([]);
  });

  it('is published as a manifest that reads back, and a damaged one says nothing', () => {
    const m = pageManifest();
    expect(readManifest(JSON.stringify(m))).toEqual(m);
    expect(readManifest('not json')).toBeNull();
    expect(readManifest(JSON.stringify({ ...m, schema: 'other/v1' }))).toBeNull();
    expect(readManifest(JSON.stringify({ ...m, panels: [{ id: 5 }] }))).toBeNull();
    const built = join(import.meta.dirname, '../page-changes.json');
    if (existsSync(built)) expect(readManifest(readFileSync(built, 'utf8'))).toEqual(m);
  });
});

describe('migrate carries the layout forward', () => {
  it('adds the new panels at the end, marked New and hidden, renames through the alias in place, and keeps the arrangement', () => {
    const before = older();
    const r = migrateLayout(before, { to: 5, registry: NEXT });
    expect(r.changed).toBe(true);
    expect(r.added).toEqual(['cost-by-model', 'time-to-done']);
    expect(r.renamed).toEqual([{ from: 'for-a-person', to: 'owner-tasks' }]);
    const ids = r.layout.panels.map((p) => p.id);
    // the old order, with the renamed panel in its place, then the new ones
    expect(ids).toEqual([...before.panels.map((p) => (p.id === 'for-a-person' ? 'owner-tasks' : p.id)), 'cost-by-model', 'time-to-done']);
    const fresh = r.layout.panels.slice(-2);
    expect(fresh.map((p) => [p.visible, p.new])).toEqual([[false, true], [false, true]]);
    const renamed = r.layout.panels.find((p) => p.id === 'owner-tasks');
    expect(renamed).toMatchObject({ title: 'Only me', options: { top: 3, columns: 'Task', sort: '' } });
    expect(r.layout.panels.find((p) => p.id === 'burndown')?.visible).toBe(false);
    expect(r.layout.panels.find((p) => p.id === 'mine')?.custom?.sources).toEqual(['plan:open']);
    expect(r.layout.notes).toEqual(before.notes);
    expect(r.layout.look).toEqual(before.look);
    expect(r.layout.rendererVersion).toBe(5);
    // the panel the person removed before is not brought back, and the input is not changed
    expect(ids).not.toContain('timeline');
    expect(before.rendererVersion).toBe(4);
    expect(before.panels.some((p) => p.id === 'for-a-person')).toBe(true);
    // shown, when the person says so
    expect(migrateLayout(before, { to: 5, registry: NEXT, state: 'visible' }).layout.panels.slice(-2).every((p) => p.visible && p.new)).toBe(true);
  });

  it('does nothing to a layout that is already current, and a second run adds nothing', () => {
    const once = migrateLayout(older(), { to: 5, registry: NEXT }).layout;
    const twice = migrateLayout(once, { to: 5, registry: NEXT });
    expect(twice.changed).toBe(false);
    expect(twice.layout).toEqual(once);
    expect(migrateLayout(defaultLayout()).changed).toBe(false);
  });

  it('a layout loaded after an update keeps its order, the renamed panel, and offers the new panels; the mark survives the file and clears with seen', () => {
    const dir = planFolder();
    try {
      const r = migrateLayout(older(), { to: 5, registry: NEXT });
      const text = layoutText(r.layout);
      // read back through the real parser: the renamed panel is a registry alias here, the New mark is accepted
      const back = parseLayout(text);
      expect(back.errors).toEqual([]);
      expect(back.layout?.panels.at(-1)).toMatchObject({ id: 'time-to-done', new: true, visible: false });
      mkdirSync(join(dir, 'openspec'), { recursive: true });
      writeFileSync(join(dir, LAYOUT_PATH), layoutText({ ...defaultLayout(), panels: defaultLayout().panels.map((p) => (p.id === 'summary' ? { ...p, new: true } : p)) }));
      const lay = readLayout(dir).layout;
      expect(lay.panels.find((p) => p.id === 'summary')?.new).toBe(true);
      const html = renderPage(buildData(dir, lay));
      expect(html).toContain('>New</span></h2>');
      expect(renderPage(buildData(dir, defaultLayout()))).not.toContain('>New</span>');
      const seen = applyOp(lay, { kind: 'seen', id: 'summary' });
      expect(seen.layout?.panels.find((p) => p.id === 'summary')?.new).toBeUndefined();
      expect(parseLayout('{"panels":[{"id":"summary","new":"yes"}]}').errors.join()).toContain('new must be true or false');
    } finally { cleanup(dir); }
  });

  it('plan layout seen clears the mark in the file', async () => {
    const dir = planFolder();
    try {
      mkdirSync(join(dir, 'openspec'), { recursive: true });
      writeFileSync(join(dir, LAYOUT_PATH), layoutText({ ...defaultLayout(), panels: defaultLayout().panels.map((p) => (p.id === 'summary' ? { ...p, new: true } : p)) }));
      const r = await cli(['plan', 'layout', 'seen', 'summary', '--cwd', dir]);
      expect(r.code, r.err).toBe(0);
      expect(readFileSync(join(dir, LAYOUT_PATH), 'utf8')).not.toContain('"new"');
    } finally { cleanup(dir); }
  });
});

describe('the migrate command, for the layout file', () => {
  const setup = () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'openspec', 'changes'), { recursive: true });
    writeFileSync(join(dir, LAYOUT_PATH), layoutText(older()));
    return dir;
  };
  const run = async (dir: string, over: Partial<Parameters<typeof migrateCommand>[0]> = {}) => {
    const out: string[] = []; const err: string[] = [];
    const code = await migrateCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => err.push(l) }, panelRegistry: NEXT, rendererTo: 5, ...over });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('shows the diff and writes nothing until a yes', async () => {
    const dir = setup();
    try {
      const before = readFileSync(join(dir, LAYOUT_PATH), 'utf8');
      const no = await run(dir, { confirm: async () => false, newPanels: 'hidden' });
      expect(no.code).toBe(0);
      expect(no.out).toContain('adds 2 new panels at the end, marked New, hidden: cost-by-model, time-to-done');
      expect(no.out).toContain('renames for-a-person to owner-tasks, in the same place');
      expect(no.out).toContain('Nothing was written.');
      expect(readFileSync(join(dir, LAYOUT_PATH), 'utf8')).toBe(before);
      const noTty = await run(dir, { confirm: async () => undefined, newPanels: 'hidden' });
      expect(noTty.code).toBe(1);
      expect(readFileSync(join(dir, LAYOUT_PATH), 'utf8')).toBe(before);
    } finally { cleanup(dir); }
  });

  it('writes the carried layout after a yes, asks whether to show the new panels, and a second run has nothing to do', async () => {
    const dir = setup();
    try {
      const asked: string[] = [];
      const r = await run(dir, { confirm: async (q) => { asked.push(q); return true; } });
      expect(r.code, r.err).toBe(0);
      expect(asked[0]).toContain('Show them on the page now?');
      expect(r.out).toContain('wrote     openspec/master-plan.layout.json');
      const after = readLayout(dir).layout;
      expect(after.panels.slice(-2).map((p) => [p.id, p.visible, p.new])).toEqual([['cost-by-model', true, true], ['time-to-done', true, true]]);
      expect(after.rendererVersion).toBe(5);
      const again = await run(dir, { yes: true });
      expect(again.out).toContain('The page layout is current. Nothing to migrate.');
    } finally { cleanup(dir); }
  });

  it('--yes adds the new panels hidden unless --new-panels says visible', async () => {
    const a = setup(); const b = setup();
    try {
      await run(a, { yes: true });
      expect(readLayout(a).layout.panels.slice(-2).map((p) => p.visible)).toEqual([false, false]);
      await run(b, { yes: true, newPanels: 'visible' });
      expect(readLayout(b).layout.panels.slice(-2).map((p) => p.visible)).toEqual([true, true]);
    } finally { cleanup(a); cleanup(b); }
  });

  it('with the real registry a current layout is left alone, and a repo with neither POLICY.md nor a layout still says POLICY.md is missing', async () => {
    const dir = setup();
    const empty = tempDir();
    try {
      const r = await run(dir, { panelRegistry: undefined, rendererTo: undefined, yes: true });
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('The page layout is current');
      const e = await run(empty);
      expect(e.code).toBe(1);
      expect(e.err).toContain('POLICY.md not found');
    } finally { cleanup(dir); cleanup(empty); }
  });

  it('migrate --new-panels is checked by the command line', async () => {
    const dir = setup();
    try {
      expect((await cli(['migrate', '--new-panels', 'maybe', '--cwd', dir])).err).toContain('--new-panels must be visible or hidden');
      expect((await cli(['plan', 'page', '--new-panels', 'visible', '--cwd', dir])).err).toContain('--new-panels works with migrate');
    } finally { cleanup(dir); }
  });
});

// ---- update --check lists the changes of the release before it is installed ----

function tgz(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const h = Buffer.alloc(512);
    h.write(`package/${name}`, 0, 'utf8');
    h.write('0000644\0', 100);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0', 257);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function registryWith(files: Record<string, string>): typeof fetch {
  const tarball = 'https://registry.test/policyascode/-/policyascode-0.10.0.tgz';
  return (async (url: string) => {
    const u = String(url);
    if (u === 'https://registry.test/policyascode/latest') return new Response(JSON.stringify({ version: '0.10.0', dist: { tarball } }), { status: 200 });
    if (u === tarball) return new Response(new Uint8Array(tgz(files)), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

const RELEASE = { 'CHANGELOG.md': '## [0.10.0] - 2027-01-02\n\n### Added\n\n- panels\n', 'README.md': '## What is built, and what is coming\n\nWritten for version 0.10.0.\n\n## Next\n' };
const manifest2 = JSON.stringify({
  schema: 'policyascode-page-changes/v1',
  renderer: 5,
  panels: NEXT.map((d) => ({ id: d.id, title: d.title, arrived: d.arrived, aliases: d.aliases, ...(d.renamedIn ? { renamedIn: d.renamedIn } : {}) })),
  fixes: [{ renderer: 5, text: 'the burndown no longer rounds the last day' }],
});

describe('update --check and the page', () => {
  it('reads the release manifest and lists new panels, a rename and a fix', async () => {
    const r = await checkForUpdate({ installed: '0.9.0', registry: 'https://registry.test', fetch: registryWith({ ...RELEASE, 'page-changes.json': manifest2 }), renderer: 4 });
    expect(r.status).toBe('newer');
    if (r.status !== 'newer') return;
    expect(r.pageChanges?.added.map((a) => a.id)).toEqual(['cost-by-model', 'time-to-done']);
    expect(r.pageChanges?.renamed).toEqual([{ from: 'for-a-person', to: 'owner-tasks' }]);
    expect(r.pageChanges?.fixes).toHaveLength(1);
  });

  it('prints the line in update --check, installs nothing, and prints no page line for a release that has no manifest', async () => {
    const dir = tempDir();
    try {
      const go = async (files: Record<string, string>) => {
        const out: string[] = [];
        const code = await updateCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => out.push(l) }, check: true, installed: '0.9.0', registry: 'https://registry.test', fetch: registryWith(files), renderer: 4 });
        return { code, text: out.join('\n') };
      };
      const a = await go({ ...RELEASE, 'page-changes.json': manifest2 });
      expect(a.code).toBe(0);
      expect(a.text).toContain('The master plan page: 2 new panels (cost-by-model, time-to-done), 1 renamed (for-a-person is now owner-tasks), 1 fix.');
      expect(a.text).toContain('Run "policyascode migrate" afterward');
      expect(a.text).toContain('Nothing was installed.');
      const b = await go(RELEASE);
      expect(b.text).not.toContain('The master plan page');
      const c = await go({ ...RELEASE, 'page-changes.json': '{"broken":' });
      expect(c.text).not.toContain('The master plan page');
    } finally { cleanup(dir); }
  });
});
