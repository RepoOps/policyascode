import { esc } from './html.js';

// The page `plan layout --serve` serves. It talks only to the address it came from. It builds its elements with textContent,
// never with innerHTML, so nothing from the layout file can run as script.

const SCRIPT = String.raw`
const T = document.getElementById('app').dataset.token;
const H = { 'content-type': 'application/json', 'x-editor-token': T };
let S = null;
let L = null;
const $ = (tag, props, ...kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); for (const k of kids) e.append(k); return e; };
const say = (msg, bad) => { const m = document.getElementById('msg'); m.textContent = msg; m.className = bad ? 'bad' : 'ok'; };
const defOf = (id) => S.registry.find((d) => d.id === id || d.aliases.includes(id));
let dragFrom = -1;
function move(from, to) { if (to < 0 || to >= L.panels.length || from === to) return; const [p] = L.panels.splice(from, 1); L.panels.splice(to, 0, p); draw(); }
function optionInput(p, key, spec) {
  const v = p.options[key];
  if (spec.type === 'boolean') { const i = $('input', { type: 'checkbox', checked: v === true }); i.onchange = () => { p.options[key] = i.checked; }; return i; }
  const i = $('input', { type: spec.type === 'number' ? 'number' : 'text', value: v === undefined ? '' : String(v) });
  i.onchange = () => { if (i.value === '') delete p.options[key]; else p.options[key] = spec.type === 'number' ? Number(i.value) : i.value; };
  return i;
}
function row(p, i) {
  const def = defOf(p.id);
  const li = $('li', { draggable: true, className: p.visible ? '' : 'off' });
  li.ondragstart = () => { dragFrom = i; };
  li.ondragover = (e) => e.preventDefault();
  li.ondrop = (e) => { e.preventDefault(); move(dragFrom, i); };
  const vis = $('input', { type: 'checkbox', checked: p.visible, title: 'shown on the page' });
  vis.onchange = () => { p.visible = vis.checked; draw(); };
  const title = $('input', { type: 'text', value: p.title, className: 'title' });
  title.onchange = () => { p.title = title.value; };
  const up = $('button', { type: 'button', textContent: 'Up', title: 'move up' }); up.onclick = () => move(i, i - 1);
  const dn = $('button', { type: 'button', textContent: 'Down', title: 'move down' }); dn.onclick = () => move(i, i + 1);
  const rm = $('button', { type: 'button', textContent: 'Remove' }); rm.onclick = () => { L.panels.splice(i, 1); draw(); };
  const head = $('div', { className: 'head' }, $('span', { className: 'grip', textContent: '::', title: 'drag to reorder' }), vis, title, $('span', { className: 'meta', textContent: p.id + (def ? ' (since version ' + def.arrived + ')' : p.custom ? ' (custom)' : ' (not drawn by this version)') }), up, dn, rm);
  li.append(head);
  const opts = $('div', { className: 'opts' });
  const specs = def ? def.options : {};
  for (const k of Object.keys(specs)) opts.append($('label', {}, k + ' ', optionInput(p, k, specs[k])), $('span', { className: 'meta', textContent: specs[k].help + '  ' }));
  const place = $('select', {}, ...['full', 'half'].map((x) => $('option', { value: x, textContent: x, selected: p.place === x })));
  place.onchange = () => { p.place = place.value; };
  opts.append($('label', {}, 'place ', place));
  if (p.custom) opts.append($('span', { className: 'meta', textContent: 'shows ' + p.custom.show + ' of ' + p.custom.sources.join(', ') }));
  li.append(opts);
  return li;
}
function draw() {
  const ul = document.getElementById('panels');
  ul.replaceChildren(...L.panels.map(row));
  const have = new Set(L.panels.map((p) => (defOf(p.id) || { id: p.id }).id));
  const add = document.getElementById('add');
  add.replaceChildren($('option', { value: '', textContent: 'Add a built in panel...' }), ...S.registry.filter((d) => !have.has(d.id)).map((d) => $('option', { value: d.id, textContent: d.title + (d.arrived > L.rendererVersion ? ' (new)' : '') })));
}
async function call(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: H, body: body ? JSON.stringify(body) : undefined });
  return { ok: r.ok, body: await r.json() };
}
document.getElementById('add').onchange = (e) => {
  const d = S.registry.find((x) => x.id === e.target.value);
  if (d) { L.panels.push(JSON.parse(JSON.stringify(d.defaults))); draw(); }
};
document.getElementById('diff').onclick = async () => {
  const r = await call('/diff', L);
  if (!r.ok) { say((r.body.errors || [r.body.error]).join(' '), true); return; }
  document.getElementById('out').textContent = r.body.diff || 'No change.';
  say(r.body.diff ? 'This is what Save writes.' : 'No change to save.', false);
};
document.getElementById('save').onclick = async () => {
  const r = await call('/save', L);
  if (!r.ok) { say((r.body.errors || [r.body.error]).join(' '), true); return; }
  document.getElementById('out').textContent = r.body.diff || 'No change.';
  say(r.body.saved ? 'Saved. Run plan page to draw it.' : 'Nothing to save.', false);
};
(async () => {
  const r = await call('/state');
  S = r.body; L = S.layout;
  if (S.errors.length) say('The layout file has problems, so the default is shown: ' + S.errors.join(' '), true);
  draw();
})();
`;

export function editorPage(token: string, layoutPath: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Master plan layout</title>
<style>
body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#f7f7f3;color:#1d1d1a}main{max-width:900px;margin:0 auto;padding:24px 16px 60px}
ul{list-style:none;padding:0;margin:12px 0}li{background:#fff;border:1px solid #e4e4de;border-radius:6px;padding:8px 10px;margin:6px 0}li.off{opacity:.55}
.head{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.grip{cursor:grab;color:#888}.title{flex:1;min-width:160px}.meta{color:#5f5d55;font-size:12px}
.opts{display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;font-size:13px}.opts input[type=number]{width:70px}
pre{background:#fff;border:1px solid #e4e4de;border-radius:6px;padding:10px;overflow:auto;min-height:40px}
.ok{color:#2e6b4f}.bad{color:#9b3a3a}button{padding:4px 10px}
</style></head><body><main id="app" data-token="${esc(token)}">
<h1>Master plan layout</h1>
<p class="meta">This page runs on your machine and sends nothing out. It edits <code>${esc(layoutPath)}</code>. Drag a panel by its handle, or use Up and Down. The page keeps what keeps it honest: the summary panel with its freshness line cannot be hidden.</p>
<p><select id="add"></select> <button type="button" id="diff">Show the change</button> <button type="button" id="save">Save</button></p>
<p id="msg" class="meta"></p>
<ul id="panels"></ul>
<h2>Change to the file</h2>
<pre id="out">Choose Show the change to see the diff before it is written.</pre>
</main><script>${SCRIPT}</script></body></html>
`;
}
