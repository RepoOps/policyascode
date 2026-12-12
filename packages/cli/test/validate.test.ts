import Ajv2020 from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePolicy } from '../src/parse/index.js';
import { formatDiagnostic, loadSchema, validateParsed } from '../src/schema/index.js';
import { FIXTURES, policyFrom } from './helpers.js';

const diag = (src: string) => {
  const p = parsePolicy(src, 'POLICY.md');
  return [...p.diagnostics, ...validateParsed(p)].map((d) => formatDiagnostic(d));
};

const wrap = (rules: string, fm = 'policy: t\n') => `---\n${fm}---\n\n\`\`\`rules\n${rules}\n\`\`\`\n`;

describe('validate', () => {
  it('accepts a good file', () => {
    expect(diag(wrap('- id: a\n  match: { action: shell.command.run }\n  effect: deny'))).toEqual([]);
  });

  it('points at the bad field with file:line:column code message', () => {
    expect(diag(wrap('- id: a\n  match: { action: shell.command.run }\n  effect: block'))).toEqual([
      'POLICY.md:8:11 rule/effect "block" is not an effect; use auto_approve, require_approval, deny',
    ]);
  });

  it('points inside the when expression at an unknown function', () => {
    const out = diag(wrap(`- id: a\n  match:\n    action: shell.command.run\n    when: "args.command.matches('x')"\n  effect: deny`));
    expect(out).toEqual(['POLICY.md:9:25 when/unknown-function unknown function "matches"; allowed: size(x), glob(x, pattern), x.startsWith(s), x.endsWith(s), x.contains(s)']);
  });

  it('flags missing approvers, bad durations, unknown fields and duplicate ids', () => {
    const out = diag(wrap([
      '- id: a',
      '  match: { action: code.deploy.* }',
      '  effect: require_approval',
      '  timeout: soon',
      '  owner: me',
      '- id: a',
      '  match: { action: x.*.y }',
      '  effect: deny',
      '  approvers: [platform]',
    ].join('\n')));
    const codes = out.map((l) => l.split(' ')[1]);
    expect(codes).toEqual(expect.arrayContaining(['rule/approvers', 'rule/timeout', 'rule/unknown-field', 'rule/duplicate-id', 'rule/action']));
  });

  it('requires a policy name and a known spec version', () => {
    expect(diag('---\nspec: "0.9"\n---\n')).toEqual([
      'POLICY.md:1:1 front-matter/policy front matter needs "policy: <name>"',
      'POLICY.md:2:7 front-matter/spec this CLI reads spec "0.1" and "0.2", not "0.9"',
    ]);
  });

  it('warns when a rule auto-approves a critical action', () => {
    const out = diag(wrap('- id: ship\n  match: { action: code.deploy.* }\n  effect: auto_approve'));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/critical\/auto-approve .*PromptReports will still hold it for a person \(warning\)$/);
    expect(diag(wrap('- id: all\n  match: { action: code.* }\n  effect: auto_approve'))[0]).toMatch(/critical/);
    expect(diag(wrap('- id: fine\n  match: { action: code.lint }\n  effect: auto_approve'))).toEqual([]);
  });

  it('checks tests blocks', () => {
    const out = diag('---\npolicy: t\n---\n\n```tests\n- action: code.deploy.*\n  expect: maybe\n  extra: 1\n```\n');
    expect(out.map((l) => l.split(' ')[1]).sort()).toEqual(['test/action', 'test/expect', 'test/unknown-field']);
  });
});

describe('policy.schema.json', () => {
  const ajv = new Ajv2020.default({ allErrors: true, strict: false });
  const validate = ajv.compile(loadSchema('0.1'));

  it('has the published $id', () => {
    expect(loadSchema('0.1').$id).toBe('https://policyascode.com/schema/v0.1.json');
  });

  it('accepts every example as front matter plus rules and tests', () => {
    for (const f of ['solo', 'startup-team', 'regulated', 'support-agent', 'platform-team', 'platform-team/services/payments']) {
      const p = parsePolicy(readFileSync(join(FIXTURES, 'examples', f, 'POLICY.md'), 'utf8'));
      const doc = { ...p.frontMatter, rules: p.rules.map((r) => r.body), tests: p.tests.map((t) => t.body) };
      const ok = validate(doc);
      expect(validate.errors ?? [], f).toEqual([]);
      expect(ok).toBe(true);
    }
  });

  it('agrees with the CLI on bad input', () => {
    const bad = [
      { policy: 'x', rules: [{ id: 'a', match: { action: 'x' }, effect: 'require_approval' }] },
      { policy: 'x', rules: [{ id: 'a', match: { action: 'x.*.y' }, effect: 'deny' }] },
      { policy: 'x', rules: [{ id: 'a', match: { action: 'x' }, effect: 'deny', timeout: 'soon' }] },
      { policy: 'x', tests: [{ action: 'x', expect: 'maybe' }] },
      { spec: '0.1' },
    ];
    for (const doc of bad) expect(validate(doc), JSON.stringify(doc)).toBe(false);
  });

  it('accepts the generated .policyascode/policy.json', async () => {
    const { policyJson } = await import('../src/targets/json/index.js');
    const p = policyFrom({ 'POLICY.md': readFileSync(join(FIXTURES, 'golden-repo', 'POLICY.md'), 'utf8') });
    const ok = validate(policyJson(p));
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });
});
