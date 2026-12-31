import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redact } from '../redact.js';
import type { Prompter } from '../setup/prompter.js';

// The setup interview (wp-201 43.12). Six questions, any of which may be skipped. A skipped one shows on the page as not filled in.

export const INTERVIEW_PATH = 'openspec/interview.json';
export const INTERVIEW_SCHEMA = 'policyascode-interview/v1';

export const QUESTIONS = [
  { id: 'building', label: 'What you are building', ask: 'What are you building?' },
  { id: 'for_whom', label: 'Who it is for', ask: 'Who is it for?' },
  { id: 'launched', label: 'Launched means', ask: 'What does "launched" mean?' },
  { id: 'cannot_slip', label: 'What must not slip, and by when', ask: 'What must not slip, and by when?' },
  { id: 'who', label: 'Who does what', ask: 'Who does what: you, someone else, or an agent?' },
  { id: 'ranking', label: 'How to decide what comes first', ask: 'How do you want to decide what comes first?' },
] as const;

export type QuestionId = (typeof QUESTIONS)[number]['id'];
export type Answers = Partial<Record<QuestionId, string>>;

const clean = (v: unknown): string => (typeof v === 'string' ? redact(v).replace(/\s+/g, ' ').trim().slice(0, 500) : '');

export function readInterview(root: string): Answers | null {
  const path = join(root, INTERVIEW_PATH);
  if (!existsSync(path) || !lstatSync(path).isFile()) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as { schema?: unknown; answers?: Record<string, unknown> };
    if (v.schema !== INTERVIEW_SCHEMA) return null;
    const out: Answers = {};
    for (const q of QUESTIONS) {
      const a = clean(v.answers?.[q.id]);
      if (a) out[q.id] = a;
    }
    return out;
  } catch {
    return null;
  }
}

export function writeInterview(root: string, a: Answers): void {
  const path = join(root, INTERVIEW_PATH);
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`${INTERVIEW_PATH} is a link; not writing through it`);
  const text = `${JSON.stringify({ schema: INTERVIEW_SCHEMA, answers: Object.fromEntries(QUESTIONS.filter((q) => a[q.id]).map((q) => [q.id, a[q.id]])) }, null, 2)}\n`;
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Asks the six questions. An earlier answer is the default; "skip" or a blank leaves a question empty. */
export async function interview(root: string, prompter: Prompter): Promise<Answers> {
  const have = readInterview(root) ?? {};
  const out: Answers = {};
  for (const q of QUESTIONS) {
    const a = clean(await prompter.ask(`interview.${q.id}`, `${q.ask} (or skip)`, have[q.id] ?? 'skip'));
    if (a && a.toLowerCase() !== 'skip') out[q.id] = a;
  }
  writeInterview(root, out);
  return out;
}
