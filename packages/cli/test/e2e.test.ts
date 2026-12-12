import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanup, cli, copyFixture, FIXTURES, read, tempDir } from './helpers.js';

const BIN = join(import.meta.dirname, '..', 'dist', 'cli.js');
const EXAMPLES = ['solo', 'startup-team', 'regulated', 'support-agent', 'platform-team', 'platform-team/services/payments'];

function node(args: string[], cwd: string) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
}

describe('end to end with the built binary', () => {
  it('init, build, test in a temp repo', () => {
    expect(existsSync(BIN), 'run npm run build first').toBe(true);
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'CLAUDE.md'), '# Notes\n\nUse pnpm.\n');
      const init = node([], dir);
      expect(init.status).toBe(0);
      expect(init.stdout).toContain('wrote POLICY.md');
      const build = node(['build'], dir);
      expect(build.status, build.stderr).toBe(0);
      expect(build.stdout).toMatch(/no-force-push-main\s+enforced/);
      expect(read(dir, '.claude/settings.json')).toContain('policyascode@');
      expect(read(dir, '.claude/settings.json')).toContain('hook claude-code');
      const test = node(['test'], dir);
      expect(test.status).toBe(0);
      expect(test.stdout).toContain('3 passed, 0 failed');
    } finally {
      cleanup(dir);
    }
  });
});

describe('commands', () => {
  it('prints help and version', async () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'));
    expect((await cli(['--version'])).out).toBe(pkg.version);
    const help = await cli(['--help']);
    expect(help.out).toContain('npx policyascode');
    expect(help.out).toContain('npx @policyascode/cli');
    for (const c of ['init', 'build', 'test', 'diff', 'validate', 'mcp', '--cwd']) expect(help.out).toContain(c);
  });

  it('exits 1 on an unknown command or flag', async () => {
    expect((await cli(['deploy'])).code).toBe(1);
    expect((await cli(['build', '--nope'])).code).toBe(1);
    expect((await cli(['test', '--target', 'json'])).code).toBe(1);
  });

  it('test exits 1 on a miss and names the file and line', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: t\n---\n\n```rules\n- id: a\n  match: { action: x.y }\n  effect: deny\n```\n\n```tests\n- action: x.y\n  expect: auto_approve\n```\n');
      const r = await cli(['test', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('FAIL  POLICY.md:12:3 x.y: expected auto_approve, got deny by a');
      expect(r.out).toContain('0 passed, 1 failed');
    } finally {
      cleanup(dir);
    }
  });

  it('validate prints file:line:column code message and exits 1', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: t\n---\n\n```rules\n- id: a\n  match:\n    action: x.y\n    when: "args.a ==="\n  effect: deny\n```\n');
      const r = await cli(['validate', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err.split('\n')[0]).toBe('POLICY.md:9:21 when/syntax use == to compare, not =');
    } finally {
      cleanup(dir);
    }
  });

  it('commands report a missing POLICY.md', async () => {
    const dir = tempDir();
    try {
      const r = await cli(['build', '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('POLICY.md does not exist; run "policyascode init" to create it');
    } finally {
      cleanup(dir);
    }
  });

  it('diff shows changes without writing, and nothing after a build', async () => {
    const dir = copyFixture('golden-repo');
    try {
      const before = read(dir, 'CLAUDE.md');
      const d = await cli(['diff', '--cwd', dir, '--exit-code']);
      expect(d.code).toBe(1);
      expect(d.out).toContain('--- a/CLAUDE.md');
      expect(d.out).toContain('+<!-- policyascode:begin -->');
      expect(d.out).toContain('--- /dev/null');
      expect(read(dir, 'CLAUDE.md')).toBe(before);
      expect(existsSync(join(dir, '.policyascode'))).toBe(false);
      await cli(['build', '--cwd', dir]);
      const after = await cli(['diff', '--cwd', dir, '--exit-code']);
      expect(after.code).toBe(0);
      expect(after.out).toContain('No changes');
    } finally {
      cleanup(dir);
    }
  });

  it('build --target json writes .policyascode/policy.json only', async () => {
    const dir = copyFixture('golden-repo');
    try {
      const r = await cli(['build', '--cwd', dir, '--target', 'json']);
      expect(r.code).toBe(0);
      expect(r.out).toContain('wrote     .policyascode/policy.json (json)');
      const j = JSON.parse(read(dir, '.policyascode/policy.json'));
      expect(j.$schema).toBe('https://policyascode.com/schema/v0.1.json');
      expect(j.rules).toHaveLength(7);
      expect(j.sections.find((s: { heading: string }) => s.heading === 'Shell').rule_ids).toEqual(['tests-ok', 'no-curl-pipe', 'ask-rm']);
      expect(read(dir, 'CLAUDE.md')).not.toContain('policyascode:begin');
      expect((await cli(['build', '--cwd', dir, '--target', 'nope'])).code).toBe(1);
    } finally {
      cleanup(dir);
    }
  });

  it('build prints the enforced and advice table and the docs line', async () => {
    const dir = copyFixture('golden-repo');
    try {
      const r = await cli(['build', '--cwd', dir]);
      const lines = r.out.split('\n');
      expect(lines.find((l) => l.startsWith('rule'))).toMatch(/^rule\s+claude-code\s+codex\s+cursor\s+copilot\s+json$/);
      // file.read: the claude-code, codex and cursor hooks all check it.
      expect(lines.find((l) => l.startsWith('no-env-read'))).toMatch(/^no-env-read\s+enforced\s+enforced\s+enforced\s+advice\s+advice$/);
      // file.write: Cursor documents no hook input for its edit tool, so it stays advice there.
      expect(lines.find((l) => l.startsWith('no-lockfile-edit'))).toMatch(/^no-lockfile-edit\s+enforced\s+enforced\s+advice\s+advice\s+advice$/);
      expect(lines.find((l) => l.startsWith('deploy-prod'))).toMatch(/^deploy-prod\s+advice/);
      expect(lines[lines.length - 1]).toBe('Docs and the format spec: https://policyascode.com');
      const q = await cli(['build', '--cwd', dir, '--quiet']);
      expect(q.out).toBe('');
    } finally {
      cleanup(dir);
    }
  });
});

describe('docs examples', () => {
  for (const ex of EXAMPLES) {
    it(`${ex} passes policyascode test and builds`, async () => {
      const dir = tempDir();
      try {
        cpSync(join(FIXTURES, 'examples'), dir, { recursive: true });
        const cwd = join(dir, ex);
        const t = await cli(['test', '--cwd', cwd]);
        expect(t.code, t.out + t.err).toBe(0);
        expect(t.out).toMatch(/\d+ passed, 0 failed/);
        const v = await cli(['validate', '--cwd', cwd]);
        expect(v.err).toBe('');
        const b = await cli(['build', '--cwd', cwd]);
        expect(b.code, b.err).toBe(0);
      } finally {
        cleanup(dir);
      }
    });
  }

  it('the examples hold 50 test cases in all', async () => {
    let total = 0;
    for (const ex of EXAMPLES) {
      const t = await cli(['test', '--cwd', join(FIXTURES, 'examples', ex)]);
      total += Number(/(\d+) passed/.exec(t.out)![1]);
    }
    expect(total).toBe(50);
  });
});
