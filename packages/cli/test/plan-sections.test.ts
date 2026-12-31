import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultLayout } from '../src/plan/page/layout.js';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { REGISTRY } from '../src/plan/page/registry.js';
import { verifyHtml } from '../src/plan/page/verify.js';
import { cleanup } from './helpers.js';
import { git, planFolder } from './plan-fixture.js';

// wp-201 43.7: every section of the approved design is drawn from the person's own data, and a section with none says how to fill it.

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
const FAMILY = /promptreports|promptcompute|contextfile|repoops|salesascode|commitops|bookly|trailmix|rivera/i;

describe('the sections of the approved design', () => {
  it('has every section on a bare plan, each with a way to fill it and nothing made up', () => {
    const dir = planFolder({ 'wp-1-first': '- [ ] 1.1 Agent: do the thing\n' });
    try {
      const html = pageOf(buildData(dir, defaultLayout()));
      for (const p of REGISTRY.filter((x) => x.id !== 'summary')) expect(html, p.id).toContain(`id="panel-${p.id}"`);
      expect(panel(html, 'readiness')).toContain('No launch list yet');
      expect(panel(html, 'launch-list')).toContain('policyascode sources interview');
      expect(panel(html, 'approvals')).toContain('No rules yet');
      expect(panel(html, 'approvals-dashboard')).toContain('No session logs are accepted');
      expect(panel(html, 'mockups')).toContain('policyascode sources');
      expect(panel(html, 'websites')).toContain('No website has been read');
      expect(panel(html, 'models')).toContain('no <code>models</code> section');
      expect(panel(html, 'machine')).toContain('policyascode setup --step workers');
      expect(panel(html, 'strategy')).toContain('Nothing kept from a draft yet');
      expect(panel(html, 'task-timeline')).toContain('commit the plan');
      expect(panel(html, 'factory-outcomes')).toContain('No task names an outcome yet');
      expect(html).not.toMatch(FAMILY);
      expect(html).not.toContain('&lt;code&gt;');
      expect(verifyHtml(html).ok).toBe(true);
    } finally { cleanup(dir); }
  });

  it('fills the launch list, products, rules, outcomes, models, work queue and timeline from the repo', () => {
    const dir = planFolder({
      'sh-launch': '# Open the shop\n- [x] 1.1 Agent: shop: the order form\n- [ ] 1.2 Owner: open the payment account\n- [ ] 1.3 Operator: shop: switch payments on after 1.2\n',
      'sh-export': '# Export\n- [ ] 1.1 Agent: admin: export as CSV (outcome: monthly-close)\n',
    });
    try {
      put(dir, 'POLICY.md', '---\nspec: "0.2"\nmodels:\n  schema: models/v1\n  default: { model: small-model }\n  floor: { model: big-model }\nwork:\n  workers: 2\n---\n\n# Rules\n\n```rules\n- id: deploys\n  match: { action: code.deploy.production }\n  effect: require_approval\n  approvers: [role:owner]\n```\n');
      put(dir, 'openspec/value.json', JSON.stringify({ schema: 'policyascode-value/v1', outcomes: { 'monthly-close': { weight: 4 } }, neededBy: { 'sh-export 1.1': '2026-05-01' } }));
      put(dir, 'openspec/factory/runs.jsonl', '{"at":"2026-04-01T10:00:00Z","worker":"w1","repo":"admin","task":"sh-export 1.1","outcome":"finished","minutes":30,"costUsd":2}\n');
      git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'plan');
      const html = pageOf(buildData(dir, defaultLayout()));
      expect(panel(html, 'readiness')).toContain('<b>1 of 3</b><span>launch tasks done</span>');
      expect(panel(html, 'readiness')).toContain('waits for sh-launch 1.2');
      expect(panel(html, 'by-product')).toContain('<td>admin</td><td data-v="1">1</td>');
      expect(panel(html, 'by-product')).toContain('All products');
      expect(html).toContain('data-proj="admin"');
      expect(panel(html, 'approvals')).toContain('waits for a person</td><td>role:owner');
      expect(panel(html, 'factory-outcomes')).toMatch(/monthly-close.*2026-05-01.*\$2\.00/s);
      expect(panel(html, 'models')).toContain('big-model');
      expect(panel(html, 'machine')).toContain('<td>workers</td><td>2</td>');
      expect(panel(html, 'operator-items')).toContain('sh-launch 1.3');
      expect(panel(html, 'owner-waiting')).toContain('open the payment account');
      expect(panel(html, 'progress')).toContain('href="#sh-export"');
      expect(panel(html, 'task-timeline')).toContain('export as CSV');
      expect(html).not.toMatch(FAMILY);
      expect(verifyHtml(html).ok).toBe(true);
    } finally { cleanup(dir); }
  });
});
