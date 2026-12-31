import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { coerceRun, coerceSession, type RunRecord, type SessionRecord } from '../../work/record.js';
import { sessionTotals } from '../../work/session-record.js';
import { parsePolicy } from '../../parse/index.js';
import { readFactory as readFactorySection } from '../../work/section.js';
import type { FactoryData, FactoryRun, LearnerMove, PageSession, TuningEntry } from './types.js';

// The factory record a person or a worker keeps in openspec/factory/: runs.jsonl (one line per worker run), measures.json (named
// figures) and tuning.jsonl (changes a tuner suggested and whether they were kept). All three are optional. A missing record is
// an empty panel that says so; nothing is invented.
//
// runs.jsonl also holds the lines `work` writes (work/record.ts) and the session lines a person turned on (work/session-record.ts).
//
// runs.jsonl line:   {"at":"2026-12-30T10:00:00Z","worker":"w1","repo":"app","task":"wp-1 2.3","outcome":"finished","minutes":42,"costUsd":2.4}
// tuning.jsonl line (the tuner also writes step, id, moves and the measures before and after): {"at":"2026-12-30T10:00:00Z","change":"raise workers from 3 to 4","kept":true,"note":"cap not reached"}

const MAX_RUNS = 500;
const MAX_TUNING = 200;
const OUTCOMES = new Set(['finished', 'stopped', 'failed']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const text = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '');
const isTime = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

function lines(path: string): string[] {
  if (!existsSync(path) || !statSync(path).isFile()) return [];
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim());
}

/** One runs.jsonl line, or null when it is not a run. Pure. */
export function parseRun(line: string): FactoryRun | null {
  let o: unknown;
  try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  const minutes = num(r.minutes);
  const costUsd = r.costUsd === undefined ? 0 : num(r.costUsd);
  if (!isTime(r.at) || typeof r.outcome !== 'string' || !OUTCOMES.has(r.outcome) || minutes === null || costUsd === null) return null;
  return { at: new Date(r.at).toISOString(), worker: text(r.worker, 40), repo: text(r.repo, 80), task: text(r.task, 80), outcome: r.outcome as FactoryRun['outcome'], minutes, costUsd, ...(r.sample === true ? { sample: true as const } : {}) };
}

/** A line `work` wrote, as the page's run. Pure. */
function fromRecord(r: RunRecord): FactoryRun {
  return {
    at: r.endedAt,
    worker: r.adapter ?? r.vendor,
    repo: r.repo.slice(0, 80),
    task: r.taskRef.slice(0, 80),
    outcome: r.outcome === 'merged' || r.outcome === 'open' ? 'finished' : r.outcome === 'stopped-at-budget' ? 'stopped' : 'failed',
    minutes: Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60_000,
    costUsd: r.costUsd ?? 0,
    ...(r.costUsd === null ? { costUnknown: true as const } : {}),
  };
}

const pageSession = (s: SessionRecord): PageSession => ({
  at: s.endedAt,
  source: `${s.kind}, ${s.assistant}`,
  repo: s.repo.slice(0, 80),
  task: s.taskRefs.join(', ').slice(0, 120),
  result: `${s.result}${s.pullRequests.map((p) => ` #${p.number}`).join('')}`.slice(0, 120),
  minutes: s.durationMs / 60_000,
  tokens: s.tokens ? s.tokens.new + s.tokens.cached + s.tokens.cacheWritten + s.tokens.output : null,
  costUsd: s.costUsd,
});

/** The runs and the sessions of the record. A later line with the same id replaces an earlier one. */
function readLines(raw: readonly string[]): { runs: (FactoryRun | null)[]; sessions: SessionRecord[] } {
  const typed: (FactoryRun | null)[] = [];
  const recorded = new Map<string, FactoryRun>();
  const sessions = new Map<string, SessionRecord>();
  for (const line of raw) {
    let o: unknown;
    try { o = JSON.parse(line); } catch { typed.push(null); continue; }
    const s = coerceSession(o);
    if (s) { sessions.set(s.runId, s); continue; }
    const r = coerceRun(o);
    if (r) recorded.set(r.runId, fromRecord(r));
    else typed.push(parseRun(line));
  }
  return { runs: [...typed, ...recorded.values()], sessions: [...sessions.values()] };
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * learner.json (work/learner.ts) as moves of the learner: each change it applied, each it took back and each the gate refused and left
 * for a person. A model change, never a number. Anything that does not read is left out. Pure on its text.
 */
export function parseLearner(raw: string): LearnerMove[] {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return []; }
  if (!isMap(o)) return [];
  const out: LearnerMove[] = [];
  const cls = (v: unknown) => text(v, 120);
  const snap = (v: unknown): string => {
    if (!isMap(v)) return '';
    const bits: string[] = [];
    if (typeof v.mergeUnchanged === 'number') bits.push(`merge unchanged ${Math.round(v.mergeUnchanged * 100)}%`);
    if (typeof v.costPerMergedTask === 'number') bits.push(`$${v.costPerMergedTask.toFixed(2)} per merged task`);
    return bits.length ? `the model it replaced: ${bits.join(', ')}` : '';
  };
  const overrides = isMap(o.overrides) ? Object.values(o.overrides) : [];
  for (const v of overrides) {
    if (isMap(v) && isTime(v.appliedAt) && typeof v.to === 'string') out.push({ at: new Date(v.appliedAt).toISOString(), class: cls(v.class), from: text(v.from, 120), to: text(v.to, 120), step: 'applied', note: snap(v.before) });
  }
  for (const v of Array.isArray(o.reverted) ? o.reverted : []) {
    if (!isMap(v) || typeof v.to !== 'string') continue;
    if (isTime(v.appliedAt)) out.push({ at: new Date(v.appliedAt).toISOString(), class: cls(v.class), from: text(v.from, 120), to: text(v.to, 120), step: 'applied', note: snap(v.before) });
    if (isTime(v.revertedAt)) out.push({ at: new Date(v.revertedAt).toISOString(), class: cls(v.class), from: text(v.to, 120), to: text(v.from, 120), step: 'reverted', note: text(v.why) });
  }
  for (const v of Array.isArray(o.proposals) ? o.proposals : []) {
    if (isMap(v) && isTime(v.at) && typeof v.to === 'string') out.push({ at: new Date(v.at).toISOString(), class: cls(v.class), from: '', to: text(v.to, 120), step: 'proposed', note: text(v.reason) });
  }
  const order = { applied: 0, reverted: 1, proposed: 2 } as const;
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.class.localeCompare(b.class) || order[a.step] - order[b.step] || a.to.localeCompare(b.to)).slice(-MAX_TUNING);
}

export interface CostsView {
  vendors: { vendor: string; usd: number }[];
  /** True when the file says a figure was checked or came from a source other than typed. The page still shows it as typed. */
  claimsMore: boolean;
}

/**
 * openspec/costs.json as the page shows it (the shape `setup --step costs` writes: a vendors list of { vendor, usd, source, approximate }).
 * Every figure is shown as typed and approximate, whatever the file says, because nothing on this page checks a bill. Null when there is
 * no file; a file with no readable vendor gives an empty list. Pure.
 */
export function costsOf(raw: unknown): CostsView | null {
  if (raw === null || raw === undefined) return null;
  if (!isMap(raw)) return { vendors: [], claimsMore: false };
  const list = Array.isArray(raw.vendors) ? raw.vendors : [];
  const vendors: CostsView['vendors'] = [];
  let claimsMore = raw.checked === true || (typeof raw.source === 'string' && raw.source !== 'typed');
  for (const v of list.slice(0, 200)) {
    if (!isMap(v) || typeof v.vendor !== 'string' || !v.vendor.trim() || typeof v.usd !== 'number' || !Number.isFinite(v.usd) || v.usd < 0) continue;
    if (v.checked === true || (typeof v.source === 'string' && v.source !== 'typed') || v.approximate === false) claimsMore = true;
    vendors.push({ vendor: v.vendor.trim().slice(0, 40), usd: v.usd });
  }
  return { vendors, claimsMore };
}

/** True when the file at `path` is JSON whose top level says `"sample": true`. */
function sampleFile(path: string): boolean {
  if (!existsSync(path) || !statSync(path).isFile()) return false;
  try { const o: unknown = JSON.parse(readFileSync(path, 'utf8')); return isMap(o) && o.sample === true; } catch { return false; }
}

/** The tuner is on when POLICY.md has a factory section whose tuner is not off. A policy that does not read leaves it off. */
function tunerSet(root: string): boolean {
  const p = join(root, 'POLICY.md');
  if (!existsSync(p) || !statSync(p).isFile()) return false;
  try {
    const f = readFactorySection(parsePolicy(readFileSync(p, 'utf8'), 'POLICY.md').frontMatter);
    return f.present && f.tuner !== 'off';
  } catch { return false; }
}

export function parseTuning(line: string): TuningEntry | null {
  let o: unknown;
  try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  if (!isTime(r.at) || typeof r.change !== 'string' || typeof r.kept !== 'boolean') return null;
  const step = typeof r.step === 'string' && /^[a-z]{3,12}$/.test(r.step) ? r.step : '';
  return { at: new Date(r.at).toISOString(), change: text(r.change), kept: r.kept, note: text(r.note), ...(step ? { step } : {}) };
}

/** measures.json: an object of name to a string or number, or to { value, note }. Anything else is left out. Pure. */
export function parseMeasures(raw: string): Record<string, string> | null {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const out: Record<string, string> = {};
  for (const k of Object.keys(o).sort()) {
    const v = (o as Record<string, unknown>)[k];
    if (typeof v === 'string' || typeof v === 'number') out[k] = String(v).slice(0, 200);
    else if (v && typeof v === 'object' && 'value' in v) {
      const { value, note } = v as { value: unknown; note?: unknown };
      if (typeof value === 'string' || typeof value === 'number') out[k] = `${value}${typeof note === 'string' && note ? ` (${note.slice(0, 120)})` : ''}`.slice(0, 300);
    }
  }
  return out;
}

/**
 * intake.json, which `plan build` writes from the telemetry sources the user turned on: { schema, lines: [{ source, name, value, note }] }.
 * Each line shows as a measure named "name (from source)", so the dashboard says where the figure came from. Pure on its text.
 */
export function parseIntake(raw: string): Record<string, string> | null {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return null; }
  const rows = o && typeof o === 'object' ? (o as { lines?: unknown }).lines : null;
  if (!Array.isArray(rows)) return null;
  const out: Record<string, string> = {};
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r.source !== 'string' || typeof r.name !== 'string' || typeof r.value !== 'string') continue;
    out[`${r.name.slice(0, 100)} (from ${r.source.slice(0, 20)})`] = `${r.value.slice(0, 80)}${typeof r.note === 'string' && r.note ? ` (${r.note.slice(0, 100)})` : ''}`;
  }
  return Object.keys(out).length ? out : null;
}

function readIntake(path: string): Record<string, string> | null {
  return existsSync(path) && statSync(path).isFile() ? parseIntake(readFileSync(path, 'utf8')) : null;
}

/** Reads openspec/factory under `root`. Reads files only. */
export function readFactory(root: string): FactoryData {
  const dir = join(root, 'openspec', 'factory');
  const runLines = lines(join(dir, 'runs.jsonl'));
  const tuneLines = lines(join(dir, 'tuning.jsonl'));
  const { runs, sessions: all } = readLines(runLines);
  const sessions = all.sort((a, b) => a.endedAt.localeCompare(b.endedAt) || a.runId.localeCompare(b.runId));
  const tuning = tuneLines.map(parseTuning);
  const mpath = join(dir, 'measures.json');
  const typed = existsSync(mpath) && statSync(mpath).isFile() ? parseMeasures(readFileSync(mpath, 'utf8')) : null;
  const intake = readIntake(join(dir, 'intake.json'));
  const measures = typed || intake ? { ...(typed ?? {}), ...(intake ?? {}) } : null;
  const good = runs.filter((r): r is FactoryRun => r !== null).sort((a, b) => a.at.localeCompare(b.at) || a.task.localeCompare(b.task) || a.worker.localeCompare(b.worker)).slice(-MAX_RUNS);
  const tune = tuning.filter((t): t is TuningEntry => t !== null).sort((a, b) => a.at.localeCompare(b.at) || a.change.localeCompare(b.change)).slice(-MAX_TUNING);
  const lpath = join(dir, 'learner.json');
  const learner = existsSync(lpath) && statSync(lpath).isFile() ? parseLearner(readFileSync(lpath, 'utf8')) : [];
  const sample = [
    ...(good.some((r) => r.sample) ? ['openspec/factory/runs.jsonl'] : []),
    ...(sampleFile(mpath) ? ['openspec/factory/measures.json'] : []),
    ...(sampleFile(join(dir, 'intake.json')) ? ['openspec/factory/intake.json'] : []),
    ...(sampleFile(join(root, 'openspec', 'costs.json')) ? ['openspec/costs.json'] : []),
  ];
  return {
    present: runLines.length + tuneLines.length > 0 || measures !== null || learner.length > 0,
    runs: good,
    ...(sessions.length ? { sessions: sessions.slice(-MAX_RUNS).map(pageSession), sessionTotals: sessionTotals(sessions) } : {}),
    skipped: runs.filter((r) => r === null).length + tuning.filter((t) => t === null).length,
    measures: measures && Object.keys(measures).length ? measures : null,
    tuning: tune,
    learner,
    tunerOn: tune.length > 0 || learner.length > 0 || tunerSet(root),
    sample,
  };
}

export interface FactorySummary {
  windowFrom: string;
  windowTo: string;
  runs: number;
  finished: number;
  stopped: number;
  failed: number;
  workerHours: number;
  costUsd: number;
  /** Runs in the window whose cost is a reading. */
  costedRuns: number;
  finishedPerWorkerHour: number | null;
  costPerFinished: number | null;
  /** Worker minutes by outcome. */
  minutes: Record<FactoryRun['outcome'], number>;
}

/** The last `days` UTC days ending at the newest run. Pure; null when there are no runs. */
export function summarize(runs: readonly FactoryRun[], days = 7): FactorySummary | null {
  const last = runs[runs.length - 1];
  if (!last) return null;
  const windowTo = last.at.slice(0, 10);
  const windowFrom = new Date(Date.parse(`${windowTo}T00:00:00Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const inside = runs.filter((r) => r.at.slice(0, 10) >= windowFrom && r.at.slice(0, 10) <= windowTo);
  const minutes = { finished: 0, stopped: 0, failed: 0 };
  let cost = 0;
  for (const r of inside) { minutes[r.outcome] += r.minutes; cost += r.costUsd; }
  const finished = inside.filter((r) => r.outcome === 'finished').length;
  const known = inside.filter((r) => !r.costUnknown);
  const knownFinished = known.filter((r) => r.outcome === 'finished').length;
  const workerHours = (minutes.finished + minutes.stopped + minutes.failed) / 60;
  return {
    windowFrom, windowTo, runs: inside.length, finished,
    stopped: inside.filter((r) => r.outcome === 'stopped').length,
    failed: inside.filter((r) => r.outcome === 'failed').length,
    workerHours, costUsd: cost, costedRuns: known.length,
    finishedPerWorkerHour: workerHours > 0 ? finished / workerHours : null,
    costPerFinished: knownFinished > 0 ? known.reduce((a, r) => a + r.costUsd, 0) / knownFinished : null,
    minutes,
  };
}
