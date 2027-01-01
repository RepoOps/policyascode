import { gzipSync } from 'node:zlib';

// A fixture registry with one published package, shared by the update tests and the daily check. No network: fetch is this function.

/** A tar with the given regular files under package/, then gzipped, like `npm pack` makes. */
export function tgz(files: Record<string, string>, extra?: (name: string) => Buffer): Buffer {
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

export const CHANGELOG = `# Changelog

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

export const README = `# policyascode

Intro.

## What is built, and what is coming

Written for version 0.11.0, and rewritten at every release.

**Built.** Everything shipped.

**Coming.** These are plans.

- A plan.

## Other section

Not this.
`;

export interface Calls {
  urls: string[];
}

/** A registry with one package. No network: fetch is this function. */
export function registry(latest: string, files: Record<string, string>, calls: Calls = { urls: [] }): typeof fetch {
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
