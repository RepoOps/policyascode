import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guardLayout } from '../src/plan/page/guard.js';
import { defaultLayout, LAYOUT_PATH, layoutText, parseLayout } from '../src/plan/page/layout.js';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { coerceOption, optionProblem, panelDef, REGISTRY, reservedId } from '../src/plan/page/registry.js';
import { sourceProblem } from '../src/plan/page/custom.js';
import { extract } from '../src/plan/page/record.js';
import { verifyHtml } from '../src/plan/page/verify.js';
import { cleanup, cli } from './helpers.js';
import { planFolder, withFactory } from './plan-fixture.js';

const page = (dir: string) => readFileSync(join(dir, 'openspec/master-plan.html'), 'utf8');
const withLayout = (dir: string, mutate: (l: Record<string, any>) => void) => {
  const l = JSON.parse(layoutText(defaultLayout()));
  mutate(l);
  mkdirSync(join(dir, 'openspec'), { recursive: true });
  writeFileSync(join(dir, LAYOUT_PATH), JSON.stringify(l));
};

describe('the panel registry', () => {
  it('gives every panel a stable id, defaults, an options schema, the data it needs and the version it arrived in', () => {
    const ids = REGISTRY.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of REGISTRY) {
      expect(d.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(d.arrived).toBeGreaterThanOrEqual(1);
      expect(d.defaults.id).toBe(d.id);
      expect(Array.isArray(d.needs)).toBe(true);
      for (const k of Object.keys(d.defaults.options)) expect(d.options[k], `${d.id} option ${k} has a schema`).toBeDefined();
      for (const a of d.aliases) expect(ids.includes(a), `${a} is a former id, not a live one`).toBe(false);
    }
    expect(panelDef('summary')?.needs).toContain('tasks');
    expect(panelDef('nope')).toBeUndefined();
  });

  it('checks option names and values against the schema, and reads command line text by type', () => {
    const d = panelDef('start-next')!;
    expect(optionProblem(d, 'top', 5)).toBeNull();
    expect(optionProblem(d, 'top', 0)).toContain('1 or more');
    expect(optionProblem(d, 'top', 'x')).toContain('must be a number');
    expect(optionProblem(d, 'nope', 1)).toContain('has no option "nope"');
    expect(optionProblem(panelDef('summary')!, 'top', 1)).toContain('takes no options');
    expect(optionProblem(panelDef('changes')!, 'openOnly', 'yes')).toContain('true or false');
    expect(coerceOption(d.options.top, '7')).toBe(7);
    expect(coerceOption(panelDef('changes')!.options.openOnly, 'true')).toBe(true);
    expect(coerceOption(d.options.sort, '-Task')).toBe('-Task');
  });

  it('a layout with a wrong value for a declared option is refused, and an unknown id is still kept', () => {
    const l = JSON.parse(layoutText(defaultLayout()));
    l.panels[3].options.top = 0;
    expect(parseLayout(JSON.stringify(l)).errors.join(' ')).toContain('panels[3].options.top: top must be 1 or more');
    const k = JSON.parse(layoutText(defaultLayout()));
    k.panels.push({ id: 'from-the-future', title: 'Later' });
    expect(parseLayout(JSON.stringify(k)).layout?.panels.at(-1)?.id).toBe('from-the-future');
  });

  it('reserves built in ids so a custom panel cannot take one', () => {
    expect(reservedId('summary')).toBe(true);
    expect(reservedId('mine')).toBe(false);
    const l = JSON.parse(layoutText(defaultLayout()));
    l.panels.push({ id: 'summary2', custom: { show: 'tile', sources: ['plan:open'] } });
    expect(parseLayout(JSON.stringify(l)).errors).toEqual([]);
    l.panels[0].custom = { show: 'tile', sources: ['plan:open'] };
    expect(parseLayout(JSON.stringify(l)).errors.join(' ')).toContain('built in panel');
  });
});

describe('custom panels', () => {
  it('shows a factory measure as a tile, a table and a chart, in the file, with no code', async () => {
    const dir = planFolder();
    try {
      withFactory(dir, { 'measures.json': JSON.stringify({ 'cost per task': '$2.40', 'merge rate': '82%', 'review hours': '14', note: 'good' }) });
      withLayout(dir, (l) => {
        l.panels.push(
          { id: 'cost-tile', title: 'Cost', custom: { show: 'tile', sources: ['measure:cost per task'] } },
          { id: 'rate-table', title: 'Rates', custom: { show: 'table', sources: ['measure:merge rate', 'measure:note', 'plan:open'] } },
          { id: 'hours-chart', title: 'Hours', custom: { show: 'chart', sources: ['measure:review hours', 'measure:merge rate', 'measure:note'] } },
        );
      });
      const r = await cli(['plan', 'page', '--cwd', dir]);
      expect(r.code, r.err).toBe(0);
      const html = page(dir);
      expect(html).toContain('id="panel-cost-tile"');
      expect(html).toMatch(/<div class="tile" title="[^"]*typed[^"]*"><b>\$2\.40<\/b><span>cost per task<\/span>/);
      const t = html.slice(html.indexOf('id="panel-rate-table"'), html.indexOf('id="panel-hours-chart"'));
      expect(t).toContain('<td>merge rate</td><td data-v="82">82%</td>');
      expect(t).toContain('<td>note</td><td>good</td>');
      expect(t).toContain('tasks open');
      expect(t).toContain('typed in openspec/factory/measures.json and not checked');
      const c = html.slice(html.indexOf('id="panel-hours-chart"'));
      expect(c).toContain('class="bar" role="img"');
      expect(c).toContain('width:100.0%');
      expect(c).toContain('width:17.1%');
      expect(c).toContain('Not a number, left out of the chart: note');
      expect(verifyHtml(html).ok).toBe(true);
      expect(extract(html)!.layout.panels.at(-1)?.custom?.show).toBe('chart');
      const before = html;
      await cli(['plan', 'page', '--cwd', dir]);
      expect(page(dir)).toBe(before);
    } finally { cleanup(dir); }
  });

  it('shows plan fields and says so when a measure is missing', () => {
    const dir = planFolder();
    try {
      const l = defaultLayout();
      l.panels.push({ id: 'counts', visible: true, title: 'Counts', section: 'plan', place: 'full', options: {}, custom: { show: 'tile', sources: ['plan:open', 'plan:done', 'plan:changes', 'measure:gone'] } });
      const html = pageOf(buildData(dir, l));
      const c = html.slice(html.indexOf('id="panel-counts"'));
      expect(c).toContain('<b>6</b><span>tasks open</span>');
      expect(c).toContain('<b>1</b><span>tasks done</span>');
      expect(c).toContain('<b>not in the record</b><span>gone</span>');
      expect(c).toContain('<span>Ship the app</span>');
    } finally { cleanup(dir); }
  });

  it('refuses a source that is neither a plan field nor a measure', () => {
    expect(sourceProblem('plan:open')).toBeNull();
    expect(sourceProblem('measure:x y')).toBeNull();
    expect(sourceProblem('plan:nope')).toContain('not a plan field');
    expect(sourceProblem('measure:')).toContain('measure name');
    expect(sourceProblem('file:/etc/passwd')).toContain('must start with plan: or measure:');
    const l = JSON.parse(layoutText(defaultLayout()));
    l.panels.push({ id: 'x', custom: { show: 'pie', sources: ['plan:open'] } });
    expect(parseLayout(JSON.stringify(l)).errors.join(' ')).toContain('custom.show must be table, tile or chart');
    l.panels[l.panels.length - 1].custom = { show: 'tile', sources: [] };
    expect(parseLayout(JSON.stringify(l)).errors.join(' ')).toContain('custom.sources');
  });
});

describe('guardrails on the layout', () => {
  const refusal = (mutate: (l: Record<string, any>) => void) => parseLayout(JSON.stringify((() => { const l = JSON.parse(layoutText(defaultLayout())); mutate(l); return l; })())).errors.join(' | ');

  it('refuses a layout that hides or drops the summary panel, which carries the freshness line', () => {
    expect(refusal((l) => { l.panels[0].visible = false; })).toContain('summary panel is hidden');
    expect(refusal((l) => { l.panels = l.panels.slice(1); })).toContain('has no summary panel');
    expect(refusal((l) => { l.panels[1].visible = false; l.panels[2].visible = false; })).toBe('');
  });

  it('refuses an option that would turn off the labels, the freshness line, the sample marker or the limits notice', () => {
    expect(refusal((l) => { l.panels[1].options.showLabels = false; })).toContain('labels that mark an approximate or typed figure');
    expect(refusal((l) => { l.panels[5].options.typed = false; })).toContain('labels that mark an approximate or typed figure');
    expect(refusal((l) => { l.panels[0].options.hideFreshness = true; })).toContain('The freshness line cannot be switched off');
    expect(refusal((l) => { l.panels[1].options.sample = false; })).toContain('sample data marker');
    expect(refusal((l) => { l.panels[9].options.limits = false; })).toContain('fixed limits of the tuner');
  });

  it('refuses hiding the tuning log once the tuner has a record, and not before', async () => {
    const dir = planFolder();
    try {
      const l = defaultLayout();
      l.panels.find((p) => p.id === 'factory-tuning')!.visible = false;
      expect(guardLayout(l)).toEqual([]);
      expect(guardLayout(l, { factory: { present: true, runs: [], skipped: 0, measures: null, tuning: [] } })).toEqual([]);
      const on = { factory: { present: true, runs: [], skipped: 0, measures: null, tuning: [{ at: '2026-12-30T10:00:00.000Z', change: 'x', kept: true, note: '' }] } };
      expect(guardLayout(l, on)[0]).toContain('tuner is on');
      withFactory(dir, { 'tuning.jsonl': '{"at":"2026-12-30T10:00:00Z","change":"raise workers","kept":true,"note":"ok"}' });
      withLayout(dir, (x) => { x.panels.find((p: { id: string }) => p.id === 'factory-tuning').visible = false; });
      const r = await cli(['plan', 'page', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('the tuner is on');
    } finally { cleanup(dir); }
  });

  it('plan page stops with the reason when the layout file hides the summary', async () => {
    const dir = planFolder();
    try {
      withLayout(dir, (l) => { l.panels[0].visible = false; });
      const r = await cli(['plan', 'page', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`${LAYOUT_PATH}: the summary panel is hidden`);
    } finally { cleanup(dir); }
  });
});
