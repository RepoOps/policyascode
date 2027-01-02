import { createInterface } from 'node:readline/promises';
import { createScreen, esc, TerminalCancelled } from '../ui/terminal.js';

/** What the two rows say at a terminal, and which one enter takes. Left out: Yes and No, with No first. */
export interface ConfirmWords {
  yes?: string;
  no?: string;
  start?: boolean;
}

/** Ask a yes or no question. Undefined when nobody can answer (no terminal), so the caller can say what to run instead. */
export type Confirm = (question: string, words?: ConfirmWords) => Promise<boolean | undefined>;

export const defaultConfirm: Confirm = async (question, words = {}) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const screen = createScreen();
  if (screen) {
    try {
      return await screen.confirm(esc(question), words);
    } catch (e) {
      if (e instanceof TerminalCancelled) return false;
      throw e;
    }
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
};
