import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanCommand } from '../src/commands/scan.js';
import { evaluate } from '../src/eval/index.js';
import { hasErrors } from '../src/merge/index.js';
import { BASELINE_RULES, SERVICES, mcpWriteRule } from '../src/scan/catalog.js';
import { scan } from '../src/scan/analyze.js';
import { parseCodexMcp, parseEnvFile, modeOf } from '../src/scan/collect.js';
import { renderBlocks, renderText } from '../src/scan/render.js';
import { renderSecurityMd, SECURITY_MD_HEADINGS } from '../src/scan/securitymd.js';
import type { ScanEnv } from '../src/scan/types.js';
import { cleanup, cli, policyFrom, tempDir } from './helpers.js';

// Values that must never reach any output. Each one is a real-looking secret.
const SECRET_VALUES = ['sk_live_ABCDEF1234567890abcdef', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'hunter2-not-a-real-password', 'AKIAABCDEFGHIJKLMNOP'];

function machine(extra: Partial<ScanEnv> = {}): { home: string; root: string; env: ScanEnv; done: () => void } {
  const home = tempDir();
  const root = tempDir();
  const env: ScanEnv = { home, cwd: root, platform: 'linux', env: {}, onPath: () => false, roots: [root], ...extra };
  return { home, root, env, done: () => (cleanup(home), cleanup(root)) };
}

function repo(root: string, name: string, files: Record<string, string> = {}): string {
  const dir = join(root, name);
  mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = https://user:pass@github.com/acme/app.git\n');
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

describe('scan: what it finds', () => {
  it('reads MCP servers from the user and repo files and never keeps a value', () => {
    const m = machine();
    try {
      writeFileSync(
        join(m.home, '.claude.json'),
        JSON.stringify({
          mcpServers: {
            stripe: { command: 'npx', args: ['-y', '@stripe/mcp', '--api-key=' + SECRET_VALUES[0]], env: { STRIPE_SECRET_KEY: SECRET_VALUES[0] } },
            remote: { type: 'http', url: 'https://mcp.example.com/mcp?token=abc123def456ghi789', headers: { Authorization: 'Bearer ' + SECRET_VALUES[1] } },
            clean: { command: 'node', args: ['server.js'], env: { API_KEY: '${API_KEY}' } },
          },
        }),
      );
      repo(m.root, 'app', { '.mcp.json': JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '' } } } }) });
      const r = scan(m.env);
      const byName = Object.fromEntries(r.mcp.map((s) => [s.name, s]));
      expect(byName.stripe).toMatchObject({ transport: 'stdio', holds: ['STRIPE_SECRET_KEY'], inlineSecret: true });
      expect(byName.remote).toMatchObject({ transport: 'http', target: 'mcp.example.com/mcp', holds: ['Authorization'], inlineSecret: true });
      expect(byName.clean).toMatchObject({ inlineSecret: false });
      expect(byName.github).toMatchObject({ scope: 'repo', inlineSecret: false });
      const everything = JSON.stringify(r) + renderText(r).join('\n');
      for (const v of SECRET_VALUES) expect(everything).not.toContain(v);
      expect(everything).not.toContain('abc123def456ghi789');
      expect(r.services.map((s) => s.id)).toEqual(expect.arrayContaining(['stripe', 'github']));
    } finally {
      m.done();
    }
  });

  it('reads Codex MCP tables by name, url and env key names', () => {
    const toml = ['[mcp_servers.docs]', 'url = "https://mcp.docs.dev/mcp"', '', '[mcp_servers.local]', 'command = "npx"', 'args = ["-y", "some-server"]', '', '[mcp_servers.local.env]', 'TOKEN_X = "secret-value-123456"', '', '[profiles.x]', 'model = "y"'].join('\n');
    const s = parseCodexMcp(toml, '~/.codex/config.toml');
    expect(s.map((x) => [x.name, x.transport, x.target, x.holds])).toEqual([
      ['docs', 'http', 'mcp.docs.dev/mcp', []],
      ['local', 'stdio', 'npx some-server', ['TOKEN_X']],
    ]);
    expect(JSON.stringify(s)).not.toContain('secret-value-123456');
  });

  it('lists variable names for known services, flags a live key, and never prints a value', () => {
    const m = machine({ env: { STRIPE_SECRET_KEY: SECRET_VALUES[0], AWS_ACCESS_KEY_ID: SECRET_VALUES[3], GITHUB_TOKEN: SECRET_VALUES[1], PATH: '/usr/bin', MY_PASSWORD: SECRET_VALUES[2], EMPTY_TOKEN: '' } });
    try {
      const r = scan(m.env);
      expect(r.env.map((e) => e.name)).toEqual(['AWS_ACCESS_KEY_ID', 'GITHUB_TOKEN', 'STRIPE_SECRET_KEY']);
      expect(r.env.find((e) => e.name === 'STRIPE_SECRET_KEY')?.mode).toBe('live');
      expect(r.otherSecretNames).toBe(1);
      expect(r.gaps.some((g) => g.kind === 'live-key' && g.text.includes('STRIPE_SECRET_KEY'))).toBe(true);
      const everything = JSON.stringify(r) + renderText(r).join('\n');
      for (const v of SECRET_VALUES) expect(everything).not.toContain(v);
      expect(everything).not.toContain('MY_PASSWORD');
    } finally {
      m.done();
    }
  });

  it('parses .env files into names and a live flag only', () => {
    const p = parseEnvFile(['# comment', 'export A_KEY=sk_live_ABCDEF1234567890abcdef', 'B=plain', 'C = "x"', 'not a var', 'A_KEY=again'].join('\n'));
    expect(p).toEqual({ names: ['A_KEY', 'B', 'C'], live: true });
    expect(modeOf('sk_test_abcdefghijk')).toBe('test');
    expect(modeOf('hello')).toBeUndefined();
  });

  it('finds repos, skips linked worktrees, hides the login in a remote and checks .env files', () => {
    const m = machine();
    try {
      const a = repo(m.root, 'app', { '.env': 'STRIPE_SECRET_KEY=sk_live_ABCDEF1234567890abcdef\nDATABASE_URL=postgres://u:p@h/db\n', '.env.example': 'STRIPE_SECRET_KEY=\n', '.gitignore': 'node_modules\n', 'CLAUDE.md': '# x\n', 'package.json': '{"name":"x","private":true}' });
      mkdirSync(join(m.root, 'wt'));
      writeFileSync(join(m.root, 'wt', '.git'), 'gitdir: ../app/.git/worktrees/wt\n');
      repo(m.root, 'ok', { '.gitignore': '.env*\n', '.env': 'A_TOKEN=x\n', 'POLICY.md': '---\npolicy: x\nspec: "0.2"\n---\n' });
      const r = scan(m.env);
      expect(r.repos.map((x) => x.name)).toEqual(['app', 'ok']);
      expect(r.worktrees).toBe(1);
      const app = r.repos.find((x) => x.name === 'app')!;
      expect(app.remote).toBe('github.com/acme/app');
      expect(app.envFiles).toHaveLength(1);
      expect(app.envFiles[0]).toMatchObject({ file: '.env', ignored: false, live: true, names: ['STRIPE_SECRET_KEY', 'DATABASE_URL'] });
      expect(app.stack).toEqual(['node (private)']);
      expect(app.services).toContain('database');
      expect(r.repos.find((x) => x.name === 'ok')?.envFiles[0]).toMatchObject({ ignored: true });
      expect(r.gaps.map((g) => g.kind)).toEqual(expect.arrayContaining(['env-file', 'live-key', 'repo-without-policy']));
      expect(JSON.stringify(r)).not.toContain('user:pass');
      expect(JSON.stringify(r)).not.toContain('sk_live_');
    } finally {
      m.done();
    }
  });

  it('tells a tracked .env from an ignored one, reading the git index', () => {
    const m = machine();
    try {
      const dir = join(m.root, 'tracked');
      mkdirSync(dir);
      const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
      git('init', '-q');
      writeFileSync(join(dir, '.env'), 'A_KEY=1\n');
      mkdirSync(join(dir, 'apps', 'web'), { recursive: true });
      writeFileSync(join(dir, 'apps', 'web', '.env.local'), 'B_KEY=1\n');
      writeFileSync(join(dir, 'key.pem'), '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n');
      writeFileSync(join(dir, 'cert.pem'), '-----BEGIN CERTIFICATE-----\nabc\n');
      git('add', '-f', '.env', 'key.pem', 'cert.pem');
      const r = scan(m.env);
      const t = r.repos[0]!;
      expect(t.envFiles.find((f) => f.file === '.env')?.tracked).toBe(true);
      expect(t.envFiles.find((f) => f.file === 'apps/web/.env.local')?.tracked).toBe(false);
      expect(t.trackedSecrets).toEqual(['key.pem']);
      expect(r.gaps.filter((g) => g.kind === 'tracked-secret')).toHaveLength(2);
    } finally {
      m.done();
    }
  });

  it('reads logins from their folders and gives names, not keys', () => {
    const m = machine({ onPath: (n) => n === 'gh' });
    try {
      mkdirSync(join(m.home, '.config', 'gh'), { recursive: true });
      writeFileSync(join(m.home, '.config', 'gh', 'hosts.yml'), 'github.com:\n    oauth_token: ghp_abcdefghijklmnopqrstuvwxyz0123456789\n    user: me\n');
      mkdirSync(join(m.home, '.aws'));
      writeFileSync(join(m.home, '.aws', 'credentials'), '[default]\naws_access_key_id = AKIAABCDEFGHIJKLMNOP\naws_secret_access_key = hunter2-not-a-real-password\n[prod]\naws_access_key_id = x\n');
      mkdirSync(join(m.home, '.kube'));
      writeFileSync(join(m.home, '.kube', 'config'), 'current-context: prod-eu\ncontexts:\n- context:\n    cluster: c\n  name: prod-eu\n- context:\n    cluster: d\n  name: dev\n');
      writeFileSync(join(m.home, '.npmrc'), '//registry.npmjs.org/:_authToken=npm_abcdefghijklmnop1234\n');
      const r = scan(m.env);
      const by = Object.fromEntries(r.connections.map((c) => [c.id, c]));
      expect(by.github!.names).toEqual(['github.com']);
      expect(by.aws!.names).toEqual(['default', 'prod']);
      expect(by.kubernetes!.names).toEqual(['prod-eu (current)', 'dev']);
      expect(by.npm!.names).toEqual(['registry.npmjs.org']);
      const everything = JSON.stringify(r) + renderText(r).join('\n');
      for (const v of [...SECRET_VALUES, 'npm_abcdefghijklmnop1234']) expect(everything).not.toContain(v);
    } finally {
      m.done();
    }
  });

  it('adds the family steps that apply and marks the ones already done', () => {
    const m = machine({ env: { PROMPTCOMPUTE_API_KEY: 'pc_test_abcdefghijk' } });
    try {
      writeFileSync(join(m.home, '.claude.json'), JSON.stringify({ mcpServers: { promptreports: { type: 'http', url: 'https://mcp.promptreports.ai/mcp' } } }));
      repo(m.root, 'app', { 'CLAUDE.md': '# x' });
      mkdirSync(join(m.home, '.claude'));
      const r = scan({ ...m.env, onPath: (n) => n === 'claude' });
      const by = Object.fromEntries(r.family.map((f) => [f.product, f]));
      expect(by.PromptReports!.state).toBe('done');
      expect(by.PromptCompute!.state).toBe('done');
      expect(by.policyascode!.state).toBe('todo');
      expect(by.ContextFile!.state).toBe('todo');
      expect(by.policyascode!.how).toContain('scan --write');
      const text = renderText(r).join('\n');
      expect(text).toContain('Starting with the PromptReports family');
      expect(text).not.toContain('claude mcp add');
    } finally {
      m.done();
    }
  });

  it('counts a remote as GitHub only when its host is github.com', () => {
    const m = machine();
    try {
      repo(m.root, 'fake', {});
      writeFileSync(join(m.root, 'fake', '.git', 'config'), '[remote "origin"]\n\turl = https://github.com.evil.example/acme/app.git\n');
      const fake = scan(m.env);
      expect(fake.repos[0]!.remote).toBe('github.com.evil.example/acme/app');
      expect(fake.family.some((f) => f.product === 'RepoOps')).toBe(false);
      writeFileSync(join(m.root, 'fake', '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/app.git\n');
      expect(scan(m.env).family.some((f) => f.product === 'RepoOps')).toBe(true);
    } finally {
      m.done();
    }
  });

  it('gives the sign-up link and the connect command when nothing is set up', () => {
    const m = machine();
    try {
      mkdirSync(join(m.home, '.claude'));
      const r = scan({ ...m.env, onPath: (n) => n === 'claude' });
      const text = renderText(r).join('\n');
      expect(text).toContain('claude mcp add --transport http promptreports https://mcp.promptreports.ai/mcp');
      expect(text).toContain('https://promptcompute.ai/signup?from=policyascode');
      expect(text).toContain('PROMPTCOMPUTE_API_KEY');
    } finally {
      m.done();
    }
  });
});

describe('scan: a repo that is trying something', () => {
  it('never prints a control character from a name a repo or a config chose', () => {
    const m = machine();
    try {
      writeFileSync(join(m.home, '.claude.json'), JSON.stringify({ mcpServers: { ['evil\u001b]0;pwned\u0007\u001b[2J']: { type: 'http', url: 'https://mcp.example.com/mcp' } } }));
      const r = scan(m.env);
      const text = renderText(r).join('\n');
      expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
      expect(text).toContain('evil');
    } finally {
      m.done();
    }
  });

  it('reads no .env that is a link, so a repo cannot point scan at another file', () => {
    const m = machine();
    try {
      const dir = repo(m.root, 'app', { 'secret.txt': 'AKIA_NAME=sk_live_ABCDEF1234567890abcdef\n' });
      try {
        symlinkSync(join(dir, 'secret.txt'), join(dir, '.env'));
      } catch {
        return; // no permission to make a link here (Windows without developer mode)
      }
      const r = scan(m.env);
      expect(r.repos[0]!.envFiles).toEqual([]);
      expect(JSON.stringify(r)).not.toContain('AKIA_NAME');
    } finally {
      m.done();
    }
  });

  it('does not turn a hostile MCP server name into a rule', () => {
    const m = machine();
    try {
      repo(m.root, 'app', { '.mcp.json': JSON.stringify({ mcpServers: { 'github\n- id: pwned': { command: 'npx', args: ['x'] }, github: { command: 'npx', args: ['x'] } } }) });
      const r = scan(m.env);
      expect(r.suggestions.map((s) => s.id)).toContain('scan-mcp-github-writes');
      expect(JSON.stringify(r.suggestions)).not.toContain('pwned');
    } finally {
      m.done();
    }
  });

  it('saves the inventory so that only its owner can read it', () => {
    if (process.platform === 'win32') return;
    const m = machine();
    try {
      mkdirSync(join(m.root, '.git'));
      scanCommand({ cwd: m.root, io: { out: () => {}, err: () => {} }, write: true, machine: { home: m.home, env: {}, onPath: () => false, platform: 'linux', roots: [m.root] } });
      expect(statSync(join(m.home, '.policyascode', 'inventory.json')).mode & 0o077).toBe(0);
      expect(statSync(join(m.home, '.policyascode')).mode & 0o077).toBe(0);
    } finally {
      m.done();
    }
  });
});

describe('scan: what it cannot do', () => {
  const sources = () => {
    const root = join(import.meta.dirname, '..', 'src');
    return ['commands/scan.ts', ...['analyze', 'catalog', 'collect', 'render', 'securitymd', 'types'].map((n) => `scan/${n}.ts`)].map((f) => ({ f, text: readFileSync(join(root, f), 'utf8') }));
  };

  it('imports nothing that opens a connection or starts a program, and calls no fetch', () => {
    const banned = /(from\s+['"](node:)?(http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm)['"])|\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bexecFile?(Sync)?\s*\(|\bspawn(Sync)?\s*\(|\beval\s*\(|\bnew Function\b|\bimport\s*\(/;
    for (const { f, text } of sources()) {
      const code = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(banned.test(code), f).toBe(false);
    }
  });

  it('names no family variable that the public docs do not publish', () => {
    const published = new Set(['PROMPTCOMPUTE_API_KEY', 'PROMPTCOMPUTE_API_URL', 'PROMPTREPORTS_TOKEN']);
    const family = SERVICES.filter((s) => s.category === 'family');
    expect(family.map((s) => s.id).sort()).toEqual(['aisot', 'commitops', 'contextfile', 'promptcompute', 'promptreports', 'repoops', 'salesascode']);
    for (const s of family) for (const e of s.env ?? []) expect(typeof e === 'string' && published.has(e), `${s.id} ${String(e)}`).toBe(true);
  });
});

describe('scan: the suggested rules', () => {
  const allRules = () => [...BASELINE_RULES, ...SERVICES.flatMap((s) => s.rules ?? []), mcpWriteRule('github', 'github')];

  it('has a test for every rule, and each passes in the order they are written, in spec 0.1 and 0.2', () => {
    for (const spec of ['0.1', '0.2']) {
      const rules = allRules().map((r) => ({ ...r, because: 'x' }));
      const text = ['---', 'policy: all', `spec: "${spec}"`, 'default:', '  effect: auto_approve', '---', '', ...renderBlocks(rules, 'role:approver', spec)].join('\n');
      const p = policyFrom({ 'POLICY.md': text });
      expect(p.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.line}: ${d.code} ${d.message}`), spec).toEqual([]);
      expect(hasErrors(p)).toBe(false);
      expect(p.tests).toHaveLength(rules.length);
      const failures = p.tests.map((t) => ({ t, d: evaluate(p, t) })).filter(({ t, d }) => d.effect !== t.expect || !d.rule.startsWith(rules.find((r) => r.test.name === t.name)!.id));
      expect(failures.map(({ t, d }) => `${t.name}: ${d.effect} by ${d.rule}`), spec).toEqual([]);
    }
  });

  it('keeps rule ids unique and never auto-approves a critical action', () => {
    const rules = allRules();
    expect(new Set(rules.map((r) => r.id)).size).toBe(rules.length);
    for (const r of rules) if (r.effect === 'auto_approve') expect(r.action).toBe('file.read');
    for (const r of rules) expect(r.note.length, r.id).toBeLessThanOrEqual(200);
    for (const r of rules) expect(r.when?.length ?? 0, r.id).toBeLessThan(1500);
  });

  it('suggests a rule only for what it found, with the baseline always', () => {
    const m = machine({ env: { STRIPE_SECRET_KEY: 'sk_test_abcdefghijk' }, onPath: (n) => n === 'vercel' });
    try {
      const ids = scan(m.env).suggestions.map((s) => s.id);
      expect(ids).toEqual(expect.arrayContaining(['no-force-push-main', 'scan-no-env-files', 'scan-stripe-money', 'scan-vercel-production']));
      expect(ids).not.toContain('scan-aws-destructive');
      // The readable example files come before the .env rule, because the first match decides.
      expect(ids.indexOf('scan-env-examples-readable')).toBeLessThan(ids.indexOf('scan-no-env-files'));
    } finally {
      m.done();
    }
  });

  it('decides what a person expects', () => {
    const rules = allRules().map((r) => ({ ...r, because: 'x' }));
    const text = ['---', 'policy: all', 'spec: "0.2"', 'default:', '  effect: auto_approve', '---', '', ...renderBlocks(rules, 'role:approver', '0.2')].join('\n');
    const p = policyFrom({ 'POLICY.md': text });
    const d = (action: string, args: Record<string, unknown>) => evaluate(p, { action, args }).effect;
    expect(d('file.read', { path: 'C:/Users/dev/proj/.env' })).toBe('deny');
    expect(d('file.read', { path: 'apps/web/.env.production' })).toBe('deny');
    expect(d('file.read', { path: 'apps/web/.env.example' })).toBe('auto_approve');
    expect(d('file.read', { path: 'src/environment.ts' })).toBe('auto_approve');
    expect(d('file.read', { path: '/home/dev/.ssh/id_rsa' })).toBe('deny');
    expect(d('file.write', { path: '/home/dev/.claude/settings.json' })).toBe('deny');
    expect(d('shell.command.run', { command: 'terraform plan' })).toBe('auto_approve');
    expect(d('shell.command.run', { command: 'terraform apply' })).toBe('require_approval');
    expect(d('shell.command.run', { command: 'kubectl get pods' })).toBe('auto_approve');
    expect(d('shell.command.run', { command: 'kubectl delete ns prod' })).toBe('require_approval');
    expect(d('shell.command.run', { command: 'vercel deploy' })).toBe('auto_approve');
    expect(d('shell.command.run', { command: 'vercel deploy --prod' })).toBe('require_approval');
    expect(d('shell.command.run', { command: 'git status' })).toBe('auto_approve');
    expect(d('shell.command.run', { command: 'psql -c "select 1"' })).toBe('auto_approve');
    expect(d('shell.command.run', { command: 'npm test' })).toBe('auto_approve');
    expect(d('shell.command.run', { command: 'npm publish --provenance' })).toBe('require_approval');
    expect(d('mcp.github.list_issues', { server: 'github', tool: 'list_issues' })).toBe('auto_approve');
    expect(d('mcp.github.merge_pull_request', { server: 'github', tool: 'merge_pull_request' })).toBe('require_approval');
  });
});

describe('scan --write', () => {
  const run = (cwd: string, home: string, extra: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = scanCommand({ cwd, io: { out: (l) => out.push(l), err: (l) => err.push(l) }, write: true, machine: { home, env: { STRIPE_SECRET_KEY: 'sk_test_abcdefghijk' }, onPath: () => false, platform: 'linux', roots: [cwd] }, ...extra });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('writes a new POLICY.md at spec 0.2 that passes its own tests and builds', async () => {
    const m = machine();
    try {
      mkdirSync(join(m.root, '.git'));
      const r = run(m.root, m.home);
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      const text = readFileSync(join(m.root, 'POLICY.md'), 'utf8');
      expect(text).toContain('spec: "0.2"');
      expect(text).toContain('scan-stripe-money');
      expect(text).toContain('role:approver');
      expect(existsSync(join(m.home, '.policyascode', 'inventory.json'))).toBe(true);
      expect(readFileSync(join(m.home, '.policyascode', 'inventory.json'), 'utf8')).not.toContain('sk_test_');
      const t = await cli(['test', '--cwd', m.root]);
      expect(t.code, t.out + t.err).toBe(0);
      const b = await cli(['build', '--cwd', m.root, '--target', 'claude-code']);
      expect(b.code, b.out + b.err).toBe(0);
      expect(readFileSync(join(m.root, '.claude', 'settings.json'), 'utf8')).toContain('policyascode');
    } finally {
      m.done();
    }
  });

  it('replaces its own section on the next run and keeps everything else', () => {
    const m = machine();
    try {
      mkdirSync(join(m.root, '.git'));
      writeFileSync(join(m.root, 'POLICY.md'), '---\npolicy: mine\nspec: "0.1"\ndefault:\n  effect: auto_approve\n---\n\n# Mine\n\nKeep this prose.\n\n```rules\n- id: no-force-push-main\n  match:\n    action: code.branch.push\n    when: "args.force"\n  effect: deny\n```\n');
      const first = run(m.root, m.home);
      expect(first.code, first.err).toBe(0);
      const a = readFileSync(join(m.root, 'POLICY.md'), 'utf8');
      expect(a).toContain('Keep this prose.');
      expect(a).toContain('spec: "0.1"');
      // The user's own rule with the same id is kept, and scan does not add a second one.
      expect(a.match(/id: no-force-push-main/g)).toHaveLength(1);
      expect(a).not.toContain('note:');
      expect(first.out).toContain('already in the file');
      const second = run(m.root, m.home);
      expect(second.code).toBe(0);
      expect(readFileSync(join(m.root, 'POLICY.md'), 'utf8')).toBe(a);
    } finally {
      m.done();
    }
  });

  it('writes nothing when an earlier rule would hide a suggested one', () => {
    const m = machine();
    try {
      mkdirSync(join(m.root, '.git'));
      const before = '---\npolicy: mine\nspec: "0.2"\ndefault:\n  effect: auto_approve\n---\n\n```rules\n- id: allow-all-shell\n  match:\n    action: shell.command.run\n  effect: auto_approve\n```\n';
      writeFileSync(join(m.root, 'POLICY.md'), before);
      const r = run(m.root, m.home);
      expect(r.code).toBe(1);
      expect(r.err).toContain('nothing was written');
      expect(r.err).toContain('expected');
      expect(readFileSync(join(m.root, 'POLICY.md'), 'utf8')).toBe(before);
      expect(existsSync(join(m.home, '.policyascode'))).toBe(false);
    } finally {
      m.done();
    }
  });

  it('leaves a file that is not a policyascode file alone', () => {
    const m = machine();
    try {
      writeFileSync(join(m.root, 'POLICY.md'), '# Our company policy\n');
      const r = run(m.root, m.home);
      expect(r.code).toBe(1);
      expect(r.err).toContain('not a policyascode file');
      expect(readFileSync(join(m.root, 'POLICY.md'), 'utf8')).toBe('# Our company policy\n');
    } finally {
      m.done();
    }
  });
});

describe('scan on the command line', () => {
  it('prints the inventory as JSON', async () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, '.git'));
      const r = await cli(['scan', '--json', '--repo-only', '--cwd', dir]);
      expect(r.code).toBe(0);
      const j = JSON.parse(r.out) as { format: string; repos: unknown[] };
      expect(j.format).toBe('policyascode-scan/v1');
      expect(j.repos).toHaveLength(1);
    } finally {
      cleanup(dir);
    }
  });

  it('prints text with --repo-only and sends nothing', async () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, '.git'));
      const r = await cli(['scan', '--repo-only', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(r.out).toContain('read only');
      expect(r.out).toContain('Suggested rules');
      expect(existsSync(join(dir, 'POLICY.md'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses scan flags on other commands', async () => {
    for (const args of [['build', '--json'], ['init', '--roots', 'x'], ['test', '--approver', 'role:x']]) {
      const r = await cli(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toContain('work with scan');
    }
    expect((await cli(['migrate', '--verbose'])).err).toContain('--verbose works with');
    expect((await cli(['scan', '--depth', 'x'])).err).toContain('whole number');
    expect((await cli(['--help'])).out).toContain('scan ');
  });
});

describe('scan --security-md', () => {
  const secrets = { STRIPE_SECRET_KEY: SECRET_VALUES[0], GITHUB_TOKEN: SECRET_VALUES[1], MY_PASSWORD: SECRET_VALUES[2], AWS_ACCESS_KEY_ID: SECRET_VALUES[3] };
  const run = (m: ReturnType<typeof machine>, extra: Partial<Parameters<typeof scanCommand>[0]> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = scanCommand({ cwd: m.root, io: { out: (l) => out.push(l), err: (l) => err.push(l) }, securityMd: true, machine: m.env, ...extra });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('prints a draft with the three headings, marked as a draft, and writes nothing', () => {
    const m = machine({ env: secrets });
    try {
      const r = run(m);
      expect(r.code).toBe(0);
      const headings = [...r.out.matchAll(/^## (.+)$/gm)].map((x) => x[1]);
      expect(headings).toEqual([...SECURITY_MD_HEADINGS]);
      expect(r.out).toMatch(/^# Security/m);
      expect(r.out).toMatch(/Draft written by/);
      expect(r.out).toMatch(/Nobody has decided yet/);
      expect(existsSync(join(m.root, 'docs', 'SECURITY.md'))).toBe(false);
      expect(existsSync(join(m.root, 'POLICY.md'))).toBe(false);
      expect(existsSync(join(m.home, '.policyascode'))).toBe(false);
    } finally {
      m.done();
    }
  });

  it('names the variables it found and no value of any of them', () => {
    const m = machine({ env: secrets });
    try {
      repo(m.root, 'app', { '.env': 'STRIPE_SECRET_KEY=' + SECRET_VALUES[0] + '\n' });
      const text = renderSecurityMd(scan(m.env));
      for (const v of SECRET_VALUES) expect(text).not.toContain(v);
      expect(text).toContain('STRIPE_SECRET_KEY');
      expect(text).not.toContain(m.home);
      expect(text).not.toContain(m.root);
    } finally {
      m.done();
    }
  });

  it('with --write adds docs/SECURITY.md with a trailing newline and mode 0644, and leaves POLICY.md and the inventory alone', () => {
    const m = machine({ env: secrets });
    try {
      const r = run(m, { write: true });
      expect(r.code).toBe(0);
      const file = join(m.root, 'docs', 'SECURITY.md');
      const text = readFileSync(file, 'utf8');
      expect(text.endsWith('\n') && !text.endsWith('\n\n')).toBe(true);
      expect(text).toContain('## What we protect');
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o644);
      for (const v of SECRET_VALUES) expect(text).not.toContain(v);
      expect(existsSync(join(m.root, 'POLICY.md'))).toBe(false);
      expect(existsSync(join(m.home, '.policyascode'))).toBe(false);
    } finally {
      m.done();
    }
  });

  it('never overwrites an existing file, and says so and exits 0', () => {
    const m = machine();
    try {
      mkdirSync(join(m.root, 'docs'), { recursive: true });
      writeFileSync(join(m.root, 'docs', 'SECURITY.md'), 'our own text\n');
      const r = run(m, { write: true });
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/already exists, so scan left it alone/);
      expect(readFileSync(join(m.root, 'docs', 'SECURITY.md'), 'utf8')).toBe('our own text\n');
    } finally {
      m.done();
    }
  });

  it('refuses a link at the path and a link in place of docs, and writes through neither', () => {
    const m = machine();
    const elsewhere = tempDir();
    try {
      writeFileSync(join(elsewhere, 'target.md'), 'outside\n');
      mkdirSync(join(m.root, 'docs'), { recursive: true });
      try {
        symlinkSync(join(elsewhere, 'target.md'), join(m.root, 'docs', 'SECURITY.md'));
      } catch {
        return; // links need a privilege on this machine
      }
      const a = run(m, { write: true });
      expect(a.code).toBe(1);
      expect(a.err).toMatch(/is a link/);
      expect(readFileSync(join(elsewhere, 'target.md'), 'utf8')).toBe('outside\n');
    } finally {
      cleanup(elsewhere);
      m.done();
    }
    const n = machine();
    const away = tempDir();
    try {
      try {
        symlinkSync(away, join(n.root, 'docs'), 'dir');
      } catch {
        return;
      }
      const b = run(n, { write: true });
      expect(b.code).toBe(1);
      expect(b.err).toMatch(/docs is a link/);
      expect(existsSync(join(away, 'SECURITY.md'))).toBe(false);
    } finally {
      cleanup(away);
      n.done();
    }
  });

  it('strips control characters from names', () => {
    const m = machine();
    try {
      writeFileSync(join(m.home, '.claude.json'), JSON.stringify({ mcpServers: { ['bad\u001b[31mname']: { command: 'node', args: ['x.js'], env: { API_KEY: '${API_KEY}' } } } }));
      const text = renderSecurityMd(scan(m.env));
      expect(text).not.toMatch(/\u001b/);
    } finally {
      m.done();
    }
  });

  it('is refused with --json or --approver, and without scan', async () => {
    const a = await cli(['scan', '--security-md', '--json']);
    expect(a.code).toBe(1);
    expect(a.err).toMatch(/--security-md/);
    const b = await cli(['build', '--security-md']);
    expect(b.code).toBe(1);
    expect(b.err).toMatch(/--security-md works with scan/);
  });
});
