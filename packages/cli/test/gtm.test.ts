import Ajv2020 from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parsePolicy } from '../src/parse/index.js';
import { loadSchema, validateParsed } from '../src/schema/index.js';
import { canonicalPolicy, loadPolicy } from '../src/merge/index.js';
import { replayGtm, routeItem, routeOrModel, runGtmTests, GTM_ACTIONS } from '../src/gtm/index.js';
import { selectTargets } from '../src/commands/shared.js';
import { SALESASCODE_RULES, salesascode, salesascodeRules, TargetError, type TargetContext } from '../src/targets/index.js';
import type { MergedPolicy } from '../src/types.js';
import { cleanup, cli, policyFrom, read, tempDir } from './helpers.js';
import { cpSync, writeFileSync } from 'node:fs';

const ROOT = join(import.meta.dirname, '../../..');
const EXAMPLE = readFileSync(join(ROOT, 'examples/sales-team/POLICY.md'), 'utf8');

const STARTER = [
  'open-opportunity-to-owner',
  'customer-to-success',
  'competitor-domain-dropped',
  'same-person-merged',
  'below-size-floor-self-serve',
  'support-topics-to-support',
  'free-email-no-company-to-nurture',
  'no-contact-data-below-fit',
  'three-touches-then-stop',
];

function errs(p: MergedPolicy): string[] {
  return p.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.message}`);
}

/** A 0.2 file with the given gtm section, written as YAML under `gtm:`. */
function withGtm(gtm: string, extra = ''): string {
  return `---\npolicy: t\nspec: "0.2"\n${extra}gtm:\n${gtm.replace(/^/gm, '  ')}\n---\n\n# T\n`;
}

const ONE_RULE = `schema: gtm/v1
rules:
  - id: floor
    version: 1
    match: { item: inbound, when: "item.account.employees < 20" }
    action: { type: reply, template: self_serve }`;

function ctxWith(files: Record<string, string>): TargetContext {
  return { cwd: '/x', read: (p) => files[p], exists: (p) => p in files };
}

describe('the gtm section in the sales-team example', () => {
  const policy = policyFrom({ 'POLICY.md': EXAMPLE });

  it('loads with no errors and holds the nine starter rules', () => {
    expect(errs(policy)).toEqual([]);
    expect(policy.gtm!.rules.map((r) => r.id).sort()).toEqual([...STARTER].sort());
    for (const r of policy.gtm!.rules) {
      expect(r.version).toBe(1);
      expect(r.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });

  it('has a passing test for each starter rule, and a case each rule leaves to the model', () => {
    const results = runGtmTests(policy.gtm!);
    expect(results.filter((r) => !r.pass)).toEqual([]);
    for (const id of STARTER) expect(results.some((r) => r.test.expect === id), id).toBe(true);
    expect(results.some((r) => r.test.expect === 'model')).toBe(true);
  });

  it('policyascode test runs the gtm tests', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), EXAMPLE);
      const r = await cli(['test', '--cwd', dir]);
      expect(r.code).toBe(0);
      expect(r.out).toContain('12 passed, 0 failed');
    } finally {
      cleanup(dir);
    }
  });

  it('an open opportunity goes to its owner, the rule named with its version', () => {
    const d = routeItem(policy.gtm!, { kind: 'inbound', channel: 'form', account: { known: true, open_opportunity: true, employees: 3 } });
    expect(d).toEqual({ decided: true, rule: 'open-opportunity-to-owner', version: 1, action: { type: 'route', to: 'opportunity_owner' } });
  });
});

describe('no model call for an item a rule decides', () => {
  const policy = policyFrom({ 'POLICY.md': EXAMPLE });

  it('does not call the model when a rule decides', async () => {
    const model = vi.fn(async () => 'draft');
    const r = await routeOrModel(policy.gtm!, { kind: 'inbound', account: { known: true, open_opportunity: true } }, model);
    expect(model).not.toHaveBeenCalled();
    expect(r.decision.decided).toBe(true);
    expect(r.model).toBeUndefined();
  });

  it('calls the model once when no rule decides', async () => {
    const model = vi.fn(async () => 'draft');
    const r = await routeOrModel(policy.gtm!, { kind: 'inbound', account: { known: true, employees: 400 } }, model);
    expect(model).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ decision: { decided: false, rule: null }, model: 'draft' });
  });

  it('runs every starter test case without a model', async () => {
    const model = vi.fn(async () => 'draft');
    for (const t of policy.gtm!.tests.filter((x) => x.expect !== 'model')) await routeOrModel(policy.gtm!, t.item, model);
    expect(model).not.toHaveBeenCalled();
  });
});

describe('checking the gtm section', () => {
  const problems = (gtm: string, extra = '') => validateParsed(parsePolicy(withGtm(gtm, extra))).map((d) => `${d.severity} ${d.code} ${d.message}`);

  it('accepts a well formed section', () => {
    expect(problems(ONE_RULE)).toEqual([]);
  });

  it('needs an id, a version, a match and an action on each rule', () => {
    const out = problems('schema: gtm/v1\nrules:\n  - { match: { item: inbound } }');
    expect(out.join('\n')).toContain('.id must be');
    expect(out.join('\n')).toContain('.version must be a whole number');
    expect(out.join('\n')).toContain('.action must be a map');
  });

  it('refuses an unknown action, a route with no target and a reply with no template', () => {
    expect(problems(ONE_RULE.replace('{ type: reply, template: self_serve }', '{ type: email }')).join('\n')).toContain(`action.type must be ${GTM_ACTIONS.join(', ')}`);
    expect(problems(ONE_RULE.replace('{ type: reply, template: self_serve }', '{ type: route }')).join('\n')).toContain('action.to must be');
    expect(problems(ONE_RULE.replace('{ type: reply, template: self_serve }', '{ type: reply }')).join('\n')).toContain('action.template must name');
    expect(problems(ONE_RULE.replace('template: self_serve', 'to: support')).join('\n')).toContain('"to" does not go with type reply');
  });

  it('refuses a typing mistake in an item fact, and names outside item and lists', () => {
    expect(problems(ONE_RULE.replace('item.account.employees', 'item.acount.employees')).join('\n')).toContain('item.acount.employees is not an item fact');
    expect(problems(ONE_RULE.replace('item.account.employees', 'args.employees')).join('\n')).toContain('unknown name "args"; paths start with item or lists');
    expect(problems(ONE_RULE.replace('item.account.employees < 20', 'business_hours()')).join('\n')).toContain('unknown function "business_hours"');
    expect(problems(ONE_RULE.replace('item.account.employees', 'item.fields.seats'))).toEqual([]);
  });

  it('needs spec 0.2, and the hub refuses it at push', () => {
    const v01 = validateParsed(parsePolicy(`---\npolicy: t\ngtm:\n  schema: gtm/v1\n---\n`));
    expect(v01.map((d) => `${d.severity} ${d.code}`)).toEqual(['warning front-matter/unknown-key']);
    const push = validateParsed(parsePolicy(withGtm(ONE_RULE)), { forPush: true }).map((d) => d.code);
    expect(push).toContain('push/gtm');
  });

  it('a test must expect a rule that exists, or model', () => {
    const p = policyFrom({ 'POLICY.md': withGtm(`${ONE_RULE}\ntests:\n  - { item: { kind: inbound }, expect: no-such-rule }`) });
    expect(errs(p).join('\n')).toContain('expects rule "no-such-rule"');
  });

  it('a rule must read only lists the chain defines', () => {
    const p = policyFrom({ 'POLICY.md': withGtm(ONE_RULE.replace('item.account.employees < 20', 'item.account.domain in lists.rivals')) });
    expect(errs(p).join('\n')).toContain('reads lists.rivals');
  });
});

describe('a folder file only tightens the gtm section', () => {
  const org = withGtm(`${ONE_RULE}\nlists:\n  rivals: [rival.example]`);
  const child = (gtm: string) => `---\npolicy: child\nspec: "0.2"\nextends: ../POLICY.md\ngtm:\n${gtm.replace(/^/gm, '  ')}\n---\n`;

  it('refuses a folder rule that routes, replies or nurtures', () => {
    const p = policyFrom({ 'POLICY.md': org, 'team/POLICY.md': child('schema: gtm/v1\nrules:\n  - { id: mine, version: 1, match: { item: inbound }, action: { type: route, to: sales } }') }, 'team/POLICY.md');
    expect(errs(p).join('\n')).toContain('a folder file may only use merge, drop, hold_enrichment, stop');
  });

  it('puts a folder rule that does less ahead of the org rules', () => {
    const p = policyFrom({ 'POLICY.md': org, 'team/POLICY.md': child('schema: gtm/v1\nrules:\n  - { id: drop-rivals, version: 1, match: { item: "*", when: "item.person.email_domain in lists.rivals" }, action: { type: drop } }') }, 'team/POLICY.md');
    expect(errs(p)).toEqual([]);
    expect(p.gtm!.rules.map((r) => r.id)).toEqual(['drop-rivals', 'floor']);
    expect(routeItem(p.gtm!, { kind: 'inbound', person: { email_domain: 'rival.example' }, account: { employees: 5 } })).toMatchObject({ rule: 'drop-rivals' });
  });

  it('refuses a folder file that redefines a list an org rule reads', () => {
    const p = policyFrom({ 'POLICY.md': org, 'team/POLICY.md': child('schema: gtm/v1\nlists:\n  rivals: []') }, 'team/POLICY.md');
    expect(errs(p).join('\n')).toContain('gtm list "rivals" is already defined');
  });
});

describe('a rule changes only through a new version', () => {
  const build = (source: string, before?: string) => {
    const p = policyFrom({ 'POLICY.md': source });
    return salesascode.compile(p, ctxWith(before === undefined ? {} : { [SALESASCODE_RULES]: before }))[0]!.content;
  };
  const first = build(withGtm(ONE_RULE));

  it('refuses a changed rule that kept its version', () => {
    expect(() => build(withGtm(ONE_RULE.replace('< 20', '< 50')), first)).toThrow(TargetError);
    expect(() => build(withGtm(ONE_RULE.replace('< 20', '< 50')), first)).toThrow('set version: 2');
  });

  it('takes the change with a higher version, and a note change needs none', () => {
    expect(() => build(withGtm(ONE_RULE.replace('< 20', '< 50').replace('version: 1', 'version: 2')), first)).not.toThrow();
    expect(() => build(withGtm(`${ONE_RULE}\n    note: why`), first)).not.toThrow();
  });

  it('refuses a version that goes down', () => {
    const v3 = build(withGtm(ONE_RULE.replace('version: 1', 'version: 3')));
    expect(() => build(withGtm(ONE_RULE.replace('version: 1', 'version: 2')), v3)).toThrow('lower than version 3');
  });

  it('counts a change to a list the rule reads as a change to the rule', () => {
    const src = (rivals: string, version = 1) => withGtm(`schema: gtm/v1\nlists:\n  rivals: [${rivals}]\nrules:\n  - { id: r, version: ${version}, match: { item: "*", when: "item.person.email_domain in lists.rivals" }, action: { type: drop } }`);
    const before = build(src('a.example'));
    expect(() => build(src('a.example, b.example'), before)).toThrow('set version: 2');
    expect(() => build(src('a.example, b.example', 2), before)).not.toThrow();
  });
});

describe('the replay of past items', () => {
  it('lists the leads a raised size floor routes differently', () => {
    const before = policyFrom({ 'POLICY.md': EXAMPLE }).gtm!;
    const after = policyFrom({ 'POLICY.md': EXAMPLE.replace('employees < 20', 'employees < 50').replace(/(id: below-size-floor-self-serve\n\s+version: )1/, '$12') }).gtm!;
    const items = [
      { id: 'a', kind: 'inbound', account: { known: true, employees: 8 } },
      { id: 'b', kind: 'inbound', account: { known: true, employees: 30 } },
      { id: 'c', kind: 'inbound', account: { known: true, employees: 400 } },
      { id: 'd', kind: 'inbound', account: { known: true, employees: 30, open_opportunity: true } },
    ];
    const rows = replayGtm(before, after, items);
    expect(rows.map((r) => r.id)).toEqual(['b']);
    expect(rows[0]!.before).toEqual({ decided: false, rule: null });
    expect(rows[0]!.after).toMatchObject({ rule: 'below-size-floor-self-serve', version: 2 });
  });
});

describe('the salesascode target', () => {
  it('is built only when named or when its file is there', () => {
    const p = policyFrom({ 'POLICY.md': withGtm(ONE_RULE) });
    expect(selectTargets(p, ctxWith({})).map((t) => t.name)).not.toContain('salesascode');
    expect(selectTargets(p, ctxWith({}), 'salesascode').map((t) => t.name)).toEqual(['salesascode']);
    expect(selectTargets(p, ctxWith({ [SALESASCODE_RULES]: '{}' })).map((t) => t.name)).toEqual(['claude-code', 'codex', 'cursor', 'copilot', 'salesascode']);
  });

  it('refuses a policy with no gtm section', () => {
    const p = policyFrom({ 'POLICY.md': '---\npolicy: t\nspec: "0.2"\n---\n' });
    expect(() => salesascode.compile(p, ctxWith({}))).toThrow('has no gtm section');
  });

  it('writes the rule set with build', async () => {
    const dir = tempDir();
    try {
      cpSync(join(ROOT, 'examples/sales-team'), dir, { recursive: true });
      const r = await cli(['build', '--cwd', dir]);
      expect(r.code, r.err).toBe(0);
      const doc = JSON.parse(read(dir, SALESASCODE_RULES));
      expect(doc.schema).toBe('gtm/v1');
      expect(doc.rules.map((x: { id: string }) => x.id)).toContain('open-opportunity-to-owner');
      expect(doc.digest).toBe(loadPolicy('POLICY.md', { cwd: dir }).digest);
      expect((await cli(['build', '--cwd', dir])).out).toContain(`unchanged ${SALESASCODE_RULES}`);
    } finally {
      cleanup(dir);
    }
  });
});

describe('digest and schemas', () => {
  it('a file with no gtm section keeps its digest; a gtm change moves it', () => {
    const plain = policyFrom({ 'POLICY.md': '---\npolicy: t\nspec: "0.2"\n---\n' });
    expect('gtm' in canonicalPolicy(plain)).toBe(false);
    const a = policyFrom({ 'POLICY.md': withGtm(ONE_RULE) }).digest;
    const b = policyFrom({ 'POLICY.md': withGtm(ONE_RULE.replace('< 20', '< 21')) }).digest;
    expect(a).not.toBe(b);
  });

  const ajv = new Ajv2020.default({ allErrors: true, strict: false });

  it('policy.schema.json accepts the example front matter and refuses a bad action', () => {
    const validate = ajv.compile(loadSchema('0.2'));
    const p = parsePolicy(EXAMPLE);
    expect(validate(p.frontMatter), JSON.stringify(validate.errors)).toBe(true);
    const bad = JSON.parse(JSON.stringify(p.frontMatter));
    bad.gtm.rules[0].action = { type: 'route' };
    expect(validate(bad)).toBe(false);
  });

  it('gtm.schema.json accepts the compiled rule set, and the site serves the same files', () => {
    const schema = JSON.parse(readFileSync(join(ROOT, 'packages/cli/gtm.schema.json'), 'utf8'));
    const validate = ajv.compile(schema);
    const doc = salesascodeRules(policyFrom({ 'POLICY.md': EXAMPLE }));
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
    for (const [site, pkg] of [
      ['schema/gtm-v1.json', 'gtm.schema.json'],
      ['schema/v0.2.json', 'policy.schema.json'],
    ]) expect(readFileSync(join(ROOT, 'site/public', site!), 'utf8')).toBe(readFileSync(join(ROOT, 'packages/cli', pkg!), 'utf8'));
  });
});
