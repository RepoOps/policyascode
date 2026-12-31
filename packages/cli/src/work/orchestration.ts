import { cpus, freemem, totalmem } from 'node:os';
import { HARD_LIMITS } from './limits.js';

/**
 * The `orchestration` section of POLICY.md and the worker count `work up` measures (PromptReports wp-201 29.5 and 29.6).
 *
 * The section records the choice made on the first run, so a person can read it and change it:
 *   level  rules (the rules only), plan (rules and the plan), orchestration (rules, plan and the workers)
 *   scope  for orchestration: machine (this machine) or organization (claims in a coordination repo on GitHub)
 *   coordination_repo  owner/name or a git URL, for scope organization
 *   max_workers  a ceiling a person sets under the package's own
 * The package's limits (limits.ts) stay above it: no value here raises one.
 */

export const ORCHESTRATION_SCHEMA = 'orchestration/v1';
export const LEVELS = ['rules', 'plan', 'orchestration'] as const;
export type Level = (typeof LEVELS)[number];
export const SCOPES = ['machine', 'organization'] as const;
export type Scope = (typeof SCOPES)[number];

export interface OrchestrationSettings {
  present: boolean;
  level: Level | null;
  scope: Scope | null;
  coordinationRepo: string | null;
  maxWorkers: number | null;
}

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** owner/name on GitHub, or a git URL a person named. */
export const COORDINATION_REPO = /^(?:[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}|(?:https:\/\/|ssh:\/\/|git@)[^\s]{3,200})$/;

/** Problems with an `orchestration` section, as "path: what is wrong". */
export function checkOrchestration(v: unknown, path = 'orchestration'): string[] {
  if (!isMap(v)) return [`${path} must be a map`];
  const out: string[] = [];
  const allowed = ['schema', 'level', 'scope', 'coordination_repo', 'max_workers'];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) out.push(`${path}.${k} is not a field of the orchestration section; allowed: ${allowed.join(', ')}`);
  if (v.schema !== ORCHESTRATION_SCHEMA) out.push(`${path}.schema must be ${ORCHESTRATION_SCHEMA}`);
  if (!(LEVELS as readonly unknown[]).includes(v.level)) out.push(`${path}.level must be one of ${LEVELS.join(', ')}`);
  if (v.scope !== undefined && !(SCOPES as readonly unknown[]).includes(v.scope)) out.push(`${path}.scope must be one of ${SCOPES.join(', ')}`);
  if (v.level === 'orchestration' && v.scope === undefined) out.push(`${path}.scope is required when level is orchestration: ${SCOPES.join(' or ')}`);
  if (v.level !== undefined && v.level !== 'orchestration' && v.scope !== undefined) out.push(`${path}.scope only applies when level is orchestration`);
  if (v.coordination_repo !== undefined) {
    if (typeof v.coordination_repo !== 'string' || !COORDINATION_REPO.test(v.coordination_repo)) out.push(`${path}.coordination_repo must be owner/name on GitHub or a git URL (https, ssh or git@)`);
    if (v.scope !== 'organization') out.push(`${path}.coordination_repo only applies when scope is organization`);
  } else if (v.scope === 'organization') out.push(`${path}.coordination_repo is required when scope is organization: the repo that holds the claims`);
  if (v.max_workers !== undefined) {
    const n = v.max_workers;
    if (typeof n !== 'number' || !Number.isInteger(n)) out.push(`${path}.max_workers must be a whole number from 1 to ${HARD_LIMITS.maxWorkers}`);
    else if (n < 1) out.push(`${path}.max_workers is ${n}, below the least allowed, 1`);
    else if (n > HARD_LIMITS.maxWorkers) out.push(`${path}.max_workers is ${n}, above the most the package allows, ${HARD_LIMITS.maxWorkers}`);
  }
  return out;
}

/** The orchestration settings of a parsed front matter. Call it on a section that passed checkOrchestration; a bad value reads as unset. */
export function readOrchestration(frontMatter: Record<string, unknown>): OrchestrationSettings {
  const v = frontMatter.orchestration;
  if (!isMap(v)) return { present: false, level: null, scope: null, coordinationRepo: null, maxWorkers: null };
  const level = (LEVELS as readonly unknown[]).includes(v.level) ? (v.level as Level) : null;
  const scope = level === 'orchestration' && (SCOPES as readonly unknown[]).includes(v.scope) ? (v.scope as Scope) : null;
  const repo = scope === 'organization' && typeof v.coordination_repo === 'string' && COORDINATION_REPO.test(v.coordination_repo) ? v.coordination_repo : null;
  const max = typeof v.max_workers === 'number' && Number.isInteger(v.max_workers) && v.max_workers >= 1 ? Math.min(v.max_workers, HARD_LIMITS.maxWorkers) : null;
  return { present: true, level, scope, coordinationRepo: repo, maxWorkers: max };
}

/** The section as it is written to POLICY.md for a choice. */
export function orchestrationSection(c: { level: Level; scope?: Scope | null; coordinationRepo?: string | null; maxWorkers?: number | null }): Record<string, unknown> {
  return {
    schema: ORCHESTRATION_SCHEMA,
    level: c.level,
    ...(c.level === 'orchestration' && c.scope ? { scope: c.scope } : {}),
    ...(c.level === 'orchestration' && c.scope === 'organization' && c.coordinationRepo ? { coordination_repo: c.coordinationRepo } : {}),
    ...(c.maxWorkers ? { max_workers: c.maxWorkers } : {}),
  };
}

/** Reads a choice typed by a person: 1, 2, 3 or the name. */
export function parseLevel(answer: string): Level | null {
  const a = answer.trim().toLowerCase();
  if (a === '1' || a === 'rules' || a === 'rules only') return 'rules';
  if (a === '2' || a === 'plan' || a === 'rules and plan' || a === 'rules, plan') return 'plan';
  if (a === '3' || a === 'orchestration' || a === 'rules, plan and orchestration') return 'orchestration';
  return null;
}

// ---- how many workers this machine can carry ----

/** What the machine has right now. Free memory is read at each count, so a pool that refills counts again. */
export interface MachineSnapshot {
  cores: number;
  memoryTotalMb: number;
  memoryFreeMb: number;
}

export function readMachine(): MachineSnapshot {
  return { cores: cpus().length, memoryTotalMb: Math.round(totalmem() / 1048576), memoryFreeMb: Math.round(freemem() / 1048576) };
}

/** What one worker is counted to need: a headless session, the git worktree and the tests it runs. A person can change both in a call. */
export const WORKER_NEEDS = Object.freeze({ cores: 1, memoryMb: 1500, reserveCores: 1, reserveMemoryMb: 2048 });

export interface WorkerCount {
  /** Workers this machine can carry now, at least 1 and at most the ceiling. */
  count: number;
  byCores: number;
  byMemory: number;
  /** The ceiling it was held under: the package's 12, the policy's range, a flag. */
  ceiling: number;
  limitedBy: 'cores' | 'memory' | 'ceiling';
  reason: string;
}

/**
 * The number of workers for this machine, from what it has now and not from a fixed number. Each worker needs a core and about
 * 1.5 GB; one core and 2 GB stay with the machine. The count is then held under `ceiling`, which the caller builds from the package
 * limit, the policy's range and any flag. A machine with too little for one still gets one: the person chose to run workers.
 */
export function measureWorkers(m: MachineSnapshot, ceiling: number, needs: { cores?: number; memoryMb?: number } = {}): WorkerCount {
  const cap = Math.max(1, Math.min(HARD_LIMITS.maxWorkers, Math.floor(ceiling)));
  const perCores = needs.cores ?? WORKER_NEEDS.cores;
  const perMb = needs.memoryMb ?? WORKER_NEEDS.memoryMb;
  const reserveMb = Math.max(WORKER_NEEDS.reserveMemoryMb, Math.round(m.memoryTotalMb * 0.15));
  const byCores = Math.max(0, Math.floor((m.cores - WORKER_NEEDS.reserveCores) / perCores));
  const byMemory = Math.max(0, Math.floor((m.memoryFreeMb - reserveMb) / perMb));
  const fit = Math.min(byCores, byMemory);
  const count = Math.max(1, Math.min(fit, cap));
  const limitedBy = fit < cap ? (byCores <= byMemory ? 'cores' : 'memory') : 'ceiling';
  const reason = `${m.cores} cores and ${m.memoryFreeMb} MB free of ${m.memoryTotalMb} MB carry ${byCores} by cores and ${byMemory} by memory; ceiling ${cap}; ${count} ${count === 1 ? 'worker' : 'workers'}, limited by ${limitedBy}`;
  return { count, byCores, byMemory, ceiling: cap, limitedBy, reason };
}
