import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IndexEntry, OmittedFile, PlanSettings } from './types.js';

// The plan's source files, read so the page can carry them. Reads only; follows no link; stays inside the plan folder.

export const MAX_FILE = 2 * 1024 * 1024;
export const MAX_TOTAL = 24 * 1024 * 1024;
/** Written by this tool or by `next`; a rebuild makes them again, so the record does not carry them. */
const GENERATED = new Set(['openspec/master-plan.html', 'openspec/master-plan.shared.html', 'openspec/NEXT.md', 'openspec/next.json']);
const GENERATOR = 'policyascode plan page';

const slash = (p: string) => p.split('\\').join('/');

function walk(root: string, rel: string, out: string[]): void {
  const dir = join(root, rel);
  for (const name of readdirSync(dir).sort()) {
    if (name === '.git' || name === 'node_modules') continue;
    const r = `${rel}/${name}`;
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walk(root, r, out);
    else if (st.isFile()) out.push(slash(r));
  }
}

/** The text of a file when it is plain UTF-8 that survives a round trip, else null. Pure. */
export function textOf(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  const s = buf.toString('utf8');
  return Buffer.from(s, 'utf8').equals(buf) ? s : null;
}

/** Every file under openspec/ and POLICY.md, with the text that restore writes back. */
export function readSources(root: string): { files: Record<string, string>; omitted: OmittedFile[] } {
  const paths: string[] = [];
  if (existsSync(join(root, 'openspec')) && lstatSync(join(root, 'openspec')).isDirectory()) walk(root, 'openspec', paths);
  if (existsSync(join(root, 'POLICY.md')) && lstatSync(join(root, 'POLICY.md')).isFile()) paths.push('POLICY.md');
  const files: Record<string, string> = {};
  const omitted: OmittedFile[] = [];
  let total = 0;
  for (const p of paths.sort()) {
    if (GENERATED.has(p)) continue;
    const buf = readFileSync(join(root, p));
    if (p.endsWith('.html') && buf.toString('utf8').includes(GENERATOR)) continue;
    if (buf.length > MAX_FILE) { omitted.push({ path: p, reason: 'larger than 2 MB' }); continue; }
    const text = textOf(buf);
    if (text === null) { omitted.push({ path: p, reason: 'not plain UTF-8 text' }); continue; }
    if (total + buf.length > MAX_TOTAL) { omitted.push({ path: p, reason: 'the record is at its size limit' }); continue; }
    total += buf.length;
    files[p] = text;
  }
  return { files, omitted };
}

function titles(root: string, rel: string): IndexEntry[] {
  const dir = join(root, rel);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const text = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');
    const h = /^#\s+(.+)$/m.exec(text);
    return { path: `${rel}/${f}`, title: (h?.[1] ?? f).trim().slice(0, 160) };
  });
}

/** The decision records and strategy notes: docs/decisions and docs/strategy, by path and first heading. */
export function readIndex(root: string): { decisions: IndexEntry[]; strategy: IndexEntry[] } {
  return { decisions: titles(root, 'docs/decisions'), strategy: titles(root, 'docs/strategy') };
}

function json(root: string, rel: string): unknown {
  const p = join(root, rel);
  if (!existsSync(p) || !lstatSync(p).isFile()) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

/** openspec/roles.json, value.json, costs.json and routing.json, each parsed, or null. */
export function readSettings(root: string): PlanSettings {
  return { roles: json(root, 'openspec/roles.json'), valueWeights: json(root, 'openspec/value.json'), costs: json(root, 'openspec/costs.json'), routing: json(root, 'openspec/routing.json') };
}
