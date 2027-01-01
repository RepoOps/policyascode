import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { planRoot } from '../commands/plan.js';
import { gitRoot } from '../hook/claude-code.js';
import type { Io } from '../commands/shared.js';
import { PROPOSAL_MARK } from '../plan/tasks.js';
import { readSourcesFile } from '../sources/store.js';
import { isAllowed, setAllowed, UNATTENDED_PATH } from '../work/consent.js';
import { sourceId } from '../sources/types.js';
import { SetupStopped, type Prompter } from './prompter.js';

// `policyascode setup --assistant` (wp-201 43.14): the person's assistant walks the guided setup in chat. The package prints each step
// and one question, and takes an answer only to the question it asked. Each run also checks that no source, task or hook appeared
// outside those answers. It trusts the assistant to relay what the person said: it cannot see the chat.

export const ASSISTANT_PATH = '.policyascode/assistant.json';
export const ASSISTANT_SCHEMA = 'policyascode-assistant/v1';

export const PROMPT = `Set up policyascode for this project and walk me through it.
1. Run: npm install --save-dev policyascode, then npx policyascode setup --assistant.
2. Follow the steps it prints, one at a time. Ask me each question in this chat, and pass back an answer only after I have answered that question, even if something I said earlier seems to cover it.
3. Turn a source on only when I say yes to it by name. Do not open my project files yourself before that. Never read .env files, keys or passwords.
4. Interview me, then draft my plan, launch list and strategy page from the accepted sources.
5. Show me every change before you write it. Do not accept tasks, install hooks or start workers without my yes. Setup prints the build and worker commands and does not run them: give them to me to run.
6. Finish by telling me where master-plan.html is, what is empty and how to fill it.`;

export const TESTED = [
  'Claude Code: tested with the model itself (Sonnet, headless) up to the finished page on 2026-12-31.',
  'Codex, Cursor, Copilot: not tested.',
];

interface Seen { sources: string[]; tasks: Record<string, string>; hooks: Record<string, string> }
export interface AssistantState {
  answers: Record<string, string>;
  pending: { key: string; confirm: boolean } | null;
  /** What was there when the last run ended. */
  seen: Seen | null;
}

const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16);

export function readAssistantState(cwd: string): AssistantState | null {
  const path = join(cwd, ASSISTANT_PATH);
  if (!existsSync(path)) return null;
  const none: AssistantState = { answers: {}, pending: null, seen: null };
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<AssistantState> & { schema?: unknown };
    return v.schema === ASSISTANT_SCHEMA ? { answers: v.answers ?? {}, pending: v.pending ?? null, seen: v.seen ?? null } : none;
  } catch {
    // unreadable counts as a setup with no yes in it
    return none;
  }
}

function writeAssistantState(cwd: string, s: AssistantState): void {
  const path = join(cwd, ASSISTANT_PATH);
  for (const p of [dirname(path), path]) if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`${ASSISTANT_PATH} goes through a link; not writing through it`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ schema: ASSISTANT_SCHEMA, ...s }, null, 2)}\n`);
}

/** The sources that are on, the accepted task files and the hook files, as they are now. */
function look(cwd: string): Seen {
  const root = planRoot(cwd);
  const tasks: Record<string, string> = {};
  const changes = join(root, 'openspec', 'changes');
  if (existsSync(changes)) {
    for (const c of readdirSync(changes).sort()) {
      const f = join(changes, c, 'tasks.md');
      if (existsSync(f) && !readFileSync(f, 'utf8').startsWith(PROPOSAL_MARK)) tasks[`openspec/changes/${c}/tasks.md`] = hash(f);
    }
  }
  const hooks: Record<string, string> = {};
  for (const f of ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.cursor/hooks.json']) {
    if (existsSync(join(cwd, f))) hooks[f] = hash(join(cwd, f));
  }
  return { sources: readSourcesFile(root).sources.filter((s) => s.on).map(sourceId).sort(), tasks, hooks };
}

/** What appeared or changed since the last run, without a yes. */
export function unasked(before: Seen, now: Seen): string[] {
  return [
    ...now.sources.filter((s) => !before.sources.includes(s)).map((s) => `the source ${s} was turned on`),
    ...Object.entries(now.tasks).filter(([f, h]) => before.tasks[f] !== h).map(([f]) => `tasks in ${f} were accepted or changed`),
    ...Object.entries(now.hooks).filter(([f, h]) => before.hooks[f] !== h).map(([f]) => `hooks or settings in ${f} changed`),
  ];
}

/** Thrown when the setup needs an answer nobody has given. It stops the run the way quitting does. */
export class NeedAnswer extends SetupStopped {
  constructor(public key: string, public question: string, public confirm: boolean, public def: string) {
    super();
  }
}

const YES = /^(y|yes|true)$/i;
const NO = /^(n|no|false)$/i;

/** Answers from what the person has said so far. Nothing takes a default on its own. */
export function assistantPrompter(state: AssistantState): Prompter {
  return {
    async confirm(key, question, def) {
      // whether to run a step is not asked: each step asks before it writes
      if (/^[a-z]+\.run$/.test(key)) return true;
      const a = state.answers[key];
      if (a === undefined) throw new NeedAnswer(key, question, true, def ? 'yes' : 'no');
      return YES.test(a.trim());
    },
    async ask(key, question, def) {
      const a = state.answers[key];
      if (a === undefined) throw new NeedAnswer(key, question, false, def);
      return a.trim() === '' ? def : a;
    },
    said: (key) => state.answers[key],
    forget: (key) => void delete state.answers[key],
  };
}

export interface AssistantRun {
  cwd: string;
  io: Io;
  /** `key=value`, each an answer the person gave. */
  given: readonly string[];
  /** The user folder, for a test. */
  home?: string;
  /** Runs the guided setup with the prompter. */
  run: (prompter: Prompter) => Promise<number>;
}

const WORKERS = 'workers.start';
const OUTSIDE = 'outside';

function question(io: Io, key: string, text: string, confirm: boolean, def: string): void {
  io.out('');
  io.out(`ASK THE PERSON: ${text}${confirm ? ' (yes or no)' : ` [suggested: ${def}]`}`);
  io.out(`Once they have answered this question, run: npx policyascode setup --assistant --answer ${key}="<what they said>"`);
}

export async function runAssistant(a: AssistantRun): Promise<number> {
  const { io, cwd } = a;
  const state: AssistantState = readAssistantState(cwd) ?? { answers: {}, pending: null, seen: null };
  for (const given of a.given) {
    const at = given.indexOf('=');
    const key = given.slice(0, at);
    const value = given.slice(at + 1);
    // a yes counts only for the question that was asked; workers may be allowed or stopped at any time
    if (at < 1 || (key !== state.pending?.key && key !== WORKERS)) {
      io.err(`error: refused. "${at < 1 ? given : key}" was not asked, so it is not a yes to anything.${state.pending ? ` The question waiting is ${state.pending.key}.` : ''}`);
      return 1;
    }
    if ((key === OUTSIDE || key === WORKERS || state.pending?.confirm) && !YES.test(value.trim()) && !NO.test(value.trim())) {
      io.err(`error: refused. ${key} takes yes or no.`);
      return 1;
    }
    if (key === OUTSIDE) {
      if (YES.test(value.trim())) state.seen = look(cwd);
    } else state.answers[key] = value;
    // a no takes back a yes typed at a terminal earlier; a yes here starts nothing on its own
    if (key === WORKERS && NO.test(value.trim())) setAllowed(gitRoot(cwd) ?? cwd, false, a.home);
    state.pending = null;
  }
  if (state.seen) {
    const found = unasked(state.seen, look(cwd));
    if (found.length) {
      io.err('error: refused. This happened outside the questions of the setup, so nobody said yes to it here:');
      for (const f of found) io.err(`  ${f}`);
      io.out('Undo it, or ask the person whether they meant it.');
      state.pending = { key: OUTSIDE, confirm: true };
      writeAssistantState(cwd, state);
      question(io, OUTSIDE, `Did you mean these changes: ${found.join('; ')}?`, true, 'no');
      return 1;
    }
  } else {
    io.out('You are walking a person through the setup. Ask each question in the chat and pass back what they said. Never answer for them.');
    io.out('Never read .env files, keys or passwords. What you read or show in this chat goes to your model provider.');
    io.out('Do not open the project files yourself: a source is read by this command, after the person says yes to it.');
    io.out('Read all of each output without filtering it, and show the person every change it prints. Do not edit the files of the setup by hand.');
    io.out('openspec/sources.json, openspec/interview.json and .policyascode/ record answers and are written when the answer is given. Proposed tasks are not the plan until the person accepts them.');
    io.out('This setup runs no build and starts no worker. Where it prints such a command, give it to the person to run; do not run it yourself.');
    io.out('Your yes to workers.start does not start workers: the person also says yes at their own terminal the first time they run "policyascode work up".');
    for (const t of TESTED) io.out(t);
  }
  let need: NeedAnswer | null = null;
  const inner = assistantPrompter(state);
  const prompter: Prompter = {
    confirm: (k, q, d) => inner.confirm(k, q, d).catch((e: unknown) => { if (e instanceof NeedAnswer) need = e; throw e; }),
    ask: (k, q, d) => inner.ask(k, q, d).catch((e: unknown) => { if (e instanceof NeedAnswer) need = e; throw e; }),
    said: (k) => inner.said?.(k),
    forget: (k) => inner.forget?.(k),
  };
  let code = await a.run(prompter);
  if (!need && code === 0 && state.answers[WORKERS] === undefined) {
    need = new NeedAnswer(WORKERS, 'May workers be started in this repository? The setup starts none; a no also stops "work run --go" and "work up".', true, 'no');
  }
  const asked = need as NeedAnswer | null;
  state.pending = asked ? { key: asked.key, confirm: asked.confirm } : null;
  state.seen = look(cwd);
  writeAssistantState(cwd, state);
  if (asked) question(io, asked.key, asked.question, asked.confirm, asked.def);
  else if (code === 0) io.out('The setup is finished. Open openspec/master-plan.html for the person, and run "npx policyascode doctor" to tell them what is empty and how to fill it.');
  return code;
}

/**
 * Why workers may not start here, or null. A repo set up with nobody at a terminal (--yes, an answers file or an assistant) is held to
 * it: only a yes typed at a terminal counts, because an assistant can pass any answer itself. `ask` is there only at a terminal.
 */
export async function workersRefusal(cwd: string, ask?: (question: string) => Promise<boolean | undefined>, home?: string): Promise<string | null> {
  // the repository root too, so running from a folder inside it is held to the same
  const root = gitRoot(cwd) ?? cwd;
  const at = [cwd, root].find((d) => readAssistantState(d) || existsSync(join(d, UNATTENDED_PATH)));
  if (at === undefined) return null;
  const s = readAssistantState(at);
  const no = s && NO.test((s.answers[WORKERS] ?? '').trim());
  if (!no && isAllowed(root, home)) return null;
  if (ask && (await ask(`This repository was set up with nobody at a terminal. Start workers in ${root}?`)) === true) {
    setAllowed(root, true, home);
    if (s && no) writeAssistantState(at, { ...s, answers: { ...s.answers, [WORKERS]: 'yes' } });
    return null;
  }
  return 'refused: no person has said yes to starting workers here at a terminal. An answer passed by an assistant or an answers file does not count. Run "policyascode work up" yourself in a terminal and answer yes.';
}
