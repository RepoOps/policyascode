import { priority } from '../rank.js';
import { empty, esc, n0, table, tile, type Col } from './html.js';
import type { CustomPanel, PlanData } from './types.js';

// A custom panel shows named figures from the plan or the factory record as a table, a tile or a chart, with no code.
// Each source is `plan:<field>` (a count the plan page already works out) or `measure:<name>` (a figure in
// openspec/factory/measures.json). The panel says where each figure came from and that a measure is typed, not checked.

export const PLAN_FIELDS: Readonly<Record<string, string>> = {
  total: 'tasks in the plan',
  done: 'tasks done',
  open: 'tasks open',
  ready: 'open agent tasks ready to start',
  waiting: 'open tasks held back by a written wait',
  people: 'open tasks for a person (owner or operator)',
  dependencies: 'dependencies written in the task text',
  changes: 'open tasks in each change',
};

export const SHOWS = ['table', 'tile', 'chart'] as const;

/** The problem with a source name, or null. Pure. */
export function sourceProblem(s: string): string | null {
  if (s.startsWith('plan:')) {
    const f = s.slice(5);
    return f in PLAN_FIELDS ? null : `"${s}" is not a plan field (the fields are ${Object.keys(PLAN_FIELDS).join(', ')})`;
  }
  if (s.startsWith('measure:')) {
    const n = s.slice(8);
    return n && n.length <= 80 && !/[\u0000-\u001f]/.test(n) ? null : `"${s}" needs a measure name of 1 to 80 characters`;
  }
  return `"${s}" must start with plan: or measure:`;
}

export interface Figure {
  label: string;
  value: string;
  /** The number behind the value, when it has one. */
  num: number | null;
  /** Where it came from, in words. */
  from: string;
}

const NUM = /^-?\d[\d,]*(\.\d+)?%?$/;
const numberOf = (v: string): number | null => (NUM.test(v.trim()) ? Number(v.trim().replace(/[,%]/g, '')) : null);

/** The figures a custom panel names, read from the data. A source with nothing to show gives a figure that says so. Pure. */
export function figures(d: PlanData, c: CustomPanel): Figure[] {
  const out: Figure[] = [];
  const p = priority(d.tasks);
  for (const s of c.sources) {
    if (s.startsWith('measure:')) {
      const name = s.slice(8);
      const v = d.factory.measures?.[name];
      out.push(v === undefined ? { label: name, value: 'not in the record', num: null, from: 'factory measure, not found in openspec/factory/measures.json' } : { label: name, value: v, num: numberOf(v), from: 'factory measure, typed in openspec/factory/measures.json and not checked' });
      continue;
    }
    const f = s.slice(5);
    const counts: Record<string, number> = { total: p.total, done: p.done, open: p.open, ready: p.ready, waiting: p.waiting, people: p.people, dependencies: p.dependenciesWritten };
    if (f === 'changes') {
      for (const ch of d.changes) {
        const n = d.tasks.filter((t) => t.change === ch.id && !t.done).length;
        out.push({ label: ch.title, value: n0(n), num: n, from: 'plan, counted from the ticks in tasks.md' });
      }
    } else if (f in counts) out.push({ label: PLAN_FIELDS[f] as string, value: n0(counts[f] as number), num: counts[f] as number, from: 'plan, counted from the ticks in tasks.md' });
  }
  return out;
}

/** The HTML inside a custom panel. Pure. */
export function renderCustom(d: PlanData, c: CustomPanel, id: string): string {
  const fs = figures(d, c);
  if (!fs.length) return empty('This panel names nothing to show yet.');
  const kinds = [...new Set(fs.map((f) => f.from))];
  const note = `<p class="meta">${kinds.map((k) => esc(k)).join('. ')}.</p>`;
  if (c.show === 'tile') return `<div class="tiles">${fs.map((f) => tile(f.value, f.label, f.from)).join('')}</div>${note}`;
  if (c.show === 'chart') {
    const nums = fs.filter((f) => f.num !== null);
    const max = Math.max(...nums.map((f) => Math.abs(f.num as number)), 0);
    const bars = nums.map((f) => `<div><span class="meta">${esc(f.label)}: ${esc(f.value)}</span><div class="bar" role="img" aria-label="${esc(`${f.label} ${f.value}`)}"><span style="width:${max ? ((Math.abs(f.num as number) / max) * 100).toFixed(1) : '0'}%;background:var(--accent)"></span></div></div>`).join('');
    const left = fs.filter((f) => f.num === null);
    return `${bars || empty('None of the figures is a number, so there is nothing to chart.')}${left.length ? `<p class="meta">Not a number, left out of the chart: ${left.map((f) => esc(f.label)).join(', ')}.</p>` : ''}${note}`;
  }
  const rows = fs.map((f) => [{ head: 'figure', html: esc(f.label) }, { head: 'value', v: f.num ?? undefined, html: esc(f.value) }] as Col[]);
  return `${table(['Figure', 'Value'], rows, `custom-${id}`)}${note}`;
}
