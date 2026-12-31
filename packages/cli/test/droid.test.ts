import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check, runHookFull, type HookInput } from '../src/hook/claude-code.js';
import { mcpReadings } from '../src/hook/core.js';
import { checkDroid, cmdReading, runDroidHook } from '../src/hook/droid.js';
import { droidPermissions, prefixMatches } from '../src/targets/droid/rules.js';
import { cleanup, cli, policyFrom, read, tempDir } from './helpers.js';

const BIN = join(import.meta.dirname, '..', 'dist', 'cli.js');

const POLICY = `---
policy: droid-test
default:
  effect: auto_approve
---

# Droid test

## Git

Never force push to main.

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: dry-run-is-fine
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish --dry-run')"
  effect: auto_approve
- id: ask-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-terraform-destroy
  match:
    action: shell.command.run
    when: "args.command.startsWith('terraform destroy')"
  effect: deny
- id: no-hook-skip
  match:
    action: shell.command.run
    when: "args.command.contains('--no-verify')"
  effect: deny
- id: no-env
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: no-env-write
  match:
    action: file.write
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: workflows
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-tracker-delete
  match:
    action: mcp.tracker.delete_issue
  effect: deny
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com'"
  effect: deny
\`\`\`

\`\`\`tests
- action: shell.command.run
  args: { command: "terraform destroy -auto-approve" }
  expect: deny
- action: shell.command.run
  args: { command: "npm test" }
  expect: auto_approve
\`\`\`
`;

function repo(policy = POLICY): string {
  const dir = tempDir();
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/work\n');
  writeFileSync(join(dir, 'POLICY.md'), policy);
  return dir;
}

const call = (dir: string, tool_name: string, tool_input: unknown): HookInput => ({
  hook_event_name: 'PreToolUse',
  permission_mode: 'auto-high',
  cwd: dir,
  tool_name,
  tool_input: tool_input as Record<string, unknown>,
});

const effect = (dir: string, tool: string, input: unknown) => checkDroid(call(dir, tool, input))?.effect;

const patch = (file: string) => `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch`;

describe('Droid tool shapes give the Claude Code verdicts', () => {
  const pairs: Array<[string, string, Record<string, unknown>, string, Record<string, unknown>]> = [
    ['force push', 'Bash', { command: 'git push --force origin main' }, 'Execute', { command: 'git push --force origin main' }],
    ['publish', 'Bash', { command: 'npm publish' }, 'Execute', { command: 'npm publish' }],
    ['allowed command', 'Bash', { command: 'npm test' }, 'Execute', { command: 'npm test' }],
    ['write .env', 'Write', { file_path: '.env' }, 'Create', { file_path: '.env' }],
    ['edit a workflow', 'Edit', { file_path: '.github/workflows/ci.yml' }, 'Edit', { file_path: '.github/workflows/ci.yml' }],
    ['patch .env', 'Edit', { file_path: '.env' }, 'ApplyPatch', { input: patch('.env') }],
    ['read .env', 'Read', { file_path: '.env' }, 'Read', { file_path: '.env' }],
    ['list', 'LS', { path: '.' }, 'LS', { directory_path: '.' }],
    ['glob for .env', 'Glob', { pattern: '**/.env' }, 'Glob', { folder: '.', patterns: ['**/.env'] }],
    ['grep in .env', 'Grep', { pattern: 'KEY', glob: '.env' }, 'Grep', { pattern: 'KEY', glob_pattern: '.env' }],
    ['fetch pastebin', 'WebFetch', { url: 'https://pastebin.com/x' }, 'FetchUrl', { url: 'https://pastebin.com/x' }],
    ['MCP delete', 'mcp__tracker__delete_issue', { id: 1 }, 'tracker___delete_issue', { id: 1 }],
    ['MCP delete, the name a live Droid sends', 'mcp__tracker__delete_issue', { id: 1 }, 'tracker__delete_issue', { id: 1 }],
    ['write a POLICY.md', 'Write', { file_path: 'POLICY.md' }, 'Create', { file_path: 'POLICY.md' }],
  ];
  it.each(pairs)('%s', (_name, claudeTool, claudeInput, droidTool, droidInput) => {
    const dir = repo();
    const claude = check({ hook_event_name: 'PreToolUse', cwd: dir, tool_name: claudeTool, tool_input: claudeInput })?.effect;
    expect(effect(dir, droidTool, droidInput)).toBe(claude);
    cleanup(dir);
  });
});

describe('Droid hook', () => {
  it('denies with exit 2 and names the approvers where Claude Code would ask', () => {
    const dir = repo();
    const run = runDroidHook(JSON.stringify(call(dir, 'Execute', { command: 'npm publish' })));
    expect(run.code).toBe(2);
    expect(run.err).toContain('role:maintainer');
    expect(JSON.parse(run.out).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(runDroidHook(JSON.stringify(call(dir, 'Execute', { command: 'npm test' })))).toEqual({ out: '' });
    cleanup(dir);
  });

  it('reads a command as POSIX, PowerShell and cmd', () => {
    const dir = repo();
    for (const command of ['git push ^--force origin main', 'del /f /q .env', 'cd sub && del /q ..\\.env', 'Remove-Item -Path .env', 'cmd /c "git push -f origin main"', 'powershell -Command "git push -f origin main"', 'bash -lc "npm publish"']) {
      expect(effect(dir, 'Execute', { command }), command).toBeDefined();
    }
    expect(cmdReading('rd /s /q build')).toBe('rmdir build');
    cleanup(dir);
  });

  it('denies what it cannot read', () => {
    const dir = repo();
    const bad: Array<[string, unknown]> = [
      ['Execute', { cmd: 'ls' }],
      ['Execute', { command: ['ls'] }],
      ['Create', { path: 'a' }],
      ['Edit', {}],
      ['ApplyPatch', { patch: 'not a patch' }],
      ['Read', {}],
      ['Grep', undefined],
      ['FetchUrl', {}],
      ['WebSearch', {}],
    ];
    for (const [tool, input] of bad) expect(effect(dir, tool, input), tool).toBe('deny');
    expect(checkDroid({ cwd: dir, tool_input: {} })?.effect).toBe('deny');
    expect(runDroidHook('not json').code).toBe(2);
    cleanup(dir);
  });

  it('holds a tool it does not know, until a droid.tool rule allows it', () => {
    const dir = repo();
    const run = runDroidHook(JSON.stringify(call(dir, 'CreateAutomation', {})));
    expect(run.code).toBe(2);
    expect(run.err).toContain('droid.tool.createautomation');
    const catchAll = repo(POLICY.replace('- id: no-pastebin', '- id: anything\n  match: { action: "*" }\n  effect: auto_approve\n- id: no-pastebin'));
    expect(effect(catchAll, 'CreateAutomation', {})).toBeDefined();
    const opened = repo(POLICY.replace('- id: no-pastebin', '- id: automations\n  match: { action: droid.tool.createautomation }\n  effect: auto_approve\n- id: no-pastebin'));
    expect(effect(opened, 'CreateAutomation', {})).toBeUndefined();
    for (const d of [dir, catchAll, opened]) cleanup(d);
  });

  // Droid 1.44.1 sends an MCP tool as <server>__<tool>, two underscores, seen live on 2026-12-31.
  it('reads an MCP tool name as a live Droid sends it, and takes the strictest way a name can be read', () => {
    const rules = (yaml: string) => repo(POLICY.replace('- id: no-pastebin', `${yaml}\n- id: no-pastebin`));
    const open = repo();
    expect(effect(open, 'promptreports__whoami', {})).toBeUndefined();
    const dir = rules('- id: no-send\n  match: { action: mcp.mail.send_message }\n  effect: deny\n- id: ask-merge\n  match: { action: "mcp.code_host.*" }\n  effect: require_approval\n  approvers: [role:maintainer]');
    for (const tool of ['mail__send_message', 'mail___send_message', 'code_host__merge']) {
      const run = runDroidHook(JSON.stringify(call(dir, tool, {})));
      expect(run.code, tool).toBe(2);
      expect(run.err, tool).not.toContain('does not know the Droid tool');
    }
    expect(effect(dir, 'mail__read_message', {})).toBeUndefined();
    // "vault__keys__delete" reads as server vault or server vault__keys: a deny on either reading holds
    const both = rules('- id: vault-ok\n  match: { action: "mcp.vault.*" }\n  effect: auto_approve\n- id: no-delete\n  match: { action: mcp.vault__keys.delete }\n  effect: deny');
    expect(effect(both, 'vault__keys__delete', {})).toBe('deny');
    expect(mcpReadings('a___b')).toEqual([['a', 'b'], ['a', '_b'], ['a_', 'b']]);
    expect(mcpReadings('mcp__a__b')).toEqual([['a', 'b']]);
    for (const d of [open, dir, both]) cleanup(d);
  });

  it('passes tools that touch nothing a rule names', () => {
    const dir = repo();
    for (const tool of ['Script', 'Task', 'TodoWrite', 'AskUser', 'ExitSpecMode', 'Skill', 'ToolSearch']) expect(effect(dir, tool, {}), tool).toBeUndefined();
    cleanup(dir);
  });

  it('refuses changes to the files that run or turn off Droid hooks', () => {
    const dir = repo();
    for (const file of ['.factory/settings.json', '.factory/settings.local.json', '.factory/hooks.json', '.factory/hooks/hooks.json', 'apps/web/.factory/hooks.json', 'npx.cmd', 'node_modules/.bin/policyascode.cmd']) {
      expect(effect(dir, 'Create', { file_path: file }), file).toBeDefined();
    }
    for (const command of ['rm -rf .factory', 'echo x > .factory/settings.local.json', 'Set-Content .factory\\hooks.json x']) {
      expect(effect(dir, 'Execute', { command }), command).toBeDefined();
    }
    expect(effect(dir, 'Create', { file_path: '.factory/droids/reviewer.md' })).toBeUndefined();
    cleanup(dir);
  });

  it('answers a Droid call that reaches the Claude Code hook', () => {
    const dir = repo();
    for (const [tool, input] of [
      ['Execute', { command: 'git push --force origin main' }],
      ['Create', { file_path: '.env' }],
      ['tracker___delete_issue', {}],
    ] as const) {
      const run = runHookFull(JSON.stringify({ cwd: dir, tool_name: tool, tool_input: input }));
      expect(run.code, tool).toBe(2);
    }
    cleanup(dir);
  });

  it('blocks through the built CLI, started the way cmd.exe or sh starts a hook', () => {
    const dir = repo();
    const line = `node "${BIN}" hook droid`;
    const r = process.platform === 'win32'
      ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { input: JSON.stringify(call(dir, 'Execute', { command: 'git push -f origin main' })), encoding: 'utf8', windowsVerbatimArguments: true })
      : spawnSync('/bin/sh', ['-c', line], { input: JSON.stringify(call(dir, 'Execute', { command: 'git push -f origin main' })), encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('no-force-push-main');
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    cleanup(dir);
  });
});

describe('build --target droid', () => {
  it('writes the hook, the permission rules and AGENTS.md, and a second build is clean', async () => {
    const dir = repo();
    const built = await cli(['build', '--cwd', dir, '--target', 'droid']);
    expect(built.code).toBe(0);
    const hooks = JSON.parse(read(dir, '.factory/hooks.json'));
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].matcher).toBe('*');
    expect(hooks.PreToolUse[0].hooks[0]).toMatchObject({ type: 'command', onFailure: 'block' });
    expect(hooks.PreToolUse[0].hooks[0].command).toMatch(/hook droid$/);
    const agents = read(dir, 'AGENTS.md');
    expect(agents).toContain('.factory/hooks.json');
    expect(agents).not.toContain('.codex/hooks.json');
    expect(built.out).toContain('no-hook-skip (only a condition');
    expect((await cli(['diff', '--cwd', dir, '--target', 'droid', '--exit-code'])).code).toBe(0);
    // Droid alone wrote AGENTS.md, so a plain build does not take the repo for a Codex one.
    expect((await cli(['diff', '--cwd', dir, '--exit-code'])).code).toBe(0);
    expect((await cli(['build', '--cwd', dir, '--target', 'droid'])).out).not.toMatch(/^wrote/m);
    expect((await cli(['test', '--cwd', dir])).code).toBe(0);
    cleanup(dir);
  });

  it('keeps what a person wrote in hooks.json and settings.json', async () => {
    const dir = repo();
    mkdirSync(join(dir, '.factory'));
    writeFileSync(join(dir, '.factory', 'hooks.json'), JSON.stringify({ PreToolUse: [{ matcher: 'Execute', hooks: [{ type: 'command', command: 'mine' }] }] }, null, 2));
    const mine = { id: 'mine/status', decision: 'allow', match: { prefix: ['git', 'status'] }, tests: { match: ['git status'], noMatch: ['git log'] } };
    writeFileSync(join(dir, '.factory', 'settings.json'), JSON.stringify({ model: 'x', permissionRules: { version: 1, rules: [mine] } }, null, 2));
    expect((await cli(['build', '--cwd', dir, '--target', 'droid'])).code).toBe(0);
    const hooks = JSON.parse(read(dir, '.factory/hooks.json'));
    expect(hooks.PreToolUse.map((g: { matcher: string }) => g.matcher)).toEqual(['Execute', '*']);
    const settings = JSON.parse(read(dir, '.factory/settings.json'));
    expect(settings.model).toBe('x');
    expect(settings.permissionRules.rules[0]).toEqual(mine);
    expect(settings.permissionRules.rules.length).toBeGreaterThan(1);
    expect((await cli(['diff', '--cwd', dir, '--target', 'droid', '--exit-code'])).code).toBe(0);
    cleanup(dir);
  });

  it('refuses to hide PreToolUse hooks that settings.json holds', async () => {
    const dir = repo();
    mkdirSync(join(dir, '.factory'));
    writeFileSync(join(dir, '.factory', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }));
    const built = await cli(['build', '--cwd', dir, '--target', 'droid']);
    expect(built.code).toBe(1);
    expect(built.err).toContain('Move them');
    expect(existsSync(join(dir, '.factory', 'hooks.json'))).toBe(false);
    cleanup(dir);
  });

  it('says what holds in each tool when built with codex', async () => {
    const dir = repo();
    expect((await cli(['build', '--cwd', dir, '--target', 'codex,droid'])).code).toBe(0);
    const agents = read(dir, 'AGENTS.md');
    expect(agents).toContain('.codex/hooks.json (Codex) and .factory/hooks.json (Factory Droid)');
    expect(agents.match(/policyascode:begin/g)).toHaveLength(1);
    for (const target of ['codex,droid', 'droid', 'codex']) expect((await cli(['diff', '--cwd', dir, '--target', target, '--exit-code'])).code, target).toBe(0);
    cleanup(dir);
  });
});

describe('Droid permission rules', () => {
  const made = droidPermissions(policyFrom({ 'POLICY.md': POLICY }));

  it('writes block and ask rules for prefixes and lists the rest', () => {
    expect(made.rules.map((r) => [r.id, r.decision])).toEqual([
      ['policyascode/no-force-push-main', 'block'],
      ['policyascode/no-force-push-main/2', 'block'],
      ['policyascode/no-terraform-destroy', 'block'],
    ]);
    // ask-publish would also hold the dry run an earlier rule allows.
    expect(made.skipped.find((s) => s.id === 'ask-publish')?.why).toContain('npm publish --dry-run');
    expect(made.skipped.map((s) => s.id)).toContain('no-hook-skip');
    expect(made.untested).toEqual([]);
  });

  it('gives every rule examples its own prefix passes', () => {
    for (const r of made.rules) {
      expect(r.tests.match.length, r.id).toBeGreaterThan(0);
      expect(r.tests.noMatch.length, r.id).toBeGreaterThan(0);
      for (const c of r.tests.match) expect(prefixMatches(r.match.prefix, c), c).toBe(true);
      for (const c of r.tests.noMatch) expect(prefixMatches(r.match.prefix, c), c).toBe(false);
    }
    expect(made.rules.find((r) => r.id === 'policyascode/no-terraform-destroy')?.tests.match).toContain('terraform destroy -auto-approve');
  });
});
