import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { discoverTargets } from '../targets/discover.js';
import { ConfigError, findConfig, generatedFrom, isConfigFile, loadConfig, renderConfig } from '../config/index.js';
import { loadPolicy, hasErrors } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { DEFAULT_TARGETS, SECTION_TARGETS, TARGETS, TargetError, getTarget, normPath, type OutputFile, type Target, type TargetContext } from '../targets/index.js';
import type { MergedPolicy } from '../types.js';
import { problem } from '../ui/screens.js';
import type { Screen } from '../ui/terminal.js';

export const POLICY_FILE = 'POLICY.md';

export interface Io {
  /** A change is shown whole: an assistant has to show the person all of it before the write. */
  whole?: boolean;
  /** Set only when a person is at a terminal (ui/terminal.ts). A command that has a screen of its own draws it here in place of its lines. */
  screen?: Screen | undefined;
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
  /** Refuse targets from packages, so nothing in node_modules is imported. */
  noTargetPackages?: boolean;
  /** validate: report what the hub refuses at push as an error. */
  forPush?: boolean;
  /** validate: also print that default: auto_approve reaches critical keys. Other commands leave it out. */
  showDefault?: boolean;
  /** test: fail when a deny or approval rule is only advice on a tool applies_to names. */
  strict?: boolean;
  /** test, mcp and hook: the word a spec 0.2 policy reads as `env`. */
  envWord?: string;
  /** build and diff: the command the claude-code hook entry runs. */
  hookCommand?: string;
  /** build and diff: the command the codex, cursor or droid hook entry runs, by target. */
  hookCommands?: { codex?: string; cursor?: string; droid?: string; warp?: string };
  /** build and diff: leave "onFailure": "block" out of the claude-code hook entry. */
  hookFailOpen?: boolean;
  /** build, diff and watch: install the experimental Cursor hooks. */
  cursorHook?: boolean;
  /** build, diff and watch: write (true) or drop (false) the transcript refusal entries. */
  reportRefusals?: boolean;
  /** Never load policy.config.*: read POLICY.md or fail. */
  noConfig?: boolean;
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

/** The owner and name in a git remote address, with the code host the Open Factory Spec has a name for. */
export function repoFromRemote(url: string): { owner: string; name: string; codeForge?: string } | undefined {
  const m = /^(?:[a-z+]+:\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/|(?:[^@/\s]+@)?([^/:\s]{2,}):)([^\s]+?)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return undefined;
  const host = (m[1] ?? m[2])!.toLowerCase();
  const codeForge = host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : undefined;
  return { owner: m[3]!, name: m[4]!, ...(codeForge ? { codeForge } : {}) };
}

function originOf(cwd: string): ReturnType<typeof repoFromRemote> {
  const r = spawnSync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? repoFromRemote(r.stdout) : undefined;
}

export function fsContext(cwd: string, opts: { hookCommand?: string; hookCommands?: { codex?: string; cursor?: string; droid?: string; warp?: string }; hookFailOpen?: boolean; cursorHook?: boolean; reportRefusals?: boolean } = {}): TargetContext {
  return {
    cwd,
    ...(opts.hookCommand !== undefined ? { hookCommand: opts.hookCommand } : {}),
    ...(opts.hookCommands ? { hookCommands: opts.hookCommands } : {}),
    ...(opts.hookFailOpen ? { hookFailOpen: true } : {}),
    ...(opts.cursorHook ? { cursorHook: true } : {}),
    ...(opts.reportRefusals !== undefined ? { reportRefusals: opts.reportRefusals } : {}),
    onPath,
    origin: () => originOf(cwd),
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
  /** The config file, relative to cwd, when the policy is written as code and will be loaded. */
  config?: string;
  /** The config a generated POLICY.md names, when that file is there. It is not loaded. */
  generatedFrom?: string;
}

/**
 * A policy.config.* file is code, so it is loaded in two cases only: --file names it, or there
 * is no POLICY.md and no --file (and no --no-config). Every other run reads POLICY.md as
 * Markdown, including a POLICY.md generated from a config. A hand-written POLICY.md next to a
 * config is an error unless --file or --no-config picks POLICY.md, because two sources would
 * disagree.
 */
export function resolveSource(cwd: string, file?: string, noConfig = false): PolicySource {
  if (file) {
    if (!isConfigFile(file)) return withMarker(cwd, { entry: file });
    if (noConfig) throw new UsageError(`--no-config never loads a config, and --file names ${file}. Drop one of them.`);
    return { entry: normPath(join(dirname(file), POLICY_FILE)), config: normPath(file) };
  }
  const config = findConfig(cwd);
  if (existsSync(join(cwd, POLICY_FILE))) {
    const src = withMarker(cwd, { entry: POLICY_FILE });
    if (config && !noConfig && generatedFrom(readFileSync(join(cwd, POLICY_FILE), 'utf8')) === undefined) {
      throw new UsageError(`both ${POLICY_FILE} and ${config} are here, and ${POLICY_FILE} was not generated from ${config}. Keep one source: delete one, or pick with --file.`);
    }
    return src;
  }
  if (noConfig) {
    throw new UsageError(
      `there is no ${POLICY_FILE} here, and --no-config means ${config ?? 'a policy.config file'} is not loaded. Write one with "policyascode init", or ${config ? `build it from ${config} with "policyascode build --file ${config}"` : 'drop --no-config'}.`,
    );
  }
  return config ? { entry: POLICY_FILE, config } : { entry: POLICY_FILE };
}

/** Add generatedFrom when the POLICY.md says it came from a config that is there. */
function withMarker(cwd: string, src: PolicySource): PolicySource {
  const md = join(cwd, src.entry);
  if (!existsSync(md)) return src;
  let from: string | undefined;
  try {
    from = generatedFrom(readFileSync(md, 'utf8'));
  } catch {
    return src;
  }
  if (!from) return src;
  const config = normPath(join(dirname(src.entry), from));
  return existsSync(join(cwd, config)) ? { ...src, generatedFrom: config } : src;
}

export interface LoadedPolicy extends MergedPolicy {
  /** For a config: the POLICY.md build writes next to it. */
  generated?: OutputFile;
  /** The file a person edits: POLICY.md or the config. */
  source: string;
  /** For a config: the config and the local files it imports, absolute. */
  configFiles?: string[];
  /** The config a generated POLICY.md names, when that file is there. It was not loaded. */
  generatedFrom?: string;
}

/** Load the merged policy from POLICY.md or a config file. Diagnostics are returned, not printed. */
export async function loadSource(cwd: string, file?: string, noConfig = false, load: { forPush?: boolean } = {}): Promise<LoadedPolicy> {
  const src = resolveSource(cwd, file, noConfig);
  if (!src.config) return { ...loadPolicy(src.entry, { cwd, ...load }), source: src.entry, ...(src.generatedFrom ? { generatedFrom: src.generatedFrom } : {}) };
  const loaded = await loadConfig(resolve(cwd, src.config));
  const text = renderConfig(loaded.config, basename(src.config));
  const mdAbs = resolve(cwd, src.entry);
  const policy = loadPolicy(src.entry, {
    cwd,
    ...load,
    readFile: (abs) => (abs.toLowerCase() === mdAbs.toLowerCase() ? text : existsSync(abs) ? readFileSync(abs, 'utf8') : undefined),
  });
  const shown = `${src.config} (as ${src.entry})`;
  const diagnostics = policy.diagnostics.map((d) => (d.file === src.entry ? { ...d, file: shown } : d));
  return { ...policy, diagnostics, generated: { path: src.entry, content: text }, source: src.config, configFiles: loaded.files };
}

/**
 * Load and print diagnostics. Returns undefined when there are errors. extraTargets, given the
 * loaded policy, names the targets that packages provide, so their names in applies_to are not
 * reported as unknown.
 */
export async function loadOrReport(
  opts: CommandOptions,
  quietWarnings = false,
  extraTargets: (policy: LoadedPolicy) => Promise<string[]> = async () => [],
): Promise<LoadedPolicy | undefined> {
  let policy: LoadedPolicy;
  try {
    policy = await loadSource(opts.cwd, opts.file, opts.noConfig, opts.forPush ? { forPush: true } : {});
  } catch (e) {
    if (e instanceof UsageError || e instanceof ConfigError) {
      opts.io.err(`error: ${e.message}`);
      return undefined;
    }
    throw e;
  }
  if (policy.generatedFrom) {
    opts.io.err(`note: ${policy.source} says it was generated from ${policy.generatedFrom}. It was read as Markdown and ${policy.generatedFrom} was not run. After you change ${policy.generatedFrom}, run "policyascode build --file ${policy.generatedFrom}".`);
  }
  const extra = await extraTargets(policy);
  for (const d of policy.diagnostics) {
    if (d.severity === 'warning' && quietWarnings) continue;
    // Most coding agent files have this default, so validate says it and build does not repeat it.
    if (d.severity === 'warning' && d.code === 'critical/default' && !opts.showDefault) continue;
    // applies_to may name a target from a policyascode-target-<name> package.
    if (d.code === 'front-matter/unknown-target' && extra.some((n) => d.message.startsWith(`unknown target "${n}"`))) continue;
    if (opts.io.screen) opts.io.screen.print(problem(d));
    else opts.io.err(formatDiagnostic(d));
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
  const asked = flag ? flag.split(',').map((s) => s.trim()).filter(Boolean) : policy.appliesTo && policy.appliesTo.length ? policy.appliesTo : undefined;
  const found = [...TARGETS, ...SECTION_TARGETS].filter((t) => t.detect(ctx)).map((t) => t.name);
  // A section target found on its own still leaves the agent files to build.
  const chosen = asked ?? (found.some((n) => !SECTION_TARGETS.some((t) => t.name === n)) ? found : [...DEFAULT_TARGETS, ...found]);
  const out: Target[] = [];
  for (const n of chosen) {
    const t = getTarget(n) ?? extra.find((x) => x.name === n);
    if (!t) {
      if (flag) throw new UsageError(`unknown target "${n}"; known targets: ${[...TARGETS, ...SECTION_TARGETS, ...extra].map((x) => x.name).join(', ')}; a target from a package needs policyascode-target-${n} in node_modules`);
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
      return { target, files: target.compile(policy, { ...ctx, targets: targets.map((t) => t.name) }) };
    } catch (e) {
      if (e instanceof TargetError) throw new TargetError(`${target.name}: ${e.message}`);
      throw e;
    }
  });
}

/** The target names --target gives, or else applies_to. Only these may come from a package. */
export function namedTargets(policy: MergedPolicy, flag?: string): string[] {
  if (flag) return flag.split(',').map((s) => s.trim()).filter(Boolean);
  return policy.appliesTo ?? [];
}

/**
 * Targets from the policyascode-target-<name> packages that names asks for, with any load
 * problem printed as a note. Importing a package runs its code, so a package not named here is
 * never imported.
 */
export async function projectTargets(opts: CommandOptions, names: readonly string[]): Promise<Target[]> {
  if (opts.noTargetPackages) {
    const other = names.find((n) => ![...TARGETS, ...SECTION_TARGETS].some((t) => t.name === n));
    if (other !== undefined) throw new UsageError(`the target "${other}" is not built in, and --no-target-packages refuses targets from packages. Nothing was loaded.`);
    return [];
  }
  const found = await discoverTargets(opts.cwd, [...TARGETS, ...SECTION_TARGETS].map((t) => t.name), names);
  for (const p of found.problems) opts.io.err(`note: skipped target package ${p}`);
  return found.targets.map((t) => t.target);
}

/** loadOrReport for build, diff and watch: also loads the package targets that --target or applies_to names. */
export async function loadWithTargets(opts: CommandOptions, quietWarnings = false): Promise<{ policy: LoadedPolicy; extra: Target[] } | undefined> {
  let extra: Target[] = [];
  try {
    const policy = await loadOrReport(opts, quietWarnings, async (p) => {
      extra = await projectTargets(opts, namedTargets(p, opts.target));
      return extra.map((t) => t.name);
    });
    return policy ? { policy, extra } : undefined;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    opts.io.err(`error: ${e.message}`);
    return undefined;
  }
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
