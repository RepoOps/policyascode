import { CHECKS, runConformance } from '../conformance/index.js';
import { TARGETS } from '../targets/index.js';
import type { Target } from '../targets/common.js';
import { discoverTargets, findTargetPackages, importTarget } from '../targets/discover.js';
import type { CommandOptions } from './shared.js';

export interface ConformanceOptions extends CommandOptions {
  /** A module file that exports a target, for a target in development. */
  module?: string;
}

/**
 * Run the shared conformance checks against the built-in targets, the
 * policyascode-target-<name> packages that --target names, and --module. Importing a package
 * runs its code, so a package is imported only when --target names it; without --target the
 * packages found are listed, not checked. Offline: the checks compile fixed policies in memory.
 */
export async function conformanceCommand(opts: ConformanceOptions): Promise<number> {
  const io = opts.io;
  const list: Array<{ target: Target; from: string }> = TARGETS.map((t) => ({ target: t, from: 'built in' }));
  const names = opts.target ? opts.target.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const found = await discoverTargets(opts.cwd, TARGETS.map((t) => t.name), names);
  list.push(...found.targets);
  let failed = found.problems.length;
  for (const p of found.problems) io.err(`FAIL  ${p}`);
  if (opts.module) {
    try {
      list.push({ target: await importTarget(opts.module), from: opts.module });
    } catch (e) {
      io.err(`FAIL  ${opts.module}: ${(e as Error).message}`);
      return 1;
    }
  }
  let chosen = list;
  if (opts.target) {
    // A package that failed to load is already reported as FAIL above.
    const present = new Set(findTargetPackages(opts.cwd).map((p) => p.name));
    const unknown = names.filter((n) => !list.some((t) => t.target.name === n) && !present.has(n));
    if (unknown.length) {
      io.err(`error: no target named ${unknown.join(', ')}; found: ${list.map((t) => t.target.name).join(', ')}; a target from a package needs policyascode-target-<name> in node_modules`);
      return 1;
    }
    chosen = list.filter((t) => names.includes(t.target.name));
  } else if (opts.module) {
    chosen = list.slice(-1);
  }
  for (const { target, from } of chosen) {
    const report = runConformance(target);
    const label = `${report.target} (${from})`;
    if (report.pass) io.out(`pass  ${label}: ${report.checks.length} checks`);
    else {
      failed++;
      io.out(`FAIL  ${label}`);
      for (const c of report.checks) if (!c.pass) io.out(`      ${c.name}: ${c.message}`);
    }
  }
  io.out(`${chosen.length - (failed - found.problems.length)} of ${chosen.length} target${chosen.length === 1 ? '' : 's'} pass the ${CHECKS.length} conformance checks.`);
  const unchecked = opts.target ? [] : findTargetPackages(opts.cwd);
  if (unchecked.length) {
    io.out(`Not checked, because a target package runs code when loaded: ${unchecked.map((p) => p.package).join(', ')}. Name one with --target <name> to check it.`);
  } else if (!found.targets.length && !opts.module) {
    io.out('Target packages are found by name: policyascode-target-<name> in node_modules. Name one with --target <name> to check it.');
  }
  return failed ? 1 : 0;
}
