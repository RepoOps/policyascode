import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { answersPrompter, consolePrompter, screenPrompter, type Prompter } from '../setup/prompter.js';
import type { SetupOptions } from '../setup/ctx.js';
import { PROMPT, runAssistant } from '../setup/assistant.js';
import { runSetup } from '../setup/run.js';
import { reviewAnswers } from './sources.js';
import type { CommandOptions } from './shared.js';

export interface SetupCommandOptions extends CommandOptions {
  /** Take every default (CI, an assistant). */
  yes?: boolean;
  /** A JSON file of answers by key. Implies --yes. */
  answers?: string;
  step?: string;
  repoOnly?: boolean;
  noPr?: boolean;
  /** The person's assistant runs the setup, one question at a time. */
  assistant?: boolean;
  /** With --assistant: `key=value` answers the person gave. */
  answer?: string[];
  /** Print the prompt to paste into an assistant. */
  prompt?: boolean;
  /** Seams for a test. */
  prompter?: Prompter;
  github?: SetupOptions['github'];
  pulls?: SetupOptions['pulls'];
  open?: SetupOptions['open'];
  today?: string;
  env?: SetupOptions['env'];
  machine?: SetupOptions['machine'];
  fetchers?: SetupOptions['fetchers'];
  work?: SetupOptions['work'];
  hooks?: SetupOptions['hooks'];
  places?: SetupOptions['places'];
  reader?: SetupOptions['reader'];
  scheduler?: SetupOptions['scheduler'];
  /** Whether stdin and stdout are a terminal. The real value is read when it is not given. */
  tty?: boolean;
}

/** `policyascode setup`: the guided setup in a terminal, or with `--yes` and an answers file with no terminal at all. */
export async function setupCommand(opts: SetupCommandOptions): Promise<number> {
  if (opts.prompt) {
    for (const l of PROMPT.split('\n')) opts.io.out(l);
    return 0;
  }
  const { yes: _y, answers: _a, prompter: _p, assistant, answer, prompt: _q, ...rest } = opts;
  if (assistant) {
    if (opts.yes || opts.answers !== undefined) {
      opts.io.err('error: --assistant takes each answer with --answer, never --yes or an answers file');
      return 1;
    }
    return runAssistant({ cwd: opts.cwd, io: opts.io, ...(opts.places?.home ? { home: opts.places.home } : {}), given: answer ?? [], run: (prompter) => runSetup({ ...rest, prompter, assistant: true, nonInteractive: false }) });
  }
  if (answer?.length) {
    opts.io.err('error: --answer works with --assistant');
    return 1;
  }
  const nonInteractive = Boolean(opts.yes || opts.answers !== undefined);
  let prompter = opts.prompter;
  let review: SetupOptions['reviewAnswers'];
  if (!prompter) {
    if (nonInteractive) {
      let answers: Record<string, unknown> = {};
      if (opts.answers !== undefined) {
        const path = resolve(opts.cwd, opts.answers);
        if (!existsSync(path)) {
          opts.io.err(`error: the answers file ${opts.answers} does not exist`);
          return 1;
        }
        try {
          const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
          if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the top level must be an object');
          answers = raw as Record<string, unknown>;
        } catch (e) {
          opts.io.err(`error: the answers file ${opts.answers} is not valid JSON: ${(e as Error).message}`);
          return 1;
        }
      }
      prompter = answersPrompter(answers);
      if (answers.sources !== undefined) review = reviewAnswers(answers.sources);
    } else {
      const tty = opts.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
      if (!tty) {
        opts.io.err('error: setup asks questions, and there is no terminal. Run it with --yes to take the defaults, or --answers <file> to give the rest, or run it in a terminal.');
        return 1;
      }
      prompter = opts.io.screen ? screenPrompter(opts.io.screen) : consolePrompter();
    }
  }
  return runSetup({ ...rest, prompter, nonInteractive, ...(review ? { reviewAnswers: review } : {}) });
}
