import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { embed, extract, hashOf } from './record.js';
import { renderPage } from './render.js';
import { RENDERER_VERSION, type PlanData } from './types.js';

export interface Verdict {
  ok: boolean;
  data: PlanData | null;
  /** Why the file failed, one sentence each. Empty when ok. */
  problems: string[];
  /** Things worth knowing that do not fail the file. */
  notes: string[];
}

const lf = (s: string) => s.replace(/\r\n/g, '\n');

/**
 * Checks a master plan file: it has a data block, the block's hash matches its content, and (when this renderer made it) the
 * page is exactly what the block draws, so a hand edit anywhere in the file is found. Pure.
 */
export function verifyHtml(html: string): Verdict {
  const data = extract(html);
  if (!data) return { ok: false, data: null, problems: ['the file has no master plan data block'], notes: [] };
  const problems: string[] = [];
  const notes: string[] = [];
  if (typeof data.hash !== 'string' || typeof data.snapshot !== 'string') problems.push('the data block is not sealed: it has no hash');
  else {
    const actual = hashOf(data);
    if (actual !== data.hash) problems.push(`the content hash does not match: the block says ${data.hash.slice(0, 12)} and its content gives ${actual.slice(0, 12)}`);
    if (data.snapshot !== `mp-${data.hash.slice(0, 12)}`) problems.push('the snapshot id does not match the hash');
  }
  if (!problems.length) {
    if (data.rendererVersion === RENDERER_VERSION) {
      if (lf(renderPage(data, embed(data))) !== lf(html)) problems.push('the page was edited: it is not what its data block draws');
    } else notes.push(`the page was made by renderer version ${data.rendererVersion}, this one is ${RENDERER_VERSION}, so only the hash was checked`);
  }
  return { ok: problems.length === 0, data, problems, notes };
}

/** A record path restore may write: POLICY.md, or a file under openspec/ with no dot segments. Pure. */
export function safePath(p: string): boolean {
  if (p === 'POLICY.md') return true;
  if (!p.startsWith('openspec/') || p.includes('\\') || p.includes('\0') || isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

export interface Restored {
  written: string[];
  unchanged: string[];
}

/**
 * Writes the source files of a verified record under `folder`. Refuses (and writes nothing) when a path is unsafe, when a file
 * there already has other content, or when a target is a link. Throws an Error with the reason.
 */
export function restoreFiles(data: PlanData, folder: string): Restored {
  const paths = Object.keys(data.files).sort();
  const bad = paths.find((p) => !safePath(p));
  if (bad) throw new Error(`the record holds a path restore will not write: ${bad}`);
  const root = resolve(folder);
  const differs: string[] = [];
  for (const p of paths) {
    const target = join(root, p);
    const st = lstatSyncSafe(target);
    if (!st) continue;
    if (st.isSymbolicLink()) throw new Error(`${p} is a link in ${folder}; not writing through it`);
    if (readFileSync(target, 'utf8') !== data.files[p]) differs.push(p);
  }
  if (differs.length) throw new Error(`${differs.length} file(s) in ${folder} already have other content, so nothing was written: ${differs.slice(0, 5).join(', ')}${differs.length > 5 ? ' and more' : ''}`);
  mkdirSync(root, { recursive: true });
  const real = realpathSync(root);
  const out: Restored = { written: [], unchanged: [] };
  for (const p of paths) {
    const target = join(root, p);
    if (lstatSyncSafe(target)) { out.unchanged.push(p); continue; }
    mkdirSync(dirname(target), { recursive: true });
    const rel = relative(real, realpathSync(dirname(target)));
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${p} would land outside ${folder}`);
    writeFileSync(target, data.files[p] as string);
    out.written.push(p);
  }
  return out;
}

function lstatSyncSafe(p: string): ReturnType<typeof lstatSync> | null {
  try { return lstatSync(p); } catch { return null; }
}
