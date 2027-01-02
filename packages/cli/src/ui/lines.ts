import type { Io } from '../commands/shared.js';
import { createScreen, esc, type Screen, type TermOptions } from './terminal.js';

/** A command line inside a sentence, such as "policyascode build" or Run: policyascode migrate. */
const COMMAND = /(")((?:npx |npm (?:install|i) )[^"]+|policyascode [a-z][^"]*)(")|((?:Run|run|Then|then|To change it|To do it|To add them|To upgrade|To see one): )((?:npx )?policyascode [a-z][^.;]*)/g;

const commands = (text: string): string => {
  let out = '';
  let from = 0;
  for (const m of text.matchAll(COMMAND)) {
    out += esc(text.slice(from, m.index));
    out += m[2] !== undefined ? `{c|${esc(m[2])}}` : `${esc(m[4])}{c|${esc(m[5])}}`;
    from = m.index + m[0].length;
  }
  return out + esc(text.slice(from));
};

/** Words a line starts with, and how each looks at a terminal. The word goes only where the symbol says the same. */
const STARTS: [RegExp, (rest: string) => string][] = [
  [/^error: /, (t) => `{r|✗} ${commands(t)}`],
  [/^FAIL {2}/, (t) => `{r|✗} ${commands(t)}`],
  [/^(?:warning: |warn {1,2})/, (t) => `{y|!} ${commands(t)}`],
  [/^(?:ok {2,}|pass {2}|ok: )/, (t) => `{g|✓} ${commands(t)}`],
  [/^note: /, (t) => `{d|note: ${esc(t)}}`],
  [/^unchanged /, (t) => `{d|unchanged ${esc(t)}}`],
];

const DONE = /^(wrote|updated|added|accepted|restored|merged|connected)\b/i;

/**
 * The text a command prints, with color, for a terminal. It follows unified diffs, so their lines are green and red there and a
 * list that starts with a dash is not.
 */
export function lineStyler(): (line: string) => string {
  let inDiff = false;
  return (line) => {
    const pad = /^\s*/.exec(line)![0];
    const text = line.slice(pad.length);
    if (/^(--- |\+\+\+ |@@ )/.test(text)) {
      inDiff = true;
      return `${pad}{d|${esc(text)}}`;
    }
    if (inDiff) {
      if (text.startsWith('+')) return `${pad}{g|${esc(text)}}`;
      if (text.startsWith('-')) return `${pad}{r|${esc(text)}}`;
      if (text !== '' && line.startsWith(' ')) return `${pad}{d|${esc(text)}}`;
      inDiff = false;
    }
    for (const [re, draw] of STARTS) if (re.test(text)) return pad + draw(text.replace(re, '').trimStart());
    if (DONE.test(text)) return `${pad}{g|✓} ${commands(text)}`;
    if (/^-{3,}(?: +-{3,})*$/.test(text)) return `${pad}{d|${text}}`;
    if (text.length > 1 && text.length < 90 && text.endsWith(':') && pad === '') return `{b|${esc(text)}}`;
    return pad + commands(text);
  };
}

/** Commands whose output another program reads, or that a person copies as it is. They never get a screen or a color. */
const MACHINE = ['hook', 'mcp'];
const MACHINE_FLAGS = ['--json', '--assistant', '--prompt', '--version', '-v'];

/** The output of a run at a terminal, with its screen. Undefined when there is no person there, or the output is for a program. */
export function terminalIo(argv: readonly string[], o: TermOptions & { errors?: { isTTY?: boolean; write: (text: string) => unknown } } = {}): (Io & { screen: Screen }) | undefined {
  if (MACHINE.includes(argv[0] ?? '') || argv.some((a) => MACHINE_FLAGS.includes(a) || a.startsWith('--json='))) return undefined;
  const screen = createScreen(o);
  if (!screen) return undefined;
  const style = lineStyler();
  const show = (l: string) => l.split('\n').forEach((x) => screen.print(style(x)));
  // errors stay on stderr, and plain when it goes to a file
  const errors = o.errors ?? process.stderr;
  const err = (l: string) => l.split('\n').forEach((x) => void errors.write(`${errors.isTTY ? screen.paint(style(x)) : x}\n`));
  return { screen, out: show, err };
}
