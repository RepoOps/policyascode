import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planMigration, unifiedDiff, type SectionRegistry } from '../migrate/index.js';
import { defaultConfirm, type Confirm } from './confirm.js';
import { POLICY_FILE, type CommandOptions } from './shared.js';

export interface MigrateOptions extends CommandOptions {
  yes?: boolean;
  confirm?: Confirm;
  /** For tests: the sections and migrations to use instead of the ones this package ships. */
  registry?: SectionRegistry;
}

/**
 * `migrate`: bring each section of POLICY.md that is behind up to the version this package reads. It shows the diff
 * first and writes only after a yes (or --yes). It changes the sections that are behind and nothing else in the file,
 * and git undoes it. Nothing is read from the network.
 */
export async function migrateCommand(opts: MigrateOptions): Promise<number> {
  const io = opts.io;
  const file = opts.file ?? POLICY_FILE;
  const path = join(opts.cwd, file);
  if (!existsSync(path)) {
    io.err(`error: ${file} not found. Run "policyascode init" to write one`);
    return 1;
  }
  const source = readFileSync(path, 'utf8');
  const plan = planMigration(source, opts.registry);
  for (const n of plan.newer) io.out(`note: the ${n.section} section is version ${n.found}, newer than this package reads (version ${n.expected}). It was left alone. Run: policyascode update`);
  for (const s of plan.stuck) io.err(`error: the ${s.section} section is version ${s.found} and this package expects version ${s.expected}, but ships no migration between them. Update it by hand`);
  if (plan.changes.length === 0) {
    if (plan.stuck.length) return 1;
    io.out('Every section is at the version this package reads. Nothing to migrate.');
    return 0;
  }
  io.out(`${file} has ${plan.changes.length} section${plan.changes.length === 1 ? '' : 's'} behind:`);
  for (const c of plan.changes) {
    io.out(`  ${c.section}: version ${c.from} to ${c.to}`);
    for (const step of c.steps) io.out(`    ${step.summary}`);
  }
  io.out('');
  io.out(unifiedDiff(plan.before, plan.after, file));
  io.out('');
  const yes = opts.yes ? true : await (opts.confirm ?? defaultConfirm)(`Write this change to ${file}?`);
  if (yes === undefined) {
    io.err(`Nothing was written. There is no terminal to ask in. To write it, run: policyascode migrate --yes`);
    return 1;
  }
  if (!yes) {
    io.out('Nothing was written.');
    return 0;
  }
  writeFileSync(path, plan.after, 'utf8');
  io.out(`wrote     ${file}`);
  io.out(`To undo it, run: git checkout -- ${file}   (or git restore ${file})`);
  io.out('Then run: policyascode test');
  return plan.stuck.length ? 1 : 0;
}
