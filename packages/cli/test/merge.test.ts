import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/eval/index.js';
import { errors, policyFrom } from './helpers.js';

const org = `---
policy: org
default:
  effect: require_approval
  approvers: [group:platform]
---

## Org

\`\`\`rules
- id: plan-ok
  match: { action: infra.plan }
  effect: auto_approve
- id: tests-ok
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve
- id: deploy
  match: { action: code.deploy.* }
  effect: require_approval
  approvers: [group:release]
\`\`\`
`;

const child = (rules: string, extra = '') => `---
policy: payments
extends: ../POLICY.md
${extra}---

## Payments

\`\`\`rules
${rules}
\`\`\`
`;

describe('merge', () => {
  it('lets a child tighten a parent auto_approve: the strictest answer wins', () => {
    const p = policyFrom({
      'POLICY.md': org,
      'svc/POLICY.md': child(`- id: no-npm-test-here\n  match: { action: shell.command.run }\n  effect: deny`),
    }, 'svc/POLICY.md');
    expect(errors(p)).toEqual([]);
    expect(p.chain).toEqual(['POLICY.md', 'svc/POLICY.md']);
    const d = evaluate(p, { action: 'shell.command.run', args: { command: 'npm test' } });
    expect(d).toMatchObject({ effect: 'deny', rule: 'no-npm-test-here' });
  });

  it('keeps a parent deny even when the child asks only for approval', () => {
    const p = policyFrom({
      'POLICY.md': org.replace('- id: plan-ok\n  match: { action: infra.plan }\n  effect: auto_approve', '- id: plan-ok\n  match: { action: infra.plan }\n  effect: deny'),
      'svc/POLICY.md': child(`- id: plan-ask\n  match: { action: infra.plan }\n  effect: require_approval\n  approvers: [group:svc]`),
    }, 'svc/POLICY.md');
    expect(evaluate(p, { action: 'infra.plan' })).toMatchObject({ effect: 'deny', rule: 'plan-ok' });
  });

  it('reports the deepest rule on a tie and combines approvers', () => {
    const p = policyFrom({
      'POLICY.md': org,
      'svc/POLICY.md': child(`- id: deploy-payments\n  match: { action: code.deploy.payments }\n  effect: require_approval\n  approvers: [group:payments]`),
    }, 'svc/POLICY.md');
    const d = evaluate(p, { action: 'code.deploy.payments' });
    expect(d.rule).toBe('deploy-payments');
    expect(d.approvers).toEqual(['group:payments', 'group:release']);
  });

  it('a file with no match contributes nothing; the parent answer stands', () => {
    const p = policyFrom({
      'POLICY.md': org,
      'svc/POLICY.md': child(`- id: no-payouts\n  match: { action: payout.* }\n  effect: deny`),
    }, 'svc/POLICY.md');
    expect(evaluate(p, { action: 'infra.plan' })).toMatchObject({ effect: 'auto_approve', rule: 'plan-ok' });
    expect(evaluate(p, { action: 'other.thing' })).toMatchObject({ effect: 'require_approval', rule: '(default)', approvers: ['group:platform'] });
  });

  it('rejects a child auto_approve and names the parent', () => {
    const p = policyFrom({
      'POLICY.md': org,
      'svc/POLICY.md': child(`- id: loosen\n  match: { action: code.deploy.* }\n  effect: auto_approve`),
    }, 'svc/POLICY.md');
    const e = p.diagnostics.find((d) => d.code === 'merge/loosen');
    expect(e).toBeDefined();
    expect(e!.message).toContain('"org"');
    expect(`${e!.file}:${e!.line}`).toBe('svc/POLICY.md:11');
    expect(p.rules.map((r) => r.id)).not.toContain('loosen');
  });

  it('rejects a default in a child and duplicate ids across files', () => {
    const p = policyFrom({
      'POLICY.md': org,
      'svc/POLICY.md': child(`- id: deploy\n  match: { action: code.deploy.x }\n  effect: deny`, 'default:\n  effect: deny\n'),
    }, 'svc/POLICY.md');
    expect(p.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(['merge/default-in-child', 'merge/duplicate-id']));
  });

  it('reports a missing parent and an extends loop', () => {
    const missing = policyFrom({ 'svc/POLICY.md': child('- id: a\n  match: { action: x.y }\n  effect: deny') }, 'svc/POLICY.md');
    expect(errors(missing)).toEqual(['svc/POLICY.md:3:10 extends/missing']);
    const loop = policyFrom({
      'a/POLICY.md': '---\npolicy: a\nextends: ../b/POLICY.md\n---\n',
      'b/POLICY.md': '---\npolicy: b\nextends: ../a/POLICY.md\n---\n',
    }, 'a/POLICY.md');
    expect(loop.diagnostics.map((d) => d.code)).toContain('extends/cycle');
  });

  it('gives the same digest for the same policy and a new one after a change', () => {
    const a = policyFrom({ 'POLICY.md': org });
    const b = policyFrom({ 'POLICY.md': org });
    const c = policyFrom({ 'POLICY.md': org.replace('npm test', 'npm t') });
    expect(a.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(a.digest).toBe(b.digest);
    expect(c.digest).not.toBe(a.digest);
  });
});
