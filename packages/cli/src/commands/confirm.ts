import { createInterface } from 'node:readline/promises';

/** Ask a yes or no question. Undefined when nobody can answer (no terminal), so the caller can say what to run instead. */
export type Confirm = (question: string) => Promise<boolean | undefined>;

export const defaultConfirm: Confirm = async (question) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
};
