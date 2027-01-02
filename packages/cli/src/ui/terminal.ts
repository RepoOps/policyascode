import { emitKeypressEvents } from 'node:readline';
import { release } from 'node:os';

// The shared terminal module (PromptReports wp-201 44.103). policyascode draws its screens with it, and the promptreports
// package loads it from policyascode/dist/terminal.js, so both look the same. No dependency: it is bundled into a CLI that has none.
//
// A screen exists only when a person is at a terminal. Pipes, TERM=dumb, CI and a shell an agent runs get no screen, so a command
// prints its plain text there. NO_COLOR at a terminal keeps the screens and drops the color. Every color has a symbol or a word.
//
// Text is written in a small markup: {g|ok} {r|fail} {y|warning} {c|command or selection} {d|detail} {b|bold}. Anything read from a
// file, a server or a person goes through esc() first, which also takes out control characters.

export type Style = 'g' | 'r' | 'y' | 'c' | 'd' | 'b';

/** Variables an agent sets in the shell it runs commands in. Such a run gets plain text and no question. */
export const AGENT_VARS = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'GEMINI_CLI', 'DEVIN_SESSION_ID',
  'COPILOT_AGENT', 'OPENCODE', 'AIDER_SESSION', 'FACTORY_SESSION_ID', 'FACTORY_PROJECT_DIR', 'FACTORY_SESSION_ORIGIN', 'DROID_PROJECT_DIR', 'DROID_PARENT_SESSION_ID',
] as const;

type Env = Record<string, string | undefined>;

export interface TermInput extends NodeJS.EventEmitter {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?: (on: boolean) => unknown;
  resume: () => unknown;
  pause: () => unknown;
}

export interface TermOutput {
  isTTY?: boolean;
  columns?: number;
  write: (text: string) => unknown;
  getColorDepth?: (env?: object) => number;
}

export interface TermOptions {
  env?: Env;
  input?: TermInput;
  output?: TermOutput;
  platform?: NodeJS.Platform;
  osRelease?: string;
}

/** The person pressed Ctrl+C, Esc or q, or the input ended. The terminal is already put back. */
export class TerminalCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

/** True when a person is at a terminal that can draw: not a pipe, not TERM=dumb, not CI and not an agent's shell. */
export function hasPerson(o: TermOptions = {}): boolean {
  const env = o.env ?? process.env;
  const input = o.input ?? process.stdin;
  const output = o.output ?? process.stdout;
  if (!input.isTTY || !output.isTTY) return false;
  if (env.TERM === 'dumb' || env.CI) return false;
  return !AGENT_VARS.some((v) => env[v]);
}

export type ColorLevel = 0 | 16 | 256 | 24;

/** How much color to use. Zero with NO_COLOR (no-color.org: set and not empty). */
export function colorLevel(o: TermOptions = {}): ColorLevel {
  const env = o.env ?? process.env;
  const output = o.output ?? process.stdout;
  if (env.NO_COLOR || env.TERM === 'dumb') return 0;
  const depth = output.getColorDepth ? output.getColorDepth(env) : 4;
  return depth >= 24 ? 24 : depth >= 8 ? 256 : 16;
}

/** True when the terminal can show the symbols. Otherwise each has a plain letter form. */
export function hasSymbols(o: TermOptions = {}): boolean {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  if (platform === 'win32') {
    if (env.WT_SESSION || env.TERM_PROGRAM || env.TERMINAL_EMULATOR || env.ConEmuTask || /xterm|alacritty/.test(env.TERM ?? '')) return true;
    // Windows 11 opens a console in Windows Terminal, which does not always set WT_SESSION
    return Number((o.osRelease ?? release()).split('.')[2] ?? 0) >= 22000;
  }
  if (env.TERM === 'linux') return false;
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  return locale ? /utf-?8/i.test(locale) : platform === 'darwin';
}

// the colors of the approved mockup, then the nearest of 256, then the 16 every terminal has. Bold is the terminal's own text
// color, because the mockup's white would vanish on a light background.
const CODES: Record<Exclude<Style, 'b'>, { rgb: string; c256: number; c16: number }> = {
  g: { rgb: '95;211;141', c256: 78, c16: 32 },
  r: { rgb: '255;123;114', c256: 210, c16: 31 },
  y: { rgb: '242;193;78', c256: 221, c16: 33 },
  c: { rgb: '98;200;232', c256: 80, c16: 36 },
  d: { rgb: '139;144;150', c256: 245, c16: 90 },
};

const PLAIN: Record<string, string> = {
  '✓': '+', '✗': 'x', '›': '>', '◼': '[x]', '◻': '[ ]', '◐': '*', '◓': '*', '◑': '*', '◒': '*', '·': '-', '→': '->', '█': '#', '░': '.', '↑': 'up', '↓': 'down',
};

const OPEN = '\uE000';
const CLOSE = '\uE001';
const BAR = '\uE002';

/** Text from outside, safe to put in a screen: no control characters, no escape sequences and no markup. */
export function esc(text: unknown): string {
  return String(text)
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])/g, '')
    .replace(/\t/g, '  ')
    .replace(/\r?\n/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\uE000-\uE002]/g, '')
    .replace(/\{/g, OPEN)
    .replace(/\}/g, CLOSE)
    .replace(/\|/g, BAR);
}

interface Cell {
  ch: string;
  style: string;
  w: number;
}

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const ZERO = /\p{M}|\u200d|[\ufe00-\ufe0f]/u;

function cells(markup: string, symbols: boolean): Cell[] {
  const out: Cell[] = [];
  const stack: string[] = [];
  const chars = Array.from(markup);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === '{' && chars[i + 2] === '|' && 'grycdb'.includes(chars[i + 1]!)) {
      stack.push(chars[i + 1]!);
      i += 2;
    } else if (c === '}' && stack.length) stack.pop();
    else {
      const real = c === OPEN ? '{' : c === CLOSE ? '}' : c === BAR ? '|' : c;
      for (const ch of symbols ? [real] : Array.from(PLAIN[real] ?? real)) out.push({ ch, style: stack.join(''), w: ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1 });
    }
  }
  return out;
}

function sgr(style: string, level: ColorLevel): string {
  if (!style || !level) return '';
  const color = [...style].reverse().find((s) => s !== 'b') as Exclude<Style, 'b'> | undefined;
  const parts: string[] = [];
  if (style.includes('b')) parts.push('1');
  if (color) {
    const c = CODES[color];
    parts.push(level === 24 ? `38;2;${c.rgb}` : level === 256 ? `38;5;${c.c256}` : String(c.c16));
  }
  return `\u001b[${parts.join(';')}m`;
}

function draw(line: Cell[], level: ColorLevel): string {
  let out = '';
  let now = '';
  for (const c of line) {
    const want = sgr(c.style, level);
    if (want !== now) {
      if (now) out += '\u001b[0m';
      out += want;
      now = want;
    }
    out += c.ch;
  }
  return now ? `${out}\u001b[0m` : out;
}

const size = (line: Cell[]) => line.reduce((n, c) => n + c.w, 0);

/** Breaks a line at spaces so it fits, and indents what follows to where its text starts. */
function wrap(line: Cell[], width: number): Cell[][] {
  const out: Cell[][] = [];
  let rest = line;
  let lead = 0;
  while (lead < line.length && line[lead]!.ch === ' ') lead++;
  if (lead > width / 2) lead = 0;
  while (size(rest) > width) {
    let used = 0;
    let cut = 0;
    let space = -1;
    while (cut < rest.length && used + rest[cut]!.w <= width) {
      used += rest[cut]!.w;
      if (rest[cut]!.ch === ' ' && cut > lead) space = cut;
      cut++;
    }
    const at = rest[cut]?.ch === ' ' ? cut : space > 0 ? space : Math.max(cut, 1);
    out.push(rest.slice(0, at));
    let from = at;
    while (rest[from]?.ch === ' ') from++;
    if (from >= rest.length) return out;
    rest = [...Array.from({ length: lead }, () => ({ ch: ' ', style: '', w: 1 })), ...rest.slice(from)];
  }
  out.push(rest);
  return out;
}

export interface Choice<T extends string = string> {
  value: T;
  label: string;
  /** Short text after the label, such as what happens. Markup. */
  hint?: string;
  /** Why it cannot be picked. The row is shown and the cursor skips it. */
  disabled?: string;
  /** More about this row, shown by d. Lines of markup. */
  details?: string[];
}

export interface AskOptions {
  /** Lines of markup under the question. */
  lines?: string[];
  /** Shown by d, for the whole question. */
  details?: string[];
}

interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

export interface Screen {
  readonly color: ColorLevel;
  readonly width: number;
  /** Markup to terminal text, one string per line, not wrapped. */
  paint(markup: string): string;
  print(markup: string): void;
  /** One choice. The row `start` names is selected first, so enter takes the safe answer. `quick` maps a letter to a row. */
  select<T extends string>(question: string, choices: Choice<T>[], o?: AskOptions & { start?: T; quick?: Record<string, T> }): Promise<T>;
  /** Any number of choices. `on` lists the rows that start picked. */
  multiselect<T extends string>(question: string, choices: Choice<T>[], o?: AskOptions & { on?: T[] }): Promise<T[]>;
  /** Yes or no as two rows. The default row is selected first, and y and n work too. */
  confirm(question: string, o?: AskOptions & { start?: boolean; yes?: string; no?: string }): Promise<boolean>;
  /** A typed line. Enter on nothing gives `start`. */
  text(question: string, o?: AskOptions & { start?: string }): Promise<string>;
  /** A typed or pasted secret. Only stars and its length are drawn. */
  secret(question: string, o?: AskOptions): Promise<string>;
  /** Waits for enter, or one of `keys`. Returns "enter" or the key. */
  key(markup: string, keys?: string[]): Promise<string>;
  /** Shows a turning mark next to `markup` (text, or a function drawn again each turn) until `work` settles. A key of `keys` runs its function; q and Ctrl+C reject. */
  wait<T>(markup: string | (() => string), work: Promise<T>, keys?: Record<string, () => void>): Promise<T>;
}

/** The screen for this terminal, or undefined when nobody is at one. */
export function createScreen(o: TermOptions = {}): Screen | undefined {
  if (!hasPerson(o)) return undefined;
  const input: TermInput = o.input ?? process.stdin;
  const output: TermOutput = o.output ?? process.stdout;
  const level = colorLevel(o);
  const symbols = hasSymbols(o);
  const width = () => Math.max(20, (output.columns || 80) - 1);
  const lay = (markup: string) => markup.split('\n').flatMap((l) => wrap(cells(l, symbols), width()));
  const paint = (markup: string) => markup.split('\n').map((l) => draw(cells(l, symbols), level)).join('\n');
  const print = (markup: string) => void output.write(`${paint(markup)}\n`);

  /**
   * Draws `frame()` and redraws it on every key until `onKey` returns a value. What is left on the terminal is `done(value)`,
   * so a finished question takes one line.
   */
  const ask = <T>(frame: () => string, onKey: (k: Key, redraw: () => void) => { value: T } | undefined, done: (v: T) => string, tick?: { every: number; until: Promise<{ value: T }> }): Promise<T> =>
    new Promise((resolve, reject) => {
      let drawn = 0;
      let over = false;
      const clear = () => {
        if (drawn) output.write(`\u001b[${drawn}A\r\u001b[0J`);
        drawn = 0;
      };
      const redraw = () => {
        if (over) return;
        const lines = lay(frame());
        clear();
        output.write(lines.map((l) => `${draw(l, level)}\n`).join(''));
        drawn = lines.length;
      };
      const wasRaw = Boolean(input.isRaw);
      const restore = () => {
        over = true;
        input.removeListener('keypress', press);
        input.removeListener('end', ended);
        process.removeListener('exit', showCursor);
        if (timer) clearInterval(timer);
        input.setRawMode?.(wasRaw);
        input.pause();
        showCursor();
      };
      const showCursor = () => void output.write('\u001b[?25h');
      const cancel = () => {
        if (over) return;
        restore();
        reject(new TerminalCancelled());
      };
      const finish = (v: T) => {
        if (over) return;
        clear();
        restore();
        const text = done(v);
        if (text) print(text);
        resolve(v);
      };
      const press = (s: string | undefined, key: Key | undefined) => {
        if (over) return;
        const k: Key = { ...(key ?? {}), ...(s !== undefined ? { sequence: s } : {}) };
        if (k.ctrl && (k.name === 'c' || k.name === 'd')) return cancel();
        try {
          const r = onKey(k, redraw);
          if (r) finish(r.value);
        } catch (e) {
          if (e instanceof TerminalCancelled) return cancel();
          restore();
          reject(e as Error);
        }
      };
      const ended = () => cancel();
      const timer = tick ? setInterval(redraw, tick.every) : undefined;
      emitKeypressEvents(input as NodeJS.ReadableStream);
      input.setRawMode?.(true);
      input.on('keypress', press);
      input.once('end', ended);
      process.once('exit', showCursor);
      input.resume();
      output.write('\u001b[?25l');
      redraw();
      tick?.until.then((r) => finish(r.value), (e) => {
        if (over) return;
        clear();
        restore();
        reject(e as Error);
      });
    });

  const stop = (k: Key) => {
    if (k.name === 'escape' || k.sequence === 'q') throw new TerminalCancelled();
  };
  const isEnter = (k: Key) => k.name === 'return' || k.name === 'enter';

  /** The rows of a list, with the cursor row in view when there are more than fit. */
  const rows = <T extends string>(choices: Choice<T>[], at: number, box?: Set<T>): string[] => {
    const wide = Math.max(...choices.map((c) => size(cells(c.label, symbols))));
    const max = 12;
    const from = choices.length > max ? Math.min(Math.max(0, at - 5), choices.length - max) : 0;
    const out = choices.slice(from, from + max).map((c, j) => {
      const i = from + j;
      const here = i === at;
      const label = `${here ? '› ' : '  '}${box ? `${box.has(c.value) ? '◼' : '◻'} ` : ''}${c.label}`;
      const tail = c.disabled ? `{d|${c.disabled}}` : (c.hint ?? '');
      const gap = tail ? ' '.repeat(wide - size(cells(c.label, symbols)) + 3) : '';
      return `  ${here ? `{c|${label}}` : c.disabled ? `{d|${label}}` : label}${gap}${tail}`;
    });
    if (from > 0) out.unshift(`  {d|  ↑ ${from} more}`);
    if (from + max < choices.length) out.push(`  {d|  ↓ ${choices.length - from - max} more}`);
    return out;
  };

  const list = <T extends string, R>(question: string, choices: Choice<T>[], opts: AskOptions, start: number, box: Set<T> | undefined, take: (at: number) => R, said: (r: R) => string, quick?: (k: Key) => R | undefined): Promise<R> => {
    if (!choices.some((c) => !c.disabled)) return Promise.reject(new Error('no choice can be picked'));
    const step = (from: number, by: number) => {
      let i = from;
      do i = (i + by + choices.length) % choices.length;
      while (choices[i]!.disabled);
      return i;
    };
    let at = choices[start] && !choices[start]!.disabled ? start : step(-1 + choices.length, 1);
    let open = false;
    const more = () => choices[at]!.details ?? opts.details;
    const frame = () => {
      const det = more();
      if (open && det) return [`{b|${choices[at]!.details ? choices[at]!.label : question}}`, '', ...det.map((l) => `  ${l}`), '', '  {d|esc back}'].join('\n');
      const keys = [box ? 'space pick' : '', box ? 'enter go on' : 'enter pick', det ? 'd details' : '', 'q quit'].filter(Boolean).join(' · ');
      return [`{b|${question}}`, ...(opts.lines ?? []).map((l) => `  ${l}`), '', ...rows(choices, at, box), '', `  {d|${keys}}`].join('\n');
    };
    return ask<R>(frame, (k, redraw) => {
      if (open) {
        if (k.name === 'escape' || k.sequence === 'd' || isEnter(k) || k.sequence === 'q') open = false;
        redraw();
        return undefined;
      }
      const q = quick?.(k);
      if (q !== undefined) return { value: q };
      stop(k);
      if (k.name === 'up' || k.sequence === 'k') at = step(at, -1);
      else if (k.name === 'down' || k.sequence === 'j' || k.name === 'tab') at = step(at, 1);
      else if (k.sequence === 'd' && more()) open = true;
      else if (box && (k.name === 'space' || k.sequence === ' ')) {
        const v = choices[at]!.value;
        if (!box.delete(v)) box.add(v);
      } else if (isEnter(k)) return { value: take(at) };
      redraw();
      return undefined;
    }, said);
  };

  const line = (question: string, opts: AskOptions & { start?: string }, hidden: boolean): Promise<string> => {
    let typed: string[] = [];
    const frame = () => {
      const shown = hidden ? '*'.repeat(Math.min(typed.length, 40)) : esc(typed.join(''));
      const tail = hidden ? (typed.length ? `  {d|${typed.length} characters}` : '') : !typed.length && opts.start ? `{d|${esc(opts.start)}}` : '';
      return [`{c|?} {b|${question}}`, ...(opts.lines ?? []).map((l) => `  ${l}`), '', `  {c|›} ${shown}${tail}`, '', '  {d|enter go on · esc quit}'].join('\n');
    };
    return ask<string>(frame, (k, redraw) => {
      if (isEnter(k)) {
        const v = typed.join('').trim();
        typed = [];
        return { value: v === '' ? (opts.start ?? '') : v };
      }
      if (k.name === 'escape') throw new TerminalCancelled();
      if (k.name === 'backspace') typed.pop();
      else if (k.ctrl && k.name === 'u') typed = [];
      else if (!k.ctrl && !k.meta && k.sequence && !/[\u0000-\u001f\u007f]/.test(k.sequence)) typed.push(...Array.from(k.sequence));
      redraw();
      return undefined;
    }, (v) => (hidden ? `{g|✓} ${question}  {d|${v.length} characters, not shown}` : `{g|✓} ${question}  {d|${esc(v) || 'left empty'}}`));
  };

  return {
    color: level,
    get width() {
      return width();
    },
    paint,
    print,
    select: (question, choices, opts = {}) =>
      list(question, choices, opts, opts.start === undefined ? 0 : choices.findIndex((c) => c.value === opts.start), undefined, (at) => choices[at]!.value, (v) => `{g|✓} ${question}  {d|${choices.find((c) => c.value === v)!.label}}`, (k) => opts.quick?.[k.sequence ?? '']),
    multiselect: <T extends string>(question: string, choices: Choice<T>[], opts: AskOptions & { on?: T[] } = {}) => {
      const box = new Set<T>((opts.on ?? []).filter((v) => choices.some((c) => c.value === v && !c.disabled)));
      return list<T, T[]>(question, choices, opts, 0, box, () => choices.filter((c) => box.has(c.value)).map((c) => c.value), (v) => `{g|✓} ${question}  {d|${v.length ? choices.filter((c) => v.includes(c.value)).map((c) => c.label).join(', ') : 'none'}}`);
    },
    confirm: (question, opts = {}) => {
      const yes = { value: 'yes' as const, label: opts.yes ?? 'Yes' };
      const no = { value: 'no' as const, label: opts.no ?? 'No' };
      // the row that starts selected is drawn first, as in the mockup
      const choices: Choice<'yes' | 'no'>[] = opts.start ? [yes, no] : [no, yes];
      return list<'yes' | 'no', boolean>(question, choices, opts, 0, undefined, (at) => choices[at]!.value === 'yes', (v) => `{g|✓} ${question}  {d|${v ? yes.label : no.label}}`, (k) => (k.sequence === 'y' ? true : k.sequence === 'n' ? false : undefined));
    },
    text: (question, opts = {}) => line(question, opts, false),
    secret: (question, opts = {}) => line(question, opts, true),
    key: (markup, keys = []) =>
      ask<string>(() => markup, (k) => {
        if (k.sequence !== undefined && keys.includes(k.sequence)) return { value: k.sequence };
        stop(k);
        return isEnter(k) ? { value: 'enter' } : undefined;
      }, () => ''),
    wait: <T>(markup: string | (() => string), work: Promise<T>, keys: Record<string, () => void> = {}) => {
      const turn = ['◐', '◓', '◑', '◒'];
      let n = 0;
      return ask<T>(() => `  {c|${turn[n++ % 4]}} ${typeof markup === 'function' ? markup() : markup}`, (k) => {
        const run = k.sequence !== undefined ? keys[k.sequence] : undefined;
        if (run) run();
        else stop(k);
        return undefined;
      }, () => '', { every: 160, until: work.then((value) => ({ value })) });
    },
  };
}

/** A bar of 20 cells for a share from 0 to 1. */
export function bar(share: number, style: Style, cellsWide = 20): string {
  const full = share > 0 ? Math.min(cellsWide, Math.max(1, Math.round(share * cellsWide))) : 0;
  return `{${style}|${'█'.repeat(full)}${'░'.repeat(cellsWide - full)}}`;
}

/** The nearest of `words` to a mistyped one, or undefined when none is close. */
export function nearest(word: string, words: readonly string[]): string | undefined {
  const a = word.toLowerCase();
  let best: string | undefined;
  let least = Math.max(1, Math.floor(a.length / 3)) + 1;
  for (const w of words) {
    const b = w.toLowerCase();
    // edit distance, where two swapped letters count as one
    const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array.from({ length: b.length }, () => 0)]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) {
        d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
      }
    if (d[a.length]![b.length]! < least) {
      least = d[a.length]![b.length]!;
      best = w;
    }
  }
  return best;
}
