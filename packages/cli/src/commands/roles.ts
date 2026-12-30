import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parsePolicy } from '../parse/index.js';
import {
  analyze, assign, branchRuleset, canHold, checkRoles, codeOwners, CODEOWNERS_PATH, handoff, holds, isRoleName, lastOwner, readRoles, requireRole, roleInfo,
  ROLE_IDS, ROLE_INFO, setCodeowners, setRolesInPolicy, TEAM_OWNER, unassign, POLICY_CHANGERS, atLeast,
  type RoleId, type RoleName, type RolesReport, type RolesSection,
} from '../roles/index.js';
import { realGithub, realPullRequests, type PullRequestOpener, type RolesGithub } from '../roles/github.js';
import { POLICY_FILE, type CommandOptions } from './shared.js';

export interface RolesCommandOptions extends CommandOptions {
  /** list (the default), assign, unassign, handoff, or protect. */
  sub: 'list' | 'assign' | 'unassign' | 'handoff' | 'protect';
  args: string[];
  json?: boolean;
  /** Write the changed files in this working tree instead of opening a pull request. */
  noPr?: boolean;
  /** Seams: GitHub, the pull request opener and today's date. The real ones are the default. */
  github?: RolesGithub;
  pulls?: PullRequestOpener;
  today?: string;
}

const ALL = 'all';

/** The table the list view and init print. */
export function renderTable(report: RolesReport): string[] {
  const rows = report.rows.map((r) => [r.label + (r.codeOwner ? ' *' : ''), r.needs, r.holders.length ? r.holders.map((h) => (h.permission === 'unknown' ? h.login : `${h.login} (${h.permission}${h.ok ? '' : ', too low'})`)).join(', ') : '(nobody)']);
  const w0 = Math.max(4, ...rows.map((r) => r[0]!.length));
  const w1 = Math.max(5, ...rows.map((r) => r[1]!.length));
  const out = [`${'role'.padEnd(w0)}  ${'needs'.padEnd(w1)}  holders`];
  for (const r of rows) out.push(`${r[0]!.padEnd(w0)}  ${r[1]!.padEnd(w1)}  ${r[2]}`);
  out.push('* named code owner of the policy files');
  return out;
}

export async function rolesCommand(opts: RolesCommandOptions): Promise<number> {
  const io = opts.io;
  const github = opts.github ?? realGithub;
  const file = opts.file ?? POLICY_FILE;
  const path = resolve(opts.cwd, file);
  if (!existsSync(path)) {
    io.err(`error: ${file} does not exist; run "policyascode init" first.`);
    return 1;
  }
  const text = readFileSync(path, 'utf8');
  const parsed = parsePolicy(text, file);
  const roles = readRoles(parsed.frontMatter);
  if (!roles) {
    io.err(`error: ${file} has no roles section. Run "policyascode roles" in a repo started with "policyascode init", or add one: see https://policyascode.com/docs/spec#the-roles-section`);
    return 1;
  }
  const problems = checkRoles(parsed.frontMatter.roles);
  if (problems.length) {
    io.err(`error: the roles section of ${file} is not valid, so no role was read or changed:`);
    for (const p of problems.slice(0, 10)) io.err(`  ${p}`);
    return 1;
  }

  if (opts.sub === 'list') return list(opts, roles, github);

  const user = github.currentLogin(opts.cwd);
  const allowed = requireRole(user, POLICY_CHANGERS, roles, 'change roles');
  if (!allowed.ok) {
    io.err(`error: ${allowed.reason}`);
    return 1;
  }
  const people = github.collaborators(opts.cwd);
  if (!people) {
    io.err('error: could not read the collaborators of this repo from GitHub (gh is missing, not signed in, or you may not list them), so no permission can be checked and nothing was changed.');
    return 1;
  }
  const permOf = (login: string) => people.find((c) => c.login.toLowerCase() === login.toLowerCase())?.permission;
  if (user && permOf(user) !== undefined && !atLeast(permOf(user)!, 'write') && roles.team_owners.length + roles.holders.governor.length > 0) {
    io.err(`error: ${user} has ${permOf(user)} access to the repo and needs write to change roles.`);
    return 1;
  }

  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const refuse = (m: string) => {
    io.err(`error: ${m}`);
    return 1;
  };
  const roleArg = (s: string | undefined, allowOwner: boolean): RoleName[] | string => {
    if (s === ALL) return [...ROLE_IDS];
    if (s && isRoleName(s)) return s === TEAM_OWNER && !allowOwner ? 'team-owner cannot be handed off. Assign a co-owner with "roles assign <login> team-owner" first, then unassign the one who leaves' : [s];
    return `"${s ?? ''}" is not a role. Roles: ${ROLE_INFO.map((r) => r.id).join(', ')}, or "${ALL}" for the six roles`;
  };

  let next: RolesSection;
  let title: string;
  let summary: string[];
  let slug: string;
  let touched: RoleName[];

  if (opts.sub === 'protect') {
    if (opts.args.length) return refuse('protect takes no arguments');
    next = roles;
    title = 'roles: name the code owners of the policy files';
    summary = ['Writes the CODEOWNERS entry for POLICY.md from the roles section.'];
    slug = 'protect';
    touched = [TEAM_OWNER];
  } else if (opts.sub === 'assign' || opts.sub === 'unassign') {
    const [login, role, ...rest] = opts.args;
    if (!login || !role || rest.length) return refuse(`usage: policyascode roles ${opts.sub} <github-login> <role|${ALL}>`);
    const names = roleArg(role, true);
    if (typeof names === 'string') return refuse(names);
    next = roles;
    summary = [];
    for (const r of names) {
      if (opts.sub === 'assign') {
        const p = permOf(login);
        if (!canHold(p, r)) return refuse(`${login} has ${p ?? 'no'} access to the repo, and ${roleInfo(r).label} needs ${roleInfo(r).needs}. Nothing was changed.`);
        next = assign(next, login, r);
        summary.push(`${login} holds ${roleInfo(r).label}`);
      } else {
        if (!holds(next, login, r)) {
          if (names.length === 1) return refuse(`${login} does not hold ${roleInfo(r).label}.`);
          continue;
        }
        if (r === TEAM_OWNER && lastOwner(next, login)) return refuse(`${login} is the last team owner, and an organization keeps at least one. Assign a co-owner first: policyascode roles assign <login> team-owner`);
        next = unassign(next, login, r);
        summary.push(`${login} no longer holds ${roleInfo(r).label}`);
      }
    }
    if (!summary.length) return refuse(`${login} holds none of those roles.`);
    title = `roles: ${opts.sub} ${login} ${role}`;
    slug = `${opts.sub}-${login}-${role}`;
    touched = names;
  } else {
    const [from, to, role, ...rest] = opts.args;
    if (!from || !to || rest.length) return refuse('usage: policyascode roles handoff <from-login> <to-login> [role]');
    const names = role ? roleArg(role, false) : [...ROLE_IDS].filter((r) => holds(roles, from, r));
    if (typeof names === 'string') return refuse(names);
    if (!names.length) return refuse(`${from} holds none of the six roles.`);
    next = roles;
    summary = [];
    for (const r of names as RoleId[]) {
      if (!holds(next, from, r)) {
        if (role !== ALL && names.length === 1) return refuse(`${from} does not hold ${roleInfo(r).label}.`);
        continue;
      }
      const p = permOf(to);
      if (!canHold(p, r)) return refuse(`${to} has ${p ?? 'no'} access to the repo, and ${roleInfo(r).label} needs ${roleInfo(r).needs}. Nothing was changed.`);
      const done = handoff(next, from, to, r, today);
      next = done.roles;
      summary.push(`${roleInfo(r).label}: moved from ${from} to ${to} with ${done.moved.items} open item${done.moved.items === 1 ? '' : 's'}, ${done.moved.notify} notification rule${done.moved.notify === 1 ? '' : 's'} and ${done.moved.limits} limit${done.moved.limits === 1 ? '' : 's'}; ${from} keeps read access for 30 days`);
    }
    if (!summary.length) return refuse(`${from} holds none of those roles.`);
    title = `roles: hand off ${role ?? 'every role'} from ${from} to ${to}`;
    slug = `handoff-${from}-${to}-${role ?? 'all'}`;
    touched = names;
  }

  const files: Record<string, string> = {};
  if (opts.sub !== 'protect') {
    const changed = setRolesInPolicy(text, next);
    if (changed !== text) files[file] = changed;
  }
  const needsOwners = opts.sub === 'protect' || touched.some((r) => roleInfo(r).codeOwner) || /policyascode:roles:begin/.test(readIf(join(opts.cwd, CODEOWNERS_PATH)) ?? '');
  if (needsOwners) {
    const have = readIf(join(opts.cwd, CODEOWNERS_PATH));
    const out = setCodeowners(have, codeOwners(next));
    if (out !== (have ?? '')) files[CODEOWNERS_PATH] = out;
  }
  for (const s of summary) io.out(s);
  const owners = codeOwners(next);
  if (needsOwners) io.out(owners.length ? `code owners of the policy files: ${owners.map((o) => `@${o}`).join(' ')}` : 'no code owners to name');

  if (opts.sub === 'protect') {
    io.out('');
    io.out('Branch ruleset (a person creates it; this package never calls the rulesets API). Save it as ruleset.json, then:');
    io.out('  gh api repos/:owner/:repo/rulesets --method POST --input ruleset.json');
    io.out(JSON.stringify(branchRuleset(), null, 2));
    io.out('');
    io.out('Limit: this package cannot stop a person with write access from editing a file on their own machine, or a person with admin rights from bypassing the ruleset. GitHub review on the pull request holds the line.');
  }

  if (Object.keys(files).length === 0) {
    io.out('nothing to change.');
    return 0;
  }
  if (opts.noPr) {
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(resolve(opts.cwd, p)), { recursive: true });
      writeFileSync(resolve(opts.cwd, p), t, 'utf8');
      io.out(`wrote ${p}`);
    }
    return 0;
  }
  const body = `${summary.join('\n')}\n\nChanges ${Object.keys(files).join(' and ')}. Opened by \`policyascode roles ${opts.sub}\` for ${user ?? 'an unknown user'}; a team owner or governor reviews it.`;
  const made = (opts.pulls ?? realPullRequests).open(opts.cwd, { branch: `roles/${slug.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60)}`, title, body, files });
  if (made.error) {
    io.err(`error: could not open the pull request: ${made.error}. Run again with --no-pr to write the files here and open it yourself.`);
    return 1;
  }
  io.out(`opened ${made.url ?? 'the pull request'}`);
  return 0;
}

function readIf(p: string): string | undefined {
  return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
}

function list(opts: RolesCommandOptions, roles: RolesSection, github: RolesGithub): number {
  const io = opts.io;
  const people = github.collaborators(opts.cwd);
  const report = analyze(roles, people);
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-roles/v1', checked: report.checked, roles: report.rows, gaps: report.gaps, items: report.items }, null, 2));
    return 0;
  }
  for (const l of renderTable(report)) io.out(l);
  if (!report.checked) {
    io.out('');
    io.out('GitHub could not be read (gh is missing, not signed in, or you may not list collaborators), so the permissions were not checked and members with no role are not listed.');
  }
  if (report.gaps.length) {
    io.out('');
    io.out('Gaps:');
    for (const g of report.gaps) io.out(`  ${g.message}${g.fix ? `\n    ${g.fix}` : ''}`);
  } else if (report.checked) {
    io.out('');
    io.out('No gaps.');
  }
  if (report.items.length) {
    io.out('');
    io.out('Open items:');
    for (const it of report.items) io.out(`  ${it.id}  ${it.title}  -> ${it.to ?? 'nobody'}${it.reason === 'its holder' ? '' : ` (${it.reason})`}`);
  }
  return 0;
}
