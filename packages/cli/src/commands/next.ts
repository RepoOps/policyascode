import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { headCommit, pace, readHistory } from '../plan/history.js';
import { priority, type Ranked } from '../plan/rank.js';
import { NEXT_MARKER, renderNextJson, renderNextMd, type NextModel } from '../plan/render.js';
import { readPlan } from '../plan/tasks.js';
import { nextUp } from '../ui/screens.js';
import { loadValue } from '../work/value.js';
import type { CommandOptions } from './shared.js';

export interface NextOptions extends CommandOptions {
  json?: boolean;
  /** Save openspec/NEXT.md and openspec/next.json. */
  write?: boolean;
  /** Show only what a person can do, or only what an agent can start. */
  view?: 'owner' | 'agent';
  /** How many to show in each list. Default 10. */
  top?: number;
}

export const NEXT_MD_PATH = 'openspec/NEXT.md';
export const NEXT_JSON_PATH = 'openspec/next.json';

const line = (r: Ranked, i?: number) =>
  `  ${i === undefined ? '-' : `${String(i).padStart(2)}.`} ${r.ref}${r.launch ? ' (launch)' : ''}${r.repo ? ` [${r.repo}]` : ''}  ${r.text}${r.frees ? `  Frees ${r.frees}: ${r.freesRefs.join(', ')}${r.frees > r.freesRefs.length ? ' and more' : ''}` : ''}`;

/** Saves one generated file inside the plan root. Never writes through a link, and never replaces a file this command did not write. */
function save(root: string, rel: string, text: string, marker: boolean, io: CommandOptions['io']): boolean {
  const path = join(root, rel);
  if (existsSync(path)) {
    if (lstatSync(path).isSymbolicLink()) { io.err(`error: ${rel} is a link; not writing through it`); return false; }
    const have = readFileSync(path, 'utf8');
    const ours = marker ? have.startsWith(NEXT_MARKER) : /"schema":\s*"policyascode-next\/v1"/.test(have);
    if (!ours) { io.err(`error: ${rel} exists and was not written by policyascode next; not replacing it`); return false; }
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/**
 * Read the plan in openspec/changes and say what is done and what to start first to clear the open list fastest. Reads files
 * and runs `git log` on this machine; sends nothing. With --write it saves openspec/NEXT.md and openspec/next.json, which an AI
 * coding assistant can read instead of every task file.
 */
export async function nextCommand(opts: NextOptions): Promise<number> {
  const io = opts.io;
  /** Prints each argument as its own line. */
  const out = (...lines: string[]) => lines.forEach((l) => io.out(l));
  const top = opts.top ?? 10;
  if (!Number.isFinite(top) || top < 1) {
    io.err('error: --top must be a number above 0');
    return 1;
  }
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const tasks = readPlan(root);
  const vr = loadValue(root, opts.file ?? 'POLICY.md');
  if (tasks.length === 0) {
    io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing".');
    return 1;
  }
  const history = readHistory(root);
  const model: NextModel = { tasks, priority: priority(tasks, { top, ...(vr.present ? { value: vr.value } : {}) }), history, pace: history ? pace(history) : null, commit: headCommit(root) };

  if (opts.write) {
    const ok = save(root, NEXT_MD_PATH, renderNextMd(model), true, io) && save(root, NEXT_JSON_PATH, renderNextJson(model), false, io);
    if (!ok) return 1;
    out(`wrote ${NEXT_MD_PATH} and ${NEXT_JSON_PATH}`);
    out('Point an AI coding assistant at openspec/NEXT.md: it says what is done and what to start next.');
    return 0;
  }
  if (opts.json) {
    out(renderNextJson(model).trimEnd());
    return 0;
  }

  const p = model.priority;
  if (io.screen) {
    io.screen.print(nextUp([...p.personFrees, ...p.personLaunch], p.startNext, p.open, p.done, opts.view));
    return 0;
  }
  out(`${p.done} of ${p.total} tasks are done; ${p.open} are open: ${p.ready} ready for an agent, ${p.waiting} held back by a written wait, ${p.people} for a person.`);
  if (model.pace) out(`Last ${model.pace.days} days to ${model.pace.end}: ${model.pace.finished} finished (${model.pace.finishedPerDay.toFixed(1)} a day), ${model.pace.added} added (${model.pace.addedPerDay.toFixed(1)} a day).`);
  else out('No git history here (a shallow clone or no git), so there is no pace.');
  if (opts.view !== 'agent') {
    out('', 'For a person, the ones that free the most others first:');
    if (p.personFrees.length) p.personFrees.forEach((r) => out(line(r)));
    else out('  none free another by a written dependency');
    if (p.personLaunch.length) { out('', 'On the launch list, for a person:'); p.personLaunch.forEach((r) => out(line(r))); }
    if (p.sittings.length) { out('', 'Biggest sittings:'); p.sittings.forEach((s) => out(`  ${String(s.count).padStart(4)} ${s.kind} tasks in ${s.where}${s.launch ? ` (${s.launch} launch)` : ''}${s.frees ? `, freeing ${s.frees} more` : ''}`)); }
  }
  if (opts.view !== 'owner') {
    out('', 'For an agent to start now:');
    if (p.startNext.length) p.startNext.slice(0, top).forEach((r, i) => out(line(r, i + 1)));
    else out('  none are ready');
  }
  out('', 'Only dependencies written in the task text are counted, so this undercounts what a task frees.');
  out('Run "policyascode next --write" to save openspec/NEXT.md and next.json for an AI coding assistant to read.');
  return 0;
}
