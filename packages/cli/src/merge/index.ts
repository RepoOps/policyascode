import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import { canonicalAction, matchAction, patternsOverlap } from '../eval/index.js';
import { durationSeconds, specOf, validateParsed } from '../schema/index.js';
import { findPack, packDigest, packProblem, parsePackRef } from '../packs/index.js';
import { checkGtm, gtmFingerprint, listsRead, pickGtmRule, GTM_SCHEMA, type GtmRule, type GtmTest, type MergedGtm, type MergedGtmRule } from '../gtm/index.js';
import type {
  Diagnostic,
  Effect,
  Loc,
  MergedPolicy,
  MergedRule,
  MergedTest,
  ParsedPolicy,
  Rule,
  Section,
} from '../types.js';

export interface LoadOptions {
  /** Paths in diagnostics are shown relative to this directory. */
  cwd?: string;
  /** Read a file; defaults to the file system. Used by tests. */
  readFile?: (absPath: string) => string | undefined;
  /** Report what the hub refuses at push as errors (validate --for-push). */
  forPush?: boolean;
}

const defaultRead = (p: string): string | undefined => (existsSync(p) ? readFileSync(p, 'utf8') : undefined);

/** Parse a POLICY.md and its `extends` chain, validate each file, and merge parent first. */
export function loadPolicy(entry: string, opts: LoadOptions = {}): MergedPolicy {
  const cwd = opts.cwd ?? process.cwd();
  const read = opts.readFile ?? defaultRead;
  const display = (abs: string) => relative(cwd, abs).replace(/\\/g, '/') || abs;
  const diagnostics: Diagnostic[] = [];

  // Walk the chain from the entry to the root, then reverse.
  const chain: ParsedPolicy[] = [];
  const seen = new Set<string>();
  let abs = resolve(cwd, entry);
  let from: { file: string; line: number; column: number } | undefined;
  for (;;) {
    const key = abs.toLowerCase();
    if (seen.has(key)) {
      diagnostics.push({ ...(from ?? { file: display(abs), line: 1, column: 1 }), severity: 'error', code: 'extends/cycle', message: `extends loops back to ${display(abs)}` });
      break;
    }
    seen.add(key);
    const text = read(abs);
    if (text === undefined) {
      diagnostics.push({ ...(from ?? { file: display(abs), line: 1, column: 1 }), severity: 'error', code: from ? 'extends/missing' : 'policy/missing', message: from ? `extends points at ${display(abs)}, which does not exist` : `${display(abs)} does not exist; run "policyascode init" to create it` });
      break;
    }
    const parsed = parsePolicy(text, display(abs));
    diagnostics.push(...parsed.diagnostics, ...validateParsed(parsed, opts.forPush ? { forPush: true } : {}));
    chain.push(parsed);
    const ext = parsed.frontMatter.extends;
    if (typeof ext !== 'string' || ext.trim() === '') break;
    from = parsed.frontMatterKeyLocs['extends#value'] ?? { file: parsed.file, line: 1, column: 1 };
    abs = resolve(dirname(abs), ext);
  }
  chain.reverse();

  const entryParsed = chain[chain.length - 1];
  const rootParsed = chain[0];
  const spec = (rootParsed && specOf(rootParsed)) ?? '0.1';
  for (const p of chain.slice(1)) {
    const own = specOf(p);
    if (own && rootParsed && own !== spec) {
      diagnostics.push({ ...(p.frontMatterKeyLocs['spec#value'] ?? { file: p.file, line: 1, column: 1 }), severity: 'error', code: 'extends/spec', message: `this file is spec "${own}" and ${rootParsed.file} is spec "${spec}"; every file in an extends chain must use the same spec (a file with no "spec" is 0.1)` });
    }
  }
  if (opts.forPush && chain.length > 2) {
    const p = chain[2]!;
    diagnostics.push({ ...(p.frontMatterKeyLocs['extends#value'] ?? { file: p.file, line: 1, column: 1 }), severity: 'error', code: 'push/overlays', message: `the hub takes an org file and one file that extends it, and this chain has ${chain.length} files` });
  }
  const nameOf = (p: ParsedPolicy) => (typeof p.frontMatter.policy === 'string' ? p.frontMatter.policy : p.file);

  const rules: MergedRule[] = [];
  const sections: Array<Section & { file: string }> = [];
  const ids = new Map<string, string>();
  const layers: MergedPolicy['layers'] = [];
  const children: Array<{ rule: MergedRule; depth: number; loc: Loc }> = [];
  const packs: NonNullable<MergedPolicy['packs']> = [];
  chain.forEach((p, depth) => {
    const parentName = depth > 0 ? nameOf(chain[depth - 1]!) : undefined;
    if (depth > 0 && p.frontMatter.default !== undefined) {
      diagnostics.push({ ...(p.frontMatterKeyLocs['default'] ?? { file: p.file, line: 1, column: 1 }), severity: 'error', code: 'merge/default-in-child', message: `only the top policy may set "default"; this file extends "${parentName}"` });
    }
    const sectionBase = sections.length;
    const layer = { file: p.file, policy: nameOf(p), rules: [] as MergedRule[] };
    layers.push(layer);
    for (const s of p.sections) sections.push({ ...s, file: p.file });
    for (const r of p.rules) {
      const b = r.body;
      if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !b.match || typeof b.match.action !== 'string' || typeof b.effect !== 'string') continue;
      if (depth > 0 && b.effect === 'auto_approve') {
        diagnostics.push({ ...(r.keyLocs['effect#value'] ?? r.loc), severity: 'error', code: 'merge/loosen', message: `rule "${b.id}" is auto_approve, but this file extends "${parentName}"; a child policy may only deny or require_approval` });
        continue;
      }
      const prior = ids.get(b.id);
      if (prior && prior !== p.file) {
        diagnostics.push({ ...(r.keyLocs['id#value'] ?? r.loc), severity: 'error', code: 'merge/duplicate-id', message: `rule id "${b.id}" is already defined in ${prior}` });
        continue;
      }
      ids.set(b.id, p.file);
      const rule: MergedRule = {
        ...pickRule(b as Rule),
        file: p.file,
        policy: nameOf(p),
        loc: r.loc,
        section: sections[sectionBase + r.sectionIndex] ?? { heading: null, level: 0, prose: '', line: 1 },
      };
      rules.push(rule);
      layer.rules.push(rule);
      if (depth > 0 && rule.effect === 'require_approval') children.push({ rule, depth, loc: r.keyLocs['approvers'] ?? r.loc });
    }
    // Rule packs (spec 0.2) come after the file's own rules, in the order written, so a rule of the
    // file's own that comes first wins. A file that does not name a pack gets nothing added.
    const named = specOf(p) !== '0.1' && Array.isArray(p.frontMatter.packs) ? (p.frontMatter.packs as unknown[]) : [];
    const packLoc = p.frontMatterKeyLocs['packs'] ?? { file: p.file, line: 1, column: 1 };
    for (const ref of named) {
      if (packProblem(ref) !== undefined) continue;
      const { name, major } = parsePackRef(ref as string)!;
      if (packs.some((k) => k.name === name)) continue; // listed twice: validateParsed reports it
      const pack = findPack(name, major)!;
      const section: Section = { heading: pack.title, level: 2, prose: pack.prose, line: packLoc.line };
      sections.push({ ...section, file: p.file });
      const added = sections[sections.length - 1]!;
      packs.push({ name, major, digest: packDigest(pack), file: p.file });
      for (const b of pack.rules) {
        const prior = ids.get(b.id);
        if (prior) {
          diagnostics.push({ ...packLoc, severity: 'error', code: 'merge/duplicate-id', message: `pack ${name}@${major} adds rule id "${b.id}", which ${prior} already defines` });
          continue;
        }
        ids.set(b.id, p.file);
        const rule: MergedRule = {
          ...pickRule({ id: b.id, match: { action: b.action, when: b.when }, effect: b.effect, ...(b.approvers ? { approvers: b.approvers } : {}), risk: b.risk, note: b.note }),
          file: p.file,
          policy: nameOf(p),
          loc: packLoc,
          section: added,
          pack: `${name}@${major}`,
        };
        rules.push(rule);
        layer.rules.push(rule);
      }
    }
  });

  const tests: MergedTest[] = [];
  for (const t of entryParsed?.tests ?? []) {
    const b = t.body;
    if (!b || typeof b !== 'object' || typeof b.action !== 'string') continue;
    const expect = b.expect;
    if (typeof expect !== 'string') continue;
    tests.push({
      action: b.action,
      args: (b.args as Record<string, unknown>) ?? {},
      ...(spec === '0.1' ? { env: (b.env as Record<string, unknown>) ?? {} } : { ...(b.env !== undefined ? { env: b.env } : {}), ...(b.context !== undefined ? { context: b.context } : {}) }),
      expect,
      ...(typeof b.name === 'string' ? { name: b.name } : {}),
      loc: t.loc,
    });
  }

  let def: MergedPolicy['default'];
  const rootDefault = rootParsed?.frontMatter.default;
  if (rootParsed && rootDefault && typeof rootDefault === 'object' && typeof rootDefault.effect === 'string') {
    def = { ...pickRule({ ...rootDefault, id: '(default)', match: { action: '*' } } as Rule), file: rootParsed.file, policy: nameOf(rootParsed) };
  }

  if (spec !== '0.1') {
    for (const { rule, depth, loc } of children) {
      const found = routeLoosening(rule, layers.slice(0, depth), def);
      if (found) diagnostics.push({ ...loc, severity: 'error', code: 'merge/loosen', message: `rule "${rule.id}" asks less than ${found.over}: ${found.why}. A folder file may only deny, or ask the same people at least as often` });
    }
  }

  const gtm = spec === '0.1' ? undefined : mergeGtm(chain, nameOf, diagnostics);

  let appliesTo: string[] | undefined;
  for (const p of chain) if (Array.isArray(p.frontMatter.applies_to)) appliesTo = p.frontMatter.applies_to as string[];

  const policyName = entryParsed ? nameOf(entryParsed) : '(missing)';
  const merged: Omit<MergedPolicy, 'digest'> = {
    policy: policyName,
    spec,
    file: entryParsed?.file ?? display(resolve(cwd, entry)),
    chain: chain.map((p) => p.file),
    ...(appliesTo ? { appliesTo } : {}),
    ...(def ? { default: def } : {}),
    rules,
    layers,
    tests,
    sections,
    ...(gtm ? { gtm } : {}),
    ...(packs.length ? { packs } : {}),
    diagnostics: sortDiagnostics(diagnostics),
  };
  return { ...merged, digest: digestOf(merged) };
}

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Merge the `gtm` sections of a chain (spec 0.2). Folder file rules come first, deepest file
 * first, then the org file's; validateParsed has already held a folder file to the actions that
 * do less. A list name is defined once in the chain, so a folder file cannot change what an org
 * rule reads. Tests come from the entry file. A section with a shape problem is left out; its
 * problems are already reported.
 */
function mergeGtm(chain: ParsedPolicy[], nameOf: (p: ParsedPolicy) => string, diagnostics: Diagnostic[]): MergedGtm | undefined {
  if (!chain.some((p) => p.frontMatter.gtm !== undefined)) return undefined;
  const lists: Record<string, string[]> = {};
  const listFile = new Map<string, string>();
  const ruleFile = new Map<string, string>();
  const layers: Array<Array<Omit<MergedGtmRule, 'fingerprint'> & { at: Loc }>> = [];
  let tests: GtmTest[] = [];
  chain.forEach((p, depth) => {
    const g = p.frontMatter.gtm;
    const layer: Array<Omit<MergedGtmRule, 'fingerprint'> & { at: Loc }> = [];
    layers.push(layer);
    if (g === undefined || checkGtm(g, { overlay: depth > 0 }).length) return;
    const at = p.frontMatterKeyLocs['gtm'] ?? { file: p.file, line: 1, column: 1 };
    const sec = g as { lists?: Record<string, string[]>; rules?: GtmRule[]; tests?: GtmTest[] };
    for (const [name, values] of Object.entries(sec.lists ?? {})) {
      const prior = listFile.get(name);
      if (prior) {
        diagnostics.push({ ...at, severity: 'error', code: 'gtm/list-redefined', message: `gtm list "${name}" is already defined in ${prior}; a list is defined once in a chain, so a folder file cannot change what an org rule reads. Use a new name` });
        continue;
      }
      listFile.set(name, p.file);
      lists[name] = [...values];
    }
    for (const r of sec.rules ?? []) {
      const prior = ruleFile.get(r.id);
      if (prior) {
        if (prior !== p.file) diagnostics.push({ ...at, severity: 'error', code: 'gtm/duplicate-id', message: `gtm rule id "${r.id}" is already defined in ${prior}` });
        continue;
      }
      ruleFile.set(r.id, p.file);
      layer.push({ ...pickGtmRule(r), file: p.file, policy: nameOf(p), at });
    }
    if (depth === chain.length - 1) tests = (sec.tests ?? []).map((t) => ({ ...(t.name !== undefined ? { name: t.name } : {}), item: t.item, expect: t.expect }));
  });
  const rules: MergedGtmRule[] = [];
  for (const layer of [...layers].reverse()) {
    for (const { at, ...r } of layer) {
      for (const name of listsRead(r.match.when)) {
        if (name !== '*' && !(name in lists)) diagnostics.push({ ...at, severity: 'error', code: 'gtm/unknown-list', message: `gtm rule "${r.id}" reads lists.${name}, and no file in the chain defines it` });
      }
      rules.push({ ...r, fingerprint: gtmFingerprint(r, lists) });
    }
  }
  const last = chain[chain.length - 1];
  for (const t of tests) {
    if (t.expect !== 'model' && !ruleFile.has(t.expect)) {
      diagnostics.push({ ...(last?.frontMatterKeyLocs['gtm'] ?? { file: last?.file ?? 'POLICY.md', line: 1, column: 1 }), severity: 'error', code: 'gtm/test-expect', message: `a gtm test expects rule "${t.expect}", and there is no gtm rule with that id` });
    }
  }
  return { schema: GTM_SCHEMA, lists, rules, tests };
}

/** The part of the gtm section the digest covers: what the router acts on. */
export function canonicalGtm(g: MergedGtm) {
  return { schema: g.schema, lists: g.lists, rules: g.rules.map((r) => pickGtmRule(r)) };
}

/** The hub's values for a rule that leaves these out. */
const DEFAULT_WAIT = '24h';
const DEFAULT_APPROVERS = ['role:owner', 'role:admin', 'role:approver'];

/** True when a pattern matches every key another one does. It reads only what it can prove. */
function covers(rule: string, pattern: string): boolean {
  if (!pattern.includes('*')) return matchAction(rule, pattern);
  return rule === '*' || (rule.endsWith('.*') && pattern.startsWith(rule.slice(0, -1)));
}

/**
 * Why a folder file's require_approval rule asks less than a rule above it for some of the same
 * actions, or undefined (spec 0.2). On a tie the folder rule's route is the one used, so it must
 * ask the same people, as often, with no more time, and escalate to no one else. In each file
 * above, the rules that count are those that overlap it, up to the first with no `when` that
 * covers it, and then the org default. The hub checks an overlay the same way.
 */
function routeLoosening(rule: MergedRule, above: MergedPolicy['layers'], def: MergedPolicy['default']): { over: string; why: string } | undefined {
  type Route = Pick<Rule, 'effect' | 'approvers' | 'required_approvals' | 'timeout' | 'escalate' | 'on_expire'>;
  const people = (r: Route) => r.approvers ?? DEFAULT_APPROVERS;
  const everyone = (r: Route) => [...people(r), ...(r.escalate ?? []).flatMap((e) => e.to)];
  const wait = (r: Route) => durationSeconds(r.timeout ?? DEFAULT_WAIT);
  const extra = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
  const why = (up: Route): string | undefined => {
    const who = extra(people(rule), people(up));
    if (who.length) return `it names ${who.join(', ')}, and the approvers there are ${people(up).join(', ')}`;
    if ((rule.required_approvals ?? 1) < (up.required_approvals ?? 1)) return `it needs ${rule.required_approvals ?? 1} approval${(rule.required_approvals ?? 1) === 1 ? '' : 's'}, not ${up.required_approvals}`;
    const later = extra(everyone(rule), everyone(up));
    if (later.length) return `it escalates to ${later.join(', ')}, who are not asked there`;
    if (up.on_expire === 'deny' && rule.on_expire !== 'deny') return 'it does not deny when the time runs out';
    if (wait(rule) > wait(up)) return `it waits ${rule.timeout ?? DEFAULT_WAIT}, longer than ${up.timeout ?? DEFAULT_WAIT}`;
    return undefined;
  };
  for (const [i, layer] of above.entries()) {
    let settled = false;
    for (const up of layer.rules) {
      if (!patternsOverlap(canonicalAction(up.match.action), canonicalAction(rule.match.action))) continue;
      const w = up.effect === 'require_approval' ? why(up) : undefined;
      if (w) return { over: `rule "${up.id}" in ${up.file}`, why: w };
      settled = !up.match.when && covers(up.match.action, rule.match.action);
      if (settled) break;
    }
    if (i === 0 && !settled && def?.effect === 'require_approval') {
      const w = why(def);
      if (w) return { over: `the default in ${def.file}`, why: w };
    }
  }
  return undefined;
}

function pickRule(b: Rule): Rule {
  const out: Rule = { id: b.id, match: { action: b.match.action }, effect: b.effect };
  if (typeof b.match.when === 'string' && b.match.when.trim() !== '') out.match.when = b.match.when;
  for (const k of ['approvers', 'required_approvals', 'timeout', 'escalate', 'on_expire', 'risk', 'note'] as const) {
    if (b[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = b[k];
  }
  return out;
}

/** The part of a merged policy that the digest covers: everything an agent acts on. */
export function canonicalPolicy(p: Omit<MergedPolicy, 'digest'>) {
  return {
    spec: p.spec,
    policy: p.policy,
    default: p.default ? defaultOnly(p.default) : null,
    rules: p.rules.map((r) => ({ ...stripMeta(r), section: r.section.heading })),
    sections: p.sections.map((s) => ({ heading: s.heading, level: s.level, prose: s.prose })),
    ...(p.gtm ? { gtm: canonicalGtm(p.gtm) } : {}),
  };
}

function stripMeta(r: Rule): Rule {
  return pickRule(r);
}

export function digestOf(p: Omit<MergedPolicy, 'digest'>): string {
  const json = stableStringify(canonicalPolicy(p));
  return 'sha256:' + createHash('sha256').update(json).digest('hex');
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify((v as Record<string, unknown>)[k])).join(',') + '}';
}

export function sortDiagnostics(d: Diagnostic[]): Diagnostic[] {
  return [...d].sort((a, b) => (a.file === b.file ? a.line - b.line || a.column - b.column : 0));
}

export function hasErrors(p: { diagnostics: Diagnostic[] }): boolean {
  return p.diagnostics.some((d) => d.severity === 'error');
}

function defaultOnly(r: Rule): Omit<Rule, 'id' | 'match'> {
  const { id: _id, match: _match, ...rest } = pickRule(r);
  return rest;
}
