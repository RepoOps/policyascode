import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { guardLayout } from './guard.js';
import { optionProblem, panelDef, REGISTRY, reservedId } from './registry.js';
import { DEFAULT_ACCENT } from './style.js';
import { sourceProblem, SHOWS } from './custom.js';
import { RENDERER_VERSION, type CustomPanel, type Layout, type Note, type PanelSetting } from './types.js';

// The layout of the page, kept in its own file apart from the plan's data and the renderer's code. A release brings new panels and
// fixes to the renderer; it never rewrites this file. A panel the file does not name is offered in the page footer, not added.

export const LAYOUT_PATH = 'openspec/master-plan.layout.json';

export const LAYOUT_VERSION = 1;

/** The panels the page has, in the order and place a new layout gets them. */
export const DEFAULT_PANELS: readonly PanelSetting[] = REGISTRY.map((d) => d.defaults);

export const SECTION_TITLES: Readonly<Record<string, string>> = {
  setup: 'Your setup',
  ready: 'Start here',
  readiness: 'Start here',
  factory: 'Factory: workers, output and cost',
  roles: 'Roles and what waits for each',
  launch: 'Start here',
  added: 'What was added',
  queue: 'Work queue',
  product: 'By product',
  plan: 'Reference',
  notes: 'Notes',
};

export function defaultLayout(): Layout {
  return {
    layoutVersion: LAYOUT_VERSION,
    rendererVersion: RENDERER_VERSION,
    look: { accent: DEFAULT_ACCENT, font: 'system', density: 'comfortable' },
    panels: DEFAULT_PANELS.map((p) => ({ ...p, options: { ...p.options } })),
    notes: [],
  };
}

export function layoutText(l: Layout): string {
  return `${JSON.stringify(l, null, 2)}\n`;
}

const ID = /^[a-z][a-z0-9-]{0,40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Reads layout text. A problem names the field. Fields left out take the default; a wrong one is an error. Pure. */
export function parseLayout(raw: string): { layout: Layout | null; errors: string[] } {
  let o: unknown;
  try { o = JSON.parse(raw); } catch (e) { return { layout: null, errors: [`not valid JSON: ${(e as Error).message}`] }; }
  if (!isObj(o)) return { layout: null, errors: ['the file must hold one JSON object'] };
  const errors: string[] = [];
  const base = defaultLayout();
  const int = (v: unknown, name: string, fallback: number): number => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) { errors.push(`${name} must be a whole number of 1 or more`); return fallback; }
    return v;
  };
  const layoutVersion = int(o.layoutVersion, 'layoutVersion', LAYOUT_VERSION);
  if (layoutVersion > LAYOUT_VERSION) errors.push(`layoutVersion ${layoutVersion} is newer than this version of policyascode reads (${LAYOUT_VERSION}); update policyascode`);
  const rendererVersion = int(o.rendererVersion, 'rendererVersion', RENDERER_VERSION);

  const look = { ...base.look };
  if (o.look !== undefined) {
    if (!isObj(o.look)) errors.push('look must be an object');
    else {
      const l = o.look;
      if (l.accent !== undefined) { if (typeof l.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(l.accent)) look.accent = l.accent; else errors.push('look.accent must be a color like #2e6b4f'); }
      if (l.font !== undefined) { if (l.font === 'system' || l.font === 'serif' || l.font === 'mono') look.font = l.font; else errors.push('look.font must be system, serif or mono'); }
      if (l.density !== undefined) { if (l.density === 'comfortable' || l.density === 'compact') look.density = l.density; else errors.push('look.density must be comfortable or compact'); }
    }
  }

  let panels = base.panels;
  if (o.panels !== undefined) {
    panels = [];
    if (!Array.isArray(o.panels)) errors.push('panels must be a list');
    else {
      const seen = new Set<string>();
      o.panels.forEach((p, i) => {
        const at = `panels[${i}]`;
        if (!isObj(p)) { errors.push(`${at} must be an object`); return; }
        if (typeof p.id !== 'string' || !ID.test(p.id)) { errors.push(`${at}.id must be lower case words joined by hyphens`); return; }
        if (seen.has(p.id)) { errors.push(`${at}.id "${p.id}" appears twice`); return; }
        seen.add(p.id);
        const def = panelDef(p.id)?.defaults;
        const reg = panelDef(p.id);
        let custom: CustomPanel | undefined;
        if (p.custom !== undefined) {
          if (reg || reservedId(p.id)) errors.push(`${at}.id "${p.id}" is a built in panel or a former name of one, so it cannot be a custom panel`);
          else if (!isObj(p.custom)) errors.push(`${at}.custom must be an object`);
          else {
            const show = p.custom.show;
            const sources = p.custom.sources;
            if (typeof show !== 'string' || !(SHOWS as readonly string[]).includes(show)) errors.push(`${at}.custom.show must be table, tile or chart`);
            else if (!Array.isArray(sources) || !sources.length || sources.length > 40 || sources.some((x) => typeof x !== 'string')) errors.push(`${at}.custom.sources must be a list of 1 to 40 names like plan:open or measure:cost-per-task`);
            else {
              const bad = (sources as string[]).map(sourceProblem).find((x) => x);
              if (bad) errors.push(`${at}.custom.sources: ${bad}`);
              else custom = { show: show as CustomPanel['show'], sources: sources as string[] };
            }
          }
        }
        if (p.new !== undefined && typeof p.new !== 'boolean') errors.push(`${at}.new must be true or false`);
        if (p.visible !== undefined && typeof p.visible !== 'boolean') errors.push(`${at}.visible must be true or false`);
        if (p.title !== undefined && (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 120)) errors.push(`${at}.title must be text of 1 to 120 characters`);
        if (p.section !== undefined && (typeof p.section !== 'string' || !ID.test(p.section))) errors.push(`${at}.section must be lower case words joined by hyphens`);
        if (p.place !== undefined && p.place !== 'full' && p.place !== 'half') errors.push(`${at}.place must be full or half`);
        const options: PanelSetting['options'] = {};
        if (p.options !== undefined) {
          if (!isObj(p.options)) errors.push(`${at}.options must be an object`);
          else for (const [k, v] of Object.entries(p.options)) {
            if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') options[k] = v;
            else errors.push(`${at}.options.${k} must be a number, text or true or false`);
            if (reg && k in reg.options) { const bad = optionProblem(reg, k, v); if (bad) errors.push(`${at}.options.${k}: ${bad}`); }
          }
        }
        panels.push({
          id: p.id,
          visible: typeof p.visible === 'boolean' ? p.visible : (def?.visible ?? true),
          title: typeof p.title === 'string' && p.title.trim() ? p.title.slice(0, 120) : (def?.title ?? p.id),
          section: typeof p.section === 'string' && ID.test(p.section) ? p.section : (def?.section ?? 'plan'),
          place: p.place === 'half' || p.place === 'full' ? p.place : (def?.place ?? 'full'),
          options: def && p.options === undefined ? { ...def.options } : options,
          ...(custom ? { custom } : {}),
          ...(p.new === true ? { new: true } : {}),
        });
      });
    }
  }

  const notes: Note[] = [];
  if (o.notes !== undefined) {
    if (!Array.isArray(o.notes)) errors.push('notes must be a list');
    else o.notes.forEach((n, i) => {
      const at = `notes[${i}]`;
      if (!isObj(n) || typeof n.id !== 'string' || !ID.test(n.id) || typeof n.title !== 'string' || typeof n.markdown !== 'string') { errors.push(`${at} needs an id, a title and markdown text`); return; }
      if (n.markdown.length > 20000) { errors.push(`${at}.markdown is longer than 20000 characters`); return; }
      if (notes.some((x) => x.id === n.id)) { errors.push(`${at}.id "${n.id}" appears twice`); return; }
      notes.push({ id: n.id, title: n.title.slice(0, 120), markdown: n.markdown });
    });
  }
  if (errors.length) return { layout: null, errors };
  let title: string | undefined;
  if (o.title !== undefined) {
    if (typeof o.title !== 'string' || !o.title.trim() || o.title.length > 80) return { layout: null, errors: ['title must be text of 1 to 80 characters'] };
    title = o.title.trim();
  }
  const layout: Layout = { layoutVersion, rendererVersion, ...(title ? { title } : {}), look, panels, notes };
  const refused = guardLayout(layout);
  if (refused.length) return { layout: null, errors: refused };
  return { layout, errors };
}

export interface LayoutRead {
  layout: Layout;
  /** file when the layout came from openspec/master-plan.layout.json, default when there is no such file. */
  source: 'file' | 'default';
  errors: string[];
}

/** The layout under `root`: the file when there is one, else the default. A file with problems gives errors and the default. */
export function readLayout(root: string): LayoutRead {
  const path = join(root, LAYOUT_PATH);
  if (!existsSync(path) || !lstatSync(path).isFile()) return { layout: defaultLayout(), source: 'default', errors: [] };
  const r = parseLayout(readFileSync(path, 'utf8'));
  return r.layout ? { layout: r.layout, source: 'file', errors: [] } : { layout: defaultLayout(), source: 'default', errors: r.errors };
}

/** Writes the default layout when the file is missing. Never replaces a file and never writes through a link. True when it wrote. */
export function writeLayoutIfMissing(root: string): boolean {
  const path = join(root, LAYOUT_PATH);
  try { lstatSync(path); return false; } catch { /* missing: write it */ }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, layoutText(defaultLayout()), { flag: 'wx' });
  return true;
}
