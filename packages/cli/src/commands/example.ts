import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { canOpen, openFile } from '../shared/open.js';
import { packageRoot } from '../version.js';
import type { CommandOptions } from './shared.js';

/** The title of the example page. A file that holds it is an earlier copy of the example, and only such a file is replaced. */
export const EXAMPLE_TITLE = '<title>Mockup example: complete setup';

/** What to say wherever the example is offered, so it is never read as the output of this version. */
export const EXAMPLE_IS = 'a mockup with made up data, not what this version builds from your repo';

export interface ExampleOptions extends CommandOptions {
  /** Where to write the page. Left out, a new folder under the system temp folder. */
  out?: string;
  noOpen?: boolean;
  /** Seams for a test. */
  open?: (path: string) => void;
  tty?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** The source page as shipped in the package. */
export const examplePage = (): string => join(packageRoot(), 'example', 'complete-setup.html');

export type FeatureStatus = 'released' | 'next release' | 'planned' | 'needs an account';

/** One marked part of the example page: example/features.json holds them all, and it alone decides each mark. */
export interface Feature {
  id: string;
  part: string;
  status: FeatureStatus;
  /** The part also needs a hosted account, whatever its status. */
  needsAccount?: boolean;
  /** released: the version it shipped in. */
  shippedIn?: string;
  /** next release: the version that was current when it was marked. A version bump makes it out of date. */
  markedAfter?: string;
  /** A state column of a table, which says "released" in place of carrying no mark. */
  cell?: boolean;
  tasks: string[];
  /** What is and is not built, where the mark alone does not say it. Not drawn on the page. */
  note?: string;
  /** The text of the source page that ends where the marks of this part start. It occurs once. */
  after: string;
}

const CHIPS = {
  planned: '<span class="chip pl" title="Not in the package yet">planned</span>',
  next: '<span class="chip nr" title="Merged in the package and not in a release yet">built, not released</span>',
  account: '<span class="chip acct" title="Needs a hosted account">needs a PromptReports account</span>',
  released: '<span class="chip done">released</span>',
};

const chipsOf = (f: Feature): string => {
  const main = f.status === 'planned' ? CHIPS.planned : f.status === 'next release' ? CHIPS.next : f.status === 'released' && f.cell ? CHIPS.released : '';
  const account = f.needsAccount || f.status === 'needs an account' ? CHIPS.account : '';
  return [main, account].filter(Boolean).join(' ');
};

export const exampleFeatures = (): Feature[] => JSON.parse(readFileSync(join(packageRoot(), 'example', 'features.json'), 'utf8')) as Feature[];

/** The source page with the marks of each part replaced by what the manifest says. Throws when a part is not on the page. */
export function applyFeatures(page: string, features: Feature[]): string {
  const marks = /(?:<span class="chip (?:pl|nr|acct|done)"[^>]*>[^<]*<\/span>)(?: <span class="chip acct"[^>]*>[^<]*<\/span>)?/y;
  const spots = features.map((f) => {
    const found = page.indexOf(f.after);
    if (found < 0 || page.indexOf(f.after, found + 1) >= 0) throw new Error(`example part "${f.id}": its place is not on the page exactly once`);
    marks.lastIndex = found + f.after.length;
    const m = marks.exec(page);
    if (!m) throw new Error(`example part "${f.id}": the page has no mark there`);
    return { start: m.index, end: m.index + m[0].length, text: chipsOf(f) };
  });
  let out = '';
  let at = 0;
  for (const s of spots.sort((a, b) => a.start - b.start)) {
    out += page.slice(at, s.start) + s.text;
    at = s.end;
  }
  return out + page.slice(at);
}

/** The page `policyascode example` writes. */
export const renderExample = (): string => applyFeatures(readFileSync(examplePage(), 'utf8'), exampleFeatures());

/** Writes a copy of the example page and returns its path. Throws rather than replace a file that is not the example. */
export function writeExample(cwd: string, out?: string): string {
  const page = renderExample();
  const path = out === undefined ? join(mkdtempSync(join(tmpdir(), 'policyascode-example-')), 'example.html') : resolve(cwd, out);
  if (existsSync(path)) {
    if (statSync(path).isDirectory()) throw new Error(`${path} is a folder. Give --out a file name.`);
    if (!readFileSync(path, 'utf8').includes(EXAMPLE_TITLE)) throw new Error(`${path} already exists and is not the example page, so it is left as it is. Give --out another name.`);
  } else mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, page);
  return path;
}

/** `policyascode example`: writes the example of a complete setup and opens it. No network and no account. */
export function exampleCommand(opts: ExampleOptions): number {
  let path: string;
  try {
    path = writeExample(opts.cwd, opts.out);
  } catch (e) {
    opts.io.err(`error: ${(e as Error).message}`);
    return 1;
  }
  opts.io.out(`Wrote the example of a complete setup: ${path}`);
  opts.io.out(`It is ${EXAMPLE_IS}. Parts marked on the page are planned, not released yet or need an account.`);
  if (opts.noOpen) return 0;
  if (canOpen(opts.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY), opts.env ?? process.env)) (opts.open ?? openFile)(path);
  else opts.io.out('Not opened: there is no terminal, or this is a CI run. Open the file in a browser.');
  return 0;
}
