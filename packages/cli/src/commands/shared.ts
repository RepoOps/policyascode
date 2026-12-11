import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { loadPolicy, hasErrors } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { DEFAULT_TARGETS, TARGETS, TargetError, getTarget, type OutputFile, type Target, type TargetContext } from '../targets/index.js';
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
  /** build and diff: leave "onFailure": "block" out of the claude-code hook entry. */
  hookFailOpen?: boolean;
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

export function fsContext(cwd: string, opts: { hookCommand?: string; hookFailOpen?: boolean } = {}): TargetContext {
  return {
    cwd,
    ...(opts.hookCommand !== undefined ? { hookCommand: opts.hookCommand } : {}),
    ...(opts.hookFailOpen ? { hookFailOpen: true } : {}),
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

/** Load and print diagnostics. Returns undefined when there are errors. */
export function loadOrReport(opts: CommandOptions, quietWarnings = false): MergedPolicy | undefined {
  const policy = loadPolicy(opts.file ?? POLICY_FILE, { cwd: opts.cwd });
  for (const d of policy.diagnostics) {
    if (d.severity === 'warning' && quietWarnings) continue;
    opts.io.err(formatDiagnostic(d));
  }
  if (hasErrors(policy)) {
    const n = policy.diagnostics.filter((d) => d.severity === 'error').length;
    opts.io.err(`${n} error${n === 1 ? '' : 's'}; fix ${n === 1 ? 'it' : 'them'} in POLICY.md and run the command again.`);
    return undefined;
  }
  return policy;
}

export class UsageError extends Error {}

/** --target wins, then applies_to, then the tools found in the repo, then the four tool targets. */
export function selectTargets(policy: MergedPolicy, ctx: TargetContext, flag?: string): Target[] {
  const names = flag
    ? flag.split(',').map((s) => s.trim()).filter(Boolean)
    : policy.appliesTo && policy.appliesTo.length
      ? policy.appliesTo
      : TARGETS.filter((t) => t.detect(ctx)).map((t) => t.name);
  const chosen = names.length ? names : DEFAULT_TARGETS;
  const out: Target[] = [];
  for (const n of chosen) {
    const t = getTarget(n);
    if (!t) {
      if (flag) throw new UsageError(`unknown target "${n}"; known targets: ${TARGETS.map((x) => x.name).join(', ')}`);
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
