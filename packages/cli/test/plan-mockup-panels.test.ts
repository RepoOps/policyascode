import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultLayout } from '../src/plan/page/layout.js';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { verifyHtml } from '../src/plan/page/verify.js';
import { cleanup } from './helpers.js';
import { git, planFolder } from './plan-fixture.js';

// wp-201 39.4: the file does all of the approved factory, roles, setup and models mockups, offline, from its own data block.

// Every heading of each approved mockup (docs/mockups/harness/ in the PromptReports repo) and the panel of the file that holds it.
const MOCKUPS: Record<string, [heading: string, panel: string][]> = {
  'factory-dashboards-master-plan.html': [
    ['Factory: workers, efficiency, cost and outcomes', 'factory-summary'], ['What limits output right now', 'factory-limits'], ['Workers', 'factory-workers'], ['Efficiency', 'factory-efficiency'],
    ['Are the workers on the right work?', 'factory-focus'], ['Cost', 'factory-cost'], ['What you pay each vendor', 'factory-costs'], ['Outcomes and what each cost', 'factory-outcomes'],
    ['Set the value of each outcome', 'factory-value'], ['Do these first', 'factory-first'], ['Ways to raise output', 'factory-ways'], ['The tuning log', 'factory-tuning'],
  ],
  'factory-models-context.html': [
    ['Models, context and AI spend', 'models-summary'], ['Model in use per worker', 'models-workers'], ['The routing table: which model for which kind of task', 'models-routing'],
    ['What the learner would change', 'models-learner'], ['Where the context goes', 'models-context'], ['Restarts from a handoff', 'models-restarts'], ['AI spend on your own keys', 'spend-keys'],
    ['AI spend by product', 'spend-products'], ['AI spend by model', 'spend-models'], ['Caps and alerts', 'spend-caps'], ['The provider adapters (task 39.4)', 'models-adapters'],
  ],
  'factory-roles-workbenches.html': [
    ['Approver: Queue', 'approver-queue'], ['Approver: Let the policy decide', 'approver-rules'], ['Factory orchestrator: Waiting for your decision', 'orchestrator-waiting'],
    ['The map: what you can truthfully say', 'gtm-map'], ['What shipped that a campaign could use', 'gtm-shipped'], ['Campaigns', 'gtm-campaigns'], ['Context steward', 'context-steward'],
    ['Governor', 'governor'], ['What the system learned this week', 'learned'],
  ],
  'factory-roles-setup.html': [
    ['First run: a founder holds every role', 'roles'], ['The package alone: roles follow GitHub permissions', 'roles'], ['The hosted dashboard: roles managed by PromptReports', 'roles'],
    ['Members waiting for a role', 'roles-waiting'], ['Recent changes to roles', 'roles-changes'],
  ],
  'factory-setup-terminal.html': [
    ['npx policyascode: free, offline, no account', 'setup-steps'], ['npx promptreports: the hosted dashboard', 'setup-steps'], ['Staying current as new versions are released', 'setup-steps'], ['What fills each panel', 'panel-sources'],
  ],
};

const put = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const panel = (html: string, id: string): string => {
  const at = html.indexOf(`id="panel-${id}"`);
  expect(at, id).toBeGreaterThan(0);
  const next = html.indexOf('id="panel-', at + 20);
  return html.slice(at, next < 0 ? html.indexOf('</main>') : next);
};

const run = (n: number, extra: Record<string, unknown> = {}) => JSON.stringify({
  schema: 'policyascode-factory-run/v1', runId: `run_${n}`, taskRef: 'sh-launch 1.1', outcomeRef: 'monthly-close', repo: 'shop', branch: `b${n}`, pullRequest: { number: n, url: `https://example.test/pull/${n}` },
  startedAt: `2026-04-0${n}T10:00:00Z`, endedAt: `2026-04-0${n}T10:30:00Z`, outcome: 'merged', checksFailedFirst: [], reworkRounds: 0, waitMs: { cap: 600000, review: 300000, redMain: 0 },
  rankAtStart: 1, passedOver: [{ ref: 'sh-launch 1.5', rank: 4, reason: 'no done-when line' }], model: 'small-model', effort: 'low', turns: 12, tokens: { new: 1000, cached: 5000, cacheWritten: 500, output: 700 }, costUsd: 2, vendor: 'anthropic', adapter: 'claude',
  route: { class: 'docs/small/low/shop', model: 'small-model', effort: 'low', provider: 'anthropic', source: 'route' },
  restarts: 1, context: { turns: 12, peakContextTokens: 64000, cacheHitRate: 0.8, floorTokens: 22000, costPerTurn: 0.1, unusedShare: 0.2, repeatedReads: 2 }, ...extra,
});

const POLICY = `---
spec: "0.2"
roles:
  schema: roles/v1
  team_owners: [dana]
  holders:
    approver: [dana]
models:
  schema: models/v1
  default: { model: small-model }
  ceilings: { task_usd: 5, day_usd: 50 }
  routes:
    - { kind: docs, model: small-model }
work:
  schema: work/v1
  workers: 2
---

# Rules
`;

const WORKBENCH = {
  schema: 'policyascode-workbench/v1',
  keys: [{ key: 'workers key', provider: 'anthropic', spend: '$10', cap: '$100', calls: 40, state: 'ok' }],
  products: [{ product: 'worker runs', spend: '$10', calls: 40, purpose: 'plan and execute' }],
  caps: [{ who: 'the worker pool', cap: '$100', used: '$10', alerts: 'at 80%' }],
  approvals: [{ request: 'send the reminder', from: 'sales agent', risk: 'high', waiting: '2h', record: 'new kind' }],
  policySuggestions: [{ suggestion: 'merge plan only changes', record: '118 of 120', undone: 0, items: 35 }],
  gtmMap: [{ what: 'shipped and provable', count: 38, note: '4 this week' }],
  gtmShipped: [{ shipped: 'cost per outcome', when: '2026-04-01', proof: 'run record', audience: 'engineering leads' }],
  campaigns: [{ campaign: 'launch note', audience: '640', claims: '6 ok', state: 'waiting', cost: '$0', meetings: 0 }],
  memoryProposals: [{ proposal: 'use the paged lookup', from: 'w2', evidence: 'PR 9', effect: 'one less retry' }],
  governorChanges: [{ change: 'workers 6 to 8', kind: 'tuner', by: 'suggested', effect: 'more cost' }],
  learned: [{ from: '118 merges', learned: 'this kind is safe', changed: 'suggested a rule', state: 'waiting' }],
  membersWaiting: [{ member: 'jo', joined: '2026-04-01', permission: 'write', canHold: 'any role but team owner' }],
  roleChanges: [{ when: '2026-04-01', change: 'jo joins approver', by: 'dana', where: 'pull request 4' }],
};

function fixture(): string {
  const dir = planFolder({ 'sh-launch': '# Open the shop\n- [ ] 1.1 Agent: shop: the order form (outcome: monthly-close) (done when a test passes)\n- [ ] 1.2 Owner: open the payment account\n' });
  put(dir, 'POLICY.md', POLICY);
  put(dir, 'openspec/value.json', JSON.stringify({ schema: 'policyascode-value/v1', outcomes: { 'monthly-close': { weight: 4 } }, neededBy: {} }));
  put(dir, 'openspec/costs.json', JSON.stringify({ vendors: [{ vendor: 'Hosting', usd: 40 }] }));
  put(dir, 'openspec/factory/runs.jsonl', `${[1, 2, 3, 4, 5, 6].map((n) => run(n)).join('\n')}\n`);
  put(dir, 'openspec/factory/learner.json', JSON.stringify({ schema: 'policyascode-learner/v1', overrides: {}, reverted: [], proposals: [{ class: 'docs/small/low/shop', to: 'smaller-model', reason: 'quality held', at: '2026-04-06T11:00:00Z' }] }));
  put(dir, 'openspec/factory/workbench.json', JSON.stringify(WORKBENCH));
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'plan');
  return dir;
}

describe('the panels of the approved mockups', () => {
  it('are each in a file built from a fixture, filled from the data the file carries', () => {
    const dir = fixture();
    try {
      const html = pageOf(buildData(dir, defaultLayout()));
      for (const [mockup, list] of Object.entries(MOCKUPS)) {
        for (const [heading, id] of list) {
          const body = panel(html, id);
          // a filled panel: a table, tiles or a chart, never the empty state alone
          expect(body, `${mockup}: ${heading}`).toMatch(/<table|class="tile"|<svg|class="bar"/);
        }
      }
      expect(panel(html, 'factory-limits')).toContain('Waiting on the pull request cap');
      expect(panel(html, 'factory-focus')).toContain('no done-when line');
      expect(panel(html, 'factory-first')).toContain('sh-launch 1.1');
      expect(panel(html, 'models-routing')).toContain('docs/small/low/shop');
      expect(panel(html, 'spend-models')).toContain('$12.00');
      expect(panel(html, 'roles')).toContain('policyascode roles handoff dana &lt;login&gt; approver');
      expect(panel(html, 'approver-queue')).toContain('send the reminder');
      expect(html).toContain('id="detail"');
      expect(verifyHtml(html).ok).toBe(true);
    } finally { cleanup(dir); }
  });

  it('say how each is filled when there is nothing, and build the same bytes twice', () => {
    const dir = planFolder({ 'wp-1-first': '- [ ] 1.1 Agent: do the thing\n' });
    try {
      const html = pageOf(buildData(dir, defaultLayout()));
      for (const list of Object.values(MOCKUPS)) for (const [, id] of list) expect(html).toContain(`id="panel-${id}"`);
      expect(panel(html, 'approver-queue')).toContain('openspec/factory/workbench.json');
      expect(panel(html, 'models-summary')).toContain('policyascode work');
      expect(panel(html, 'roles')).toContain('policyascode init');
      expect(pageOf(buildData(dir, defaultLayout()))).toBe(html);
      expect(verifyHtml(html).ok).toBe(true);
    } finally { cleanup(dir); }
  });

  it('marks the page when the workbench rows are sample data', () => {
    const dir = fixture();
    try {
      put(dir, 'openspec/factory/workbench.json', JSON.stringify({ ...WORKBENCH, sample: true }));
      const html = pageOf(buildData(dir, defaultLayout()));
      expect(panel(html, 'summary')).toContain('openspec/factory/workbench.json');
    } finally { cleanup(dir); }
  });
});
