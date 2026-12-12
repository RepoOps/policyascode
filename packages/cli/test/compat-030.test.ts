// Spec 0.2 must not change how a 0.1 file is read. decisions.json was written by the 0.3.0
// bundle (see record.mjs): the digest, the diagnostics and every decision of each 0.2.0-era
// POLICY.md over a fixed set of actions, arguments and env maps. The current code must match.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as api from '../src/index.js';
import { FIXTURES, policyFrom } from './helpers.js';
// @ts-expect-error a plain script, shared with the recording run
import { FILES, record } from './fixtures/v020/record.mjs';

const recorded = JSON.parse(readFileSync(join(FIXTURES, 'v020', 'decisions.json'), 'utf8')) as Record<string, unknown>;

describe('a spec 0.1 file decides as it did in 0.3.0', () => {
  it.each(FILES as string[])('%s: same digest, diagnostics and decisions', (file) => {
    expect(record(api, file)).toEqual(recorded[file]);
  });

  it('a file that says 0.1 and one that says nothing are the same policy', () => {
    const body = 'default:\n  effect: deny\n---\n```rules\n- id: a\n  match: { action: x.*, when: "env.stage == \'prod\'" }\n  effect: auto_approve\n```\n';
    const none = policyFrom({ 'POLICY.md': `---\npolicy: t\n${body}` });
    const said = policyFrom({ 'POLICY.md': `---\npolicy: t\nspec: "0.1"\n${body}` });
    expect(none.digest).toBe(said.digest);
    for (const p of [none, said]) {
      expect(p.spec).toBe('0.1');
      expect(api.evaluate(p, { action: 'x.y', env: { stage: 'prod' } }).effect).toBe('auto_approve');
      // The 0.2 inputs mean nothing to a 0.1 file.
      expect(api.evaluate(p, { action: 'x.y', env: 'prod', context: { stage: 'prod' } }).effect).toBe('deny');
    }
  });

  it('keeps the 0.1 reading where 0.2 differs: a child rule answers before the org default', () => {
    const files = (spec: string) => ({
      'POLICY.md': `---\npolicy: org\nspec: "${spec}"\ndefault:\n  effect: deny\n---\n`,
      'svc/POLICY.md': `---\npolicy: svc\nspec: "${spec}"\nextends: ../POLICY.md\n---\n\`\`\`rules\n- id: ask\n  match: { action: file.read }\n  effect: require_approval\n  approvers: [group:svc]\n\`\`\`\n`,
    });
    expect(api.evaluate(policyFrom(files('0.1'), 'svc/POLICY.md'), { action: 'file.read' })).toMatchObject({ effect: 'require_approval', rule: 'ask' });
    expect(api.evaluate(policyFrom(files('0.2'), 'svc/POLICY.md'), { action: 'file.read' })).toMatchObject({ effect: 'deny', rule: '(default)' });
  });

  it('still refuses what 0.2 adds', () => {
    const codes = (rule: string, test = '') =>
      policyFrom({ 'POLICY.md': `---\npolicy: t\n---\n\`\`\`rules\n${rule}\n\`\`\`\n${test}` }).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
    expect(codes('- { id: a, match: { action: code.*.x }, effect: deny }')).toEqual(['rule/action']);
    expect(codes('- { id: a, match: { action: x }, effect: deny, risk: low }')).toEqual(['rule/risk']);
    expect(codes('- { id: a, match: { action: x }, effect: deny, note: why }')).toEqual(['rule/unknown-field']);
    expect(codes('- { id: a, match: { action: x }, effect: require_approval, approvers: ["user:a@example.com"] }')).toEqual(['rule/approvers']);
    expect(codes('- { id: a, match: { action: x, when: "context.a == 1" }, effect: deny }')).toEqual(['when/unknown-name']);
    expect(codes('- { id: a, match: { action: x }, effect: deny, required_approvals: 11 }')).toEqual([]);
    expect(codes('- { id: a, match: { action: x }, effect: deny }', '```tests\n- { action: x, env: production, expect: deny }\n```\n')).toEqual(['test/env']);
  });
});
