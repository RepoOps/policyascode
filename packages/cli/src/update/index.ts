import { gunzipSync } from 'node:zlib';

/** The package `update --check` looks up: the command people run with npx and install as a dev dependency. */
export const PACKAGE_NAME = 'policyascode';
export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
export const DEFAULT_TIMEOUT_MS = 10_000;
/** A published package is a few hundred KB. Anything past this is not read. */
const MAX_TARBALL_BYTES = 20 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class UpdateCheckError extends Error {}

/** A version as numbers plus the pre-release text, or undefined when it is not x.y.z. */
export function parseVersion(v: string): { nums: [number, number, number]; pre: string } | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return undefined;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' };
}

/** Negative when a is older than b, 0 when equal, positive when newer. A pre-release is older than its release. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new UpdateCheckError(`cannot compare versions "${a}" and "${b}"`);
  for (let i = 0; i < 3; i++) if (pa.nums[i]! !== pb.nums[i]!) return pa.nums[i]! - pb.nums[i]!;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  const xs = pa.pre.split('.');
  const ys = pb.pre.split('.');
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (xn !== yn) return xn ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface ChangelogEntry {
  version: string;
  /** The whole entry, heading line included. */
  text: string;
}

/** The entries of a Keep a Changelog file, newest first as written. `[Unreleased]` is left out. */
export function parseChangelog(text: string): ChangelogEntry[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const entries: ChangelogEntry[] = [];
  let cur: { version: string; lines: string[] } | undefined;
  const flush = () => {
    if (cur) entries.push({ version: cur.version, text: cur.lines.join('\n').trim() });
    cur = undefined;
  };
  for (const line of lines) {
    const h = /^## \[?([^\]\s]+)\]?(.*)$/.exec(line);
    if (h) {
      flush();
      if (parseVersion(h[1]!)) cur = { version: h[1]!.replace(/^v/, ''), lines: [line] };
    } else if (cur) cur.lines.push(line);
  }
  flush();
  return entries;
}

/** Entries newer than `installed` and not newer than `latest`, newest first. */
export function entriesBetween(entries: ChangelogEntry[], installed: string, latest: string): ChangelogEntry[] {
  return entries
    .filter((e) => compareVersions(e.version, installed) > 0 && compareVersions(e.version, latest) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}

const SECTION_HEADING = '## What is built, and what is coming';

/** The README section that says what is built and what is coming, without its heading, or undefined when the README has none. */
export function builtAndComing(readme: string): string | undefined {
  const text = readme.replace(/\r\n/g, '\n');
  const at = text.indexOf(`${SECTION_HEADING}\n`);
  if (at < 0) return undefined;
  const rest = text.slice(at + SECTION_HEADING.length + 1);
  const next = rest.search(/^## /m);
  return (next < 0 ? rest : rest.slice(0, next)).trim() || undefined;
}

/**
 * Read named files out of a gzipped tar held in memory. It never writes to disk and never follows a link: it only
 * looks at regular-file entries and returns the ones whose names are in `want`.
 */
export function readTarball(gz: Uint8Array, want: string[]): Record<string, string> {
  let tar: Buffer;
  try {
    tar = gunzipSync(gz, { maxOutputLength: MAX_TARBALL_BYTES });
  } catch {
    throw new UpdateCheckError('the package file from the registry could not be unpacked');
  }
  const found: Record<string, string> = {};
  let pos = 0;
  while (pos + 512 <= tar.length) {
    const header = tar.subarray(pos, pos + 512);
    if (header.every((b) => b === 0)) break;
    const str = (from: number, len: number) => {
      const s = header.subarray(from, from + len);
      const end = s.indexOf(0);
      return s.subarray(0, end < 0 ? len : end).toString('utf8');
    };
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = str(156, 1);
    const prefix = str(345, 155);
    const name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    if (!Number.isFinite(size) || size < 0) throw new UpdateCheckError('the package file from the registry is damaged');
    const start = pos + 512;
    if ((type === '0' || type === '') && size <= MAX_FILE_BYTES && start + size <= tar.length) {
      // npm puts everything under one top folder, usually "package/".
      const rel = name.replace(/^[^/]+\//, '');
      if (want.includes(rel) && !(rel in found)) found[rel] = tar.subarray(start, start + size).toString('utf8');
    }
    pos = start + Math.ceil(size / 512) * 512;
  }
  return found;
}

export interface UpdateCheckOptions {
  /** The version running now. */
  installed: string;
  /** Injected for tests. Default: the global fetch. */
  fetch?: typeof fetch;
  registry?: string;
  packageName?: string;
  timeoutMs?: number;
}

export type UpdateCheckResult =
  | { status: 'unreachable'; reason: string }
  | { status: 'up-to-date'; installed: string; latest: string; ahead: boolean }
  | {
      status: 'newer';
      installed: string;
      latest: string;
      /** Changelog entries after installed, up to latest. Empty when the latest package carries no changelog. */
      changelog: ChangelogEntry[];
      changelogMissing: boolean;
      /** The README's built and coming text at latest, or undefined when the latest package has none. */
      builtAndComing: string | undefined;
    };

function reasonOf(e: unknown): string {
  if (e instanceof UpdateCheckError) return e.message;
  const err = e as { name?: string; cause?: { code?: string; message?: string }; message?: string };
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'the request timed out';
  const code = err.cause?.code;
  if (code) return `network error ${code}`;
  return 'the request failed';
}

/**
 * Ask the npm registry for the latest version of the package and, when it is newer, read its CHANGELOG.md and README.md
 * from the published tarball (the registry's own copy, so the text matches what npm installs). Two GET requests, and
 * only when this function is called. It never throws for a network problem: that comes back as `unreachable`.
 */
export async function checkForUpdate(opts: UpdateCheckOptions): Promise<UpdateCheckResult> {
  const doFetch = opts.fetch ?? fetch;
  const registry = (opts.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '');
  const name = opts.packageName ?? PACKAGE_NAME;
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const get = async (url: string) => {
    const res = await doFetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { 'user-agent': `policyascode/${opts.installed}` } });
    if (!res.ok) throw new UpdateCheckError(`the registry answered ${res.status}`);
    return res;
  };
  try {
    const meta = (await (await get(`${registry}/${encodeURIComponent(name)}/latest`)).json()) as { version?: unknown; dist?: { tarball?: unknown } };
    const latest = typeof meta.version === 'string' ? meta.version : '';
    if (!parseVersion(latest)) throw new UpdateCheckError('the registry did not name a latest version');
    if (compareVersions(opts.installed, latest) >= 0) {
      return { status: 'up-to-date', installed: opts.installed, latest, ahead: compareVersions(opts.installed, latest) > 0 };
    }
    const tarball = meta.dist?.tarball;
    if (typeof tarball !== 'string' || !tarball.startsWith('https://')) throw new UpdateCheckError('the registry did not give an https address for the package file');
    const res = await get(tarball);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX_TARBALL_BYTES) throw new UpdateCheckError('the package file from the registry is too large to read');
    const files = readTarball(buf, ['CHANGELOG.md', 'README.md']);
    const changelogMissing = files['CHANGELOG.md'] === undefined;
    return {
      status: 'newer',
      installed: opts.installed,
      latest,
      changelog: changelogMissing ? [] : entriesBetween(parseChangelog(files['CHANGELOG.md']!), opts.installed, latest),
      changelogMissing,
      builtAndComing: files['README.md'] === undefined ? undefined : builtAndComing(files['README.md']),
    };
  } catch (e) {
    return { status: 'unreachable', reason: reasonOf(e) };
  }
}
