import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sandboxCommand } from '../src/commands/sandbox.js';
import { sandboxFor } from '../src/sandbox/index.js';
import { cleanup, policyFrom, tempDir } from './helpers.js';

const POLICY = `---
policy: sandbox-test
default:
  effect: auto_approve
---

# Sandbox test

\`\`\`rules
- id: workflows-readonly
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: deny
- id: no-env-read
  match:
    action: file.read
    when: "args.path == '.env' || args.path == '.env.production'"
  effect: deny
- id: no-secrets-write
  match:
    action: file.write
    when: "args.path.startsWith('secrets/')"
  effect: deny
- id: env-anywhere
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: lockfile-asks
  match:
    action: file.write
    when: "args.path == 'package-lock.json'"
  effect: require_approval
  approvers: [role:owner]
- id: etc-write
  match:
    action: file.write
    when: "args.path.startsWith('/etc/')"
  effect: deny
- id: parent-write
  match:
    action: file.write
    when: "args.path == '../outside.txt'"
  effect: deny
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com' || args.host == 'transfer.sh'"
  effect: deny
- id: registry-ok
  match:
    action: web.fetch
    when: "args.host == 'registry.npmjs.org'"
  effect: auto_approve
- id: all-example-hosts
  match:
    action: web.fetch
    when: "args.host.startsWith('example')"
  effect: deny
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: tests-ok
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve
\`\`\`
`;

const policy = policyFrom({ 'POLICY.md': POLICY });

describe('sandbox settings from a policy (wp-201 21.2, 21.3)', () => {
  const r = sandboxFor(policy);

  it('turns a file write deny on a folder or a path into denyWrite', () => {
    expect(r.settings.sandbox.filesystem?.denyWrite).toEqual(['.github/workflows', 'secrets']);
  });

  it('turns a file read deny on exact paths into denyRead', () => {
    expect(r.settings.sandbox.filesystem?.denyRead).toEqual(['.env', '.env.production']);
  });

  it('turns a host deny into deniedDomains and a host allow into allowedDomains', () => {
    expect(r.settings.sandbox.network?.deniedDomains).toEqual(['pastebin.com', 'transfer.sh']);
    expect(r.settings.sandbox.network?.allowedDomains).toEqual(['registry.npmjs.org']);
  });

  it('turns the sandbox on, and writes only keys Claude Code documents', () => {
    expect(r.settings.sandbox.enabled).toBe(true);
    expect(Object.keys(r.settings)).toEqual(['sandbox']);
    expect(Object.keys(r.settings.sandbox).every((k) => ['enabled', 'filesystem', 'network'].includes(k))).toBe(true);
    expect(Object.keys(r.settings.sandbox.filesystem ?? {}).every((k) => ['denyWrite', 'denyRead'].includes(k))).toBe(true);
    expect(Object.keys(r.settings.sandbox.network ?? {}).every((k) => ['allowedDomains', 'deniedDomains'].includes(k))).toBe(true);
  });

  it('lists a rule it cannot express, with the reason, and never drops it silently', () => {
    const left = Object.fromEntries(r.left.map((l) => [l.rule, l.why]));
    expect(left['env-anywhere']).toMatch(/not a path the sandbox can name without a wildcard/);
    expect(left['lockfile-asks']).toMatch(/cannot ask a person/);
    expect(left['etc-write']).toMatch(/not a path the sandbox can name/);
    expect(left['parent-write']).toMatch(/not a path the sandbox can name/);
    expect(left['all-example-hosts']).toMatch(/does not name exact hosts/);
    expect(left['no-publish']).toMatch(/neither/);
    // An allow rule that needs nothing from the sandbox is not listed either way.
    expect(left['tests-ok']).toBeUndefined();
    const ids = new Set([...r.expressed.map((e) => e.rule), ...r.left.map((l) => l.rule)]);
    for (const rule of policy.rules.filter((x) => x.effect !== 'auto_approve')) expect(ids.has(rule.id), rule.id).toBe(true);
  });

  it('writes nothing but "enabled" when no rule names files or hosts exactly', () => {
    const none = sandboxFor(policyFrom({ 'POLICY.md': POLICY.replace(/- id: (workflows|no-env|no-secrets|no-pastebin|registry)[\s\S]*?(?=- id:)/g, '') }));
    expect(none.settings).toEqual({ sandbox: { enabled: true } });
  });
});

describe('policyascode sandbox (wp-201 21.2, 21.3)', () => {
  const run = async (dir: string, extra: { json?: boolean; write?: boolean } = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await sandboxCommand({ cwd: dir, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, ...extra });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const repo = () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'POLICY.md'), POLICY);
    return dir;
  };

  it('prints the settings, what it holds and what it leaves, and the limits of the sandbox', async () => {
    const dir = repo();
    try {
      const r = await run(dir);
      expect(r.code).toBe(0);
      expect(r.out).toContain('"denyWrite"');
      expect(r.out).toContain('sandbox filesystem.denyWrite: .github/workflows (rule workflows-readonly)');
      expect(r.out).toContain('not in the sandbox: rule lockfile-asks');
      expect(r.out).toContain('It is not a security boundary');
      expect(r.out).toContain('Run "policyascode sandbox --write"');
    } finally {
      cleanup(dir);
    }
  });

  it('prints only parseable JSON with --json', async () => {
    const dir = repo();
    try {
      const r = await run(dir, { json: true });
      expect(JSON.parse(r.out).sandbox.enabled).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('writes .claude/sandbox.settings.json whole and leaves the person\'s own settings alone', async () => {
    const dir = repo();
    try {
      mkdirSync(join(dir, '.claude'));
      const own = '{\n  "permissions": { "allow": ["Bash(ls)"] },\n  "sandbox": { "excludedCommands": ["docker *"] }\n}\n';
      writeFileSync(join(dir, '.claude', 'settings.json'), own);
      const r = await run(dir, { write: true });
      expect(r.code).toBe(0);
      expect(r.out).toContain('wrote .claude/sandbox.settings.json');
      expect(r.out).toContain('claude --settings .claude/sandbox.settings.json');
      const written = JSON.parse(readFileSync(join(dir, '.claude', 'sandbox.settings.json'), 'utf8'));
      expect(written.sandbox.filesystem.denyWrite).toContain('.github/workflows');
      expect(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8')).toBe(own);
      // A second run writes the same bytes.
      const first = readFileSync(join(dir, '.claude', 'sandbox.settings.json'), 'utf8');
      await run(dir, { write: true });
      expect(readFileSync(join(dir, '.claude', 'sandbox.settings.json'), 'utf8')).toBe(first);
    } finally {
      cleanup(dir);
    }
  });

  it('exits 1 and prints no settings when the policy has errors', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: broken\ndefault:\n  effect: nonsense\n---\n');
      const r = await run(dir);
      expect(r.code).toBe(1);
      expect(r.out).not.toContain('"sandbox"');
    } finally {
      cleanup(dir);
    }
  });
});
