import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECKS_BEFORE_PR } from './prompt.js';

/**
 * The handoff: what a worker leaves for the fresh session that takes over when its context passes a limit. It is one markdown file a person
 * can read, with four sections: done, remaining, files and decisions. The worker writes it; when it could not (the dispatcher stopped it at
 * the limit), the dispatcher writes one from the git state and the worker's last words, and says so at the top.
 */

export const HANDOFF_FILE = '.policyascode/handoff.md';
export const PLAN_FILE = '.policyascode/plan.md';
export const VERIFY_FILE = '.policyascode/verify.md';
export const SECTIONS = ['Done', 'Remaining', 'Files', 'Decisions'] as const;
export type SectionName = (typeof SECTIONS)[number];

export interface Handoff {
  /** The task the handoff is for. */
  task: string;
  done: string[];
  remaining: string[];
  files: string[];
  decisions: string[];
  /** Why the session ended: a limit passed, or the worker chose to hand off. */
  reason: string;
  /** True when the dispatcher wrote it because the worker had not. */
  writtenByDispatcher: boolean;
}

const bullets = (xs: readonly string[]): string => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- none');

export function renderHandoff(h: Handoff): string {
  return `# Handoff for ${h.task}

${h.writtenByDispatcher ? 'Written by the dispatcher: the session was stopped at its limit before the worker wrote one.\n\n' : ''}Why this session ended: ${h.reason}

## Done
${bullets(h.done)}

## Remaining
${bullets(h.remaining)}

## Files
${bullets(h.files)}

## Decisions
${bullets(h.decisions)}
`;
}

/** Reads a handoff file. It is valid when it has the four sections and something under Remaining. Returns null for a file that is not. */
export function parseHandoff(text: string): Handoff | null {
  const head = /^#\s*Handoff for (.+)$/m.exec(text);
  const grab = (name: SectionName): string[] | null => {
    const m = new RegExp(`^##\\s*${name}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'mi').exec(text);
    if (!m) return null;
    return (m[1] ?? '').split('\n').map((l) => l.replace(/^\s*[-*]\s*/, '').trim()).filter((l) => l && l.toLowerCase() !== 'none');
  };
  const done = grab('Done');
  const remaining = grab('Remaining');
  const files = grab('Files');
  const decisions = grab('Decisions');
  if (!done || !remaining || !files || !decisions) return null;
  const reason = /^Why this session ended:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  return { task: head?.[1]?.trim() ?? '', done, remaining, files, decisions, reason, writtenByDispatcher: /Written by the dispatcher/i.test(text) };
}

/** The worker's handoff in its worktree, or null when there is none or it is not readable. A file that exists and does not parse comes back as `bad`. */
export function readHandoff(cwd: string): { handoff: Handoff | null; text: string } | null {
  const p = join(cwd, HANDOFF_FILE);
  if (!existsSync(p)) return null;
  const text = readFileSync(p, 'utf8');
  return { handoff: parseHandoff(text), text };
}

/** The prompt a fresh session gets: the task and the handoff, nothing else of the old session. */
export function restartPrompt(taskBlock: string, handoffText: string, n: number, budgetMinutes: number): string {
  return `You are a worker continuing a task that an earlier session started. Session ${n + 1}: the earlier one ended because its context grew large, and left the handoff below. You have none of its memory.

${taskBlock}

The handoff:

${handoffText.trim()}

Start from the handoff. Read only the files it names and what the remaining work needs. The earlier work is committed on this branch. ${CHECKS_BEFORE_PR} You have ${budgetMinutes} minutes in all for this task, and the clock does not restart.

If your context grows large again, write ${HANDOFF_FILE} with the sections Done, Remaining, Files and Decisions, commit, and stop. When the task is done, do not leave a handoff file.
`;
}
