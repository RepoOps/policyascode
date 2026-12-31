import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Editor } from '../plan/page/editor.js';
import { readFactory } from '../plan/page/factory.js';
import { LAYOUT_PATH, layoutText, readLayout } from '../plan/page/layout.js';
import { applyOp, diffText, type LayoutOp } from '../plan/page/layoutops.js';
import { coerceOption, panelDef, REGISTRY } from '../plan/page/registry.js';
import type { CustomPanel } from '../plan/page/types.js';
import { planRoot, type PlanOptions } from './plan.js';

/** The flags of `plan layout`, as the command line parser gives them. */
export interface LayoutFlags {
  serve?: boolean;
  port?: number;
  dryRun?: boolean;
  json?: boolean;
  source?: string[];
  as?: string;
  to?: string;
  set?: string[];
  title?: string;
  section?: string;
  place?: string;
  /** Test seam: called with the running editor in place of waiting for Ctrl+C. */
  onServe?: (e: Editor) => Promise<void>;
}

const ACTIONS = ['list', 'add', 'remove', 'move', 'hide', 'show', 'seen', 'set'];

/** Waits until the person stops the command. */
const untilStopped = (): Promise<void> => new Promise((resolve) => { process.once('SIGINT', () => resolve()); process.once('SIGTERM', () => resolve()); });

/**
 * policyascode plan layout: list, add, remove, move, hide and show panels and set their options in
 * openspec/master-plan.layout.json, or --serve for a local page that does the same by dragging. Every change prints the diff of
 * the file before it is written; --dry-run prints it and writes nothing. Reads and writes that one file; sends nothing.
 */
export async function layoutCommand(opts: PlanOptions): Promise<number> {
  const io = opts.io;
  const f = opts.layout ?? {};
  const root = planRoot(opts.cwd);
  const [action = 'list', id, ...extra] = opts.args ?? [];
  if (f.serve) {
    if (opts.args?.length) { io.err('error: --serve takes no action; change the layout in the page'); return 1; }
    const { startEditor } = await import('../plan/page/editor.js');
    const e = await startEditor({ root, ...(f.port !== undefined ? { port: f.port } : {}) });
    io.out(`Layout editor: ${e.url}`);
    io.out(`It listens on ${e.host} only, sends nothing out and edits ${LAYOUT_PATH}. Press Ctrl+C to stop.`);
    await (f.onServe ? f.onServe(e) : untilStopped());
    await e.close();
    return 0;
  }
  if (!ACTIONS.includes(action)) { io.err(`error: plan layout takes ${ACTIONS.join(', ')} or --serve`); return 1; }
  if (extra.length) { io.err(`error: unexpected argument "${extra[0]}"`); return 1; }
  const read = readLayout(root);
  if (read.errors.length) {
    for (const e of read.errors) io.err(`error: ${LAYOUT_PATH}: ${e}`);
    return 1;
  }
  if (action === 'list') { list(opts, read.layout, read.source); return 0; }
  if (!id) { io.err(`error: name the panel: policyascode plan layout ${action} <panel>`); return 1; }
  const op = toOp(action, id, f);
  if (typeof op === 'string') { io.err(`error: ${op}`); return 1; }
  const r = applyOp(read.layout, op, { factory: readFactory(root) });
  if (!r.layout) { for (const e of r.errors) io.err(`error: ${e}`); return 1; }
  const path = join(root, LAYOUT_PATH);
  const before = existsSync(path) ? readFileSync(path, 'utf8') : layoutText(read.layout);
  const after = layoutText(r.layout);
  const diff = diffText(before, after, LAYOUT_PATH);
  if (!diff) { io.out(`no change: ${LAYOUT_PATH} already says this`); return 0; }
  io.out(diff);
  if (f.dryRun) { io.out('dry run: nothing written'); return 0; }
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) { io.err(`error: ${LAYOUT_PATH} is a link; not writing through it`); return 1; }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, after);
  io.out(`wrote ${LAYOUT_PATH}`);
  return 0;
}

function toOp(action: string, id: string, f: LayoutFlags): LayoutOp | string {
  const place = f.place === undefined ? undefined : f.place === 'full' || f.place === 'half' ? f.place : null;
  if (place === null) return '--place must be full or half';
  const pos = f.to === undefined ? undefined : Number(f.to);
  if (f.to !== undefined && !Number.isInteger(pos)) return '--to must be a whole number';
  const o = (pos === undefined ? {} : { to: pos });
  switch (action) {
    case 'add': {
      let custom: CustomPanel | undefined;
      if (f.source?.length || f.as) {
        if (!f.source?.length || !f.as) return 'a custom panel needs --source (plan:<field> or measure:<name>, repeat it for more) and --as table, tile or chart';
        if (f.as !== 'table' && f.as !== 'tile' && f.as !== 'chart') return '--as must be table, tile or chart';
        custom = { show: f.as, sources: f.source };
      }
      return { kind: 'add', id, ...(custom ? { custom } : {}), ...(f.title !== undefined ? { title: f.title } : {}), ...(f.section !== undefined ? { section: f.section } : {}), ...(place ? { place } : {}), ...o };
    }
    case 'move':
      if (pos === undefined) return 'give the new position: policyascode plan layout move <panel> --to <n>';
      return { kind: 'move', id, to: pos };
    case 'set': {
      const options: Record<string, number | string | boolean> = {};
      const reg = panelDef(id);
      for (const kv of f.set ?? []) {
        const eq = kv.indexOf('=');
        if (eq < 1) return `--set takes name=value, not "${kv}"`;
        const key = kv.slice(0, eq);
        options[key] = coerceOption(reg?.options[key], kv.slice(eq + 1));
      }
      if (!Object.keys(options).length && f.title === undefined && f.section === undefined && !place) return 'nothing to set: give --set name=value, --title, --section or --place';
      return { kind: 'set', id, options, ...(f.title !== undefined ? { title: f.title } : {}), ...(f.section !== undefined ? { section: f.section } : {}), ...(place ? { place } : {}) };
    }
    default:
      return { kind: action as 'remove' | 'hide' | 'show' | 'seen', id };
  }
}

function list(opts: PlanOptions, l: ReturnType<typeof readLayout>['layout'], source: string): void {
  const io = opts.io;
  const have = new Set(l.panels.map((p) => panelDef(p.id)?.id ?? p.id));
  const offered = REGISTRY.filter((d) => !have.has(d.id));
  if (opts.layout?.json) {
    io.out(JSON.stringify({ file: LAYOUT_PATH, source, layoutVersion: l.layoutVersion, rendererVersion: l.rendererVersion, panels: l.panels.map((p, i) => ({ position: i + 1, ...p, arrived: panelDef(p.id)?.arrived ?? null })), available: offered.map((d) => ({ id: d.id, title: d.title, arrived: d.arrived, new: d.arrived > l.rendererVersion })) }, null, 2));
    return;
  }
  io.out(`${LAYOUT_PATH}${source === 'default' ? ' (not written yet; this is the default)' : ''}, layout version ${l.layoutVersion}, made for renderer version ${l.rendererVersion}`);
  l.panels.forEach((p, i) => {
    const d = panelDef(p.id);
    io.out(`${String(i + 1).padStart(3)}  ${p.visible ? 'shown ' : 'hidden'}  ${p.id.padEnd(18)} ${p.section}/${p.place}  ${p.title}${p.new ? '  [New]' : ''}${p.custom ? `  [custom: ${p.custom.show} of ${p.custom.sources.join(', ')}]` : d ? `  [since version ${d.arrived}]` : '  [not drawn by this version]'}${Object.keys(p.options).length ? `  ${JSON.stringify(p.options)}` : ''}`);
  });
  if (offered.length) {
    io.out('Available, not in your layout (add <panel> puts one at the end):');
    for (const d of offered) io.out(`     ${d.id.padEnd(18)} ${d.title}  [since version ${d.arrived}${d.arrived > l.rendererVersion ? ', new' : ''}]`);
  }
}
