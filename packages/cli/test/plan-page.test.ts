import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRun, parseMeasures, readFactory, summarize } from '../src/plan/page/factory.js';
import { barsSvg, flowFromHistory, paceOf, series } from '../src/plan/page/flow.js';
import { markdown, table } from '../src/plan/page/html.js';
import { buildData } from '../src/plan/page/model.js';
import { renderPage } from '../src/plan/page/render.js';
import { parseHistory } from '../src/plan/history.js';
import { cleanup, cli } from './helpers.js';
import { git, planFolder, RUNS, WP1, withFactory } from './plan-fixture.js';

const page = (dir: string) => readFileSync(join(dir, 'openspec/master-plan.html'), 'utf8');

describe('plan page', () => {
  it('writes the page from a fixture repo and a second run changes nothing', async () => {
    const dir = planFolder();
    try {
      const a = await cli(['plan', 'page', '--cwd', dir]);
      expect(a.code, a.err).toBe(0);
      expect(a.out).toContain('wrote openspec/master-plan.html');
      const first = page(dir);
      const t = statSync(join(dir, 'openspec/master-plan.html')).mtimeMs;
      const b = await cli(['plan', 'page', '--cwd', dir]);
      expect(b.out).toContain('already current');
      expect(page(dir)).toBe(first);
      expect(statSync(join(dir, 'openspec/master-plan.html')).mtimeMs).toBe(t);
      expect(first).toContain('1 of 7');
      expect(first).toContain('wp-1 1.5');
      expect(first).toContain('Ship the app');
    } finally { cleanup(dir); }
  });

  it('works with git: a second run changes nothing, and committing the page does not change it', async () => {
    const dir = planFolder();
    try {
      git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'add the plan');
      await cli(['plan', 'page', '--cwd', dir]); // writes the layout file as well
      git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'add the layout');
      await cli(['plan', 'page', '--cwd', dir]);
      const first = page(dir);
      expect(first).toContain('add the layout');
      git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'commit the page');
      const again = await cli(['plan', 'page', '--cwd', dir]);
      expect(again.out).toContain('already current');
      expect(page(dir)).toBe(first);
    } finally { cleanup(dir); }
  });

  it('is offline and carries no family name, no outside address and no script source from elsewhere', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const p = page(dir);
      expect(p).not.toMatch(/promptreports|promptcompute|commitops|contextfile|repoops/i);
      expect(p).not.toMatch(/(src|href)="https?:/i);
      expect(p).not.toMatch(/fetch\(|XMLHttpRequest|import\(/);
    } finally { cleanup(dir); }
  });

  it('says there is no history when the folder is not a repo, and a factory empty state when there is no record', async () => {
    const dir = planFolder();
    try {
      await cli(['plan', 'page', '--cwd', dir]);
      const p = page(dir);
      expect(p).toContain('There is no git history here');
      expect(p).toContain('No factory record yet');
    } finally { cleanup(dir); }
  });

  it('draws the burn-down and the timeline from git history', async () => {
    const dir = planFolder({ 'wp-1-first': '- [ ] 1.1 Agent: a\n- [ ] 1.2 Agent: b\n' });
    try {
      git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'add');
      writeFileSync(join(dir, 'openspec/changes/wp-1-first/tasks.md'), '- [x] 1.1 Agent: a\n- [ ] 1.2 Agent: b\n');
      git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'finish 1.1');
      await cli(['plan', 'page', '--cwd', dir]);
      const p = page(dir);
      expect(p).toContain('1 finished');
      expect(p).toContain('<svg');
      expect(p).not.toContain('There is no git history here');
    } finally { cleanup(dir); }
  });

  it('reads the factory record when there is one and counts the lines it cannot read', async () => {
    const dir = planFolder();
    try {
      withFactory(dir, { 'runs.jsonl': RUNS, 'measures.json': '{"merge rate":{"value":"78%","note":"last week"},"x":3}', 'tuning.jsonl': '{"at":"2026-12-30T11:00:00Z","change":"raise workers","kept":true,"note":"ok"}\n' });
      await cli(['plan', 'page', '--cwd', dir]);
      const p = page(dir);
      expect(p).toContain('worker runs');
      expect(p).toContain('$4.50');
      expect(p).toContain('1 line(s) of the record could not be read');
      expect(p).toContain('merge rate');
      expect(p).toContain('78% (last week)');
      expect(p).toContain('raise workers');
      expect(p).not.toContain('No factory record yet');
    } finally { cleanup(dir); }
  });

  it('refuses with no plan, never replaces a file it did not write, and never writes through a link', async () => {
    const empty = planFolder({});
    const dir = planFolder();
    try {
      const none = await cli(['plan', 'page', '--cwd', empty]);
      expect(none.code).toBe(1);
      expect(none.err).toContain('no plan found');
      writeFileSync(join(dir, 'openspec/master-plan.html'), '<p>mine</p>');
      const r = await cli(['plan', 'page', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('not replacing it');
      expect(readFileSync(join(dir, 'openspec/master-plan.html'), 'utf8')).toBe('<p>mine</p>');
      const o = await cli(['plan', 'page', '--cwd', dir, '--out', 'out/plan.html']);
      expect(o.code, o.err).toBe(0);
      expect(existsSync(join(dir, 'out/plan.html'))).toBe(true);
      try {
        symlinkSync(join(dir, 'elsewhere.txt'), join(dir, 'link.html'));
        const l = await cli(['plan', 'page', '--cwd', dir, '--out', 'link.html']);
        expect(l.code).toBe(1);
        expect(l.err).toContain('is a link');
      } catch { /* a link cannot be made on this machine */ }
    } finally { cleanup(dir); cleanup(empty); }
  });

  it('rejects unknown plan subcommands and --out elsewhere', async () => {
    expect((await cli(['plan', 'nope'])).code).toBe(1);
    expect((await cli(['next', '--out', 'x'])).err).toContain('work with build --managed');
  });
});

describe('plan page parts', () => {
  it('reads a run line and rejects a bad one', () => {
    expect(parseRun('{"at":"2026-12-30T10:00:00Z","outcome":"finished","minutes":5}')).toMatchObject({ outcome: 'finished', minutes: 5, costUsd: 0 });
    expect(parseRun('{"at":"x","outcome":"finished","minutes":5}')).toBeNull();
    expect(parseRun('{"at":"2026-12-30T10:00:00Z","outcome":"won","minutes":5}')).toBeNull();
    expect(parseRun('{"at":"2026-12-30T10:00:00Z","outcome":"failed","minutes":-1}')).toBeNull();
  });

  it('summarizes the window ending at the newest run', () => {
    const runs = [
      { at: '2026-12-01T00:00:00.000Z', worker: 'w', repo: '', task: 'a', outcome: 'finished' as const, minutes: 60, costUsd: 1 },
      { at: '2026-12-29T00:00:00.000Z', worker: 'w', repo: '', task: 'b', outcome: 'finished' as const, minutes: 60, costUsd: 2 },
      { at: '2026-12-30T00:00:00.000Z', worker: 'w', repo: '', task: 'c', outcome: 'failed' as const, minutes: 60, costUsd: 1 },
    ];
    const s = summarize(runs)!;
    expect(s).toMatchObject({ runs: 2, finished: 1, failed: 1, workerHours: 2, costUsd: 3, costPerFinished: 3, finishedPerWorkerHour: 0.5 });
    expect(summarize([])).toBeNull();
  });

  it('reads measures as strings and drops what it cannot show', () => {
    expect(parseMeasures('{"b":2,"a":"x","c":{"value":1},"d":[1],"e":null}')).toEqual({ a: 'x', b: '2', c: '1' });
    expect(parseMeasures('[1]')).toBeNull();
    expect(readFactory(planFolder()).present).toBe(false);
  });

  it('counts a day of history and fills the empty days in the series', () => {
    const h = parseHistory('@@@abc\t2026-12-30T10:00:00Z\tadd\n+++ b/openspec/changes/wp-1/tasks.md\n+- [ ] 1.1 a\n@@@def\t2026-12-28T10:00:00Z\tx\n+++ b/openspec/changes/wp-1/tasks.md\n+- [x] 1.2 b\n');
    const f = flowFromHistory(h);
    expect(f.days['2026-12-30']).toEqual({ added: 1, finished: 0 });
    const s = series(f, 4);
    expect(s.map((d) => d.day)).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']);
    expect(paceOf(f)?.finished).toBe(1);
    expect(series({ days: {} }, 3)).toEqual([]);
    expect(barsSvg(s)).toBe(barsSvg(s));
  });

  it('escapes text in the page and in tables, and renders small markdown', () => {
    expect(table(['A'], [[{ head: 'a', html: '<b>x</b>' }]], 'id"x')).toContain('id="id&quot;x"');
    expect(markdown('# Title\n\nsome `code` <b>\n\n- one\n- two')).toBe('<h3>Title</h3><p>some <code>code</code> &lt;b&gt;</p><ul><li>one</li><li>two</li></ul>');
  });

  it('builds the same data twice', () => {
    const dir = planFolder({ 'wp-1-first': WP1 });
    try {
      const a = renderPage(buildData(dir));
      expect(renderPage(buildData(dir))).toBe(a);
    } finally { cleanup(dir); }
  });
});
