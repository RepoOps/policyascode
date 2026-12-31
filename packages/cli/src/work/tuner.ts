import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import { computeMeasures } from './measures.js';
import { readRecords, RECORD_PATH } from './record.js';
import { checkFactory, checkWork, readFactory, readWork, reviewTunerChange, type FactorySettings, type TunerMode, type WorkSettings } from './section.js';
import { judgeChange, MIN_RUNS, suggest, type Judge, type Move, type Suggestion } from './suggest.js';

// The tuner (PromptReports wp-201 30.10). On each tick it reads the factory record and the factory section of POLICY.md, picks the
// suggestion with the largest expected gain that stays inside the bounds, and either records it (mode suggest, the default) or applies it
// (mode apply), then waits a full window, compares the measure before and after, and keeps the change or puts it back. Every step is a
// line in openspec/factory/tuning.jsonl.
//
// The tuner changes a setting only through `reviewTunerChange`, the gate in section.ts, and only when the gate says apply. It never
// reads limits.ts to decide for itself: a change the gate refuses is logged as refused and left to a person, whatever the mode.

export const TUNING_SCHEMA = 'policyascode-tuning/v1';
export const TUNING_PATH = join('openspec', 'factory', 'tuning.jsonl');

const DAY = 86_400_000;

export type TuningStep = 'suggested' | 'applied' | 'kept' | 'reverted' | 'refused';

export interface TuningLine {
  schema: typeof TUNING_SCHEMA;
  at: string;
  step: TuningStep;
  /** One id for the whole life of a change: set when it is suggested or applied, repeated on the line that ends it. */
  id: string;
  suggestion: string;
  /** In words, for the plan page. */
  change: string;
  /** True only on the line that keeps a change. */
  kept: boolean;
  note: string;
  mode: TunerMode;
  measure: string;
  moves: Move[];
  windowDays: number;
  /** When the window of an applied change ends. */
  windowEndsAt?: string;
  /** On an applied line: how the change will be judged, so a later tick needs nothing but the log. */
  judge?: Judge;
  before?: { value: number | null; n: number };
  after?: { value: number | null; n: number };
  /** On a refused line: what a person is asked to decide. */
  proposal?: { setting: string; from?: unknown; to: unknown; reason: string };
}

const describe = (moves: readonly Move[]) => moves.map((m) => `${m.setting.replace('work.', '')} from ${m.from} to ${m.to}`).join(' and ');

/** Reads the tuning log. A line that is not one of ours is left out. */
export function readTuning(file: string): TuningLine[] {
  if (!existsSync(file)) return [];
  const out: TuningLine[] = [];
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const v = JSON.parse(line) as Partial<TuningLine>;
      if (v && v.schema === TUNING_SCHEMA && typeof v.at === 'string' && typeof v.step === 'string' && typeof v.id === 'string' && Array.isArray(v.moves)) out.push(v as TuningLine);
    } catch {
      /* a bad line is skipped */
    }
  }
  return out;
}

function appendLine(file: string, line: TuningLine): void {
  mkdirSync(dirname(file), { recursive: true });
  const prefix = existsSync(file) && !readFileSync(file, 'utf8').endsWith('\n') && readFileSync(file, 'utf8').length > 0 ? '\n' : '';
  appendFileSync(file, `${prefix}${JSON.stringify(line)}\n`, 'utf8');
}

/** The change that was applied and has no line that ended it, or null. */
export function openChange(log: readonly TuningLine[]): TuningLine | null {
  const ended = new Set(log.filter((l) => l.step === 'kept' || l.step === 'reverted' || (l.step === 'refused' && l.note.startsWith('could not end'))).map((l) => l.id));
  const open = log.filter((l) => l.step === 'applied' && !ended.has(l.id));
  return open[open.length - 1] ?? null;
}

// ---- editing the one place a value lives: the work section of POLICY.md ----

const KEYS: Record<string, 'workers' | 'budget_minutes' | 'batch_size'> = { 'work.workers': 'workers', 'work.budget_minutes': 'budget_minutes', 'work.batch_size': 'batch_size' };

/**
 * Sets whole number keys of the `work` block in the front matter of a POLICY.md and changes nothing else. A missing section is added with
 * the three keys the tuner moves; a missing key is added after `schema`. Returns null when the block is written inline or cannot be read,
 * so the tuner leaves the file alone. Pure.
 */
export function setWorkValues(text: string, values: Record<'workers' | 'budget_minutes' | 'batch_size', number>, only: readonly string[]): string | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return null;
  const at = lines.findIndex((l, i) => i > 0 && i < end && /^work:/.test(l));
  if (at < 0) {
    const block = ['work:', '  schema: work/v1', ...(['workers', 'budget_minutes', 'batch_size'] as const).map((k) => `  ${k}: ${values[k]}`)];
    lines.splice(end, 0, ...block);
    return lines.join(eol);
  }
  if (!/^work:\s*(#.*)?$/.test(lines[at]!)) return null;
  let stop = at + 1;
  while (stop < end && (lines[stop]!.trim() === '' || /^\s/.test(lines[stop]!))) stop++;
  const indent = /^(\s+)\S/.exec(lines.slice(at + 1, stop).find((l) => l.trim() !== '') ?? '')?.[1] ?? '  ';
  for (const k of only as readonly ('workers' | 'budget_minutes' | 'batch_size')[]) {
    const i = lines.findIndex((l, j) => j > at && j < stop && new RegExp(`^\\s+${k}:\\s*-?\\d+\\s*(#.*)?$`).test(l));
    if (i >= 0) lines[i] = lines[i]!.replace(/(:\s*)-?\d+/, `$1${values[k]}`);
    else if (lines.slice(at + 1, stop).some((l) => new RegExp(`^\\s+${k}:`).test(l))) return null;
    else {
      const s = lines.findIndex((l, j) => j > at && j < stop && /^\s+schema:/.test(l));
      lines.splice(s >= 0 ? s + 1 : at + 1, 0, `${indent}${k}: ${values[k]}`);
      stop++;
    }
  }
  return lines.join(eol);
}

interface Loaded {
  text: string;
  work: WorkSettings;
  factory: FactorySettings;
  problems: string[];
}

function loadPolicy(path: string, name: string): Loaded {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  let fm: Record<string, unknown> = {};
  try {
    if (text) fm = parsePolicy(text, name).frontMatter;
  } catch {
    fm = {};
  }
  const problems = [...(fm.work !== undefined ? checkWork(fm.work) : []), ...(fm.factory !== undefined ? checkFactory(fm.factory, 'factory', fm.work) : [])];
  return { text, work: readWork(fm), factory: readFactory(fm), problems };
}

const current = (w: WorkSettings, setting: string): number | null => (setting === 'work.workers' ? w.workers : setting === 'work.budget_minutes' ? w.budgetMinutes : setting === 'work.batch_size' ? w.batchSize : null);

export interface TuneOptions {
  root: string;
  /** The policy file, relative to root. Default POLICY.md. */
  file?: string;
  /** Milliseconds. Left out, now. */
  now?: number;
  /** The factory record. Left out, openspec/factory/runs.jsonl under root. */
  recordFile?: string;
  /** The tuning log. Left out, openspec/factory/tuning.jsonl under root. */
  logFile?: string;
}

export interface TuneResult {
  mode: TunerMode;
  /** What this tick did, in a word: off, no-data, waiting, held, suggested, already-suggested, applied, kept, reverted, nothing, invalid. */
  status: string;
  note: string;
  /** The lines this tick appended to the tuning log. */
  lines: TuningLine[];
  /** The suggestions it weighed, largest expected gain first. */
  suggestions: Suggestion[];
}

const intOf = (m: Move) => Number.isInteger(m.to) && Number.isInteger(m.from);

/** One tick of the tuner. Idempotent: run again before the window ends and it only says it is waiting. */
export function tune(o: TuneOptions): TuneResult {
  const now = o.now ?? Date.now();
  const stamp = new Date(now).toISOString();
  const name = o.file ?? 'POLICY.md';
  const policyPath = join(o.root, name);
  const logFile = o.logFile ?? join(o.root, TUNING_PATH);
  const loaded = loadPolicy(policyPath, name);
  const mode = loaded.factory.tuner;
  const done = (status: string, note: string, lines: TuningLine[] = [], suggestions: Suggestion[] = []): TuneResult => ({ mode, status, note, lines, suggestions });
  if (loaded.problems.length) return done('invalid', `the work or factory section of ${name} is not valid, so the tuner changes nothing: ${loaded.problems[0]}`);
  if (mode === 'off') return done('off', 'the tuner is off');
  const records = readRecords(o.recordFile ?? join(o.root, RECORD_PATH)).records;
  const log = readTuning(logFile);
  const windowDays = loaded.factory.windowDays;
  const emit = (line: Omit<TuningLine, 'schema' | 'at' | 'mode' | 'windowDays'>): TuningLine => {
    const full: TuningLine = { schema: TUNING_SCHEMA, at: stamp, mode, windowDays, ...line };
    appendLine(logFile, full);
    return full;
  };

  // a change applied earlier is judged first, and nothing new starts until it is
  const open = openChange(log);
  if (open) {
    const endsAt = Date.parse(open.windowEndsAt ?? '') || Date.parse(open.at) + open.windowDays * DAY;
    if (now < endsAt) return done('waiting', `${describe(open.moves)} was applied ${open.at.slice(0, 10)}; its window ends ${new Date(endsAt).toISOString().slice(0, 10)}`);
    if (mode !== 'apply') return done('held', `${describe(open.moves)} is still applied and waits to be judged; the tuner is ${mode}, and only apply judges and puts back a change`);
    return conclude(open, endsAt);
  }

  function conclude(change: TuningLine, endsAt: number): TuneResult {
    const appliedAt = Date.parse(change.at);
    const after = computeMeasures(records.filter((r) => Date.parse(r.endedAt) > appliedAt), { windowDays: change.windowDays, now: Math.max(now, endsAt) });
    const a = after.values.find((v) => v.id === change.measure) ?? null;
    const verdict = change.judge ? judgeChange(change.judge, change.before ?? null, a) : { verdict: 'revert' as const, note: 'the judgment of this change could not be read' };
    const base = { id: change.id, suggestion: change.suggestion, measure: change.measure, moves: change.moves, change: describe(change.moves), ...(change.before ? { before: change.before } : {}), ...(a ? { after: { value: a.value, n: a.n } } : {}) };
    if (verdict.verdict === 'keep') {
      const line = emit({ ...base, step: 'kept', kept: true, note: verdict.note });
      return done('kept', `kept ${describe(change.moves)}: ${verdict.note}`, [line]);
    }
    // put it back, through the same gate, and only if a person has not changed it since
    const back = change.moves.map((m) => ({ setting: m.setting, from: m.to, to: m.from }));
    const nowValues = change.moves.map((m) => current(loaded.work, m.setting));
    if (nowValues.some((v, i) => v !== change.moves[i]!.to)) {
      const line = emit({ ...base, step: 'refused', kept: false, note: `could not end ${describe(change.moves)}: a person changed it since, so it is left alone. ${verdict.note}` });
      return done('nothing', line.note, [line]);
    }
    const reviews = back.map((m) => reviewTunerChange(m, loaded.factory));
    const refused = reviews.find((r) => r.action !== 'apply');
    if (refused) {
      const line = emit({ ...base, step: 'refused', kept: false, note: `could not end ${describe(change.moves)}: putting it back is not allowed now (${refused.reason}). A person decides it. ${verdict.note}`, ...(refused.proposal ? { proposal: refused.proposal } : {}) });
      return done('nothing', line.note, [line]);
    }
    const wrote = writeMoves(back);
    if (typeof wrote === 'string') {
      const line = emit({ ...base, step: 'refused', kept: false, note: `could not end ${describe(change.moves)}: ${wrote}. ${verdict.note}` });
      return done('nothing', line.note, [line]);
    }
    const line = emit({ ...base, step: 'reverted', kept: false, note: `${verdict.note}; put back to ${describe(back.map((m) => ({ setting: m.setting, from: m.from, to: m.to })))}` });
    return done('reverted', `put back ${describe(change.moves)}: ${verdict.note}`, [line]);
  }

  /** Writes moves into POLICY.md after checking the result reads back to the values asked for. A string is why it did not. */
  function writeMoves(moves: readonly Move[]): true | string {
    const next: Record<'workers' | 'budget_minutes' | 'batch_size', number> = { workers: loaded.work.workers, budget_minutes: loaded.work.budgetMinutes, batch_size: loaded.work.batchSize };
    for (const m of moves) {
      const k = KEYS[m.setting];
      if (!k || !intOf(m)) return `${m.setting} is not a whole number setting`;
      next[k] = m.to;
    }
    const text = setWorkValues(loaded.text, next, moves.map((m) => KEYS[m.setting]!));
    if (text === null) return `the work section of ${name} is written in a form the tuner does not edit`;
    let fm: Record<string, unknown>;
    try {
      fm = parsePolicy(text, name).frontMatter;
    } catch {
      return `${name} would not parse after the change`;
    }
    const problems = [...checkWork(fm.work), ...(fm.factory !== undefined ? checkFactory(fm.factory, 'factory', fm.work) : [])];
    const w = readWork(fm);
    if (problems.length) return `${name} would not validate after the change: ${problems[0]}`;
    for (const m of moves) if (current(w, m.setting) !== m.to) return `${name} would not read back as ${m.setting} ${m.to}`;
    writeFileSync(policyPath, text, 'utf8');
    return true;
  }

  const recent = records.filter((r) => Date.parse(r.endedAt) >= now - windowDays * DAY);
  if (recent.length < MIN_RUNS) return done('no-data', `${recent.length} run${recent.length === 1 ? '' : 's'} in the last ${windowDays} days; the tuner needs ${MIN_RUNS} before it suggests anything`);
  const suggestions = suggest({ records, work: loaded.work, factory: loaded.factory, windowDays, now });
  if (!suggestions.length) return done('nothing', 'no way to raise output is supported by the record right now', [], suggestions);

  const lines: TuningLine[] = [];
  const sinceWindow = (l: TuningLine) => Date.parse(l.at) >= now - windowDays * DAY;
  const key = (moves: readonly Move[]) => moves.map((m) => `${m.setting}>${m.to}`).join();
  const logged = (step: TuningStep, s: Suggestion, moves: readonly Move[]) => log.some((l) => sinceWindow(l) && l.step === step && l.suggestion === s.id && key(l.moves) === key(moves));
  for (const s of suggestions) {
    const moves: Move[] = [{ setting: s.setting, from: s.change.from, to: s.change.to }, ...s.also.map((a) => ({ setting: a.setting, from: a.from, to: a.to }))];
    const reviews = moves.map((m) => reviewTunerChange(m, loaded.factory));
    const refused = reviews.find((r) => r.action === 'refused');
    const base = { id: `${s.id}@${stamp}`, suggestion: s.id, measure: s.measure, moves, change: describe(moves) };
    if (refused) {
      // leaves its bounds, or a person owns it: logged once a window, and left to a person
      if (!logged('refused', s, moves)) lines.push(emit({ ...base, step: 'refused', kept: false, note: refused.reason, ...(refused.proposal ? { proposal: refused.proposal } : {}) }));
      continue;
    }
    if (reviews.some((r) => r.action === 'none')) return done('off', 'the tuner is off', lines, suggestions);
    if (mode === 'suggest') {
      if (logged('suggested', s, moves)) return done('already-suggested', `${describe(moves)} was suggested in the last ${windowDays} days already`, lines, suggestions);
      lines.push(emit({ ...base, step: 'suggested', kept: false, note: `${s.because}. ${reviews[0]!.reason}` }));
      return done('suggested', `suggested ${describe(moves)}; nothing was changed`, lines, suggestions);
    }
    const wrote = writeMoves(moves);
    if (typeof wrote === 'string') {
      lines.push(emit({ ...base, step: 'refused', kept: false, note: `could not apply: ${wrote}` }));
      return done('nothing', `could not apply ${describe(moves)}: ${wrote}`, lines, suggestions);
    }
    const before = computeMeasures(records, { windowDays, now }).values.find((v) => v.id === s.measure);
    lines.push(emit({ ...base, step: 'applied', kept: false, note: `${s.because}. ${s.judge.rule}`, windowEndsAt: new Date(now + windowDays * DAY).toISOString(), judge: s.judge, ...(before ? { before: { value: before.value, n: before.n } } : {}) }));
    return done('applied', `applied ${describe(moves)}; judged after ${windowDays} days`, lines, suggestions);
  }
  return done('nothing', lines.length ? 'every suggestion with a gain is outside the bounds, and is left to a person' : 'nothing inside the bounds is left to suggest', lines, suggestions);
}
