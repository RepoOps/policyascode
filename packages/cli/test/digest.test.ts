import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check } from '../src/hook/claude-code.js';
import { reportBodyDigest } from './digest-helpers.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

const POLICY = (extra = '', prose = 'Never publish from a laptop.') => `---
policy: digest-test
default:
  effect: auto_approve
---

# Digest test

${prose}

\`\`\`rules
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
${extra}\`\`\`
`;

function repo(text = POLICY()): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), text);
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return dir;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;

describe('policyascode digest (wp-201 21.11)', () => {
  it('prints the digest the build, the agent file and the hook report all use', async () => {
    const dir = repo();
    try {
      const d = await cli(['digest', '--cwd', dir]);
      expect(d.code).toBe(0);
      const digest = d.out.trim();
      expect(digest).toMatch(DIGEST);

      const b = await cli(['build', '--cwd', dir, '--target', 'claude-code']);
      expect(b.code).toBe(0);
      expect(b.out).toContain(`Policy "digest-test" ${digest}`);
      expect(read(dir, 'CLAUDE.md')).toContain(digest);

      const verdict = check({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm publish' }, cwd: dir });
      expect(verdict?.digest).toBe(digest);
      // The refusal report sends the hex without the prefix.
      expect(reportBodyDigest(verdict!.digest!)).toBe(digest.replace(/^sha256:/, ''));
    } finally {
      cleanup(dir);
    }
  });

  it('is the same on every run, and changes when a rule or the prose changes', async () => {
    const a = repo();
    const b = repo();
    const c = repo(POLICY("- id: no-sudo\n  match:\n    action: shell.command.run\n    when: \"args.command.startsWith('sudo')\"\n  effect: deny\n"));
    const d = repo(POLICY('', 'Never publish from a laptop, ever.'));
    try {
      const [da, db, dc, dd] = await Promise.all([a, b, c, d].map(async (dir) => (await cli(['digest', '--cwd', dir])).out.trim()));
      expect(da).toBe(db);
      expect(dc).not.toBe(da);
      expect(dd).not.toBe(da);
    } finally {
      [a, b, c, d].forEach(cleanup);
    }
  });

  it('prints JSON with --json: the policy, the digest, and each pack with its own digest', async () => {
    const dir = repo(POLICY().replace('default:', 'spec: "0.2"\npacks:\n  - brain@1\ndefault:'));
    try {
      const r = await cli(['digest', '--cwd', dir, '--json']);
      expect(r.code).toBe(0);
      const data = JSON.parse(r.out) as { policy: string; digest: string; spec: string; packs: Array<{ name: string; major: number; digest: string }> };
      expect(data.policy).toBe('digest-test');
      expect(data.digest).toMatch(DIGEST);
      expect(data.packs).toHaveLength(1);
      expect(data.packs[0]).toMatchObject({ name: 'brain', major: 1 });
      expect(data.packs[0]!.digest).toMatch(DIGEST);
    } finally {
      cleanup(dir);
    }
  });

  it('prints nothing on stdout and exits 1 when the policy has errors', async () => {
    const dir = repo('---\npolicy: broken\ndefault:\n  effect: nonsense\n---\n');
    try {
      const r = await cli(['digest', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.out.trim()).not.toMatch(DIGEST);
    } finally {
      cleanup(dir);
    }
  });

  it('is refused with --strict', async () => {
    const r = await cli(['digest', '--strict']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--strict works with test/);
  });
});
