import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { starterPolicy } from '../src/commands/init.js';
import { learnCommand } from '../src/commands/learn.js';
import { commandLine, eachLine, projectFolder, scanLogs } from '../src/learn/logs.js';
import { commandPrefix, patternFor } from '../src/learn/suggest.js';
import { hasSecret, redact } from '../src/redact.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

const now = new Date().toISOString();

function claudeSession(root: string, calls: Array<{ tool: string; input: Record<string, unknown>; result?: Record<string, unknown>; cwd?: string }>): string {
  const lines: string[] = [JSON.stringify({ type: 'session-owner', sessionId: 's' })];
  calls.forEach((c, i) => {
    const id = `toolu_${i}`;
    const cwd = c.cwd ?? root;
    lines.push(JSON.stringify({ type: 'assistant', cwd, sessionId: 'sess-1', timestamp: now, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: c.tool, input: c.input }] } }));
    lines.push(JSON.stringify({ type: 'user', cwd, sessionId: 'sess-1', timestamp: now, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, ...(c.result ?? { permissionDecision: { decision: 'accept', source: 'config', reasonType: 'mode' } }) }));
  });
  return lines.join('\n') + '\n';
}

const REJECTED = { toolUseResult: 'User rejected tool use', permissionDecision: undefined };
const RULE_BLOCK = { permissionDecision: { decision: 'reject', source: 'config', reasonType: 'rule', ruleSource: 'projectSettings', reasonCode: 'rule:projectSettings' } };
const HOOK_BLOCK = { permissionDecision: { decision: 'reject', source: 'hook', reasonType: 'hook', reasonCode: 'hook:PreToolUse' } };
const CLASSIFIER_BLOCK = { permissionDecision: { decision: 'reject', source: 'config', reasonType: 'classifier', reasonCode: 'classifier:auto-mode' } };
const APPROVED = { permissionDecision: { decision: 'accept', source: 'user_temporary', grantScope: 'once' } };

function fakeMachine(): { root: string; home: string } {
  const root = tempDir();
  const home = tempDir();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const dir = join(home, '.claude', 'projects', projectFolder(root));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'sess-1.jsonl'),
    claudeSession(root, [
      { tool: 'Bash', input: { command: 'npm publish' }, result: REJECTED },
      { tool: 'Bash', input: { command: 'cd packages/cli && npm publish --tag next' }, result: REJECTED },
      { tool: 'Bash', input: { command: 'git push --force origin main' }, result: RULE_BLOCK },
      { tool: 'Bash', input: { command: 'node scripts/x.mjs' }, result: HOOK_BLOCK },
      { tool: 'Bash', input: { command: 'make deploy' }, result: CLASSIFIER_BLOCK },
      { tool: 'Bash', input: { command: 'for f in a b; do make $f; done' }, result: REJECTED },
      { tool: 'Bash', input: { command: 'rm -rf dist' } },
      { tool: 'Bash', input: { command: 'npm test' } },
      { tool: 'Bash', input: { command: 'gh pr merge 12 --squash' }, result: APPROVED },
      { tool: 'Write', input: { file_path: join(root, '.env'), content: 'X=1' } },
      { tool: 'Bash', input: { command: 'kubectl delete pod x' }, result: REJECTED, cwd: join(home, 'elsewhere') },
    ]),
  );
  // A line cut off mid-write is skipped.
  writeFileSync(join(dir, 'sess-2.jsonl'), '{"type":"assistant","cwd":');
  const codex = join(home, '.codex', 'sessions', '2026', '12', '10');
  mkdirSync(codex, { recursive: true });
  writeFileSync(
    join(codex, 'rollout-2026-12-10T10-00-00-abc.jsonl'),
    [
      JSON.stringify({ timestamp: now, type: 'session_meta', payload: { id: 'codex-1', cwd: root } }),
      JSON.stringify({ timestamp: now, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/bash', '-lc', 'terraform apply -auto-approve'], cwd: root, status: 'completed' } } }),
      JSON.stringify({ timestamp: now, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', changes: { [join(root, 'src', 'a.ts')]: { type: 'add' } } } } }),
    ].join('\n') + '\n',
  );
  return { root, home };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

describe('learn', () => {
  it('reads Claude Code and Codex sessions that ran in the repo, with what happened to each call', () => {
    const { root, home } = fakeMachine();
    try {
      const scan = scanLogs({ root, home, since: new Date(Date.now() - 86400000) });
      expect(scan.sessions).toEqual({ 'claude-code': 1, codex: 1 });
      expect(scan.calls).toBe(12);
      const pick = (a: string, k: string, v: unknown) => scan.actions.find((x) => x.action === a && x.args[k] === v);
      expect(pick('shell.command.run', 'command', 'npm publish')?.outcome).toBe('rejected');
      expect(pick('code.branch.push', 'branch', 'main')).toMatchObject({ outcome: 'blocked', by: 'rule', args: { force: true } });
      expect(pick('shell.command.run', 'command', 'node scripts/x.mjs')).toMatchObject({ outcome: 'blocked', by: 'hook' });
      expect(pick('shell.command.run', 'command', 'gh pr merge 12 --squash')?.outcome).toBe('approved');
      expect(pick('file.write', 'path', '.env')?.outcome).toBe('ran');
      expect(pick('shell.command.run', 'command', 'terraform apply -auto-approve')).toMatchObject({ agent: 'codex', outcome: 'ran' });
      // Calls that ran with no one asked are read only when they could be risky.
      expect(pick('file.write', 'path', 'src/a.ts')).toBeUndefined();
      expect(pick('shell.command.run', 'command', 'npm test')).toBeUndefined();
      expect(scan.actions.some((a) => String(a.args.command ?? '').startsWith('kubectl'))).toBe(false);
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('suggests rules with tests and prints them; nothing is written without --write', async () => {
    const { root, home } = fakeMachine();
    try {
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io })).toBe(0);
      const text = c.out.join('\n');
      expect(text).toContain('from the last 14 days that ran in');
      expect(text).toContain('read 1 claude-code session and 1 codex session: 12 tool calls');
      expect(text).toContain('Nothing is sent.');
      expect(text).toContain('- learn-deny-force-push: A Claude Code permission entry stopped a force push 1 time in 1 session; a rule here stops it for every agent.');
      expect(text).toContain('- learn-ask-npm-publish: A person said no to `npm publish` 2 times in 1 session (claude-code).');
      expect(text).toContain('- learn-ask-rm-rf: No rule covers `rm -rf`, which agents did 1 time');
      expect(text).toContain('- learn-ask-env:');
      expect(text).toContain('- learn-ask-terraform-apply:');
      expect(text).toContain(`when: "args.command == 'npm publish' || args.command.startsWith('npm publish ')"`);
      expect(text).toContain('- action: shell.command.run\n  args: {"command":"npm publish"}\n  expect: require_approval');
      expect(text).not.toContain('npm test');
      // Hook and classifier blocks make no rule; loop keywords are not commands.
      expect(text).not.toContain('node scripts');
      expect(text).not.toContain('make deploy');
      expect(text).not.toContain('learn-ask-for');
      expect(text).toContain('- learn-ask-make: A person said no to `make` 1 time');
      expect(text).not.toContain('gh pr merge');
      expect(text).toContain('policyascode learn --write');
      expect(() => read(root, 'POLICY.md')).toThrow();
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('leaves out what POLICY.md already decides, and --write adds a section whose tests pass', async () => {
    const { root, home } = fakeMachine();
    try {
      writeFileSync(join(root, 'POLICY.md'), starterPolicy('repo', [], []));
      const before = read(root, 'POLICY.md');
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io, write: true })).toBe(0);
      const text = c.out.join('\n');
      // The starter already denies a force push to main and asks before rm -rf.
      expect(text).not.toContain('learn-deny-force-push');
      expect(text).not.toContain('learn-ask-rm-rf');
      expect(text).toContain('added 4 rules to POLICY.md');
      const after = read(root, 'POLICY.md');
      expect(after.startsWith(before.trimEnd())).toBe(true);
      expect(after).toContain('## Suggested by policyascode learn');
      const t = await cli(['test', '--cwd', root]);
      expect(t.code).toBe(0);
      expect(t.out).toMatch(/\d+ passed, 0 failed/);

      const again = io();
      expect(await learnCommand({ cwd: root, home, io: again.io, write: true })).toBe(0);
      expect(again.out.join('\n')).toContain('No suggestions: POLICY.md already decides everything');
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('--write needs a POLICY.md, and --days must be a number', async () => {
    const { root, home } = fakeMachine();
    try {
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io, write: true })).toBe(1);
      expect(c.err.join('\n')).toContain('run "policyascode init" first');
      const d = await cli(['learn', '--cwd', root, '--days', 'soon']);
      expect(d.code).toBe(1);
      expect(d.err).toContain('--days must be a number');
      const w = await cli(['build', '--write']);
      expect(w.code).toBe(1);
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('turns actions into rule matches', () => {
    expect(commandPrefix('git push origin x')).toBe('git push');
    expect(commandPrefix('make build')).toBe('make');
    expect(commandPrefix('npm -w x test')).toBe('npm');
    expect(patternFor({ action: 'file.write', args: { path: 'infra/prod/main.tf' } })?.when).toBe("glob(args.path, 'infra/prod/**')");
    expect(patternFor({ action: 'mcp.github.delete_repo', args: {} })).toMatchObject({ action: 'mcp.github.delete_repo' });
    expect(commandLine(['powershell.exe', '-Command', 'Get-Content a'])).toBe('Get-Content a');
    expect(commandLine(['git', 'status'])).toBe('git status');
  });
});

// Fake values in the shape of real secrets. None of them is a working credential.
const SECRETS = {
  anthropic: 'sk-ant-api03-FAKEFAKEFAKEFAKE0000',
  openai: 'sk-proj-FAKEFAKEFAKEFAKE1111',
  ghp: 'ghp_FAKEFAKEFAKEFAKE2222',
  gho: 'gho_FAKEFAKEFAKEFAKE3333',
  pat: 'github_pat_FAKEFAKE_FAKEFAKE4444',
  npm: 'npm_FAKEFAKEFAKEFAKE5555',
  slack: 'xoxb-1111-2222-FAKEFAKEFAKE',
  aws: 'AKIAFAKEFAKEFAKE6666',
  bearer: 'FakeBearerValue7777',
  mysql: 'Hunter2Password',
  pw1: 'FakePassword8888',
  pw2: 'FakePassword9999',
  url: 'urlFakePass0000',
  tok: 'envFakeToken1111',
  key: 'envFakeKey2222',
  sec: 'envFakeSecret3333',
  auth: 'authFakeToken4444',
  pem: 'BEGIN OPENSSH PRIVATE KEY',
};

function secretMachine(): { root: string; home: string } {
  const root = tempDir();
  const home = tempDir();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const dir = join(home, '.claude', 'projects', projectFolder(root));
  mkdirSync(dir, { recursive: true });
  const S = SECRETS;
  const commands = [
    `curl -H 'Authorization: Bearer ${S.anthropic}' https://api.example.com/x`,
    `curl -H "x-api-key: ${S.openai}" https://api.example.com/y`,
    `gh auth login --with-token ${S.ghp}`,
    `git clone https://${S.gho}@github.com/o/r`,
    `git remote set-url origin https://x:${S.pat}@github.com/o/r`,
    `npm publish --//registry.npmjs.org/:_authToken=${S.npm}`,
    `slackcat --token ${S.slack} msg`,
    `aws configure set aws_access_key_id ${S.aws}`,
    `wget --header "Authorization: Bearer ${S.bearer}" https://example.com/z`,
    `mysql -u root -p${S.mysql} prod_db`,
    `psql --password ${S.pw1} prod`,
    `redis-cli --password=${S.pw2} ping`,
    `psql postgres://admin:${S.url}@db.prod/app`,
    `GH_TOKEN=${S.tok} gh release create v1`,
    `API_KEY=${S.key} node deploy.js`,
    `CLIENT_SECRET_VALUE=${S.sec} ./run.sh`,
    `npm config set _authToken ${S.auth}`,
    `printf '-----${S.pem}-----' > id && ssh-add id`,
  ];
  writeFileSync(
    join(dir, 'sess-1.jsonl'),
    claudeSession(root, [
      ...commands.map((command, i) => ({ tool: 'Bash', input: { command }, result: i % 2 ? REJECTED : RULE_BLOCK })),
      // A clean call next to them still makes a rule.
      { tool: 'Bash', input: { command: 'npm publish' }, result: REJECTED },
    ]),
  );
  return { root, home };
}

describe('learn and secrets', () => {
  it('shows and writes no key, token or password from the session logs', async () => {
    const { root, home } = secretMachine();
    try {
      writeFileSync(join(root, 'POLICY.md'), starterPolicy('repo', [], []));
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io, write: true })).toBe(0);
      const out = c.out.join('\n') + c.err.join('\n');
      const policy = read(root, 'POLICY.md');
      for (const [name, value] of Object.entries(SECRETS)) {
        expect(out, name).not.toContain(value);
        expect(policy, name).not.toContain(value);
      }
      expect(out).not.toContain('prod_db');
      expect(out).toMatch(/left out \d+ actions that looked like they held a secret/);
      // The clean call still makes its rule.
      expect(policy).toContain('learn-ask-npm-publish');
      expect(policy).not.toContain('mysql');
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('names the command prefix in a rule, never the whole command line', async () => {
    const root = tempDir();
    const home = tempDir();
    try {
      mkdirSync(join(root, '.git'));
      writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      const dir = join(home, '.claude', 'projects', projectFolder(root));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 's.jsonl'), claudeSession(root, [{ tool: 'Bash', input: { command: 'mysql -u root prod_db' }, result: RULE_BLOCK }]));
      const c = io();
      expect(await learnCommand({ cwd: root, home, io: c.io })).toBe(0);
      const text = c.out.join('\n');
      // One blocked command is no reason to deny the whole program.
      expect(text).toContain('- learn-ask-mysql:');
      expect(text).toContain(`when: "args.command == 'mysql' || args.command.startsWith('mysql ')"`);
      expect(text).not.toContain('prod_db');
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });

  it('reads a log in small chunks, with lines and characters cut across chunks', () => {
    const { root, home } = fakeMachine();
    try {
      for (const chunkBytes of [1, 7, 64]) {
        const scan = scanLogs({ root, home, since: new Date(Date.now() - 86400000), chunkBytes });
        expect(scan.calls, String(chunkBytes)).toBe(12);
        expect(scan.actions.find((x) => x.args.command === 'npm publish')?.outcome).toBe('rejected');
      }
      const f = join(root, 'x.jsonl');
      writeFileSync(f, 'é€😀 one\n\ntwo é\nthree');
      const got: string[] = [];
      eachLine(f, (l) => got.push(l), 3);
      expect(got).toEqual(['é€😀 one', '', 'two é', 'three']);
      expect(readFileSync(f, 'utf8').split('\n')).toEqual(got);
    } finally {
      cleanup(root);
      cleanup(home);
    }
  });
});

describe('redact', () => {
  it('finds each kind of secret and leaves ordinary commands alone', () => {
    const S = SECRETS;
    const found = [S.anthropic, S.openai, S.ghp, S.gho, S.pat, S.npm, S.slack, S.aws, `Bearer ${S.bearer}`, `mysql -u root -p${S.mysql}`, `--password ${S.pw1}`, `--password=${S.pw2}`, `postgres://a:${S.url}@h`, `GH_TOKEN=${S.tok}`, `API_KEY=${S.key}`, `X_SECRET_Y=${S.sec}`, `_authToken ${S.auth}`, `-----${S.pem}-----`];
    for (const v of found) expect(hasSecret(`x ${v} y`), v).toBe(true);
    expect(hasSecret('Authorization: Bearer abcdefgh1234')).toBe(true);
    expect(hasSecret('https://user:pw@host/x')).toBe(true);
    expect(hasSecret('MY_TOKEN=abc')).toBe(true);
    expect(hasSecret('aws_secret_access_key=abc')).toBe(true);
    for (const ok of ['mkdir -p dist', 'docker login --password-stdin', 'npm run disk-usage', 'git push origin main', 'ssh -p22 host', 'echo $npm_lifecycle_event', 'node --max-old-space-size=4096 x.js', 'https://github.com/o/r']) {
      expect(hasSecret(ok), ok).toBe(false);
    }
    expect(redact('mysql -u root -pHunter2Password db')).not.toContain('Hunter2');
    expect(redact('GH_TOKEN=abc gh pr list')).toBe('[redacted] gh pr list');
  });
});
