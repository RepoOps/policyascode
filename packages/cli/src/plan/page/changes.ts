import { REGISTRY, type PanelDef } from './registry.js';
import { RENDERER_VERSION, type Layout, type PanelSetting } from './types.js';

/**
 * What a release changes in the master plan page, and how a layout carries forward (wp-201 40.5).
 *
 * The facts come from the panel registry: a panel's `arrived` is the renderer version it came in, and a panel with `aliases` and `renamedIn`
 * was renamed in that version. A fix to a panel's drawing, which the registry cannot show, is one line in PAGE_FIXES. Each release
 * publishes this as `page-changes.json` next to its changelog, so `update --check` can say what the page gains before anything is
 * installed. `migrate` then carries the layout file forward: new panels at the end, marked New; renamed panels through their alias;
 * and the person's arrangement left as it is.
 */

export interface PageFix {
  /** The renderer version that carries the fix. */
  renderer: number;
  text: string;
}

/** Fixes to how the page draws something, by renderer version. Add a line here with the change that makes the fix. */
export const PAGE_FIXES: readonly PageFix[] = [];

export interface PageChanges {
  /** The renderer version the page was made with, and the one the release has. */
  from: number;
  to: number;
  added: { id: string; title: string }[];
  renamed: { from: string; to: string }[];
  fixes: string[];
}

type RegistryRow = Pick<PanelDef, 'id' | 'title' | 'arrived' | 'aliases' | 'renamedIn'>;

/** What changes for a page made with renderer `from` when it is drawn with renderer `to`. Pure. */
export function pageChanges(from: number, to: number, registry: readonly RegistryRow[] = REGISTRY, fixes: readonly PageFix[] = PAGE_FIXES): PageChanges {
  const inRange = (v: number | undefined): boolean => v !== undefined && v > from && v <= to;
  return {
    from,
    to,
    added: registry.filter((d) => inRange(d.arrived)).map((d) => ({ id: d.id, title: d.title })),
    // a panel that arrived in this range under its new name is added, not renamed
    renamed: registry.filter((d) => inRange(d.renamedIn) && !inRange(d.arrived)).flatMap((d) => d.aliases.map((a) => ({ from: a, to: d.id }))),
    fixes: fixes.filter((f) => inRange(f.renderer)).map((f) => f.text),
  };
}

export const MANIFEST_SCHEMA = 'policyascode-page-changes/v1';
export const MANIFEST_FILE = 'page-changes.json';

export interface PageManifest {
  schema: typeof MANIFEST_SCHEMA;
  /** The renderer version of the release that wrote it. */
  renderer: number;
  panels: { id: string; title: string; arrived: number; aliases: string[]; renamedIn?: number }[];
  fixes: PageFix[];
}

/** The manifest this version publishes. The build writes it next to the changelog. */
export function pageManifest(): PageManifest {
  return {
    schema: MANIFEST_SCHEMA,
    renderer: RENDERER_VERSION,
    panels: REGISTRY.map((d) => ({ id: d.id, title: d.title, arrived: d.arrived, aliases: [...d.aliases], ...(d.renamedIn !== undefined ? { renamedIn: d.renamedIn } : {}) })),
    fixes: PAGE_FIXES.map((f) => ({ ...f })),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;

/** Reads the text of a release's page-changes.json. Null when it is not the manifest, so a damaged or foreign file says nothing. */
export function readManifest(text: string): PageManifest | null {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!isObj(v) || v.schema !== MANIFEST_SCHEMA || !isInt(v.renderer) || !Array.isArray(v.panels) || !Array.isArray(v.fixes)) return null;
  const panels: PageManifest['panels'] = [];
  for (const p of v.panels) {
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.title !== 'string' || !isInt(p.arrived) || !Array.isArray(p.aliases) || p.aliases.some((a) => typeof a !== 'string')) return null;
    if (p.renamedIn !== undefined && !isInt(p.renamedIn)) return null;
    panels.push({ id: p.id.slice(0, 60), title: p.title.slice(0, 120), arrived: p.arrived, aliases: (p.aliases as string[]).map((a) => a.slice(0, 60)), ...(p.renamedIn !== undefined ? { renamedIn: p.renamedIn as number } : {}) });
  }
  const fixes: PageFix[] = [];
  for (const f of v.fixes) {
    if (!isObj(f) || !isInt(f.renderer) || typeof f.text !== 'string') return null;
    fixes.push({ renderer: f.renderer, text: f.text.slice(0, 200) });
  }
  return { schema: MANIFEST_SCHEMA, renderer: v.renderer, panels, fixes };
}

/** The changes a page made with renderer `installed` gets from the release the manifest describes. */
export function changesFromManifest(m: PageManifest, installed: number = RENDERER_VERSION): PageChanges {
  return pageChanges(installed, m.renderer, m.panels, m.fixes);
}

/** True when the changes hold nothing to report. */
export const noChanges = (c: PageChanges): boolean => !c.added.length && !c.renamed.length && !c.fixes.length;

/** The lines `update --check` prints for the changes, or none when there are none. */
export function describeChanges(c: PageChanges): string[] {
  if (noChanges(c)) return [];
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    ...(c.added.length ? [`${n(c.added.length, 'new panel', 'new panels')} (${c.added.map((a) => a.id).join(', ')})`] : []),
    ...(c.renamed.length ? [`${c.renamed.length} renamed (${c.renamed.map((r) => `${r.from} is now ${r.to}`).join(', ')})`] : []),
    ...(c.fixes.length ? [n(c.fixes.length, 'fix', 'fixes')] : []),
  ];
  return [`The master plan page: ${parts.join(', ')}.`, ...c.fixes.map((f) => `  fix: ${f}`), '  Your layout file is not touched by the update. Run "policyascode migrate" afterward to add the new panels at the end of it, marked New, and keep the rest as it is.'];
}

export interface LayoutMigration {
  layout: Layout;
  /** The ids of the panels added at the end. */
  added: string[];
  renamed: { from: string; to: string }[];
  /** False when the layout needs no change at all. */
  changed: boolean;
}

/**
 * Carries a layout forward to renderer version `to`. It adds the panels that arrived after the layout's own renderer version (a
 * panel the person removed earlier is not brought back), at the end, marked New, visible or hidden as asked. It renames a panel held under
 * a former id to its current id, in the same place with the same title and options. It never moves, hides, shows or removes
 * a panel, and never changes a title, an option, a note or the look. Pure.
 */
export function migrateLayout(layout: Layout, o: { to?: number; state?: 'visible' | 'hidden'; registry?: readonly PanelDef[] } = {}): LayoutMigration {
  const registry = o.registry ?? REGISTRY;
  const to = o.to ?? RENDERER_VERSION;
  const state = o.state ?? 'hidden';
  const def = (id: string): PanelDef | undefined => registry.find((d) => d.id === id) ?? registry.find((d) => d.aliases.includes(id));
  const renamed: LayoutMigration['renamed'] = [];
  const taken = new Set(layout.panels.map((p) => p.id));
  const panels: PanelSetting[] = layout.panels.map((p) => {
    const d = def(p.id);
    if (d && d.id !== p.id && !p.custom && !taken.has(d.id)) { renamed.push({ from: p.id, to: d.id }); return { ...p, id: d.id, options: { ...p.options } }; }
    return { ...p, options: { ...p.options } };
  });
  const have = new Set(panels.map((p) => def(p.id)?.id ?? p.id));
  const added: string[] = [];
  for (const d of registry) {
    if (have.has(d.id) || !(d.arrived > layout.rendererVersion && d.arrived <= to)) continue;
    panels.push({ ...d.defaults, options: { ...d.defaults.options }, visible: state === 'visible', new: true });
    added.push(d.id);
  }
  const rendererVersion = Math.max(layout.rendererVersion, to);
  const changed = added.length > 0 || renamed.length > 0 || rendererVersion !== layout.rendererVersion;
  return { layout: { ...layout, rendererVersion, panels }, added, renamed, changed };
}
