import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import { readSettings } from '../plan/page/source.js';
import { readPlan } from '../plan/tasks.js';
import { checkModels, readModels, type ModelsSection } from '../route/models.js';
import { checkRoles, readRoles, type RolesSection } from '../roles/index.js';
import { checkFactory, checkWork, readFactory, readWork, type FactorySettings, type WorkSettings } from '../work/section.js';
import { checkOrchestration, readOrchestration, type OrchestrationSettings } from '../work/orchestration.js';
import { loadValue, type OutcomeValue, type Proposal } from '../work/value.js';

/**
 * One reader for POLICY.md and the plan folders, shared by both packages (wp-201 35.12).
 *
 * The `policyascode` package and the `promptreports` package must agree on what the file means: who holds each role, what weight each outcome
 * has, and what the work, factory, orchestration and models settings are after the defaults are filled in. This is the one place that reads
 * them. `readFolder` reads a folder and returns plain data; `canonicalReading` turns it into one text with the keys in order, and
 * `readingHash` is the sha256 of that text, so a test in either package can run on the same fixture folder and compare the text or the hash.
 * Reading only: it writes nothing, runs no program and makes no network call.
 */

export const READING_SCHEMA = 'policyascode-reading/v1';

export interface FolderReading {
  schema: typeof READING_SCHEMA;
  /** The policy file that was read, relative to the folder. */
  file: string;
  policy: {
    present: boolean;
    /** False when the front matter could not be parsed. Every setting below is then the default and `present` is false. */
    loads: boolean;
    /** Problems with the sections the reader knows, as "path: what is wrong". A value with a problem is read as its default. */
    problems: string[];
  };
  /** The roles section, or null when the file has none. */
  roles: RolesSection | null;
  weights: {
    /** The value file the policy names, or the default. */
    path: string;
    present: boolean;
    outcomes: Record<string, OutcomeValue>;
    neededBy: Record<string, string>;
    proposals: Record<string, Proposal>;
    errors: string[];
  };
  settings: {
    work: WorkSettings & { present: boolean };
    factory: FactorySettings & { present: boolean };
    orchestration: OrchestrationSettings;
    /** The models section, or null when the file has none. */
    models: ModelsSection | null;
  };
  plan: { changes: number; tasks: number; done: number; open: number };
  /** The plan's JSON files (openspec/roles.json, value.json, costs.json, routing.json), each parsed, or null. */
  files: { roles: unknown; valueWeights: unknown; costs: unknown; routing: unknown };
}

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The front matter of a policy text, or the first reason it cannot be read (broken YAML, an unclosed front matter). parsePolicy never throws, so the reasons are in its diagnostics. */
export function frontMatterOf(text: string, file = 'POLICY.md'): { fm: Record<string, unknown> } | { problem: string } {
  const parsed = parsePolicy(text, file);
  const broken = parsed.diagnostics.find((d) => d.severity === 'error' && (d.code.startsWith('front-matter/') || d.code.startsWith('yaml/')));
  return broken ? { problem: `${file}:${broken.line}:${broken.column} ${broken.message}` } : { fm: parsed.frontMatter };
}

/** Reads the folder at `root` (the folder that holds POLICY.md and openspec/). Never throws for a bad file; it says so in `policy.problems`. */
export function readFolder(root: string, file = 'POLICY.md'): FolderReading {
  const path = join(root, file);
  const present = existsSync(path);
  let fm: Record<string, unknown> = {};
  let loads = present;
  const problems: string[] = [];
  if (present) {
    const got = frontMatterOf(readFileSync(path, 'utf8'), file);
    if ('fm' in got) fm = got.fm;
    else {
      loads = false;
      problems.push(got.problem);
    }
  }
  // A section with a problem reads as if it were not there, so both packages fall back to the same defaults.
  const sections: [string, string[]][] = [
    ['roles', fm.roles === undefined ? [] : checkRoles(fm.roles)],
    ['work', fm.work === undefined ? [] : checkWork(fm.work)],
    ['factory', fm.factory === undefined ? [] : checkFactory(fm.factory, 'factory', fm.work)],
    ['orchestration', fm.orchestration === undefined ? [] : checkOrchestration(fm.orchestration)],
    ['models', fm.models === undefined ? [] : checkModels(fm.models)],
  ];
  const usable: Record<string, unknown> = { ...fm };
  for (const [name, p] of sections) {
    if (p.length === 0) continue;
    problems.push(...p);
    delete usable[name];
  }
  const tasks = readPlan(root);
  const value = loadValue(root, file);
  const settings = readSettings(root);
  const rolesSection = isMap(usable.roles) ? (readRoles(usable) ?? null) : null;
  return {
    schema: READING_SCHEMA,
    file,
    policy: { present, loads, problems },
    roles: rolesSection,
    weights: { path: value.path, present: value.present, outcomes: value.value.outcomes, neededBy: value.value.neededBy, proposals: value.value.proposals, errors: value.errors },
    settings: { work: readWork(usable), factory: readFactory(usable), orchestration: readOrchestration(usable), models: readModels(usable) ?? null },
    plan: { changes: new Set(tasks.map((t) => t.change)).size, tasks: tasks.length, done: tasks.filter((t) => t.done).length, open: tasks.filter((t) => !t.done).length },
    files: { roles: settings.roles, valueWeights: settings.valueWeights, costs: settings.costs, routing: settings.routing },
  };
}

const sortKeys = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isMap(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
};

/** The reading as text with every key in order and no whitespace that depends on the machine. Two readers that agree give the same text. */
export function canonicalReading(r: FolderReading): string {
  return `${JSON.stringify(sortKeys(r), null, 2)}\n`;
}

/** sha256 of the canonical text. */
export function readingHash(r: FolderReading): string {
  return createHash('sha256').update(canonicalReading(r)).digest('hex');
}
