import { CHECKS, runConformance } from '../conformance/index.js';
import { TARGETS } from '../targets/index.js';
import type { Target } from '../targets/common.js';
import { discoverTargets, importTarget } from '../targets/discover.js';
import type { CommandOptions } from './shared.js';

export interface ConformanceOptions extends CommandOptions {
  /** A module file that exports a target, for a target in development. */
  module?: string;
}

/**
 * Run the shared conformance checks against the built-in targets, the
 * policyascode-target-<name> packages in the project, and --module. Offline: the checks compile
 * fixed policies in memory.
 */
export async function conformanceCommand(opts: ConformanceOptions): Promise<number> {
  const io = opts.io;
  const list: Array<{ target: Target; from: string }> = TARGETS.map((t) => ({ target: t, from: 'built in' }));
  const found = await discoverTargets(opts.cwd, TARGETS.map((t) => t.name));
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
    const names = opts.target.split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = names.filter((n) => !list.some((t) => t.target.name === n));
    if (unknown.length) {
      io.err(`error: no target named ${unknown.join(', ')}; found: ${list.map((t) => t.target.name).join(', ')}`);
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
  if (!found.targets.length && !opts.module) io.out('Target packages are found by name: policyascode-target-<name> in node_modules.');
  return failed ? 1 : 0;
}
