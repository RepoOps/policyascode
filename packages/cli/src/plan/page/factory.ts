import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryData, FactoryRun, TuningEntry } from './types.js';

// The factory record a person or a worker keeps in openspec/factory/: runs.jsonl (one line per worker run), measures.json (named
// figures) and tuning.jsonl (changes a tuner suggested and whether they were kept). All three are optional. A missing record is
// an empty panel that says so; nothing is invented.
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
  return { at: new Date(r.at).toISOString(), worker: text(r.worker, 40), repo: text(r.repo, 80), task: text(r.task, 80), outcome: r.outcome as FactoryRun['outcome'], minutes, costUsd };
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
  const runs = runLines.map(parseRun);
  const tuning = tuneLines.map(parseTuning);
  const mpath = join(dir, 'measures.json');
  const typed = existsSync(mpath) && statSync(mpath).isFile() ? parseMeasures(readFileSync(mpath, 'utf8')) : null;
  const intake = readIntake(join(dir, 'intake.json'));
  const measures = typed || intake ? { ...(typed ?? {}), ...(intake ?? {}) } : null;
  const good = runs.filter((r): r is FactoryRun => r !== null).sort((a, b) => a.at.localeCompare(b.at) || a.task.localeCompare(b.task) || a.worker.localeCompare(b.worker)).slice(-MAX_RUNS);
  const tune = tuning.filter((t): t is TuningEntry => t !== null).sort((a, b) => a.at.localeCompare(b.at) || a.change.localeCompare(b.change)).slice(-MAX_TUNING);
  return {
    present: runLines.length + tuneLines.length > 0 || measures !== null,
    runs: good,
    skipped: runs.filter((r) => r === null).length + tuning.filter((t) => t === null).length,
    measures: measures && Object.keys(measures).length ? measures : null,
    tuning: tune,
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
  const workerHours = (minutes.finished + minutes.stopped + minutes.failed) / 60;
  return {
    windowFrom, windowTo, runs: inside.length, finished,
    stopped: inside.filter((r) => r.outcome === 'stopped').length,
    failed: inside.filter((r) => r.outcome === 'failed').length,
    workerHours, costUsd: cost,
    finishedPerWorkerHour: workerHours > 0 ? finished / workerHours : null,
    costPerFinished: finished > 0 ? cost / finished : null,
    minutes,
  };
}
