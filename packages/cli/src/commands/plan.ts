import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parsePolicy } from '../parse/index.js';
import { readFactory as readFactorySection, sourcesOn } from '../work/section.js';
import { gitRoot } from '../hook/claude-code.js';
import { guardLayout } from '../plan/page/guard.js';
import { LAYOUT_PATH, readLayout, writeLayoutIfMissing } from '../plan/page/layout.js';
import { refreshHtml } from '../plan/page/refresh.js';
import { buildData, pageOf } from '../plan/page/model.js';
import { SHARE_GROUPS, SHARE_PATH, SHARE_WORDS, shareData, type ShareGroup } from '../plan/page/share.js';
import { readPlan } from '../plan/tasks.js';
import { readSourcesFile, SOURCES_PATH } from '../sources/store.js';
import { loadValue, writeProposals } from '../work/value.js';
import { restoreFiles, verifyHtml } from '../plan/page/verify.js';
import type { CommandOptions } from './shared.js';
import { planWritten } from '../ui/screens.js';

export interface PlanOptions extends CommandOptions {
  sub: 'page' | 'share' | 'verify' | 'restore' | 'layout' | 'value' | 'build' | 'ids' | 'merge';
  /** merge: the last common copy. ids and merge: write the result. */
  base?: string;
  write?: boolean;
  json?: boolean;
  /** share: the groups the person chose to send, of SHARE_GROUPS. */
  include?: string[];
  /** page and share: where to write. Default openspec/master-plan.html, or master-plan.shared.html. */
  out?: string;
  /** page: add a snapshot of the claims at build time, taken from what this machine can see without the network. */
  claims?: boolean;
  /** page: draw this file again with the installed renderer, from the file alone. */
  from?: string;
  /** layout: the flags of the layout actions. */
  layout?: import('./plan-layout.js').LayoutFlags;
  /** build: what to read. Nothing is read from GitHub unless a repo, an org or --github is named. */
  build?: { repos: string[]; org?: string; github: boolean; fetchers?: import('../plan/build/types.js').Fetchers; env?: Record<string, string | undefined>; today?: string };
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
  // --out may be absolute, which join would glue onto the root (C:\repo\C:\... on Windows)
  const path = resolve(root, rel);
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
  if (opts.sub === 'build') return buildCommand(opts);
  if (opts.sub === 'layout') return (await import('./plan-layout.js')).layoutCommand(opts);
  if (opts.sub === 'ids' || opts.sub === 'merge') {
    const m = await import('./plan-merge.js');
    const o = { ...opts, sub: opts.sub, args: opts.args ?? [] };
    return opts.sub === 'ids' ? m.planIds(o) : m.planMerge(o);
  }
  if (opts.from !== undefined) return refreshFile(opts);
  const root = planRoot(opts.cwd);
  if (opts.sub === 'value') return valueProposals(opts, root);
  if (readPlan(root).length === 0 && !readSourcesFile(root).sources.some((s) => s.on)) {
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
  let claims: import('../plan/page/types.js').ClaimsSnapshot | null = null;
  if (opts.claims) {
    const { claimsSnapshot } = await import('../work/claims.js');
    const { realGit } = await import('../hook/claims.js');
    const { readOrchestration } = await import('../work/orchestration.js');
    let coordinationRepo: string | null = null;
    try { coordinationRepo = readOrchestration(parsePolicy(readFileSync(join(root, 'POLICY.md'), 'utf8')).frontMatter).coordinationRepo; } catch { /* no policy, no coordination repo */ }
    claims = claimsSnapshot(root, { now: Date.now(), git: (cwd, a) => realGit(cwd, a, 8000), coordinationRepo });
    if (!lay.layout.panels.some((p) => p.id === 'working-now')) io.out(`note: ${LAYOUT_PATH} has no "working-now" panel, so the claims snapshot is in the data block but not drawn. Add it with: policyascode plan layout add working-now`);
  }
  let data = buildData(root, lay.layout, { claims });
  if (opts.sub === 'share') {
    const chosen = new Set((opts.include ?? []).filter((g): g is ShareGroup => (SHARE_GROUPS as readonly string[]).includes(g)));
    const unknown = (opts.include ?? []).filter((g) => !(SHARE_GROUPS as readonly string[]).includes(g));
    if (unknown.length) {
      io.err(`error: --include takes ${SHARE_GROUPS.join(', ')}; not "${unknown[0]}"`);
      return 1;
    }
    data = shareData(data, chosen);
    for (const g of SHARE_GROUPS) io.out(`${chosen.has(g) ? 'goes    ' : 'left out'}  ${g}: ${SHARE_WORDS[g]}`);
  }
  const refused = guardLayout(data.layout, data);
  if (refused.length) {
    for (const e of refused) io.err(`error: ${LAYOUT_PATH}: ${e}`);
    return 1;
  }
  const rel = opts.out ?? (opts.sub === 'share' ? SHARE_PATH : PAGE_PATH);
  const r = savePage(root, rel, pageOf(data), io);
  if (!r) return 1;
  if (io.screen && opts.sub !== 'share') {
    const all = readPlan(root);
    const done = all.filter((t) => t.done).length;
    io.screen.print(planWritten(rel, all.length - done, done, r === 'wrote'));
    return 0;
  }
  io.out(r === 'wrote' ? `wrote ${rel}` : `${rel} is already current`);
  io.out(opts.sub === 'share'
    ? 'Nothing was sent. Open the file, read it, then send it yourself. A task or change with (private) in it is what the private group holds.'
    : 'Open it from disk in a browser. It makes no request.');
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

/** owner/name of the origin remote of the clone at `root`, or null. */
export function originRepo(root: string): string | null {
  const r = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  const m = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(r.stdout);
  return m?.[1] ?? null;
}

/**
 * plan build: writes the proposals the repo's own files, its GitHub issues and pull requests and the telemetry sources turned on in
 * POLICY.md add up to. The files are read here; GitHub is read through gh only for the repos named; a telemetry source is read only
 * when the factory section lists it. Nothing it writes is accepted work, and no existing task line is touched.
 */
async function buildCommand(opts: PlanOptions): Promise<number> {
  const io = opts.io;
  const b = opts.build ?? { repos: [], github: false };
  const root = planRoot(opts.cwd);
  const file = opts.file ?? 'POLICY.md';
  let fm: Record<string, unknown> = {};
  try {
    if (existsSync(join(root, file))) fm = parsePolicy(readFileSync(join(root, file), 'utf8'), file).frontMatter;
  } catch {
    io.err(`warning: ${file} could not be read, so no telemetry source is on`);
  }
  const sources = sourcesOn(readFactorySection(fm));
  // once the person has chosen sources, the plan comes from the accepted ones only
  if (!b.repos.length && !b.org && !b.github && existsSync(join(root, SOURCES_PATH))) {
    const { buildFromSources, buildLines } = await import('../sources/build.js');
    const { places } = await import('../sources/places.js');
    const built = await buildFromSources({ places: places(root), env: b.env ?? process.env, ...(b.fetchers ? { fetchers: b.fetchers, ...(b.fetchers.gh ? { gh: b.fetchers.gh } : {}) } : {}), ...(b.today ? { today: b.today } : {}) });
    io.out(`building from the sources that are on in ${SOURCES_PATH}`);
    for (const l of buildLines(built)) io.out(l);
    return 0;
  }
  const { buildProposals, writeBuild } = await import('../plan/build/build.js');
  const { realGh } = await import('../plan/build/gh.js');
  const fetchers = b.fetchers ?? {};
  let repos = [...b.repos];
  for (const r of repos) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) { io.err(`error: "${r}" is not owner/name`); return 1; }
  if (b.org) {
    if (!/^[\w.-]+$/.test(b.org)) { io.err(`error: "${b.org}" is not an organization name`); return 1; }
    const list = (fetchers.gh ?? realGh).orgRepos(b.org);
    if (!list) { io.err(`error: could not list the repos of ${b.org} with gh`); return 1; }
    repos.push(...list);
  }
  if (b.github) {
    const o = originRepo(root);
    if (!o) { io.err('error: --github needs a clone whose origin is on GitHub'); return 1; }
    repos.push(o);
  }
  repos = [...new Set(repos)];
  const result = await buildProposals({
    root, repos, sources, fetchers, env: b.env ?? process.env, today: b.today ?? new Date().toISOString().slice(0, 10), repoName: basename(root),
  });
  const w = writeBuild(root, result);
  for (const n of result.notes) io.out(`note: ${n}`);
  io.out(`sources on: ${sources.length ? sources.join(', ') : 'none'}${repos.length ? `; GitHub read for ${repos.join(', ')}` : '; GitHub not read'}`);
  if (w.folder) io.out(`wrote ${w.folder}/tasks.md: ${result.proposals.length} proposal${result.proposals.length === 1 ? '' : 's'}, each with its source. Review them; delete the first line of the file to accept it.`);
  else io.out('no new proposals.');
  if (result.alreadyInPlan) io.out(`${result.alreadyInPlan} already in the plan, left alone.`);
  if (w.intake !== 'none') io.out(`${w.intake === 'wrote' ? 'wrote' : 'kept'} openspec/factory/intake.json: ${result.lines.length} line${result.lines.length === 1 ? '' : 's'} for the factory dashboards.`);
  valueProposalsFromBuild(root, file, io);
  return 0;
}

/**
 * plan build also writes the value proposals (the `proposals` list of the value file) for the outcomes the plan names and the file does
 * not weigh. It never changes a weight, a launch flag or a date, and it writes no file when there is nothing to propose and no file yet.
 */
function valueProposalsFromBuild(root: string, policyFile: string, io: PlanOptions['io']): void {
  const tasks = readPlan(root);
  if (!tasks.length) return;
  const read = loadValue(root, policyFile);
  for (const e of read.errors) io.err(`warning: ${e}`);
  if (!read.present && !tasks.some((t) => !t.done && t.outcome)) return;
  try {
    const n = writeProposals(root, tasks, read.path);
    io.out(`${n} value proposal${n === 1 ? '' : 's'} in ${read.path}. Weights, launch flags and dates are yours to set.`);
  } catch (e) {
    io.err(`warning: ${(e as Error).message}`);
  }
}
