import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planMigration, unifiedDiff, type SectionRegistry } from '../migrate/index.js';
import { LAYOUT_PATH, layoutText, readLayout } from '../plan/page/layout.js';
import { diffText } from '../plan/page/layoutops.js';
import { migrateLayout, type LayoutMigration } from '../plan/page/changes.js';
import type { PanelDef } from '../plan/page/registry.js';
import { planRoot } from './plan.js';
import { defaultConfirm, type Confirm } from './confirm.js';
import { POLICY_FILE, type CommandOptions } from './shared.js';

export interface MigrateOptions extends CommandOptions {
  yes?: boolean;
  confirm?: Confirm;
  /** For tests: the sections and migrations to use instead of the ones this package ships. */
  registry?: SectionRegistry;
  /** The state the panels an update added get in the layout. Left out, a person is asked, and with no answer they are hidden. */
  newPanels?: 'visible' | 'hidden';
  /** For tests: the panel registry and the renderer version to carry the layout to. */
  panelRegistry?: readonly PanelDef[];
  rendererTo?: number;
}

/**
 * `migrate`: bring each section of POLICY.md that is behind up to the version this package reads, and carry the master plan
 * layout (openspec/master-plan.layout.json) forward to the renderer this package has. It shows the diff of each file first and
 * writes only after a yes (or --yes). For POLICY.md it changes the sections that are behind and nothing else. For the layout it adds
 * the panels that arrived since the file was made, at the end, marked New (hidden unless --new-panels visible, or a yes when asked),
 * renames a panel held under a former id, and never moves, hides or removes a panel. git undoes it. Nothing is read from the network.
 */
export async function migrateCommand(opts: MigrateOptions): Promise<number> {
  const io = opts.io;
  const file = opts.file ?? POLICY_FILE;
  const path = join(opts.cwd, file);
  const root = planRoot(opts.cwd);
  const layoutRead = readLayout(root);
  const hasLayout = layoutRead.source === 'file' || layoutRead.errors.length > 0;
  const hasPolicy = existsSync(path);
  if (!hasPolicy && !hasLayout) {
    io.err(`error: ${file} not found. Run "policyascode init" to write one`);
    return 1;
  }
  let failed = false;
  for (const e of layoutRead.errors) { io.err(`error: ${LAYOUT_PATH}: ${e}`); failed = true; }

  const source = hasPolicy ? readFileSync(path, 'utf8') : '';
  const plan = hasPolicy ? planMigration(source, opts.registry) : { changes: [], stuck: [], newer: [], before: '', after: '' };
  for (const n of plan.newer) io.out(`note: the ${n.section} section is version ${n.found}, newer than this package reads (version ${n.expected}). It was left alone. Run: policyascode update`);
  for (const s of plan.stuck) io.err(`error: the ${s.section} section is version ${s.found} and this package expects version ${s.expected}, but ships no migration between them. Update it by hand`);

  // the layout: new panels need a choice of shown or hidden, asked once
  let lay: LayoutMigration | null = null;
  const layoutPath = join(root, LAYOUT_PATH);
  if (layoutRead.source === 'file') {
    const probe = migrateLayout(layoutRead.layout, { ...(opts.rendererTo !== undefined ? { to: opts.rendererTo } : {}), ...(opts.panelRegistry ? { registry: opts.panelRegistry } : {}) });
    let state: 'visible' | 'hidden' = opts.newPanels ?? 'hidden';
    if (probe.added.length && opts.newPanels === undefined && !opts.yes) {
      const show = await (opts.confirm ?? defaultConfirm)(`${probe.added.length} new panel${probe.added.length === 1 ? '' : 's'} (${probe.added.join(', ')}) will be added to the end of the layout, marked New. Show ${probe.added.length === 1 ? 'it' : 'them'} on the page now? (No adds ${probe.added.length === 1 ? 'it' : 'them'} hidden.)`);
      if (show) state = 'visible';
    }
    lay = migrateLayout(layoutRead.layout, { state, ...(opts.rendererTo !== undefined ? { to: opts.rendererTo } : {}), ...(opts.panelRegistry ? { registry: opts.panelRegistry } : {}) });
    if (!lay.changed) lay = null;
  }

  if (plan.changes.length === 0 && !lay) {
    if (plan.stuck.length || failed) return 1;
    io.out(hasLayout && hasPolicy ? 'Every section and the page layout are current. Nothing to migrate.' : hasPolicy ? 'Every section is at the version this package reads. Nothing to migrate.' : 'The page layout is current. Nothing to migrate.');
    return 0;
  }
  if (plan.changes.length) {
    io.out(`${file} has ${plan.changes.length} section${plan.changes.length === 1 ? '' : 's'} behind:`);
    for (const c of plan.changes) {
      io.out(`  ${c.section}: version ${c.from} to ${c.to}`);
      for (const step of c.steps) io.out(`    ${step.summary}`);
    }
    io.out('');
    io.out(unifiedDiff(plan.before, plan.after, file));
    io.out('');
  }
  const layoutAfter = lay ? layoutText(lay.layout) : '';
  if (lay) {
    io.out(`${LAYOUT_PATH} is behind: made for renderer version ${layoutRead.layout.rendererVersion}, and this package draws version ${lay.layout.rendererVersion}.`);
    if (lay.added.length) io.out(`  adds ${lay.added.length} new panel${lay.added.length === 1 ? '' : 's'} at the end, marked New${lay.layout.panels.find((p) => p.id === lay!.added[0])?.visible ? ', shown' : ', hidden'}: ${lay.added.join(', ')}`);
    for (const r of lay.renamed) io.out(`  renames ${r.from} to ${r.to}, in the same place`);
    io.out('  the order, titles, options, notes and look you set stay as they are');
    io.out('');
    io.out(diffText(readFileSync(layoutPath, 'utf8'), layoutAfter, LAYOUT_PATH));
    io.out('');
  }
  const where = [plan.changes.length ? file : '', lay ? LAYOUT_PATH : ''].filter(Boolean).join(' and ');
  const yes = opts.yes ? true : await (opts.confirm ?? defaultConfirm)(`Write this change to ${where}?`, { yes: 'Write it', no: 'Leave it', start: true });
  if (yes === undefined) {
    io.err(`Nothing was written. There is no terminal to ask in. To write it, run: policyascode migrate --yes`);
    return 1;
  }
  if (!yes) {
    io.out('Nothing was written.');
    return 0;
  }
  if (plan.changes.length) {
    writeFileSync(path, plan.after, 'utf8');
    io.out(`wrote     ${file}`);
  }
  if (lay) {
    writeFileSync(layoutPath, layoutAfter, 'utf8');
    io.out(`wrote     ${LAYOUT_PATH}`);
    if (lay.added.length) io.out('A panel marked New stays marked until you run: policyascode plan layout seen <panel>');
  }
  io.out(`To undo it, run: git checkout -- ${where.replace(' and ', ' ')}   (or git restore)`);
  if (plan.changes.length) io.out('Then run: policyascode test');
  return plan.stuck.length || failed ? 1 : 0;
}