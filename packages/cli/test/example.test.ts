import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { applyFeatures, EXAMPLE_TITLE, exampleFeatures, renderExample, type Feature } from '../src/commands/example.js';
import { setupCommand } from '../src/commands/setup.js';
import { canOpen } from '../src/shared/open.js';
import { gh, MACHINE, pulls, recording, sink, PLACES, asRepo } from './setup-fixture.js';
import { cleanup, tempDir } from './helpers.js';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(pkg, 'example', 'complete-setup.html'), 'utf8');

/** The sections the example promises: the menu and the page must keep each of these. */
const ANCHORS = [
  'setup-steps', 'sources', 'plumbing', 'approvals', 'approvals-dashboard', 'readiness', 'vc-panel', 'plan-launch', 'family',
  'operators', 'burndown', 'products', 'timeline', 'mockups', 'strategy', 'progress', 'owner', 'all',
];

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) cleanup(d);
});
const fresh = (): string => {
  const d = tempDir();
  dirs.push(d);
  return d;
};

const run = async (dir: string, args: string[], seams: { tty?: boolean; env?: NodeJS.ProcessEnv } = {}) => {
  const s = sink();
  const opened: string[] = [];
  const code = await main(['example', '--cwd', dir, ...args], s.io, { example: { open: (p) => opened.push(p), tty: true, env: {}, ...seams } });
  return { code, out: s.text(), err: s.errText(), opened };
};

describe('policyascode example', () => {
  it('writes the page on a clean folder with no network, and every section is in it', async () => {
    const dir = fresh();
    const fetch = vi.fn(() => {
      throw new Error('no network');
    });
    vi.stubGlobal('fetch', fetch);
    const r = await run(dir, ['--out', 'example.html']);
    expect(r.code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual(['example.html']);
    const page = readFileSync(join(dir, 'example.html'), 'utf8');
    expect(page).toBe(renderExample());
    for (const id of ANCHORS) expect(page, id).toContain(`id="${id}"`);
    // text from the page's data is never joined into markup for its timeline rows
    expect(page).not.toContain('body.innerHTML');
    // every plain link to a section of the page has its section
    for (const [, id] of page.matchAll(/href="#([a-z][a-z0-9-]*)"/g)) expect(page, id).toContain(`id="${id}"`);
    expect(r.opened).toEqual([join(dir, 'example.html')]);
    expect(r.out).toContain('made up data');
  });

  it('keeps its label, its made up data note and its chips, with no dash or curly quote', () => {
    expect(source).toContain(EXAMPLE_TITLE);
    expect(source).toContain('every project, name, date and figure here is made up');
    for (const chip of ['planned', 'needs a PromptReports account']) expect(source).toContain(`>${chip}</span>`);
    expect(source).not.toMatch(/[\u2013\u2014\u2018\u2019\u201c\u201d]|&[mn]dash;/);
  });

  it('matches the source record', () => {
    const record = JSON.parse(readFileSync(join(pkg, 'example', 'source.json'), 'utf8')) as { commit: string; sha256: string };
    expect(record.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(createHash('sha256').update(readFileSync(join(pkg, 'example', 'complete-setup.html'))).digest('hex')).toBe(record.sha256);
  });

  it('writes to the temp folder by default, and does not open without a terminal, in CI or with --no-open', async () => {
    for (const [args, seams] of [[[], { tty: false }], [[], { env: { CI: 'true' } }], [['--no-open'], {}]] as const) {
      const r = await run(fresh(), [...args], seams);
      expect(r.code).toBe(0);
      expect(r.opened).toEqual([]);
      const path = /complete setup: (.*)/.exec(r.out)![1]!;
      dirs.push(dirname(path));
      expect(readFileSync(path, 'utf8')).toBe(renderExample());
    }
  });

  it('never replaces a file that is not the example', async () => {
    const dir = fresh();
    writeFileSync(join(dir, 'master-plan.html'), 'mine');
    const r = await run(dir, ['--out', 'master-plan.html']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('left as it is');
    expect(readFileSync(join(dir, 'master-plan.html'), 'utf8')).toBe('mine');
    expect(r.opened).toEqual([]);
    // an earlier copy of the example is replaced
    writeFileSync(join(dir, 'old.html'), `${EXAMPLE_TITLE}</title>`);
    expect((await run(dir, ['--out', 'old.html'])).code).toBe(0);
    expect(readFileSync(join(dir, 'old.html'), 'utf8')).toBe(renderExample());
  });
});

describe('the marks on the example, from features.json', () => {
  const features = exampleFeatures();
  const version = (JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as { version: string }).version;
  const legend = /<div class="mocknote">.*?<\/div>/s;
  const chips = (page: string) => page.replace(legend, '').match(/class="chip (?:pl|nr|acct)"|class="chip done">released</g) ?? [];
  const older = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) <= 0;

  it('has one entry for each mark on the page and a mark for each entry', () => {
    expect(new Set(features.map((f) => f.id)).size).toBe(features.length);
    // Taking the marks of every entry off the page leaves none, apart from the legend at the top.
    const bare = applyFeatures(source, features.map((f): Feature => ({ ...f, status: 'released', needsAccount: false, cell: false })));
    expect(chips(bare)).toEqual([]);
    // An entry with no mark on the page, or with no place on it, is refused.
    const extra = { id: 'gone', part: 'Gone', status: 'planned', tasks: [], after: '<h1>Rivera Studio master plan' } as Feature;
    expect(() => applyFeatures(source, [extra])).toThrow('no mark');
    expect(() => applyFeatures(source, [{ ...extra, after: 'not on the page' }])).toThrow('exactly once');
  });

  it('draws the marks from the manifest, not from the text of the page', () => {
    const planned = applyFeatures(source, features.map((f): Feature => ({ ...f, status: 'planned', needsAccount: false })));
    expect(chips(planned)).toHaveLength(features.length);
    expect(chips(planned).every((c) => c.includes('chip pl'))).toBe(true);
  });

  it('gives each entry its task ids and the version its status needs', () => {
    for (const f of features) {
      expect(['released', 'next release', 'planned', 'needs an account'], f.id).toContain(f.status);
      expect(f.tasks.length, f.id).toBeGreaterThan(0);
      for (const t of f.tasks) expect(t, f.id).toMatch(/^wp-201 (group \d+|\d+\.\d+)$/);
      if (f.status === 'released') expect(older(f.shippedIn!, version), `${f.id} says it shipped in ${f.shippedIn}`).toBe(true);
    }
  });

  // The release check. A release is a version bump, and the release workflow runs the tests.
  it('has no part still marked "next release" from before this version', () => {
    for (const f of features.filter((x) => x.status === 'next release')) {
      expect(f.markedAfter, `${f.id}: the version moved to ${version}. Run: node scripts/example-page.mjs --release ${version}`).toBe(version);
    }
  });
});

describe('the example in the guided setup', () => {
  const setup = async (dir: string, extra: Partial<Parameters<typeof setupCommand>[0]>, answers: Record<string, unknown> = {}) => {
    asRepo(dir);
    const s = sink();
    const p = recording({ 'rules.run': false, 'level.run': false, 'roles.run': false, 'plan.run': false, 'value.run': false, 'workers.run': false, 'factory.run': false, 'costs.run': false, 'page.run': false, ...answers });
    const opened: string[] = [];
    await setupCommand({
      cwd: dir, io: s.io, repoOnly: true, prompter: p, tty: true, env: {}, open: (path) => opened.push(path), github: gh(null, null), pulls: pulls(),
      machine: MACHINE, places: PLACES(), hooks: { run: async () => ({ ms: 1, timedOut: false }) } as never, ...extra,
    });
    for (const path of opened) dirs.push(dirname(path));
    return { asked: p.asked, text: p.text, out: s.text(), opened };
  };

  it('is offered before the first question, and only on a first run', async () => {
    const dir = fresh();
    const r = await setup(dir, {}, { 'example.open': true });
    expect(r.asked[0]).toBe('example.open');
    expect(r.text['example.open']).toContain('made up data');
    expect(r.opened).toHaveLength(1);
    expect(readFileSync(r.opened[0]!, 'utf8')).toBe(renderExample());
    expect((await setup(dir, {})).asked).not.toContain('example.open');
  });

  it('defaults to no with --yes', async () => {
    const r = await setup(fresh(), { nonInteractive: true, yes: true, prompter: undefined });
    expect(r.opened).toEqual([]);
  });

  it('asks nothing and opens nothing without a terminal or in CI', async () => {
    for (const extra of [{ tty: false }, { env: { CI: '1' } }]) {
      const r = await setup(fresh(), extra, { 'example.open': true });
      expect(r.asked).not.toContain('example.open');
      expect(r.opened).toEqual([]);
      expect(r.out).toContain('policyascode example');
    }
  });

  it('opens only for a person', () => {
    expect(canOpen(true, {})).toBe(true);
    expect(canOpen(true, { CI: 'false' })).toBe(true);
    expect(canOpen(false, {})).toBe(false);
  });
});
