/**
 * Versions for the sections of POLICY.md, and the migrations between them.
 *
 * A section that has a `schema` field (`roles/v1`, `gtm/v1`) carries its version there. A minor release of the package
 * never changes what a section means, so a policy written for an older minor release keeps working. A major release
 * that changes a section ships a migration here: a function from the old section to the new one. `policyascode
 * migrate` runs them, shows the diff before it writes, and touches only the sections that are behind. Nothing in this
 * file reads the network, and the registry is passed in so a test can use its own.
 */
import { stringify } from 'yaml';
import { parsePolicy } from '../parse/index.js';

export type SectionValue = Record<string, unknown>;

export interface Migration {
  /** The front matter key: roles, gtm. */
  section: string;
  from: number;
  to: number;
  /** One plain sentence for the person who reads the diff. */
  summary: string;
  apply: (value: SectionValue) => SectionValue;
}

export interface SectionRegistry {
  /** The version of each versioned section this package reads. */
  expected: Record<string, number>;
  /** Every migration this package ships, one step each. */
  migrations: Migration[];
}

/** What this package reads today. No section has had a major change yet, so no migration exists. */
export const SECTION_REGISTRY: SectionRegistry = {
  expected: { roles: 1, gtm: 1, models: 1 },
  migrations: [],
};

export interface SectionStatus {
  section: string;
  /** The version the file has, or undefined when the schema field is missing or not `<section>/v<n>`. */
  found: number | undefined;
  expected: number;
  state: 'current' | 'older' | 'newer' | 'unreadable';
  /** For an older section: whether the package ships every step from found to expected. */
  migratable: boolean;
}

const isMap = (v: unknown): v is SectionValue => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The version a section names in its schema field, or undefined. */
export function sectionVersion(section: string, value: unknown): number | undefined {
  if (!isMap(value) || typeof value.schema !== 'string') return undefined;
  const m = /^([a-z_]+)\/v(\d+)$/.exec(value.schema);
  return m && m[1] === section ? Number(m[2]) : undefined;
}

function path(reg: SectionRegistry, section: string, from: number, to: number): Migration[] | undefined {
  const steps: Migration[] = [];
  for (let at = from; at < to; ) {
    const step = reg.migrations.find((m) => m.section === section && m.from === at);
    if (!step || step.to <= at) return undefined;
    steps.push(step);
    at = step.to;
  }
  return steps;
}

/** How each versioned section of a front matter compares with what this package expects. Sections the file lacks are left out. */
export function sectionStatuses(frontMatter: Record<string, unknown>, reg: SectionRegistry = SECTION_REGISTRY): SectionStatus[] {
  const out: SectionStatus[] = [];
  for (const [section, expected] of Object.entries(reg.expected)) {
    if (!(section in frontMatter)) continue;
    const found = sectionVersion(section, frontMatter[section]);
    const state = found === undefined ? 'unreadable' : found < expected ? 'older' : found > expected ? 'newer' : 'current';
    out.push({ section, found, expected, state, migratable: state === 'older' && path(reg, section, found!, expected) !== undefined });
  }
  return out;
}

/** One line per section that is behind or ahead, for `doctor` and the hook. Empty when every section is current. */
export function sectionNotices(statuses: SectionStatus[]): string[] {
  const out: string[] = [];
  for (const s of statuses) {
    if (s.state === 'older') {
      out.push(
        s.migratable
          ? `the ${s.section} section of POLICY.md is version ${s.found}, and this package expects version ${s.expected}. Run: policyascode migrate`
          : `the ${s.section} section of POLICY.md is version ${s.found}, and this package expects version ${s.expected}, but ships no migration between them. Update the section by hand`,
      );
    } else if (s.state === 'newer') {
      out.push(`the ${s.section} section of POLICY.md is version ${s.found}, which is newer than this package reads (version ${s.expected}). Run: policyascode update`);
    }
  }
  return out;
}

/** The notices for the text of a POLICY.md. Never throws. */
export function noticesFor(source: string, reg: SectionRegistry = SECTION_REGISTRY): string[] {
  try {
    return sectionNotices(sectionStatuses(parsePolicy(source).frontMatter, reg));
  } catch {
    return [];
  }
}

// ---- rewriting one section in place ----

/** Replace the top level key `key` of the front matter with `value`, or add it at the end. Nothing else in the file changes. */
export function setSectionInPolicy(source: string, key: string, value: unknown): string {
  const crlf = source.includes('\r\n');
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] === undefined || !/^---\s*$/.test(lines[0])) throw new Error('POLICY.md has no front matter to hold the section');
  let end = -1;
  for (let i = 1; i < lines.length; i++) if (/^(---|\.\.\.)\s*$/.test(lines[i]!)) { end = i; break; }
  if (end === -1) throw new Error('the front matter of POLICY.md has no closing ---');
  const block = stringify({ [key]: value }, { indent: 2, lineWidth: 0 }).trimEnd().split('\n');
  const start = lines.findIndex((l, i) => i > 0 && i < end && new RegExp(`^${key}\\s*:`).test(l));
  if (start === -1) lines.splice(end, 0, ...block);
  else {
    let stop = start + 1;
    while (stop < end && (/^\s/.test(lines[stop]!) || /^-(\s|$)/.test(lines[stop]!))) stop++;
    lines.splice(start, stop - start, ...block);
  }
  const text = lines.join('\n');
  return crlf ? text.replace(/\n/g, '\r\n') : text;
}

export interface MigrationPlan {
  /** Sections that will change, with the steps taken. */
  changes: { section: string; from: number; to: number; steps: Migration[] }[];
  /** Sections that are behind with no path to the expected version. */
  stuck: SectionStatus[];
  /** Sections newer than this package reads. */
  newer: SectionStatus[];
  before: string;
  after: string;
}

/** Work out what `migrate` would do to a POLICY.md, without writing anything. */
export function planMigration(source: string, reg: SectionRegistry = SECTION_REGISTRY): MigrationPlan {
  const parsed = parsePolicy(source);
  const statuses = sectionStatuses(parsed.frontMatter, reg);
  const changes: MigrationPlan['changes'] = [];
  let after = source;
  for (const s of statuses.filter((x) => x.state === 'older' && x.migratable)) {
    const steps = path(reg, s.section, s.found!, s.expected)!;
    let value = structuredClone(parsed.frontMatter[s.section]) as SectionValue;
    for (const step of steps) value = { ...step.apply(value), schema: `${s.section}/v${step.to}` };
    after = setSectionInPolicy(after, s.section, value);
    changes.push({ section: s.section, from: s.found!, to: s.expected, steps });
  }
  return { changes, stuck: statuses.filter((x) => x.state === 'older' && !x.migratable), newer: statuses.filter((x) => x.state === 'newer'), before: source, after };
}

// ---- the diff shown before anything is written ----

/** A unified diff of two texts with `context` lines around each change. Empty when they are the same. */
export function unifiedDiff(before: string, after: string, name: string, context = 2): string {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  if (x.length === 0 && y.length === 0) return '';
  // Longest common subsequence of the changed middle. It is a front matter section, so it is small.
  const lcs: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const body: string[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { body.push(` ${x[i]}`); i++; j++; }
    else if (j < y.length && (i === x.length || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) body.push(`+${y[j++]}`);
    else body.push(`-${x[i++]}`);
  }
  const lead = a.slice(Math.max(0, head - context), head).map((l) => ` ${l}`);
  const trail = a.slice(a.length - tail, a.length - tail + context).map((l) => ` ${l}`);
  const start = Math.max(0, head - context) + 1;
  const oldCount = lead.length + x.length + trail.length;
  const newCount = lead.length + y.length + trail.length;
  return [`--- a/${name}`, `+++ b/${name}`, `@@ -${start},${oldCount} +${start},${newCount} @@`, ...lead, ...body, ...trail].join('\n');
}
