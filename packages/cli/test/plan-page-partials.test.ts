import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { costsOf, parseLearner } from '../src/plan/page/factory.js';
import { guardLayout, sampleSources, tunerIsOn } from '../src/plan/page/guard.js';
import { defaultLayout } from '../src/plan/page/layout.js';
import { buildData, buildPage } from '../src/plan/page/model.js';
import { limitsNotice } from '../src/plan/page/panels.js';
import { optionProblem, panelDef, REGISTRY } from '../src/plan/page/registry.js';
import { renderPage } from '../src/plan/page/render.js';
import { RENDERER_VERSION } from '../src/plan/page/types.js';
import { BANNED_ACTIONS, HARD_LIMITS } from '../src/work/limits.js';
import { emptyState, LEARNER_SCHEMA, writeState } from '../src/work/learner.js';
import { cleanup } from './helpers.js';
import { planFolder, RUNS, withFactory } from './plan-fixture.js';

// wp-201 30.19, 33.7, 35.6 and 40.9: the value proposals of `plan build`, the learner and the costs on the page, and the two guarded lines.

const put = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');
const TUNER_ON = '---\nspec: "0.2"\nfactory:\n  schema: factory/v1\n  tuner: suggest\n---\n\n# Policy\n';
const TUNER_OFF = '---\nspec: "0.2"\nfactory:\n  schema: factory/v1\n  tuner: off\n---\n\n# Policy\n';
const TYPED = JSON.stringify({
  schema: 'policyascode-costs/v1', period: 'month', currency: 'USD', source: 'typed', checked: false, approximate: true,
  vendors: [{ vendor: 'Claude', usd: 400, source: 'typed', approximate: true }, { vendor: 'Railway', usd: 1500.5, source: 'typed', approximate: true }],
});
const OUTCOMES = '# Launch\n- [ ] 1.1 Agent: app: build the page (outcome: launch-ready)\n- [ ] 1.2 Agent: app: write the guide (knowledge outcome: user-guide)\n- [x] 1.3 Agent: app: old work (outcome: finished-one)\n- [ ] 1.4 Agent: app: weighed already (outcome: weighed)\n';

async function build(dir: string): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(['plan', 'build', '--cwd', dir], { out: (l) => out.push(l), err: (l) => err.push(l) }, { planBuild: { fetchers: {}, env: {}, today: '2026-12-30' } });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('30.19: plan build writes the value proposals', () => {
  it('proposes a weight for each open outcome the plan names, and never changes a weight a person set', async () => {
    const dir = planFolder({ 'wp-1-launch': OUTCOMES });
    try {
      put(dir, 'openspec/value.json', JSON.stringify({ schema: 'policyascode-value/v1', outcomes: { weighed: { weight: 4, launchCritical: true } }, neededBy: { 'wp-1 1.1': '2027-01-15' } }, null, 2));
      const r = await build(dir);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('2 value proposals in openspec/value.json');
      const v = JSON.parse(read(dir, 'openspec/value.json'));
      expect(Object.keys(v.proposals).sort()).toEqual(['launch-ready', 'user-guide']);
      expect(v.proposals['launch-ready'].weight).toBe(1);
      // the person's weight, launch flag and date are as they were; a done task and a weighed outcome get no proposal
      expect(v.outcomes).toEqual({ weighed: { weight: 4, launchCritical: true } });
      expect(v.neededBy).toEqual({ 'wp-1 1.1': '2027-01-15' });
      // a second run changes nothing
      const bytes = read(dir, 'openspec/value.json');
      await build(dir);
      expect(read(dir, 'openspec/value.json')).toBe(bytes);
    } finally { cleanup(dir); }
  });

  it('keeps a proposal a person already edited, and writes no value file for a plan with no outcome', async () => {
    const dir = planFolder({ 'wp-1-launch': OUTCOMES });
    const bare = planFolder();
    try {
      put(dir, 'openspec/value.json', JSON.stringify({ schema: 'policyascode-value/v1', outcomes: {}, neededBy: {}, proposals: { 'launch-ready': { weight: 3, reason: 'I think it is a 3' } } }));
      await build(dir);
      expect(JSON.parse(read(dir, 'openspec/value.json')).proposals['launch-ready']).toEqual({ weight: 3, reason: 'I think it is a 3' });
      const r = await build(bare);
      expect(r.code, r.err).toBe(0);
      expect(() => read(bare, 'openspec/value.json')).toThrow();
    } finally { cleanup(dir); cleanup(bare); }
  });
});

describe('33.7: the learner shows on the tuning panel', () => {
  const learnerFile = () => {
    const s = emptyState();
    s.overrides['small-code'] = { class: 'small-code', from: 'claude-sonnet-5-5', to: 'claude-haiku-5', appliedAt: '2026-12-30T12:00:00Z', before: { model: 'claude-sonnet-5-5', runs: 20, mergeUnchanged: 0.9, firstTimeCheckPass: 0.8, costPerMergedTask: 2.5 } };
    s.reverted.push({ class: 'docs', from: 'claude-sonnet-5-5', to: 'claude-haiku-5', appliedAt: '2026-12-28T09:00:00Z', before: { model: 'claude-sonnet-5-5', runs: 9, mergeUnchanged: 0.95, firstTimeCheckPass: 0.9, costPerMergedTask: 3 }, revertedAt: '2026-12-29T09:00:00Z', why: 'merge unchanged fell from 95% to 70%' });
    s.proposals.push({ class: 'research', to: 'gpt-x', reason: 'the provider is not allowed', at: '2026-12-30T13:00:00Z' });
    return s;
  };

  it('reads applied, reverted and refused moves as model changes, in order', () => {
    const dir = planFolder();
    try {
      writeState(dir, learnerFile());
      const moves = parseLearner(read(dir, 'openspec/factory/learner.json'));
      expect(moves.map((m) => [m.class, m.step])).toEqual([['docs', 'applied'], ['docs', 'reverted'], ['small-code', 'applied'], ['research', 'proposed']]);
      expect(moves[1]).toMatchObject({ from: 'claude-haiku-5', to: 'claude-sonnet-5-5', note: 'merge unchanged fell from 95% to 70%' });
      expect(parseLearner('not json')).toEqual([]);
      expect(parseLearner(JSON.stringify({ schema: LEARNER_SCHEMA, overrides: { x: { to: 5 } }, reverted: 'no', proposals: [null] }))).toEqual([]);
    } finally { cleanup(dir); }
  });

  it('draws them beside the tuner steps without changing the tuner rows', () => {
    const dir = planFolder();
    try {
      withFactory(dir, { 'tuning.jsonl': '{"at":"2026-12-30T10:00:00Z","change":"raise workers from 2 to 3","kept":true,"note":"cap not reached","step":"kept"}\n' });
      const without = renderPage(buildData(dir, defaultLayout()));
      writeState(dir, learnerFile());
      const html = renderPage(buildData(dir, defaultLayout()));
      const row = (h: string) => /<tr><td data-v="\d+">2026-12-30 10:00 UTC<\/td><td>raise workers from 2 to 3<\/td><td>kept<\/td><td>cap not reached<\/td><\/tr>/.exec(h)?.[0];
      expect(row(without)).toBeDefined();
      expect(row(html)).toBe(row(without));
      expect(html).toContain('<span class="chip">model</span> for <code>small-code</code>: <code>claude-sonnet-5-5</code> to <code>claude-haiku-5</code>');
      expect(html).toContain('<span class="chip">model</span> back to <code>docs</code>: <code>claude-haiku-5</code> to <code>claude-sonnet-5-5</code>');
      expect(html).toContain('the provider is not allowed');
      expect(html).toContain('the model it replaced: merge unchanged 90%, $2.50 per merged task');
    } finally { cleanup(dir); }
  });

  it('shows the learner alone, with no tuning log, and counts it as the tuner being on', () => {
    const dir = planFolder();
    try {
      writeState(dir, learnerFile());
      const d = buildData(dir, defaultLayout());
      expect(d.factory.tuning).toEqual([]);
      expect(d.factory.learner).toHaveLength(4);
      expect(tunerIsOn(d.factory)).toBe(true);
      expect(renderPage(d)).toContain('claude-haiku-5');
    } finally { cleanup(dir); }
  });
});

describe('35.6: the costs panel', () => {
  it('is in the registry at renderer version 2 with options a layout can set', () => {
    const def = panelDef('factory-costs');
    expect(RENDERER_VERSION).toBeGreaterThanOrEqual(2);
    expect(def?.arrived).toBe(2);
    expect(def?.needs).toEqual(['costs']);
    expect(Object.keys(def?.options ?? {}).sort()).toEqual(['columns', 'sort', 'top']);
    expect(optionProblem(def!, 'top', 0)).toContain('1 or more');
    expect(optionProblem(def!, 'labels', false)).toContain('has no option');
    expect(REGISTRY.filter((p) => p.arrived === 2).map((p) => p.id)).toEqual(['factory-costs', 'sources', 'interview', 'strategy']);
  });

  it('shows typed bills labeled typed and approximate, and never checked', () => {
    const dir = planFolder();
    try {
      put(dir, 'openspec/costs.json', TYPED);
      const html = renderPage(buildData(dir, defaultLayout()));
      const panel = /<div class="panel half" id="panel-factory-costs".*?<\/div><\/div>/s.exec(html)?.[0] ?? '';
      expect(panel).toContain('$1,900.50 a month across 2 vendors');
      expect(panel).toContain('Claude');
      expect(panel).toContain('$1,500.50');
      expect(panel.match(/<span class="chip">typed<\/span> <span class="chip">approximate<\/span>/g)).toHaveLength(2);
      expect(panel).toContain('typed by a person');
      expect(panel).not.toMatch(/checked/i);
    } finally { cleanup(dir); }
  });

  it('shows a file that claims a check as typed anyway and says so, and reads the columns option', () => {
    const c = costsOf(JSON.parse(TYPED.replace('"checked":false', '"checked":true')));
    expect(c?.claimsMore).toBe(true);
    const dir = planFolder();
    try {
      put(dir, 'openspec/costs.json', TYPED.replace('"checked":false', '"checked":true'));
      const layout = defaultLayout();
      layout.panels.find((p) => p.id === 'factory-costs')!.options = { top: 1, columns: 'Vendor,Bill a month', sort: '-Bill a month' };
      const html = renderPage(buildData(dir, layout));
      expect(html).toContain('This page cannot check a bill, so it shows every figure as typed.');
      expect(html).toContain('1 more vendor(s) not shown.');
      expect(html).not.toContain('<th>Source</th><th>Label</th></tr></thead><tbody><tr><td>Railway');
    } finally { cleanup(dir); }
  });

  it('has an honest empty state with no file, and with a file it cannot read as typed bills', () => {
    const dir = planFolder();
    try {
      expect(renderPage(buildData(dir, defaultLayout()))).toContain('No costs file yet. Run <code>policyascode setup --step costs</code>');
      put(dir, 'openspec/costs.json', '{"claude":10}');
      const html = renderPage(buildData(dir, defaultLayout()));
      expect(html).toContain('holds no vendor with a monthly bill');
      expect(html).not.toContain('a month across');
    } finally { cleanup(dir); }
  });
});

describe('40.9: the sample data marker and the notice of the fixed limits', () => {
  const sampleRuns = RUNS.replace('"costUsd":3}', '"costUsd":3,"sample":true}');

  it('shows the marker whenever a figure comes from a file that says it is sample data, and not otherwise', () => {
    const dir = planFolder();
    const real = planFolder();
    try {
      withFactory(dir, { 'runs.jsonl': sampleRuns });
      withFactory(real, { 'runs.jsonl': RUNS });
      const html = renderPage(buildData(dir, defaultLayout()));
      expect(html).toContain('<b>Sample data.</b>');
      expect(html).toContain('<code>openspec/factory/runs.jsonl</code>');
      expect(html.indexOf('id="sample-data"')).toBeLessThan(html.indexOf('id="panel-factory-summary"'));
      expect(renderPage(buildData(real, defaultLayout()))).not.toContain('Sample data.');
      // measures.json and costs.json say it with a top level "sample": true
      put(dir, 'openspec/costs.json', JSON.stringify({ sample: true, ...JSON.parse(TYPED) }));
      withFactory(dir, { 'measures.json': '{"sample":true,"cost per task":"3.10"}' });
      expect(sampleSources(buildData(dir, defaultLayout()).factory, buildData(dir, defaultLayout()).settings)).toEqual(['openspec/costs.json', 'openspec/factory/measures.json', 'openspec/factory/runs.jsonl']);
    } finally { cleanup(dir); cleanup(real); }
  });

  it('keeps the marker when a layout limits the summary, and refuses a layout that hides the panel that carries it', () => {
    const dir = planFolder();
    const real = planFolder();
    try {
      withFactory(dir, { 'runs.jsonl': sampleRuns });
      withFactory(real, { 'runs.jsonl': RUNS });
      const hidden = defaultLayout();
      hidden.panels.find((p) => p.id === 'summary')!.visible = false;
      const refused = guardLayout(hidden, buildData(dir, hidden));
      expect(refused.join('\n')).toContain('the page holds sample data (openspec/factory/runs.jsonl), so the summary panel, which carries the sample data marker, cannot be hidden or left out');
      expect(guardLayout(hidden, buildData(real, hidden))[0]).toContain('sample data marker');
      const gone = defaultLayout();
      gone.panels = gone.panels.filter((p) => p.id !== 'summary');
      expect(guardLayout(gone, buildData(dir, gone)).join('\n')).toContain('the sample data marker');
      for (const k of ['sample', 'showSample', 'hideSample', 'sampleMarker']) {
        const l = defaultLayout();
        l.panels.find((p) => p.id === 'summary')!.options = { [k]: false };
        expect(guardLayout(l)[0]).toContain('ample data marker');
      }
    } finally { cleanup(dir); cleanup(real); }
  });

  it('shows the fixed limits, built from the package limits, whenever the tuner is on', () => {
    const dir = planFolder();
    try {
      put(dir, 'POLICY.md', TUNER_ON);
      const layout = defaultLayout();
      layout.panels.find((p) => p.id === 'factory-tuning')!.options = { top: 1, columns: 'When' };
      const d = buildData(dir, layout);
      expect(d.factory.tunerOn).toBe(true);
      const html = renderPage(d);
      expect(html).toContain('id="tuner-limits"');
      expect(html).toContain(`at most ${HARD_LIMITS.prCap} open pull requests per author, at most ${HARD_LIMITS.maxWorkers} workers at once, ${HARD_LIMITS.budgetMinutes.min} to ${HARD_LIMITS.budgetMinutes.max} minutes for one worker, at most ${HARD_LIMITS.maxBatch} tasks in a batch`);
      for (const b of BANNED_ACTIONS) expect(html).toContain(b.text);
      expect(limitsNotice()).toContain('<code>work.workers</code>');
      expect(html).toContain('No tuning log yet.');
    } finally { cleanup(dir); }
  });

  it('shows no limits notice when the tuner is off or not set up', () => {
    const dir = planFolder();
    const none = planFolder();
    try {
      put(dir, 'POLICY.md', TUNER_OFF);
      expect(renderPage(buildData(dir, defaultLayout()))).not.toContain('tuner-limits');
      expect(renderPage(buildData(none, defaultLayout()))).not.toContain('tuner-limits');
      expect(guardLayout(defaultLayout(), buildData(none, defaultLayout()))).toEqual([]);
    } finally { cleanup(dir); cleanup(none); }
  });

  it('refuses a layout that hides or drops the tuning panel when the tuner is on, by policy, by log or by learner', () => {
    const cases: Record<string, (dir: string) => void> = {
      'the policy turns it on': (dir) => put(dir, 'POLICY.md', TUNER_ON),
      'the tuning log has a line': (dir) => withFactory(dir, { 'tuning.jsonl': '{"at":"2026-12-30T10:00:00Z","change":"x","kept":true,"note":""}\n' }),
      'the learner moved a model': (dir) => { const s = emptyState(); s.proposals.push({ class: 'docs', to: 'm', reason: 'r', at: '2026-12-30T10:00:00Z' }); writeState(dir, s); },
    };
    for (const [name, setup] of Object.entries(cases)) {
      const dir = planFolder();
      try {
        setup(dir);
        const hidden = defaultLayout();
        hidden.panels.find((p) => p.id === 'factory-tuning')!.visible = false;
        const refused = guardLayout(hidden, buildData(dir, hidden));
        expect(refused.join('\n'), name).toContain('the tuning log panel, which carries the notice of the fixed limits of the tuner, cannot be hidden or left out');
        const gone = defaultLayout();
        gone.panels = gone.panels.filter((p) => p.id !== 'factory-tuning');
        expect(guardLayout(gone, buildData(dir, gone)).join('\n'), name).toContain('notice of the fixed limits');
        expect(guardLayout(defaultLayout(), buildData(dir, defaultLayout())), name).toEqual([]);
      } finally { cleanup(dir); }
    }
  });

  it('plan layout refuses the hiding on the command line, with the reason', async () => {
    const dir = planFolder();
    try {
      put(dir, 'POLICY.md', TUNER_ON);
      const out: string[] = [];
      const err: string[] = [];
      await main(['plan', 'layout', 'show', '--cwd', dir], { out: (l) => out.push(l), err: (l) => err.push(l) }, {});
      const code = await main(['plan', 'layout', 'hide', 'factory-tuning', '--cwd', dir], { out: (l) => out.push(l), err: (l) => err.push(l) }, {});
      expect(code).not.toBe(0);
      expect(err.join('\n')).toContain('notice of the fixed limits of the tuner');
    } finally { cleanup(dir); }
  });
});

describe('the page stays the same bytes', () => {
  it('builds the same page twice with a learner, costs, sample data and the tuner on', () => {
    const dir = planFolder();
    try {
      put(dir, 'POLICY.md', TUNER_ON);
      put(dir, 'openspec/costs.json', TYPED);
      withFactory(dir, { 'runs.jsonl': RUNS.replace('"costUsd":3}', '"costUsd":3,"sample":true}') });
      const s = emptyState();
      s.proposals.push({ class: 'docs', to: 'm', reason: 'r', at: '2026-12-30T10:00:00Z' });
      writeState(dir, s);
      expect(buildPage(dir)).toBe(buildPage(dir));
    } finally { cleanup(dir); }
  });
});
