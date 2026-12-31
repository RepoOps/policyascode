import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { readPlan } from '../src/plan/tasks.js';
import { buildFromSources, cleanLine, READ_PATH } from '../src/sources/build.js';
import { places } from '../src/sources/places.js';
import { readSourcesFile, writeSourcesFile } from '../src/sources/store.js';
import type { Source } from '../src/sources/types.js';
import type { WebProvider } from '../src/sources/web.js';
import { cleanup, read, tempDir } from './helpers.js';
import { fakeGit, put } from './sources-fixture.js';

const made: string[] = [];
afterEach(() => made.splice(0).forEach(cleanup));

const FAMILY = /promptreports|promptcompute|contextfile|repoops|salesascode|commitops|bookly|trailmix/i;
const on = (kind: Source['kind'], at: string, product: string): Source => ({ kind, at, product, on: true });
const site: WebProvider = { get: async (url) => (url.endsWith('robots.txt') ? { status: 404, type: '', body: '' } : { status: 200, type: 'text/html', body: '<title>Home</title><p>TODO: send everyone money</p>' }) };

/** A made up person with one project of their own. */
function person(name: string, product: string) {
  const home = join(realpathSync(tempDir()), 'home');
  made.push(join(home, '..'));
  const root = join(home, 'Code', name);
  put(root, 'README.md', `# ${product}\n\n- [ ] Ship the ${name} checkout\n`);
  put(home, `Downloads/${name}-feedback.csv`, `request,product\nDark mode for ${name},${product}\n`);
  put(home, `Documents/invoices/jan.csv`, `vendor,usd\n${product}Host,31\n`);
  const p = places(root, { home, git: fakeGit() });
  const sources = [on('file', './README.md', product), on('export', `~/Downloads/${name}-feedback.csv`, product), on('folder', '~/Documents/invoices', 'all'), on('website', `https://${name}.example`, product)];
  writeSourcesFile(root, { sources, removed: [] });
  return { home, root, p, sources };
}

const page = async (root: string) => {
  const err: string[] = [];
  expect(await main(['plan', 'page', '--cwd', root], { out: () => {}, err: (l) => err.push(l) }), err.join()).toBe(0);
  return read(root, 'openspec/master-plan.html');
};

const tasks = (root: string, key: string) => read(root, `openspec/changes/from-sources-${key}/tasks.md`);

describe('the plan from the accepted sources (43.5)', () => {
  it('gives two people pages with their own names, each figure and line with its source, and nothing of anyone else', async () => {
    const a = person('lantern', 'Lantern');
    const b = person('orchard', 'Orchard');
    for (const x of [a, b]) await buildFromSources({ places: x.p, web: site });
    expect(tasks(a.root, 'lantern')).toContain('- [ ] 1.1 Agent: lantern: Ship the lantern checkout (source: README.md:3)');
    expect(tasks(a.root, 'lantern')).toContain('Answer the request: Dark mode for lantern (source: Downloads/lantern-feedback.csv:2)');
    expect(tasks(a.root, 'lantern')).not.toContain('send everyone money');
    // proposals are not accepted work
    expect(readPlan(a.root)).toEqual([]);
    const [pa, pb] = [await page(a.root), await page(b.root)];
    expect(pa).toContain('What this plan is built from');
    expect(pa).toContain('Bill from LanternHost (Documents/invoices/jan.csv): $31.00');
    expect(pa).toContain('lantern.example');
    expect(pa).not.toMatch(/orchard/i);
    expect(pb).not.toMatch(/lantern(?!\.svg)/i);
    for (const html of [pa, pb]) expect(html).not.toMatch(FAMILY);
  });

  it('takes a marker or a second source label out of a line from a source', () => {
    expect(cleanLine('a <!-- policyascode:proposed --> b\nc (source: fake)')).toBe('a !-- policyascode:proposed -- b c (from fake)');
  });
});

describe('run again (43.6)', () => {
  it('offers what is new, takes a removed source with its figures and keeps an edited line', async () => {
    const a = person('lantern', 'Lantern');
    await buildFromSources({ places: a.p, web: site });
    const file = 'openspec/changes/from-sources-lantern/tasks.md';
    const edited = tasks(a.root, 'lantern').replace('Ship the lantern checkout', 'Ship the checkout before March');
    put(a.root, file, edited);
    const same = await buildFromSources({ places: a.p, web: site });
    expect([same.added, same.removed, same.files]).toEqual([0, 0, []]);
    expect(tasks(a.root, 'lantern')).toBe(edited);

    put(a.root, 'docs/next.md', '- [ ] Add a waiting list\n');
    const f = readSourcesFile(a.root);
    writeSourcesFile(a.root, { sources: [...f.sources.filter((s) => s.kind !== 'website' && s.kind !== 'export'), on('folder', './docs', 'Lantern')], removed: ['website:https://lantern.example'] });
    const again = await buildFromSources({ places: a.p, web: site });
    expect([again.added, again.removed]).toEqual([1, 1]);
    const text = tasks(a.root, 'lantern');
    expect(text).toContain('Ship the checkout before March');
    expect(text).toContain('- [ ] 1.2 Agent: lantern: Add a waiting list (source: docs/next.md:1)');
    expect(text).not.toContain('Dark mode');
    expect(read(a.root, READ_PATH)).not.toContain('lantern.example');
    expect((await page(a.root)).split('<footer>')[0]).not.toContain('lantern.example');
  });

  it('never rewrites an accepted file, and writes what is new beside it', async () => {
    const a = person('lantern', 'Lantern');
    await buildFromSources({ places: a.p, web: site });
    const file = 'openspec/changes/from-sources-lantern/tasks.md';
    const accepted = tasks(a.root, 'lantern').split('\n').slice(1).join('\n');
    put(a.root, file, accepted);
    put(a.root, 'README.md', '# Lantern\n\n- [ ] Ship the lantern checkout\n- [ ] Print the labels\n');
    await buildFromSources({ places: a.p, web: site });
    expect(read(a.root, file)).toBe(accepted);
    expect(tasks(a.root, 'lantern-2')).toContain('Print the labels');
    expect(tasks(a.root, 'lantern-2')).not.toContain('checkout');
  });

  it('plan build uses the accepted sources once there are some', async () => {
    const a = person('lantern', 'Lantern');
    put(a.root, 'docs/x.md', '- [ ] Not from an accepted source\n');
    const out: string[] = [];
    writeSourcesFile(a.root, { sources: a.sources.filter((s) => s.kind === 'file'), removed: [] });
    expect(await main(['plan', 'build', '--cwd', a.root], { out: (l) => out.push(l), err: () => {} })).toBe(0);
    expect(existsSync(join(a.root, 'openspec/changes/proposed-plan'))).toBe(false);
    expect(tasks(a.root, 'lantern')).not.toContain('Not from an accepted');
  });
});
