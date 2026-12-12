import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import { specOf, validateParsed } from '../schema/index.js';
import type {
  Diagnostic,
  Effect,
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
  const nameOf = (p: ParsedPolicy) => (typeof p.frontMatter.policy === 'string' ? p.frontMatter.policy : p.file);

  const rules: MergedRule[] = [];
  const sections: Array<Section & { file: string }> = [];
  const ids = new Map<string, string>();
  const layers: MergedPolicy['layers'] = [];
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
    diagnostics: sortDiagnostics(diagnostics),
  };
  return { ...merged, digest: digestOf(merged) };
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
