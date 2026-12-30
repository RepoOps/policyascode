import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { updateCommand } from '../src/commands/update.js';
import { VERSION } from '../src/version.js';
import { builtAndComing, checkForUpdate, compareVersions, entriesBetween, parseChangelog, readTarball } from '../src/update/index.js';
import { cli } from './helpers.js';

/** A tar with the given regular files under package/, then gzipped, like `npm pack` makes. */
function tgz(files: Record<string, string>, extra?: (name: string) => Buffer): Buffer {
  const blocks: Buffer[] = [];
  const entry = (name: string, body: Buffer, type = '0') => {
    const h = Buffer.alloc(512);
    h.write(name, 0, 'utf8');
    h.write('0000644\0', 100);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write(type, 156);
    h.write('ustar\0', 257);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  };
  for (const [n, b] of Object.entries(files)) entry(`package/${n}`, Buffer.from(b, 'utf8'));
  if (extra) entry('package/link', extra('x'), '2');
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- not shipped yet

## [0.11.0] - 2027-01-10

### Added

- the eleventh thing

## [0.10.0] - 2027-01-02

### Changed

- the tenth thing

## [0.9.0] - 2026-12-29

- the ninth thing
`;

const README = `# policyascode

Intro.

## What is built, and what is coming

Written for version 0.11.0, and rewritten at every release.

**Built.** Everything shipped.

**Coming.** These are plans.

- A plan.

## Other section

Not this.
`;

interface Calls {
  urls: string[];
}

/** A registry with one package. No network: fetch is this function. */
function registry(latest: string, files: Record<string, string>, calls: Calls = { urls: [] }): typeof fetch {
  const tarballUrl = `https://registry.test/policyascode/-/policyascode-${latest}.tgz`;
  return (async (url: string) => {
    calls.urls.push(String(url));
    if (String(url) === 'https://registry.test/policyascode/latest') {
      return new Response(JSON.stringify({ name: 'policyascode', version: latest, dist: { tarball: tarballUrl } }), { status: 200 });
    }
    if (String(url) === tarballUrl) return new Response(new Uint8Array(tgz(files)), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

const FILES = { 'CHANGELOG.md': CHANGELOG, 'README.md': README };

describe('update --check', () => {
  it('prints both versions, the changelog entries between them and the built and coming text', async () => {
    const c = io();
    const calls: Calls = { urls: [] };
    const code = await updateCommand({ cwd: '.', io: c.io, check: true, installed: '0.9.0', registry: 'https://registry.test', fetch: registry('0.11.0', FILES, calls) });
    const text = c.out.join('\n');
    expect(code).toBe(0);
    expect(text).toContain('Installed: 0.9.0');
    expect(text).toContain('Latest:    0.11.0');
    expect(text).toContain('the eleventh thing');
    expect(text).toContain('the tenth thing');
    expect(text).not.toContain('the ninth thing');
    expect(text).not.toContain('not shipped yet');
    expect(text).toContain('Written for version 0.11.0');
    expect(text).toContain('**Built.** Everything shipped.');
    expect(text).toContain('**Coming.** These are plans.');
    expect(text).not.toContain('Not this.');
    expect(text).toContain('Nothing was installed.');
    expect(calls.urls).toEqual(['https://registry.test/policyascode/latest', 'https://registry.test/policyascode/-/policyascode-0.11.0.tgz']);
  });

  it('says up to date when the registry has the same version, and reads no package file', async () => {
    const c = io();
    const calls: Calls = { urls: [] };
    const code = await updateCommand({ cwd: '.', io: c.io, check: true, installed: '0.11.0', registry: 'https://registry.test', fetch: registry('0.11.0', FILES, calls) });
    expect(code).toBe(0);
    expect(c.out).toEqual(['policyascode 0.11.0 is up to date.']);
    expect(calls.urls).toHaveLength(1);
  });

  it('says so when the installed version is ahead of the registry', async () => {
    const c = io();
    await updateCommand({ cwd: '.', io: c.io, check: true, installed: '0.12.0', registry: 'https://registry.test', fetch: registry('0.11.0', FILES) });
    expect(c.out.join('\n')).toContain('newer than the latest published version, 0.11.0');
  });

  it('fails soft with a plain message when the registry cannot be reached', async () => {
    const c = io();
    const offline = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    }) as unknown as typeof fetch;
    const code = await updateCommand({ cwd: '.', io: c.io, check: true, installed: '0.9.0', fetch: offline });
    expect(code).toBe(0);
    const text = c.out.join('\n');
    expect(text).toContain('Could not check for a newer version: network error ENOTFOUND.');
    expect(text).toContain('Nothing was changed.');
    expect(c.err).toEqual([]);
  });

  it('times out instead of waiting forever', async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const r = await checkForUpdate({ installed: '0.9.0', fetch: hang, timeoutMs: 20 });
    expect(r).toEqual({ status: 'unreachable', reason: 'the request timed out' });
  });

  it('fails soft on a registry error, a bad answer and a damaged package file', async () => {
    const status = (n: number) => (async () => new Response('x', { status: n })) as unknown as typeof fetch;
    expect(await checkForUpdate({ installed: '0.9.0', fetch: status(503) })).toEqual({ status: 'unreachable', reason: 'the registry answered 503' });
    const noVersion = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    expect((await checkForUpdate({ installed: '0.9.0', fetch: noVersion })).status).toBe('unreachable');
    const http = (async () => new Response(JSON.stringify({ version: '0.11.0', dist: { tarball: 'http://insecure.test/x.tgz' } }), { status: 200 })) as unknown as typeof fetch;
    expect(await checkForUpdate({ installed: '0.9.0', fetch: http })).toEqual({ status: 'unreachable', reason: 'the registry did not give an https address for the package file' });
    const bad = (async (url: string) =>
      String(url).endsWith('/latest')
        ? new Response(JSON.stringify({ version: '0.11.0', dist: { tarball: 'https://r.test/x.tgz' } }), { status: 200 })
        : new Response('not gzip', { status: 200 })) as unknown as typeof fetch;
    expect((await checkForUpdate({ installed: '0.9.0', fetch: bad })).status).toBe('unreachable');
  });

  it('says so when the latest package carries no changelog or no README section', async () => {
    const c = io();
    await updateCommand({ cwd: '.', io: c.io, check: true, installed: '0.9.0', registry: 'https://registry.test', fetch: registry('0.11.0', { 'README.md': '# x\n' }) });
    const text = c.out.join('\n');
    expect(text).toContain('This release does not carry a changelog.');
    expect(text).toContain('This release has no such section in its README.');
  });

  it('is the only thing update does, and refuses a bare update', async () => {
    const c = io();
    expect(await updateCommand({ cwd: '.', io: c.io, check: false })).toBe(1);
    expect(c.err.join('\n')).toContain('policyascode update --check');
  });

  it('is wired into the CLI: --check needs update, and update is in the help', async () => {
    const r = await cli(['build', '--check']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('--check works with update');
    const bare = await cli(['update']);
    expect(bare.code).toBe(1);
    expect(bare.err).toContain('update --check');
    const help = await cli(['--help']);
    expect(help.out).toContain('update --check');
  });
});

describe('update helpers', () => {
  it('compares versions, with a pre-release older than its release', () => {
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.10')).toBeLessThan(0);
    expect(compareVersions('1.2.3', 'v1.2.3')).toBe(0);
    expect(() => compareVersions('latest', '1.0.0')).toThrow();
  });

  it('parses the changelog and picks the entries after the installed version up to the latest', () => {
    const all = parseChangelog(CHANGELOG);
    expect(all.map((e) => e.version)).toEqual(['0.11.0', '0.10.0', '0.9.0']);
    expect(entriesBetween(all, '0.10.0', '0.11.0').map((e) => e.version)).toEqual(['0.11.0']);
    expect(entriesBetween(all, '0.9.0', '0.10.0').map((e) => e.version)).toEqual(['0.10.0']);
    expect(entriesBetween(all, '0.11.0', '0.11.0')).toEqual([]);
  });

  it('cuts the built and coming section at the next heading', () => {
    expect(builtAndComing(README)).toMatch(/^Written for version 0\.11\.0[\s\S]*- A plan\.$/);
    expect(builtAndComing('# x\n\n## Other\n')).toBeUndefined();
  });

  it('reads only named regular files from a tarball, and no link', () => {
    const files = readTarball(tgz({ 'CHANGELOG.md': 'c', 'README.md': 'r', 'dist/cli.js': 'js' }, () => Buffer.alloc(0)), ['CHANGELOG.md', 'README.md', 'link']);
    expect(files).toEqual({ 'CHANGELOG.md': 'c', 'README.md': 'r' });
  });

  it('the real CHANGELOG.md and README parse the way the command needs', () => {
    const root = join(import.meta.dirname, '..', '..', '..');
    const entries = parseChangelog(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'));
    expect(entries.map((e) => e.version)).toContain(VERSION);
    const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');
    expect(builtAndComing(readme)).toContain('**Built.**');
  });

  it('both packages list CHANGELOG.md to publish, and the bundle step copies it', () => {
    for (const p of ['cli', 'policyascode']) {
      const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', p, 'package.json'), 'utf8')) as { files: string[] };
      expect(pkg.files).toContain('CHANGELOG.md');
    }
    expect(readFileSync(join(import.meta.dirname, '..', 'scripts', 'bundle.mjs'), 'utf8')).toContain("'CHANGELOG.md'");
  });
});
