import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { demoteHeadings } from '../src/commands/init.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

describe('init', () => {
  it('keeps the prose of CLAUDE.md and AGENTS.md, leaves them untouched, and adds two rules with tests', async () => {
    const dir = tempDir();
    try {
      const claude = '# Project\r\n\r\nUse pnpm.\r\n\r\n## Style\r\n\r\nTabs, not spaces.\r\n';
      const agents = 'Run the tests before you push.\n\n```bash\n# not a heading\nnpm test\n```\n';
      writeFileSync(join(dir, 'CLAUDE.md'), claude);
      writeFileSync(join(dir, 'AGENTS.md'), agents);
      const r = await cli(['init', '--repo-only', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(r.out).toContain('found in the repo: claude-code, codex');
      expect(r.out.trim().split('\n').pop()).toBe('Docs and the format spec: https://policyascode.com');
      const policy = read(dir, 'POLICY.md');
      expect(policy).toContain('applies_to: [claude-code, codex]');
      expect(policy).toContain('### Project\n\nUse pnpm.\n\n#### Style\n\nTabs, not spaces.');
      expect(policy).toContain('Run the tests before you push.');
      expect(policy).toContain('# not a heading');
      expect(policy).toContain('<!-- policyascode:imported-from CLAUDE.md -->');
      expect(read(dir, 'CLAUDE.md')).toBe(claude);
      expect(read(dir, 'AGENTS.md')).toBe(agents);

      const t = await cli(['test', '--cwd', dir]);
      expect(t.code).toBe(0);
      expect(t.out).toContain('3 passed, 0 failed');
      const v = await cli(['validate', '--cwd', dir]);
      expect(v.out).toMatch(/2 rules, 3 tests/);
    } finally {
      cleanup(dir);
    }
  });

  it('never overwrites an existing POLICY.md', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), 'mine\n');
      const r = await cli(['--repo-only', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/already exists/);
      expect(read(dir, 'POLICY.md')).toBe('mine\n');
    } finally {
      cleanup(dir);
    }
  });

  it('imports cursor rules and copilot instructions, and strips an old managed block', async () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, '.cursor', 'rules'), { recursive: true });
      mkdirSync(join(dir, '.github'));
      writeFileSync(join(dir, '.cursor', 'rules', 'style.mdc'), '---\nalwaysApply: true\n---\nUse tabs.\n');
      writeFileSync(join(dir, '.github', 'copilot-instructions.md'), 'Prefer named exports.\n\n<!-- policyascode:begin -->\nold\n<!-- policyascode:end -->\n');
      await cli(['init', '--repo-only', '--cwd', dir, '--quiet']);
      const policy = read(dir, 'POLICY.md');
      expect(policy).toContain('applies_to: [cursor, copilot]');
      expect(policy).toContain('## From .cursor/rules/style.mdc');
      expect(policy).toContain('Use tabs.');
      expect(policy).not.toContain('alwaysApply');
      expect(policy).toContain('Prefer named exports.');
      expect(policy).not.toMatch(/^old$/m);
    } finally {
      cleanup(dir);
    }
  });

  it('build after init does not copy a file\'s own prose back into it', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'CLAUDE.md'), '# Notes\n\nUse pnpm.\n');
      writeFileSync(join(dir, 'AGENTS.md'), 'Codex note.\n');
      await cli(['init', '--repo-only', '--cwd', dir]);
      await cli(['build', '--cwd', dir]);
      const claude = read(dir, 'CLAUDE.md');
      expect(claude.match(/Use pnpm\./g)).toHaveLength(1);
      expect(claude).toContain('Codex note.');
      const agentsMd = read(dir, 'AGENTS.md');
      expect(agentsMd.match(/Codex note\./g)).toHaveLength(1);
      expect(agentsMd).toContain('Use pnpm.');
    } finally {
      cleanup(dir);
    }
  });

  it('writes to an empty folder and builds all four tool targets', async () => {
    const dir = tempDir();
    try {
      await cli(['init', '--repo-only', '--cwd', dir]);
      expect(read(dir, 'POLICY.md')).not.toContain('applies_to');
      const b = await cli(['build', '--cwd', dir]);
      expect(b.code).toBe(0);
      for (const f of ['CLAUDE.md', 'AGENTS.md', '.cursor/rules/policy.mdc', '.github/copilot-instructions.md', '.claude/settings.json']) {
        expect(existsSync(join(dir, f)), f).toBe(true);
      }
      expect(existsSync(join(dir, '.policyascode', 'policy.json'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('demotes headings but not lines inside code fences', () => {
    expect(demoteHeadings('# A\n```\n# b\n```\n## C', 3)).toBe('### A\n```\n# b\n```\n#### C');
    expect(demoteHeadings('### Already deep', 3)).toBe('### Already deep');
  });
});
