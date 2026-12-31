import { readFileSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { readTelemetry } from '../plan/build/connectors/index.js';
import { realGh } from '../plan/build/gh.js';
import type { Env, Fetchers, GhApi, IntakeLine, Proposal } from '../plan/build/types.js';
import { textOf } from '../plan/page/source.js';
import { PROPOSAL_MARK } from '../plan/tasks.js';
import { redact } from '../redact.js';
import type { Behavior, Bill, SiteFacts } from '../plan/page/types.js';
import { behaviorOf, LOG_DAYS, siteFacts } from './details.js';
import type { FactorySource } from '../work/section.js';
import { parseCsv } from './csv.js';
import { checkPath, inside, list, type Entry, type Places } from './places.js';
import { publicUrl } from './safe.js';
import { sourceId, sourceName, type Source } from './types.js';
import { crawl, PAGE_LIMIT, type WebProvider } from './web.js';

// The readers (wp-201 43.4). Only a source that is on is read, and no call is made for one that is off. What a reader returns is data:
// secrets are taken out, and no line of it is run or obeyed.

/** One file or page that was read. */
export interface Doc { ref: string; text: string }
/** One request, issue or row that asks for something. */
export interface Item { ref: string; title: string; product?: string }
export interface Figure { name: string; value: string }

export interface Reading {
  source: Source;
  docs: Doc[];
  items: Item[];
  figures: Figure[];
  /** Tasks and measures a connector gave. */
  proposals: Proposal[];
  lines: IntakeLine[];
  /** Websites the files of this source name. Offered in the next review, off. */
  websites: string[];
  designs?: { name: string; changed: string }[];
  bills?: Bill[];
  site?: SiteFacts;
  behavior?: Behavior;
  /** Why the source gave nothing or less than all of it. */
  notes: string[];
}

export interface ReadDeps {
  places: Places;
  gh?: GhApi;
  web?: WebProvider;
  fetchers?: Fetchers;
  env?: Env;
  today?: string;
}

const TEXT_EXT = /\.(md|mdx|txt|csv|json|ya?ml|toml)$|^(dockerfile|CNAME)$/i;
const MAX_FILES = 200;
const MAX_SIZE = 200_000;
const MAX_DEPTH = 4;
const REPO_PARTS = ['docs', 'openspec', 'adr', 'decisions', 'rfcs'];
const REPO_FILES = /^(readme.*|roadmap.*|todo.*|changelog.*|package\.json|vercel\.json|netlify\.toml|fly\.toml|CNAME)$/i;
const LOCKS = /^(package-lock\.json|.*\.lock|pnpm-lock\.yaml)$/i;

const empty = (source: Source): Reading => ({ source, docs: [], items: [], figures: [], proposals: [], lines: [], websites: [], notes: [] });

/** True for an entry a walk passes over. */
type Skip = (e: Entry) => boolean;

function walk(p: Places, dir: string, depth: number, out: Entry[], skip: Skip): void {
  if (depth > MAX_DEPTH) return;
  for (const e of list(p, dir)) {
    if (out.length >= MAX_FILES) return;
    if (skip(e)) continue;
    if (e.dir) walk(p, e.path, depth + 1, out, skip);
    else out.push(e);
  }
}

/** What the package writes under openspec: the record of the setup, never something to build the plan from. */
const OWN_FILES = /(^|\/)openspec\/((sources|sources-read|interview|strategy|value|costs|master-plan\.layout)\.json$|factory(\/|$))/;

/**
 * What a folder or repo source passes over: a file or folder that is listed as a source of its own (so a no to it holds), the files
 * the package writes, and the plan of this project, which is already in the plan.
 */
function passOver(p: Places, apart: ReadonlySet<string>): Skip {
  const plan = checkPath(p, './openspec/changes');
  return (e) => apart.has(e.path) || OWN_FILES.test(e.path.split(sep).join('/')) || (!e.dir && e.name === 'tasks.md' && 'path' in plan && inside(plan.path, e.path));
}

/** The real paths of the sources that name a file or folder, on, off or removed. */
function ownPaths(p: Places, ids: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const id of ids) {
    const kind = id.slice(0, id.indexOf(':'));
    const at = id.slice(kind.length + 1);
    if (kind === 'website' || kind === 'connector' || kind === 'logs' || at.startsWith('github:')) continue;
    const checked = checkPath(p, at);
    if ('path' in checked) out.add(checked.path);
  }
  return out;
}

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function addDoc(r: Reading, ref: string, path: string, size: number): void {
  if (size > MAX_SIZE) { r.notes.push(`${ref}: larger than 200 KB, not read`); return; }
  let text: string | null;
  try { text = textOf(readFileSync(path)); } catch { text = null; }
  // a proposal of an earlier run, here or in another project, is not a source of new ones
  if (text === null || text.startsWith(PROPOSAL_MARK)) return;
  r.docs.push({ ref, text: redact(text) });
  const site = (v: unknown) => {
    const u = typeof v === 'string' && v.trim() ? publicUrl(v.trim()) : null;
    if (u && 'url' in u && !/(^|\.)(github\.com|github\.io|npmjs\.com)$/.test(new URL(u.url).hostname) && !r.websites.includes(u.url)) r.websites.push(u.url);
  };
  if (basename(path) === 'package.json') {
    try { site((JSON.parse(text) as { homepage?: unknown }).homepage); } catch { /* not JSON */ }
  } else if (basename(path) === 'CNAME') site(text.split(/\r?\n/)[0]);
}

const TITLE_COLUMNS = ['request', 'title', 'summary', 'feedback', 'subject', 'text', 'issue', 'comment'];

/** Vendor bills in a CSV or JSON file: the fields vendor and usd, amount or total, with a date or month when there is one. */
export function billRows(text: string, ref = ''): { vendor: string; usd: number; row: number; date: string }[] {
  let rows: Record<string, string>[] = [];
  if (/\.json$/i.test(ref)) rows = jsonRows(text);
  else {
    const [head, ...body] = parseCsv(text);
    const names = (head ?? []).map((h) => h.trim().toLowerCase());
    rows = body.map((cells) => Object.fromEntries(names.map((n, i) => [n, cells[i] ?? ''])));
  }
  return rows.flatMap((r, i) => {
    const amount = (r.usd ?? r.amount ?? r.total ?? '').replace(/[$,\s]/g, '');
    const vendor = (r.vendor ?? '').trim().slice(0, 60);
    const usd = Number(amount);
    const date = /^\d{4}-\d{2}(-\d{2})?/.exec((r.date ?? r.month ?? r.period ?? '').trim())?.[0] ?? '';
    return vendor && amount && Number.isFinite(usd) && usd >= 0 ? [{ vendor, usd, row: i + 2, date }] : [];
  });
}

/** The objects of a JSON list, or of the first list in a JSON object, with lower case names and plain values. */
function jsonRows(text: string): Record<string, string>[] {
  try {
    const v = JSON.parse(text) as unknown;
    const all = Array.isArray(v) ? v : Object.values((v ?? {}) as object).find(Array.isArray) ?? [];
    return (all as unknown[]).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').map((x) => Object.fromEntries(Object.entries(x).map(([k, val]) => [k.toLowerCase(), typeof val === 'string' || typeof val === 'number' ? String(val) : ''])));
  } catch {
    return [];
  }
}

/** A CSV or JSON export: each row with a title column is a request. */
export function exportItems(ref: string, text: string): { items: Item[]; rows: number } {
  let rows: Record<string, string>[] = [];
  if (/\.json(:|$)/i.test(ref)) rows = jsonRows(text);
  else {
    const [head, ...body] = parseCsv(text);
    const names = (head ?? []).map((h) => h.trim().toLowerCase());
    rows = body.map((cells) => Object.fromEntries(names.map((n, i) => [n, cells[i] ?? ''])));
  }
  const column = TITLE_COLUMNS.find((c) => rows.some((r) => r[c]?.trim()));
  const items = column
    ? rows.flatMap((r, i) => {
      const title = (r[column] ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const product = r.product?.trim().slice(0, 60);
      return title ? [{ ref: `${ref}:${i + 2}`, title, ...(product ? { product } : {}) }] : [];
    })
    : [];
  return { items, rows: rows.length };
}

function readPath(d: ReadDeps, s: Source, r: Reading, skip: Skip): void {
  const checked = checkPath(d.places, s.at);
  if ('problem' in checked) { r.notes.push(`${sourceName(s)}: ${checked.problem}, so it was not read`); return; }
  const root = checked.path;
  const name = sourceName(s);
  const st = statSync(root);
  const ref = (path: string) => (st.isDirectory() ? `${name}/${relative(root, path).split(sep).join('/')}` : name);
  if (!st.isDirectory()) {
    if (s.kind === 'designs') { r.docs.push({ ref: name, text: `changed ${day(st.mtimeMs)}` }); r.designs = [{ name, changed: day(st.mtimeMs) }]; }
    else if (TEXT_EXT.test(basename(root))) addDoc(r, name, root, st.size);
    else r.notes.push(`${name}: not a text file, so only its name is used`);
  } else {
    const files: Entry[] = [];
    if (s.kind === 'repo') {
      for (const e of list(d.places, root)) {
        if (skip(e)) continue;
        if (!e.dir && REPO_FILES.test(e.name)) files.push(e);
        else if (e.dir && REPO_PARTS.includes(e.name.toLowerCase())) walk(d.places, e.path, 1, files, skip);
      }
    } else walk(d.places, root, 1, files, skip);
    if (s.kind === 'designs') {
      // names and dates only: a screen is never opened
      for (const f of files) r.docs.push({ ref: ref(f.path), text: `changed ${day(f.mtimeMs)}` });
      r.designs = files.map((f) => ({ name: ref(f.path), changed: day(f.mtimeMs) }));
      r.figures.push({ name: 'Screens and documents', value: String(files.length) });
    } else {
      for (const f of files) if (TEXT_EXT.test(f.name) && !LOCKS.test(f.name) && !/\.html?$/i.test(f.name)) addDoc(r, ref(f.path), f.path, f.size);
      if (files.length >= MAX_FILES) r.notes.push(`${name}: stopped at ${MAX_FILES} files`);
      const papers = files.filter((f) => /\.(pdf|png|jpe?g|docx?|xlsx?)$/i.test(f.name) && /invoice|receipt|bill|statement/i.test(`${name}/${f.name}`)).length;
      if (papers) r.notes.push(`${name}: ${papers} invoice file${papers === 1 ? ' is' : 's are'} not text, so no amount was read from ${papers === 1 ? 'it' : 'them'}. Save the bills as CSV (vendor, usd, date) or type them with policyascode setup --step costs`);
    }
  }
  if (s.kind === 'export') {
    for (const doc of r.docs) {
      const got = exportItems(doc.ref, doc.text);
      r.items.push(...got.items);
      r.figures.push({ name: 'Rows', value: String(got.rows) }, { name: 'Requests', value: String(got.items.length) });
    }
  } else if (s.kind !== 'designs') r.figures.push({ name: 'Files read', value: String(r.docs.length) });
  if (s.kind !== 'designs') {
    for (const doc of r.docs.filter((x) => /\.(csv|json)$/i.test(x.ref))) {
      for (const b of billRows(doc.text, doc.ref)) {
        r.figures.push({ name: `Bill from ${b.vendor} (${doc.ref})`, value: `$${b.usd.toFixed(2)}` });
        (r.bills ??= []).push({ vendor: b.vendor, usd: b.usd, ref: `${doc.ref}:${b.row}`, date: b.date });
      }
    }
  }
}

async function readWeb(d: ReadDeps, s: Source, r: Reading): Promise<void> {
  const web = d.web ?? (await import('./web-real.js')).realWeb();
  const got = await crawl(s.at, web);
  r.notes.push(...got.notes);
  if (!got.pages.length) return;
  r.docs = got.pages.map((p) => ({ ref: p.url, text: p.title ? `# ${p.title}\n${p.text}` : p.text }));
  r.site = siteFacts(sourceName(s), got.pages, got.broken ?? []);
  r.figures.push({ name: 'Pages read', value: `${got.pages.length} of at most ${PAGE_LIMIT}` }, { name: 'Pages not found', value: r.site.missing.join(', ') || 'none' });
}

function readGitHub(d: ReadDeps, s: Source, r: Reading): void {
  const repo = s.at.slice('github:'.length);
  const gh = d.gh ?? realGh;
  for (const [what, got] of [['issue', gh.issues(repo)], ['pr', gh.pulls(repo)]] as const) {
    if (!got) { r.notes.push(`${repo}: could not read its ${what === 'pr' ? 'pull requests' : 'issues'} with gh`); continue; }
    r.items.push(...got.map((i) => ({ ref: `gh ${what} ${repo}#${i.number}`, title: redact(i.title).slice(0, 160) })));
    r.figures.push({ name: what === 'pr' ? 'Open pull requests' : 'Open issues', value: String(got.length) });
  }
}

async function readConnector(d: ReadDeps, s: Source, r: Reading, repos: string[]): Promise<void> {
  const id = s.at.slice('connector:'.length) as FactorySource;
  const got = await readTelemetry([id], { root: d.places.root, repos, fetchers: d.fetchers ?? {}, gh: d.gh ?? d.fetchers?.gh ?? realGh, env: d.env ?? {}, today: d.today ?? new Date().toISOString().slice(0, 10) });
  for (const x of got.readings) {
    r.proposals.push(...x.proposals);
    r.lines.push(...x.lines);
    r.figures.push(...x.lines.map((l) => ({ name: l.name, value: l.value })));
  }
  r.notes.push(...got.notes);
}

/** Session logs, read the way `policyascode learn` reads them: the sessions of this project, counted. */
function readLogs(d: ReadDeps, s: Source, r: Reading): void {
  const checked = checkPath(d.places, s.at);
  if ('problem' in checked) { r.notes.push(`${sourceName(s)}: ${checked.problem}, so it was not read`); return; }
  let n = 0;
  const logs = (dir: string, depth: number) => {
    for (const e of list(d.places, dir)) {
      if (e.dir && depth < MAX_DEPTH) logs(e.path, depth + 1);
      else if (e.name.endsWith('.jsonl')) n++;
    }
  };
  logs(checked.path, 1);
  r.figures.push({ name: 'Session logs on this machine', value: String(n) });
  const agent = s.at.includes('.codex') ? 'codex' : 'claude-code';
  const got = behaviorOf({ agent, source: sourceName(s), root: d.places.root, home: d.places.home, today: d.today ?? new Date().toISOString().slice(0, 10) });
  if (!got) { r.notes.push(`${sourceName(s)}: no tool call of a session in this project in the last ${LOG_DAYS} days`); return; }
  r.behavior = got;
  r.figures.push({ name: 'Sessions read', value: String(got.sessions) }, { name: 'Tool calls', value: String(got.calls) }, { name: 'Ran without asking', value: String(got.own) }, { name: 'You said yes', value: String(got.approved) }, { name: 'You said no', value: String(got.rejected) });
}

/**
 * Reads every source that is on. A source that is off is not touched: no file, no process, no request, not even through a folder or
 * repo that holds it. `removed` are the ids a person took off the list, which are passed over the same way.
 */
export async function readSources(d: ReadDeps, sources: readonly Source[], removed: readonly string[] = []): Promise<Reading[]> {
  const apart = ownPaths(d.places, [...sources.map(sourceId), ...removed]);
  const skip = passOver(d.places, apart);
  const on = sources.filter((s) => s.on);
  const repos = on.filter((s) => s.at.startsWith('github:')).map((s) => s.at.slice(7));
  const out: Reading[] = [];
  for (const s of on) {
    const r = empty(s);
    try {
      if (s.kind === 'website') await readWeb(d, s, r);
      else if (s.kind === 'connector') await readConnector(d, s, r, repos);
      else if (s.at.startsWith('github:')) readGitHub(d, s, r);
      else if (s.kind === 'logs') readLogs(d, s, r);
      else readPath(d, s, r, skip);
    } catch (e) {
      r.notes.push(`${sourceName(s)}: ${(e as Error).message.slice(0, 120)}`);
    }
    out.push(r);
  }
  return out;
}
