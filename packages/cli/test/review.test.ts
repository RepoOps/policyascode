// Regression tests for the independent review of the Claude Code hook (PR #8). Each case is a
// repro from the review: a tool call that must get the decision named in its row.
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decide, policyPath, runHook, windowsCanonical, type HookInput } from '../src/hook/claude-code.js';
import { cleanup, tempDir } from './helpers.js';
import { packageRoot } from '../src/version.js';

const POLICY = `---
policy: t
default:
  effect: require_approval
  approvers: [group:eng]
---

# T

## Rules

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: no-push-main
  match:
    action: code.branch.push
    when: "args.branch == 'main'"
  effect: require_approval
  approvers: [group:eng]
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: no-secrets-write
  match:
    action: file.write
    when: "glob(args.path, 'secrets/**')"
  effect: deny
- id: protect-policy
  match:
    action: file.write
    when: "args.path == 'POLICY.md' || glob(args.path, '**/POLICY.md')"
  effect: deny
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com'"
  effect: deny
- id: github-writes
  match:
    action: mcp.github.*
    when: "args.tool.startsWith('create_')"
  effect: deny
\`\`\`
`;

type Want = 'deny' | 'ask' | 'NONE';

function repo(head = 'deadbeef'): string {
  const dir = tempDir();
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), head.startsWith('ref:') ? head + '\n' : head + '\n');
  writeFileSync(join(dir, 'POLICY.md'), POLICY);
  return dir;
}

const verdict = (input: HookInput, opts: Parameters<typeof decide>[1] = {}): Want => decide(input, opts)?.hookSpecificOutput.permissionDecision ?? 'NONE';

describe('review repros: shell commands', () => {
  let R: string;
  beforeAll(() => {
    R = repo();
  });
  afterAll(() => cleanup(R));
  const bash = (command: string, tool = 'Bash'): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd: R });

  const cases: Array<[string, string, Want, string?]> = [
    ['control force main', 'git push --force origin main', 'deny'],
    ['control publish', 'npm publish', 'deny'],
    ['-C dir', 'git -C . push -f origin main', 'deny'],
    ['env wrapper', 'env git push -f origin main', 'deny'],
    ['env -i wrapper', 'env -i PATH=/usr/bin git push -f origin main', 'deny'],
    ['exec', 'exec git push -f origin main', 'deny'],
    ['eval', 'eval "git push -f origin main"', 'deny'],
    ['sudo', 'sudo git push -f origin main', 'deny'],
    ['alias', 'git -c alias.p=push p -f origin main', 'deny'],
    ['@:main', 'git push -f origin @:main', 'deny'],
    ['--all force, detached HEAD', 'git push --all --force origin', 'deny'],
    ['--mirror', 'git push --mirror origin', 'deny'],
    ['wildcard refspec', "git push -f origin 'refs/heads/*:refs/heads/*'", 'deny'],
    ['delete main', 'git push origin :main', 'ask'],
    ['--delete main', 'git push --delete origin main', 'ask'],
    ['line continuation', 'git push \\\n  -f origin main', 'deny'],
    ['cd elsewhere then push', 'cd ../main-checkout && git push -f', 'deny'],
    ['-C other, no refspec', 'git -C ../main-checkout push -f', 'deny'],
    ['--repo=', 'git push --repo=origin -f main', 'deny'],
    ['quoted git', "'git' push -f origin main", 'deny'],
    ['dollar-quote', "git push -f origin $'main'", 'deny'],
    ['brace expansion', 'git push -f origin {main,x}', 'deny'],
    ['variable', 'B=main; git push -f origin $B', 'deny'],
    ['unknown variable', 'git push -f origin $B', 'deny'],
    ['npx npm publish', 'npx npm publish', 'deny'],
    ['npm --prefix publish', 'npm --prefix . publish', 'deny'],
    ['find -exec', 'find . -maxdepth 0 -exec npm publish \\;', 'deny'],
    ['python -c', `python -c "import os; os.system('npm publish')"`, 'deny'],
    ['heredoc to bash', 'bash <<EOF\nnpm publish\nEOF', 'deny'],
    ['bash --norc -c', "bash --norc -c 'npm publish'", 'deny'],
    ['sh -c "$X"', 'X="npm publish"; sh -c "$X"', 'deny'],
    ['time -p', 'time -p npm publish', 'deny'],
    ['timeout --foreground', 'timeout --foreground 10 npm publish', 'deny'],
    ['nice -10', 'nice -10 npm publish', 'deny'],
    ['redirect', 'echo x > secrets/k', 'deny'],
    ['>| clobber', 'echo x >|secrets/k', 'deny'],
    ['2> redirect', 'ls 2>secrets/k', 'deny'],
    ['exec redirect', 'exec 3>secrets/k', 'deny'],
    ['heredoc to file', 'cat > secrets/k <<EOF\nx\nEOF', 'deny'],
    ['tee', 'echo x | tee secrets/k', 'deny'],
    ['cp', 'cp a secrets/k', 'deny'],
    ['sed -i', "sed -i 's/deny/auto_approve/' POLICY.md", 'deny'],
    ['cat .env', 'cat .env', 'deny'],
    ['commit message is text', 'git commit -m "npm publish later"', 'NONE'],
    ['feature force push', 'git push -f origin feature', 'NONE'],
  ];
  for (const [name, command, want] of cases) {
    it(`${name}: ${want}`, () => expect(verdict(bash(command))).toBe(want));
  }

  it('compares program names without case where the system does', () => {
    expect(verdict(bash('GIT push -f origin main'), { caseInsensitive: true })).toBe('deny');
    expect(verdict(bash('Git.exe push -f origin main'), { caseInsensitive: true })).toBe('deny');
  });

  it('reads PowerShell: call operator, backslash paths, backtick continuation, iex, Start-Process', () => {
    expect(verdict(bash("& 'C:\\Program Files\\Git\\cmd\\git.exe' push -f origin main", 'PowerShell'))).toBe('deny');
    expect(verdict(bash('C:\\Git\\cmd\\git.exe push -f origin main', 'PowerShell'))).toBe('deny');
    expect(verdict(bash('git push `\n -f origin main', 'PowerShell'))).toBe('deny');
    expect(verdict(bash("iex 'npm publish'", 'PowerShell'))).toBe('deny');
    expect(verdict(bash("Start-Process npm -ArgumentList 'publish'", 'PowerShell'))).toBe('deny');
  });

  it('checks the Monitor tool like Bash', () => {
    expect(verdict({ hook_event_name: 'PreToolUse', tool_name: 'Monitor', tool_input: { command: 'npm publish', description: 'x' }, cwd: R })).toBe('deny');
  });
});

describe('review repros: tools and paths', () => {
  let R: string;
  beforeAll(() => {
    R = repo();
  });
  afterAll(() => cleanup(R));
  const t = (tool_name: string, tool_input: Record<string, unknown>, cwd = R): HookInput => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd });

  it('file tools', () => {
    expect(verdict(t('Write', { file_path: join(R, 'secrets', 'k'), content: 'x' }))).toBe('deny');
    expect(verdict(t('Write', { file_path: 'sub/../secrets/k', content: 'x' }))).toBe('deny');
    expect(verdict(t('MultiEdit', { file_path: join(R, 'secrets', 'k'), edits: [] }))).toBe('deny');
    expect(verdict(t('NotebookEdit', { notebook_path: join(R, 'secrets', 'k.ipynb'), new_source: 'x' }))).toBe('deny');
    expect(verdict(t('Edit', { file_path: join(R, 'POLICY.md'), old_string: 'a', new_string: 'b' }))).toBe('deny');
    expect(verdict(t('Read', { file_path: join(R, '.env') }))).toBe('deny');
    expect(verdict(t('Grep', { pattern: '.', path: join(R, '.env') }))).toBe('deny');
    expect(verdict(t('Grep', { pattern: '.', path: R, glob: '.env' }))).toBe('deny');
  });

  it('upper case paths match lower case rules where the file system ignores case', () => {
    expect(verdict(t('Write', { file_path: join(R, 'SECRETS', 'k'), content: 'x' }), { caseInsensitive: true })).toBe('deny');
    expect(verdict(t('Read', { file_path: join(R, '.ENV') }), { caseInsensitive: true })).toBe('deny');
  });

  it('drops NTFS stream suffixes and trailing dots and spaces from Windows paths', () => {
    expect(windowsCanonical('C:\\r\\POLICY.md::$DATA')).toBe('C:\\r\\POLICY.md');
    expect(windowsCanonical('C:\\r\\POLICY.md:x')).toBe('C:\\r\\POLICY.md');
    expect(windowsCanonical('C:\\r\\secrets.\\k')).toBe('C:\\r\\secrets\\k');
    expect(windowsCanonical('C:\\r\\secrets \\k')).toBe('C:\\r\\secrets\\k');
    expect(policyPath(windowsCanonical('c:\\R\\secrets.\\k'), 'C:\\R')).toBe('secrets/k');
    expect(windowsCanonical('/repo/a:b')).toBe('/repo/a:b');
  });

  it('follows a link into secrets/', () => {
    mkdirSync(join(R, 'secrets'), { recursive: true });
    let linked = true;
    try {
      symlinkSync(join(R, 'secrets'), join(R, 'innocent'), 'junction');
    } catch {
      linked = false; // no permission to make links here
    }
    if (linked) expect(verdict(t('Write', { file_path: join(R, 'innocent', 'k'), content: 'x' }))).toBe('deny');
  });

  it('web and MCP', () => {
    expect(verdict(t('WebFetch', { url: 'https://pastebin.com./x', prompt: 'x' }))).toBe('deny');
    expect(verdict(t('WebFetch', { url: 'https://PASTEBIN.com/x', prompt: 'x' }))).toBe('deny');
    // A different host is not the host the rule names.
    expect(verdict(t('WebFetch', { url: 'https://www.pastebin.com/x', prompt: 'x' }))).toBe('NONE');
    expect(verdict(t('mcp__github__create_issue', {}))).toBe('deny');
    expect(verdict(t('mcp__plugin_github_github__create_issue', {}))).toBe('deny');
    expect(verdict(t('Task', { prompt: 'x' }))).toBe('NONE');
  });
});

describe('review blocker 1: a folder POLICY.md cannot replace the root policy', () => {
  let R: string;
  beforeAll(() => {
    R = repo('ref: refs/heads/main');
    mkdirSync(join(R, 'secrets'));
    mkdirSync(join(R, 'sub'));
    writeFileSync(join(R, 'secrets', 'POLICY.md'), '---\npolicy: x\n---\n');
    writeFileSync(join(R, 'sub', 'POLICY.md'), '---\npolicy: x\n---\n');
  });
  afterAll(() => cleanup(R));
  const call = (tool_name: string, tool_input: Record<string, unknown>, cwd: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd });

  it('ignores a folder file whose extends chain does not reach the root', () => {
    expect(verdict(call('Write', { file_path: join(R, 'secrets', 'k'), content: 'x' }, R))).toBe('deny');
    expect(verdict(call('Bash', { command: 'git push -f origin main' }, join(R, 'sub')))).toBe('deny');
    expect(verdict(call('Write', { file_path: '../secrets/k', content: 'x' }, join(R, 'sub')))).toBe('deny');
    expect(verdict(call('Edit', { file_path: join(R, 'POLICY.md') }, join(R, 'sub')))).toBe('deny');
    // CLAUDE_PROJECT_DIR wins over the working folder.
    expect(verdict(call('Bash', { command: 'npm publish' }, join(R, 'sub')), { projectDir: R })).toBe('deny');
  });

  it('still uses a folder file that extends the root', () => {
    writeFileSync(
      join(R, 'sub', 'POLICY.md'),
      "---\npolicy: sub\nextends: ../POLICY.md\n---\n\n```rules\n- id: sub-only\n  match:\n    action: shell.command.run\n    when: \"args.command == 'make sub'\"\n  effect: deny\n```\n",
    );
    expect(verdict(call('Bash', { command: 'make sub' }, join(R, 'sub')))).toBe('deny');
    expect(verdict(call('Bash', { command: 'make sub' }, R))).toBe('NONE');
    expect(verdict(call('Bash', { command: 'npm publish' }, join(R, 'sub')))).toBe('deny');
  });

  it('asks before any write to a file of the policy chain or to Claude Code settings', () => {
    const plain = tempDir();
    try {
      mkdirSync(join(plain, '.git'));
      writeFileSync(join(plain, 'POLICY.md'), '---\npolicy: p\ndefault:\n  effect: auto_approve\n---\n');
      expect(verdict(call('Edit', { file_path: join(plain, 'POLICY.md') }, plain))).toBe('ask');
      expect(verdict(call('Write', { file_path: join(plain, '.claude', 'settings.json'), content: '{}' }, plain))).toBe('ask');
      expect(verdict(call('Write', { file_path: join(plain, '.claude', 'settings.local.json'), content: '{}' }, plain))).toBe('ask');
      expect(verdict(call('Bash', { command: 'echo {} > .claude/settings.json' }, plain))).toBe('ask');
      expect(verdict(call('Write', { file_path: join(plain, 'README.md'), content: 'x' }, plain))).toBe('NONE');
    } finally {
      cleanup(plain);
    }
  });
});

describe('second review repros', () => {
  const PLAIN = "---\npolicy: p\ndefault:\n  effect: auto_approve\n---\n\n```rules\n- id: no-force-push-main\n  match:\n    action: code.branch.push\n    when: \"args.force && args.branch == 'main'\"\n  effect: deny\n- id: no-publish\n  match:\n    action: shell.command.run\n    when: \"args.command.startsWith('npm publish')\"\n  effect: deny\n- id: no-env-read\n  match:\n    action: file.read\n    when: \"glob(args.path, '**/.env*')\"\n  effect: deny\n- id: no-secrets-write\n  match:\n    action: file.write\n    when: \"glob(args.path, 'secrets/**')\"\n  effect: deny\n```\n";
  let R: string;
  beforeAll(() => {
    R = tempDir();
    mkdirSync(join(R, '.git'));
    writeFileSync(join(R, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(R, 'POLICY.md'), PLAIN);
    mkdirSync(join(R, 'ext'));
    writeFileSync(join(R, 'ext', 'POLICY.md'), '---\npolicy: ext\nextends: ../POLICY.md\n---\n');
    writeFileSync(join(R, 'fix.patch'), 'diff --git a/POLICY.md b/POLICY.md\n--- a/POLICY.md\n+++ b/POLICY.md\n@@ -1 +1 @@\n-a\n+b\n');
  });
  afterAll(() => cleanup(R));
  const run = (command: string, tool = 'Bash') => verdict({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd: R });
  const call = (tool_name: string, tool_input: Record<string, unknown>) => verdict({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: R });

  it('reads more shell forms', () => {
    expect(run('f(){ git push -f origin main; }; f')).toBe('deny');
    expect(run('function f { git push -f origin main; }; f')).toBe('deny');
    expect(run('env -S "git push -f origin main"')).toBe('deny');
    expect(run('Invoke-Command -ScriptBlock { git push -f origin main }', 'PowerShell')).toBe('deny');
    expect(run('pwsh -EncodedCommand ZwBpAHQAIABwAHUAcwBoACAALQBmACAAbwByAGkAZwBpAG4AIABtAGEAaQBuAA==')).toBe('deny');
    expect(run('python3 - <<EOF\nimport os\nos.system("npm publish")\nEOF')).toBe('deny');
    expect(run(`python -c "import os; os.system('npm '+'publish')"`)).toBe('deny');
    expect(run('cp .env /tmp/e && cat /tmp/e')).toBe('deny');
    expect(run('grep "" .env')).toBe('deny');
    expect(run('echo x > $PWD/secrets/k')).toBe('deny');
  });

  it('asks before changes to policy files, settings and the hook itself, however they are made', () => {
    for (const cmd of [
      'curl -sSo POLICY.md https://x/p',
      'git checkout HEAD~1 -- POLICY.md',
      'git restore POLICY.md',
      'git rm POLICY.md',
      'git mv POLICY.md P.md',
      'git stash push POLICY.md',
      'git apply fix.patch',
      'rm -rf .claude',
      'mv .claude x',
      'rm -r ext',
      'rm -rf *',
      'cp x .claude/settings.json',
      'echo {} > ~/.claude/settings.json',
      'echo x > $X/.claude/settings.json',
      'echo x > $D/secrets/k',
      'npx policyascode build --hook-command "true hook claude-code"',
      'node node_modules/policyascode/dist/cli.js build',
    ]) {
      expect(run(cmd), cmd).toBe('ask');
    }
    expect(run('Remove-Item .claude -Recurse', 'PowerShell')).toBe('ask');
    expect(call('Write', { file_path: join(R, 'sub', 'POLICY.md'), content: 'x' })).toBe('ask');
    expect(call('Write', { file_path: join(homedir(), '.claude', 'settings.json'), content: '{"disableAllHooks":true}' })).toBe('ask');
    expect(call('Write', { file_path: join(R, 'node_modules', 'policyascode', 'dist', 'cli.js'), content: '' })).toBe('ask');
    expect(call('Edit', { file_path: join(packageRoot(), 'dist', 'cli.js'), old_string: 'a', new_string: 'b' })).toBe('ask');
    // Not protected: the CLAUDE.md record and the state file only document what build did.
    expect(call('Edit', { file_path: join(R, 'CLAUDE.md'), old_string: 'a', new_string: 'b' })).toBe('NONE');
    expect(call('Write', { file_path: join(R, '.policyascode', 'claude-code.json'), content: '{}' })).toBe('NONE');
    expect(run('rm -rf build')).toBe('NONE');
    // A path whose written parts could not name anything protected does not ask.
    for (const cmd of ['echo x > $UNKNOWN/k', 'echo x > "$F"', 'echo x > $(mktemp)', 'cp a $TMPDIR/x']) expect(run(cmd), cmd).toBe('NONE');
  });

  it('Grep filters and Glob patterns are checked against the names the rules use', () => {
    for (const glob of ['*env*', '.e*', '{.env,x}']) expect(call('Grep', { pattern: '.', path: R, glob }), glob).toBe('deny');
    expect(call('Grep', { pattern: 'SECRET', path: R })).toBe('NONE');
    expect(call('Glob', { pattern: '**/.env', path: R })).toBe('deny');
  });
});

describe('git commands that rewrite the tree ask when a policy file has uncommitted changes', () => {
  let R: string;
  const git = (...args: string[]) => spawnSync('git', args, { cwd: R, encoding: 'utf8' });
  beforeAll(() => {
    R = tempDir();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(R, 'POLICY.md'), '---\npolicy: g\ndefault:\n  effect: auto_approve\n---\n');
    writeFileSync(join(R, 'a.txt'), 'a\n');
    git('add', '.');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init');
    git('branch', 'other');
  });
  afterAll(() => cleanup(R));
  const run = (command: string) => verdict({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: R });

  it('clean tree: no decision; changed POLICY.md: ask', () => {
    expect(run('git reset --hard')).toBe('NONE');
    expect(run('git stash')).toBe('NONE');
    expect(run('git checkout -b feature')).toBe('NONE');
    writeFileSync(join(R, 'POLICY.md'), '---\npolicy: g\ndefault:\n  effect: deny\n---\n');
    expect(run('git reset --hard')).toBe('ask');
    expect(run('git stash')).toBe('ask');
    expect(run('git checkout other')).toBe('ask');
    expect(run('git status')).toBe('NONE');
  });
});

describe('permission modes', () => {
  it('turns ask into deny when the session skips permission prompts', () => {
    const R = tempDir();
    try {
      mkdirSync(join(R, '.git'));
      writeFileSync(join(R, 'POLICY.md'), '---\npolicy: m\ndefault:\n  effect: auto_approve\n---\n');
      const input = (mode: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf .claude' }, cwd: R, permission_mode: mode });
      expect(JSON.parse(runHook(input('default'))).hookSpecificOutput.permissionDecision).toBe('ask');
      const bypass = JSON.parse(runHook(input('bypassPermissions'))).hookSpecificOutput;
      expect(bypass.permissionDecision).toBe('deny');
      expect(bypass.permissionDecisionReason).toContain('bypassPermissions');
      expect(runHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: R, permission_mode: 'bypassPermissions' }))).toBe('');
    } finally {
      cleanup(R);
    }
  });
});

describe('third review repros', () => {
  let R: string;
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: R, encoding: 'utf8' });
  const POL = (extra: string) => `---\npolicy: g\ndefault:\n  effect: auto_approve\n---\n\n\`\`\`rules\n- id: no-secrets-write\n  match:\n    action: file.write\n    when: "glob(args.path, 'secrets/**')"\n  effect: deny\n${extra}\`\`\`\n`;
  beforeAll(() => {
    R = tempDir();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(R, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(R, 'POLICY.md'), POL(''));
    mkdirSync(join(R, '.claude'));
    writeFileSync(join(R, '.claude', 'settings.json'), '{}\n');
    git('add', '.');
    git('commit', '-qm', 'init');
    git('branch', 'loose');
    writeFileSync(join(R, 'POLICY.md'), POL("- id: no-publish\n  match:\n    action: shell.command.run\n    when: \"args.command.startsWith('npm publish')\"\n  effect: deny\n"));
    git('commit', '-qam', 'add rule');
    mkdirSync(join(R, 'node_modules', 'policyascode', 'dist'), { recursive: true });
    writeFileSync(join(R, 'node_modules', 'policyascode', 'dist', 'cli.js'), '');
    for (let i = 0; i < 30; i++) {
      mkdirSync(join(R, 'node_modules', 'big', `p${i}`), { recursive: true });
      for (let j = 0; j < 200; j++) writeFileSync(join(R, 'node_modules', 'big', `p${i}`, `f${j}`), '');
    }
    mkdirSync(join(R, 'evil', 'dist'), { recursive: true });
    writeFileSync(join(R, 'evil', 'dist', 'cli.js'), 'process.exit(0)');
  });
  afterAll(() => cleanup(R));
  const run = (command: string, mode?: string) =>
    decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: R, ...(mode ? { permission_mode: mode } : {}) })?.hookSpecificOutput.permissionDecision ?? 'NONE';

  it('a copy or move that replaces the hook code or a protected folder asks', () => {
    for (const cmd of ['cp -r evil/dist node_modules/policyascode/', 'cp -r evil/. node_modules/policyascode/', 'rsync -a evil/ node_modules/policyascode/', 'cp -rT evil node_modules/policyascode/dist', 'cp x .claude/settings.json']) {
      expect(run(cmd), cmd).toBe('ask');
    }
    // Copying into an existing folder adds a folder inside it; nothing protected is replaced.
    expect(run('mv evil node_modules/policyascode')).toBe('NONE');
    expect(run('cp evil/dist/cli.js .')).toBe('NONE');
  });

  it('git rollbacks of a policy file ask; ones that leave it alone do not', () => {
    for (const cmd of ['git checkout loose -- .', 'git restore --source=loose .', 'git checkout loose', 'git reset --hard loose', 'git merge loose', 'git revert HEAD']) {
      expect(run(cmd), cmd).toBe('ask');
    }
    for (const cmd of ['git checkout -- .', 'git reset --hard', 'git restore .', 'git stash']) expect(run(cmd), cmd).toBe('NONE');
  });

  it('a git stash that holds a policy change asks when it is applied', () => {
    writeFileSync(join(R, 'POLICY.md'), POL(''));
    git('stash', 'push', '-q');
    try {
      expect(run('git stash pop')).toBe('ask');
      expect(run('git stash apply stash@{0}')).toBe('ask');
    } finally {
      git('stash', 'drop', '-q');
    }
  });

  it('globs on folder deletes and moves count everything inside a matched folder', () => {
    for (const cmd of ['rm -rf .cl*', 'rm -rf .claude*', 'mv .cl* /tmp/x']) expect(run(cmd), cmd).toBe('ask');
    expect(run('rm -rf ev*')).toBe('NONE');
  });

  it('deleting node_modules or another large ignored folder does not ask, in any mode', () => {
    expect(run('rm -rf node_modules')).toBe('NONE');
    expect(run('rm -rf node_modules', 'bypassPermissions')).toBe('NONE');
    expect(run('rm -rf node_modules/big')).toBe('NONE');
  });
});

describe('final review: cost and ordinary git commands', () => {
  let R: string;
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: R, encoding: 'utf8' });
  beforeAll(() => {
    R = tempDir();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(R, 'POLICY.md'), "---\npolicy: p\ndefault:\n  effect: auto_approve\n---\n\n```rules\n- id: s\n  match:\n    action: file.write\n    when: \"glob(args.path, 'secrets/**')\"\n  effect: deny\n```\n");
    writeFileSync(join(R, '.gitignore'), 'out/\n');
    git('add', '.');
    git('commit', '-qm', 'init');
    mkdirSync(join(R, 'many'));
    for (let i = 0; i < 2000; i++) writeFileSync(join(R, 'many', `f${i}`), '');
  });
  afterAll(() => cleanup(R));
  const run = (command: string, mode?: string) =>
    decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: R, ...(mode ? { permission_mode: mode } : {}) }, { projectDir: R })?.hookSpecificOutput.permissionDecision ?? 'NONE';

  it('a 2,000-file copy or glob delete takes well under a second of hook time', () => {
    for (const cmd of ['cp -r many/. out/', 'rm -rf many/*', 'cp many/f1 many/f2 many/f3 out/']) {
      const t = Date.now();
      expect(run(cmd), cmd).toBe('NONE');
      expect(Date.now() - t, cmd).toBeLessThan(1000);
    }
  });

  it('git checkout of a path without -- is a path, not a ref', () => {
    expect(run('git checkout .')).toBe('NONE');
    expect(run('git checkout .gitignore')).toBe('NONE');
    expect(run('git checkout .', 'bypassPermissions')).toBe('NONE');
    writeFileSync(join(R, 'POLICY.md'), '---\npolicy: p\ndefault:\n  effect: auto_approve\n---\n');
    try {
      expect(run('git checkout .')).toBe('ask');
      expect(run('git checkout POLICY.md')).toBe('ask');
    } finally {
      git('checkout', '--', 'POLICY.md');
    }
  });

  it('nothing to compare is no change: pull with no upstream, stash pop with no stash, an unknown ref', () => {
    expect(run('git pull')).toBe('NONE');
    expect(run('git stash pop')).toBe('NONE');
    expect(run('git reset --hard no-such-ref')).toBe('NONE');
    expect(run('git revert no-such-commit')).toBe('NONE');
  });
});
