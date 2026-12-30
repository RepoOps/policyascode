/**
 * The `roles` section of POLICY.md (section schema roles/v1): who holds each of the six roles of a
 * factory, who is the team owner, and the open items, notification rules and limits that belong to
 * a holder. The CLI checks the section's shape, reads each holder's GitHub permission through a
 * client it is given, lists the gaps, and rewrites the section when a role is assigned, taken away
 * or handed off. Nothing here calls the network: the GitHub client and the pull request opener are
 * passed in, so a test runs against a fake.
 */

export const ROLES_SCHEMA = 'roles/v1';

/** The six roles. One person can hold all of them; a role is a lens on a seat, not a new seat. */
export const ROLE_IDS = ['approver', 'factory-orchestrator', 'go-to-market-engineer', 'context-steward', 'governor', 'sponsor'] as const;
export type RoleId = (typeof ROLE_IDS)[number];

/** The word that names the team owner on the command line. It is not one of the six roles. */
export const TEAM_OWNER = 'team-owner';
export type RoleName = RoleId | typeof TEAM_OWNER;

export type Permission = 'none' | 'read' | 'triage' | 'write' | 'maintain' | 'admin';
const RANK: Record<Permission, number> = { none: 0, read: 1, triage: 2, write: 3, maintain: 4, admin: 5 };
export const atLeast = (have: Permission, need: Permission): boolean => RANK[have] >= RANK[need];

export interface RoleInfo {
  id: RoleName;
  label: string;
  /** The least GitHub permission a holder needs. */
  needs: 'admin' | 'write';
  /** The holder is named a code owner of the policy files. */
  codeOwner: boolean;
  /** Holders advised for the role. The package never requires them. */
  advised: number;
  summary: string;
}

export const ROLE_INFO: RoleInfo[] = [
  { id: TEAM_OWNER, label: 'team owner', needs: 'admin', codeOwner: true, advised: 1, summary: 'the organization: account, billing and every role (maps to repo admin and to role:owner in an approval rule)' },
  { id: 'approver', label: 'approver', needs: 'write', codeOwner: false, advised: 2, summary: 'decides what agents ask to do' },
  { id: 'factory-orchestrator', label: 'factory orchestrator', needs: 'write', codeOwner: false, advised: 1, summary: 'runs the workers, their cost and focus' },
  { id: 'go-to-market-engineer', label: 'go to market engineer', needs: 'write', codeOwner: false, advised: 1, summary: 'owns the claims, campaigns and audiences' },
  { id: 'context-steward', label: 'context steward', needs: 'write', codeOwner: false, advised: 1, summary: 'keeps what agents remember true' },
  { id: 'governor', label: 'governor', needs: 'write', codeOwner: true, advised: 2, summary: 'owns the rules in POLICY.md and who may change them' },
  { id: 'sponsor', label: 'sponsor', needs: 'write', codeOwner: true, advised: 1, summary: 'answers for the factory; items with no holder fall to the sponsor' },
];
export const roleInfo = (id: RoleName): RoleInfo => ROLE_INFO.find((r) => r.id === id)!;
export const isRoleName = (s: string): s is RoleName => s === TEAM_OWNER || (ROLE_IDS as readonly string[]).includes(s);

/** How long a previous holder keeps read access after a hand off, in days. */
export const HANDOFF_READ_DAYS = 30;

export interface NotifyRule { holder: string; role: RoleId; on: string; via: string }
export interface LimitSetting { holder: string; role: RoleId; name: string; value: string | number | boolean }
export interface OpenItem { id: string; holder: string; role: RoleId; title: string }
export interface PreviousHolder { holder: string; role: RoleId; until: string }

export interface RolesSection {
  schema: string;
  team_owners: string[];
  holders: Record<RoleId, string[]>;
  notify: NotifyRule[];
  limits: LimitSetting[];
  items: OpenItem[];
  previous: PreviousHolder[];
}

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9_.:#/-]{0,119}$/;
const WORD = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const has = (list: readonly string[], login: string) => list.some((l) => same(l, login));
const without = (list: readonly string[], login: string) => list.filter((l) => !same(l, login));

/** Returns problems with the section as "path: what is wrong". */
export function checkRoles(v: unknown, path = 'roles'): string[] {
  if (!isMap(v)) return [`${path} must be a map`];
  const out: string[] = [];
  const allowed = ['schema', 'team_owners', 'holders', 'notify', 'limits', 'items', 'previous'];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) out.push(`${path}.${k} is not a field of the roles section; allowed: ${allowed.join(', ')}`);
  if (v.schema !== ROLES_SCHEMA) out.push(`${path}.schema must be ${ROLES_SCHEMA}`);

  const logins = (value: unknown, at: string): string[] => {
    if (!Array.isArray(value)) return [`${at} must be a list of GitHub logins`];
    const bad: string[] = [];
    const seen = new Set<string>();
    for (const l of value) {
      if (typeof l !== 'string' || !LOGIN.test(l)) bad.push(`${at} has "${String(l)}", which is not a GitHub login`);
      else if (seen.has(l.toLowerCase())) bad.push(`${at} lists "${l}" twice`);
      else seen.add(l.toLowerCase());
    }
    return bad;
  };
  if (v.team_owners === undefined) out.push(`${path}.team_owners is required (it may be empty, and then the organization has no owner)`);
  else out.push(...logins(v.team_owners, `${path}.team_owners`));

  if (v.holders === undefined) out.push(`${path}.holders is required`);
  else if (!isMap(v.holders)) out.push(`${path}.holders must be a map of role to holders`);
  else {
    for (const [role, list] of Object.entries(v.holders)) {
      if (!(ROLE_IDS as readonly string[]).includes(role)) out.push(`${path}.holders.${role} is not a role; the roles are ${ROLE_IDS.join(', ')} (the team owner is team_owners)`);
      else out.push(...logins(list, `${path}.holders.${role}`));
    }
  }

  const rows = (value: unknown, name: string, fields: Record<string, (x: unknown) => boolean>, hint: Record<string, string>): void => {
    if (value === undefined) return;
    if (!Array.isArray(value)) return void out.push(`${path}.${name} must be a list`);
    if (value.length > 1000) out.push(`${path}.${name} has more than 1000 entries`);
    value.forEach((r, i) => {
      const at = `${path}.${name}[${i}]`;
      if (!isMap(r)) return void out.push(`${at} must be a map`);
      for (const k of Object.keys(r)) if (!(k in fields)) out.push(`${at}.${k} is not a field; allowed: ${Object.keys(fields).join(', ')}`);
      for (const [k, ok] of Object.entries(fields)) if (!ok(r[k])) out.push(`${at}.${k} must be ${hint[k]}`);
    });
  };
  const login = (x: unknown) => typeof x === 'string' && LOGIN.test(x);
  const role = (x: unknown) => typeof x === 'string' && (ROLE_IDS as readonly string[]).includes(x);
  const word = (x: unknown) => typeof x === 'string' && WORD.test(x);
  const hints = { holder: 'a GitHub login', role: `one of ${ROLE_IDS.join(', ')}`, on: 'a lowercase word such as approval_waiting', via: 'a lowercase word such as email', name: 'a lowercase word such as max_risk', value: 'text, a number or true or false', id: 'an id such as pr-12', title: 'text up to 200 characters', until: 'a date such as 2027-01-29' };
  rows(v.notify, 'notify', { holder: login, role, on: word, via: word }, hints);
  rows(v.limits, 'limits', { holder: login, role, name: word, value: (x) => ['string', 'number', 'boolean'].includes(typeof x) && (typeof x !== 'string' || (x.length > 0 && x.length <= 200)) }, hints);
  rows(v.items, 'items', { id: (x) => typeof x === 'string' && ITEM_ID.test(x), holder: login, role, title: (x) => typeof x === 'string' && x.length > 0 && x.length <= 200 }, hints);
  rows(v.previous, 'previous', { holder: login, role, until: (x) => typeof x === 'string' && DATE.test(x) }, hints);
  return out;
}

/** The section as a value the commands work on. Call it on a section that passed checkRoles. */
export function readRoles(frontMatter: Record<string, unknown>): RolesSection | undefined {
  const v = frontMatter.roles;
  if (!isMap(v)) return undefined;
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
  const rows = <T>(x: unknown): T[] => (Array.isArray(x) ? (x.filter(isMap) as unknown as T[]) : []);
  const holders = Object.fromEntries(ROLE_IDS.map((r) => [r, strings(isMap(v.holders) ? v.holders[r] : [])])) as Record<RoleId, string[]>;
  return {
    schema: ROLES_SCHEMA,
    team_owners: strings(v.team_owners),
    holders,
    notify: rows<NotifyRule>(v.notify),
    limits: rows<LimitSetting>(v.limits),
    items: rows<OpenItem>(v.items),
    previous: rows<PreviousHolder>(v.previous),
  };
}

/** A section with every role held by `login` (or by nobody when `login` is undefined). */
export function startingRoles(login: string | undefined): RolesSection {
  const who = login ? [login] : [];
  return { schema: ROLES_SCHEMA, team_owners: [...who], holders: Object.fromEntries(ROLE_IDS.map((r) => [r, [...who]])) as Record<RoleId, string[]>, notify: [], limits: [], items: [], previous: [] };
}

// ---- changes: each returns a new section and leaves the old one as it was ----

const copy = (r: RolesSection): RolesSection => JSON.parse(JSON.stringify(r)) as RolesSection;

export function assign(roles: RolesSection, login: string, role: RoleName): RolesSection {
  const next = copy(roles);
  const list = role === TEAM_OWNER ? next.team_owners : next.holders[role];
  if (!has(list, login)) list.push(login);
  return next;
}

/** Takes a role from a person. The caller checks `lastOwner` first: an organization keeps at least one team owner. */
export function unassign(roles: RolesSection, login: string, role: RoleName): RolesSection {
  const next = copy(roles);
  if (role === TEAM_OWNER) next.team_owners = without(next.team_owners, login);
  else next.holders[role] = without(next.holders[role], login);
  return next;
}

export const lastOwner = (roles: RolesSection, login: string): boolean => has(roles.team_owners, login) && roles.team_owners.length === 1;
export const holds = (roles: RolesSection, login: string, role: RoleName): boolean => has(role === TEAM_OWNER ? roles.team_owners : roles.holders[role], login);

/**
 * Moves one role from a person to another: the role itself, and the open items, notification rules and limits the person had
 * in it. The previous holder is noted with a date 30 days out, the end of the read access they keep.
 */
export function handoff(roles: RolesSection, from: string, to: string, role: RoleId, today: string): { roles: RolesSection; moved: { items: number; notify: number; limits: number } } {
  const next = copy(roles);
  next.holders[role] = without(next.holders[role], from);
  if (!has(next.holders[role], to)) next.holders[role].push(to);
  const mine = (x: { holder: string; role: RoleId }) => same(x.holder, from) && x.role === role;
  const moved = { items: 0, notify: 0, limits: 0 };
  for (const x of next.items) if (mine(x)) { x.holder = to; moved.items++; }
  for (const x of next.notify) if (mine(x)) { x.holder = to; moved.notify++; }
  for (const x of next.limits) if (mine(x)) { x.holder = to; moved.limits++; }
  const until = addDays(today, HANDOFF_READ_DAYS);
  next.previous = [...next.previous.filter((p) => !(same(p.holder, from) && p.role === role) && p.until >= today), { holder: from, role, until }];
  return { roles: next, moved };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---- reading permissions and finding gaps ----

export interface Collaborator { login: string; permission: Permission }

export interface HolderRow { login: string; permission: Permission | 'unknown'; ok: boolean }
export interface RoleRow { id: RoleName; label: string; needs: 'admin' | 'write'; codeOwner: boolean; holders: HolderRow[] }
export type GapKind = 'no-holder' | 'lost-access' | 'single-holder' | 'no-role' | 'no-owner';
export interface Gap { kind: GapKind; role?: RoleName; login?: string; message: string; fix?: string }
export interface ItemRoute { id: string; title: string; role: RoleId; holder: string; to: string | null; reason: string }
export interface RolesReport {
  rows: RoleRow[];
  gaps: Gap[];
  /** Collaborators who can hold a role and hold none. */
  noRole: Collaborator[];
  items: ItemRoute[];
  /** False when GitHub could not be read, so no permission was checked. */
  checked: boolean;
}

/** Whether a person with this permission may hold the role. */
export function canHold(permission: Permission | undefined, role: RoleName): boolean {
  return permission !== undefined && atLeast(permission, roleInfo(role).needs);
}

/** Roles, holders, the permission each needs, and the gaps. `collaborators` is null when GitHub could not be read. */
export function analyze(roles: RolesSection, collaborators: Collaborator[] | null): RolesReport {
  const perm = (login: string): Permission | 'unknown' => {
    if (!collaborators) return 'unknown';
    return collaborators.find((c) => same(c.login, login))?.permission ?? 'none';
  };
  const rows: RoleRow[] = ROLE_INFO.map((info) => {
    const list = info.id === TEAM_OWNER ? roles.team_owners : roles.holders[info.id];
    return {
      id: info.id,
      label: info.label,
      needs: info.needs,
      codeOwner: info.codeOwner,
      holders: list.map((login) => {
        const p = perm(login);
        return { login, permission: p, ok: p === 'unknown' || atLeast(p, info.needs) };
      }),
    };
  });

  const gaps: Gap[] = [];
  for (const r of rows) {
    const info = roleInfo(r.id);
    const valid = r.holders.filter((h) => h.ok);
    if (r.holders.length === 0) {
      gaps.push(
        r.id === TEAM_OWNER
          ? { kind: 'no-owner', role: r.id, message: 'the organization has no team owner', fix: 'policyascode roles assign <login> team-owner' }
          : { kind: 'no-holder', role: r.id, message: `${info.label} has no holder; its items wait with the sponsor`, fix: `policyascode roles assign <login> ${r.id}` },
      );
    }
    for (const h of r.holders) {
      if (!h.ok) {
        gaps.push({
          kind: 'lost-access',
          role: r.id,
          login: h.login,
          message: `${h.login} holds ${info.label} but has ${h.permission === 'none' ? 'no access to the repo' : `${h.permission} access`}, and the role needs ${info.needs}`,
          fix: r.id === TEAM_OWNER ? `policyascode roles assign <login> team-owner` : `policyascode roles handoff ${h.login} <login> ${r.id}`,
        });
      }
    }
    if (r.holders.length > 0 && valid.length === 0 && r.id !== TEAM_OWNER) {
      gaps.push({ kind: 'no-holder', role: r.id, message: `${info.label} has no holder with access; its items wait with the sponsor`, fix: `policyascode roles assign <login> ${r.id}` });
    }
    if (info.advised > 1 && valid.length === 1) {
      gaps.push({ kind: 'single-holder', role: r.id, login: valid[0]!.login, message: `${info.label} has one holder (${valid[0]!.login}); ${info.advised} are advised, not required`, fix: `policyascode roles assign <login> ${r.id}` });
    }
  }

  const holding = new Set<string>([...roles.team_owners, ...ROLE_IDS.flatMap((r) => roles.holders[r])].map((l) => l.toLowerCase()));
  const noRole = (collaborators ?? []).filter((c) => atLeast(c.permission, 'write') && !holding.has(c.login.toLowerCase()));
  for (const c of noRole) {
    gaps.push({ kind: 'no-role', login: c.login, message: `${c.login} has ${c.permission} access and holds no role`, fix: `policyascode roles assign ${c.login} <role>` });
  }

  return { rows, gaps, noRole, items: routeItems(roles, rows), checked: collaborators !== null };
}

/** Where each open item waits. An item whose holder lost the role goes to another holder of it, then to the sponsor, then to a team owner. */
function routeItems(roles: RolesSection, rows: RoleRow[]): ItemRoute[] {
  const firstValid = (id: RoleName): string | null => rows.find((r) => r.id === id)?.holders.find((h) => h.ok)?.login ?? null;
  return roles.items.map((it) => {
    const row = rows.find((r) => r.id === it.role);
    const mine = row?.holders.find((h) => same(h.login, it.holder));
    const base = { id: it.id, title: it.title, role: it.role, holder: it.holder };
    if (mine?.ok) return { ...base, to: mine.login, reason: 'its holder' };
    const other = firstValid(it.role);
    if (other) return { ...base, to: other, reason: `${it.holder} no longer holds ${it.role}; another holder of it takes the item` };
    const sponsor = firstValid('sponsor');
    if (sponsor) return { ...base, to: sponsor, reason: `${it.role} has no holder; the item waits with the sponsor` };
    const owner = firstValid(TEAM_OWNER);
    return { ...base, to: owner, reason: owner ? `${it.role} and sponsor have no holder; the item waits with the team owner` : 'nobody holds this role, the sponsor or the team owner' };
  });
}

/** The line `work plan` prints for members who hold no role, or null when there are none or GitHub was not read. */
export function noRoleNotice(report: RolesReport): string | null {
  if (!report.checked || report.noRole.length === 0) return null;
  const names = report.noRole.map((c) => c.login);
  return `${names.length} member${names.length === 1 ? ' has' : 's have'} no role: ${names.join(', ')}. Run "policyascode roles assign ${names[0]} <role>" to give ${names.length === 1 ? 'them' : 'one'} a role.`;
}

// ---- who may change the policy (34.21) ----

export interface Decision { ok: boolean; reason: string }

/**
 * The check every command that changes policy runs first: is the signed-in GitHub user a holder of one of `allowed`?
 * Called with no section, or a section where nobody holds a role in `allowed`, it allows: nobody has asked for the check, or there is no one to ask.
 * This is a courtesy check on the user's own machine; GitHub review on the pull request is what holds the line.
 */
export function requireRole(user: string | null, allowed: readonly RoleName[], roles: RolesSection | undefined, what = 'change the policy'): Decision {
  if (!roles) return { ok: true, reason: 'no roles section, so no check' };
  const names = allowed.map((r) => roleInfo(r).label).join(' or ');
  // A section nobody holds a deciding role in has no one to ask, so it can be filled in.
  if (!allowed.some((r) => (r === TEAM_OWNER ? roles.team_owners : roles.holders[r]).length > 0)) return { ok: true, reason: `nobody holds the ${names} role yet` };
  if (!user) return { ok: false, reason: `cannot ${what}: the GitHub user is unknown (run "gh auth login"), and only a ${names} may` };
  if (allowed.some((r) => holds(roles, user, r))) return { ok: true, reason: `${user} is a ${names}` };
  return { ok: false, reason: `${user} is not a ${names}, and only a ${names} may ${what}. Ask one, or ask the team owner to run "policyascode roles assign ${user} ${allowed[0]}"` };
}

/** The roles that may change the rules and the roles section. */
export const POLICY_CHANGERS: readonly RoleName[] = [TEAM_OWNER, 'governor'];

// ---- writing the section into POLICY.md ----

const RESERVED = /^(true|false|null|yes|no|on|off|y|n|~)$/i;
/** A YAML scalar: plain when that reads back as the same text, quoted otherwise. */
function scalar(v: string | number | boolean): string {
  if (typeof v !== 'string') return String(v);
  return /^[A-Za-z][A-Za-z0-9_.@/#:-]*$/.test(v) && !RESERVED.test(v) ? v : JSON.stringify(v);
}
const flow = (list: readonly string[]) => `[${list.map(scalar).join(', ')}]`;
const row = (o: Record<string, string | number | boolean>) => `- { ${Object.entries(o).map(([k, v]) => `${k}: ${scalar(v)}`).join(', ')} }`;

/** The section as front matter text, with no trailing newline. The same section always gives the same text. */
export function renderRoles(r: RolesSection): string {
  const lines = ['roles:', `  schema: ${ROLES_SCHEMA}`, `  team_owners: ${flow(r.team_owners)}`, '  holders:', ...ROLE_IDS.map((id) => `    ${id}: ${flow(r.holders[id])}`)];
  const add = (name: string, rows: string[]) => {
    if (rows.length) lines.push(`  ${name}:`, ...rows.map((x) => `    ${x}`));
  };
  add('notify', r.notify.map((x) => row({ holder: x.holder, role: x.role, on: x.on, via: x.via })));
  add('limits', r.limits.map((x) => row({ holder: x.holder, role: x.role, name: x.name, value: x.value })));
  add('items', r.items.map((x) => row({ id: x.id, holder: x.holder, role: x.role, title: x.title })));
  add('previous', r.previous.map((x) => row({ holder: x.holder, role: x.role, until: x.until })));
  return lines.join('\n');
}

/** POLICY.md text with its roles section replaced by `r`, or added at the end of the front matter. Nothing else in the file changes. */
export function setRolesInPolicy(source: string, r: RolesSection): string {
  const crlf = source.includes('\r\n');
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] === undefined || !/^---\s*$/.test(lines[0])) throw new Error('POLICY.md has no front matter to hold a roles section');
  let end = -1;
  for (let i = 1; i < lines.length; i++) if (/^(---|\.\.\.)\s*$/.test(lines[i]!)) { end = i; break; }
  if (end === -1) throw new Error('the front matter of POLICY.md has no closing ---');
  const block = renderRoles(r).split('\n');
  const start = lines.findIndex((l, i) => i > 0 && i < end && /^roles\s*:/.test(l));
  if (start === -1) lines.splice(end, 0, ...block);
  else {
    let stop = start + 1;
    while (stop < end && /^\s/.test(lines[stop]!)) stop++;
    lines.splice(start, stop - start, ...block);
  }
  const text = lines.join('\n');
  return crlf ? text.replace(/\n/g, '\r\n') : text;
}

// ---- CODEOWNERS and the branch ruleset ----

export const CODEOWNERS_PATH = '.github/CODEOWNERS';
export const CODEOWNERS_BEGIN = '# policyascode:roles:begin (written from the roles section of POLICY.md; edit the roles, not these lines)';
export const CODEOWNERS_END = '# policyascode:roles:end';

/** Who is named a code owner of the policy files: the team owners, the governors and the sponsors, once each. */
export function codeOwners(r: RolesSection): string[] {
  const out: string[] = [];
  for (const l of [...r.team_owners, ...r.holders.governor, ...r.holders.sponsor]) if (!has(out, l)) out.push(l);
  return out;
}

/** CODEOWNERS text with the policyascode block set to the owners of the policy files. Lines outside the block stay as they are. */
export function setCodeowners(existing: string | undefined, owners: readonly string[]): string {
  const crlf = (existing ?? '').includes('\r\n');
  const text = (existing ?? '').replace(/\r\n/g, '\n');
  const begin = text.indexOf('# policyascode:roles:begin');
  const endMark = text.indexOf(CODEOWNERS_END);
  let before = text;
  let after = '';
  if (begin !== -1 && endMark > begin) {
    before = text.slice(0, begin);
    after = text.slice(endMark + CODEOWNERS_END.length).replace(/^\n/, '');
  }
  const who = owners.map((o) => `@${o}`).join(' ');
  const block = owners.length ? `${CODEOWNERS_BEGIN}\nPOLICY.md ${who}\n**/POLICY.md ${who}\n${CODEOWNERS_END}\n` : '';
  const head = before.length && !before.endsWith('\n') ? `${before}\n` : before;
  const out = `${head}${block}${after}`;
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}

/**
 * The branch ruleset that makes GitHub hold the line: a change to a path with a code owner needs that owner's review, so a change
 * to POLICY.md needs the team owner, a governor or a sponsor. Printed for a person to create; the package never calls the rulesets API.
 */
export function branchRuleset(branch = 'main'): Record<string, unknown> {
  return {
    name: 'policyascode roles: policy changes need a code owner review',
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
    rules: [
      { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true, dismiss_stale_reviews_on_push: true, require_last_push_approval: false, required_review_thread_resolution: false } },
      { type: 'non_fast_forward' },
    ],
    bypass_actors: [],
  };
}
