import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { STEP_IDS, stepInfo, type StepId } from './steps.js';

/** Where the setup remembers what it did. It holds no date, no name and no key, so a second run writes the same bytes. */
export const STATE_PATH = '.policyascode/setup.json';
export const STATE_SCHEMA = 'policyascode-setup/v1';

export type StepState = 'done' | 'skipped';
export type SetupState = Partial<Record<StepId, StepState>>;

export function readState(cwd: string): SetupState {
  const path = join(cwd, STATE_PATH);
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { schema?: unknown; steps?: Record<string, unknown> };
    if (raw.schema !== STATE_SCHEMA || typeof raw.steps !== 'object' || raw.steps === null) return {};
    const out: SetupState = {};
    for (const id of STEP_IDS) {
      const v = raw.steps[id];
      if (v === 'done' || v === 'skipped') out[id] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export const stateText = (state: SetupState): string =>
  JSON.stringify({ schema: STATE_SCHEMA, steps: Object.fromEntries(STEP_IDS.filter((id) => state[id]).map((id) => [id, state[id]])) }, null, 2) + '\n';

/** Writes the state when it changed. Returns true when it wrote. */
export function writeState(cwd: string, state: SetupState): boolean {
  const path = join(cwd, STATE_PATH);
  const text = stateText(state);
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/** A setup was started and an available step was never reached: the next bare run resumes it. */
export function setupPending(cwd: string): boolean {
  if (!existsSync(join(cwd, STATE_PATH))) return false;
  const s = readState(cwd);
  return STEP_IDS.some((id) => stepInfo(id).available && !s[id]);
}
