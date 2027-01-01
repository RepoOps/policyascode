import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';

// The site renders docs/. A command that is merged and not released is marked as such where a page shows it (wp-201 43.10).
// At a release this list moves forward, and the marks come out with it.

const RELEASED = '0.9.0';
const NOT_RELEASED = ['next', 'brief', 'plan', 'work', 'roles', 'setup', 'example', 'sources', 'service', 'update', 'migrate', 'doctor'];
const MARK = /next release|not in 0\.9\.0/i;
const USES = new RegExp(`(?:npx |\`)policyascode (${NOT_RELEASED.join('|')})\\b|^## (${NOT_RELEASED.join('|')})$`, 'm');

const docs = join(__dirname, '..', '..', '..', 'docs');
// docs/spec.md is the format, not a release: a change to it needs a maintainer.
const SKIP = 'spec.md';
const pages = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : []));

describe('the docs and what is released', () => {
  it.runIf(VERSION === RELEASED)('marks every command that is not in the released version', () => {
    const unmarked: string[] = [];
    for (const page of pages(docs).filter((p) => !p.endsWith(SKIP))) {
      const [intro, ...sections] = readFileSync(page, 'utf8').replace(/\r\n/g, '\n').split(/^(?=## )/m);
      if (MARK.test(intro!)) continue;
      for (const s of [intro!, ...sections]) if (USES.test(s) && !MARK.test(s)) unmarked.push(`${page.slice(docs.length + 1)}: ${s.split('\n')[0]}`);
    }
    expect(unmarked).toEqual([]);
  });

  it('says nothing is waiting once the version has moved on', () => {
    if (VERSION === RELEASED) return;
    for (const page of pages(docs)) expect(readFileSync(page, 'utf8'), page).not.toMatch(/not in 0\.9\.0|in the next release/i);
  });
});
