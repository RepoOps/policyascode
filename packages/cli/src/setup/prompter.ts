import { createInterface } from 'node:readline';
import { esc, TerminalCancelled, type Choice, type Screen } from '../ui/terminal.js';
import { shownLines } from './diff.js';

/** Thrown when the person quits (q, quit, or the end of input). The setup saves what it did and stops. */
export class SetupStopped extends Error {
  constructor() {
    super('setup stopped');
  }
}

/**
 * Every question the setup asks goes through one of these, with a stable key such as `rules.write`. A test hands in its own,
 * and the non interactive form answers from `--yes` (the defaults) and an answers file (the keys it names).
 */
export interface Prompter {
  confirm(key: string, question: string, def: boolean): Promise<boolean>;
  ask(key: string, question: string, def: string): Promise<string>;
  /** One of a few answers, as a list at a terminal. Left out, the question is typed: see choose(). */
  choose?(key: string, question: string, choices: Choice[], def: string): Promise<string>;
  close?(): void;
  /** Drops a stored answer, so the question is asked again. Only the assistant prompter keeps answers. */
  /** What the person has already said to a question, when answers are kept. */
  said?(key: string): string | undefined;
  forget?(key: string): void;
}

/** Flattens `{ roles: { assign: { jo: "approver" } } }` to `{ "roles.assign.jo": "approver" }`. */
export function flattenAnswers(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) flattenAnswers(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (prefix) out[prefix] = value;
  return out;
}

const truthy = (v: unknown, def: boolean): boolean => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return /^(y|yes|true)$/i.test(v.trim()) ? true : /^(n|no|false)$/i.test(v.trim()) ? false : def;
  return def;
};

/** Answers from a file, and the default for any key the file leaves out. Asks nothing, so it needs no terminal. */
export function answersPrompter(answers: Record<string, unknown> = {}): Prompter {
  const flat = flattenAnswers(answers);
  return {
    confirm: async (key, _q, def) => (key in flat ? truthy(flat[key], def) : def),
    ask: async (key, _q, def) => (key in flat && flat[key] !== null && flat[key] !== undefined ? String(flat[key]) : def),
  };
}

/** One of a few answers: a list where the prompter has one, else the same question typed. */
export const choose = (p: Prompter, key: string, typed: string, short: string, choices: Choice[], def: string): Promise<string> => (p.choose ? p.choose(key, short, choices, def) : p.ask(key, typed, def));

/** Asks on a screen, one question at a time. A change that waits to be written can be read line by line before the yes. */
export function screenPrompter(screen: Screen): Prompter {
  const stop = async <T>(ask: () => Promise<T>): Promise<T> => {
    try {
      screen.print('');
      return await ask();
    } catch (e) {
      throw e instanceof TerminalCancelled ? new SetupStopped() : e;
    }
  };
  return {
    confirm: (key, question, def) =>
      stop(async () => {
        const lines = shownLines.get(screen);
        shownLines.delete(screen);
        const run = key.endsWith('.run');
        const words = run ? { yes: 'Run it', no: 'Skip it' } : {};
        if (lines === undefined) return screen.confirm(esc(question), { ...words, start: def });
        for (;;) {
          const rows = [{ value: 'yes', label: 'Write it' }, { value: 'show', label: 'Show the lines' }, { value: 'no', label: 'Skip this' }];
          const a = await screen.select(esc(question), def ? rows : rows.reverse(), { quick: { y: 'yes', n: 'no' } });
          if (a !== 'show') return a === 'yes';
          screen.print(lines);
        }
      }),
    ask: (_key, question, def) =>
      stop(async () => {
        const a = await screen.text(esc(question), { start: def });
        if (/^(q|quit|stop)$/i.test(a)) throw new SetupStopped();
        return a;
      }),
    choose: (_key, question, choices, def) => stop(() => screen.select(esc(question), choices, { start: def })),
  };
}

/** Asks on the terminal. A blank line takes the default; q, quit or the end of input stops the setup. */
export function consolePrompter(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Prompter {
  const rl = createInterface({ input });
  const lines = rl[Symbol.asyncIterator]();
  const read = async (question: string): Promise<string> => {
    output.write(`${question} `);
    const next = await lines.next();
    if (next.done) throw new SetupStopped();
    const a = String(next.value).trim();
    if (/^(q|quit|stop)$/i.test(a)) throw new SetupStopped();
    return a;
  };
  return {
    async confirm(_key, question, def) {
      for (;;) {
        const a = await read(`${question} ${def ? '[Y/n]' : '[y/N]'}`);
        if (a === '') return def;
        if (/^y(es)?$/i.test(a)) return true;
        if (/^no?$/i.test(a)) return false;
      }
    },
    async ask(_key, question, def) {
      const a = await read(`${question} [${def}]`);
      return a === '' ? def : a;
    },
    close: () => rl.close(),
  };
}
