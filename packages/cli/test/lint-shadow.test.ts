import { describe, expect, it } from 'vitest';
import { formatRuleLint, lintRules } from '../src/lint/shadow.js';
import { cli, cleanup, tempDir, policyFrom, FIXTURES } from './helpers.js';
import { cpSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = (rules: string, front = '') => `---
policy: p
${front}default:
  effect: require_approval
  approvers: [role:admin]
---

## Rules

\`\`\`rules
${rules}
\`\`\`
`;

const lintOf = (rules: string, front = '') => lintRules(policyFrom({ 'POLICY.md': file(rules, front) }));

describe('rules an earlier rule makes useless (wp-201 16.2, 16.3)', () => {
  it('reports a rule after an identical earlier rule as shadowed', () => {
    const l = lintOf(`- id: first
  match: { action: file.write }
  effect: require_approval
- id: second
  match: { action: file.write }
  effect: require_approval`);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ level: 'warning', code: 'rules/shadowed', rule: 'second', by: 'first' });
  });

  it('reports a later rule under an earlier rule with no condition on a wider action', () => {
    const l = lintOf(`- id: all-files
  match: { action: file.* }
  effect: deny
- id: one-file
  match: { action: file.write, when: "args.path == 'a.txt'" }
  effect: deny`);
    expect(l.map((x) => [x.code, x.rule, x.by])).toEqual([['rules/shadowed', 'one-file', 'all-files']]);
  });

  it('reports a deny after an approval on the same action as a contradiction, higher than a shadow', () => {
    const l = lintOf(`- id: allow-it
  match: { action: code.deploy.production }
  effect: auto_approve
- id: deny-it
  match: { action: code.deploy.production }
  effect: deny
- id: ask-too
  match: { action: code.deploy.production }
  effect: deny`);
    expect(l[0]).toMatchObject({ level: 'contradiction', code: 'rules/contradiction', rule: 'deny-it', by: 'allow-it' });
    expect(l[0]!.message).toContain('the stricter answer is never given');
    expect(l[1]).toMatchObject({ level: 'contradiction', rule: 'ask-too' });
  });

  it('calls a later approval under an earlier deny a contradiction too, without the stricter note', () => {
    const l = lintOf(`- id: no
  match: { action: file.delete }
  effect: deny
- id: yes
  match: { action: file.delete }
  effect: auto_approve`);
    expect(l[0]).toMatchObject({ level: 'contradiction', rule: 'yes', by: 'no' });
    expect(l[0]!.message).not.toContain('stricter answer');
  });

  it('reads two spellings of one condition as the same condition', () => {
    const l = lintOf(`- id: a
  match: { action: shell.command.run, when: "args.command.startsWith('npm publish')" }
  effect: deny
- id: b
  match: { action: shell.command.run, when: "args.command.startsWith( 'npm publish' )" }
  effect: deny`);
    expect(l.map((x) => x.code)).toEqual(['rules/shadowed']);
  });

  it('says it could not check when the conditions differ, and never calls the rule fine', () => {
    const l = lintOf(`- id: a
  match: { action: file.write, when: "args.path == 'a'" }
  effect: deny
- id: b
  match: { action: file.write, when: "args.path == 'b'" }
  effect: deny
- id: c
  match: { action: file.write, when: "args.path == 'c'" }
  effect: deny`);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ level: 'note', code: 'rules/not-compared', rules: ['b', 'c'] });
    expect(formatRuleLint(l[0]!)).toContain('could not check 2 rules');
  });

  it('reports nothing for a later rule that an earlier one does not cover', () => {
    expect(
      lintOf(`- id: narrow
  match: { action: file.write, when: "args.path == 'a'" }
  effect: deny
- id: broad
  match: { action: file.write }
  effect: require_approval`),
    ).toEqual([]);
    expect(
      lintOf(`- id: one
  match: { action: file.write }
  effect: deny
- id: other
  match: { action: file.read }
  effect: auto_approve`),
    ).toEqual([]);
  });

  it('keeps a child file apart from its parent: the strictest answer wins across files, so no rule there is hidden', () => {
    const l = lintRules(
      policyFrom({
        'POLICY.md': file(`- id: parent-allow
  match: { action: file.write }
  effect: auto_approve`),
        'sub/POLICY.md': `---
policy: sub
extends: ../POLICY.md
---

## Sub

\`\`\`rules
- id: child-deny
  match: { action: file.write }
  effect: deny
\`\`\`
`,
      }, 'sub/POLICY.md'),
    );
    expect(l).toEqual([]);
  });

  it('does not call a hold under a glob approval shadowed in spec 0.2, where the two read the path differently', () => {
    const l = lintOf(
      `- id: allow-docs
  match: { action: file.write, when: "glob(args.path, 'docs/**')" }
  effect: auto_approve
- id: ask-docs
  match: { action: file.write, when: "glob(args.path, 'docs/**')" }
  effect: require_approval`,
      'spec: "0.2"\n',
    );
    expect(l.map((x) => x.code)).toEqual(['rules/not-compared']);
  });

  it('still calls a repeat of the same glob approval shadowed in spec 0.2', () => {
    const l = lintOf(
      `- id: one
  match: { action: file.write, when: "glob(args.path, 'docs/**')" }
  effect: auto_approve
- id: two
  match: { action: file.write, when: "glob(args.path, 'docs/**')" }
  effect: auto_approve`,
      'spec: "0.2"\n',
    );
    expect(l.map((x) => x.code)).toEqual(['rules/shadowed']);
  });

  it('only reads: the decisions and the digest are what they were', () => {
    const p = policyFrom({ 'POLICY.md': file(`- id: a
  match: { action: file.write }
  effect: auto_approve
- id: b
  match: { action: file.write }
  effect: deny`) });
    const before = p.digest;
    lintRules(p);
    expect(p.digest).toBe(before);
    expect(p.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});

const CONTRA = `---
policy: p
default:
  effect: require_approval
  approvers: [role:admin]
---

## Rules

\`\`\`rules
- id: allow-it
  match: { action: file.delete }
  effect: auto_approve
- id: deny-it
  match: { action: file.delete }
  effect: deny
\`\`\`

## Checks

\`\`\`tests
- action: file.delete
  expect: auto_approve
\`\`\`
`;

describe('policyascode test and validate show the findings and keep their exit codes', () => {
  it('test prints the contradiction before the summary and still exits 0 when the tests pass', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), CONTRA);
      const t = await cli(['test', '--cwd', dir]);
      expect(t.out).toMatch(/rules\/contradiction contradiction: rule "deny-it"/);
      expect(t.out.trim().split('\n').pop()).toMatch(/1 passed, 0 failed/);
      expect(t.code).toBe(0);
    } finally {
      cleanup(dir);
    }
  });

  it('validate prints the contradiction where warnings go and exits 0', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), CONTRA);
      const v = await cli(['validate', '--cwd', dir]);
      expect(v.err).toMatch(/rules\/contradiction contradiction: rule "deny-it"/);
      expect(v.code).toBe(0);
    } finally {
      cleanup(dir);
    }
  });
});

describe('the repo and its examples report no warning and no contradiction (a note is allowed)', () => {
  const REPO_POLICY = join(import.meta.dirname, '..', '..', '..', 'POLICY.md');
  it('the repo POLICY.md', async () => {
    const t = await cli(['test', '--file', REPO_POLICY]);
    expect(t.out).not.toMatch(/rules\/(shadowed|contradiction)/);
    expect(t.code).toBe(0);
  });
  for (const ex of readdirSync(join(FIXTURES, 'examples'))) {
    it(ex, async () => {
      const dir = tempDir();
      try {
        cpSync(join(FIXTURES, 'examples'), dir, { recursive: true });
        const cwd = join(dir, ex);
        const t = await cli(['test', '--cwd', cwd]);
        expect(t.out).not.toMatch(/rules\/(shadowed|contradiction)/);
        expect(t.code).toBe(0);
        const v = await cli(['validate', '--cwd', cwd]);
        expect(v.err).toBe('');
      } finally {
        cleanup(dir);
      }
    });
  }
});
