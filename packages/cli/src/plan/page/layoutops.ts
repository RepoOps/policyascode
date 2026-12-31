import { guardLayout } from './guard.js';
import { optionProblem, panelDef, REGISTRY } from './registry.js';
import { sourceProblem, SHOWS } from './custom.js';
import type { CustomPanel, Layout, PanelSetting, PlanData } from './types.js';

// The changes `plan layout` and the layout editor make to a layout, as pure functions: one change in, a new layout or a
// reason out. The caller shows the diff of the file and writes it. Nothing here reads or writes a file.

export type LayoutOp =
  | { kind: 'add'; id: string; custom?: CustomPanel; title?: string; section?: string; place?: 'full' | 'half'; to?: number }
  | { kind: 'remove'; id: string }
  | { kind: 'move'; id: string; to: number }
  | { kind: 'hide'; id: string }
  | { kind: 'show'; id: string }
  | { kind: 'seen'; id: string }
  | { kind: 'set'; id: string; options?: Record<string, number | string | boolean>; title?: string; section?: string; place?: 'full' | 'half' };

export interface OpResult {
  layout: Layout | null;
  /** Why the change was refused. Empty when it was made. */
  errors: string[];
}

const ID = /^[a-z][a-z0-9-]{0,40}$/;
const fail = (...errors: string[]): OpResult => ({ layout: null, errors });

/** The position of a panel in the layout, by its id or by a former id of it. -1 when it is not there. */
export function indexOfPanel(l: Layout, id: string): number {
  const exact = l.panels.findIndex((p) => p.id === id);
  if (exact >= 0) return exact;
  const canon = panelDef(id)?.id;
  return canon ? l.panels.findIndex((p) => panelDef(p.id)?.id === canon) : -1;
}

/** Applies one change to a copy of the layout, then checks the guardrails. Pure. */
export function applyOp(l: Layout, op: LayoutOp, data?: Pick<PlanData, 'factory'>): OpResult {
  const panels: PanelSetting[] = l.panels.map((p) => ({ ...p, options: { ...p.options }, ...(p.custom ? { custom: { show: p.custom.show, sources: [...p.custom.sources] } } : {}) }));
  const next: Layout = { ...l, panels };
  const at = indexOfPanel(next, op.id);
  const missing = () => fail(`there is no panel "${op.id}" in the layout. The panels are: ${panels.map((p) => p.id).join(', ') || 'none'}`);
  const place = (n: number | undefined, size: number): number => Math.min(Math.max((n ?? size + 1) - 1, 0), size);

  if (op.kind === 'add') {
    if (at >= 0) return fail(`the layout already has a panel "${op.id}"`);
    if (op.custom) {
      if (!ID.test(op.id)) return fail(`the id "${op.id}" must be lower case words joined by hyphens`);
      if (panelDef(op.id)) return fail(`"${op.id}" is a built in panel or a former name of one, so it cannot be a custom panel`);
      if (!(SHOWS as readonly string[]).includes(op.custom.show)) return fail('show a custom panel as table, tile or chart');
      if (!op.custom.sources.length) return fail('a custom panel needs at least one source, like plan:open or measure:cost-per-task');
      const bad = op.custom.sources.map(sourceProblem).find((x) => x);
      if (bad) return fail(bad);
      panels.splice(place(op.to, panels.length), 0, { id: op.id, visible: true, title: (op.title ?? op.id).slice(0, 120), section: op.section ?? 'plan', place: op.place ?? 'full', options: {}, custom: op.custom });
    } else {
      const d = REGISTRY.find((r) => r.id === op.id);
      if (!d) return fail(`there is no built in panel "${op.id}". The built in panels are: ${REGISTRY.map((r) => r.id).join(', ')}. To add your own, give --source and --as`);
      panels.splice(place(op.to, panels.length), 0, { ...d.defaults, options: { ...d.defaults.options }, ...(op.title ? { title: op.title.slice(0, 120) } : {}), ...(op.section ? { section: op.section } : {}), ...(op.place ? { place: op.place } : {}) });
    }
  } else if (at < 0) return missing();
  else if (op.kind === 'remove') panels.splice(at, 1);
  else if (op.kind === 'move') {
    if (!Number.isInteger(op.to) || op.to < 1 || op.to > panels.length) return fail(`the position must be a whole number from 1 to ${panels.length}`);
    const [one] = panels.splice(at, 1);
    panels.splice(op.to - 1, 0, one as PanelSetting);
  } else if (op.kind === 'hide' || op.kind === 'show') (panels[at] as PanelSetting).visible = op.kind === 'show';
  else if (op.kind === 'seen') delete (panels[at] as PanelSetting).new;
  else {
    const p = panels[at] as PanelSetting;
    const reg = panelDef(p.id);
    for (const [k, v] of Object.entries(op.options ?? {})) {
      if (p.custom) return fail(`the custom panel ${p.id} takes no options; change what it shows with remove and add`);
      const bad = reg ? optionProblem(reg, k, v) : `the panel ${p.id} is not one this version draws, so its options cannot be set`;
      if (bad) return fail(bad);
      p.options[k] = v;
    }
    if (op.title !== undefined) { if (!op.title.trim() || op.title.length > 120) return fail('the title must be text of 1 to 120 characters'); p.title = op.title; }
    if (op.section !== undefined) { if (!ID.test(op.section) || op.section === 'notes') return fail('the section must be lower case words joined by hyphens, and not notes'); p.section = op.section; }
    if (op.place !== undefined) p.place = op.place;
  }
  const refused = guardLayout(next, data);
  return refused.length ? fail(...refused) : { layout: next, errors: [] };
}

/** A line diff of two texts for a person to read: removed lines with "-", added with "+", two lines of context. Pure. */
export function diffText(before: string, after: string, name: string): string {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  if (before === after) return '';
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? (dp[i + 1]![j + 1] as number) + 1 : Math.max(dp[i + 1]![j] as number, dp[i]![j + 1] as number);
  const lines: { t: ' ' | '-' | '+'; s: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { lines.push({ t: ' ', s: a[i] as string }); i++; j++; }
    else if (j < m && (i === n || (dp[i]![j + 1] as number) >= (dp[i + 1]![j] as number))) { lines.push({ t: '+', s: b[j] as string }); j++; }
    else { lines.push({ t: '-', s: a[i] as string }); i++; }
  }
  const keep = lines.map((l, k) => l.t !== ' ' || lines.slice(Math.max(0, k - 2), k + 3).some((x) => x.t !== ' '));
  const out = [`--- ${name}`, `+++ ${name}`];
  let gap = false;
  lines.forEach((l, k) => {
    if (!keep[k]) { gap = true; return; }
    if (gap && out.length > 2) out.push('...');
    gap = false;
    out.push(`${l.t}${l.s}`);
  });
  return out.join('\n');
}
