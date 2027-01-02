import { claudeCode } from './claude-code/index.js';
import { codex } from './codex/index.js';
import { cursor } from './cursor/index.js';
import { copilot } from './copilot/index.js';
import { json } from './json/index.js';
import { droid } from './droid/index.js';
import { salesascode } from './salesascode/index.js';
import { warp } from './warp/index.js';
import { ofs } from './ofs/index.js';
import type { Target } from './common.js';

export * from './common.js';
export { claudeCode, codex, cursor, copilot, json, droid, salesascode, warp, ofs };
export { permissionsFor } from './claude-code/index.js';
export { policyJson } from './json/index.js';
export { salesascodeRules, SALESASCODE_RULES, GTM_SCHEMA_URL } from './salesascode/index.js';

/** The targets that compile the agent rules. Each one passes the conformance checks. */
export const TARGETS: Target[] = [claudeCode, codex, cursor, copilot, json, droid, warp];

/**
 * Targets that are not a tool an agent runs in (the gtm section, and a factory definition), so the
 * conformance checks for agent rules do not apply. Built only when named or when their file is there.
 */
export const SECTION_TARGETS: Target[] = [salesascode, ofs];

/** Targets built when nothing is detected and nothing is named. */
export const DEFAULT_TARGETS = ['claude-code', 'codex', 'cursor', 'copilot'];

export function getTarget(name: string): Target | undefined {
  return [...TARGETS, ...SECTION_TARGETS].find((t) => t.name === name);
}
