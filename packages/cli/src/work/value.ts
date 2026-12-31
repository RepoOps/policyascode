import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PlanTask } from '../plan/tasks.js';

// The value of work: a weight for each outcome, which outcomes are launch critical, and the date a task is needed by. The weights live
// in a file a person edits (openspec/value.json). The ranking reads it; nothing here writes a weight, a launch flag or a date.
// `plan value` writes only the `proposals` list, and the tuner is refused any change to the rest (tunerRefusal).

export const VALUE_SCHEMA = 'policyascode-value/v1';
export const VALUE_PATH = 'openspec/value.json';
export const MIN_WEIGHT = 1;
export const MAX_WEIGHT = 5;
/** A task needed by a date starts to rise this many days before it, and ranks three times higher on the day. */
export const RISE_DAYS = 14;
export const RISE_FACTOR = 3;

export interface OutcomeValue {
  /** 1 to 5. A task that names no outcome, or one with no entry here, has weight 1. */
  weight: number;
  /** A launch critical outcome ranks first, ahead of every score. */
  launchCritical?: boolean;
}

export interface Proposal {
  weight: number;
  reason: string;
}

export interface ValueFile {
  schema: typeof VALUE_SCHEMA;
  /** The person's weights, by outcome name. */
  outcomes: Record<string, OutcomeValue>;
  /** A date (YYYY-MM-DD) a task is needed by, by task ref. */
  neededBy: Record<string, string>;
  /** What `plan value` suggests for outcomes the plan names and the file does not. A person moves one into `outcomes`, or the dashboard opens a plan only pull request that does. */
  proposals: Record<string, Proposal>;
}

export const emptyValue = (): ValueFile => ({ schema: VALUE_SCHEMA, outcomes: {}, neededBy: {}, proposals: {} });

export interface ValueRead {
  value: ValueFile;
  /** False when the file is not there: every task then has weight 1 and nothing ranks differently. */
  present: boolean;
  errors: string[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the value file. A bad entry is reported and left out; the rest still counts, and a bad file never stops the ranking. */
export function readValue(root: string, rel: string = VALUE_PATH): ValueRead {
  const path = join(root, rel);
  const value = emptyValue();
  if (!existsSync(path)) return { value, present: false, errors: [] };
  const errors: string[] = [];
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { value, present: true, errors: [`${rel} is not valid JSON, so every task has weight 1`] };
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { value, present: true, errors: [`${rel} must be a JSON object`] };
  const o = v as Record<string, unknown>;
  const outs = o.outcomes && typeof o.outcomes === 'object' && !Array.isArray(o.outcomes) ? (o.outcomes as Record<string, unknown>) : {};
  for (const [name, raw] of Object.entries(outs)) {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
    const w = r?.weight;
    if (typeof w !== 'number' || !Number.isInteger(w) || w < MIN_WEIGHT || w > MAX_WEIGHT) {
      errors.push(`outcome "${name}": weight must be a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}, so it counts as ${MIN_WEIGHT}`);
      continue;
    }
    value.outcomes[name] = { weight: w, ...(r?.launchCritical === true ? { launchCritical: true } : {}) };
  }
  const nb = o.neededBy && typeof o.neededBy === 'object' && !Array.isArray(o.neededBy) ? (o.neededBy as Record<string, unknown>) : {};
  for (const [ref, d] of Object.entries(nb)) {
    if (typeof d === 'string' && DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))) value.neededBy[ref] = d;
    else errors.push(`neededBy "${ref}": use a date like 2026-12-31, so it is left out`);
  }
  const props = o.proposals && typeof o.proposals === 'object' && !Array.isArray(o.proposals) ? (o.proposals as Record<string, unknown>) : {};
  for (const [name, raw] of Object.entries(props)) {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
    if (r && typeof r.weight === 'number') value.proposals[name] = { weight: r.weight, reason: typeof r.reason === 'string' ? r.reason : '' };
  }
  return { value, present: true, errors };
}

/** The value file POLICY.md names, in a line like "Value file: `openspec/value.json`", or the default. Pure. */
export function valueFileFromPolicy(policyText: string): string {
  const m = /\bvalue file:\s*`([^`\s]+)`/i.exec(policyText);
  return m?.[1] && !m[1].startsWith('/') && !m[1].includes('..') ? m[1] : VALUE_PATH;
}

/** Reads the value file POLICY.md names (or the default) under `root`. Used by the ranking commands. */
export function loadValue(root: string, policyFile = 'POLICY.md'): ValueRead & { path: string } {
  const pf = join(root, policyFile);
  const path = existsSync(pf) ? valueFileFromPolicy(readFileSync(pf, 'utf8')) : VALUE_PATH;
  return { ...readValue(root, path), path };
}

export interface Valued {
  weight: number;
  critical: boolean;
  neededBy: string | null;
  /** 1 far from the date, rising to RISE_FACTOR on it and after it. */
  dateFactor: number;
}

/** What the value file says about one task. Pure. */
export function valueOf(value: ValueFile | undefined, t: Pick<PlanTask, 'ref' | 'outcome'>, today: string): Valued {
  const o = value && t.outcome ? value.outcomes[t.outcome] : undefined;
  const neededBy = value?.neededBy[t.ref] ?? null;
  let dateFactor = 1;
  if (neededBy) {
    const days = (Date.parse(`${neededBy}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
    if (days < RISE_DAYS) dateFactor = 1 + (RISE_FACTOR - 1) * ((RISE_DAYS - Math.max(0, days)) / RISE_DAYS);
  }
  return { weight: o?.weight ?? MIN_WEIGHT, critical: o?.launchCritical === true, neededBy, dateFactor };
}

/**
 * The rank score of a task: what it clears (itself and the tasks it frees) times the weight of its outcome and the rise of its date.
 * The "per hour of work" in the plan is the same for every task until the plan carries estimates, so it does not change the order and is
 * left out. A launch critical task ranks first whatever the score. Pure.
 */
export function rankScore(frees: number, v: Valued): number {
  return (1 + frees) * v.weight * v.dateFactor;
}

/** Proposals for outcomes the plan names and the file does not weigh: weight 1, with the reason. Never touches a weight already set. Pure. */
export function proposeValue(tasks: readonly PlanTask[], value: ValueFile): Record<string, Proposal> {
  const out: Record<string, Proposal> = {};
  for (const t of tasks) {
    if (t.done || !t.outcome || value.outcomes[t.outcome] || out[t.outcome]) continue;
    out[t.outcome] = value.proposals[t.outcome] ?? { weight: MIN_WEIGHT, reason: 'named by an open task and not yet weighed by a person' };
  }
  return out;
}

/** Writes `proposals` into the value file and nothing else in it. Returns how many proposals the file has now. */
export function writeProposals(root: string, tasks: readonly PlanTask[], rel: string = VALUE_PATH): number {
  const path = join(root, rel);
  let doc: Record<string, unknown> = { schema: VALUE_SCHEMA, outcomes: {}, neededBy: {} };
  if (existsSync(path)) {
    try {
      const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) doc = v as Record<string, unknown>;
    } catch {
      throw new Error(`${rel} is not valid JSON; fix it before proposals are written`);
    }
  }
  const proposals = proposeValue(tasks, readValue(root, rel).value);
  doc.proposals = proposals;
  if (doc.schema === undefined) doc.schema = VALUE_SCHEMA;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return Object.keys(proposals).length;
}

/**
 * The tuner may not change a value weight, a launch flag or a needed-by date. A change names the setting it would touch (a dotted key
 * such as "value.outcomes.launch-ready.weight" or the path of the value file); a change that touches one of these is refused and
 * becomes a proposal for a person. Returns the reason, or null when the key is not one of these. Pure.
 */
export function tunerRefusal(key: string): string | null {
  const k = key.toLowerCase();
  if (/(^|[./])value(\.json|[./]|$)/.test(k) || /\b(weight|launchcritical|launch[-_ ]?critical|launch[-_ ]?flag|neededby|needed[-_ ]by)\b/.test(k)) {
    return `"${key}" is a value weight, a launch flag or a needed-by date: a person's call, so the tuner may only propose it`;
  }
  return null;
}
