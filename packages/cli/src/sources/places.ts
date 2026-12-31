import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { secretPath } from './safe.js';

// Where a source may be, and the git reads that go with it. Nothing here opens a file.

/** The git reads. A test passes its own, so no process starts. */
export interface GitProvider {
  /** The GitHub remote of the repo at `dir` as owner/name, or null. */
  remote(dir: string): string | null;
  /** Which of `paths` (relative to `dir`) git ignores. Empty when `dir` is in no repo. */
  ignored(dir: string, paths: readonly string[]): Set<string>;
}

const git = (dir: string, args: string[], input?: string): { status: number | null; stdout: string } => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 20_000, ...(input === undefined ? {} : { input }) });
  return { status: r.status, stdout: r.stdout ?? '' };
};

export const realGit: GitProvider = {
  remote(dir) {
    const r = git(dir, ['remote', 'get-url', 'origin']);
    return r.status === 0 ? (/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(r.stdout)?.[1] ?? null) : null;
  },
  ignored(dir, paths) {
    if (!paths.length) return new Set();
    const r = git(dir, ['check-ignore', '--stdin', '-z'], `${paths.join('\0')}\0`);
    return new Set(r.stdout.split('\0').filter(Boolean));
  },
};

export interface Places {
  /** The project folder the setup runs in. */
  root: string;
  /** The user folder. */
  home: string;
  git: GitProvider;
}

export const places = (root: string, o: Partial<Omit<Places, 'root'>> = {}): Places => ({ root: resolve(root), home: resolve(o.home ?? homedir()), git: o.git ?? realGit });

const real = (p: string): string => {
  try { return realpathSync(p); } catch { return resolve(p); }
};

/** True when `p` is `base` or under it. */
export function inside(base: string, p: string): boolean {
  const r = relative(base, p);
  return r === '' || (!r.startsWith(`..${sep}`) && r !== '..' && !isAbsolute(r));
}

/** The folder the project sits in, when it can be looked at: never the top of a drive, and never above the user folder. */
export function besideRoot(p: Places): string | null {
  const up = dirname(p.root);
  if (up === p.root || dirname(up) === up) return null;
  if (inside(up, p.home) && up !== p.home) return null;
  return up;
}

/** The folders a source may be in. */
const bases = (p: Places): string[] => [p.home, p.root, besideRoot(p)].filter((x): x is string => x !== null).map(real).sort((a, b) => b.length - a.length);

/** The stored form of a path: `./x`, `~/x` or `../x`. */
export function storedPath(p: Places, abs: string): string {
  const s = (base: string) => relative(base, abs).split(sep).join('/');
  if (inside(p.root, abs)) return abs === p.root ? '.' : `./${s(p.root)}`;
  if (inside(p.home, abs)) return `~/${s(p.home)}`;
  return `../${s(dirname(p.root))}`;
}

/** The path a stored form names, before any check. */
export function expandPath(p: Places, at: string): string {
  if (at === '~' || at.startsWith('~/') || at.startsWith('~\\')) return resolve(p.home, `.${at.slice(1)}`);
  return resolve(p.root, at);
}

export type PathCheck = { path: string } | { problem: string };

/**
 * The real folder or file a source names, or why it is refused: it must exist, must not be a link, must end up inside the user folder,
 * the project or the folder beside it once every link on the way is followed, must name no secret and must not be ignored by git.
 */
export function checkPath(p: Places, at: string): PathCheck {
  if (/^[\\/]{2}/.test(at)) return { problem: 'a network path is not read' };
  const abs = expandPath(p, at);
  if (!existsSync(abs)) return { problem: 'not found' };
  if (lstatSync(abs).isSymbolicLink()) return { problem: 'a link is not followed' };
  const end = realpathSync(abs);
  const base = bases(p).find((b) => inside(b, end));
  if (base === undefined) return { problem: 'outside your user folder and this project' };
  if (end === real(p.home) || dirname(end) === end || inside(end, real(p.home))) return { problem: 'the whole user folder is not a source. Name a folder in it' };
  const rel = relative(base, end);
  if (secretPath(rel)) return { problem: 'it names a secret, a key or a password store' };
  if (end !== real(p.root) && p.git.ignored(dirname(end), [basename(end)]).has(basename(end))) return { problem: 'git ignores it' };
  return { path: end };
}

export interface Entry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtimeMs: number;
}

/** The names in a folder that may be listed: no dot entry, no link, no secret, nothing git ignores. Opens nothing. */
export function list(p: Places, dir: string): Entry[] {
  let names: string[];
  try { names = readdirSync(dir).sort(); } catch { return []; }
  const wanted = names.filter((n) => !n.startsWith('.') && n !== 'node_modules' && !secretPath(n));
  const skip = p.git.ignored(dir, wanted);
  const out: Entry[] = [];
  for (const name of wanted) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    try {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !(st.isDirectory() || st.isFile())) continue;
      out.push({ name, path, dir: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // unreadable: left out
    }
  }
  return out;
}
