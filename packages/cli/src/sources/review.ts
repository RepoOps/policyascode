import type { Io } from '../commands/shared.js';
import { SetupStopped, type Prompter } from '../setup/prompter.js';
import { esc, TerminalCancelled, type Screen } from '../ui/terminal.js';
import { discover } from './discover.js';
import type { Places } from './places.js';
import { handSource, mergeFound, readSourcesFile, SOURCES_PATH, writeSourcesFile, type SourcesFile } from './store.js';
import { KIND_LABEL, KIND_USE, KINDS, sourceId, sourceName, type Kind, type Source } from './types.js';

// The review step (wp-201 43.3): every found item is off until the person says yes, and the person can add and remove by hand.

export interface ReviewOptions {
  places: Places;
  io: Io;
  prompter: Prompter;
  /** True when answers come from a file: no loop of typed commands. */
  nonInteractive?: boolean;
  /** Answers given by name in a file: on, off, add and remove lists. */
  answers?: ReviewAnswers;
  /** Asked after the list is shown: the answers to apply. */
  choose?: () => Promise<ReviewAnswers>;
  env?: Record<string, string | undefined>;
}

export interface ReviewAnswers {
  on?: string[];
  off?: string[];
  add?: string[];
  remove?: string[];
}

export function listLines(sources: readonly Source[]): string[] {
  return sources.flatMap((s, i) => [
    `${String(i + 1).padStart(2)}  [${s.on ? 'x' : ' '}]  ${sourceName(s)}  (${KIND_LABEL[s.kind]}, ${s.product})`,
    `           read for: ${KIND_USE[s.kind].read}`,
  ]);
}

export const HELP_LINE = 'Type numbers to turn on or off, "add <path or address>", "remove <number>", "product <number> <name>", "why <number>", or "done".';

/** A source named by its number, its name or its stored place. */
export function findSource(sources: readonly Source[], word: string): number {
  const w = word.trim().toLowerCase();
  if (/^\d+$/.test(w)) return Number(w) >= 1 && Number(w) <= sources.length ? Number(w) - 1 : -1;
  const exact = sources.findIndex((s) => [s.at, sourceId(s)].some((x) => x.toLowerCase() === w));
  if (exact >= 0) return exact;
  // a name two sources share names neither, so a yes never lands on the wrong one
  const named = sources.flatMap((s, i) => (sourceName(s).toLowerCase() === w ? [i] : []));
  return named.length === 1 ? (named[0] as number) : -1;
}

function remove(file: SourcesFile, i: number): Source {
  const [s] = file.sources.splice(i, 1) as [Source];
  if (!file.removed.includes(sourceId(s))) file.removed.push(sourceId(s));
  return s;
}

/** `add [kind] <what>`: a kind word in front sets the kind. Returns what to say. */
function addByHand(p: Places, file: SourcesFile, text: string): string {
  const words = text.trim().split(/\s+/);
  const kind = words.length > 1 && (KINDS as readonly string[]).includes(words[0] as string) ? (words.shift() as Kind) : undefined;
  const got = handSource(p, words.join(' '), kind);
  if ('problem' in got) return `Not added: ${words.join(' ')}: ${got.problem}.`;
  const id = sourceId(got.source);
  file.removed = file.removed.filter((r) => r !== id);
  const have = file.sources.find((s) => sourceId(s) === id);
  if (have) have.on = true;
  else file.sources.push(got.source);
  return `${sourceName(got.source)} added and turned on.`;
}

/** One typed line. Returns false when the person is done. */
export function command(p: Places, file: SourcesFile, line: string, say: (s: string) => void): boolean {
  const [word = '', ...rest] = line.trim().split(/\s+/);
  const arg = rest.join(' ');
  const at = (w: string): number => {
    const i = findSource(file.sources, w);
    if (i < 0) say(`No source "${w}".`);
    return i;
  };
  if (word === '' || word === 'done') return false;
  if (word === 'add') say(addByHand(p, file, arg));
  else if (word === 'remove') {
    const i = at(arg);
    if (i >= 0) say(`${sourceName(remove(file, i))} removed from the list.`);
  } else if (word === 'why') {
    const i = at(arg);
    if (i >= 0) {
      const s = file.sources[i] as Source;
      say(`${sourceName(s)}: read for ${KIND_USE[s.kind].read}; the page shows ${KIND_USE[s.kind].shows}. Place: ${s.at}.`);
    }
  } else if (word === 'product') {
    const i = at(rest[0] ?? '');
    const name = rest.slice(1).join(' ').slice(0, 60);
    if (i >= 0 && name) (file.sources[i] as Source).product = name;
  } else {
    for (const w of line.split(/[\s,]+/).filter(Boolean)) {
      const i = at(w);
      if (i >= 0) (file.sources[i] as Source).on = !(file.sources[i] as Source).on;
    }
  }
  return true;
}

/** Turns sources on and off, adds and removes, from a file of answers. A source turns on only when it is named. */
export function applyAnswers(p: Places, file: SourcesFile, a: ReviewAnswers, say: (s: string) => void): void {
  for (const what of a.add ?? []) say(addByHand(p, file, what));
  for (const [words, on] of [[a.on, true], [a.off, false]] as const) {
    for (const w of words ?? []) {
      const i = findSource(file.sources, w);
      if (i < 0) say(`No source "${w}", so nothing was turned ${on ? 'on' : 'off'} for it.`);
      else (file.sources[i] as Source).on = on;
    }
  }
  for (const w of a.remove ?? []) {
    const i = findSource(file.sources, w);
    if (i >= 0) say(`${sourceName(remove(file, i))} removed from the list.`);
  }
}

export interface Reviewed {
  file: SourcesFile;
  /** Found on this run and not offered before. */
  fresh: Source[];
  wrote: boolean;
}

/** The same review as a list with boxes, at a terminal. */
async function reviewOnScreen(p: Places, file: SourcesFile, screen: Screen): Promise<void> {
  const say = (s: string) => screen.print(`  ${/^(Not added|No source)/.test(s) ? '{y|!}' : '{g|✓}'} ${esc(s)}`);
  try {
    for (;;) {
      if (file.sources.length) {
        const on = await screen.multiselect('What may the plan read?', file.sources.map((s, i) => ({
          value: String(i), label: esc(sourceName(s)), hint: `{d|${esc(KIND_LABEL[s.kind])}}`, details: [`{d|Read for}     ${esc(KIND_USE[s.kind].read)}`, `{d|The page shows}  ${esc(KIND_USE[s.kind].shows)}`, `{d|Place}        ${esc(s.at)}`],
        })), { lines: ['{d|Everything starts off. Only names were listed so far.}'], on: file.sources.flatMap((s, i) => (s.on ? [String(i)] : [])) });
        file.sources.forEach((s, i) => { s.on = on.includes(String(i)); });
      }
      const next = await screen.select('Anything to change in the list?', [
        { value: 'save', label: 'No, save it' }, { value: 'add', label: 'Add a folder, repo or website' }, { value: 'remove', label: 'Take one off the list', ...(file.sources.length ? {} : { disabled: 'the list is empty' }) },
      ]);
      if (next === 'save') return;
      if (next === 'add') {
        const what = await screen.text('Path or address');
        if (what) say(addByHand(p, file, what));
      } else say(`${sourceName(remove(file, Number(await screen.select('Which one?', file.sources.map((s, i) => ({ value: String(i), label: esc(sourceName(s)) }))))))} removed from the list.`);
    }
  } catch (e) {
    throw e instanceof TerminalCancelled ? new SetupStopped() : e;
  }
}

/** Lists what is there by name, lets the person choose, and writes openspec/sources.json. Opens no source. */
export async function reviewSources(o: ReviewOptions): Promise<Reviewed> {
  const { io, places: p } = o;
  const stored = readSourcesFile(p.root);
  for (const n of stored.notes) io.out(`note: ${n}`);
  const first = stored.sources.length === 0 && stored.removed.length === 0;
  const { file, fresh } = mergeFound(stored, discover(p, o.env ? { env: o.env } : {}).sources);
  const screen = o.nonInteractive || o.choose ? undefined : io.screen;
  io.out('Only names were listed. Nothing has been opened.');
  io.out('');
  if (file.sources.length === 0) io.out('No project files were found here. Add a folder, repo or website, or build from a blank plan.');
  if (!screen) for (const l of listLines(file.sources)) io.out(l);
  if (file.sources.length) io.out('A file or folder that has its own line is read only when that line is on, also when a folder or project that is on holds it.');
  if (!first && fresh.length) io.out(`${fresh.length} new item${fresh.length === 1 ? ' is' : 's are'} off until you turn ${fresh.length === 1 ? 'it' : 'them'} on: ${fresh.map(sourceName).join(', ')}.`);
  io.out('');
  if (o.answers) applyAnswers(p, file, o.answers, (s) => io.out(s));
  if (o.choose) {
    // the list is kept before the question, so the numbers the person answers with stay the same
    writeSourcesFile(p.root, file);
    applyAnswers(p, file, await o.choose(), (s) => io.out(s));
  }
  if (screen) await reviewOnScreen(p, file, screen);
  else if (!o.nonInteractive) {
    io.out(HELP_LINE);
    for (;;) {
      const line = await o.prompter.ask('sources.review', '>', 'done');
      const lines = line.split(';');
      let more = true;
      for (const l of lines) more = command(p, file, l, (s) => io.out(s)) && more;
      if (!more) break;
      for (const l of listLines(file.sources)) io.out(l);
    }
  }
  const on = file.sources.filter((s) => s.on);
  io.out(`${on.length} of ${file.sources.length} sources are on. ${on.length ? `They will be opened: ${on.map(sourceName).join(', ')}.` : 'Nothing will be read.'}`);
  const wrote = writeSourcesFile(p.root, file);
  io.out(wrote ? `Wrote ${SOURCES_PATH}.` : `${SOURCES_PATH} is already current.`);
  return { file, fresh, wrote };
}
