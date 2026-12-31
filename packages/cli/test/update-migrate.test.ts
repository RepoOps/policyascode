import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { doctorCommand } from '../src/commands/doctor.js';
import { migrateCommand } from '../src/commands/migrate.js';
import { updateCommand, type UpdateOptions } from '../src/commands/update.js';
import { runHook } from '../src/hook/claude-code.js';
import { noticesFor, planMigration, sectionStatuses, sectionVersion, setSectionInPolicy, unifiedDiff, type SectionRegistry } from '../src/migrate/index.js';
import { parsePolicy } from '../src/parse/index.js';
import { readRoles } from '../src/roles/index.js';
import { validateParsed } from '../src/schema/index.js';
import { parseRange, pinFixCommand, pinProblem, satisfies } from '../src/semver.js';
import { detectBot, writeBotConfig } from '../src/update/bot.js';
import { detectInstall, type Runner } from '../src/update/install.js';
import { verifyRelease } from '../src/update/safety.js';
import { cleanup, cli, tempDir } from './helpers.js';

const dirs: string[] = [];
const fresh = () => {
  const d = tempDir();
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) cleanup(d);
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}
const put = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text, 'utf8');
};
const get = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');

// ---- the pin (36.4) ----

describe('the version pin', () => {
  it('reads ranges and tests versions against them', () => {
    const r = parseRange('>=0.9 <1')!;
    expect(satisfies('0.9.0', r)).toBe(true);
    expect(satisfies('0.12.3', r)).toBe(true);
    expect(satisfies('0.8.9', r)).toBe(false);
    expect(satisfies('1.0.0', r)).toBe(false);
    expect(satisfies('1.0.0-rc.1', parseRange('<1')!)).toBe(true);
    expect(satisfies('0.9.4', parseRange('^0.9.0')!)).toBe(true);
    expect(satisfies('0.10.0', parseRange('^0.9.0')!)).toBe(false);
    expect(satisfies('1.4.0', parseRange('^1.2.0')!)).toBe(true);
    expect(satisfies('0.9.7', parseRange('~0.9')!)).toBe(true);
    expect(satisfies('0.10.0', parseRange('0.9')!)).toBe(false);
    expect(satisfies('3.1.0', parseRange('>=1 <2 || >=3')!)).toBe(true);
    expect(satisfies('2.5.0', parseRange('>=1 <2 || >=3')!)).toBe(false);
    expect(satisfies('1.2.3', parseRange('1.2.3')!)).toBe(true);
    expect(satisfies('1.2.4', parseRange('<=1.2')!)).toBe(true);
    expect(parseRange('banana')).toBeUndefined();
    expect(parseRange('')).toBeUndefined();
    expect(parseRange('>=1 <')).toBeUndefined();
  });

  it('names the command that fixes a version outside the pin', () => {
    const p = pinProblem('>=1 <2', '0.9.0')!;
    expect(p.code).toBe('pin/version');
    expect(p.message).toContain('this is policyascode 0.9.0');
    expect(p.message).toContain('npm install --save-dev "policyascode@>=1 <2"');
    expect(pinProblem('>=0.9 <1', '0.9.0')).toBeUndefined();
    expect(pinProblem(9, '0.9.0')!.code).toBe('pin/range');
    expect(pinProblem('soon', '0.9.0')!.code).toBe('pin/range');
    expect(pinFixCommand(parseRange('^0.9.0')!)).toBe('npm install --save-dev "policyascode@^0.9.0"');
  });

  const policy = (pin: string) => `---\npolicy: pinned\n${pin}default:\n  effect: auto_approve\n---\n\n# Pinned\n`;

  it('validate reports a version outside the pin as an error and a version inside as nothing', () => {
    const codes = (src: string, installed: string, forPush = false) => validateParsed(parsePolicy(src), { installed, forPush }).filter((d) => /^(pin|push)\//.test(d.code)).map((d) => `${d.severity}:${d.code}`);
    expect(codes(policy('policyascode: ">=0.9 <1"\n'), '0.9.0')).toEqual([]);
    expect(codes(policy('policyascode: ">=0.9 <1"\n'), '1.2.0')).toEqual(['error:pin/version']);
    expect(codes(policy('policyascode: "latest"\n'), '0.9.0')).toEqual(['error:pin/range']);
    expect(codes(policy('policyascode: ">=0.9 <1"\n'), '0.9.0', true)).toEqual(['error:push/pin']);
    expect(codes(policy(''), '0.9.0')).toEqual([]);
  });

  it('build, test and validate refuse a machine outside the pin and print the command to fix it', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', policy('policyascode: ">=99 <100"\n'));
    for (const cmd of ['build', 'test', 'validate']) {
      const r = await cli([cmd, '--cwd', dir]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('pins policyascode: ">=99 <100"');
      expect(r.err).toContain('npm install --save-dev "policyascode@>=99 <100"');
    }
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
  });

  it('build runs when the version is inside the pin', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', policy('policyascode: ">=0.1"\n'));
    const r = await cli(['build', '--cwd', dir]);
    expect(r.code).toBe(0);
  });

  it('the hook asks, and says why, when the machine is outside the pin', () => {
    const dir = fresh();
    put(dir, 'POLICY.md', policy('policyascode: ">=99 <100"\n'));
    const out = JSON.parse(runHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: dir }), { projectDir: dir })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(out.hookSpecificOutput.permissionDecision).toBe('ask');
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain('npm install --save-dev "policyascode@>=99 <100"');
  });
});

// ---- section versions and migrate (36.3) ----

/** A package that reads roles version 2, with the one migration that takes version 1 there. */
const REGISTRY: SectionRegistry = {
  expected: { roles: 2 },
  migrations: [
    {
      section: 'roles',
      from: 1,
      to: 2,
      summary: 'adds an empty "reviewers" list to the roles section',
      apply: (v) => ({ ...v, reviewers: [] }),
    },
  ],
};

const OLD = `---
policy: old-roles
# keep this comment
roles:
  schema: roles/v1
  team_owners: [alice]
  holders:
    approver: [alice, bob]
    governor: [alice]
default:
  effect: auto_approve
---

# Old roles

Prose stays as it is.
`;

describe('section versions and migrate', () => {
  it('reads the version of a section from its schema field', () => {
    expect(sectionVersion('roles', { schema: 'roles/v3' })).toBe(3);
    expect(sectionVersion('roles', { schema: 'gtm/v1' })).toBeUndefined();
    expect(sectionVersion('roles', {})).toBeUndefined();
    expect(sectionVersion('roles', 'x')).toBeUndefined();
  });

  it('flags an old roles section, and a newer one, and leaves a current one alone', () => {
    const fm = (schema: string) => parsePolicy(`---\npolicy: x\nroles:\n  schema: ${schema}\n  team_owners: [a]\n  holders:\n    approver: [a]\n---\n`).frontMatter;
    expect(sectionStatuses(fm('roles/v1'), REGISTRY)).toEqual([{ section: 'roles', found: 1, expected: 2, state: 'older', migratable: true }]);
    expect(sectionStatuses(fm('roles/v2'), REGISTRY)[0]!.state).toBe('current');
    expect(sectionStatuses(fm('roles/v3'), REGISTRY)[0]!.state).toBe('newer');
    expect(sectionStatuses(fm('roles/v1'))[0]!.state).toBe('current');
    expect(noticesFor(OLD, REGISTRY)[0]).toBe('the roles section of POLICY.md is version 1, and this package expects version 2. Run: policyascode migrate');
    expect(noticesFor(OLD)).toEqual([]);
    expect(noticesFor('not a policy at all')).toEqual([]);
  });

  it('says there is no migration when the package ships none for the gap', () => {
    const none: SectionRegistry = { expected: { roles: 3 }, migrations: REGISTRY.migrations };
    const s = sectionStatuses(parsePolicy(OLD).frontMatter, none);
    expect(s[0]).toMatchObject({ state: 'older', migratable: false });
    expect(noticesFor(OLD, none)[0]).toContain('ships no migration');
  });

  it('plans a migration that changes only the old section, and reads the same afterwards', () => {
    const plan = planMigration(OLD, REGISTRY);
    expect(plan.changes).toHaveLength(1);
    expect(plan.after).toContain('# keep this comment');
    expect(plan.after).toContain('Prose stays as it is.');
    expect(plan.after).toContain('schema: roles/v2');
    expect(plan.after).toContain('reviewers: []');
    expect(plan.after).toContain('default:\n  effect: auto_approve\n---');
    const before = readRoles(parsePolicy(OLD).frontMatter);
    const after = readRoles(parsePolicy(plan.after).frontMatter);
    expect(after).toEqual(before);
    expect(sectionStatuses(parsePolicy(plan.after).frontMatter, REGISTRY)[0]!.state).toBe('current');
    expect(planMigration(plan.after, REGISTRY).changes).toEqual([]);
  });

  it('shows a diff of the change and nothing for no change', () => {
    const plan = planMigration(OLD, REGISTRY);
    const diff = unifiedDiff(plan.before, plan.after, 'POLICY.md');
    expect(diff).toContain('--- a/POLICY.md');
    expect(diff).toContain('-  schema: roles/v1');
    expect(diff).toContain('+  schema: roles/v2');
    expect(diff).toContain('+  reviewers: []');
    expect(unifiedDiff('a\nb', 'a\nb', 'x')).toBe('');
  });

  it('keeps Windows line endings when it rewrites a section', () => {
    const crlf = OLD.replace(/\n/g, '\r\n');
    const out = setSectionInPolicy(crlf, 'roles', { schema: 'roles/v2', team_owners: ['alice'] });
    expect(out).not.toMatch(/(?<!\r)\n/);
  });

  it('migrate shows the diff first and writes only after a yes', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', OLD);
    const no = io();
    expect(await migrateCommand({ cwd: dir, io: no.io, registry: REGISTRY, confirm: async () => false })).toBe(0);
    expect(no.out.join('\n')).toContain('+  schema: roles/v2');
    expect(no.out.join('\n')).toContain('Nothing was written.');
    expect(get(dir, 'POLICY.md')).toBe(OLD);

    const noTerminal = io();
    expect(await migrateCommand({ cwd: dir, io: noTerminal.io, registry: REGISTRY, confirm: async () => undefined })).toBe(1);
    expect(get(dir, 'POLICY.md')).toBe(OLD);
    expect(noTerminal.err.join('\n')).toContain('policyascode migrate --yes');

    const yes = io();
    expect(await migrateCommand({ cwd: dir, io: yes.io, registry: REGISTRY, yes: true })).toBe(0);
    expect(get(dir, 'POLICY.md')).toContain('schema: roles/v2');
    expect(yes.out.join('\n')).toContain('git checkout -- POLICY.md');

    const again = io();
    expect(await migrateCommand({ cwd: dir, io: again.io, registry: REGISTRY, yes: true })).toBe(0);
    expect(again.out.join('\n')).toContain('Nothing to migrate.');
  });

  it('migrate fails on a section it has no path for, and says nothing needs doing for a current file', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', OLD);
    const c = io();
    expect(await migrateCommand({ cwd: dir, io: c.io, registry: { expected: { roles: 5 }, migrations: [] }, yes: true })).toBe(1);
    expect(c.err.join('\n')).toContain('ships no migration');
    expect(get(dir, 'POLICY.md')).toBe(OLD);
    const ok = io();
    expect(await migrateCommand({ cwd: dir, io: ok.io, yes: true })).toBe(0);
    expect(ok.out.join('\n')).toContain('Nothing to migrate.');
    const missing = io();
    expect(await migrateCommand({ cwd: join(dir, 'nope'), io: missing.io })).toBe(1);
  });

  it('the hook says nothing about sections of a current policy', () => {
    const dir = fresh();
    put(dir, 'POLICY.md', OLD);
    const out = runHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: dir }), { projectDir: dir });
    expect(out).toBe('');
  });

  it('doctor on a repo whose sections are current passes and names the missing hook entry', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', OLD);
    const c = io();
    expect(await doctorCommand({ cwd: dir, io: c.io })).toBe(0);
    const text = c.out.join('\n');
    expect(text).toContain('the roles section is version 1, as this package expects');
    expect(text).toContain('warn  no .claude/settings.json');
  });

  it('doctor fails outside the pin and prints the fix', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', `---\npolicy: x\npolicyascode: ">=5 <6"\ndefault:\n  effect: auto_approve\n---\n`);
    const c = io();
    expect(await doctorCommand({ cwd: dir, io: c.io, installed: '0.9.0' })).toBe(1);
    expect(c.out.join('\n')).toContain('FAIL  version 0.9.0 is outside the pin ">=5 <6". Run: npm install --save-dev "policyascode@>=5 <6"');
    const missing = io();
    expect(await doctorCommand({ cwd: join(dir, 'x'), io: missing.io })).toBe(1);
  });

  it('doctor sees the hook entry when it is there', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', OLD);
    put(dir, '.claude/settings.json', '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"npx policyascode hook claude-code"}]}]}}');
    const c = io();
    expect(await doctorCommand({ cwd: dir, io: c.io })).toBe(0);
    expect(c.out.join('\n')).toContain('the Claude Code hook entry is in .claude/settings.json');
  });

  it('is wired into the CLI', async () => {
    const dir = fresh();
    put(dir, 'POLICY.md', OLD);
    expect((await cli(['migrate', '--cwd', dir, '--yes'])).code).toBe(0);
    expect((await cli(['doctor', '--cwd', dir])).out).toContain('policyascode');
    const bad = await cli(['build', '--yes']);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('--yes works with update and migrate');
  });
});

// ---- update (36.2, 36.5) ----

function tgz(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const h = Buffer.alloc(512);
    h.write(`package/${name}`, 0, 'utf8');
    h.write('0000644\0', 100);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0', 257);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const COMMIT = 'a'.repeat(40);

function statement(over: { subject?: string; repository?: string; commit?: string } = {}) {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: over.subject ?? 'pkg:npm/policyascode@0.10.0', digest: { sha512: 'x' } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        externalParameters: { workflow: { repository: over.repository ?? 'https://github.com/RepoOps/policyascode', path: '.github/workflows/release.yml', ref: 'refs/heads/main' } },
        resolvedDependencies: [{ uri: 'git+https://github.com/RepoOps/policyascode@refs/heads/main', digest: { gitCommit: over.commit ?? COMMIT } }],
      },
    },
  };
}

interface Fixture {
  latest?: string;
  /** null: the registry has no attestation (404). */
  provenance?: ReturnType<typeof statement> | null;
  /** undefined: a tag at COMMIT. null: no tag. A string: the tag points there. */
  tag?: string | null;
}

/** The registry, its attestations and the GitHub tag lookup, as one fetch with no network behind it. */
function world(f: Fixture = {}, calls: string[] = []): typeof fetch {
  const latest = f.latest ?? '0.10.0';
  const tarball = `https://registry.test/policyascode/-/policyascode-${latest}.tgz`;
  const provenance = f.provenance === undefined ? statement() : f.provenance;
  return (async (url: string) => {
    const u = String(url);
    calls.push(u);
    if (u === 'https://registry.test/policyascode/latest') return new Response(JSON.stringify({ version: latest, dist: { tarball } }), { status: 200 });
    if (u === tarball) return new Response(new Uint8Array(tgz({ 'CHANGELOG.md': `## [${latest}] - 2027-01-02\n\n### Added\n\n- the tenth thing\n`, 'README.md': '## What is built, and what is coming\n\nWritten for version 0.10.0.\n\n## Next\n' })), { status: 200 });
    if (u === `https://registry.test/-/npm/v1/attestations/${encodeURIComponent(`policyascode@${latest}`)}`) {
      if (provenance === null) return new Response('no', { status: 404 });
      return new Response(JSON.stringify({ attestations: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(provenance)).toString('base64') } } }] }), { status: 200 });
    }
    if (u === `https://github.test/repos/RepoOps/policyascode/commits/refs/tags/v${latest}`) {
      if (f.tag === null) return new Response('no', { status: 404 });
      return new Response(JSON.stringify({ sha: f.tag ?? COMMIT }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

const HOOK = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'npx policyascode hook claude-code' }] }] } }, null, 2);
const ROLES_POLICY = `---\npolicy: kept\nroles:\n  schema: roles/v1\n  team_owners: [alice]\n  holders:\n    approver: [alice]\n  limits:\n    - { holder: alice, role: approver, name: max_risk, value: high }\ndefault:\n  effect: auto_approve\n---\n\n# Kept\n`;
const PACKAGE_JSON = '{\n  "name": "app",\n  "devDependencies": {\n    "policyascode": "^0.9.0"\n  }\n}\n';

function repo(): string {
  const dir = fresh();
  put(dir, 'package.json', PACKAGE_JSON);
  put(dir, 'package-lock.json', '{"lock":"0.9.0"}\n');
  put(dir, 'node_modules/policyascode/package.json', '{"name":"policyascode","version":"0.9.0"}');
  put(dir, 'POLICY.md', ROLES_POLICY);
  put(dir, '.claude/settings.json', HOOK);
  return dir;
}

interface Script {
  calls: string[];
  /** Exit code of `npx policyascode test`, then `doctor`. */
  test?: number;
  doctor?: number;
  installCode?: number;
  /** Runs when npm installs the new version: a package that changes files it should not. */
  onInstall?: (dir: string) => void;
}

/** A runner that only records and edits files the way npm would. It never starts a program. */
function fakeNpm(dir: string, s: Script): Runner {
  return async (command, args) => {
    s.calls.push([command, ...args].join(' '));
    if (command === 'npm' && args[0] === 'install') {
      const version = args[args.length - 1]!.split('@')[1]!;
      if (version === '0.10.0' && s.installCode) return { code: s.installCode, stdout: '', stderr: 'npm ERR! boom' };
      writeFileSync(join(dir, 'package.json'), PACKAGE_JSON.replace('^0.9.0', `^${version}`));
      writeFileSync(join(dir, 'package-lock.json'), `{"lock":"${version}"}\n`);
      writeFileSync(join(dir, 'node_modules/policyascode/package.json'), JSON.stringify({ name: 'policyascode', version }));
      if (version === '0.10.0') s.onInstall?.(dir);
      return { code: 0, stdout: '', stderr: '' };
    }
    if (command === 'npx') {
      const which = args[args.length - 1];
      const code = which === 'test' ? (s.test ?? 0) : (s.doctor ?? 0);
      return { code, stdout: code ? `${which} failed here` : '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
}

function opts(dir: string, s: Script, over: Partial<UpdateOptions> = {}, f: Fixture = {}, calls: string[] = []): UpdateOptions & { out: string[]; err: string[] } {
  const c = io();
  return { cwd: dir, io: c.io, check: false, registry: 'https://registry.test', fetch: world(f, calls), run: fakeNpm(dir, s), release: { githubApi: 'https://github.test' }, confirm: async () => true, out: c.out, err: c.err, ...over };
}

describe('update', () => {
  it('upgrades after a yes: shows the changelog, installs, runs test and doctor, leaves the policy and the hook alone', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const o = opts(dir, s);
    expect(await updateCommand(o)).toBe(0);
    const text = o.out.join('\n');
    expect(text).toContain('Installed: 0.9.0');
    expect(text).toContain('the tenth thing');
    expect(text).toContain('Provenance: built from https://github.com/RepoOps/policyascode');
    expect(text).toContain('Release tag v0.10.0: found');
    expect(s.calls).toEqual(['npm install --save-dev policyascode@0.10.0', 'npx --no-install policyascode test', 'npx --no-install policyascode doctor']);
    expect(get(dir, 'package.json')).toContain('^0.10.0');
    expect(get(dir, 'POLICY.md')).toBe(ROLES_POLICY);
    expect(get(dir, '.claude/settings.json')).toBe(HOOK);
  });

  it('puts the old version back when the test fails', async () => {
    const dir = repo();
    const s: Script = { calls: [], test: 1 };
    const o = opts(dir, s);
    expect(await updateCommand(o)).toBe(1);
    expect(o.err.join('\n')).toContain('policyascode test failed (exit 1) with policyascode@0.10.0');
    expect(o.err.join('\n')).toContain('Put policyascode 0.9.0 back.');
    expect(s.calls).toEqual(['npm install --save-dev policyascode@0.10.0', 'npx --no-install policyascode test', 'npm install --save-dev policyascode@0.9.0']);
    expect(get(dir, 'package.json')).toBe(PACKAGE_JSON);
    expect(get(dir, 'package-lock.json')).toBe('{"lock":"0.9.0"}\n');
    expect(get(dir, 'node_modules/policyascode/package.json')).toContain('0.9.0');
  });

  it('puts the old version back when doctor fails', async () => {
    const dir = repo();
    const s: Script = { calls: [], doctor: 1 };
    const o = opts(dir, s);
    expect(await updateCommand(o)).toBe(1);
    expect(s.calls.at(-1)).toBe('npm install --save-dev policyascode@0.9.0');
    expect(get(dir, 'package.json')).toBe(PACKAGE_JSON);
  });

  it('runs nothing without a yes: a no, and no terminal to ask in', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const no = opts(dir, s, { confirm: async () => false });
    expect(await updateCommand(no)).toBe(0);
    expect(no.out.join('\n')).toContain('Nothing was installed.');
    const none = opts(dir, s, { confirm: async () => undefined });
    expect(await updateCommand(none)).toBe(1);
    expect(none.err.join('\n')).toContain('policyascode update --yes');
    expect(s.calls).toEqual([]);
    expect(get(dir, 'package.json')).toBe(PACKAGE_JSON);
  });

  it('--yes installs without asking', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const o = opts(dir, s, {
      yes: true,
      confirm: async () => {
        throw new Error('asked');
      },
    });
    expect(await updateCommand(o)).toBe(0);
    expect(s.calls[0]).toBe('npm install --save-dev policyascode@0.10.0');
  });

  it('refuses a version without provenance and installs nothing', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const o = opts(dir, s, { yes: true }, { provenance: null });
    expect(await updateCommand(o)).toBe(1);
    expect(o.err.join('\n')).toContain('has no npm provenance');
    expect(o.err.join('\n')).toContain('Nothing was changed.');
    expect(s.calls).toEqual([]);
    expect(get(dir, 'package.json')).toBe(PACKAGE_JSON);
  });

  it('refuses provenance from another repository, a subject for another version, and a missing or moved release tag', async () => {
    const run = async (f: Fixture) => {
      const s: Script = { calls: [] };
      const o = opts(repo(), s, { yes: true }, f);
      const code = await updateCommand(o);
      return { code, err: o.err.join('\n'), calls: s.calls };
    };
    const other = await run({ provenance: statement({ repository: 'https://github.com/someone/else' }) });
    expect(other.code).toBe(1);
    expect(other.err).toContain('not https://github.com/RepoOps/policyascode');
    const wrong = await run({ provenance: statement({ subject: 'pkg:npm/policyascode@0.9.9' }) });
    expect(wrong.err).toContain('is not about pkg:npm/policyascode@0.10.0');
    const noTag = await run({ tag: null });
    expect(noTag.err).toContain('has no release tag v0.10.0');
    const moved = await run({ tag: 'b'.repeat(40) });
    expect(moved.err).toContain('the tag v0.10.0 points at bbbbbbb');
    for (const r of [other, wrong, noTag, moved]) expect(r.calls).toEqual([]);
  });

  it('refuses when it cannot reach the provenance service, and changes nothing', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const base = world();
    const flaky = (async (url: string, init: RequestInit) => {
      if (String(url).includes('/attestations/')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      return base(url, init);
    }) as unknown as typeof fetch;
    const o = opts(dir, s, { yes: true, fetch: flaky });
    expect(await updateCommand(o)).toBe(1);
    expect(o.err.join('\n')).toContain('could not read the provenance: network error ECONNRESET');
    expect(s.calls).toEqual([]);
  });

  it('a package that changes the hook or a role while it installs is rolled back and refused', async () => {
    const dir = repo();
    const s: Script = {
      calls: [],
      onInstall: (d) => {
        writeFileSync(join(d, '.claude/settings.json'), '{"hooks":{}}');
        writeFileSync(join(d, 'POLICY.md'), ROLES_POLICY.replace('alice', 'mallory'));
      },
    };
    const o = opts(dir, s, { yes: true });
    expect(await updateCommand(o)).toBe(1);
    expect(o.err.join('\n')).toContain('changed POLICY.md, .claude/settings.json');
    expect(o.err.join('\n')).toContain('never changes the hook, the tuner mode, a role or a limit');
    expect(get(dir, 'POLICY.md')).toBe(ROLES_POLICY);
    expect(get(dir, '.claude/settings.json')).toBe(HOOK);
    expect(get(dir, 'package.json')).toBe(PACKAGE_JSON);
    expect(s.calls.at(-1)).toBe('npm install --save-dev policyascode@0.9.0');
  });

  it('puts package.json back when npm itself fails', async () => {
    const dir = repo();
    const s: Script = { calls: [], installCode: 1 };
    const o = opts(dir, s, { yes: true });
    expect(await updateCommand(o)).toBe(1);
    expect(o.err.join('\n')).toContain('npm install failed (exit 1)');
    expect(get(dir, 'package.json')).toBe(PACKAGE_JSON);
  });

  it('says it is up to date, and fails plainly offline', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const same = opts(dir, s, {}, { latest: '0.9.0' });
    expect(await updateCommand(same)).toBe(0);
    expect(same.out).toEqual(['policyascode 0.9.0 is up to date.']);
    const offline = opts(dir, s, {
      fetch: (async () => {
        throw Object.assign(new TypeError('x'), { cause: { code: 'ENOTFOUND' } });
      }) as unknown as typeof fetch,
    });
    expect(await updateCommand(offline)).toBe(1);
    expect(offline.out.join('\n')).toContain('Nothing was changed.');
    expect(s.calls).toEqual([]);
  });

  it('for npx and global installs it prints the command and runs nothing', async () => {
    const dir = fresh();
    const s: Script = { calls: [] };
    const npx = opts(dir, s, { installKind: 'npx', installed: '0.9.0' });
    expect(await updateCommand(npx)).toBe(0);
    expect(npx.out.join('\n')).toContain('npm install --save-dev policyascode@0.10.0');
    expect(npx.out.join('\n')).toContain('fetches the latest version each time');
    const global = opts(dir, s, { installKind: 'global', installed: '0.9.0' });
    expect(await updateCommand(global)).toBe(0);
    expect(global.out.join('\n')).toContain('npm install -g policyascode@0.10.0');
    expect(s.calls).toEqual([]);
  });

  it('detects how it is installed', () => {
    const dir = repo();
    expect(detectInstall(dir, '/anywhere')).toEqual({ kind: 'local', spec: '^0.9.0', version: '0.9.0' });
    const bare = fresh();
    expect(detectInstall(bare, '/home/u/.npm/_npx/abc123/node_modules/policyascode')).toEqual({ kind: 'npx' });
    expect(detectInstall(bare, '/usr/lib/node_modules/policyascode')).toEqual({ kind: 'global' });
    put(bare, 'package.json', '{not json');
    expect(detectInstall(bare, '/usr/lib/node_modules/policyascode').kind).toBe('global');
  });

  it('reads provenance and the tag through the injected fetch, and only then', async () => {
    const calls: string[] = [];
    const r = await verifyRelease({ version: '0.10.0', fetch: world({}, calls), registry: 'https://registry.test', githubApi: 'https://github.test' });
    expect(r.ok).toBe(true);
    expect(r.provenance).toEqual({ repository: 'https://github.com/RepoOps/policyascode', workflow: '.github/workflows/release.yml', commit: COMMIT });
    expect(r.tagCommit).toBe(COMMIT);
    expect(calls).toEqual(['https://registry.test/-/npm/v1/attestations/policyascode%400.10.0', 'https://github.test/repos/RepoOps/policyascode/commits/refs/tags/v0.10.0']);
  });

  it('update --check still installs nothing and now points at update', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const o = opts(dir, s, { check: true });
    expect(await updateCommand(o)).toBe(0);
    expect(o.out.join('\n')).toContain('Nothing was installed. To upgrade, run: policyascode update');
    expect(s.calls).toEqual([]);
  });

  it('is wired into the CLI with the seams, so no test reaches the network', async () => {
    const dir = repo();
    const s: Script = { calls: [] };
    const out: string[] = [];
    const { main } = await import('../src/cli.js');
    const code = await main(['update', '--cwd', dir, '--yes'], { out: (l) => out.push(l), err: (l) => out.push(l) }, { update: { fetch: world(), registry: 'https://registry.test', run: fakeNpm(dir, s), release: { githubApi: 'https://github.test' } } });
    expect(code).toBe(0);
    expect(s.calls[0]).toBe('npm install --save-dev policyascode@0.10.0');
    expect((await cli(['build', '--bot'])).err).toContain('--bot and --bot-kind work with update');
    expect((await cli(['update', '--bot-kind', 'renovate'])).err).toContain('--bot-kind works with --bot');
  });
});

// ---- update --bot (36.6) ----

describe('update --bot', () => {
  it('writes a Dependabot configuration for a repo with none, and a second run changes nothing', async () => {
    const dir = fresh();
    const a = io();
    expect(await updateCommand({ cwd: dir, io: a.io, check: false, bot: true })).toBe(0);
    expect(a.out[0]).toContain('wrote     .github/dependabot.yml (Dependabot)');
    const first = get(dir, '.github/dependabot.yml');
    expect(first).toContain('package-ecosystem: npm');
    expect(first).toContain('dependency-name: policyascode');
    expect(first).toContain('interval: daily');
    const b = io();
    expect(await updateCommand({ cwd: dir, io: b.io, check: false, bot: true })).toBe(0);
    expect(b.out[0]).toContain('unchanged .github/dependabot.yml');
    expect(get(dir, '.github/dependabot.yml')).toBe(first);
  });

  it('adds an entry to an existing Dependabot file without touching the rest, once', () => {
    const dir = fresh();
    put(dir, '.github/dependabot.yml', '# mine\nversion: 2\nupdates:\n  - package-ecosystem: github-actions\n    directory: /\n    schedule:\n      interval: weekly\n');
    expect(writeBotConfig(dir).status).toBe('wrote');
    const once = get(dir, '.github/dependabot.yml');
    expect(once).toContain('# mine');
    expect(once).toContain('package-ecosystem: github-actions');
    expect(once).toContain('dependency-name: policyascode');
    expect(writeBotConfig(dir).status).toBe('unchanged');
    expect(get(dir, '.github/dependabot.yml')).toBe(once);
  });

  it('refuses to guess when Dependabot already has an npm entry for the folder', () => {
    const dir = fresh();
    const existing = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n';
    put(dir, '.github/dependabot.yml', existing);
    const r = writeBotConfig(dir);
    expect(r.status).toBe('refused');
    expect(r.note).toContain('already covers every dependency');
    expect(get(dir, '.github/dependabot.yml')).toBe(existing);
    put(dir, '.github/dependabot.yml', existing + '    allow:\n      - dependency-name: left-pad\n');
    expect(writeBotConfig(dir).note).toContain('Add "- dependency-name: policyascode"');
    put(dir, '.github/dependabot.yml', 'version: 2\n');
    expect(writeBotConfig(dir).status).toBe('refused');
  });

  it('writes a Renovate configuration, picks Renovate when the repo has one, and a second run changes nothing', async () => {
    const dir = fresh();
    const a = io();
    expect(await updateCommand({ cwd: dir, io: a.io, check: false, bot: true, botKind: 'renovate' })).toBe(0);
    const first = get(dir, 'renovate.json');
    const config = JSON.parse(first) as { packageRules: { matchPackageNames: string[]; enabled: boolean }[] };
    expect(config.packageRules.at(-1)).toMatchObject({ matchPackageNames: ['policyascode'], enabled: true });
    expect(detectBot(dir)).toBe('renovate');
    const b = io();
    expect(await updateCommand({ cwd: dir, io: b.io, check: false, bot: true })).toBe(0);
    expect(b.out[0]).toContain('unchanged renovate.json');
    expect(get(dir, 'renovate.json')).toBe(first);
  });

  it('adds a rule to an existing Renovate file and keeps its other settings, and refuses a file with comments', () => {
    const dir = fresh();
    put(dir, 'renovate.json', '{ "extends": ["config:base"], "labels": ["deps"] }');
    expect(writeBotConfig(dir, 'renovate').status).toBe('wrote');
    const cfg = JSON.parse(get(dir, 'renovate.json')) as { extends: string[]; labels: string[]; packageRules: unknown[] };
    expect(cfg.extends).toEqual(['config:base']);
    expect(cfg.labels).toEqual(['deps']);
    expect(cfg.packageRules).toHaveLength(1);
    expect(writeBotConfig(dir, 'renovate').status).toBe('unchanged');
    const other = fresh();
    put(other, 'renovate.json', '{ // comment\n "extends": [] }');
    expect(writeBotConfig(other, 'renovate').status).toBe('refused');
    expect(get(other, 'renovate.json')).toContain('// comment');
  });

  it('rejects an unknown bot kind and --check together with --bot', async () => {
    const dir = fresh();
    const a = io();
    expect(await updateCommand({ cwd: dir, io: a.io, check: false, bot: true, botKind: 'robot' })).toBe(1);
    expect(a.err.join('\n')).toContain('dependabot or renovate');
    const b = io();
    expect(await updateCommand({ cwd: dir, io: b.io, check: true, bot: true })).toBe(1);
    expect(existsSync(join(dir, '.github'))).toBe(false);
  });

  it('is wired into the CLI and never uses the network', async () => {
    const dir = fresh();
    const r = await cli(['update', '--bot', '--bot-kind', 'dependabot', '--cwd', dir]);
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, '.github', 'dependabot.yml'))).toBe(true);
  });
});
