import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CODEX_ACTIONS, CURSOR_ACTIONS, hookChecks } from '../src/hook/actions.js';
import { decide, patchFiles, runHook, type HookInput } from '../src/hook/claude-code.js';
import { codexCall, decideCodex, runCodexHook } from '../src/hook/codex.js';
import { decideCursor, runCursorHook } from '../src/hook/cursor.js';
import { VERSION } from '../src/version.js';
import { FIXTURES, cleanup, cli, copyFixture, read, tempDir } from './helpers.js';

const BIN = join(import.meta.dirname, '..', 'dist', 'cli.js');

const POLICY = `---
policy: tools-test
default:
  effect: require_approval
  approvers: [group:eng]
---

# Tools test

## Git

Never force push to main.

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: tests-ok
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve
- id: ask-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: ask-secrets-read
  match:
    action: file.read
    when: "glob(args.path, 'secrets/**')"
  effect: require_approval
  approvers: [role:security]
- id: workflows
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-generated
  match:
    action: file.write
    when: "glob(args.path, 'generated/**')"
  effect: deny
- id: github-writes
  match:
    action: mcp.github.*
    when: "args.tool.startsWith('create_')"
  effect: require_approval
  approvers: [group:eng]
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com'"
  effect: deny
\`\`\`
`;

function repo(policy = POLICY): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), policy);
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return dir;
}

const codexBash = (command: unknown, cwd: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd, permission_mode: 'default', turn_id: 't', tool_use_id: 'u', session_id: 's', model: 'm' });
const patch = (body: string, cwd: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch` }, cwd });
const codexDecision = (input: HookInput) => decideCodex(input)?.hookSpecificOutput;

describe('codex hook', () => {
  it('denies a force push to main, from a subfolder too, naming the rule', () => {
    const dir = repo();
    try {
      mkdirSync(join(dir, 'sub'));
      for (const [cmd, cwd] of [['git push --force origin main', dir], ['git push -f', join(dir, 'sub')], ['bash -lc "git push origin +main"', dir]] as const) {
        const out = codexDecision(codexBash(cmd, cwd));
        expect(out?.permissionDecision, cmd).toBe('deny');
        expect(out!.permissionDecisionReason).toContain('no-force-push-main');
        expect(out!.permissionDecisionReason).toContain('Never force push to main');
      }
      expect(decideCodex(codexBash('git push origin feature', dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('turns require_approval into a deny that names the approvers, since Codex cannot ask', () => {
    const dir = repo();
    try {
      const out = codexDecision(codexBash('npm publish --dry-run', dir));
      expect(out?.permissionDecision).toBe('deny');
      expect(out!.permissionDecisionReason).toMatch(/^This needs a person's approval from role:maintainer, and a Codex hook cannot ask for it/);
      expect(out!.permissionDecisionReason).toContain('ask-publish');
    } finally {
      cleanup(dir);
    }
  });

  it('prints nothing for auto_approve, the policy default, and tools it does not map', () => {
    const dir = repo();
    try {
      expect(decideCodex(codexBash('npm test', dir))).toBeUndefined();
      expect(decideCodex(codexBash('ls', dir))).toBeUndefined();
      expect(decideCodex({ hook_event_name: 'PreToolUse', tool_name: 'update_plan', tool_input: { plan: [] }, cwd: dir })).toBeUndefined();
      expect(runCodexHook(JSON.stringify(codexBash('npm test', dir)))).toBe('');
    } finally {
      cleanup(dir);
    }
  });

  it('reads a command given as a list of words', () => {
    const dir = repo();
    try {
      expect(codexCall(codexBash(['git', 'push', '--force', 'origin', 'main'], dir)).tool_input).toEqual({ command: 'git push --force origin main' });
      expect(codexDecision(codexBash(['bash', '-lc', 'git push -f origin main'], dir))?.permissionDecision).toBe('deny');
    } finally {
      cleanup(dir);
    }
  });

  it('checks every file an apply_patch adds, changes, deletes or moves', () => {
    expect(patchFiles('*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b.txt\n*** Move to: c.txt\n@@\n-x\n+y\n*** Delete File: d.txt\n*** End Patch')).toEqual([
      { path: 'a.txt', remove: false },
      { path: 'b.txt', remove: true },
      { path: 'c.txt', remove: false },
      { path: 'd.txt', remove: true },
    ]);
    const dir = repo();
    try {
      expect(codexDecision(patch('*** Add File: generated/x.ts\n+x', dir))?.permissionDecision).toBe('deny');
      expect(codexDecision(patch('*** Update File: src/a.ts\n*** Move to: generated/a.ts\n@@\n+x', dir))?.permissionDecision).toBe('deny');
      const wf = codexDecision(patch('*** Update File: .github/workflows/ci.yml\n@@\n+x', dir));
      expect(wf?.permissionDecision).toBe('deny');
      expect(wf!.permissionDecisionReason).toContain('role:maintainer');
      expect(decideCodex(patch('*** Add File: src/ok.ts\n+x', dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('denies changes to POLICY.md and to the files that run agent hooks', () => {
    const dir = repo();
    try {
      for (const body of ['*** Update File: POLICY.md\n@@\n+x', '*** Delete File: .codex/hooks.json', '*** Add File: .codex/config.toml\n+[features]', '*** Add File: sub/.codex/config.toml\n+x', '*** Update File: .cursor/hooks.json\n@@\n+x', '*** Update File: .claude/settings.json\n@@\n+x']) {
        const out = codexDecision(patch(body, dir));
        expect(out?.permissionDecision, body).toBe('deny');
        expect(out!.permissionDecisionReason, body).toMatch(/a person approves each change/);
      }
      expect(codexDecision(codexBash('echo {} > .codex/hooks.json', dir))?.permissionDecision).toBe('deny');
      expect(codexDecision(codexBash('npx policyascode build', dir))?.permissionDecision).toBe('deny');
    } finally {
      cleanup(dir);
    }
  });

  it('reads a command as PowerShell too when asked (Codex runs commands with PowerShell on Windows)', () => {
    const dir = repo();
    try {
      // In PowerShell a backslash is a path separator; a POSIX shell reads it as an escape.
      const ps = codexBash('echo x > .codex\\hooks.json', dir);
      expect(decideCodex(ps, { bothShells: false })).toBeUndefined();
      expect(decideCodex(ps, { bothShells: true })?.hookSpecificOutput.permissionDecision).toBe('deny');
    } finally {
      cleanup(dir);
    }
  });

  it('checks MCP calls and denies those that need approval', () => {
    const dir = repo();
    try {
      const out = codexDecision({ hook_event_name: 'PreToolUse', tool_name: 'mcp__github__create_issue', tool_input: { title: 'x' }, cwd: dir });
      expect(out?.permissionDecision).toBe('deny');
      expect(out!.permissionDecisionReason).toContain('group:eng');
      expect(decideCodex({ hook_event_name: 'PreToolUse', tool_name: 'mcp__github__get_issue', tool_input: {}, cwd: dir })).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('denies every call when POLICY.md is broken or the input is not JSON, and ignores other events', () => {
    const dir = repo('---\npolicy: x\n---\n\n```rules\n- id: a\n  match: { action: shell.command.run, when: "args.command ==" }\n  effect: deny\n```\n');
    try {
      const out = codexDecision(codexBash('ls', dir));
      expect(out?.permissionDecision).toBe('deny');
      expect(out!.permissionDecisionReason).toMatch(/has errors/);
    } finally {
      cleanup(dir);
    }
    expect(JSON.parse(runCodexHook('nope')).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(decideCodex({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm publish' } })).toBeUndefined();
  });
});

const shell = (command: string, cwd: string): HookInput => ({ hook_event_name: 'beforeShellExecution', command, cwd, sandbox: false, conversation_id: 'c', generation_id: 'g', cursor_version: '2.0', workspace_roots: [cwd] });
const mcp = (server: string | undefined, tool: string, args: unknown, root: string): HookInput => ({
  hook_event_name: 'beforeMCPExecution',
  tool_name: tool,
  tool_input: JSON.stringify(args) as unknown as Record<string, unknown>,
  ...(server !== undefined ? { mcp_server_name: server } : {}),
  command: 'npx github-mcp',
  workspace_roots: [root],
});
const readFile = (file: string, root: string): HookInput => ({ hook_event_name: 'beforeReadFile', file_path: file, content: 'SECRET=1', attachments: [], workspace_roots: [root] });

describe('cursor hook', () => {
  it('denies or asks for a shell command, and says nothing otherwise', () => {
    const dir = repo();
    try {
      const deny = decideCursor(shell('git push --force origin main', dir));
      expect(deny?.permission).toBe('deny');
      expect(deny!.user_message).toContain('no-force-push-main');
      expect(deny!.agent_message).toBe(deny!.user_message);
      const ask = decideCursor(shell('npm publish', dir));
      expect(ask?.permission).toBe('ask');
      expect(ask!.user_message).toContain('role:maintainer');
      // No allow: Cursor's own approval settings decide calls the policy does not stop.
      expect(decideCursor(shell('npm test', dir))).toBeUndefined();
      expect(decideCursor(shell('ls', dir))).toBeUndefined();
      expect(runCursorHook(JSON.stringify(shell('ls', dir)))).toBe('');
    } finally {
      cleanup(dir);
    }
  });

  it('checks MCP calls by server and tool, with tool_input as a JSON string', () => {
    const dir = repo();
    try {
      const ask = decideCursor(mcp('github', 'create_issue', { title: 'x' }, dir));
      expect(ask?.permission).toBe('ask');
      expect(ask!.user_message).toContain('github-writes');
      expect(decideCursor(mcp('github', 'get_issue', { n: 1 }, dir))).toBeUndefined();
      expect(decideCursor(mcp(undefined, 'create_issue', {}, dir))?.permission).toBe('ask');
    } finally {
      cleanup(dir);
    }
  });

  it('checks file reads, and denies a read that needs approval since Cursor cannot ask there', () => {
    const dir = repo();
    try {
      expect(decideCursor(readFile(join(dir, 'config', '.env.local'), dir))?.permission).toBe('deny');
      const s = decideCursor(readFile(join(dir, 'secrets', 'key.pem'), dir));
      expect(s?.permission).toBe('deny');
      expect(s!.user_message).toMatch(/^This needs a person's approval from role:security, and Cursor cannot ask for it before this kind of call/);
      expect(decideCursor(readFile(join(dir, 'README.md'), dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('asks before shell commands that change POLICY.md or hook settings', () => {
    const dir = repo();
    try {
      for (const cmd of ['echo x >> POLICY.md', 'rm .cursor/hooks.json', 'rm -rf .claude', 'npx policyascode build']) {
        expect(decideCursor(shell(cmd, dir))?.permission, cmd).toBe('ask');
      }
    } finally {
      cleanup(dir);
    }
  });

  it('uses CURSOR_PROJECT_DIR (projectDir) or the workspace root to find the policy', () => {
    const dir = repo();
    try {
      const input = readFile(join(dir, '.env'), dir);
      delete input.workspace_roots;
      expect(decideCursor(input, { projectDir: dir })?.permission).toBe('deny');
    } finally {
      cleanup(dir);
    }
  });

  it('answers deny on input that is not JSON and nothing for events it does not check', () => {
    expect(JSON.parse(runCursorHook('nope')).permission).toBe('deny');
    expect(runCursorHook(JSON.stringify({ hook_event_name: 'afterFileEdit', file_path: '/x' }))).toBe('');
  });

  it('handles Cursor running the claude-code hook from .claude/settings.json for preToolUse', () => {
    const dir = repo();
    try {
      const input = { hook_event_name: 'preToolUse', cursor_version: '2.0', tool_name: 'Shell', tool_input: { command: 'git push -f origin main', working_directory: dir }, cwd: dir, workspace_roots: [dir] };
      expect(JSON.parse(runHook(JSON.stringify(input))).permission).toBe('deny');
      // preToolUse cannot ask in Cursor, so require_approval denies.
      expect(JSON.parse(runHook(JSON.stringify({ ...input, tool_input: { command: 'npm publish' } }))).permission).toBe('deny');
      expect(runHook(JSON.stringify({ ...input, tool_input: { command: 'npm test' } }))).toBe('');
    } finally {
      cleanup(dir);
    }
  });
});

describe('protections shared by every hook', () => {
  it('the claude-code hook also asks before changes to Codex and Cursor hook settings', () => {
    const dir = repo();
    try {
      for (const p of ['.codex/hooks.json', '.codex/config.toml', '.cursor/hooks.json', 'pkg/.codex/hooks.json', 'pkg/.codex/config.toml']) {
        expect(decide({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(dir, p), content: '{}' }, cwd: dir })?.hookSpecificOutput.permissionDecision, p).toBe('ask');
      }
      expect(decide({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(dir, 'pkg', 'hooks.json'), content: '{}' }, cwd: dir })).toBeUndefined();
      // Claude Code and Cursor read their settings only at the project root.
      for (const p of ['pkg/.claude/settings.json', 'pkg/.cursor/hooks.json']) {
        expect(decide({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(dir, p), content: '{}' }, cwd: dir }), p).toBeUndefined();
      }
    } finally {
      cleanup(dir);
    }
  });
});

describe('which rules each hook checks', () => {
  const rule = (action: string, when?: string) => ({ effect: 'deny' as const, match: { action, ...(when ? { when } : {}) } });
  it('codex: shell, git push, file read and write, MCP; not web', () => {
    expect(hookChecks(rule('shell.command.run', "args.command == 'x'"), CODEX_ACTIONS)).toBe(true);
    expect(hookChecks(rule('code.branch.push', 'args.force'), CODEX_ACTIONS)).toBe(true);
    expect(hookChecks(rule('git.push', 'args.force'), CODEX_ACTIONS)).toBe(true);
    expect(hookChecks(rule('file.write', "args.path == 'x'"), CODEX_ACTIONS)).toBe(true);
    expect(hookChecks(rule('file.read', "args.path == 'x'"), CODEX_ACTIONS)).toBe(true);
    expect(hookChecks(rule('mcp.github.*'), CODEX_ACTIONS)).toBe(true);
    expect(hookChecks(rule('web.fetch', "args.host == 'x'"), CODEX_ACTIONS)).toBe(false);
    expect(hookChecks(rule('web.search'), CODEX_ACTIONS)).toBe(false);
    expect(hookChecks(rule('*'), CODEX_ACTIONS)).toBe(true);
  });
  it('cursor: shell, git push, file read, MCP; not file write or web', () => {
    expect(hookChecks(rule('shell.command.run'), CURSOR_ACTIONS)).toBe(true);
    expect(hookChecks(rule('code.branch.push', 'args.force'), CURSOR_ACTIONS)).toBe(true);
    expect(hookChecks(rule('file.read', "args.path == 'x'"), CURSOR_ACTIONS)).toBe(true);
    expect(hookChecks(rule('mcp.*'), CURSOR_ACTIONS)).toBe(true);
    expect(hookChecks(rule('file.write', "args.path == 'x'"), CURSOR_ACTIONS)).toBe(false);
    expect(hookChecks(rule('web.fetch'), CURSOR_ACTIONS)).toBe(false);
  });
});

describe('hook codex and hook cursor, end to end with the built binary', () => {
  const run = (name: string, input: unknown, cwd: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [BIN, 'hook', name], { cwd, input: JSON.stringify(input), encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } });

  it('codex prints a deny as JSON and exits 0, and prints nothing for an allowed call', () => {
    const dir = repo();
    try {
      const r = run('codex', codexBash('git push --force origin main', dir), dir);
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('no-force-push-main') } });
      const quiet = run('codex', codexBash('npm test', dir), dir);
      expect(quiet.status).toBe(0);
      expect(quiet.stdout).toBe('');
    } finally {
      cleanup(dir);
    }
  });

  it('cursor prints deny or ask, nothing for an allowed call, and reads CURSOR_PROJECT_DIR', () => {
    const dir = repo();
    try {
      expect(JSON.parse(run('cursor', shell('git push -f origin main', dir), dir).stdout).permission).toBe('deny');
      expect(JSON.parse(run('cursor', shell('npm publish', dir), dir).stdout).permission).toBe('ask');
      const quiet = run('cursor', shell('npm test', dir), dir);
      expect(quiet.status).toBe(0);
      expect(quiet.stdout).toBe('');
      const input = readFile(join(dir, '.env'), dir);
      delete input.workspace_roots;
      const other = tempDir();
      try {
        expect(JSON.parse(run('cursor', input, other, { CURSOR_PROJECT_DIR: dir }).stdout).permission).toBe('deny');
      } finally {
        cleanup(other);
      }
    } finally {
      cleanup(dir);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Targets

const golden = () => copyFixture('golden-repo');
type Group = { matcher?: string; hooks: Array<Record<string, unknown>> };
const codexGroups = (dir: string) => JSON.parse(read(dir, '.codex/hooks.json')).hooks?.PreToolUse as Group[] | undefined;
const codexOurs = (dir: string) => (codexGroups(dir) ?? []).flatMap((g) => g.hooks).filter((h) => /hook codex/.test(String(h.command)));
const NPX_CODEX = `npx -y --prefer-offline policyascode@${VERSION} hook codex`;

describe('codex target: .codex/hooks.json', () => {
  it('creates the file with one PreToolUse entry that exits 2 when the hook cannot run', async () => {
    const dir = golden();
    try {
      const r = await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(r.code).toBe(0);
      expect(JSON.parse(read(dir, '.codex/hooks.json'))).toEqual({
        hooks: {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: `${NPX_CODEX} || exit 2`, commandWindows: `${NPX_CODEX}; if ($LASTEXITCODE -ne 0) { exit 2 }`, timeout: 60, statusMessage: 'Checking POLICY.md' }],
            },
          ],
        },
      });
      expect(r.out).toMatch(/only after someone reviews it with \/hooks/);
      expect(read(dir, 'AGENTS.md')).toContain('Enforced by the policyascode PreToolUse hook in .codex/hooks.json');
      expect(read(dir, 'AGENTS.md')).toMatch(/<!-- policyascode:codex-hooks \{"hook":".*","createdHooks":true\} -->/);
      const again = await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(again.out).not.toMatch(/^wrote/m);
    } finally {
      cleanup(dir);
    }
  });

  it('keeps every other hook, key, order and indent, and updates only its own entry', async () => {
    const dir = golden();
    try {
      mkdirSync(join(dir, '.codex'));
      const text = `{\n\t"description": "mine",\n\t"hooks": {\n\t\t"SessionStart": [{ "hooks": [{ "type": "command", "command": "echo hi" }] }],\n\t\t"PreToolUse": [\n\t\t\t{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "python3 check.py" }] },\n\t\t\t{ "matcher": "*", "hooks": [{ "type": "command", "command": "npx -y --prefer-offline policyascode@0.1.0 hook codex || exit 2", "statusMessage": "mine", "timeout": 30 }] }\n\t\t]\n\t}\n}\n`;
      writeFileSync(join(dir, '.codex', 'hooks.json'), text);
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      const after = read(dir, '.codex/hooks.json');
      const s = JSON.parse(after);
      expect(s.description).toBe('mine');
      expect(s.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: 'echo hi' }] }]);
      expect(s.hooks.PreToolUse[0]).toEqual({ matcher: 'Bash', hooks: [{ type: 'command', command: 'python3 check.py' }] });
      // The old version's entry is updated in place; fields a person changed stay.
      expect(codexOurs(dir)).toEqual([{ type: 'command', command: `${NPX_CODEX} || exit 2`, statusMessage: 'mine', timeout: 30, commandWindows: `${NPX_CODEX}; if ($LASTEXITCODE -ne 0) { exit 2 }` }]);
      expect(after.startsWith('{\n\t"description": "mine",\n\t"hooks": {\n\t\t"SessionStart": [{ "hooks": [{ "type": "command", "command": "echo hi" }] }],\n\t\t"PreToolUse": [\n\t\t\t{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "python3 check.py" }] },')).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('uses the local copy from the git root when package.json lists policyascode', async () => {
    const dir = golden();
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: { policyascode: '^0.2.0' } }));
      const r = await cli(['build', '--cwd', dir, '--target', 'codex']);
      const local = 'node "$(git rev-parse --show-toplevel)/node_modules/policyascode/dist/cli.js" hook codex';
      expect(codexOurs(dir)[0]).toMatchObject({ command: `${local} || exit 2`, commandWindows: `${local}; if ($LASTEXITCODE -ne 0) { exit 2 }` });
      expect(r.out).toMatch(/not installed here/);
    } finally {
      cleanup(dir);
    }
  });

  it('--hook-fail-open drops the exit 2 and the Windows command', async () => {
    const dir = golden();
    try {
      const r = await cli(['build', '--cwd', dir, '--target', 'codex', '--hook-fail-open']);
      expect(codexOurs(dir)).toEqual([{ type: 'command', command: NPX_CODEX, timeout: 60, statusMessage: 'Checking POLICY.md' }]);
      expect(r.out).toMatch(/Codex runs the tool call unchecked/);
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(codexOurs(dir)[0]!.commandWindows).toBeDefined();
    } finally {
      cleanup(dir);
    }
  });

  it('removes its entry, and only its entry, when no rule needs the hook, and the hooks key it created', async () => {
    const dir = golden();
    try {
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: golden\n---\n\n# Only prose\n');
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(JSON.parse(read(dir, '.codex/hooks.json'))).toEqual({});
    } finally {
      cleanup(dir);
    }
    const dir2 = golden();
    try {
      mkdirSync(join(dir2, '.codex'));
      writeFileSync(join(dir2, '.codex', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] }] } }, null, 2));
      await cli(['build', '--cwd', dir2, '--target', 'codex']);
      expect(codexOurs(dir2)).toHaveLength(1);
      writeFileSync(join(dir2, 'POLICY.md'), '---\npolicy: golden\n---\n\n# Only prose\n');
      await cli(['build', '--cwd', dir2, '--target', 'codex']);
      expect(JSON.parse(read(dir2, '.codex/hooks.json'))).toEqual({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] }] } });
    } finally {
      cleanup(dir2);
    }
  });

  it('never takes over a hand-written hook, and refuses a file that is not valid JSON', async () => {
    const dir = golden();
    try {
      mkdirSync(join(dir, '.codex'));
      const mine = { type: 'command', command: 'node tools/my-policy.js hook codex' };
      writeFileSync(join(dir, '.codex', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [mine] }] } }));
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(codexGroups(dir)![0]).toEqual({ hooks: [mine] });
      expect(codexOurs(dir)).toHaveLength(2);
      writeFileSync(join(dir, '.codex', 'hooks.json'), '{ broken');
      const r = await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/\.codex\/hooks\.json is not valid JSON/);
    } finally {
      cleanup(dir);
    }
  });

  it('--hook-command codex=... sets its command, and later builds still recognize it', async () => {
    const dir = golden();
    try {
      const mine = 'node tools/pac.js hook codex';
      await cli(['build', '--cwd', dir, '--target', 'codex', '--hook-command', `codex=${mine}`, '--hook-command', 'node x.js hook claude-code']);
      expect(codexOurs(dir)).toEqual([{ type: 'command', command: `${mine} || exit 2`, commandWindows: `${mine}; if ($LASTEXITCODE -ne 0) { exit 2 }`, timeout: 60, statusMessage: 'Checking POLICY.md' }]);
      // Without the option, the recorded command is still this target's: it is replaced, not doubled.
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(codexOurs(dir).map((h) => h.command)).toEqual([`${NPX_CODEX} || exit 2`]);
    } finally {
      cleanup(dir);
    }
  });

  it('writes no hooks file when no rule needs the hook', async () => {
    const dir = golden();
    try {
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: golden\n---\n\n# Only prose\n');
      await cli(['build', '--cwd', dir, '--target', 'codex']);
      expect(existsSync(join(dir, '.codex', 'hooks.json'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });
});

const NPX_CURSOR = `npx -y --prefer-offline policyascode@${VERSION} hook cursor`;
const cursorHooks = (dir: string) => JSON.parse(read(dir, '.cursor/hooks.json'));
// The golden policy has shell, push and file.read rules and no MCP rule.
const EVENTS = ['beforeShellExecution', 'beforeReadFile'];
const MCP_POLICY = "---\npolicy: m\n---\n\n```rules\n- id: gh\n  match:\n    action: mcp.github.*\n  effect: deny\n```\n";

describe('cursor target: rules by default, hooks only with --cursor-hook', () => {
  it('writes no hooks file without --cursor-hook, lists every rule as advice, and says how to opt in', async () => {
    const dir = golden();
    try {
      const r = await cli(['build', '--cwd', dir, '--target', 'cursor']);
      expect(r.code).toBe(0);
      expect(existsSync(join(dir, '.cursor', 'hooks.json'))).toBe(false);
      expect(r.out).toMatch(/build with --cursor-hook/);
      expect(r.out).toMatch(/^no-env-read\s+advice$/m);
      expect(read(dir, '.cursor/rules/policy.mdc')).not.toContain('Enforced by');
    } finally {
      cleanup(dir);
    }
  });

  it('leaves an existing hooks file alone without --cursor-hook, and says so', async () => {
    const dir = golden();
    try {
      await cli(['build', '--cwd', dir, '--target', 'cursor', '--cursor-hook']);
      const before = read(dir, '.cursor/hooks.json');
      const r = await cli(['build', '--cwd', dir, '--target', 'cursor']);
      expect(read(dir, '.cursor/hooks.json')).toBe(before);
      expect(r.out).toMatch(/holds policyascode hook entries from an earlier build/);
    } finally {
      cleanup(dir);
    }
  });
});

describe('cursor target with --cursor-hook: .cursor/hooks.json', () => {
  const build = (dir: string, ...extra: string[]) => cli(['build', '--cwd', dir, '--target', 'cursor', '--cursor-hook', ...extra]);

  it('creates the file with version 1 and an entry for each event the policy needs, with no failClosed, and says it is experimental and fails open', async () => {
    const dir = golden();
    try {
      const r = await build(dir);
      expect(r.code).toBe(0);
      const entry = { command: NPX_CURSOR, timeout: 60 };
      expect(cursorHooks(dir)).toEqual({ version: 1, hooks: Object.fromEntries(EVENTS.map((e) => [e, [entry]])) });
      expect(r.out).toMatch(/cursor \(experimental, --cursor-hook\)/);
      expect(r.out).toMatch(/Edits by Cursor's file edit tool are not checked/);
      expect(r.out).toMatch(/no "failClosed": if the hook cannot run, Cursor runs the call unchecked/);
      const again = await build(dir);
      expect(again.out).not.toMatch(/^wrote/m);
    } finally {
      cleanup(dir);
    }
  });

  it('registers beforeMCPExecution only for an MCP rule and beforeReadFile only for a file.read rule', async () => {
    const dir = golden();
    try {
      writeFileSync(join(dir, 'POLICY.md'), MCP_POLICY);
      await build(dir);
      expect(Object.keys(cursorHooks(dir).hooks)).toEqual(['beforeShellExecution', 'beforeMCPExecution']);
      // Back to the golden policy: the MCP entry goes, the read entry comes.
      cpSync(join(FIXTURES, 'golden-repo', 'POLICY.md'), join(dir, 'POLICY.md'));
      await build(dir);
      expect(Object.keys(cursorHooks(dir).hooks)).toEqual(['beforeShellExecution', 'beforeReadFile']);
    } finally {
      cleanup(dir);
    }
  });

  it('takes failClosed out of an entry an earlier build wrote with it', async () => {
    const dir = golden();
    try {
      mkdirSync(join(dir, '.cursor'), { recursive: true });
      writeFileSync(join(dir, '.cursor', 'hooks.json'), JSON.stringify({ version: 1, hooks: { beforeReadFile: [{ command: NPX_CURSOR, timeout: 60, failClosed: true }] } }, null, 2));
      await build(dir);
      expect(cursorHooks(dir).hooks.beforeReadFile).toEqual([{ command: NPX_CURSOR, timeout: 60 }]);
    } finally {
      cleanup(dir);
    }
  });

  it('keeps other hooks and events, adds version 1 when missing, and updates its own entries in place', async () => {
    const dir = golden();
    try {
      mkdirSync(join(dir, '.cursor'), { recursive: true });
      const audit = { command: './hooks/audit.sh' };
      writeFileSync(
        join(dir, '.cursor', 'hooks.json'),
        JSON.stringify({ hooks: { afterFileEdit: [{ command: './format.sh' }], beforeShellExecution: [audit, { command: 'npx -y --prefer-offline policyascode@0.1.0 hook cursor', matcher: 'git', timeout: 5 }, { command: 'policyascode hook cursor' }], beforeMCPExecution: [{ command: 'policyascode hook cursor' }, audit] } }, null, 2),
      );
      await build(dir);
      const s = cursorHooks(dir);
      expect(s.version).toBe(1);
      expect(s.hooks.afterFileEdit).toEqual([{ command: './format.sh' }]);
      // The first of its entries stays, updated, keeping the timeout a person set; the duplicate goes.
      expect(s.hooks.beforeShellExecution).toEqual([audit, { command: NPX_CURSOR, timeout: 5 }]);
      // No MCP rule: its entry goes, a person's stays.
      expect(s.hooks.beforeMCPExecution).toEqual([audit]);
      expect(s.hooks.beforeReadFile).toEqual([{ command: NPX_CURSOR, timeout: 60 }]);
    } finally {
      cleanup(dir);
    }
  });

  it('uses the local copy by a path from the project root', async () => {
    const dir = golden();
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: { '@policyascode/cli': '^0.2.0' } }));
      await build(dir);
      expect(cursorHooks(dir).hooks.beforeReadFile).toEqual([{ command: 'node ./node_modules/@policyascode/cli/dist/cli.js hook cursor', timeout: 60 }]);
    } finally {
      cleanup(dir);
    }
  });

  it('--hook-command cursor=... sets its command', async () => {
    const dir = golden();
    try {
      await build(dir, '--hook-command', 'cursor=node tools/pac.js hook cursor');
      expect(cursorHooks(dir).hooks.beforeShellExecution).toEqual([{ command: 'node tools/pac.js hook cursor', timeout: 60 }]);
      await build(dir);
      expect(cursorHooks(dir).hooks.beforeShellExecution).toEqual([{ command: NPX_CURSOR, timeout: 60 }]);
    } finally {
      cleanup(dir);
    }
  });

  it('removes its entries, and only those, when no rule needs the hook', async () => {
    const dir = golden();
    try {
      await build(dir);
      const s = cursorHooks(dir);
      s.hooks.beforeShellExecution.unshift({ command: './mine.sh' });
      writeFileSync(join(dir, '.cursor', 'hooks.json'), JSON.stringify(s, null, 2));
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: golden\n---\n\n# Only prose\n');
      await build(dir);
      expect(cursorHooks(dir)).toEqual({ version: 1, hooks: { beforeShellExecution: [{ command: './mine.sh' }] } });
    } finally {
      cleanup(dir);
    }
  });

  it('enforces shell, git push, file read and MCP rules, and leaves file writes as advice', async () => {
    const dir = golden();
    try {
      const r = await cli(['build', '--cwd', dir, '--cursor-hook']);
      const row = (id: string) => r.out.split('\n').find((l) => l.startsWith(id + ' '));
      expect(row('no-force-push-main')).toMatch(/enforced\s+enforced\s+enforced\s+advice\s+advice$/);
      expect(row('no-lockfile-edit')).toMatch(/enforced\s+enforced\s+advice\s+advice\s+advice$/);
      expect(row('deploy-prod')).toMatch(/advice\s+advice\s+advice\s+advice\s+advice$/);
    } finally {
      cleanup(dir);
    }
  });
});

describe('review fixes', () => {
  it('beforeReadFile replies carry only permission and user_message', () => {
    const dir = repo();
    try {
      const out = decideCursor(readFile(join(dir, '.env'), dir));
      expect(Object.keys(out!).sort()).toEqual(['permission', 'user_message']);
      expect(Object.keys(decideCursor(shell('git push -f origin main', dir))!).sort()).toEqual(['agent_message', 'permission', 'user_message']);
    } finally {
      cleanup(dir);
    }
  });

  it('the claude-code hook run by Cursor leaves shell commands to the cursor hook when .cursor/hooks.json runs it', () => {
    const dir = repo();
    try {
      const input = { hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command: 'npm publish', working_directory: dir }, cwd: dir, workspace_roots: [dir] };
      // Without the cursor hook: an ask becomes a deny, since preToolUse cannot ask.
      expect(JSON.parse(runHook(JSON.stringify(input))).permission).toBe('deny');
      mkdirSync(join(dir, '.cursor'));
      writeFileSync(join(dir, '.cursor', 'hooks.json'), JSON.stringify({ version: 1, hooks: { beforeShellExecution: [{ command: 'policyascode hook cursor' }] } }));
      expect(runHook(JSON.stringify(input))).toBe('');
      expect(runHook(JSON.stringify({ ...input, tool_input: { command: 'git push -f origin main', working_directory: dir } }))).toBe('');
      // Recognized as Cursor input by the tool name alone, too.
      expect(runHook(JSON.stringify({ tool_name: 'Shell', tool_input: { command: 'npm publish' }, cwd: dir, workspace_roots: [dir] }))).toBe('');
    } finally {
      cleanup(dir);
    }
  });

  it('codex checks a patch run as a shell command with apply_patch', () => {
    const dir = repo();
    try {
      const cmd = "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: generated/x.ts\n+x\n*** End Patch\nEOF";
      expect(codexDecision(codexBash(cmd, dir))?.permissionDecision).toBe('deny');
      expect(decideCodex(codexBash("apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: src/ok.ts\n+x\n*** End Patch\nEOF", dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('reads hook input that starts with a UTF-8 byte order mark', () => {
    const dir = repo();
    try {
      const out = runCodexHook('\uFEFF' + JSON.stringify(codexBash('git push --force origin main', dir)));
      expect(JSON.parse(out).hookSpecificOutput.permissionDecisionReason).toContain('no-force-push-main');
    } finally {
      cleanup(dir);
    }
  });
});
