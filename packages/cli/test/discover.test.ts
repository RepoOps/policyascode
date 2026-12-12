import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findMachineTools, matchForClaudeEntry } from '../src/commands/discover.js';
import { initCommand } from '../src/commands/init.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

describe('Claude Code permission entries as rules', () => {
  it('maps the entries whose rule compiles back to the same entry', () => {
    expect(matchForClaudeEntry('Bash(npm publish:*)')).toMatchObject({ action: 'shell.command.run', when: "args.command.startsWith('npm publish')" });
    expect(matchForClaudeEntry('Bash(git push --force origin main)')).toMatchObject({ action: 'shell.command.run', when: "args.command == 'git push --force origin main'" });
    expect(matchForClaudeEntry('Bash')).toMatchObject({ action: 'shell.command.run' });
    expect(matchForClaudeEntry('Read(/secrets/**)')).toMatchObject({ action: 'file.read', when: "glob(args.path, 'secrets/**')" });
    expect(matchForClaudeEntry('Edit(/docs/spec.md)')).toMatchObject({ action: 'file.write', when: "args.path == 'docs/spec.md'" });
    expect(matchForClaudeEntry('Read(//etc/passwd)')).toMatchObject({ action: 'file.read', when: "args.path == '/etc/passwd'" });
    expect(matchForClaudeEntry("Bash(echo 'hi':*)")).toMatchObject({ when: "args.command.startsWith('echo \\'hi\\'')" });
    expect(matchForClaudeEntry('mcp__github__delete_repo')).toMatchObject({ action: 'mcp.github.delete_repo' });
    expect(matchForClaudeEntry('mcp__stripe')).toMatchObject({ action: 'mcp.stripe.*' });
  });

  it('maps a Windows drive path to the C:/ form the hook sends', () => {
    expect(matchForClaudeEntry('Read(//c/Users/x/.env)')).toMatchObject({
      action: 'file.read',
      when: "args.path == 'C:/Users/x/.env' || args.path == 'c:/users/x/.env'",
      sample: { action: 'file.read', args: { path: 'C:/Users/x/.env' } },
    });
    expect(matchForClaudeEntry('Edit(//D/work/secrets/**)')).toMatchObject({ action: 'file.write', when: "glob(args.path, 'D:/work/secrets/**') || glob(args.path, 'd:/work/secrets/**')" });
    expect(matchForClaudeEntry('Read(//c/Users/x/*.env)')).toHaveProperty('why');
    // A longer first folder is a POSIX path, not a drive.
    expect(matchForClaudeEntry('Read(//cc/x)')).toMatchObject({ when: "args.path == '/cc/x'" });
  });

  it('leaves out entries no rule says exactly', () => {
    for (const e of ['Edit(/docs/*.md)', 'Bash(rm * -rf)', 'WebFetch(domain:example.com)', 'Read(./x)', 'Read(~/.ssh/**)', 'Write(/x)', 'Bash(npm run test *)']) {
      expect(matchForClaudeEntry(e), e).toHaveProperty('why');
    }
  });
});

describe('tools on this machine', () => {
  it('finds tools by config folder, program on PATH and VS Code extension', () => {
    const home = tempDir();
    try {
      mkdirSync(join(home, '.codex'));
      mkdirSync(join(home, '.vscode', 'extensions', 'github.copilot-chat-0.30.0'), { recursive: true });
      mkdirSync(join(home, '.vscode', 'extensions', 'github.copilot-1.300.0'), { recursive: true });
      writeFileSync(join(home, '.aider.conf.yml'), 'read: [POLICY.md]\n');
      const found = findMachineTools({ home, onPath: (n) => n === 'goose' || n === 'codex' });
      expect(found).toEqual([
        { label: 'Codex', target: 'codex', evidence: ['~/.codex', 'codex on PATH'] },
        { label: 'GitHub Copilot', target: 'copilot', evidence: ['VS Code extension github.copilot'] },
        { label: 'goose', evidence: ['goose on PATH'] },
        { label: 'Aider', evidence: ['~/.aider.conf.yml'] },
      ]);
    } finally {
      cleanup(home);
    }
  });
});

describe('init from what is already set', () => {
  it('targets the tools found, turns deny and ask entries into rules with tests, and leaves personal allows out', async () => {
    const dir = tempDir();
    const home = tempDir();
    try {
      mkdirSync(join(dir, '.claude'));
      writeFileSync(
        join(dir, '.claude', 'settings.json'),
        '{ "permissions": { "deny": ["Bash(npm publish:*)", "Read(/secrets/**)", "Edit(/docs/*.md)"], "ask": ["Edit(/docs/spec.md)"], "allow": ["Bash(npm test)"] } }\n',
      );
      writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(ls)', 'Bash(pwd)'] } }));
      mkdirSync(join(home, '.claude'));
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(npm publish:*)', 'mcp__github__delete_repo'], allow: ['Bash(git status)'] } }));
      mkdirSync(join(home, '.codex'));

      const out: string[] = [];
      const code = initCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => out.push(l) }, machine: { home, onPath: (n) => n === 'gemini' }, includePersonal: true });
      expect(code).toBe(0);
      const text = out.join('\n');
      expect(text).toContain('found in the repo: claude-code');
      expect(text).toContain('  Codex: ~/.codex');
      expect(text).toContain('  Claude Code: ~/.claude');
      expect(text).toContain('  Gemini CLI (no build target yet; see https://policyascode.com/docs/guides/other-agents): gemini on PATH');
      expect(text).toContain('turned 5 permission entries from .claude/settings.json, .claude/settings.local.json, ~/.claude/settings.json into rules, with tests');
      expect(text).toContain('Edit(/docs/*.md) (.claude/settings.json): the rule it would make does not compile back to the same entry');
      expect(text).toContain('left out 3 allow entries from personal settings');

      const policy = read(dir, 'POLICY.md');
      expect(policy).toContain('applies_to: [claude-code, codex]');
      expect(policy).toContain('## From your Claude Code settings');
      expect(policy).toContain('- id: claude-deny-bash-npm-publish\n  match:\n    action: shell.command.run\n    when: "args.command.startsWith(\'npm publish\')"\n  effect: deny');
      expect(policy).toContain('- id: claude-deny-mcp-github-delete-repo\n  match:\n    action: mcp.github.delete_repo\n  effect: deny');
      expect(policy).toContain('- id: claude-ask-edit-docs-spec-md');
      expect(policy).toContain('- id: claude-allow-bash-npm-test');
      expect(policy).not.toContain('git status');
      expect(policy).not.toContain('Bash(ls)');
      // The duplicate deny entry in the user settings makes one rule, not two.
      expect(policy.match(/claude-deny-bash-npm-publish/g)).toHaveLength(1);

      const t = await cli(['test', '--cwd', dir]);
      expect(t.code).toBe(0);
      expect(t.out).toContain('8 passed, 0 failed');

      // build writes the project's entries back unchanged.
      const b = await cli(['build', '--cwd', dir, '--target', 'claude-code']);
      expect(b.code).toBe(0);
      const settings = JSON.parse(read(dir, '.claude/settings.json'));
      expect(settings.permissions.deny).toContain('Bash(npm publish:*)');
      expect(settings.permissions.deny).toContain('Read(/secrets/**)');
      expect(settings.permissions.ask).toContain('Edit(/docs/spec.md)');
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });

  it('--repo-only reads nothing outside the repo', async () => {
    const dir = tempDir();
    try {
      const r = await cli(['init', '--repo-only', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(r.out).not.toContain('on this machine');
      expect(r.out).toContain('build will write all four');
      const bad = await cli(['build', '--repo-only', '--cwd', dir]);
      expect(bad.code).toBe(1);
    } finally {
      cleanup(dir);
    }
  });
});

describe('init and personal settings', () => {
  function machine() {
    const dir = tempDir();
    const home = tempDir();
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(npm publish:*)', 'Bash(curl -H "Authorization: Bearer sk-ant-api03-FAKEFAKEFAKEFAKE0000" https://x)'] } }));
    // The review's repro: a local settings file with a password in a URL.
    writeFileSync(
      join(dir, '.claude', 'settings.local.json'),
      JSON.stringify({ permissions: { deny: ['Edit(/secrets/**)', 'Read(//c/Users/x/.env)'], ask: ['Bash(psql postgres://admin:hunter2@db.prod/app)'], allow: ['Bash(echo TOKEN=abc)'] } }),
    );
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['mcp__github__delete_repo', 'Bash(deploy --password=FakePass1234)'], ask: ['Bash(gh auth login --with-token ghp_FAKEFAKEFAKEFAKE2222:*)'] } }));
    return { dir, home };
  }
  const run = (dir: string, home: string, includePersonal: boolean) => {
    const out: string[] = [];
    expect(initCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => out.push(l) }, machine: { home, onPath: () => false }, includePersonal })).toBe(0);
    return { text: out.join('\n'), policy: read(dir, 'POLICY.md') };
  };
  const SECRET_BITS = ['sk-ant-api03', 'hunter2', 'FakePass1234', 'ghp_FAKE', 'TOKEN=abc'];

  it('reads only the shared settings by default and never copies a secret', () => {
    const { dir, home } = machine();
    try {
      const { text, policy } = run(dir, home, false);
      expect(policy).toContain('claude-deny-bash-npm-publish');
      expect(policy).not.toContain('secrets/**');
      expect(policy).not.toContain('delete_repo');
      expect(text).toContain('turned 1 permission entry from .claude/settings.json into rule');
      expect(text).toContain('left out 7 entries from personal settings (.claude/settings.local.json, ~/.claude/settings.json): POLICY.md is shared. Run "policyascode init --include-personal"');
      expect(text).toContain('left out 1 entry that looked like it held a secret');
      for (const s of SECRET_BITS) {
        expect(text, s).not.toContain(s);
        expect(policy, s).not.toContain(s);
      }
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });

  it('--include-personal adds their deny and ask entries, still without secrets', async () => {
    const { dir, home } = machine();
    try {
      const { text, policy } = run(dir, home, true);
      expect(policy).toContain("glob(args.path, 'secrets/**')");
      expect(policy).toContain("args.path == 'C:/Users/x/.env'");
      expect(policy).toContain('claude-deny-mcp-github-delete-repo');
      expect(text).toContain('left out 4 entries that looked like they held a secret');
      expect(text).toContain('left out 1 allow entry from personal settings');
      for (const s of SECRET_BITS) {
        expect(text, s).not.toContain(s);
        expect(policy, s).not.toContain(s);
      }
      const t = await cli(['test', '--cwd', dir]);
      expect(t.code).toBe(0);
      const flag = await cli(['init', '--include-personal', '--repo-only', '--cwd', tempDir()]);
      expect(flag.code).toBe(0);
      expect((await cli(['build', '--include-personal', '--cwd', dir])).err).toContain('--include-personal works with init');
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });
});
