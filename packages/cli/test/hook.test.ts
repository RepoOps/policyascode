import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { actionsFor, decide, policyPath, runHook, type HookInput } from '../src/hook/claude-code.js';
import { hookChecks } from '../src/hook/actions.js';
import { gitPush, simpleCommands, stripWrappers } from '../src/hook/shell.js';
import { cleanup, tempDir } from './helpers.js';

const BIN = join(import.meta.dirname, '..', 'dist', 'cli.js');

const POLICY = `---
policy: hook-test
default:
  effect: require_approval
  approvers: [group:eng]
---

# Hook test

## Git

Never force push to main. Work on a branch.

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
\`\`\`

## Shell

\`\`\`rules
- id: tests-ok
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: ask-rm
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`

## Files

Secrets stay out of agent context.

\`\`\`rules
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: workflows
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-etc
  match:
    action: file.write
    when: "args.path.startsWith('/etc/')"
  effect: deny
\`\`\`

## Network and tools

\`\`\`rules
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com'"
  effect: deny
- id: github-writes
  match:
    action: mcp.github.*
    when: "args.tool.startsWith('create_')"
  effect: require_approval
  approvers: [group:eng]
- id: deploy-prod
  match:
    action: code.deploy.*
    when: "env.stage == 'production'"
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

const bash = (command: string, cwd: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd });
const tool = (tool_name: string, tool_input: Record<string, unknown>, cwd: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd });

describe('shell reading', () => {
  it('splits a command line at operators outside quotes', () => {
    const cmds = simpleCommands('cd pkg && npm publish; echo "a && b" | tee out.txt || true');
    expect(cmds.map((c) => c.words.join(' '))).toEqual(['cd pkg', 'npm publish', 'echo a && b', 'tee out.txt', 'true']);
  });

  it('reads commands inside $( ), backticks, subshells and sh -c', () => {
    const words = (s: string) => simpleCommands(s).map((c) => c.words.join(' '));
    expect(words('echo $(npm publish)')).toContain('npm publish');
    expect(words('echo "$(rm -rf x)"')).toContain('rm -rf x');
    expect(words('echo `npm publish`')).toContain('npm publish');
    expect(words('(cd a; npm publish)')).toContain('npm publish');
    expect(words("bash -c 'npm publish --tag next'")).toContain('npm publish --tag next');
    expect(words("sh -lc \"git push -f origin main\"")).toContain('git push -f origin main');
  });

  it('strips the wrappers Claude Code strips before matching', () => {
    expect(stripWrappers(['timeout', '30', 'npm', 'publish'])).toEqual(['npm', 'publish']);
    expect(stripWrappers(['timeout', '-k', '5', '30', 'npm', 'publish'])).toEqual(['npm', 'publish']);
    expect(stripWrappers(['nice', '-n', '10', 'nohup', 'git', 'push'])).toEqual(['git', 'push']);
    expect(stripWrappers(['xargs', 'rm', '-rf'])).toEqual(['rm', '-rf']);
    expect(stripWrappers(['xargs', '-n', '1', 'rm'])).toEqual(['rm']);
    expect(stripWrappers(['env', '-i', 'PATH=/usr/bin', 'git', 'push'])).toEqual(['git', 'push']);
    expect(stripWrappers(['sudo', '-u', 'root', 'exec', 'doas', 'time', '-p', 'npm', 'publish'])).toEqual(['npm', 'publish']);
    expect(stripWrappers(['npx', '-y', 'npm', 'publish'])).toEqual(['npm', 'publish']);
    expect(stripWrappers(['command', '-v', 'npm'])).toEqual(['command', '-v', 'npm']);
    expect(stripWrappers(['time'])).toEqual(['time']);
  });

  it('drops leading assignments and keeps quoted words whole', () => {
    expect(simpleCommands('NPM_TOKEN=x npm publish')[0]!.words).toEqual(['npm', 'publish']);
    expect(simpleCommands(`git commit -m "npm publish later"`)[0]!.words).toEqual(['git', 'commit', '-m', 'npm publish later']);
    expect(simpleCommands(`echo 'it''s'`)[0]!.words).toEqual(['echo', 'its']);
  });

  it('finds output redirections and skips fd duplication', () => {
    expect(simpleCommands('echo x > out.txt 2>&1')[0]!.writes).toEqual(['out.txt']);
    expect(simpleCommands('echo x >>log/a.log')[0]!.writes).toEqual(['log/a.log']);
    expect(simpleCommands('echo x >&2')[0]!.writes).toEqual([]);
    expect(simpleCommands('cmd > /dev/null 2>&1')[0]!.writes).toEqual([]);
    expect(simpleCommands('echo ">" not.txt')[0]!.writes).toEqual([]);
  });
});

describe('git push reading', () => {
  const p = (s: string) => gitPush(simpleCommands(s)[0]!.core);
  const b = (s: string) => p(s)!.targets;
  it('reads force flags in every form', () => {
    expect(p('git push --force origin main')).toEqual({ force: true, remote: 'origin', targets: [{ branch: 'main', force: true }] });
    expect(p('git push -f origin main')!.force).toBe(true);
    expect(p('git push -uf origin main')!.force).toBe(true);
    expect(p('git push --force-with-lease origin main')!.force).toBe(true);
    expect(p('git push --force-with-lease=main:abc origin main')!.force).toBe(true);
    expect(p('git push origin main --force')!.force).toBe(true);
    expect(p('git push origin main')!.force).toBe(false);
    expect(p('git push -u origin feature')!.force).toBe(false);
  });

  it('reads refspecs: +ref, src:dst, refs/heads/, several refs', () => {
    expect(b('git push origin +main')).toEqual([{ branch: 'main', force: true }]);
    expect(b('git push origin HEAD:main')).toEqual([{ branch: 'main', force: false }]);
    expect(b('git push origin +HEAD:refs/heads/main')).toEqual([{ branch: 'main', force: true }]);
    expect(b('git push origin a b').map((t) => t.branch)).toEqual(['a', 'b']);
    expect(p('git push')).toEqual({ force: false, targets: [{ force: false, current: true }] });
    expect(b('git push -f origin @')).toEqual([{ force: true, current: true }]);
    expect(b('git push -f origin @:main')).toEqual([{ branch: 'main', force: true }]);
    expect(b("git push -f origin $'main'")).toEqual([{ branch: 'main', force: true }]);
    expect(b('git push -f origin {main,x}').map((t) => t.branch)).toEqual(['main', 'x']);
    expect(b('git push --repo=origin -f main')).toEqual([{ branch: 'main', force: true }]);
    expect(p('git push --tags -f')!.targets).toEqual([]);
  });

  it('skips git global options and ignores other commands', () => {
    expect(p('git -C repo -c push.default=current push -f origin main')!.force).toBe(true);
    expect(p('git --no-pager push --force origin main')!.force).toBe(true);
    expect(p('git pull --force')).toBeUndefined();
    expect(p('echo git push --force')).toBeUndefined();
    expect(p('/usr/bin/git push -f origin main')!.force).toBe(true);
    expect(p('git -c alias.p=push p -f origin main')!.force).toBe(true);
    expect(p('git -C ../other push -f')!.dir).toBe('../other');
  });

  it('marks a branch it cannot know as uncertain', () => {
    for (const cmd of ['git push --all --force origin', 'git push --mirror origin', "git push -f origin 'refs/heads/*:refs/heads/*'", 'git push -f origin $B']) {
      expect(b(cmd).some((t) => t.uncertain), cmd).toBe(true);
    }
    expect(b('B=main; git push -f origin $B'.split('; ')[1]!)).toEqual([{ force: true, uncertain: true }]);
  });
});

describe('tool call to actions', () => {
  it('maps Bash to shell.command.run for the whole line and each part, plus code.branch.push', () => {
    const acts = actionsFor(bash('cd x && git push -f origin main', '/repo'));
    expect(acts).toContainEqual(expect.objectContaining({ action: 'shell.command.run', args: { command: 'cd x && git push -f origin main' } }));
    expect(acts).toContainEqual(expect.objectContaining({ action: 'shell.command.run', args: { command: 'git push -f origin main' } }));
    expect(acts).toContainEqual(expect.objectContaining({ action: 'code.branch.push', args: { force: true, branch: 'main', remote: 'origin' } }));
  });

  it('uses the current branch when a push names no refspec', () => {
    const acts = actionsFor(bash('git push --force', '/repo'), { currentBranch: () => 'main' });
    expect(acts).toContainEqual(expect.objectContaining({ action: 'code.branch.push', args: { force: true, branch: 'main' } }));
    const head = actionsFor(bash('git push -f origin HEAD', '/repo'), { currentBranch: () => 'feature' });
    expect(head).toContainEqual(expect.objectContaining({ action: 'code.branch.push', args: { force: true, branch: 'feature', remote: 'origin' } }));
    // A cd earlier in the line moves where HEAD is read.
    const seen: string[] = [];
    actionsFor(bash('cd ../other && git push -f', '/repo/a'), { currentBranch: (d) => (seen.push(d), undefined) });
    expect(seen).toEqual(['/repo/other']);
    const unknown = actionsFor(bash('git push -f', '/repo'), { currentBranch: () => undefined });
    expect(unknown).toContainEqual(expect.objectContaining({ action: 'code.branch.push', uncertainBranch: true }));
  });

  it('maps file tools to file.read and file.write with absolute paths', () => {
    expect(actionsFor(tool('Write', { file_path: '/repo/a.txt', content: '' }, '/repo'))).toEqual([{ action: 'file.write', args: {}, file: '/repo/a.txt' }]);
    expect(actionsFor(tool('Edit', { file_path: 'src/a.ts' }, '/repo'))[0]!.file).toBe('/repo/src/a.ts');
    expect(actionsFor(tool('MultiEdit', { file_path: '/repo/b.ts', edits: [] }, '/repo'))[0]!.action).toBe('file.write');
    expect(actionsFor(tool('NotebookEdit', { notebook_path: '/repo/n.ipynb' }, '/repo'))[0]!.file).toBe('/repo/n.ipynb');
    expect(actionsFor(tool('Read', { file_path: '/repo/.env' }, '/repo'))[0]!.action).toBe('file.read');
    expect(actionsFor(tool('Grep', { pattern: 'x', path: 'config' }, '/repo'))[0]!.file).toBe('/repo/config');
    expect(actionsFor(tool('Glob', { pattern: '**/*.ts' }, '/repo'))[0]!.file).toBe('/repo');
  });

  it('maps Bash output redirections to file.write', () => {
    const acts = actionsFor(bash('echo x > .github/workflows/ci.yml', '/repo'));
    expect(acts).toContainEqual(expect.objectContaining({ action: 'file.write', file: '/repo/.github/workflows/ci.yml' }));
  });

  it('maps WebFetch, WebSearch and MCP tools', () => {
    expect(actionsFor(tool('WebFetch', { url: 'https://pastebin.com/x', prompt: 'p' }, '/r'))).toEqual([{ action: 'web.fetch', args: { url: 'https://pastebin.com/x', host: 'pastebin.com' } }]);
    expect(actionsFor(tool('WebSearch', { query: 'q' }, '/r'))).toEqual([{ action: 'web.search', args: { query: 'q' } }]);
    const m = actionsFor(tool('mcp__github__create_issue', { title: 't' }, '/r'));
    expect(m).toEqual([{ action: 'mcp.github.create_issue', args: { server: 'github', tool: 'create_issue', input: { title: 't' } } }]);
    expect(actionsFor(tool('mcp__plugin_x.y__do', {}, '/r'))[0]!.action).toBe('mcp.plugin_x_y.do');
  });

  it('maps nothing for tools with no action', () => {
    expect(actionsFor(tool('TodoWrite', { todos: [] }, '/r'))).toEqual([]);
    expect(actionsFor(tool('Agent', { prompt: 'x' }, '/r'))).toEqual([]);
    expect(actionsFor(tool('Bash', {}, '/r'))).toEqual([]);
  });
});

describe('paths', () => {
  it('makes paths relative to the policy root with forward slashes', () => {
    expect(policyPath('/repo/src/a.ts', '/repo')).toBe('src/a.ts');
    expect(policyPath('/repo', '/repo')).toBe('.');
  });
  it('keeps a path outside the root absolute', () => {
    expect(policyPath('/etc/hosts', '/repo')).toBe('/etc/hosts');
    expect(policyPath('/repo-other/a', '/repo')).toBe('/repo-other/a');
  });
  it('handles Windows paths, drive letter case and other drives', () => {
    expect(policyPath('C:\\Projects\\app\\.github\\workflows\\ci.yml', 'c:\\Projects\\app')).toBe('.github/workflows/ci.yml');
    expect(policyPath('D:\\other\\x.txt', 'C:\\Projects\\app')).toBe('D:/other/x.txt');
    expect(policyPath('C:\\Projects\\app2\\x', 'C:\\Projects\\app')).toBe('C:/Projects/app2/x');
    const acts = actionsFor(tool('Edit', { file_path: 'src\\a.ts' }, 'C:\\Projects\\app'));
    expect(policyPath(acts[0]!.file!, 'C:\\Projects\\app')).toBe('src/a.ts');
  });
});

describe('hookChecks', () => {
  const r = (action: string, when?: string, effect: 'deny' | 'require_approval' | 'auto_approve' = 'deny') => hookChecks({ effect, match: { action, ...(when ? { when } : {}) } });
  it('covers the actions the hook sends with the fields it fills in', () => {
    expect(r('shell.command.run', "args.command.contains('x')")).toBe(true);
    expect(r('code.branch.push', "args.force && args.branch == 'main'")).toBe(true);
    expect(r('file.*')).toBe(true);
    expect(r('*')).toBe(true);
    expect(r('web.fetch', "args.host == 'a'")).toBe(true);
    expect(r('mcp.github.*')).toBe(true);
    expect(r('mcp.github.create_issue', "args.input.title == 'x'")).toBe(true);
  });
  it('leaves out rules the hook cannot decide', () => {
    expect(r('code.deploy.*')).toBe(false);
    expect(r('shell.command.run', "env.stage == 'prod'")).toBe(false);
    expect(r('code.branch.push', "args.workspace == 'x'")).toBe(false);
    expect(r('shell.command.run', undefined, 'auto_approve')).toBe(false);
    expect(r('mcp.github')).toBe(false);
  });
});

describe('decide', () => {
  it('denies a force push to main in every form, naming the rule and the reason', () => {
    const dir = repo();
    try {
      for (const cmd of ['git push --force origin main', 'git push -f', 'git push origin +main', 'cd sub && git push --force-with-lease origin HEAD:main', 'bash -c "git push -f origin main"']) {
        const out = decide(bash(cmd, dir));
        expect(out?.hookSpecificOutput.permissionDecision, cmd).toBe('deny');
        expect(out!.hookSpecificOutput.permissionDecisionReason).toContain('no-force-push-main');
        expect(out!.hookSpecificOutput.permissionDecisionReason).toContain('Never force push to main');
      }
      expect(decide(bash('git push origin feature', dir))).toBeUndefined();
      expect(decide(bash('git push -f origin feature', dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('denies a command hidden behind && or an assignment, and leaves quoted text alone', () => {
    const dir = repo();
    try {
      expect(decide(bash('cd packages/cli && npm publish', dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(bash('NPM_TOKEN=x npm publish', dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(bash('timeout 60 npm publish', dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(bash('nohup git push -f origin main', dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(bash('git commit -m "npm publish later"', dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('asks for require_approval with the approvers, and says nothing for auto_approve or the default', () => {
    const dir = repo();
    try {
      const out = decide(bash('rm -rf build', dir));
      expect(out?.hookSpecificOutput.permissionDecision).toBe('ask');
      expect(out!.hookSpecificOutput.permissionDecisionReason).toContain('ask-rm');
      expect(out!.hookSpecificOutput.permissionDecisionReason).toContain('role:maintainer');
      expect(decide(bash('npm test', dir))).toBeUndefined();
      // The policy default is require_approval; the hook leaves unmatched calls to Claude Code.
      expect(decide(bash('ls', dir))).toBeUndefined();
      expect(decide(tool('Read', { file_path: join(dir, 'README.md') }, dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('checks file paths relative to the repo root, and absolute outside it', () => {
    const dir = repo();
    try {
      expect(decide(tool('Read', { file_path: join(dir, 'config', '.env.local') }, dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(tool('Write', { file_path: join(dir, '.github', 'workflows', 'ci.yml'), content: '' }, dir))?.hookSpecificOutput.permissionDecision).toBe('ask');
      expect(decide(tool('Edit', { file_path: '.github/workflows/ci.yml' }, join(dir)))?.hookSpecificOutput.permissionDecision).toBe('ask');
      expect(decide(bash('echo x > .github/workflows/ci.yml', dir))?.hookSpecificOutput.permissionDecision).toBe('ask');
      if (process.platform !== 'win32') {
        expect(decide(tool('Write', { file_path: '/etc/hosts', content: '' }, dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      }
    } finally {
      cleanup(dir);
    }
  });

  it('finds POLICY.md from a subfolder and uses a folder file for files under it', () => {
    const dir = repo();
    try {
      mkdirSync(join(dir, 'services', 'pay'), { recursive: true });
      writeFileSync(
        join(dir, 'services', 'pay', 'POLICY.md'),
        "---\npolicy: pay\nextends: ../../POLICY.md\n---\n\n```rules\n- id: pay-config\n  match:\n    action: file.write\n    when: \"args.path == 'services/pay/config.yml'\"\n  effect: deny\n```\n",
      );
      const sub = join(dir, 'services', 'pay');
      expect(decide(bash('npm publish', sub))?.hookSpecificOutput.permissionDecision).toBe('deny');
      const out = decide(tool('Write', { file_path: join(sub, 'config.yml'), content: '' }, dir));
      expect(out?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(out!.hookSpecificOutput.permissionDecisionReason).toContain('pay-config');
    } finally {
      cleanup(dir);
    }
  });

  it('checks web and MCP calls', () => {
    const dir = repo();
    try {
      expect(decide(tool('WebFetch', { url: 'https://pastebin.com/raw/1', prompt: 'x' }, dir))?.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(decide(tool('WebFetch', { url: 'https://example.com', prompt: 'x' }, dir))).toBeUndefined();
      expect(decide(tool('mcp__github__create_issue', { title: 'x' }, dir))?.hookSpecificOutput.permissionDecision).toBe('ask');
      expect(decide(tool('mcp__github__get_issue', { n: 1 }, dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('asks on every call when POLICY.md is broken or missing', () => {
    const dir = repo('---\npolicy: x\n---\n\n```rules\n- id: a\n  match: { action: shell.command.run, when: "args.command ==" }\n  effect: deny\n```\n');
    try {
      const out = decide(bash('ls', dir));
      expect(out?.hookSpecificOutput.permissionDecision).toBe('ask');
      expect(out!.hookSpecificOutput.permissionDecisionReason).toMatch(/has errors/);
    } finally {
      cleanup(dir);
    }
    const empty = tempDir();
    try {
      mkdirSync(join(empty, '.git'));
      expect(decide(bash('ls', empty))?.hookSpecificOutput.permissionDecisionReason).toMatch(/no POLICY.md found/);
    } finally {
      cleanup(empty);
    }
  });

  it('ignores other hook events and asks on input that is not JSON', () => {
    expect(decide({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm publish' } })).toBeUndefined();
    expect(JSON.parse(runHook('not json')).hookSpecificOutput.permissionDecision).toBe('ask');
  });
});

describe('hook command, end to end with the built binary', () => {
  const run = (input: unknown, cwd: string) => spawnSync(process.execPath, [BIN, 'hook', 'claude-code'], { cwd, input: JSON.stringify(input), encoding: 'utf8', timeout: 60000 });

  it('prints a deny decision as JSON and exits 0', () => {
    const dir = repo();
    try {
      const r = run(bash('git push --force origin main', dir), dir);
      expect(r.status, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining('no-force-push-main'),
        },
      });
    } finally {
      cleanup(dir);
    }
  });

  it('prints ask for require_approval and nothing for an allowed call', () => {
    const dir = repo();
    try {
      const ask = run(tool('Edit', { file_path: join(dir, '.github', 'workflows', 'x.yml') }, dir), dir);
      expect(JSON.parse(ask.stdout).hookSpecificOutput.permissionDecision).toBe('ask');
      const quiet = run(bash('npm test', dir), dir);
      expect(quiet.status).toBe(0);
      expect(quiet.stdout).toBe('');
    } finally {
      cleanup(dir);
    }
  });

  it('never prints allow', () => {
    const dir = repo();
    try {
      for (const input of [bash('npm test', dir), bash('ls -la', dir), tool('Read', { file_path: join(dir, 'a') }, dir), tool('WebSearch', { query: 'x' }, dir)]) {
        expect(run(input, dir).stdout).not.toContain('allow');
      }
    } finally {
      cleanup(dir);
    }
  });

  it('rejects an unknown hook name', () => {
    const r = spawnSync(process.execPath, [BIN, 'hook', 'copilot'], { input: '{}', encoding: 'utf8' });
    expect(r.status).toBe(1);
  });
});

describe('a rule names the command, however it is called', () => {
  const RULES = [
    '---', 'policy: calls', 'spec: "0.2"', 'default:', '  effect: auto_approve', '---', '', '```rules',
    '- id: infra-changes',
    '  match:',
    '    action: shell.command.run',
    "    when: \"args.command.startsWith('terraform apply') || args.command.startsWith('kubectl delete') || args.command.startsWith('aws iam ') || args.command.startsWith('vercel deploy --prod') || args.command.startsWith('twine upload') || args.command.startsWith('cargo publish') || args.command.startsWith('docker push')\"",
    '  effect: require_approval',
    '  approvers: [role:approver]',
    '```', '',
  ].join('\n');

  const asks = (cmd: string, dir: string) => {
    const out = decide(bash(cmd, dir)) as { permissionDecision?: string } | undefined;
    return JSON.stringify(out ?? '').includes('"ask"') || out?.permissionDecision === 'ask';
  };

  it('asks for the plain form and for a program called by its path, a wrapper or a shell', () => {
    const dir = repo(RULES);
    try {
      for (const cmd of [
        'terraform apply',
        '/usr/local/bin/terraform apply',
        '"C:\\Program Files\\Terraform\\terraform.exe" apply',
        'sudo /usr/bin/terraform apply',
        'env -i /usr/bin/terraform apply',
        'FOO=1 /usr/local/bin/terraform apply',
        'cd infra && /usr/local/bin/terraform apply',
        "bash -c '/usr/local/bin/terraform apply'",
      ]) expect(asks(cmd, dir), cmd).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('asks when options come between the program and the subcommand', () => {
    const dir = repo(RULES);
    try {
      for (const cmd of [
        'terraform -chdir=infra apply',
        'kubectl -n prod delete pod web',
        'kubectl --namespace prod --context prod-eu delete pod web',
        'kubectl --context=prod-eu delete pod web',
        '/usr/local/bin/kubectl -n prod delete pod web',
        'aws --profile prod iam delete-user --user-name x',
        'aws --profile prod --region eu-west-1 iam create-user --user-name x',
        'vercel --scope acme deploy --prod',
        'vercel --token abc -S acme deploy --prod',
        'docker -H ssh://prod push img',
        'cargo +nightly publish',
        'python -m twine upload dist/*',
        'python3 -m twine upload dist/*',
        'pipx run twine upload dist/*',
      ]) expect(asks(cmd, dir), cmd).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('does not ask for the read forms, with or without options', () => {
    const dir = repo(RULES);
    try {
      for (const cmd of [
        'terraform plan',
        'terraform -chdir=infra plan',
        'kubectl -n prod get pods',
        'kubectl --context prod-eu get pods',
        'aws --profile prod s3 ls',
        'vercel --scope acme deploy',
        'docker -H ssh://prod ps',
        'python -m pytest',
        'cargo +nightly build',
        // The value of an option is not a subcommand: nothing here names delete after the options.
        'kubectl -n delete get pods',
      ]) expect(asks(cmd, dir), cmd).toBe(false);
    } finally {
      cleanup(dir);
    }
  });
});
