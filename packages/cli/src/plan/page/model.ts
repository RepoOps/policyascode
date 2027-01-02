import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readHistory } from '../history.js';
import { readPlan } from '../tasks.js';
import { readStrategy } from '../../sources/draft.js';
import { proposeAnswers } from '../../sources/answers.js';
import { QUESTIONS, readInterview } from '../../sources/interview.js';
import { readReadFile } from '../../sources/build.js';
import { readSourcesFile, SOURCES_PATH } from '../../sources/store.js';
import { KIND_LABEL, sourceId, sourceName } from '../../sources/types.js';
import { readBoard, WORKBENCH_PATH } from './board.js';
import { readFactory } from './factory.js';
import { flowFromHistory } from './flow.js';
import { embed, seal } from './record.js';
import { readIndex, readSettings, readSources } from './source.js';
import { readLayout } from './layout.js';
import { renderPage } from './render.js';
import { DATA_SCHEMA, RENDERER_VERSION, type ChangeInfo, type ClaimsSnapshot, type Layout, type PlanData } from './types.js';
import type { PlanTask } from '../tasks.js';

/** Files the page and the command write; a change to them is not a change to the plan. */
export const GENERATED = ['openspec/master-plan.html', 'openspec/master-plan.shared.html', 'openspec/NEXT.md', 'openspec/next.json'];

const SINCE_DAYS = 29;

/** The title of a change: the first heading of its proposal or task file, else the folder name. */
function changeTitle(root: string, id: string): string {
  for (const f of ['proposal.md', 'tasks.md']) {
    const p = join(root, 'openspec', 'changes', id, f);
    if (!existsSync(p)) continue;
    const m = /^#\s+(.+)$/m.exec(readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
    if (m?.[1]) return m[1].trim().slice(0, 160);
  }
  return id;
}

export function changesOf(root: string, tasks: readonly PlanTask[]): ChangeInfo[] {
  return [...new Set(tasks.map((t) => t.change))].map((id) => ({ id, title: changeTitle(root, id) }));
}

/**
 * The newest commit that touched the plan, leaving out the files this tool writes. Committing the page therefore does not
 * change the page, and a second build changes nothing. Null when there is no git or no commit.
 */
export function planCommit(root: string): PlanData['commit'] {
  const r = spawnSync('git', ['-C', root, 'log', '-n', '1', '--format=%H%x09%cI%x09%s', '--', 'openspec', ...GENERATED.map((g) => `:(exclude)${g}`)], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  const [sha = '', at = '', ...subject] = r.stdout.trim().split('\t');
  return sha && at ? { sha: sha.slice(0, 10), at: new Date(at).toISOString(), subject: subject.join('\t').slice(0, 140) } : null;
}

/** The files that carry the rules to an assistant, or hold the factory record. Only whether each is there is read. */
const SETUP_FILES = ['POLICY.md', 'CLAUDE.md', 'AGENTS.md', '.claude/settings.json', '.codex/hooks.json', '.factory/hooks.json', '.cursor/rules/policyascode.mdc', '.github/copilot-instructions.md', 'openspec/factory/runs.jsonl'];
const setupFiles = (root: string): string[] => SETUP_FILES.filter((p) => existsSync(join(root, p)));

/** The accepted sources with what was read from each. A source that is off or removed is left out, with its figures. */
function sourceRows(root: string): PlanData['sources'] {
  if (!existsSync(join(root, SOURCES_PATH))) return undefined;
  const read = new Map(readReadFile(root).sources.map((s) => [s.id, s]));
  return readSourcesFile(root).sources.filter((s) => s.on).map((s) => {
    const r = read.get(sourceId(s));
    return { name: sourceName(s), kind: KIND_LABEL[s.kind], product: s.product, figures: r?.figures ?? [], notes: r?.notes ?? ['Not read yet. Run policyascode sources build.'], ...(r?.bills ? { bills: r.bills } : {}), ...(r?.site ? { site: r.site } : {}) };
  });
}

/** The designs and the assistant behavior of the sources that are on. A source that is off takes them with it. */
function sourceDetails(root: string): Pick<PlanData, 'designs' | 'behavior'> {
  if (!existsSync(join(root, SOURCES_PATH))) return {};
  const read = new Map(readReadFile(root).sources.map((s) => [s.id, s]));
  const on = readSourcesFile(root).sources.filter((s) => s.on);
  const designs = on.flatMap((s) => (read.get(sourceId(s))?.designs ?? []).map((d) => ({ ...d, source: sourceName(s), product: s.product })));
  const behavior = on.flatMap((s) => { const b = read.get(sourceId(s))?.behavior; return b ? [b] : []; });
  return { ...(designs.length ? { designs } : {}), ...(behavior.length ? { behavior } : {}) };
}

/** What the answers would still add to the plan, so the page can say it is not written. */
function pending(root: string, answers: Parameters<typeof proposeAnswers>[1]): Pick<PlanData, 'interviewPending'> {
  const p = proposeAnswers(root, answers);
  return p.tasks.length || p.weights.length ? { interviewPending: { tasks: p.tasks.length, weights: p.weights.length } } : {};
}

/** Everything the page is drawn from, read from `root`. Reads files and runs `git log`; sends nothing. */
export function buildData(root: string, layout: Layout = readLayout(root).layout, o: { claims?: ClaimsSnapshot | null } = {}): PlanData {
  const tasks = readPlan(root);
  const history = readHistory(root, SINCE_DAYS);
  const { files, omitted } = readSources(root);
  const sources = sourceRows(root);
  const dates: NonNullable<PlanData['dates']> = {};
  if (history) {
    for (const t of tasks) {
      const added = history.added[t.ref];
      const done = history.finished[t.ref];
      if (added || done) dates[t.ref] = { ...(added ? { added } : {}), ...(done && t.done ? { finished: done.at, sha: done.sha } : {}) };
    }
  }
  const answers = readInterview(root);
  const strategy = readStrategy(root);
  const { board, sample } = readBoard(root, tasks);
  const factory = readFactory(root);
  if (sample) factory.sample = [...factory.sample, WORKBENCH_PATH].sort();
  return {
    schema: DATA_SCHEMA,
    rendererVersion: RENDERER_VERSION,
    commit: planCommit(root),
    tasks,
    changes: changesOf(root, tasks),
    flow: history ? flowFromHistory(history) : null,
    factory,
    layout,
    files,
    omitted,
    index: readIndex(root),
    settings: readSettings(root),
    ...(o.claims ? { claims: o.claims } : {}),
    ...(Object.keys(dates).length ? { dates } : {}),
    ...(board ? { board } : {}),
    setup: { files: setupFiles(root) },
    ...(sources ? { sources } : {}),
    ...sourceDetails(root),
    ...(answers ? { interview: QUESTIONS.map((q) => ({ label: q.label, answer: answers[q.id] ?? null })) } : {}),
    ...(answers ? pending(root, answers) : {}),
    ...(strategy ? { strategy: strategy.map(({ title, lines, horizons, from }) => ({ title, lines, horizons, from })) } : {}),
  };
}

/** The finished page, with the sealed record inside it. A pure function of the files and the git history under `root`. */
export function buildPage(root: string, layout?: Layout): string {
  return pageOf(buildData(root, layout));
}

/** The page for a record: seals it and draws it with the data block inside. */
export function pageOf(data: PlanData): string {
  const sealed = seal(data);
  return renderPage(sealed, embed(sealed));
}
