import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { discoverTargets } from '../targets/discover.js';
import { ConfigError, findConfig, generatedFrom, isConfigFile, loadConfigFile, renderConfig } from '../config/index.js';
import { loadPolicy, hasErrors } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { DEFAULT_TARGETS, TARGETS, TargetError, getTarget, normPath, type OutputFile, type Target, type TargetContext } from '../targets/index.js';
import type { MergedPolicy } from '../types.js';

export const POLICY_FILE = 'POLICY.md';

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

export const consoleIo: Io = {
  out: (l) => process.stdout.write(l + '\n'),
  err: (l) => process.stderr.write(l + '\n'),
};

export interface CommandOptions {
  cwd: string;
  file?: string;
  target?: string;
  exitCode?: boolean;
  /** build and diff: the command the claude-code hook entry runs. */
  hookCommand?: string;
  /** build and diff: the command the codex or cursor hook entry runs, by target. */
  hookCommands?: { codex?: string; cursor?: string };
  /** build and diff: leave "onFailure": "block" out of the claude-code hook entry. */
  hookFailOpen?: boolean;
  /** build, diff and watch: install the experimental Cursor hooks. */
  cursorHook?: boolean;
  io: Io;
}

/** True when an executable with this name is installed on PATH. A node_modules/.bin folder that npm puts on PATH for a script does not count. */
export function onPath(name: string): boolean {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').concat(['']) : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir || /node_modules[\\/]\.bin/.test(dir)) continue;
    for (const ext of exts) {
      try {
        if (statSync(join(dir, name + ext.toLowerCase())).isFile()) return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

export function fsContext(cwd: string, opts: { hookCommand?: string; hookCommands?: { codex?: string; cursor?: string }; hookFailOpen?: boolean; cursorHook?: boolean } = {}): TargetContext {
  return {
    cwd,
    ...(opts.hookCommand !== undefined ? { hookCommand: opts.hookCommand } : {}),
    ...(opts.hookCommands ? { hookCommands: opts.hookCommands } : {}),
    ...(opts.hookFailOpen ? { hookFailOpen: true } : {}),
    ...(opts.cursorHook ? { cursorHook: true } : {}),
    onPath,
    read: (rel) => {
      const p = join(cwd, rel);
      try {
        if (!statSync(p).isFile()) return undefined;
        return readFileSync(p, 'utf8');
      } catch {
        return undefined;
      }
    },
    exists: (rel) => existsSync(join(cwd, rel)),
  };
}

/** Where the policy comes from: a POLICY.md, or a policy.config.ts that build renders to one. */
export interface PolicySource {
  /** The POLICY.md path, relative to cwd. For a config, the file build writes. */
  entry: string;
  /** The config file, relative to cwd, when the policy is written as code. */
  config?: string;
}

/**
 * --file wins. Without it, a policy.config.ts (or .mts, .js, .mjs) in cwd is the source when
 * POLICY.md is missing or was generated from it; a hand-written POLICY.md next to a config is an
 * error, because two sources would disagree.
 */
export function resolveSource(cwd: string, file?: string): PolicySource {
  if (file) {
    if (!isConfigFile(file)) return { entry: file };
    return { entry: normPath(join(dirname(file), POLICY_FILE)), config: normPath(file) };
  }
  const config = findConfig(cwd);
  if (!config) return { entry: POLICY_FILE };
  const md = join(cwd, POLICY_FILE);
  if (existsSync(md)) {
    const from = generatedFrom(readFileSync(md, 'utf8'));
    if (from === undefined) {
      throw new UsageError(`both ${POLICY_FILE} and ${config} are here, and ${POLICY_FILE} was not generated from ${config}. Keep one source: delete one, or pick with --file.`);
    }
  }
  return { entry: POLICY_FILE, config };
}

export interface LoadedPolicy extends MergedPolicy {
  /** For a config: the POLICY.md build writes next to it. */
  generated?: OutputFile;
  /** The file a person edits: POLICY.md or the config. */
  source: string;
}

/** Load the merged policy from POLICY.md or a config file. Diagnostics are returned, not printed. */
export async function loadSource(cwd: string, file?: string): Promise<LoadedPolicy> {
  const src = resolveSource(cwd, file);
  if (!src.config) return { ...loadPolicy(src.entry, { cwd }), source: src.entry };
  const cfg = await loadConfigFile(resolve(cwd, src.config));
  const text = renderConfig(cfg, basename(src.config));
  const mdAbs = resolve(cwd, src.entry);
  const policy = loadPolicy(src.entry, {
    cwd,
    readFile: (abs) => (abs.toLowerCase() === mdAbs.toLowerCase() ? text : existsSync(abs) ? readFileSync(abs, 'utf8') : undefined),
  });
  const shown = `${src.config} (as ${src.entry})`;
  const diagnostics = policy.diagnostics.map((d) => (d.file === src.entry ? { ...d, file: shown } : d));
  return { ...policy, diagnostics, generated: { path: src.entry, content: text }, source: src.config };
}

/** Load and print diagnostics. Returns undefined when there are errors. */
export async function loadOrReport(opts: CommandOptions, quietWarnings = false, extraTargets: string[] = []): Promise<LoadedPolicy | undefined> {
  let policy: LoadedPolicy;
  try {
    policy = await loadSource(opts.cwd, opts.file);
  } catch (e) {
    if (e instanceof UsageError || e instanceof ConfigError) {
      opts.io.err(`error: ${e.message}`);
      return undefined;
    }
    throw e;
  }
  for (const d of policy.diagnostics) {
    if (d.severity === 'warning' && quietWarnings) continue;
    // applies_to may name a target from a policyascode-target-<name> package.
    if (d.code === 'front-matter/unknown-target' && extraTargets.some((n) => d.message.startsWith(`unknown target "${n}"`))) continue;
    opts.io.err(formatDiagnostic(d));
  }
  if (hasErrors(policy)) {
    const n = policy.diagnostics.filter((d) => d.severity === 'error').length;
    opts.io.err(`${n} error${n === 1 ? '' : 's'}; fix ${n === 1 ? 'it' : 'them'} in ${policy.source} and run the command again.`);
    if (policy.generated) opts.io.err(`Line numbers for ${policy.source} are in the POLICY.md it renders to.`);
    return undefined;
  }
  return policy;
}

export class UsageError extends Error {}

/** --target wins, then applies_to, then the tools found in the repo, then the four tool targets. */
export function selectTargets(policy: MergedPolicy, ctx: TargetContext, flag?: string, extra: Target[] = []): Target[] {
  const names = flag
    ? flag.split(',').map((s) => s.trim()).filter(Boolean)
    : policy.appliesTo && policy.appliesTo.length
      ? policy.appliesTo
      : TARGETS.filter((t) => t.detect(ctx)).map((t) => t.name);
  const chosen = names.length ? names : DEFAULT_TARGETS;
  const out: Target[] = [];
  for (const n of chosen) {
    const t = getTarget(n) ?? extra.find((x) => x.name === n);
    if (!t) {
      if (flag) throw new UsageError(`unknown target "${n}"; known targets: ${[...TARGETS, ...extra].map((x) => x.name).join(', ')}; a target from a package needs policyascode-target-${n} in node_modules`);
      continue;
    }
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

export interface Compiled {
  target: Target;
  files: OutputFile[];
}

export function compileAll(policy: MergedPolicy, ctx: TargetContext, targets: Target[]): Compiled[] {
  return targets.map((target) => {
    try {
      return { target, files: target.compile(policy, ctx) };
    } catch (e) {
      if (e instanceof TargetError) throw new TargetError(`${target.name}: ${e.message}`);
      throw e;
    }
  });
}

/** Targets from policyascode-target-<name> packages in the project, with any load problem printed as a note. */
export async function projectTargets(opts: CommandOptions): Promise<Target[]> {
  const found = await discoverTargets(opts.cwd, TARGETS.map((t) => t.name));
  for (const p of found.problems) opts.io.err(`note: skipped target package ${p}`);
  return found.targets.map((t) => t.target);
}

export function writeOutput(cwd: string, file: OutputFile): boolean {
  const p = join(cwd, file.path);
  const before = existsSync(p) ? readFileSync(p, 'utf8') : undefined;
  if (before === file.content) return false;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, file.content, 'utf8');
  return true;
}

export function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => (r[c] ?? '').length)));
  return rows.map((r, i) => {
    const line = r.map((cell, c) => cell.padEnd(widths[c]!)).join('  ').trimEnd();
    return i === 0 ? line + '\n' + widths.map((w) => '-'.repeat(w)).join('  ') : line;
  });
}
