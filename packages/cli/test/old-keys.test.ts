import { describe, expect, it } from 'vitest';
import { canonicalAction, matchAction } from '../src/eval/index.js';
import { hookChecks } from '../src/hook/actions.js';
import { parsePolicy } from '../src/parse/index.js';
import { formatDiagnostic, validateParsed } from '../src/schema/index.js';
import { claudePermissions } from '../src/targets/permissions.js';
import { policyJson } from '../src/targets/json/index.js';
import { policyFrom } from './helpers.js';

// git.push became code.branch.push and shell.exec became shell.command.run, the PromptReports catalog keys. Files written with the old key keep working.

const diag = (src: string) => {
  const p = parsePolicy(src, 'POLICY.md');
  return [...p.diagnostics, ...validateParsed(p)].map((d) => formatDiagnostic(d));
};

describe('old action keys', () => {
  it('maps git.push to code.branch.push and leaves other keys alone', () => {
    expect(canonicalAction('git.push')).toBe('code.branch.push');
    expect(canonicalAction('shell.exec')).toBe('shell.command.run');
    expect(canonicalAction('file.read')).toBe('file.read');
  });

  it('matches an old rule key or glob against the new key, and the new key against an old call', () => {
    expect(matchAction('git.push', 'code.branch.push')).toBe(true);
    expect(matchAction('git.*', 'code.branch.push')).toBe(true);
    expect(matchAction('code.branch.push', 'git.push')).toBe(true);
    expect(matchAction('code.*', 'code.branch.push')).toBe(true);
    expect(matchAction('git.push', 'code.deploy.prod')).toBe(false);
    expect(matchAction('git.*', 'shell.command.run')).toBe(false);
    expect(matchAction('shell.exec', 'shell.command.run')).toBe(true);
    expect(matchAction('shell.*', 'shell.command.run')).toBe(true);
    expect(matchAction('shell.exec', 'shell.command.other')).toBe(false);
  });

  it('lets the hook and the Claude Code permissions read a git.push rule', () => {
    expect(hookChecks({ effect: 'deny', match: { action: 'git.push', when: "args.force && args.branch == 'main'" } })).toBe(true);
    expect(hookChecks({ effect: 'deny', match: { action: 'shell.exec', when: "args.command.startsWith('rm')" } })).toBe(true);
    expect(claudePermissions({ id: 'b', effect: 'deny', match: { action: 'shell.exec' } } as never)).toEqual({ list: 'deny', entries: ['Bash'] });
    expect(claudePermissions({ id: 'a', effect: 'deny', match: { action: 'git.push', when: 'args.force' } } as never)).toEqual({ list: 'deny', entries: ['Bash(git push --force*)'] });
  });

  it('warns on git.push in a rule and in a test, naming the new key', () => {
    const src = '---\npolicy: t\n---\n\n```rules\n- id: a\n  match: { action: git.push }\n  effect: deny\n```\n\n```tests\n- action: git.push\n  expect: deny\n```\n';
    const out = diag(src);
    expect(out).toHaveLength(2);
    for (const line of out) expect(line).toContain('action/old-key git.push is the old name for code.branch.push');
  });

  it('warns on a wildcard that reaches the new key only through the old name, with file:line:column', () => {
    const src = '---\npolicy: t\n---\n\n```rules\n- id: a\n  match: { action: git.* }\n  effect: deny\n- id: b\n  match: { action: shell.* }\n  effect: deny\n- id: c\n  match: { action: code.branch.* }\n  effect: deny\n```\n';
    const out = diag(src);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^POLICY\.md:7:\d+ action\/old-key git\.\* matches code\.branch\.push only through its old name git\.push; .* \(warning\)$/);
    expect(matchAction('git.*', 'code.branch.push')).toBe(true);
    expect(matchAction('code.branch.*', 'git.push')).toBe(true);
  });

  it('writes the new key in the json target and lists the old names', () => {
    const src = '---\npolicy: t\n---\n\n```rules\n- id: a\n  match: { action: git.push, when: "args.force" }\n  effect: deny\n- id: b\n  match: { action: shell.* }\n  effect: deny\n```\n\n```tests\n- action: shell.exec\n  expect: deny\n```\n';
    const j = policyJson(policyFrom({ 'POLICY.md': src })) as { rules: Array<{ match: { action: string; when?: string } }>; tests: Array<{ action: string }>; action_aliases: Record<string, string> };
    expect(j.rules.map((r) => r.match)).toEqual([{ action: 'code.branch.push', when: 'args.force' }, { action: 'shell.*' }]);
    expect(j.tests[0]!.action).toBe('shell.command.run');
    expect(j.action_aliases['git.push']).toBe('code.branch.push');
  });
});
