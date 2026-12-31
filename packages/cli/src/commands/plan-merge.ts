import { existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { addIds, mergePlanText, renderCard, type ConflictCard } from '../plan/merge.js';
import type { CommandOptions } from './shared.js';
import { planRoot } from './plan.js';

export interface PlanMergeOptions extends CommandOptions {
  sub: 'ids' | 'merge';
  /** merge: <ours> <theirs>, each a plan folder (one holding openspec/changes) or one tasks.md. */
  args: string[];
  /** merge: the last common copy, in the same shape. */
  base?: string;
  /** Write the result. Without it, say what would happen. */
  write?: boolean;
  json?: boolean;
}

const regular = (p: string): boolean => existsSync(p) && lstatSync(p).isFile() && !lstatSync(p).isSymbolicLink();
const read = (p: string): string => (regular(p) ? readFileSync(p, 'utf8') : '');

/** The tasks.md files under a plan folder, by change folder name. */
function changeFiles(root: string): Map<string, string> {
  const dir = join(root, 'openspec', 'changes');
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  for (const c of readdirSync(dir).sort()) {
    const f = join(dir, c, 'tasks.md');
    if (existsSync(f) && statSync(f).isFile()) out.set(c, f);
  }
  return out;
}

/** plan ids: put an id marker on every task line that has none. Shows the count; --write changes the files. */
export function planIds(opts: PlanMergeOptions): number {
  const io = opts.io;
  const root = planRoot(opts.cwd);
  const files = changeFiles(root);
  if (files.size === 0) { io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md.'); return 1; }
  const taken = new Set<string>();
  const texts = new Map<string, string>();
  for (const [c, f] of files) texts.set(c, readFileSync(f, 'utf8'));
  let total = 0;
  const next = new Map<string, string>();
  for (const [c, text] of texts) {
    const r = addIds(text, c, taken);
    total += r.added;
    if (r.added) next.set(c, r.text);
  }
  if (!total) { io.out('Every task already has an id.'); return 0; }
  if (!opts.write) {
    io.out(`${total} task${total === 1 ? '' : 's'} in ${next.size} file${next.size === 1 ? '' : 's'} have no id. To add them, run: policyascode plan ids --write`);
    io.out('An id is a marker at the end of the line, <!-- id: t-1a2b3c -->. It stays with the task when it is renumbered or moved, so two copies of the plan can be merged task by task.');
    return 0;
  }
  for (const [c, text] of next) writeFileSync(files.get(c) as string, text);
  io.out(`added ${total} id${total === 1 ? '' : 's'} to ${next.size} file${next.size === 1 ? '' : 's'}. Nothing else in them changed.`);
  return 0;
}

interface Source { kind: 'file' | 'tree'; path: string }

function source(opts: PlanMergeOptions, p: string): Source | null {
  const abs = resolve(opts.cwd, p);
  if (!existsSync(abs)) { opts.io.err(`error: ${p} does not exist`); return null; }
  return { kind: statSync(abs).isDirectory() ? 'tree' : 'file', path: abs };
}

export interface TreeMerge {
  /** The merged text for each file that changed, by the path to write it to (ours). */
  writes: { path: string; text: string }[];
  conflicts: ConflictCard[];
  files: number;
  tookTheirs: number;
  tookOurs: number;
}

/** Merges tasks.md by task over a plan folder, or over one file. Reads only. Nothing is written here. */
export function mergeTrees(base: Source, ours: Source, theirs: Source): TreeMerge {
  const pairs: { name: string; b: string; o: string; t: string; oursPath: string }[] = [];
  if (base.kind === 'file' && ours.kind === 'file' && theirs.kind === 'file') pairs.push({ name: ours.path, b: read(base.path), o: read(ours.path), t: read(theirs.path), oursPath: ours.path });
  else {
    const B = changeFiles(base.path);
    const O = changeFiles(ours.path);
    const T = changeFiles(theirs.path);
    for (const c of [...new Set([...B.keys(), ...O.keys(), ...T.keys()])].sort()) {
      pairs.push({ name: `openspec/changes/${c}/tasks.md`, b: read(B.get(c) ?? ''), o: read(O.get(c) ?? ''), t: read(T.get(c) ?? ''), oursPath: O.get(c) ?? join(ours.path, 'openspec', 'changes', c, 'tasks.md') });
    }
  }
  const out: TreeMerge = { writes: [], conflicts: [], files: pairs.length, tookTheirs: 0, tookOurs: 0 };
  for (const p of pairs) {
    const r = mergePlanText(p.b, p.o, p.t, p.name);
    out.conflicts.push(...r.conflicts);
    out.tookTheirs += r.tookTheirs.filter((k) => !k.startsWith('t:')).length;
    out.tookOurs += r.tookOurs.filter((k) => !k.startsWith('t:')).length;
    if (r.text !== null && r.text !== p.o) out.writes.push({ path: p.oursPath, text: r.text });
  }
  return out;
}

/**
 * plan merge <ours> <theirs> --base <base>: the three way merge by task of two copies of a plan. It prints what it would do; with
 * --write it writes the merged files into <ours>. A task changed on both sides is a conflict card and nothing is written, so a
 * sync that calls this stops there and no side is overwritten.
 */
export function planMerge(opts: PlanMergeOptions): number {
  const io = opts.io;
  if (opts.args.length !== 2 || !opts.base) { io.err('error: name the two copies and the last common one: policyascode plan merge <ours> <theirs> --base <base>'); return 1; }
  const b = source(opts, opts.base);
  const o = source(opts, opts.args[0] as string);
  const t = source(opts, opts.args[1] as string);
  if (!b || !o || !t) return 1;
  if (new Set([b.kind, o.kind, t.kind]).size !== 1) { io.err('error: the base, ours and theirs must all be plan folders, or all be single tasks.md files'); return 1; }
  const r = mergeTrees(b, o, t);
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-plan-merge/v1', ok: r.conflicts.length === 0, files: r.files, tookTheirs: r.tookTheirs, tookOurs: r.tookOurs, wrote: Boolean(opts.write) && r.conflicts.length === 0 ? r.writes.length : 0, conflicts: r.conflicts }, null, 2));
    return r.conflicts.length ? 1 : 0;
  }
  if (r.conflicts.length) {
    io.err(`${r.conflicts.length} task${r.conflicts.length === 1 ? '' : 's'} changed on both sides. Nothing was merged and nothing was written.`);
    for (const c of r.conflicts) io.err(`\n${renderCard(c)}`);
    io.err('\nPick one version for each task in the copy you keep, then merge again.');
    return 1;
  }
  io.out(`Merged ${r.files} file${r.files === 1 ? '' : 's'} by task: ${r.tookTheirs} task change${r.tookTheirs === 1 ? '' : 's'} taken from theirs, ${r.tookOurs} kept from ours, no conflicts.`);
  if (!r.writes.length) { io.out('Ours already holds everything. Nothing to write.'); return 0; }
  if (!opts.write) { io.out(`${r.writes.length} file${r.writes.length === 1 ? '' : 's'} would change. To write ${r.writes.length === 1 ? 'it' : 'them'} into ${opts.args[0]}, add --write.`); return 0; }
  for (const w of r.writes) { mkdirSync(dirname(w.path), { recursive: true }); writeFileSync(w.path, w.text); }
  io.out(`wrote ${r.writes.length} file${r.writes.length === 1 ? '' : 's'} into ${opts.args[0]}.`);
  return 0;
}
