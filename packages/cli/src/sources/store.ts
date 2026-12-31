import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FACTORY_SOURCES } from '../work/section.js';
import { checkPath, expandPath, storedPath, type Places } from './places.js';
import { publicUrl, secretPath } from './safe.js';
import { KINDS, sourceId, type Kind, type Source } from './types.js';

// openspec/sources.json: what the person was offered and what they said yes to. It holds no credential, no date and no content.

export const SOURCES_PATH = 'openspec/sources.json';
export const SOURCES_SCHEMA = 'policyascode-sources/v1';

export interface SourcesFile {
  sources: Source[];
  /** Ids a person removed, so a later run does not offer them again. */
  removed: string[];
}

const GITHUB = /^github:[\w.-]+\/[\w.-]+$/;

/** Why a stored source cannot be kept, or null. A file edited by hand or by an assistant goes through this. */
export function sourceProblem(s: Source): string | null {
  if (!KINDS.includes(s.kind)) return 'unknown kind';
  if (s.kind === 'website') {
    const u = publicUrl(s.at);
    return 'problem' in u ? u.problem : u.url === s.at ? null : 'the address holds more than a web address';
  }
  if (s.kind === 'connector') return (FACTORY_SOURCES as readonly string[]).includes(s.at.replace(/^connector:/, '')) ? null : 'unknown connector';
  if (s.at.startsWith('github:')) return s.kind === 'repo' && GITHUB.test(s.at) ? null : 'not owner/name';
  if (s.kind === 'logs') return /^~\/\.(claude\/projects|codex\/sessions)$/.test(s.at) ? null : 'not a session log folder';
  return secretPath(s.at) ? 'it names a secret, a key or a password store' : null;
}

export function readSourcesFile(root: string): SourcesFile & { notes: string[] } {
  const out: SourcesFile & { notes: string[] } = { sources: [], removed: [], notes: [] };
  const path = join(root, SOURCES_PATH);
  if (!existsSync(path) || !lstatSync(path).isFile()) return out;
  let raw: { schema?: unknown; sources?: unknown; removed?: unknown };
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as typeof raw;
  } catch {
    out.notes.push(`${SOURCES_PATH} is not valid JSON, so no source is on`);
    return out;
  }
  if (raw.schema !== SOURCES_SCHEMA || !Array.isArray(raw.sources)) {
    out.notes.push(`${SOURCES_PATH} is not ${SOURCES_SCHEMA}, so no source is on`);
    return out;
  }
  for (const r of raw.sources as Partial<Source>[]) {
    if (typeof r?.at !== 'string' || typeof r.kind !== 'string') continue;
    const s: Source = { kind: r.kind as Kind, at: r.at, product: typeof r.product === 'string' ? r.product.slice(0, 60) : 'all', on: r.on === true, ...(r.added === true ? { added: true as const } : {}) };
    const problem = sourceProblem(s);
    if (problem) out.notes.push(`${SOURCES_PATH}: left out ${s.at}: ${problem}`);
    else out.sources.push(s);
  }
  if (Array.isArray(raw.removed)) out.removed = raw.removed.filter((x): x is string => typeof x === 'string');
  return out;
}

export const sourcesText = (f: SourcesFile): string =>
  `${JSON.stringify({ schema: SOURCES_SCHEMA, sources: f.sources.map((s) => ({ kind: s.kind, at: s.at, product: s.product, on: s.on, ...(s.added ? { added: true } : {}) })), removed: [...f.removed].sort() }, null, 2)}\n`;

/** Writes the file when it changed. Returns true when it wrote. Never writes through a link. */
export function writeSourcesFile(root: string, f: SourcesFile): boolean {
  const path = join(root, SOURCES_PATH);
  const text = sourcesText(f);
  for (const p of [join(root, 'openspec'), path]) if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`${p} is a link; not writing through it`);
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/** The stored list with what was found now: what is stored stays as it is, and each new item is added off. */
export function mergeFound(stored: SourcesFile, found: readonly Source[]): { file: SourcesFile; fresh: Source[] } {
  const known = new Set([...stored.sources.map(sourceId), ...stored.removed]);
  const fresh = found.filter((s) => !known.has(sourceId(s)));
  return { file: { sources: [...stored.sources, ...fresh], removed: stored.removed }, fresh };
}

/** Websites the accepted sources name, added off for the next review. Returns the new ones. */
export function offerWebsites(root: string, found: readonly { url: string; product: string }[]): Source[] {
  if (!found.length) return [];
  const { file, fresh } = mergeFound(readSourcesFile(root), found.map((f): Source => ({ kind: 'website', at: f.url, product: f.product, on: false })));
  const unique = file.sources.filter((s, i) => file.sources.findIndex((t) => sourceId(t) === sourceId(s)) === i);
  writeSourcesFile(root, { ...file, sources: unique });
  return fresh.filter((s, i) => fresh.findIndex((t) => sourceId(t) === sourceId(s)) === i);
}

export type AddResult = { source: Source } | { problem: string };

/** What a person typed, as a source turned on: a web address, `owner/name` on GitHub, a connector, or a path. */
export function handSource(p: Places, what: string, kind?: Kind, product = 'all'): AddResult {
  const v = what.trim();
  const make = (k: Kind, at: string): AddResult => {
    const s: Source = { kind: k, at, product, on: true, added: true };
    const problem = sourceProblem(s);
    return problem ? { problem } : { source: s };
  };
  if (!v) return { problem: 'name a path, a repo or a web address' };
  if (kind === 'connector' || v.startsWith('connector:')) return make('connector', `connector:${v.replace(/^connector:/, '')}`);
  const asPath = checkPath(p, v);
  const looksWeb = kind === 'website' || /^https?:\/\//i.test(v) || ('problem' in asPath && asPath.problem === 'not found' && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(v) && !/\.(md|txt|csv|json|pdf)$/i.test(v));
  if (looksWeb) {
    const u = publicUrl(v);
    return 'problem' in u ? u : make('website', u.url);
  }
  if (v.startsWith('github:') || (kind === 'repo' && 'problem' in asPath && /^[\w.-]+\/[\w.-]+$/.test(v))) return make('repo', v.startsWith('github:') ? v : `github:${v}`);
  if ('problem' in asPath) return { problem: asPath.problem };
  const at = storedPath(p, expandPath(p, v));
  const guess: Kind = /\.(csv|json)$/i.test(v) ? 'export' : /\.[a-z0-9]+$/i.test(v) ? 'file' : 'folder';
  return make(kind ?? guess, at);
}
