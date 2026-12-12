/**
 * The optional front matter sections of spec 0.2. They hold settings the hub (PromptCompute)
 * applies; the CLI checks their shape, so a typing mistake shows here and not at push, and
 * otherwise ignores them. The limits follow the hub's policy file. Checks that need the whole
 * org (an overlay narrowing the org file, ids that exist) stay on the hub.
 */

export const SETTINGS_SECTIONS = ['agent_policy', 'spend', 'request_conditions', 'client_trust', 'toolsets', 'egress_hosts', 'critical_classes'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Returns problems as "path: what is wrong". */
type Check = (v: unknown, path: string) => string[];

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const text =
  (re: RegExp | undefined, hint: string, max = 10_000): Check =>
  (v, path) =>
    typeof v === 'string' && v.length > 0 && v.length <= max && (!re || re.test(v)) ? [] : [`${path} must be ${hint}`];
const oneOf =
  (...values: string[]): Check =>
  (v, path) =>
    typeof v === 'string' && values.includes(v) ? [] : [`${path} must be ${values.join(', ')}`];
const number =
  (min: number, max: number, whole = true): Check =>
  (v, path) =>
    typeof v === 'number' && v >= min && v <= max && (!whole || Number.isInteger(v)) ? [] : [`${path} must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}`];
const bool: Check = (v, path) => (typeof v === 'boolean' ? [] : [`${path} must be true or false`]);
const anyMap: Check = (v, path) => (isMap(v) ? [] : [`${path} must be a map`]);
const any: Check = () => [];
const orNull =
  (c: Check): Check =>
  (v, path) =>
    v === null ? [] : c(v, path);
const list =
  (item: Check, min = 0, max = 200): Check =>
  (v, path) => {
    if (!Array.isArray(v)) return [`${path} must be a list`];
    if (v.length < min || v.length > max) return [`${path} must have ${min} to ${max} items`];
    return v.flatMap((x, i) => item(x, `${path}[${i}]`));
  };
const map =
  (fields: Record<string, Check>, required: string[] = [], more?: (v: Record<string, unknown>, path: string) => string[], open = false): Check =>
  (v, path) => {
    if (!isMap(v)) return [`${path} must be a map`];
    const out: string[] = [];
    for (const k of required) if (v[k] === undefined) out.push(`${path} needs "${k}"`);
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) continue;
      if (fields[k]) out.push(...fields[k](x, `${path}.${k}`));
      else if (!open) out.push(`${path} has no field "${k}"; the fields are ${Object.keys(fields).join(', ')}`);
    }
    return out.length ? out : (more?.(v, path) ?? []);
  };

const url: Check = (v, path) => {
  try {
    if (typeof v === 'string' && v.length <= 2000 && new URL(v)) return [];
  } catch {
    // not a URL
  }
  return [`${path} must be a URL`];
};
const zone: Check = (v, path) => {
  try {
    if (typeof v === 'string' && v) {
      new Intl.DateTimeFormat('en-US', { timeZone: v });
      return [];
    }
  } catch {
    // not a zone
  }
  return [`${path} must be an IANA time zone, such as Europe/London`];
};

const toolName = text(/^(\*|[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/, 'a tool name, or * for every tool');
const cents = number(0, 10_000_000);
const share = number(0, 1, false);
const type = text(/^[a-z][a-z0-9_.-]{0,39}$/, 'a type such as report');
const hhmm = text(/^([01]\d|2[0-3]):[0-5]\d$/, 'a 24 hour time such as 09:00');

const SHAPES: Record<SettingsSection, Check> = {
  agent_policy: map({
    servers: list(
      map(
        {
          name: text(/^(?!.*__)(?!.*_$)[a-z0-9][a-z0-9_-]{0,62}$/i, 'letters, digits, - and _, up to 63 characters, with no __'),
          url,
          command: list(text(undefined, 'text', 512), 1, 32),
          tools: list(toolName),
          id_jag_audience: url,
          id_jag_scopes: list(text(undefined, 'text', 200), 0, 50),
          quarantine: list(toolName),
        },
        ['name', 'tools'],
        (v, path) => ((v.url === undefined) === (v.command === undefined) ? [`${path} needs a url or a command, not both`] : []),
      ),
      0,
      100,
    ),
    approvals: list(
      map(
        {
          kind: oneOf('shell', 'file', 'commit', 'mcp'),
          pattern: text(undefined, 'text of up to 500 characters', 500),
          actor: text(/^(\*|agt_[0-9a-z]{26}|(pcv|agv)_[0-9a-z]{10,40})$/, 'an agent id, an agent version id or *'),
        },
        ['kind', 'pattern'],
      ),
    ),
  }),
  spend: list(
    map(
      {
        contextfile_agent_id: text(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, 'a ContextFile agent client id, a UUID'),
        agent_id: orNull(text(/^agt_[0-9a-z]{26}$/, 'an agent id, agt_...')),
        acts_for: text(/^usr_[0-9A-Za-z]{10,40}$/, 'a PromptReports user id, usr_...'),
        purchasing: orNull(
          map(
            {
              cap_cents_month: cents,
              per_item_max_cents: cents,
              min_trust: share,
              judge_floor: share,
              allowed_types: list(type, 0, 20),
              min_judge_version: text(/^v\d{1,6}(?:[.-][0-9A-Za-z.-]{1,30})?$/, 'a version such as v3'),
              reject_open_judge_errata: bool,
            },
            ['cap_cents_month'],
          ),
        ),
        publishing: orNull(
          map({
            max_price_cents: cents,
            min_floor: share,
            max_per_day: number(0, 10_000),
            allowed_types: list(type, 0, 20),
            licenses: list(text(/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/, 'a license id'), 0, 20),
          }),
        ),
      },
      ['contextfile_agent_id', 'acts_for'],
    ),
    0,
    100,
  ),
  request_conditions: list(
    map(
      {
        match: text(/^(\*|[a-z][a-z0-9_]*(\.([a-z][a-z0-9_]*|\*))*)$/, 'an action key or a pattern such as refund.* or *'),
        managed_device: bool,
        networks: orNull(
          list(map({ name: text(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/, 'a network name'), cidrs: list(text(undefined, 'an address range', 64), 1, 50) }, ['name', 'cidrs']), 1, 20),
        ),
        time_window: orNull(map({ days: list(number(0, 6), 1, 7), start: hhmm, end: hhmm, timezone: zone }, ['days', 'start', 'end', 'timezone'])),
      },
      ['match'],
    ),
  ),
  client_trust: map(
    {
      mode: oneOf('registered', 'any', 'domains'),
      domains: list(text(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i, 'a domain name such as claude.ai'), 0, 50),
    },
    ['mode'],
    (v, path) => {
      const n = Array.isArray(v.domains) ? v.domains.length : 0;
      if (v.mode === 'domains') return n ? [] : [`${path}.domains needs at least one domain when mode is domains`];
      return n ? [`${path}.domains goes with mode domains only`] : [];
    },
  ),
  toolsets: list(
    map(
      { schema: oneOf('toolset/v1'), slug: text(/^[a-z0-9][a-z0-9-]{1,62}$/, 'lower case letters, digits and -'), tools: list(any, 0, 10_000), connect: anyMap },
      ['schema', 'slug', 'tools', 'connect'],
      undefined,
      true,
    ),
    0,
    100,
  ),
  egress_hosts: list(
    map(
      {
        subject: text(/^(\*|agent:agt_[0-9a-z]{26}|workflow:[a-z0-9][a-z0-9-]{0,62})$/, 'agent:<agent id>, workflow:<slug> or *'),
        hosts: list(text(/^(@[a-z0-9-]+|\*\.[a-z0-9.-]{1,253}|[a-z0-9.-]{1,253}|\[?[0-9a-f:.]{2,45}\]?)$/i, 'a host name, *.domain, an IP address or a ready list such as @npm')),
      },
      ['subject', 'hosts'],
    ),
  ),
  critical_classes: (v, path) => (isMap(v) ? Object.entries(v).flatMap(([k, x]) => list(text(undefined, 'an action key', 200), 0, 1000)(x, `${path}.${k}`)) : [`${path} must be a map of class to action keys`]),
};

/** Shape problems in one section, each a short sentence that names the field. */
export function checkSection(name: SettingsSection, value: unknown): string[] {
  return SHAPES[name](value, name);
}
