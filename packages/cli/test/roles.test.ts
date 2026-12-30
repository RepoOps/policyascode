import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { initCommand } from '../src/commands/init.js';
import { rolesCommand, type RolesCommandOptions } from '../src/commands/roles.js';
import { workCommand } from '../src/commands/work.js';
import { parsePolicy } from '../src/parse/index.js';
import { validateParsed } from '../src/schema/index.js';
import { guardPolicyWrite } from '../src/roles/guard.js';
import { permissionOf, type PullRequestChange, type PullRequestOpener, type RolesGithub } from '../src/roles/github.js';
import {
  analyze, branchRuleset, checkRoles, codeOwners, handoff, readRoles, renderRoles, requireRole, setCodeowners, setRolesInPolicy, startingRoles, ROLE_IDS,
  type Collaborator, type Permission,
} from '../src/roles/index.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

/** A GitHub that answers from memory: the signed-in user and who has which permission. */
const fakeGh = (login: string | null, people: Record<string, Permission> | null): RolesGithub => ({
  currentLogin: () => login,
  collaborators: () => (people ? Object.entries(people).map(([l, permission]): Collaborator => ({ login: l, permission })) : null),
});
const noPulls = (): PullRequestOpener & { made: PullRequestChange[] } => {
  const made: PullRequestChange[] = [];
  return { made, open: (_cwd, change) => (made.push(change), { url: 'https://github.com/o/r/pull/1' }) };
};
const sink = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, text: () => out.join('\n'), errText: () => err.join('\n') };
};

/** A fresh repo whose POLICY.md init wrote with the named user holding every role. */
function repo(login: string | null = 'alice'): string {
  const dir = tempDir();
  const s = sink();
  initCommand({ cwd: dir, io: s.io, repoOnly: true, github: fakeGh(login, null) });
  return dir;
}

async function roles(dir: string, sub: RolesCommandOptions['sub'], args: string[], gh: RolesGithub, extra: Partial<RolesCommandOptions> = {}) {
  const s = sink();
  const code = await rolesCommand({ cwd: dir, io: s.io, sub, args, github: gh, today: '2026-12-30', ...extra });
  return { code, out: s.text(), err: s.errText() };
}

const ALICE_ADMIN: Record<string, Permission> = { alice: 'admin' };

describe('init writes the roles section', () => {
  it('gives every role to the person signed in to GitHub, prints the table and the command for a second holder', () => {
    const dir = tempDir();
    try {
      const s = sink();
      expect(initCommand({ cwd: dir, io: s.io, repoOnly: true, github: fakeGh('alice', null) })).toBe(0);
      const parsed = parsePolicy(read(dir, 'POLICY.md'));
      const r = readRoles(parsed.frontMatter)!;
      expect(r.team_owners).toEqual(['alice']);
      for (const id of ROLE_IDS) expect(r.holders[id]).toEqual(['alice']);
      expect(s.text()).toContain('every role is held by alice');
      expect(s.text()).toContain('team owner');
      expect(s.text()).toContain('policyascode roles assign <github-login> <role>');
      expect(validateParsed(parsed).filter((d) => d.severity !== 'warning')).toEqual([]);
    } finally {
      cleanup(dir);
    }
  });

  it('a second run changes nothing', () => {
    const dir = repo();
    try {
      const before = read(dir, 'POLICY.md');
      const s = sink();
      initCommand({ cwd: dir, io: s.io, repoOnly: true, github: fakeGh('bob', null) });
      expect(read(dir, 'POLICY.md')).toBe(before);
      expect(s.text()).toMatch(/already exists/);
    } finally {
      cleanup(dir);
    }
  });

  it('with no GitHub sign-in it writes the section with no holders and says how to fill it in', () => {
    const dir = tempDir();
    try {
      const s = sink();
      initCommand({ cwd: dir, io: s.io, repoOnly: true, github: fakeGh(null, null) });
      const r = readRoles(parsePolicy(read(dir, 'POLICY.md')).frontMatter)!;
      expect(r.team_owners).toEqual([]);
      expect(s.text()).toContain('no GitHub sign-in was found');
      expect(s.text()).toContain('roles assign <github-login> team-owner');
      const d = validateParsed(parsePolicy(read(dir, 'POLICY.md')));
      expect(d.filter((x) => x.severity === 'error')).toEqual([]);
      expect(d.some((x) => x.code === 'roles/no-owner')).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('through the CLI reads the login from POLICYASCODE_GITHUB_USER and never calls gh', async () => {
    const dir = tempDir();
    const was = process.env.POLICYASCODE_GITHUB_USER;
    process.env.POLICYASCODE_GITHUB_USER = 'carol';
    try {
      const r = await cli(['init', '--repo-only', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(read(dir, 'POLICY.md')).toContain('team_owners: [carol]');
    } finally {
      if (was === undefined) delete process.env.POLICYASCODE_GITHUB_USER;
      else process.env.POLICYASCODE_GITHUB_USER = was;
      cleanup(dir);
    }
  });
});

describe('the roles section in the validator', () => {
  const file = (body: string, spec = '0.2') => `---\npolicy: t\nspec: "${spec}"\n${body}---\n`;
  const good = 'roles:\n  schema: roles/v1\n  team_owners: [alice]\n  holders:\n    approver: [alice, bob]\n';
  const codes = (src: string, forPush = false) => validateParsed(parsePolicy(src), { forPush }).map((d) => d.code);

  it('accepts a good section in a 0.1 and a 0.2 file', () => {
    expect(codes(file(good, '0.1'))).not.toContain('roles/section');
    expect(codes(file(good))).not.toContain('roles/section');
  });
  it.each([
    ['an unknown role', good + '    boss: [alice]\n'],
    ['a name that is not a login', good.replace('bob', 'not a login')],
    ['a login listed twice', good.replace('[alice, bob]', '[alice, Alice]')],
    ['a wrong schema', good.replace('roles/v1', 'roles/v2')],
    ['no holders', 'roles:\n  schema: roles/v1\n  team_owners: [alice]\n'],
    ['an item for an unknown role', good + '  items:\n    - { id: pr-1, holder: alice, role: boss, title: x }\n'],
    ['an unknown field', good + '  extra: 1\n'],
  ])('refuses %s', (_name, body) => {
    expect(codes(file(body))).toContain('roles/section');
  });
  it('says the hub does not read the section yet when checking for a push', () => {
    expect(codes(file(good), true)).toContain('push/roles');
    expect(codes(file(good))).not.toContain('push/roles');
  });
  it('policy.schema.json is the same file the site serves', () => {
    const root = join(import.meta.dirname, '..', '..', '..');
    for (const [site, pkg] of [['schema/v0.2.json', 'policy.schema.json'], ['schema/v0.1.json', 'policy.schema.v0.1.json']] as const) {
      expect(readFileSync(join(root, 'site/public', site), 'utf8')).toBe(readFileSync(join(root, 'packages/cli', pkg), 'utf8'));
    }
  });
  it('rendering and reading give the same section back', () => {
    const r = startingRoles('alice');
    r.items.push({ id: 'pr-12', holder: 'alice', role: 'approver', title: 'Merge: the "plan" page' });
    r.limits.push({ holder: 'alice', role: 'approver', name: 'max_risk', value: 'medium' });
    r.notify.push({ holder: 'alice', role: 'approver', on: 'approval_waiting', via: 'email' });
    const parsed = parsePolicy(file(renderRoles(r) + '\n'));
    expect(checkRoles(parsed.frontMatter.roles)).toEqual([]);
    expect(readRoles(parsed.frontMatter)).toEqual(r);
  });
  it('setRolesInPolicy changes only the roles block', () => {
    const src = `---\npolicy: t\n# keep me\nroles:\n  schema: roles/v1\n  team_owners: [alice]\n  holders:\n    approver: [alice]\ndefault:\n  effect: auto_approve\n---\n\n# Body\n`;
    const r = readRoles(parsePolicy(src).frontMatter)!;
    r.holders.approver.push('bob');
    const out = setRolesInPolicy(src, r);
    expect(out).toContain('# keep me');
    expect(out).toContain('default:\n  effect: auto_approve\n---\n\n# Body\n');
    expect(readRoles(parsePolicy(out).frontMatter)!.holders.approver).toEqual(['alice', 'bob']);
  });
});

describe('roles lists roles, permissions and gaps', () => {
  it('maps GitHub role names to permissions', () => {
    expect(permissionOf('admin')).toBe('admin');
    expect(permissionOf('Triage')).toBe('triage');
    expect(permissionOf('custom-role')).toBe('read');
  });

  it('shows each case: admin, write and triage collaborators, a member with no role and a holder who lost access', async () => {
    const dir = repo();
    try {
      const text = read(dir, 'POLICY.md');
      const r = readRoles(parsePolicy(text).frontMatter)!;
      r.holders.approver.push('dave');
      writeFileSync(join(dir, 'POLICY.md'), setRolesInPolicy(text, r));
      const got = await roles(dir, 'list', [], fakeGh('alice', { alice: 'admin', bob: 'write', carol: 'triage' }));
      expect(got.code).toBe(0);
      expect(got.out).toContain('team owner');
      expect(got.out).toContain('alice (admin)');
      expect(got.out).toMatch(/dave holds approver but has no access to the repo/);
      expect(got.out).toMatch(/bob has write access and holds no role/);
      expect(got.out).not.toMatch(/carol has/);
      expect(got.out).toMatch(/governor has one holder \(alice\); 2 are advised, not required/);
    } finally {
      cleanup(dir);
    }
  });

  it('reports a role with no holder, and that triage access is too low to hold a deciding role', () => {
    const r = startingRoles('alice');
    r.holders.sponsor = [];
    r.holders['context-steward'] = ['carol'];
    const report = analyze(r, [{ login: 'alice', permission: 'admin' }, { login: 'carol', permission: 'triage' }]);
    const kinds = report.gaps.map((g) => `${g.kind}:${g.role ?? g.login}`);
    expect(kinds).toContain('no-holder:sponsor');
    expect(kinds).toContain('lost-access:context-steward');
    expect(kinds).toContain('no-holder:context-steward');
    expect(report.rows.find((x) => x.id === 'team-owner')!.needs).toBe('admin');
    expect(report.rows.find((x) => x.id === 'sponsor')!.needs).toBe('write');
  });

  it('says so when GitHub cannot be read and checks no permission', async () => {
    const dir = repo();
    try {
      const got = await roles(dir, 'list', [], fakeGh('alice', null));
      expect(got.out).toContain('GitHub could not be read');
      expect(got.out).not.toMatch(/no access to the repo|holds no role/);
    } finally {
      cleanup(dir);
    }
  });

  it('prints JSON', async () => {
    const dir = repo();
    try {
      const got = await roles(dir, 'list', [], fakeGh('alice', ALICE_ADMIN), { json: true });
      const j = JSON.parse(got.out) as { schema: string; checked: boolean };
      expect(j.schema).toBe('policyascode-roles/v1');
      expect(j.checked).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('has no roles section: says how to start', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: t\n---\n');
      const got = await roles(dir, 'list', [], fakeGh('alice', null));
      expect(got.code).toBe(1);
      expect(got.err).toContain('no roles section');
    } finally {
      cleanup(dir);
    }
  });
});

describe('assign, unassign and handoff', () => {
  const people: Record<string, Permission> = { alice: 'admin', bob: 'write', carol: 'triage', dan: 'write' };

  it('assign gives a write member a role and opens a pull request on POLICY.md', async () => {
    const dir = repo();
    try {
      const pulls = noPulls();
      const got = await roles(dir, 'assign', ['bob', 'approver'], fakeGh('alice', people), { pulls });
      expect(got.code).toBe(0);
      expect(got.out).toContain('opened https://github.com/o/r/pull/1');
      expect(pulls.made).toHaveLength(1);
      const change = pulls.made[0]!;
      expect(Object.keys(change.files)).toEqual(['POLICY.md']);
      expect(readRoles(parsePolicy(change.files['POLICY.md']!).frontMatter)!.holders.approver).toEqual(['alice', 'bob']);
      expect(read(dir, 'POLICY.md')).not.toContain('bob');
    } finally {
      cleanup(dir);
    }
  });

  it('refuses a triage member a deciding role and changes nothing', async () => {
    const dir = repo();
    try {
      const before = read(dir, 'POLICY.md');
      const pulls = noPulls();
      const got = await roles(dir, 'assign', ['carol', 'approver'], fakeGh('alice', people), { pulls, noPr: true });
      expect(got.code).toBe(1);
      expect(got.err).toContain('carol has triage access');
      expect(got.err).toContain('needs write');
      expect(pulls.made).toHaveLength(0);
      expect(read(dir, 'POLICY.md')).toBe(before);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses someone who is not a collaborator, and the team owner role to someone without admin', async () => {
    const dir = repo();
    try {
      let got = await roles(dir, 'assign', ['zed', 'sponsor'], fakeGh('alice', people), { noPr: true });
      expect(got.err).toContain('zed has no access');
      got = await roles(dir, 'assign', ['bob', 'team-owner'], fakeGh('alice', people), { noPr: true });
      expect(got.err).toContain('bob has write access');
      expect(got.err).toContain('needs admin');
    } finally {
      cleanup(dir);
    }
  });

  it('giving a write member the governor role names them a code owner in the same pull request', async () => {
    const dir = repo();
    try {
      const pulls = noPulls();
      await roles(dir, 'assign', ['bob', 'governor'], fakeGh('alice', people), { pulls });
      const change = pulls.made[0]!;
      expect(Object.keys(change.files).sort()).toEqual(['.github/CODEOWNERS', 'POLICY.md']);
      expect(change.files['.github/CODEOWNERS']).toContain('POLICY.md @alice @bob');
    } finally {
      cleanup(dir);
    }
  });

  it('assign all gives the six roles, and a second identical assign changes nothing', async () => {
    const dir = repo();
    try {
      await roles(dir, 'assign', ['bob', 'all'], fakeGh('alice', people), { noPr: true });
      const now = readRoles(parsePolicy(read(dir, 'POLICY.md')).frontMatter)!;
      for (const id of ROLE_IDS) expect(now.holders[id]).toEqual(['alice', 'bob']);
      const before = read(dir, 'POLICY.md');
      const again = await roles(dir, 'assign', ['bob', 'all'], fakeGh('alice', people), { noPr: true });
      expect(read(dir, 'POLICY.md')).toBe(before);
      expect(again.out).toContain('nothing to change');
    } finally {
      cleanup(dir);
    }
  });

  it('unassign takes a role away; the last team owner cannot be removed, a co-owner can be added first', async () => {
    const dir = repo();
    try {
      const gh = fakeGh('alice', people);
      let got = await roles(dir, 'unassign', ['alice', 'team-owner'], gh, { noPr: true });
      expect(got.code).toBe(1);
      expect(got.err).toContain('last team owner');
      await roles(dir, 'assign', ['dan', 'all'], gh, { noPr: true });
      const ok = await roles(dir, 'unassign', ['dan', 'sponsor'], gh, { noPr: true });
      expect(ok.code).toBe(0);
      expect(readRoles(parsePolicy(read(dir, 'POLICY.md')).frontMatter)!.holders.sponsor).toEqual(['alice']);
      got = await roles(dir, 'unassign', ['dan', 'sponsor'], gh, { noPr: true });
      expect(got.err).toContain('does not hold');
    } finally {
      cleanup(dir);
    }
  });

  it('a co-owner can be added with admin access, and then the first owner can leave', async () => {
    const dir = repo();
    try {
      const gh = fakeGh('alice', { ...people, erin: 'admin' });
      await roles(dir, 'assign', ['erin', 'team-owner'], gh, { noPr: true });
      const out = await roles(dir, 'unassign', ['alice', 'team-owner'], gh, { noPr: true });
      expect(out.code).toBe(0);
      expect(readRoles(parsePolicy(read(dir, 'POLICY.md')).frontMatter)!.team_owners).toEqual(['erin']);
    } finally {
      cleanup(dir);
    }
  });

  it('handoff of governor to a write member keeps the founder as team owner and names the new code owner', async () => {
    const dir = repo();
    try {
      const text = read(dir, 'POLICY.md');
      const r = readRoles(parsePolicy(text).frontMatter)!;
      r.items.push({ id: 'pr-7', holder: 'alice', role: 'governor', title: 'Review the rule change' }, { id: 'pr-8', holder: 'alice', role: 'approver', title: 'Approve the deploy' });
      r.notify.push({ holder: 'alice', role: 'governor', on: 'policy_change', via: 'email' });
      r.limits.push({ holder: 'alice', role: 'governor', name: 'max_changes_a_day', value: 5 });
      writeFileSync(join(dir, 'POLICY.md'), setRolesInPolicy(text, r));
      const pulls = noPulls();
      const got = await roles(dir, 'handoff', ['alice', 'bob', 'governor'], fakeGh('alice', people), { pulls });
      expect(got.code).toBe(0);
      expect(got.out).toContain('1 open item, 1 notification rule and 1 limit');
      expect(got.out).toContain('keeps read access for 30 days');
      const after = readRoles(parsePolicy(pulls.made[0]!.files['POLICY.md']!).frontMatter)!;
      expect(after.team_owners).toEqual(['alice']);
      expect(after.holders.governor).toEqual(['bob']);
      expect(after.items.find((i) => i.id === 'pr-7')!.holder).toBe('bob');
      expect(after.items.find((i) => i.id === 'pr-8')!.holder).toBe('alice');
      expect(after.notify[0]!.holder).toBe('bob');
      expect(after.limits[0]!.holder).toBe('bob');
      expect(after.previous).toEqual([{ holder: 'alice', role: 'governor', until: '2027-01-29' }]);
      expect(pulls.made[0]!.files['.github/CODEOWNERS']).toContain('POLICY.md @alice @bob');
    } finally {
      cleanup(dir);
    }
  });

  it('handoff refuses a target without the permission, and refuses to hand off the team owner', async () => {
    const dir = repo();
    try {
      let got = await roles(dir, 'handoff', ['alice', 'carol', 'governor'], fakeGh('alice', people), { noPr: true });
      expect(got.code).toBe(1);
      expect(got.err).toContain('carol has triage access');
      got = await roles(dir, 'handoff', ['alice', 'bob', 'team-owner'], fakeGh('alice', people), { noPr: true });
      expect(got.err).toContain('cannot be handed off');
    } finally {
      cleanup(dir);
    }
  });

  it('handoff moves one role and leaves the others with the first holder', () => {
    const r = startingRoles('alice');
    const done = handoff(r, 'alice', 'bob', 'approver', '2026-12-30');
    expect(done.roles.holders.approver).toEqual(['bob']);
    expect(done.roles.holders.governor).toEqual(['alice']);
  });

  it('opens no pull request when the opener fails, and says how to write the files here', async () => {
    const dir = repo();
    try {
      const failing: PullRequestOpener = { open: () => ({ error: 'push failed' }) };
      const got = await roles(dir, 'assign', ['bob', 'approver'], fakeGh('alice', people), { pulls: failing });
      expect(got.code).toBe(1);
      expect(got.err).toContain('push failed');
      expect(got.err).toContain('--no-pr');
    } finally {
      cleanup(dir);
    }
  });
});

describe('a collaborator who leaves', () => {
  it('turns their role into a gap and their items fall to the sponsor until someone takes the role', async () => {
    const dir = repo();
    try {
      const text = read(dir, 'POLICY.md');
      const r = readRoles(parsePolicy(text).frontMatter)!;
      r.holders.approver = ['dan'];
      r.items.push({ id: 'pr-9', holder: 'dan', role: 'approver', title: 'Approve the release' });
      writeFileSync(join(dir, 'POLICY.md'), setRolesInPolicy(text, r));
      let got = await roles(dir, 'list', [], fakeGh('alice', { alice: 'admin', dan: 'write' }));
      expect(got.out).toContain('pr-9  Approve the release  -> dan');
      got = await roles(dir, 'list', [], fakeGh('alice', { alice: 'admin' }));
      expect(got.out).toContain('dan holds approver but has no access to the repo');
      expect(got.out).toContain('approver has no holder with access; its items wait with the sponsor');
      expect(got.out).toMatch(/pr-9 {2}Approve the release {2}-> alice \(approver has no holder; the item waits with the sponsor\)/);
      const next = await roles(dir, 'handoff', ['dan', 'bob', 'approver'], fakeGh('alice', { alice: 'admin', bob: 'write' }), { noPr: true });
      expect(next.code).toBe(0);
      got = await roles(dir, 'list', [], fakeGh('alice', { alice: 'admin', bob: 'write' }));
      expect(got.out).toContain('pr-9  Approve the release  -> bob');
    } finally {
      cleanup(dir);
    }
  });

  it('work plan names members with no role and a role whose holder left', async () => {
    const base = tempDir();
    try {
      const root = join(base, 'app');
      mkdirSync(join(root, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
      writeFileSync(join(root, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n');
      spawnSync('git', ['init', '-q', '-b', 'main', root]);
      initCommand({ cwd: root, io: sink().io, repoOnly: true, github: fakeGh('alice', null) });
      const out = sink();
      const deps = { git: () => ({ status: 1, stdout: '' }), spawn: async () => ({ code: 0, timedOut: false }), now: () => Date.parse('2026-12-30T12:00:00Z'), pid: 1 };
      const green = { openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true };
      await workCommand({ cwd: root, io: out.io, sub: 'plan' } as never, deps as never, green, fakeGh('alice', { alice: 'admin', bob: 'write' }));
      expect(out.text()).toContain('Roles:');
      expect(out.text()).toContain('1 member has no role: bob');
      expect(out.text()).toContain('policyascode roles assign bob <role>');
    } finally {
      cleanup(base);
    }
  });
});

describe('GitHub holds the line: CODEOWNERS, the ruleset and the role check', () => {
  const people: Record<string, Permission> = { alice: 'admin', bob: 'write', dan: 'write' };

  it('roles protect writes the CODEOWNERS entry and prints a branch ruleset that needs a code owner review', async () => {
    const dir = repo();
    try {
      mkdirSync(join(dir, '.github'));
      writeFileSync(join(dir, '.github', 'CODEOWNERS'), '/docs/ @docs-team\n');
      const got = await roles(dir, 'protect', [], fakeGh('alice', people), { noPr: true });
      expect(got.code).toBe(0);
      const owners = read(dir, '.github/CODEOWNERS');
      expect(owners).toContain('/docs/ @docs-team');
      expect(owners).toContain('POLICY.md @alice');
      expect(owners).toContain('**/POLICY.md @alice');
      expect(got.out).toContain('"require_code_owner_review": true');
      expect(got.out).toContain('gh api repos/:owner/:repo/rulesets');
      expect(got.out).toContain('cannot stop a person with write access from editing a file on their own machine');
      expect(branchRuleset('trunk').conditions).toEqual({ ref_name: { include: ['refs/heads/trunk'], exclude: [] } });
      const again = await roles(dir, 'protect', [], fakeGh('alice', people), { noPr: true });
      expect(again.out).toContain('nothing to change');
      expect(read(dir, '.github/CODEOWNERS')).toBe(owners);
    } finally {
      cleanup(dir);
    }
  });

  it('a command run by a non holder is refused, and nothing is written', async () => {
    const dir = repo();
    try {
      const text = read(dir, 'POLICY.md');
      const r = readRoles(parsePolicy(text).frontMatter)!;
      r.holders.approver.push('bob');
      writeFileSync(join(dir, 'POLICY.md'), setRolesInPolicy(text, r));
      const before = read(dir, 'POLICY.md');
      const bob = fakeGh('bob', people);
      for (const [sub, args] of [['assign', ['dan', 'approver']], ['unassign', ['alice', 'sponsor']], ['handoff', ['alice', 'dan', 'governor']], ['protect', []]] as const) {
        const got = await roles(dir, sub, [...args], bob, { noPr: true });
        expect(got.code, sub).toBe(1);
        expect(got.err, sub).toContain('bob is not a team owner or governor');
      }
      expect(read(dir, 'POLICY.md')).toBe(before);
      expect(existsSync(join(dir, '.github', 'CODEOWNERS'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses when the signed-in user is unknown', async () => {
    const dir = repo();
    try {
      const got = await roles(dir, 'assign', ['bob', 'approver'], fakeGh(null, people), { noPr: true });
      expect(got.code).toBe(1);
      expect(got.err).toContain('the GitHub user is unknown');
    } finally {
      cleanup(dir);
    }
  });

  it('requireRole: holders pass, others are refused, and no section or no deciding holder means no check', () => {
    const r = startingRoles('alice');
    r.holders.governor = ['gina'];
    expect(requireRole('gina', ['governor'], r).ok).toBe(true);
    expect(requireRole('GINA', ['governor'], r).ok).toBe(true);
    expect(requireRole('alice', ['team-owner', 'governor'], r).ok).toBe(true);
    const no = requireRole('bob', ['team-owner', 'governor'], r, 'accept a tuner change');
    expect(no.ok).toBe(false);
    expect(no.reason).toContain('only a team owner or governor may accept a tuner change');
    expect(requireRole('bob', ['governor'], undefined).ok).toBe(true);
    expect(requireRole('bob', ['team-owner', 'governor'], { ...r, team_owners: [], holders: { ...r.holders, governor: [] } }).ok).toBe(true);
  });

  it('learn and say --write go through the same check (guardPolicyWrite)', () => {
    const dir = repo();
    try {
      const text = read(dir, 'POLICY.md');
      expect(guardPolicyWrite(dir, text, 'add rules', fakeGh('alice', null)).ok).toBe(true);
      const bad = guardPolicyWrite(dir, text, 'add rules', fakeGh('mallory', null));
      expect(bad.ok).toBe(false);
      expect(bad.reason).toContain('mallory is not a team owner or governor');
      expect(guardPolicyWrite(dir, '---\npolicy: t\n---\n', 'add rules', fakeGh('mallory', null)).ok).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('codeOwners lists team owners, governors and sponsors once; setCodeowners keeps other lines and removes its block when empty', () => {
    const r = startingRoles('alice');
    r.holders.governor = ['alice', 'bob'];
    r.holders.sponsor = ['carol'];
    expect(codeOwners(r)).toEqual(['alice', 'bob', 'carol']);
    const text = setCodeowners('* @everyone', ['alice']);
    expect(text).toContain('* @everyone');
    expect(setCodeowners(text, [])).toBe('* @everyone\n');
  });
});

describe('the roles command through the CLI', () => {
  it('refuses an unknown word', async () => {
    const dir = repo();
    try {
      const bad = await cli(['roles', 'promote', '--cwd', dir]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain('roles takes');
    } finally {
      cleanup(dir);
    }
  });
});
