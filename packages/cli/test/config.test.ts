import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { definePolicy, generatedFrom, renderConfig } from '../src/config/index.js';
import { loadSource } from '../src/commands/shared.js';
import { decide } from '../src/hook/claude-code.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

/**
 * A project folder inside the repo, so a .ts config compiles with the repo's esbuild on Node 20
 * (Node 22.13 and later strip the types on their own) and resolves @policyascode/cli.
 */
const BASE = join(import.meta.dirname, '.tmp');
function projectDir(): string {
  mkdirSync(BASE, { recursive: true });
  return mkdtempSync(join(BASE, 'config-'));
}

const MARKDOWN = `---
policy: acme
spec: "0.1"
default:
  effect: auto_approve
---

# Acme agent policy

Agents work on branches.

## Git

Never force push to main.

\`\`\`rules
- id: no-force-push-main
  match:
    action: git.push
    when: "args.force && args.branch == 'main'"
  effect: deny
\`\`\`

## Releases

A maintainer approves each release.

\`\`\`rules
- id: release-needs-a-maintainer
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`

\`\`\`tests
- name: force push to main is blocked
  action: git.push
  args: { force: true, branch: main }
  expect: deny
- action: shell.command.run
  args: { command: "npm publish" }
  expect: require_approval
- action: shell.command.run
  args: { command: "npm test" }
  expect: auto_approve
\`\`\`
`;

const CONFIG_TS = `import type { PolicyConfig } from '@policyascode/cli';

const maintainers: string[] = ['role:maintainer'];

const policy: PolicyConfig = {
  policy: 'acme',
  default: { effect: 'auto_approve' },
  sections: [
    { heading: 'Acme agent policy', level: 1, prose: 'Agents work on branches.' },
    {
      heading: 'Git',
      prose: 'Never force push to main.',
      rules: [{ id: 'no-force-push-main', match: { action: 'git.push', when: "args.force && args.branch == 'main'" }, effect: 'deny' }],
    },
    {
      heading: 'Releases',
      prose: 'A maintainer approves each release.',
      rules: [
        {
          id: 'release-needs-a-maintainer',
          match: { action: 'shell.command.run', when: "args.command.startsWith('npm publish')" },
          effect: 'require_approval',
          approvers: maintainers,
        },
      ],
      tests: [
        { name: 'force push to main is blocked', action: 'git.push', args: { force: true, branch: 'main' }, expect: 'deny' },
        { action: 'shell.command.run', args: { command: 'npm publish' }, expect: 'require_approval' },
        { action: 'shell.command.run', args: { command: 'npm test' }, expect: 'auto_approve' },
      ],
    },
  ],
};

export default policy;
`;

describe('policy.config.ts', () => {
  it('builds to the same merged policy as the POLICY.md it stands for', async () => {
    const md = tempDir();
    const ts = projectDir();
    try {
      writeFileSync(join(md, 'POLICY.md'), MARKDOWN);
      writeFileSync(join(ts, 'policy.config.ts'), CONFIG_TS);
      const a = await loadSource(md);
      const b = await loadSource(ts);
      expect(b.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(b.diagnostics.map((d) => d.code)).toEqual(a.diagnostics.map((d) => d.code));
      expect(b.source).toBe('policy.config.ts');
      expect(b.digest).toBe(a.digest);
      expect(b.rules.map((r) => [r.id, r.effect, r.approvers])).toEqual(a.rules.map((r) => [r.id, r.effect, r.approvers]));
      expect(b.tests.length).toBe(3);
    } finally {
      cleanup(md);
      cleanup(ts);
    }
  });

  it('build writes POLICY.md and the targets; then test, diff and validate read that POLICY.md', async () => {
    const dir = projectDir();
    try {
      writeFileSync(join(dir, 'policy.config.ts'), CONFIG_TS);
      const b = await cli(['build', '--cwd', dir, '--target', 'claude-code']);
      expect(b.code).toBe(0);
      expect(b.out).toContain('wrote     POLICY.md (from policy.config.ts)');
      const generated = read(dir, 'POLICY.md');
      expect(generatedFrom(generated)).toBe('policy.config.ts');
      expect(read(dir, 'CLAUDE.md')).toContain('no-force-push-main');

      const again = await cli(['build', '--cwd', dir, '--target', 'claude-code', '--file', 'policy.config.ts']);
      expect(again.out).toContain('unchanged POLICY.md (from policy.config.ts)');

      const t = await cli(['test', '--cwd', dir]);
      expect(t.code).toBe(0);
      expect(t.out).toContain('3 passed, 0 failed');
      expect(t.err).toContain('note: POLICY.md says it was generated from policy.config.ts. It was read as Markdown and policy.config.ts was not run.');
      expect(t.err).toContain('policyascode build --file policy.config.ts');
      const d = await cli(['diff', '--cwd', dir, '--target', 'claude-code', '--exit-code']);
      expect(d.code).toBe(0);
      expect(d.out).toContain('every target file matches POLICY.md');
      const v = await cli(['validate', '--cwd', dir]);
      expect(v.out).toMatch(/^POLICY\.md is valid: 2 rules, 3 tests/);
      const vc = await cli(['validate', '--cwd', dir, '--file', 'policy.config.ts']);
      expect(vc.out).toMatch(/^policy\.config\.ts is valid: 2 rules, 3 tests/);

      // The generated POLICY.md is a plain policy file: the hook and mcp read it as is.
      const direct = await cli(['test', '--cwd', dir, '--file', 'POLICY.md']);
      expect(direct.out).toContain('3 passed, 0 failed');
    } finally {
      cleanup(dir);
    }
  });

  it('diff shows the POLICY.md a config change would write', async () => {
    const dir = projectDir();
    try {
      writeFileSync(join(dir, 'policy.config.ts'), CONFIG_TS);
      await cli(['build', '--cwd', dir, '--target', 'json']);
      writeFileSync(join(dir, 'policy.config.ts'), CONFIG_TS.replace('Never force push to main.', 'Never force push to main or release.'));
      const d = await cli(['diff', '--cwd', dir, '--target', 'json', '--exit-code', '--file', 'policy.config.ts']);
      expect(d.code).toBe(1);
      expect(d.out).toContain('+++ b/POLICY.md');
      expect(d.out).toContain('+Never force push to main or release.');
    } finally {
      cleanup(dir);
    }
  });

  it('refuses a hand-written POLICY.md next to a config', async () => {
    const dir = projectDir();
    try {
      writeFileSync(join(dir, 'policy.config.ts'), CONFIG_TS);
      writeFileSync(join(dir, 'POLICY.md'), MARKDOWN);
      const r = await cli(['test', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('both POLICY.md and policy.config.ts are here');
      const pick = await cli(['test', '--cwd', dir, '--file', 'POLICY.md']);
      expect(pick.code).toBe(0);
      const noConfig = await cli(['test', '--cwd', dir, '--no-config']);
      expect(noConfig.code).toBe(0);
    } finally {
      cleanup(dir);
    }
  });

  it('reads policy.config.mjs, and reports a bad shape and rule errors against the config', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'policy.config.mjs'), 'export default { policy: "x" };\n');
      const bad = await cli(['validate', '--cwd', dir]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain('policy.config.mjs: "sections" must be a list');

      writeFileSync(join(dir, 'policy.config.mjs'), 'export default { policy: "x", sections: [{ heading: "A", rules: [{ id: "r", match: { action: "shell.command.run" }, effect: "maybe" }] }] };\n');
      const rule = await cli(['validate', '--cwd', dir]);
      expect(rule.code).toBe(1);
      expect(rule.err).toContain('policy.config.mjs (as POLICY.md):');
      expect(rule.err).toContain('fix it in policy.config.mjs');
      expect(existsSync(join(dir, 'POLICY.md'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('imports definePolicy from @policyascode/cli inside a project', async () => {
    // A folder inside the repo resolves @policyascode/cli through the workspace link to dist.
    const dir = projectDir();
    try {
      writeFileSync(
        join(dir, 'policy.config.ts'),
        `import { definePolicy } from '@policyascode/cli';\nexport default definePolicy({ policy: 'typed', default: { effect: 'deny' }, sections: [{ heading: 'All', tests: [{ action: 'x.y', expect: 'deny' }] }] });\n`,
      );
      const r = await cli(['test', '--cwd', dir]);
      expect(r.err).toBe('');
      expect(r.out).toContain('1 passed, 0 failed');
    } finally {
      cleanup(dir);
    }
  });

  it('definePolicy returns its input, and render keeps values as JSON', () => {
    const p = definePolicy({ policy: 'a: b', sections: [{ heading: 'S', rules: [{ id: 'r', match: { action: 'shell.command.run', when: 'args.command == "x"' }, effect: 'deny' }] }] });
    expect(p.policy).toBe('a: b');
    const text = renderConfig(p, 'policy.config.ts');
    expect(text).toContain('policy: "a: b"');
    expect(text).toContain('- {"id":"r","match":{"action":"shell.command.run","when":"args.command == \\"x\\""},"effect":"deny"}');
    expect(generatedFrom(text)).toBe('policy.config.ts');
  });

  it('the hook asks before an agent edits policy.config.ts', () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), MARKDOWN);
      mkdirSync(join(dir, '.git'));
      writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      const out = decide({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(dir, 'policy.config.ts'), content: 'x' }, cwd: dir });
      expect(out?.hookSpecificOutput.permissionDecision).toBe('ask');
      const reason = out?.hookSpecificOutput.permissionDecisionReason ?? '';
      expect(reason).toContain('changes policy.config.ts, the policy written as code');
      expect(reason).not.toContain('a POLICY.md file');
    } finally {
      cleanup(dir);
    }
  });
});
