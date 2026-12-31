import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { guardLayout } from '../plan/page/guard.js';
import { LAYOUT_PATH, readLayout, writeLayoutIfMissing } from '../plan/page/layout.js';
import { refreshHtml } from '../plan/page/refresh.js';
import { buildData, pageOf } from '../plan/page/model.js';
import { readPlan } from '../plan/tasks.js';
import { loadValue, writeProposals } from '../work/value.js';
import { restoreFiles, verifyHtml } from '../plan/page/verify.js';
import type { CommandOptions } from './shared.js';

export interface PlanOptions extends CommandOptions {
  sub: 'page' | 'verify' | 'restore' | 'layout' | 'value' | 'ids' | 'merge';
  /** merge: the last common copy. ids and merge: write the result. */
  base?: string;
  write?: boolean;
  json?: boolean;
  /** page: where to write. Default openspec/master-plan.html. */
  out?: string;
  /** page: draw this file again with the installed renderer, from the file alone. */
  from?: string;
  /** layout: the flags of the layout actions. */
  layout?: import('./plan-layout.js').LayoutFlags;
  /** verify and restore: the file and, for restore, the folder. */
  args?: string[];
}

export const PAGE_PATH = 'openspec/master-plan.html';
/** Every page this command writes carries this tag, so it never replaces a file it did not write. */
export const PAGE_MARK = '<meta name="generator" content="policyascode plan page">';

/** Where the plan lives: the folder itself when it holds openspec/changes, else the git root above it. */
export function planRoot(cwd: string): string {
  return existsSync(join(cwd, 'openspec', 'changes')) ? cwd : (gitRoot(cwd) ?? cwd);
}

/** Writes `text` to `rel` under `root` unless it is already that. Returns 'wrote', 'unchanged' or null on refusal. */
export function savePage(root: string, rel: string, text: string, io: CommandOptions['io']): 'wrote' | 'unchanged' | null {
  const path = join(root, rel);
  if (existsSync(path)) {
    if (lstatSync(path).isSymbolicLink()) { io.err(`error: ${rel} is a link; not writing through it`); return null; }
    const have = readFileSync(path, 'utf8');
    if (!have.includes(PAGE_MARK)) { io.err(`error: ${rel} exists and was not written by policyascode plan page; not replacing it`); return null; }
    if (have === text) return 'unchanged';
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return 'wrote';
}

/**
 * policyascode plan page: write master-plan.html from openspec/changes/*\/tasks.md. Offline: it reads files, runs `git log`
 * and sends nothing. A second run on the same inputs writes nothing.
 */
export async function planCommand(opts: PlanOptions): Promise<number> {
  const io = opts.io;
  if (opts.sub === 'verify' || opts.sub === 'restore') return verifyOrRestore(opts);
  if (opts.sub === 'layout') return (await import('./plan-layout.js')).layoutCommand(opts);
  if (opts.sub === 'ids' || opts.sub === 'merge') {
    const m = await import('./plan-merge.js');
    const o = { ...opts, sub: opts.sub, args: opts.args ?? [] };
    return opts.sub === 'ids' ? m.planIds(o) : m.planMerge(o);
  }
  if (opts.from !== undefined) return refreshFile(opts);
  const root = planRoot(opts.cwd);
  if (opts.sub === 'value') return valueProposals(opts, root);
  if (readPlan(root).length === 0) {
    io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing".');
    return 1;
  }
  const wroteLayout = writeLayoutIfMissing(root);
  const lay = readLayout(root);
  if (lay.errors.length) {
    for (const e of lay.errors) io.err(`error: ${LAYOUT_PATH}: ${e}`);
    return 1;
  }
  if (wroteLayout) io.out(`wrote ${LAYOUT_PATH}: the default layout. Edit it to reorder, hide or retitle panels, change the look or add notes.`);
  const data = buildData(root, lay.layout);
  const refused = guardLayout(lay.layout, data);
  if (refused.length) {
    for (const e of refused) io.err(`error: ${LAYOUT_PATH}: ${e}`);
    return 1;
  }
  const rel = opts.out ?? PAGE_PATH;
  const r = savePage(root, rel, pageOf(data), io);
  if (!r) return 1;
  io.out(r === 'wrote' ? `wrote ${rel}` : `${rel} is already current`);
  io.out('Open it from disk in a browser. It makes no request.');
  return 0;
}

/** The file a verify or restore reads, and the verdict on it. Prints the reasons when it fails. */
function check(opts: PlanOptions, file: string | undefined) {
  const io = opts.io;
  if (!file) { io.err(`error: name the master plan file: policyascode plan ${opts.sub} <file>${opts.sub === 'restore' ? ' <folder>' : ''}`); return null; }
  const path = resolve(opts.cwd, file);
  if (!existsSync(path)) { io.err(`error: ${file} does not exist`); return null; }
  const v = verifyHtml(readFileSync(path, 'utf8'));
  for (const n of v.notes) io.out(`note: ${n}`);
  if (!v.ok || !v.data) { for (const p of v.problems) io.err(`error: ${file}: ${p}`); return null; }
  return v.data;
}

/** plan verify <file> checks the hash and the page. plan restore <file> <folder> rebuilds the source files from a file that verifies. */
function verifyOrRestore(opts: PlanOptions): number {
  const io = opts.io;
  const [file, folder] = opts.args ?? [];
  if (opts.sub === 'verify' && opts.args && opts.args.length > 1) { io.err(`error: unexpected argument "${opts.args[1]}"`); return 1; }
  if (opts.sub === 'restore' && (!folder || (opts.args?.length ?? 0) > 2)) { io.err('error: name the file and the folder: policyascode plan restore <file> <folder>'); return 1; }
  const d = check(opts, file);
  if (!d) return 1;
  const n = Object.keys(d.files).length;
  if (opts.sub === 'verify') {
    io.out(`ok: ${file} is intact. Snapshot ${d.snapshot}, content hash ${d.hash}, ${d.tasks.length} tasks, ${n} source files${d.commit ? `, built from commit ${d.commit.sha}` : ''}.`);
    return 0;
  }
  try {
    const r = restoreFiles(d, resolve(opts.cwd, folder as string));
    io.out(`restored ${r.written.length} file(s) into ${folder}${r.unchanged.length ? ` (${r.unchanged.length} already identical)` : ''} from snapshot ${d.snapshot}.`);
    if (d.omitted.length) io.out(`${d.omitted.length} file(s) were too large or not text and are not in the record: ${d.omitted.map((o) => o.path).slice(0, 5).join(', ')}`);
    return 0;
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    return 1;
  }
}

/**
 * plan page --from <file>: draws a master plan file again with the installed renderer, from the data and the layout saved in the
 * file. It reads no repo and no git history. The file is rewritten in place, or written to --out.
 */
function refreshFile(opts: PlanOptions): number {
  const io = opts.io;
  const from = resolve(opts.cwd, opts.from as string);
  if (!existsSync(from)) { io.err(`error: ${opts.from} does not exist`); return 1; }
  const r = refreshHtml(readFileSync(from, 'utf8'));
  if (!r.html) { for (const p of r.problems) io.err(`error: ${opts.from}: ${p}`); return 1; }
  for (const n of r.notes) io.out(`note: ${n}`);
  const to = resolve(opts.cwd, opts.out ?? (opts.from as string));
  const saved = savePage(dirname(to), basename(to), r.html, io);
  if (!saved) return 1;
  io.out(saved === 'wrote' ? `wrote ${opts.out ?? opts.from}` : `${opts.out ?? opts.from} is already current`);
  return 0;
}

/** plan value: writes `proposals` in the value file for the outcomes open tasks name and the file does not weigh. Never changes a weight, a launch flag or a date. */
function valueProposals(opts: PlanOptions, root: string): number {
  const io = opts.io;
  const tasks = readPlan(root);
  if (tasks.length === 0) {
    io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md.');
    return 1;
  }
  const read = loadValue(root, opts.file ?? 'POLICY.md');
  for (const e of read.errors) io.err(`warning: ${e}`);
  try {
    const n = writeProposals(root, tasks, read.path);
    io.out(`${n} proposal${n === 1 ? '' : 's'} in ${read.path}. Weights, launch flags and dates are yours to set; nothing in the file but the proposals was changed.`);
    return 0;
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    return 1;
  }
}
