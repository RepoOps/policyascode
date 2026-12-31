import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Behavior, Bill, SiteFacts } from '../plan/page/types.js';
import { decisionProposal, docProposals } from '../plan/build/local.js';
import { PROPOSAL_MARK, readPlan } from '../plan/tasks.js';
import { readSources, type ReadDeps, type Reading } from './read.js';
import { offerWebsites, readSourcesFile } from './store.js';
import { KIND_LABEL, sourceId, sourceName, type Source } from './types.js';

// The plan from the accepted sources only (wp-201 43.5 and 43.6). Every line names the source it came from and is a proposal behind the
// marker. Run again: new items are added, a removed source takes its figures with it, and no line a person edited is rewritten.

export const READ_PATH = 'openspec/sources-read.json';
export const READ_SCHEMA = 'policyascode-sources-read/v1';
const PREFIX = 'from-sources-';
const PER_SOURCE = 100;

/** A line that was offered once, so it is not offered again and can be told apart from a line a person changed. */
export interface Offered { key: string; source: string; body: string }

export interface ReadRecord {
  id: string;
  name: string;
  kind: string;
  product: string;
  figures: { name: string; value: string }[];
  notes: string[];
  designs?: { name: string; changed: string }[];
  bills?: Bill[];
  site?: SiteFacts;
  behavior?: Behavior;
}

export interface ReadFile { sources: ReadRecord[]; offered: Offered[] }

const list = <T>(x: unknown): T[] => (Array.isArray(x) ? x.filter((v) => v && typeof v === 'object') : []) as T[];
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const count = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);

/** The designs, bills, website facts and behavior of a record, each value checked: the file is one a person can edit. */
function details(s: Partial<ReadRecord> | undefined): Pick<ReadRecord, 'designs' | 'bills' | 'site' | 'behavior'> {
  const designs = list<{ name: unknown; changed: unknown }>(s?.designs).map((d) => ({ name: str(d.name), changed: str(d.changed) }));
  const bills = list<Bill>(s?.bills).map((b) => ({ vendor: str(b.vendor), usd: count(b.usd), ref: str(b.ref), date: str(b.date) }));
  const w = s?.site;
  const b = s?.behavior;
  return {
    ...(designs.length ? { designs } : {}),
    ...(bills.length ? { bills } : {}),
    ...(w ? { site: { site: str(w.site), offer: strings(w.offer), pages: list<{ path: unknown; title: unknown }>(w.pages).map((p) => ({ path: str(p.path), title: str(p.title) })), claims: list<{ text: unknown; page: unknown }>(w.claims).map((c) => ({ text: str(c.text), page: str(c.page) })), missing: strings(w.missing), broken: strings(w.broken) } } : {}),
    ...(b ? { behavior: { assistant: str(b.assistant), source: str(b.source), calls: count(b.calls), own: count(b.own), approved: count(b.approved), rejected: count(b.rejected), blocked: count(b.blocked), sessions: count(b.sessions), kinds: list<Behavior['kinds'][number]>(b.kinds).map((k) => ({ kind: str(k.kind), own: count(k.own), approved: count(k.approved), rejected: count(k.rejected) })), days: list<Behavior['days'][number]>(b.days).map((d) => ({ day: str(d.day), own: count(d.own), asked: count(d.asked) })), suggestions: strings(b.suggestions) } } : {}),
  };
}

export function readReadFile(root: string): ReadFile {
  const path = join(root, READ_PATH);
  const none: ReadFile = { sources: [], offered: [] };
  if (!existsSync(path) || !lstatSync(path).isFile()) return none;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<ReadFile> & { schema?: unknown };
    if (v.schema !== READ_SCHEMA) return none;
    const text = (x: unknown) => (typeof x === 'string' ? x : '');
    return {
      sources: (Array.isArray(v.sources) ? v.sources : []).map((s) => ({
        id: text(s?.id), name: text(s?.name), kind: text(s?.kind), product: text(s?.product),
        figures: (Array.isArray(s?.figures) ? s.figures : []).map((f) => ({ name: text(f?.name), value: text(f?.value) })),
        notes: (Array.isArray(s?.notes) ? s.notes : []).map(text),
        ...details(s),
      })),
      offered: (Array.isArray(v.offered) ? v.offered : []).map((o) => ({ key: text(o?.key), source: text(o?.source), body: text(o?.body) })),
    };
  } catch {
    return none;
  }
}

/** Text from a source, made safe to stand in one task line: no marker, no comment, no second "source:". */
export const cleanLine = (s: string): string =>
  s.replace(/[<>]/g, ' ').replace(/\(\s*source:/gi, '(from ').replace(/[\u0000-\u001f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);

export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'all';

interface Line { key: string; source: string; product: string; body: string }

/** The task lines a reading proposes. Pages of a website give figures, never tasks. */
function linesOf(r: Reading): Line[] {
  const out: Line[] = [];
  const id = sourceId(r.source);
  const add = (text: string, ref: string, kind = 'Agent', product = r.source.product) => {
    const t = cleanLine(text);
    if (t.length < 4) return;
    out.push({ key: `${id}|${t}`, source: id, product, body: `${kind}: ${slug(product)}: ${t} (source: ${cleanLine(ref).replace(/[()]/g, '')})` });
  };
  if (r.source.kind !== 'website' && r.source.kind !== 'designs') {
    for (const d of r.docs.filter((x) => /\.(md|mdx|txt)$/i.test(x.ref))) {
      const decision = /(^|\/)(adr|decisions|rfcs)\//i.test(d.ref) ? decisionProposal(d.ref, d.text, '') : null;
      if (decision) add(decision.text, d.ref, decision.kind);
      else for (const p of docProposals(d.ref, d.text, '')) add(p.text, p.source);
    }
  }
  for (const i of r.items) add(`Answer the request: ${i.title}`, i.ref, 'Agent', i.product ?? r.source.product);
  for (const p of r.proposals) add(p.text, p.source, p.kind);
  return out.slice(0, PER_SOURCE);
}

const TASK = /^- \[( |x|X)\] (\d+)\.(\d+) (.*)$/;

const header = (product: string): string[] => [
  PROPOSAL_MARK,
  `# ${product === 'all' ? 'Across your products' : product}: proposed from your sources`,
  '',
  'Every line is a proposal from the source it names, for a person to review. Accept the file by deleting the first line.',
  'Delete the lines you do not want. A line you change is kept as you wrote it.',
  '',
  '## 1. From your sources',
  '',
];

function writeIfChanged(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a link; not writing through it`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

export interface SourceBuild {
  readings: Reading[];
  added: number;
  removed: number;
  /** The task files that were written or changed. */
  files: string[];
  /** Every task file that is still a proposal. */
  proposed: string[];
  /** Websites the sources name, added off. */
  offered: Source[];
}

/** Reads what is on, records its figures and writes the proposals. */
export async function buildFromSources(d: ReadDeps): Promise<SourceBuild> {
  const root = d.places.root;
  const file = readSourcesFile(root);
  const readings = await readSources(d, file.sources, file.removed);
  const on = new Set(file.sources.filter((s) => s.on).map(sourceId));
  const before = readReadFile(root);
  const gone = before.offered.filter((o) => !on.has(o.source));
  const offered = before.offered.filter((o) => on.has(o.source));
  const known = new Set(offered.map((o) => o.key));
  const planText = readPlan(root).map((t) => t.text).join('\n');

  const fresh: Line[] = [];
  for (const l of readings.flatMap(linesOf)) {
    if (known.has(l.key)) continue;
    known.add(l.key);
    offered.push({ key: l.key, source: l.source, body: l.body });
    if (!planText.includes(l.body.replace(/^\w+: [a-z0-9-]+: /, ''))) fresh.push(l);
  }

  const products = new Map<string, string>();
  for (const s of file.sources) products.set(slug(s.product), s.product);
  for (const l of fresh) products.set(slug(l.product), l.product);
  for (const o of gone) {
    const m = /^\w+: ([a-z0-9-]+): /.exec(o.body);
    if (m?.[1] && !products.has(m[1])) products.set(m[1], m[1]);
  }

  const goneBodies = new Set(gone.map((o) => o.body));
  const files: string[] = [];
  const proposed: string[] = [];
  let added = 0;
  let removed = 0;
  for (const [key, product] of [...products].sort(([a], [b]) => a.localeCompare(b))) {
    const mine = fresh.filter((l) => slug(l.product) === key);
    const dir = (n: number) => `openspec/changes/${PREFIX}${key}${n > 1 ? `-${n}` : ''}`;
    // the first folder that is still a proposal, or the first free one: an accepted file is the person's and is never touched
    let n = 1;
    const at = () => join(root, dir(n), 'tasks.md');
    while (existsSync(at()) && !readFileSync(at(), 'utf8').startsWith(PROPOSAL_MARK)) n++;
    const have = existsSync(at()) ? readFileSync(at(), 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n') : null;
    if (!have && !mine.length) continue;
    // only a line still exactly as it was written goes with its removed source
    const kept = (have ?? header(product)).filter((line) => {
      const m = TASK.exec(line);
      const drop = m?.[1] === ' ' && goneBodies.has(m[4] as string);
      if (drop) removed++;
      return !drop;
    });
    let next = Math.max(0, ...kept.map((l) => Number(TASK.exec(l)?.[3] ?? 0)));
    while (kept.at(-1) === '') kept.pop();
    if (mine.length && !TASK.test(kept.at(-1) ?? '')) kept.push('');
    for (const l of mine) kept.push(`- [ ] 1.${++next} ${l.body}`);
    added += mine.length;
    const text = `${kept.join('\n')}\n`;
    if (!kept.some((l) => TASK.test(l)) && have && text.trimEnd() === header(product).join('\n').trimEnd()) {
      rmSync(at());
      files.push(`${dir(n)}/tasks.md`);
    } else if (writeIfChanged(at(), text)) files.push(`${dir(n)}/tasks.md`);
    if (existsSync(at())) proposed.push(`${dir(n)}/tasks.md`);
  }

  const record: ReadRecord[] = readings.map((r) => ({
    id: sourceId(r.source), name: sourceName(r.source), kind: KIND_LABEL[r.source.kind], product: r.source.product, figures: r.figures, notes: r.notes,
    ...(r.designs?.length ? { designs: r.designs } : {}), ...(r.bills?.length ? { bills: r.bills } : {}), ...(r.site ? { site: r.site } : {}), ...(r.behavior ? { behavior: r.behavior } : {}),
  }));
  writeIfChanged(join(root, READ_PATH), `${JSON.stringify({ schema: READ_SCHEMA, sources: record, offered }, null, 2)}\n`);
  const websites = offerWebsites(root, readings.flatMap((r) => r.websites.map((url) => ({ url, product: r.source.product }))));
  return { readings, added, removed, files, proposed, offered: websites };
}

/** What the setup and the commands say after a build. */
export function buildLines(b: SourceBuild): string[] {
  return [
    ...b.readings.flatMap((r) => r.notes.map((n) => `note: ${n}`)),
    `${b.added} new proposal${b.added === 1 ? '' : 's'}, each with its source${b.removed ? `; ${b.removed} of a removed source taken out` : ''}.`,
    ...b.files.map((f) => `wrote ${f}`),
    ...b.offered.map((s) => `Found a website named in a source: ${sourceName(s)}. It is off until you turn it on.`),
  ];
}
