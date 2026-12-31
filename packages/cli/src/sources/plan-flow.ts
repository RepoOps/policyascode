import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Io } from '../commands/shared.js';
import type { Prompter } from '../setup/prompter.js';
import { applyParts, chooseParts, DRAFT_PATH, readDraft, REQUEST_PATH, SENT_WARNING, writeRequest, type DraftPart } from './draft.js';
import type { Answers } from './interview.js';
import type { Reading } from './read.js';

export interface DraftFlow {
  root: string;
  prompter: Prompter;
  io: Io;
  readings: readonly Reading[];
  answers: Answers;
  /** True when the person's assistant is running the setup and can write the draft now. */
  assistant: boolean;
  /** The command that comes back to the draft. */
  again: string;
}

const hashOf = (root: string): string => (existsSync(join(root, DRAFT_PATH)) ? createHash('sha256').update(readFileSync(join(root, DRAFT_PATH))).digest('hex').slice(0, 8) : 'none');

/** Step 3: the draft. Tells the person where the text goes before anything is written for the assistant. Returns the parts kept. */
export async function draftFlow(f: DraftFlow): Promise<DraftPart[]> {
  let draft = readDraft(f.root);
  if (!draft || draft.errors.length) {
    f.io.out(SENT_WARNING);
    if (!(await f.prompter.confirm('draft.consent', 'Write a request for your assistant to draft your plan from these sources?', false))) return [];
    writeRequest(f.root, f.readings, f.answers);
    f.io.out(`Wrote ${REQUEST_PATH}. Your assistant reads it and writes ${DRAFT_PATH}.`);
    for (const e of draft?.errors ?? []) f.io.out(`The draft is refused: ${e}`);
    if (!f.assistant) {
      f.io.out(`When the draft is written, run: ${f.again}`);
      return [];
    }
    const key = `draft.ready.${hashOf(f.root)}`;
    const said = (await f.prompter.ask(key, `Assistant: write ${DRAFT_PATH} now, then answer done (or skip to go on without a draft)`, 'skip')).trim().toLowerCase();
    if (said === 'skip') return [];
    draft = readDraft(f.root);
    if (!draft || draft.errors.length) {
      for (const e of draft?.errors ?? [`there is no ${DRAFT_PATH}`]) f.io.out(`The draft is refused: ${e}`);
      // asked again, so a mended draft is read
      f.prompter.forget?.(key);
      await f.prompter.ask(`draft.ready.${hashOf(f.root)}`, `Mend ${DRAFT_PATH}, then answer done (or skip)`, 'skip');
      return [];
    }
  }
  return chooseParts(draft.parts, f.prompter, f.io);
}

export function applyKept(root: string, kept: readonly DraftPart[], io: Io): void {
  if (!kept.length) return;
  for (const f of applyParts(root, kept)) io.out(`wrote ${f}`);
}
