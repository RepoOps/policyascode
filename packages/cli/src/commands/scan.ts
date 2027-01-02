import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { TARGETS } from '../targets/index.js';
import { scan } from '../scan/analyze.js';
import { BLOCK_END, BLOCK_START, renderSection, renderText } from '../scan/render.js';
import { renderSecurityMd, SECURITY_MD_FILE, writeSecurityMd } from '../scan/securitymd.js';
import type { ScanEnv, ScanReport, Suggestion } from '../scan/types.js';
import { scanned } from '../ui/screens.js';
import { fsContext, onPath, POLICY_FILE, type CommandOptions } from './shared.js';
import { hasPolicyFrontMatter, starterPolicy } from './init.js';

export interface ScanOptions extends CommandOptions {
  json?: boolean;
  write?: boolean;
  verbose?: boolean;
  /** Draft docs/SECURITY.md from what scan found. With write, add it only when no such file exists. POLICY.md and the inventory are left alone. */
  securityMd?: boolean;
  repoOnly?: boolean;
  roots?: string[];
  depth?: number;
  /** The approver written on each rule that asks. */
  approver?: string;
  /** Where to look. Default: this machine. */
  machine?: Partial<ScanEnv>;
}

/** Machine-wide, so it sits under the home folder and not in a repo that might be shared. */
export const INVENTORY_FILE = '.policyascode/inventory.json';

export function scanEnvFor(opts: ScanOptions): ScanEnv {
  return {
    home: homedir(),
    cwd: opts.cwd,
    platform: process.platform,
    env: process.env,
    onPath,
    ...(opts.roots?.length ? { roots: opts.roots.map((r) => resolve(opts.cwd, r)) } : {}),
    ...(opts.depth !== undefined ? { maxDepth: opts.depth } : {}),
    ...(opts.repoOnly ? { repoOnly: true } : {}),
    ...opts.machine,
  };
}

/** Ids of the rules in a policy text outside the scan block. */
function idsOutsideBlock(text: string): Set<string> {
  const without = text.replace(new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}`), '');
  return new Set([...without.matchAll(/^\s*-\s+id:\s*["']?([A-Za-z0-9_.-]+)/gm)].map((m) => m[1]!));
}

export function scanCommand(opts: ScanOptions): number {
  const env = scanEnvFor(opts);
  const report = scan(env);
  if (opts.securityMd) return securityMd(opts, report);
  if (opts.json) {
    opts.io.out(JSON.stringify(report, null, 2));
    return opts.write ? write(opts, report, env) : 0;
  }
  if (opts.io.screen && !opts.verbose) opts.io.screen.print(scanned(report));
  else for (const line of renderText(report, { verbose: opts.verbose === true })) opts.io.out(line);
  if (!opts.write) return 0;
  opts.io.out('');
  return write(opts, report, env);
}

/** The draft of docs/SECURITY.md. Printed, or with --write added to the repo when the file is not there yet. */
function securityMd(opts: ScanOptions, report: ScanReport): number {
  const draft = renderSecurityMd(report);
  if (!opts.write) {
    for (const line of draft.replace(/\n$/, '').split('\n')) opts.io.out(line);
    return 0;
  }
  const result = writeSecurityMd(opts.cwd, draft);
  if (result.status === 'written') {
    opts.io.out(`wrote ${SECURITY_MD_FILE}: a draft, names only. Read it, fill in what you accept and what you do not defend, then commit it.`);
    return 0;
  }
  if (result.status === 'exists') {
    opts.io.out(`${SECURITY_MD_FILE} already exists, so scan left it alone. Run "policyascode scan --security-md" to print a new draft and compare.`);
    return 0;
  }
  opts.io.err(`error: ${result.reason ?? 'could not write'}`);
  return 1;
}

function write(opts: ScanOptions, report: ScanReport, env: ScanEnv): number {
  const file = opts.file ?? POLICY_FILE;
  const target = resolve(opts.cwd, file);
  const approver = opts.approver ?? 'role:approver';
  const say = (l: string) => (opts.json ? opts.io.err(l) : opts.io.out(l));
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : undefined;
  if (existing !== undefined && !hasPolicyFrontMatter(existing)) {
    opts.io.err(`error: ${file} exists but is not a policyascode file (no "policy:" front matter), so scan left it alone. Name another file with --file.`);
    return 1;
  }
  const taken = existing ? idsOutsideBlock(existing) : new Set<string>();
  const rules: Suggestion[] = report.suggestions.filter((s) => !taken.has(s.id));
  const skipped = report.suggestions.length - rules.length;

  // A new file is written as spec 0.2. An existing one keeps its version: 0.1 has no note field.
  const spec = existing === undefined ? '0.2' : (/^spec:\s*["']?([0-9]+\.[0-9]+)/m.exec(existing)?.[1] ?? '0.1');
  let next: string;
  if (existing === undefined) {
    const inRepo = TARGETS.filter((t) => t.name !== 'json' && t.detect(fsContext(opts.cwd))).map((t) => t.name);
    const detected = TARGETS.map((t) => t.name).filter((n) => inRepo.includes(n) || report.machine.tools.some((t) => t.target === n));
    next = starterPolicy(basename(resolve(opts.cwd)) || 'repo', detected, [], { section: renderSection(report, rules, approver, spec), noStarterRules: true, spec });
  } else {
    const section = renderSection(report, rules, approver, spec);
    const re = new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}`);
    next = re.test(existing) ? existing.replace(re, () => section) : `${existing.replace(/\s*$/, '')}\n\n${section}\n`;
  }

  // Check the result before it touches the disk: it must load without errors and pass its own tests.
  const policy = loadPolicy(target, { cwd: opts.cwd, readFile: (abs) => (resolve(abs) === target ? next : safeRead(abs)) });
  const problems = policy.diagnostics.filter((d) => d.severity === 'error').map((d) => formatDiagnostic(d));
  const failed = policy.tests
    .map((t) => ({ t, d: evaluate(policy, t) }))
    .filter(({ t, d }) => d.effect !== t.expect)
    .map(({ t, d }) => `${t.loc.file}:${t.loc.line}:${t.loc.column} ${t.name ?? t.action}: expected ${t.expect}, got ${d.effect} by ${d.rule}`);
  if (hasErrors(policy) || failed.length) {
    opts.io.err(`error: the rules scan would add do not pass with ${existing === undefined ? 'a new' : 'your'} ${file}, so nothing was written:`);
    for (const p of [...problems, ...failed].slice(0, 12)) opts.io.err(`  ${p}`);
    return 1;
  }
  writeFileSync(target, next, 'utf8');
  // A repo-only scan sees too little of the machine to be the inventory.
  if (!opts.repoOnly) {
    // Only the owner reads it: it names every repo and service on the machine.
    mkdirSync(join(env.home, dirname(INVENTORY_FILE)), { recursive: true, mode: 0o700 });
    writeFileSync(join(env.home, INVENTORY_FILE), JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  }
  say(`${existing === undefined ? 'wrote' : 'updated'} ${file}: ${rules.length} rule${rules.length === 1 ? '' : 's'} with tests, all passing${skipped ? `; ${skipped} already in the file` : ''}`);
  if (!opts.repoOnly) say(`wrote ~/${INVENTORY_FILE}: what scan found, names and counts only. It stays on this machine.`);
  say('next: edit the approvers, run "policyascode test", then "policyascode build"');
  return 0;
}

function safeRead(p: string): string | undefined {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
}
