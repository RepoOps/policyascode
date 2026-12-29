import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adviceOnly, holdsFor } from '../src/enforcement/index.js';
import { claudeCode, codex, copilot, cursor } from '../src/targets/index.js';
import { cleanup, cli, policyFrom, tempDir } from './helpers.js';

const RULES = `- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: lockfile-needs-approval
  match:
    action: file.write
    when: "args.path == 'package-lock.json'"
  effect: require_approval
  approvers: [role:owner]
- id: no-sudo
  match:
    action: shell.command.run
    when: "args.command.contains('sudo')"
  effect: deny
- id: no-refunds
  match:
    action: payment.refund
  effect: deny
- id: tests-are-fine
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve`;

const file = (front = '') => `---
policy: p
${front}default:
  effect: auto_approve
---

## Rules

\`\`\`rules
${RULES}
\`\`\`
`;

const policy = (front = '') => policyFrom({ 'POLICY.md': file(front) });

describe('how each tool holds each rule (wp-201 21.4, 21.5)', () => {
  it('says hook, entry, both, advice or allow for claude-code', () => {
    const h = holdsFor(policy(), claudeCode);
    // The hook checks a file read, and Claude Code's path patterns cannot hold a glob that ends in a star.
    expect(h.get('no-env-read')).toBe('hook');
    // The hook asks, and a permission entry asks too, so the rule holds if the hook cannot run.
    expect(h.get('lockfile-needs-approval')).toBe('hook+entry');
    // A condition a permission pattern cannot express is held by the hook alone.
    expect(h.get('no-sudo')).toBe('hook');
    // No hook maps this action, and no entry can name it.
    expect(h.get('no-refunds')).toBe('advice');
    expect(h.get('tests-are-fine')).toBe('allow');
  });

  it('holds a deny only as advice on copilot, and the allow rule needs nothing', () => {
    const h = holdsFor(policy(), copilot);
    expect(h.get('no-env-read')).toBe('advice');
    expect(h.get('lockfile-needs-approval')).toBe('advice');
    expect(h.get('tests-are-fine')).toBe('allow');
  });

  it('holds with the codex hook, and holds on cursor only when the cursor hooks are on', () => {
    expect(holdsFor(policy(), codex).get('no-sudo')).toBe('hook');
    expect(holdsFor(policy(), cursor).get('no-sudo')).toBe('advice');
    expect(holdsFor(policy(), cursor, { cwd: '.', read: () => undefined, exists: () => false, cursorHook: true }).get('no-sudo')).toBe('hook');
  });

  it('lists the deny and approval rules that are advice only, and never an allow rule', () => {
    const a = adviceOnly(policy(), [claudeCode, copilot]);
    expect(a.filter((x) => x.tool === 'claude-code').map((x) => x.rule.id)).toEqual(['no-refunds']);
    const onCopilot = a.filter((x) => x.tool === 'copilot').map((x) => x.rule.id);
    expect(onCopilot).toEqual(['no-env-read', 'lockfile-needs-approval', 'no-sudo', 'no-refunds']);
    expect(onCopilot).not.toContain('tests-are-fine');
  });
});

describe('policyascode test --strict (wp-201 21.4, 21.5)', () => {
  const run = async (front: string, extra: string[] = []) => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), file(front));
      return await cli(['test', '--cwd', dir, ...extra]);
    } finally {
      cleanup(dir);
    }
  };

  it('warns about advice-only rules on a tool applies_to names, and still exits 0', async () => {
    const r = await run('applies_to: [claude-code, copilot]\n');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/warn {2}POLICY\.md:\d+:\d+ rule no-env-read denies, but copilot holds it only as advice/);
    expect(r.out).toMatch(/rule no-refunds denies, but claude-code holds it only as advice/);
    expect(r.out).not.toMatch(/rule tests-are-fine/);
  });

  it('fails with --strict, naming each rule and tool', async () => {
    const r = await run('applies_to: [claude-code, copilot]\n', ['--strict']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FAIL {2}POLICY\.md:\d+:\d+ rule no-env-read denies, but copilot holds it only as advice/);
    expect(r.out.match(/^FAIL /gm)).toHaveLength(5);
  });

  it('passes with --strict when every tool applies_to names holds each deny and approval rule', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), file('applies_to: [claude-code, codex]\n').replace(/- id: no-refunds[\s\S]*?effect: deny\n/, ''));
      const r = await cli(['test', '--cwd', dir, '--strict']);
      expect(r.out).not.toMatch(/FAIL/);
      expect(r.code).toBe(0);
    } finally {
      cleanup(dir);
    }
  });

  it('says so when the policy names no tool, and does not fail', async () => {
    const r = await run('', ['--strict']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/--strict checks the tools applies_to names, and this policy names none/);
  });

  it('is refused on any command but test', async () => {
    const r = await cli(['validate', '--strict']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--strict works with test/);
  });
});
