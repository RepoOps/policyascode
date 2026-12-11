import { claudeCode } from './claude-code/index.js';
import { codex } from './codex/index.js';
import { cursor } from './cursor/index.js';
import { copilot } from './copilot/index.js';
import { json } from './json/index.js';
import type { Target } from './common.js';

export * from './common.js';
export { claudeCode, codex, cursor, copilot, json };
export { permissionsFor } from './claude-code/index.js';
export { policyJson } from './json/index.js';

export const TARGETS: Target[] = [claudeCode, codex, cursor, copilot, json];

/** Targets built when nothing is detected and nothing is named. */
export const DEFAULT_TARGETS = ['claude-code', 'codex', 'cursor', 'copilot'];

export function getTarget(name: string): Target | undefined {
  return TARGETS.find((t) => t.name === name);
}
