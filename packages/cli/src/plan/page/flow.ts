import type { History } from '../history.js';
import type { DayCount, FlowData } from './types.js';

/** Tasks added and finished per UTC day from the git history of the plan. Pure. */
export function flowFromHistory(h: History): FlowData {
  const days: Record<string, DayCount> = {};
  const bump = (iso: string, k: keyof DayCount) => {
    const d = iso.slice(0, 10);
    const c = days[d] ?? { added: 0, finished: 0 };
    c[k]++;
    days[d] = c;
  };
  for (const at of Object.values(h.added)) bump(at, 'added');
  for (const f of Object.values(h.finished)) bump(f.at, 'finished');
  const sorted: Record<string, DayCount> = {};
  for (const k of Object.keys(days).sort()) sorted[k] = days[k] as DayCount;
  return { days: sorted };
}

/** The `n` UTC days ending at the newest day with an event, oldest first, zeros filled in. Pure. */
export function series(flow: FlowData, n: number): { day: string; added: number; finished: number }[] {
  const keys = Object.keys(flow.days);
  const end = keys[keys.length - 1];
  if (!end) return [];
  const out: { day: string; added: number; finished: number }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const day = new Date(Date.parse(`${end}T00:00:00Z`) - i * 86400000).toISOString().slice(0, 10);
    const c = flow.days[day];
    out.push({ day, added: c?.added ?? 0, finished: c?.finished ?? 0 });
  }
  return out;
}

/** Added and finished per day over the last 7 days of the flow. Pure. */
export function paceOf(flow: FlowData, days = 7): { end: string; added: number; finished: number; addedPerDay: number; finishedPerDay: number } | null {
  const s = series(flow, days);
  const end = s[s.length - 1]?.day;
  if (!end) return null;
  const added = s.reduce((a, d) => a + d.added, 0);
  const finished = s.reduce((a, d) => a + d.finished, 0);
  return { end, added, finished, addedPerDay: added / days, finishedPerDay: finished / days };
}

const W = 860;
const H = 190;
const PAD = { l: 34, r: 8, t: 10, b: 24 };

/** Two bars per day, added in blue and finished in green, as inline SVG. Numbers are rounded to one place so the text is stable. */
export function barsSvg(points: readonly { day: string; added: number; finished: number }[]): string {
  const max = Math.max(1, ...points.flatMap((p) => [p.added, p.finished]));
  const top = Math.max(4, Math.ceil(max / 4) * 4);
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const slot = iw / Math.max(1, points.length);
  const bw = Math.max(1, Math.min(14, (slot - 3) / 2));
  const y = (v: number) => (PAD.t + ih - (v / top) * ih).toFixed(1);
  const f = (n: number) => n.toFixed(1);
  const out: string[] = [`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Tasks added and finished per day" class="chart">`];
  for (let g = 0; g <= 4; g++) {
    const v = (top / 4) * g;
    out.push(`<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(v)}" y2="${y(v)}" class="gridline"/><text x="${PAD.l - 6}" y="${(Number(y(v)) + 4).toFixed(1)}" text-anchor="end" class="axis">${Math.round(v)}</text>`);
  }
  points.forEach((p, i) => {
    const x0 = PAD.l + i * slot + (slot - 2 * bw - 1) / 2;
    out.push(`<rect x="${f(x0)}" y="${y(p.added)}" width="${f(bw)}" height="${f(PAD.t + ih - Number(y(p.added)))}" class="added"><title>${p.day}: ${p.added} added</title></rect>`);
    out.push(`<rect x="${f(x0 + bw + 1)}" y="${y(p.finished)}" width="${f(bw)}" height="${f(PAD.t + ih - Number(y(p.finished)))}" class="finished"><title>${p.day}: ${p.finished} finished</title></rect>`);
    if (i % Math.max(1, Math.ceil(points.length / 7)) === 0) out.push(`<text x="${f(PAD.l + i * slot + slot / 2)}" y="${H - 6}" text-anchor="middle" class="axis">${p.day.slice(5)}</text>`);
  });
  out.push('</svg>');
  return out.join('');
}
