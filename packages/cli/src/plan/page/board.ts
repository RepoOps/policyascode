import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePolicy } from '../../parse/index.js';
import { analyze, readRoles, type RolesReport } from '../../roles/index.js';
import { computeMeasures, MEASURES } from '../../work/measures.js';
import { readRecords, RECORD_PATH, type RunRecord } from '../../work/record.js';
import { readFactory as readFactorySection, readWork } from '../../work/section.js';
import { suggest } from '../../work/suggest.js';
import type { PlanTask } from '../tasks.js';

// What the factory, roles and models panels are drawn from, read once at build time so the page carries it: the worker runs with their
// model, tokens and waits, the measures and the ways to raise output computed from them, the roles of POLICY.md, and the rows only a
// hosted account or a person holds (openspec/factory/workbench.json). Nothing here is made up; what is not there is left out.

export const WORKBENCH_SCHEMA = 'policyascode-workbench/v1';
export const WORKBENCH_PATH = 'openspec/factory/workbench.json';

const MAX_RUNS = 300;
const MAX_ROWS = 200;
const DAY = 86_400_000;

export type BoardRun = Pick<RunRecord,
  'runId' | 'taskRef' | 'repo' | 'startedAt' | 'endedAt' | 'outcome' | 'model' | 'effort' | 'tokens' | 'costUsd' | 'rankAtStart' | 'passedOver' | 'waitMs' | 'restarts' | 'context' | 'reworkRounds' | 'outcomeRef'> & {
  /** The task class the routing table saw, or ''. */
  class: string;
  pr: number | null;
};

export interface BoardData {
  /** The end of the newest run; every window on the page counts back from it, so a rebuild gives the same page. */
  asOf: string | null;
  runs: BoardRun[];
  measures: { id: string; name: string; value: number | null; n: number }[];
  suggestions: { measure: string; setting: string; from: number; to: number; bound: string; gain: number; because: string; person: boolean }[];
  roles: RolesReport | null;
  /** The rows of openspec/factory/workbench.json by list name; each row is text and numbers only. */
  workbench: Record<string, Record<string, string | number>[]>;
}

const text = (p: string): string | null => (existsSync(p) && lstatSync(p).isFile() ? readFileSync(p, 'utf8') : null);
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const row = (r: Record<string, unknown>): Record<string, string | number> => {
  const out: Record<string, string | number> = {};
  for (const [f, x] of Object.entries(r)) {
    if (typeof x === 'string') out[f] = x.slice(0, 500);
    else if (typeof x === 'number' && Number.isFinite(x)) out[f] = x;
  }
  return out;
};

/** The lists of workbench.json. A row keeps its text and number fields; anything else is left out. Pure on its text. */
export function parseWorkbench(raw: string): { lists: BoardData['workbench']; sample: boolean } {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return { lists: {}, sample: false }; }
  if (!isMap(o) || o.schema !== WORKBENCH_SCHEMA) return { lists: {}, sample: false };
  const lists: BoardData['workbench'] = {};
  for (const k of Object.keys(o).sort()) {
    const v = o[k];
    if (!Array.isArray(v)) continue;
    const rows = v.slice(0, MAX_ROWS).filter(isMap).map(row);
    if (rows.length) lists[k] = rows;
  }
  return { lists, sample: o.sample === true };
}

const slim = (r: RunRecord): BoardRun => ({
  runId: r.runId, taskRef: r.taskRef, repo: r.repo, startedAt: r.startedAt, endedAt: r.endedAt, outcome: r.outcome, model: r.model, effort: r.effort, tokens: r.tokens,
  costUsd: r.costUsd, rankAtStart: r.rankAtStart, passedOver: r.passedOver, waitMs: r.waitMs, ...(r.restarts ? { restarts: r.restarts } : {}), ...(r.context ? { context: r.context } : {}),
  reworkRounds: r.reworkRounds, outcomeRef: r.outcomeRef, class: r.route?.class ?? '', pr: r.pullRequest?.number ?? null,
});

/** Reads the board under `root`, and whether workbench.json says it is sample data. Undefined when there is nothing to hold. */
export function readBoard(root: string, tasks: readonly PlanTask[]): { board: BoardData | undefined; sample: boolean } {
  const records = readRecords(join(root, RECORD_PATH)).records.sort((a, b) => a.endedAt.localeCompare(b.endedAt) || a.runId.localeCompare(b.runId));
  const wb = parseWorkbench(text(join(root, WORKBENCH_PATH)) ?? '');
  const policy = text(join(root, 'POLICY.md'));
  let roles: RolesReport | null = null;
  let front: Record<string, unknown> | null = null;
  if (policy !== null) {
    try {
      front = parsePolicy(policy, 'POLICY.md').frontMatter as unknown as Record<string, unknown>;
      const section = readRoles(front);
      // GitHub is not asked at build time, so no permission is checked here
      roles = section ? analyze(section, null) : null;
    } catch { /* a policy that does not read gives no roles and no suggestions */ }
  }
  const asOf = records.at(-1)?.endedAt ?? null;
  const now = asOf ? Date.parse(asOf) : 0;
  const open = tasks.filter((t) => !t.done);
  const week = asOf ? computeMeasures(records, { windowDays: 7, now, plan: { open: open.length, takeable: open.filter((t) => t.kind === 'agent' && /done when/i.test(t.text)).length }, tasks }) : null;
  let suggestions: BoardData['suggestions'] = [];
  if (asOf && front) {
    try {
      suggestions = suggest({ records, work: readWork(front), factory: readFactorySection(front), now }).map((s) => ({
        measure: s.measure, setting: s.setting, from: s.change.from, to: s.change.to, bound: s.bound.min !== undefined ? `${s.bound.min} to ${s.bound.max}` : s.bound.source, gain: s.expectedGain, because: s.because, person: !!s.bound.person,
      }));
    } catch { /* a work or factory section that does not read gives no suggestion */ }
  }
  const board: BoardData = {
    asOf,
    runs: records.filter((r) => Date.parse(r.endedAt) >= now - 30 * DAY).slice(-MAX_RUNS).map(slim),
    measures: week ? week.values.map((v) => ({ ...v, name: MEASURES.find((m) => m.id === v.id)?.name ?? v.id })) : [],
    suggestions,
    roles,
    workbench: wb.lists,
  };
  const empty = !board.asOf && !roles && !Object.keys(wb.lists).length;
  return { board: empty ? undefined : board, sample: wb.sample && !empty };
}
