import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROPOSAL_MARK } from '../tasks.js';
import { FACTORY_SOURCES, type FactorySource } from '../../work/section.js';
import { readTelemetry } from './connectors/index.js';
import { realGh } from './gh.js';
import { readFactoryFiles } from './factory-file.js';
import { readLocal } from './local.js';
import type { Env, Fetchers, GhApi, IntakeLine, Proposal } from './types.js';

// `policyascode plan build`: the proposals a repo's own files, its GitHub issues and pull requests and the telemetry the user turned on
// add up to. The result is a task list a person reviews. It is written to a folder of its own, behind a marker that keeps every other
// command from counting the lines as accepted work, and it never touches a line that is already in the plan.

export { PROPOSAL_MARK };
export const PROPOSED_DIR = 'proposed-plan';
export const INTAKE_PATH = 'openspec/factory/intake.json';
export const INTAKE_SCHEMA = 'policyascode-intake/v1';

export interface BuildInput {
  root: string;
  /** owner/name of each repo whose issues, pull requests and telemetry are read. Empty means GitHub is not read at all. */
  repos: string[];
  /** Turn on a source of the factory section. Only these are read. */
  sources: readonly FactorySource[];
  fetchers?: Fetchers;
  env?: Env;
  today: string;
  /** The repo name used for lines found in local files. */
  repoName: string;
}

export interface BuildResult {
  proposals: Proposal[];
  /** Proposals left out because the plan already has a line from the same source. */
  alreadyInPlan: number;
  lines: IntakeLine[];
  notes: string[];
}

const GROUPS: { id: Proposal['group']; title: string }[] = [
  { id: 'issues', title: 'Open issues' },
  { id: 'pulls', title: 'Open pull requests' },
  { id: 'docs', title: 'From the README and docs' },
  { id: 'decisions', title: 'From decision records' },
  { id: 'plan', title: 'From the existing plan' },
  { id: 'factory', title: 'From the factory definition' },
  { id: 'sessions', title: 'From session notes' },
  { id: 'telemetry', title: 'From telemetry' },
];

/** All text of every tasks.md already in the plan, to skip what it has. */
function existingText(root: string): string {
  const dir = join(root, 'openspec', 'changes');
  if (!existsSync(dir)) return '';
  let all = '';
  for (const c of readdirSync(dir)) {
    const f = join(dir, c, 'tasks.md');
    if (!existsSync(f) || !statSync(f).isFile()) continue;
    const t = readFileSync(f, 'utf8');
    if (!t.startsWith(PROPOSAL_MARK)) all += `\n${t}`; // a file still marked is rewritten by this build, so it does not count as the plan
  }
  return all;
}

/** Reads every input and returns the proposals. Writes nothing. A source that is off is not called. */
export async function buildProposals(input: BuildInput): Promise<BuildResult> {
  const env = input.env ?? {};
  const gh: GhApi = input.fetchers?.gh ?? realGh;
  const notes: string[] = [];
  const found: Proposal[] = [];
  const short = (r: string) => r.split('/').pop() ?? r;

  found.push(...readLocal(input.root, input.repoName).proposals);
  const factory = readFactoryFiles(input.root, input.repoName);
  found.push(...factory.proposals);
  notes.push(...factory.notes);

  for (const repo of input.repos) {
    const issues = gh.issues(repo);
    if (issues) for (const i of issues) found.push({ key: `gh issue ${repo}#${i.number}`, source: `gh issue ${repo}#${i.number}`, group: 'issues', kind: 'Agent', repo: short(repo), text: `Resolve issue #${i.number}: ${i.title.slice(0, 140)}` });
    else notes.push(`github: could not read the issues of ${repo} (gh missing, not signed in, or no such repo)`);
    const pulls = gh.pulls(repo);
    if (pulls) for (const p of pulls) found.push({ key: `gh pr ${repo}#${p.number}`, source: `gh pr ${repo}#${p.number}`, group: 'pulls', kind: 'Agent', repo: short(repo), text: `Get pull request #${p.number} landed: ${p.title.slice(0, 140)}${p.draft ? ' (draft)' : ''}` });
    else notes.push(`github: could not read the pull requests of ${repo}`);
  }

  const on = FACTORY_SOURCES.filter((s) => input.sources.includes(s));
  const { readings, notes: tnotes } = await readTelemetry(on, { root: input.root, repos: input.repos, fetchers: input.fetchers ?? {}, gh, env, today: input.today });
  notes.push(...tnotes);
  const lines: IntakeLine[] = [];
  for (const r of readings) { found.push(...r.proposals); lines.push(...r.lines); }
  if (on.some((s) => s === 'ci' || s === 'deploys') && input.repos.length === 0) notes.push('ci and deploys: name the repos with --repos, --org or --github');

  const have = existingText(input.root);
  const seen = new Set<string>();
  const proposals: Proposal[] = [];
  let alreadyInPlan = 0;
  for (const p of found) {
    if (!p.source.trim()) continue; // a line with no source is never proposed
    if (seen.has(p.key)) continue;
    seen.add(p.key);
    if (have.includes(`source: ${p.source}`)) { alreadyInPlan++; continue; }
    proposals.push(p);
  }
  return { proposals, alreadyInPlan, lines, notes };
}

/** The tasks.md text: a marker, a note on what it is, and a numbered group for each kind of source. Pure. */
export function renderProposals(proposals: readonly Proposal[]): string {
  const out = [PROPOSAL_MARK, '# Proposed plan', '', 'Written by `policyascode plan build`. Every line is a proposal from the source it names, for a person to review.', 'Accept a line by moving it into a change of your own, or accept the file by deleting the first line. Delete the lines you do not want.', ''];
  let g = 0;
  for (const grp of GROUPS) {
    const rows = proposals.filter((p) => p.group === grp.id);
    if (!rows.length) continue;
    g++;
    out.push(`## ${g}. ${grp.title}`, '');
    rows.forEach((p, i) => out.push(`- [ ] ${g}.${i + 1} ${p.kind}: ${p.repo ? `${p.repo}: ` : ''}${p.text} (source: ${p.source})`));
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

/** The intake file text, or null when there is nothing to say and no file to correct. Pure. */
export function renderIntake(lines: readonly IntakeLine[]): string {
  return `${JSON.stringify({ schema: INTAKE_SCHEMA, lines }, null, 2)}\n`;
}

export interface Written { folder: string | null; intake: 'wrote' | 'unchanged' | 'none' }

/**
 * Writes the proposals to openspec/changes/proposed-plan/tasks.md while that file still has its marker. Once a person has deleted the
 * marker the file is theirs, and the next build writes proposed-plan-2, proposed-plan-3 and so on, skipping lines the plan has.
 * The intake file is written only when a source is on or one was written before.
 */
export function writeBuild(root: string, r: BuildResult): Written {
  let folder: string | null = null;
  if (r.proposals.length) {
    const base = join(root, 'openspec', 'changes');
    let name = PROPOSED_DIR;
    for (let n = 2; existsSync(join(base, name, 'tasks.md')) && !readFileSync(join(base, name, 'tasks.md'), 'utf8').startsWith(PROPOSAL_MARK); n++) name = `${PROPOSED_DIR}-${n}`;
    const file = join(base, name, 'tasks.md');
    const text = renderProposals(r.proposals);
    mkdirSync(join(base, name), { recursive: true });
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text);
    folder = `openspec/changes/${name}`;
  }
  const ip = join(root, INTAKE_PATH);
  let intake: Written['intake'] = 'none';
  if (r.lines.length || existsSync(ip)) {
    const text = renderIntake(r.lines);
    if (existsSync(ip) && readFileSync(ip, 'utf8') === text) intake = 'unchanged';
    else { mkdirSync(join(root, 'openspec', 'factory'), { recursive: true }); writeFileSync(ip, text); intake = 'wrote'; }
  }
  return { folder, intake };
}
