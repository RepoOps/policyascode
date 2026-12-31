import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { managedDroidCommand, managedPathProblem } from '../src/commands/managed.js';
import { cli, read, tempDir } from './helpers.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const POLICY = `---
policy: "t"
spec: "0.2"
default:
  effect: auto_approve
---

# t

## Git

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
\`\`\`
`;

const repo = () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), POLICY);
  return dir;
};

describe('build --managed for Factory Droid', () => {
  it('writes the org settings shape for each platform and shows it first', async () => {
    const dir = repo();
    const r = await cli(['build', '--managed', '--cwd', dir]);
    expect(r.code).toBe(0);
    const win = JSON.parse(read(dir, '.policyascode/managed/droid/windows/settings.json'));
    const hook = win.hooks.PreToolUse[0];
    expect(hook.matcher).toBe('*');
    expect(hook.hooks[0]).toMatchObject({ type: 'command', onFailure: 'block', timeout: 60 });
    expect(hook.hooks[0].command).toMatch(/^C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe -NoProfile -NonInteractive -Command "[^"]*hook droid --managed[^"]*"$/);
    expect(win.permissionRules.version).toBe(1);
    expect(win.permissionRules.rules[0].decision).toBe('block');
    expect(win.allowManagedHooksOnly).toBeUndefined();
    expect(win.mcpPolicy).toBeUndefined();
    const mac = JSON.parse(read(dir, '.policyascode/managed/droid/macos-linux/settings.json'));
    expect(mac.hooks.PreToolUse[0].hooks[0].command).toMatch(/^\/usr\/bin\/env -u NODE_OPTIONS .* hook droid --managed \|\| exit 2$/);
    const out = r.out;
    expect(out.indexOf('"PreToolUse"')).toBeGreaterThan(-1);
    expect(out.indexOf('"PreToolUse"', out.indexOf('droid/windows'))).toBeLessThan(out.lastIndexOf('droid/windows/settings.json'));
    expect(out).toContain('takes no org settings from the Factory console');
  });

  it('adds the choices an administrator asks for, and refuses a bad level', async () => {
    const dir = repo();
    const r = await cli(['build', '--managed', '--droid-managed-hooks-only', '--droid-max-autonomy', 'medium', '--droid-mcp-allow', 'mcp.promptreports.ai', '--droid-mcp-allow', '*.example.com', '--cwd', dir]);
    expect(r.code).toBe(0);
    const win = JSON.parse(read(dir, '.policyascode/managed/droid/windows/settings.json'));
    expect(win).toMatchObject({ allowManagedHooksOnly: true, maxAutonomyLevel: 'medium', mcpPolicy: { enabled: true, allowlist: ['mcp.promptreports.ai', '*.example.com'] } });
    expect((await cli(['build', '--managed', '--droid-max-autonomy', 'all', '--cwd', dir])).code).toBe(1);
    expect((await cli(['build', '--droid-max-autonomy', 'low', '--cwd', dir])).code).toBe(1);
  });

  it('refuses a Windows path cmd.exe would expand', () => {
    expect(managedPathProblem('--managed-dir-windows', 'C:\\%X%\\p', true)).toContain('percent');
  });

  it.runIf(process.platform === 'win32')('the Windows command blocks when node cannot start', () => {
    const command = managedDroidCommand({ dir: 'C:\\nowhere', node: 'C:\\nowhere\\node.exe' }, true);
    const r = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { input: '{}', windowsVerbatimArguments: true, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(2);
  });
});
