import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHook } from '../src/hook/claude-code.js';
import { runCodexHook } from '../src/hook/codex.js';
import { runCursorHook } from '../src/hook/cursor.js';
import { explain } from '../src/explain.js';
import { policyJson } from '../src/targets/json/index.js';
import { loadPolicy } from '../src/merge/index.js';
import { FIXTURES, cleanup, cli, tempDir } from './helpers.js';

// A POLICY.md written for policyascode 0.2.0 uses the old action keys git.push and shell.exec.
// 0.3.0 sends code.branch.push and shell.command.run, and must decide such a file the same way.

const V020 = join(FIXTURES, 'v020');

type Decision = 'deny' | 'ask' | 'none';

/**
 * Claude Code PreToolUse inputs, each with the decision the 0.2.0 hook gave against
 * fixtures/v020/hook-policy/POLICY.md (recorded with the 0.2.0 CLI). {dir} is the repo folder.
 */
const CASES: Array<[string, Decision]> = [
  ['{"tool_name":"Bash","tool_input":{"command":"ls -la"}}', 'none'],
  ['{"tool_name":"Bash","tool_input":{"command":"git push -f origin main"}}', 'deny'],
  ['{"tool_name":"Bash","tool_input":{"command":"git push --force origin HEAD:main"}}', 'deny'],
  ['{"tool_name":"Bash","tool_input":{"command":"git push origin feature"}}', 'none'],
  ['{"tool_name":"Bash","tool_input":{"command":"rm -rf build"}}', 'ask'],
  ['{"tool_name":"Bash","tool_input":{"command":"cd x && rm -rf /"}}', 'ask'],
  ['{"tool_name":"Bash","tool_input":{"command":"npm publish"}}', 'deny'],
  ['{"tool_name":"Bash","tool_input":{"command":"timeout 5 npm publish --tag next"}}', 'deny'],
  ['{"tool_name":"Bash","tool_input":{"command":"echo hi > .env"}}', 'deny'],
  ['{"tool_name":"Bash","tool_input":{"command":"git reset --hard"}}', 'none'],
  ['{"tool_name":"PowerShell","tool_input":{"command":"Remove-Item -Recurse -Force build"}}', 'none'],
  ['{"tool_name":"Write","tool_input":{"file_path":"{dir}/.env","content":"x"}}', 'deny'],
  ['{"tool_name":"Write","tool_input":{"file_path":"{dir}/services/pay/.env.local","content":"x"}}', 'deny'],
  ['{"tool_name":"Edit","tool_input":{"file_path":"{dir}/README.md","old_string":"hi","new_string":"yo"}}', 'none'],
  ['{"tool_name":"Edit","tool_input":{"file_path":"{dir}/POLICY.md","old_string":"a","new_string":"b"}}', 'ask'],
  ['{"tool_name":"Write","tool_input":{"file_path":"{dir}/.claude/settings.json","content":"{}"}}', 'ask'],
  ['{"tool_name":"Read","tool_input":{"file_path":"{dir}/secrets/key.pem"}}', 'ask'],
  ['{"tool_name":"Read","tool_input":{"file_path":"{dir}/README.md"}}', 'none'],
  ['{"tool_name":"Grep","tool_input":{"pattern":"x","path":"{dir}/secrets"}}', 'none'],
  ['{"tool_name":"Glob","tool_input":{"pattern":"**/*","path":"{dir}"}}', 'ask'],
  ['{"tool_name":"mcp__github__create_issue","tool_input":{"title":"x"}}', 'ask'],
  ['{"tool_name":"mcp__slack__post","tool_input":{"t":"x"}}', 'none'],
  ['{"tool_name":"WebFetch","tool_input":{"url":"https://evil.com/a","prompt":"x"}}', 'deny'],
  ['{"tool_name":"WebFetch","tool_input":{"url":"https://good.com/a","prompt":"x"}}', 'none'],
  ['{"tool_name":"Bash","tool_input":{"command":"sed -i s/a/b/ POLICY.md"}}', 'ask'],
  ['{"tool_name":"Bash","tool_input":{"command":"bash -c \'git push -f origin main\'"}}', 'deny'],
  ['{"tool_name":"Bash","tool_input":{"command":"cat secrets/key.pem"}}', 'ask'],
  ['{"tool_name":"Write","tool_input":{"file_path":"{dir}/policy.config.ts","content":"x"}}', 'none'],
  ['{"tool_name":"Write","tool_input":{"file_path":"{dir}/.codex/hooks.json","content":"{}"}}', 'none'],
  ['{"tool_name":"Write","tool_input":{"file_path":"{dir}/.cursor/hooks.json","content":"{}"}}', 'none'],
  ['{"tool_name":"NotebookEdit","tool_input":{"notebook_path":"{dir}/a.ipynb","new_source":"x"}}', 'none'],
  ['{"tool_name":"Bash","tool_input":{"command":"git commit -am x && git push origin main"}}', 'none'],
  ['not json', 'ask'],
  ['{}', 'none'],
];

/**
 * Where 0.3.0 decides differently on purpose: built-in protections added after 0.2.0. Each one
 * only asks a person where 0.2.0 said nothing; none loosens a 0.2.0 answer.
 */
const NEW_PROTECTIONS: Record<number, { decision: Decision; why: string }> = {
  27: { decision: 'ask', why: 'policy.config.ts can change what POLICY.md means, so the hook protects it like POLICY.md' },
  28: { decision: 'ask', why: '.codex/hooks.json runs the Codex hook (Codex support is new in 0.3.0), so the hook protects it' },
  29: { decision: 'ask', why: '.cursor/hooks.json runs the Cursor hook (Cursor support is new in 0.3.0), so the hook protects it' },
};

const decisionOf = (out: string): Decision => (out ? (JSON.parse(out).hookSpecificOutput.permissionDecision as Decision) : 'none');

let dir: string;
beforeAll(() => {
  dir = tempDir();
  cpSync(join(V020, 'hook-policy'), dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  mkdirSync(join(dir, 'services', 'pay'), { recursive: true });
  // A real repo with one commit on main, as the 0.2.0 run had: git reset --hard then changes no
  // protected file, and a push without a branch name goes to main.
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
});
afterAll(() => cleanup(dir));

describe('a 0.2.0 POLICY.md in the 0.3.0 Claude Code hook', () => {
  it.each(CASES.map((c, i) => [i, ...c] as const))('case %i decides as 0.2.0 did: %s', (i, input, was) => {
    const root = dir.replace(/\\/g, '/');
    const line = input === 'not json' || input === '{}' ? input : JSON.stringify({ hook_event_name: 'PreToolUse', ...JSON.parse(input.replaceAll('{dir}', root)), cwd: root });
    const expected = NEW_PROTECTIONS[i]?.decision ?? was;
    expect(decisionOf(runHook(line, { cwd: dir }))).toBe(expected);
  });

  it('names the new key in the reason, and the old-key rule that decided', () => {
    const line = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push -f origin main' }, cwd: dir });
    const reason = JSON.parse(runHook(line, { cwd: dir })).hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain('"no-force-push-main"');
  });
});

describe('a 0.2.0 POLICY.md in the Codex and Cursor hooks', () => {
  it('denies a force push and an npm publish through the old-key rules', () => {
    const codex = (command: string) => runCodexHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir }), { cwd: dir });
    expect(codex('git push -f origin main')).toContain('no-force-push-main');
    expect(codex('npm publish')).toContain('no-npm-publish');
    expect(codex('ls')).toBe('');
    const cursor = (command: string) => runCursorHook(JSON.stringify({ hook_event_name: 'beforeShellExecution', command, cwd: dir, sandbox: false, conversation_id: 'c', generation_id: 'g', cursor_version: '2.0', workspace_roots: [dir] }), { cwd: dir });
    expect(cursor('git push -f origin main')).toContain('no-force-push-main');
    expect(cursor('rm -rf build')).toContain('ask-rm');
    expect(cursor('ls')).not.toContain('deny');
  });
});

describe('explain and the json target on a 0.2.0 POLICY.md', () => {
  it('give the same answer for the old and the new key', () => {
    const policy = loadPolicy('POLICY.md', { cwd: dir });
    for (const [oldKey, newKey, args] of [
      ['git.push', 'code.branch.push', { force: true, branch: 'main' }],
      ['shell.exec', 'shell.command.run', { command: 'npm publish' }],
    ] as const) {
      const a = explain(policy, { action: oldKey, args });
      const b = explain(policy, { action: newKey, args });
      expect(a.verdict).toBe('deny');
      expect(b.verdict).toBe('deny');
      expect(a.rule_id).toBe(b.rule_id);
    }
    const j = policyJson(policy) as { rules: Array<{ id: string; match: { action: string } }>; action_aliases: Record<string, string> };
    expect(j.rules.find((r) => r.id === 'no-force-push-main')!.match.action).toBe('code.branch.push');
    expect(j.rules.find((r) => r.id === 'ask-rm')!.match.action).toBe('shell.command.run');
    expect(j.action_aliases).toEqual({ 'git.push': 'code.branch.push', 'shell.exec': 'shell.command.run' });
  });
});

/** Every POLICY.md under a folder, as paths relative to it. */
function policies(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n === 'POLICY.md') out.push(relative(root, p));
    }
  };
  walk(root);
  return out;
}

describe('the 0.2.0 examples, unchanged', () => {
  const examples = ['solo', 'startup-team', 'platform-team', 'regulated', 'support-agent'];

  it.each(examples)('%s: its tests blocks pass and validate warns once per old key', async (name) => {
    const d = tempDir();
    try {
      cpSync(join(V020, 'examples', name), d, { recursive: true });
      const t = await cli(['test', '--cwd', d]);
      expect(t.err).toBe('');
      expect(t.code).toBe(0);
      const v = await cli(['validate', '--cwd', d]);
      expect(v.code).toBe(0);
      // validate reads the org file at the top; a folder file is checked when it is loaded.
      const source = readFileSync(join(d, 'POLICY.md'), 'utf8');
      const oldKeys = (source.match(/action: (git\.push|shell\.exec)\b/g) ?? []).length;
      const warnings = v.err.split('\n').map((l) => l.trim()).filter((l) => l.includes('action/old-key'));
      expect(warnings).toHaveLength(oldKeys);
      for (const w of warnings) expect(w).toMatch(/POLICY\.md:\d+:\d+ action\/old-key (git\.push is the old name for code\.branch\.push|shell\.exec is the old name for shell\.command\.run).*\(warning\)$/);
    } finally {
      cleanup(d);
    }
  });

  it.each(examples)('%s: build writes the same Claude Code permissions as the renamed example', async (name) => {
    const a = tempDir();
    const b = tempDir();
    try {
      cpSync(join(V020, 'examples', name), a, { recursive: true });
      cpSync(join(V020, 'examples', name), b, { recursive: true });
      // The same files with the new keys.
      for (const f of policies(a)) {
        writeFileSync(join(b, f), readFileSync(join(a, f), 'utf8').replace(/action: git\.push\b/g, 'action: code.branch.push').replace(/action: shell\.exec\b/g, 'action: shell.command.run'));
      }
      const ra = await cli(['build', '--cwd', a, '--target', 'claude-code']);
      const rb = await cli(['build', '--cwd', b, '--target', 'claude-code']);
      expect(ra.code).toBe(0);
      expect(rb.code).toBe(0);
      if (/action: (git\.push|shell\.exec)\b/.test(readFileSync(join(a, 'POLICY.md'), 'utf8'))) expect(ra.err).toMatch(/POLICY\.md:\d+:\d+ action\/old-key .*\(warning\)/);
      expect(rb.err).not.toContain('action/old-key');
      const perms = (d: string) => (existsSync(join(d, '.claude', 'settings.json')) ? JSON.parse(readFileSync(join(d, '.claude', 'settings.json'), 'utf8')).permissions : undefined);
      expect(perms(a)).toEqual(perms(b));
    } finally {
      cleanup(a);
      cleanup(b);
    }
  });
});
