import { request } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { startEditor } from '../src/plan/page/editor.js';
import { defaultLayout, LAYOUT_PATH, layoutText, readLayout, DEFAULT_PANELS } from '../src/plan/page/layout.js';
import { applyOp, diffText } from '../src/plan/page/layoutops.js';
import { cleanup, cli } from './helpers.js';
import { planFolder } from './plan-fixture.js';

const file = (dir: string) => join(dir, LAYOUT_PATH);
const ids = (dir: string) => readLayout(dir).layout.panels.map((p) => p.id);
const run = async (dir: string, ...a: string[]) => cli(['plan', 'layout', ...a, '--cwd', dir]);

describe('plan layout', () => {
  it('lists the panels in order, with the version each arrived in and the ones not yet in the layout', async () => {
    const dir = planFolder();
    try {
      const a = await run(dir, 'list');
      expect(a.code, a.err).toBe(0);
      expect(a.out).toContain('(not written yet; this is the default)');
      expect(a.out).toMatch(/\s1\s+shown\s+summary\s+readiness\/full\s+Where the plan stands\s+\[since version 1\]/);
      expect(existsSync(file(dir))).toBe(false);
      await run(dir, 'remove', 'timeline');
      const b = await run(dir);
      expect(b.out).not.toContain('(not written yet');
      expect(b.out).toContain('Available, not in your layout');
      expect(b.out).toMatch(/timeline\s+Tasks added and finished\s+\[since version 1\]/);
      const j = JSON.parse((await run(dir, 'list', '--json')).out);
      expect(j.available.map((x: { id: string }) => x.id)).toEqual(['timeline']);
      expect(j.panels[0]).toMatchObject({ position: 1, id: 'summary', arrived: 1 });
    } finally { cleanup(dir); }
  });

  it('hide, show, move, remove and add each change the file, and print the diff first', async () => {
    const dir = planFolder();
    try {
      const h = await run(dir, 'hide', 'burndown');
      expect(h.code, h.err).toBe(0);
      expect(h.out).toContain(`--- ${LAYOUT_PATH}`);
      expect(h.out).toContain('+      "visible": false,');
      expect(h.out).toContain('-      "visible": true,');
      expect(h.out).toContain(`wrote ${LAYOUT_PATH}`);
      expect(readLayout(dir).layout.panels.find((p) => p.id === 'burndown')?.visible).toBe(false);
      await run(dir, 'show', 'burndown');
      expect(readLayout(dir).layout.panels.find((p) => p.id === 'burndown')?.visible).toBe(true);
      const m = await run(dir, 'move', 'changes', '--to', '2');
      expect(m.code, m.err).toBe(0);
      expect(ids(dir).slice(0, 3)).toEqual(['summary', 'changes', 'burndown']);
      await run(dir, 'remove', 'changes');
      expect(ids(dir)).not.toContain('changes');
      const a = await run(dir, 'add', 'changes', '--to', '1', '--title', 'All tasks');
      expect(a.code, a.err).toBe(0);
      expect(readLayout(dir).layout.panels[0]).toMatchObject({ id: 'changes', title: 'All tasks', visible: true });
      const again = await run(dir, 'hide', 'burndown');
      expect(again.out).toContain('wrote');
      const same = await run(dir, 'hide', 'burndown');
      expect(same.out).toContain('no change');
    } finally { cleanup(dir); }
  });

  it('sets options against the schema and refuses a wrong one', async () => {
    const dir = planFolder();
    try {
      const a = await run(dir, 'set', 'start-next', '--set', 'top=3', '--set', 'sort=-Task', '--title', 'Next up', '--place', 'half');
      expect(a.code, a.err).toBe(0);
      expect(readLayout(dir).layout.panels.find((p) => p.id === 'start-next')).toMatchObject({ title: 'Next up', place: 'half', options: { top: 3, sort: '-Task', columns: '#,Task,Repo,What,Frees,Source' } });
      const bad = await run(dir, 'set', 'start-next', '--set', 'top=0');
      expect(bad.code).toBe(1);
      expect(bad.err).toContain('top must be 1 or more');
      expect((await run(dir, 'set', 'start-next', '--set', 'nope=1')).err).toContain('has no option "nope"');
      expect((await run(dir, 'set', 'start-next', '--set', 'novalue')).err).toContain('name=value');
      expect((await run(dir, 'set', 'start-next')).err).toContain('nothing to set');
      expect(readLayout(dir).layout.panels.find((p) => p.id === 'start-next')?.options.top).toBe(3);
    } finally { cleanup(dir); }
  });

  it('adds a custom panel from a measure with no code, and the page draws it', async () => {
    const dir = planFolder();
    try {
      const a = await run(dir, 'add', 'my-open', '--source', 'plan:open', '--source', 'plan:done', '--as', 'tile', '--title', 'Open and done');
      expect(a.code, a.err).toBe(0);
      expect(readLayout(dir).layout.panels.at(-1)).toMatchObject({ id: 'my-open', title: 'Open and done', section: 'plan', custom: { show: 'tile', sources: ['plan:open', 'plan:done'] } });
      await cli(['plan', 'page', '--cwd', dir]);
      expect(readFileSync(join(dir, 'openspec/master-plan.html'), 'utf8')).toContain('<h2>Open and done</h2></summary><div class="docbody"><div class="tiles">');
      expect((await run(dir, 'add', 'summary2', '--source', 'plan:nope', '--as', 'tile')).err).toContain('not a plan field');
      expect((await run(dir, 'add', 'x', '--source', 'plan:open')).err).toContain('--as');
      expect((await run(dir, 'add', 'x', '--as', 'dial', '--source', 'plan:open')).err).toContain('table, tile or chart');
      expect((await run(dir, 'add', 'nothing')).err).toContain('no built in panel "nothing"');
      expect((await run(dir, 'add', 'summary')).err).toContain('already has a panel');
      expect((await run(dir, 'set', 'my-open', '--set', 'top=1')).err).toContain('takes no options');
    } finally { cleanup(dir); }
  });

  it('refuses to hide or remove the summary, and says why, and writes nothing', async () => {
    const dir = planFolder();
    try {
      await run(dir, 'hide', 'burndown');
      const before = readFileSync(file(dir), 'utf8');
      const h = await run(dir, 'hide', 'summary');
      expect(h.code).toBe(1);
      expect(h.err).toContain('freshness line');
      expect((await run(dir, 'remove', 'summary')).err).toContain('no summary panel');
      expect(readFileSync(file(dir), 'utf8')).toBe(before);
    } finally { cleanup(dir); }
  });

  it('--dry-run prints the diff and writes nothing', async () => {
    const dir = planFolder();
    try {
      const r = await run(dir, 'hide', 'timeline', '--dry-run');
      expect(r.code).toBe(0);
      expect(r.out).toContain('dry run: nothing written');
      expect(r.out).toContain('+      "visible": false,');
      expect(existsSync(file(dir))).toBe(false);
    } finally { cleanup(dir); }
  });

  it('names a missing panel, a missing name, a bad action and flags in the wrong place', async () => {
    const dir = planFolder();
    try {
      expect((await run(dir, 'hide', 'ghost')).err).toContain('there is no panel "ghost"');
      expect((await run(dir, 'hide')).err).toContain('name the panel');
      expect((await run(dir, 'frobnicate', 'summary')).err).toContain('plan layout takes');
      expect((await run(dir, 'move', 'summary')).err).toContain('--to');
      expect((await run(dir, 'move', 'summary', '--to', '99')).err).toContain(`from 1 to ${DEFAULT_PANELS.length}`);
      expect((await run(dir, 'move', 'summary', '--to', 'x')).err).toContain('whole number');
      expect((await run(dir, 'set', 'summary', '--place', 'wide')).err).toContain('full or half');
      const w = await cli(['plan', 'page', '--to', '2', '--cwd', dir]);
      expect(w.err).toContain('work with plan layout');
      const o = await cli(['next', '--serve', '--cwd', dir]);
      expect(o.err).toContain('work with plan');
      expect((await cli(['plan', 'layout', '--serve', '--port', '99999', '--cwd', dir])).err).toContain('--port must be');
      expect((await run(dir, 'list', 'extra', 'more')).err).toContain('unexpected argument');
      writeFileSync(file(dir), '{"panels": 3}');
      expect((await run(dir, 'list')).err).toContain('panels must be a list');
    } finally { cleanup(dir); }
  });

  it('applyOp and diffText are pure: the input layout is never changed', () => {
    const l = defaultLayout();
    const copy = layoutText(l);
    const r = applyOp(l, { kind: 'move', id: 'changes', to: 1 });
    expect(r.layout?.panels[0]?.id).toBe('changes');
    expect(layoutText(l)).toBe(copy);
    expect(diffText('a\nb\nc', 'a\nc', 'f')).toBe('--- f\n+++ f\n a\n-b\n c');
    expect(diffText('x', 'x', 'f')).toBe('');
  });
});

const call = (port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
    const parts: Buffer[] = [];
    res.on('data', (c: Buffer) => parts.push(c));
    res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }));
  });
  req.on('error', reject);
  req.end(body);
});

describe('plan layout --serve', () => {
  it('serves the editor on 127.0.0.1 on a port it picks, and saves a reordered layout', async () => {
    const dir = planFolder();
    const e = await startEditor({ root: dir });
    try {
      expect(e.host).toBe('127.0.0.1');
      expect(e.port).toBeGreaterThan(0);
      expect(e.url).toBe(`http://127.0.0.1:${e.port}/?t=${e.token}`);
      const page = await call(e.port, 'GET', `/?t=${e.token}`, {});
      expect(page.status).toBe(200);
      expect(page.body).toContain('Master plan layout');
      expect(page.body).toContain('draggable');
      expect(page.body).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);
      const st = JSON.parse((await call(e.port, 'GET', '/state', { 'x-editor-token': e.token })).body);
      expect(st.layout.panels[0].id).toBe('summary');
      expect(st.registry.map((d: { id: string }) => d.id)).toContain('burndown');
      const layout = st.layout;
      const [moved] = layout.panels.splice(11, 1);
      layout.panels.splice(1, 0, moved);
      layout.panels[3].options.top = 4;
      const post = (path: string) => call(e.port, 'POST', path, { 'x-editor-token': e.token, 'content-type': 'application/json' }, JSON.stringify(layout));
      const d = await post('/diff');
      expect(d.status).toBe(200);
      expect(JSON.parse(d.body).diff).toContain('+      "id": "changes"');
      expect(existsSync(file(dir))).toBe(false);
      const s = await post('/save');
      expect(s.status).toBe(200);
      expect(JSON.parse(s.body).saved).toBe(true);
      expect(ids(dir).slice(0, 3)).toEqual(['summary', 'changes', 'burndown']);
      expect(readLayout(dir).layout.panels[3]?.options.top).toBe(4);
      expect(JSON.parse((await post('/save')).body).saved).toBe(false);
    } finally { await e.close(); cleanup(dir); }
  });

  it('answers only a request with its token, its address and a JSON body, and refuses what the guardrails refuse', async () => {
    const dir = planFolder();
    const e = await startEditor({ root: dir });
    try {
      const t = { 'x-editor-token': e.token, 'content-type': 'application/json' };
      expect((await call(e.port, 'GET', '/', {})).status).toBe(403);
      expect((await call(e.port, 'GET', '/?t=wrong', {})).status).toBe(403);
      expect((await call(e.port, 'GET', '/state', {})).status).toBe(403);
      expect((await call(e.port, 'GET', '/state', { 'x-editor-token': 'no' })).status).toBe(403);
      expect((await call(e.port, 'GET', '/state', { 'x-editor-token': e.token, host: 'evil.example' })).status).toBe(403);
      expect((await call(e.port, 'GET', '/nothing', t)).status).toBe(404);
      expect((await call(e.port, 'POST', '/save', { 'x-editor-token': e.token, 'content-type': 'text/plain' }, '{}')).status).toBe(415);
      expect((await call(e.port, 'POST', '/save', t, 'x'.repeat(1024 * 1024 + 10))).status).toBe(413);
      const bad = await call(e.port, 'POST', '/save', t, '{not json');
      expect(bad.status).toBe(400);
      const hidden = defaultLayout();
      hidden.panels[0]!.visible = false;
      const refused = await call(e.port, 'POST', '/save', t, JSON.stringify(hidden));
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body).errors[0]).toContain('freshness line');
      expect(existsSync(file(dir))).toBe(false);
    } finally { await e.close(); cleanup(dir); }
  });

  it('the command prints the address, serves until told to stop, and takes no action word', async () => {
    const dir = planFolder();
    const out: string[] = [];
    const err: string[] = [];
    try {
      let seen = '';
      const code = await main(['plan', 'layout', '--serve', '--cwd', dir], { out: (l) => out.push(l), err: (l) => err.push(l) }, {
        onServe: async (e) => { seen = (await call(e.port, 'GET', '/state', { 'x-editor-token': e.token })).body; },
      });
      expect(code).toBe(0);
      expect(out[0]).toMatch(/^Layout editor: http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]+$/);
      expect(out[1]).toContain('127.0.0.1 only, sends nothing out');
      expect(JSON.parse(seen).layout.panels.length).toBe(DEFAULT_PANELS.length);
      expect((await cli(['plan', 'layout', 'hide', 'x', '--serve', '--cwd', dir])).err).toContain('--serve takes no action');
    } finally { cleanup(dir); }
  });
});
