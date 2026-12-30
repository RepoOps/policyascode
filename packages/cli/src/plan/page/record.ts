import { createHash } from 'node:crypto';
import { DATA_SCHEMA, type PlanData } from './types.js';

// The page carries the plan as a data block: the same object the page is drawn from, sorted and sealed with a hash.
// Two builds of the same inputs give the same bytes: there is no clock, and every object is written with its keys sorted.

export const BLOCK_ID = 'master-plan-data';

/** JSON with every object's keys sorted and no spaces. Pure. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x)).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

/** The hash a record has: sha256 of its canonical form without the hash and the snapshot id. Pure. */
export function hashOf(d: PlanData): string {
  const { hash: _h, snapshot: _s, ...rest } = d;
  return createHash('sha256').update(canonical(rest)).digest('hex');
}

/** The record with its hash and snapshot id set. Pure. */
export function seal(d: PlanData): PlanData {
  const hash = hashOf(d);
  return { ...d, hash, snapshot: `mp-${hash.slice(0, 12)}` };
}

/** The data block, with characters that could end the script or the line escaped. */
export function embed(d: PlanData): string {
  const json = canonical(d).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<script type="application/json" id="${BLOCK_ID}">${json}</script>\n`;
}

/** The record inside a page, or null when the file has no block or the block is not a record. */
export function extract(html: string): PlanData | null {
  const open = `<script type="application/json" id="${BLOCK_ID}">`;
  const i = html.indexOf(open);
  if (i < 0) return null;
  const j = html.indexOf('</script>', i + open.length);
  if (j < 0) return null;
  try {
    const d = JSON.parse(html.slice(i + open.length, j)) as PlanData;
    return d && typeof d === 'object' && d.schema === DATA_SCHEMA ? d : null;
  } catch { return null; }
}
