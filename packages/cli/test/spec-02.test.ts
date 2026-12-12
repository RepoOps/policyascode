// Spec 0.2, item by item (rfcs/0001-spec-0.2.md).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { definePolicy, renderConfig } from '../src/config/index.js';
import { checkActionPattern, evaluate, matchAction, patternsOverlap } from '../src/eval/index.js';
import { explain } from '../src/explain.js';
import { hookChecks } from '../src/hook/actions.js';
import { runHook } from '../src/hook/claude-code.js';
import { checkDraft, ruleFields, RULE_FIELDS } from '../src/say/index.js';
import { criticalClasses, criticalKeys, loadSchema } from '../src/schema/index.js';
import { checkSection } from '../src/schema/sections.js';
import { renderBody } from '../src/targets/common.js';
import { policyJson } from '../src/targets/json/index.js';
import { loadPolicy } from '../src/merge/index.js';
import { createPolicyServer } from '../src/mcp/server.js';
import { cleanup, cli, policyFrom, tempDir } from './helpers.js';

interface Parts {
  fm?: string;
  rules?: string;
  tests?: string;
}
const text = ({ fm = 'default: { effect: require_approval, approvers: [role:owner] }', rules, tests }: Parts) =>
  `---\npolicy: t\nspec: "0.2"\n${fm}\n---\n${rules ? `\n\`\`\`rules\n${rules}\n\`\`\`\n` : ''}${tests ? `\n\`\`\`tests\n${tests}\n\`\`\`\n` : ''}`;
const load = (p: Parts) => policyFrom({ 'POLICY.md': text(p) });
const codes = (p: Parts, severity?: 'error' | 'warning') => load(p).diagnostics.filter((d) => !severity || d.severity === severity).map((d) => d.code);
const rule = (fields: string) => `- { id: a, match: { action: x.y }, ${fields} }`;

describe('item 1: env is a word, context is the map', () => {
  it('reads both, and a missing one is null', () => {
    const p = load({
      rules: `- { id: prod, match: { action: x.y, when: "env == 'production' && context.stage != 'canary'" }, effect: deny }`,
      tests: `- { action: x.y, env: production, context: { stage: full }, expect: deny }
- { action: x.y, env: test, context: { stage: full }, expect: require_approval }
- { action: x.y, env: production, expect: require_approval }
- { action: x.y, expect: require_approval }`,
    });
    expect(p.diagnostics).toEqual([]);
    for (const t of p.tests) expect(evaluate(p, t).effect, JSON.stringify(t)).toBe(t.expect);
  });

  it('a map under env in a test, or env.<name> in a rule, names context', () => {
    const bad = load({ rules: `- { id: a, match: { action: x.y, when: "env.stage == 'prod'" }, effect: deny }`, tests: '- { action: x.y, env: { stage: prod }, expect: deny }' });
    expect(bad.diagnostics.map((d) => `${d.code} ${d.message}`)).toEqual([expect.stringMatching(/^when\/env-word .*context\.stage/), expect.stringMatching(/^test\/env .*put the map under "context"/)]);
  });

  it('--env gives a word to test cases without one, and to the hook', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), text({ rules: `- { id: prod, match: { action: shell.command.run, when: "env == 'production'" }, effect: deny }`, tests: '- { action: shell.command.run, args: { command: ls }, expect: deny }' }));
      expect((await cli(['test', '--cwd', dir])).code).toBe(1);
      expect((await cli(['test', '--cwd', dir, '--env', 'production'])).code).toBe(0);
      const call = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: dir });
      expect(runHook(call, { cwd: dir })).toBe('');
      expect(runHook(call, { cwd: dir, env: 'production' })).toContain('"deny"');
      expect((await cli(['build', '--cwd', dir, '--env', 'x'])).err).toContain('--env works with test, mcp and hook');
    } finally {
      cleanup(dir);
    }
  });

  it('a rule that reads env, context or a hosted name is advice for the hook', () => {
    for (const when of ["env == 'production'", "context.a == 'b'", "agent.id == 'x'"]) expect(hookChecks({ effect: 'deny', match: { action: 'shell.command.run', when } })).toBe(false);
  });
});

describe('item 2: approvers', () => {
  it('takes member: and user:, and warns on a role the hub does not know', () => {
    expect(codes({ rules: rule('effect: require_approval, approvers: ["member:mem_1", "user:a@example.com", "group:ops", "role:admin"]') })).toEqual([]);
    const p = load({ rules: rule('effect: require_approval, approvers: ["role:operator"]') });
    expect(p.diagnostics).toMatchObject([{ severity: 'warning', code: 'rule/unknown-role' }]);
    expect(p.diagnostics[0]!.message).toContain('group:operators');
    expect(codes({ rules: rule('effect: require_approval, approvers: ["person:a"]') }, 'error')).toEqual(['rule/approvers']);
  });
});

describe('item 3: * as any segment, and MCP names', () => {
  it('matches one or more segments wherever it sits', () => {
    expect(matchAction('code.*.production', 'code.deploy.production')).toBe(true);
    expect(matchAction('code.*.production', 'code.deploy.eu.production')).toBe(true);
    expect(matchAction('code.*.production', 'code.production')).toBe(false);
    expect(matchAction('*.read', 'file.read')).toBe(true);
    expect(matchAction('*.*', 'file')).toBe(false);
    expect(matchAction('a.*.c.*', 'a.b.c.d.e')).toBe(true);
    expect(matchAction('*', 'x')).toBe(true);
  });

  it('finds keys two patterns share', () => {
    expect(patternsOverlap('pay.*.create', 'pay.invoice.*')).toBe(true);
    expect(patternsOverlap('code.*', 'code.deploy.*')).toBe(true);
    expect(patternsOverlap('code.*.x', 'file.*')).toBe(false);
    expect(patternsOverlap('a.b', 'a.b.*')).toBe(false);
  });

  it('keeps the hub grammar, with the MCP exception', () => {
    for (const ok of ['*', 'code.*.production', '*.read', 'mcp.GitHub.create-issue', 'mcp.github.*', 'mcp.*.delete_repo', 'mcp.*', 'mcp.s.a.b-c', 'git.push']) expect(checkActionPattern(ok, '0.2'), ok).toBeUndefined();
    for (const bad of ['Code.deploy', 'code.dep-loy', 'code.1x', 'code.dep*', 'a..b', 'mcp.-x.y', 'mcp.github.create_*']) expect(checkActionPattern(bad, '0.2'), bad).toBeTypeOf('string');
  });

  it('the hook enforces a middle * that reaches its actions', () => {
    expect(hookChecks({ effect: 'deny', match: { action: 'code.*.push' } })).toBe(true);
    expect(hookChecks({ effect: 'deny', match: { action: 'mcp.*.delete_repo' } })).toBe(true);
    expect(hookChecks({ effect: 'deny', match: { action: 'code.*.production' } })).toBe(false);
  });
});

describe('item 4: risk', () => {
  it('takes four levels', () => {
    for (const r of ['low', 'medium', 'high', 'critical']) expect(codes({ rules: rule(`effect: deny, risk: ${r}`) })).toEqual([]);
    expect(codes({ rules: rule('effect: deny, risk: severe') })).toEqual(['rule/risk']);
  });
});

describe('item 5: the critical key list', () => {
  const allow = (action: string, when?: string) => `- { id: a, match: { action: "${action}"${when ? `, when: "${when}"` : ''} }, effect: auto_approve }`;

  it('ships the six classes with exact, sorted keys', () => {
    const c = criticalClasses();
    expect(c.format).toBe('policyascode-critical-classes/v1');
    expect(Object.keys(c.classes)).toEqual(['code', 'access', 'credentials', 'money', 'members', 'publishing']);
    for (const keys of Object.values(c.classes)) expect(keys).toEqual([...new Set(keys)].sort());
    expect(criticalKeys().length).toBeGreaterThan(100);
  });

  it('the copies the site serves are the same files', () => {
    const root = join(import.meta.dirname, '../../..');
    for (const [site, pkg] of [
      ['critical-classes/v1.json', 'src/schema/critical-classes.v1.json'],
      ['schema/v0.2.json', 'policy.schema.json'],
      ['schema/v0.1.json', 'policy.schema.v0.1.json'],
    ]) expect(readFileSync(join(root, 'site/public', site!), 'utf8'), site).toBe(readFileSync(join(root, 'packages/cli', pkg!), 'utf8'));
  });

  it('auto_approve on a listed key is an error, also through * and with a condition', () => {
    for (const r of [allow('payment.payout.create'), allow('code.*'), allow('*.production'), allow('access.grant', 'args.small'), allow('repoops.agent.draft')]) {
      expect(codes({ rules: r }, 'error'), r).toEqual(['critical/listed-key']);
    }
    expect(load({ rules: allow('code.*') }).diagnostics[0]!.message).toContain('code.deploy.production');
  });

  it('an earlier rule with no condition settles the key', () => {
    const before = (extra: string) => `- { id: b, match: { action: code.deploy.production${extra} }, effect: deny }\n${allow('code.deploy.*')}`;
    expect(codes({ rules: before('') })).toEqual(['critical/auto-approve']);
    expect(codes({ rules: before(', when: "args.x"') })).toEqual(['critical/listed-key']);
  });

  it('the prefixes still warn for a key the list does not name', () => {
    expect(load({ rules: allow('code.deploy.staging') }).diagnostics).toMatchObject([{ severity: 'warning', code: 'critical/auto-approve' }]);
    expect(codes({ rules: allow('file.read') })).toEqual([]);
  });

  it('default: auto_approve is a warning that says what the hub does and how to fix it', () => {
    const p = load({ fm: 'default: { effect: auto_approve }' });
    expect(p.diagnostics).toMatchObject([{ severity: 'warning', code: 'critical/default' }]);
    expect(p.diagnostics[0]!.message).toMatch(/The hub refuses this default at push\. To fix it, set the default to require_approval/);
  });
});

describe('validate --for-push', () => {
  const run = async (source: string, ...flags: string[]) => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), source);
      return await cli(['validate', '--cwd', dir, ...flags]);
    } finally {
      cleanup(dir);
    }
  };

  it('makes what the hub refuses an error', async () => {
    const source = text({
      fm: 'default: { effect: auto_approve }',
      rules: '- { id: A, match: { action: x.y }, effect: require_approval, approvers: ["role:operator"], timeout: 100d, escalate: [{ after: 1h, to: cto }] }',
    });
    const plain = await run(source);
    expect(plain.code).toBe(0);
    for (const code of ['critical/default', 'push/id', 'rule/unknown-role', 'rule/duration-limit', 'push/escalate']) expect(plain.err).toMatch(new RegExp(`${code} .*\\(warning\\)`));
    const push = await run(source, '--for-push');
    expect(push.code).toBe(1);
    expect(push.err).not.toContain('(warning)');
    expect(push.err).toContain('5 errors');
  });

  it('checks a 0.1 file the same way, which plain validate does not', async () => {
    const source = '---\npolicy: t\n---\n```rules\n- { id: a, match: { action: access.grant }, effect: auto_approve }\n```\n';
    expect((await run(source)).code).toBe(0);
    const push = await run(source, '--for-push');
    expect(push.code).toBe(1);
    expect(push.err).toContain('critical/listed-key');
    expect(push.err).toContain('push/default');
  });

  it('passes a file the hub takes, and works only with validate', async () => {
    const r = await run(text({ rules: rule('effect: auto_approve') }), '--for-push');
    expect(r.code).toBe(0);
    expect(r.out).toContain('is valid for the hub');
    expect((await cli(['build', '--for-push'])).err).toContain('--for-push works with validate');
  });
});

describe('validate --for-push refuses what the hub refuses', () => {
  const push = (rules: string, extra: Record<string, string> = {}, entry?: string) =>
    loadPolicy(entry ?? 'POLICY.md', { cwd: process.cwd(), forPush: true, readFile: (abs) => ({ 'POLICY.md': text({ rules }), ...extra })[abs.replace(/\\/g, '/').split('/').slice(-(entry?.split('/').length ?? 1)).join('/')] });
  const found = (rules: string) => push(rules).diagnostics.map((d) => `${d.severity} ${d.code}`);
  const deny = (action: string, when?: string) => `- { id: a, match: { action: "${action}"${when ? `, when: "${when}"` : ''} }, effect: deny }`;

  it.each([
    ['an old key', deny('git.push'), 'error action/old-key'],
    ['an old key through a wildcard', deny('git.*'), 'error action/old-key'],
    ['an old shell key', deny('shell.exec'), 'error action/old-key'],
    ['a leading star', deny('*.push'), 'error push/action'],
    ['context', deny('a.b', "context.ci == 'true'"), 'warning push/context'],
    ['an env the hub never has', deny('a.b', "env == 'prod'"), 'warning push/env'],
    ['one in a list', deny('a.b', "env in ['production', 'staging']"), 'warning push/env'],
    ['a pattern from args', deny('a.b', 'glob(args.p, args.q)'), 'error push/glob'],
    ['a long pattern', deny('a.b', `glob(args.p, '${'a'.repeat(201)}')`), 'error push/glob'],
    ['nine wildcards', deny('a.b', "glob(args.p, '*a*a*a*a*a*a*a*a*')"), 'error push/glob'],
    ['a long condition', deny('a.b', `args.a == '${'x'.repeat(2000)}'`), 'error push/when'],
    ['a bad group name', '- { id: a, match: { action: a.b }, effect: require_approval, approvers: ["group:a/b!"] }', 'error push/approver'],
    ['six steps', `- { id: a, match: { action: a.b }, effect: require_approval, approvers: ["role:owner"], escalate: [${[1, 2, 3, 4, 5, 6].map((h) => `{ after: ${h}h, to: "role:admin" }`).join(', ')}] }`, 'error push/escalate'],
    ['a step after the timeout', '- { id: a, match: { action: a.b }, effect: require_approval, approvers: ["role:owner"], timeout: 1h, escalate: [{ after: 2h, to: "role:admin" }] }', 'error push/escalate'],
    ['201 rules', Array.from({ length: 201 }, (_, i) => `- { id: r${i}, match: { action: a.b }, effect: deny }`).join('\n'), 'error push/rules'],
  ])('%s', (_name, rules, code) => {
    expect(found(rules)).toContain(code);
  });

  it('says that a rule on another env word never matches there', () => {
    expect(push(deny('a.b', "env == 'prod'")).diagnostics[0]!.message).toContain('so there this rule never matches');
  });

  it('now compared with text, next to the warning every file gets', () => {
    expect(found(deny('a.b', "now > '2026'"))).toContain('error push/now');
  });

  it('takes the two words the hub has, a star alone or inside, and the new keys', () => {
    for (const rules of [deny('a.b', "env == 'production'"), deny('a.b', "env in ['production', 'test']"), deny('*'), deny('code.*.production'), deny('code.branch.push'), deny('mcp.GitHub.create-issue')]) expect(found(rules), rules).toEqual([]);
  });

  it('refuses a chain of three files', () => {
    const child = (parent: string) => `---\npolicy: c\nspec: "0.2"\nextends: ${parent}\n---\n`;
    const files: Record<string, string> = { 'P0.md': text({}), 'P1.md': child('P0.md'), 'P2.md': child('P1.md') };
    const load3 = (entry: string) => loadPolicy(entry, { cwd: process.cwd(), forPush: true, readFile: (abs) => files[/P\d\.md$/.exec(abs)?.[0] ?? ''] });
    expect(load3('P1.md').diagnostics).toEqual([]);
    expect(load3('P2.md').diagnostics.map((d) => d.code)).toEqual(['push/overlays']);
  });

  it('a plain 0.1 validate says none of it', () => {
    const p = policyFrom({ 'POLICY.md': `---\npolicy: t\ndefault: { effect: deny }\n---\n\`\`\`rules\n${deny('a.b', "env.x == 'y' || glob(args.p, args.q)")}\n\`\`\`\n` });
    expect(p.diagnostics).toEqual([]);
  });
});

describe('an approval that a missing value would give', () => {
  const allow = (when: string, effect = 'auto_approve') => `- { id: a, match: { action: x.y, when: "${when}" }, effect: ${effect} }`;

  it('warns on "!" before env, context and hosted names in an auto_approve rule', () => {
    for (const when of ["!(env == 'production')", "!(context.prod == 'x')", '!(cost > 100)', '!business_hours()', "args.a && !(env == 'test')"]) {
      expect(codes({ rules: allow(when) }), when).toContain('when/negated-missing');
      expect(codes({ rules: allow(when, 'deny') }), when).not.toContain('when/negated-missing');
    }
    for (const when of ["env == 'test'", "env != 'production'", '!args.force']) expect(codes({ rules: allow(when) }), when).not.toContain('when/negated-missing');
  });
});

describe('where the default warning shows', () => {
  it('validate says it once, and build, test and diff do not', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), text({ fm: 'default: { effect: auto_approve }', tests: '- { action: x.y, expect: auto_approve }' }));
      expect((await cli(['validate', '--cwd', dir])).err.match(/critical\/default/g)).toHaveLength(1);
      for (const c of ['build', 'test', 'diff']) expect((await cli([c, '--cwd', dir])).err, c).not.toContain('critical/default');
    } finally {
      cleanup(dir);
    }
  });
});

describe('mcp and the 0.2 env', () => {
  const ask = async (env: unknown, word?: string) => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), text({ fm: 'default: { effect: auto_approve }', rules: `- { id: prod, match: { action: x.y, when: "env == 'production'" }, effect: deny }` }));
      const server = createPolicyServer({ cwd: dir, version: 'test', ...(word ? { env: word } : {}) });
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't', version: '1' });
      await Promise.all([server.connect(a), client.connect(b)]);
      const r = await client.callTool({ name: 'policy_explain', arguments: { action: 'x.y', ...(env !== undefined ? { env } : {}) } });
      await client.close();
      return { error: r.isError === true, text: (r.content as Array<{ text: string }>)[0]!.text };
    } finally {
      cleanup(dir);
    }
  };

  it('--env wins over the env a caller sends', async () => {
    expect((await ask('test', 'production')).text).toContain('"deny"');
    expect((await ask(undefined, 'production')).text).toContain('"deny"');
    expect((await ask('production')).text).toContain('"deny"');
    expect((await ask('test')).text).toContain('"auto_approve"');
  });

  it('refuses a map', async () => {
    const r = await ask({ stage: 'production' });
    expect(r.error).toBe(true);
    expect(r.text).toContain('env is a word');
  });
});

describe('item 6: the org default is an answer', () => {
  const ask = '- { id: ask, match: { action: file.read }, effect: require_approval, approvers: ["group:svc"] }';
  const bad = (p: ReturnType<typeof policyFrom>) => p.diagnostics.filter((d) => d.severity === 'error');
  const child = (rules: string) => `---\npolicy: svc\nspec: "0.2"\nextends: ../POLICY.md\n---\n\`\`\`rules\n${rules}\n\`\`\`\n`;
  const chain = (orgDefault: string, orgRules?: string) =>
    policyFrom({ 'POLICY.md': text({ fm: `default: ${orgDefault}`, ...(orgRules ? { rules: orgRules } : {}) }), 'svc/POLICY.md': child(ask) }, 'svc/POLICY.md');

  it('a stricter default wins over a child rule', () => {
    const p = chain('{ effect: deny }');
    expect(evaluate(p, { action: 'file.read' })).toMatchObject({ effect: 'deny', rule: '(default)' });
    expect(explain(p, { action: 'file.read' })).toMatchObject({ verdict: 'deny', rule_id: '(default)', reason: expect.stringContaining('stricter than rule "ask"') });
  });

  it('a child still tightens, and on a tie its own route is used', () => {
    expect(evaluate(chain('{ effect: auto_approve }'), { action: 'file.read' })).toMatchObject({ effect: 'require_approval', rule: 'ask', approvers: ['group:svc'] });
    const tie = chain('{ effect: require_approval, approvers: ["group:svc", "role:owner"] }');
    expect(bad(tie)).toEqual([]);
    expect(evaluate(tie, { action: 'file.read' })).toMatchObject({ rule: 'ask', approvers: ['group:svc'] });
  });

  it.each([
    ['names someone else', '{ effect: deny }', 'approvers: ["group:a"]', 'approvers: ["group:a", "group:b"]', 'it names group:b'],
    ['needs fewer approvals', '{ effect: deny }', 'approvers: ["group:a"], required_approvals: 2', 'approvers: ["group:a"]', 'it needs 1 approval, not 2'],
    ['escalates to someone else', '{ effect: deny }', 'approvers: ["group:a"]', 'approvers: ["group:a"], escalate: [{ after: 1h, to: "group:c" }]', 'it escalates to group:c'],
    ['rejects where the org denies', '{ effect: deny }', 'approvers: ["group:a"], on_expire: deny', 'approvers: ["group:a"]', 'it does not deny when the time runs out'],
    ['waits longer', '{ effect: deny }', 'approvers: ["group:a"], timeout: 4h', 'approvers: ["group:a"]', 'it waits 24h, longer than 4h'],
  ])('a child rule that %s is an error naming the org rule', (_name, def, org, own, why) => {
    const files = (o: string, c: string) =>
      policyFrom(
        {
          'POLICY.md': text({ fm: `default: ${def}`, rules: `- { id: org, match: { action: "file.*" }, effect: require_approval, ${o} }` }),
          'svc/POLICY.md': child(`- { id: own, match: { action: file.read }, effect: require_approval, ${c} }`),
        },
        'svc/POLICY.md',
      );
    expect(bad(files(org, own))).toMatchObject([{ code: 'merge/loosen', file: 'svc/POLICY.md', message: expect.stringContaining(`rule "own" asks less than rule "org" in POLICY.md: ${why}`) }]);
    expect(bad(files(org, org))).toEqual([]);
  });

  it('compares a child rule with the default too, and not with rules that settle the action first', () => {
    const p = (orgRules: string) => policyFrom({ 'POLICY.md': text({ rules: orgRules }), 'svc/POLICY.md': child(ask) }, 'svc/POLICY.md');
    const allow = (when: string) => `- { id: ok, match: { action: file.read${when} }, effect: auto_approve }`;
    expect(bad(p(allow('')))).toEqual([]);
    expect(bad(p(allow(', when: "args.x"')))).toMatchObject([{ message: expect.stringContaining('asks less than the default in POLICY.md') }]);
    // pay.*.create and pay.invoice.* meet at pay.invoice.create.
    const meet = policyFrom({ 'POLICY.md': text({ fm: 'default: { effect: deny }', rules: '- { id: org, match: { action: pay.*.create }, effect: require_approval, approvers: ["group:a"] }' }), 'svc/POLICY.md': child('- { id: own, match: { action: pay.invoice.* }, effect: require_approval, approvers: ["group:b"] }') }, 'svc/POLICY.md');
    expect(bad(meet)).toHaveLength(1);
  });

  it('an org rule answers in place of the default', () => {
    expect(evaluate(chain('{ effect: deny }', '- { id: ok, match: { action: file.read }, effect: auto_approve }'), { action: 'file.read' })).toMatchObject({ effect: 'require_approval', rule: 'ask' });
  });

  it('every file in a chain uses one spec', () => {
    const p = policyFrom({ 'POLICY.md': text({}), 'svc/POLICY.md': '---\npolicy: svc\nextends: ../POLICY.md\n---\n' }, 'svc/POLICY.md');
    expect(p.diagnostics.map((d) => d.code)).toContain('extends/spec');
  });

  it('the hook denies on the org default when a folder rule only asks', () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, 'svc'));
      writeFileSync(join(dir, 'POLICY.md'), text({ fm: 'default: { effect: deny }' }));
      writeFileSync(join(dir, 'svc', 'POLICY.md'), child(ask));
      writeFileSync(join(dir, 'svc', 'a.txt'), 'x');
      const read = (f: string) => runHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(dir, f) }, cwd: dir }), { cwd: dir });
      const out = JSON.parse(read('svc/a.txt')).hookSpecificOutput;
      expect(out.permissionDecision).toBe('deny');
      expect(out.permissionDecisionReason).toContain('org default, which is stricter than the folder rule');
      expect(read('b.txt')).toBe('');
    } finally {
      cleanup(dir);
    }
  });
});

describe('item 8: names only the hub fills in', () => {
  it('are empty here, with a warning', () => {
    const p = load({ rules: '- { id: a, match: { action: x.y, when: "agent.verified == true && cost > 5" }, effect: deny }' });
    expect(p.diagnostics).toMatchObject([{ severity: 'warning', code: 'when/hosted-name' }]);
    expect(p.diagnostics[0]!.message).toContain('agent, cost are filled in by the hub only');
    expect(evaluate(p, { action: 'x.y' }).rule).toBe('(default)');
    for (const when of ['business_hours()', "args.a.matches('x')", "matches(args.a, 'x')"]) {
      const f = load({ rules: `- { id: a, match: { action: x.y, when: "${when}" }, effect: deny }` });
      expect(f.diagnostics, when).toMatchObject([{ severity: 'warning', code: 'when/hosted-name' }]);
      expect(evaluate(f, { action: 'x.y', args: { a: 'x' } }).rule, when).toBe('(default)');
      expect(hookChecks({ effect: 'deny', match: { action: 'shell.command.run', when } }), when).toBe(false);
    }
    expect(codes({ rules: '- { id: a, match: { action: x.y, when: "other()" }, effect: deny }' })).toEqual(['when/unknown-function']);
  });
});

describe('glob() reads plain paths', () => {
  const matches = (effect: string, when: string, path: string) =>
    evaluate(load({ fm: 'default: { effect: deny }', rules: `- { id: r, match: { action: x.y, when: "${when}" }, effect: ${effect}${effect === 'require_approval' ? ', approvers: ["role:owner"]' : ''} }` }), { action: 'x.y', args: { p: path } }).rule === 'r';
  const g = (pattern: string) => `glob(args.p, '${pattern}')`;

  it('drops ./, // and .. on both sides, under every effect', () => {
    for (const effect of ['deny', 'require_approval', 'auto_approve']) {
      for (const p of ['etc/a', './etc/a', 'etc//a', 'x/../etc/a', 'etc/./a']) expect(matches(effect, g('etc/**'), p), `${effect} ${p}`).toBe(true);
      expect(matches(effect, g('./etc//**'), 'etc/a')).toBe(true);
      expect(matches(effect, g('etc/**'), '../etc/a')).toBe(false);
      expect(matches(effect, g('etc/**'), 'etc/../b')).toBe(false);
      expect(matches(effect, g('/etc/**'), '/etc/a')).toBe(true);
      expect(matches(effect, g('/etc/**'), 'etc/a')).toBe(false);
      expect(matches(effect, g('etc/**'), 'C:/etc/a')).toBe(false);
    }
  });

  it('a leading slash is no way around a hold and no way into an approval', () => {
    for (const p of ['/etc/passwd', '/../etc/passwd', '//etc/passwd']) {
      expect(matches('deny', g('etc/**'), p), p).toBe(true);
      expect(matches('require_approval', g('etc/**'), p), p).toBe(true);
      expect(matches('auto_approve', g('etc/**'), p), p).toBe(false);
      expect(matches('auto_approve', `!${g('etc/**')}`, p), p).toBe(false);
      expect(matches('deny', `!${g('etc/**')}`, p), p).toBe(true);
    }
    expect(matches('deny', `${g('etc/**')} && !${g('etc/public/**')}`, '/etc/public/x')).toBe(false);
    expect(matches('deny', g('*/x'), '/x')).toBe(true);
  });

  it('a 0.1 file compares paths as written', () => {
    const old = policyFrom({ 'POLICY.md': `---\npolicy: t\n---\n\`\`\`rules\n- { id: r, match: { action: x.y, when: "${g('etc/**')}" }, effect: deny }\n\`\`\`\n` });
    expect(evaluate(old, { action: 'x.y', args: { p: '/etc/a' } }).rule).toBe('(no rule)');
    expect(evaluate(old, { action: 'x.y', args: { p: './etc/a' } }).rule).toBe('(no rule)');
  });
});

describe('item 9: settings sections', () => {
  const good: Record<string, unknown> = {
    agent_policy: {
      servers: [
        { name: 'github', url: 'https://example.com/mcp', tools: ['*'] },
        { name: 'local', command: ['node', 's.js'], tools: ['a-b'] },
      ],
      approvals: [{ kind: 'shell', pattern: 'rm *' }],
    },
    spend: [{ contextfile_agent_id: '00000000-0000-0000-0000-000000000000', acts_for: 'usr_0123456789', purchasing: { cap_cents_month: 100 }, publishing: null }],
    request_conditions: [{ match: 'refund.*', managed_device: true, time_window: { days: [1, 2], start: '09:00', end: '17:00', timezone: 'Europe/London' } }],
    client_trust: { mode: 'domains', domains: ['claude.ai'] },
    toolsets: [{ schema: 'toolset/v1', slug: 'base', tools: [], connect: {}, more: 1 }],
    egress_hosts: [{ subject: '*', hosts: ['@npm', '*.example.com', '10.0.0.1'] }],
    critical_classes: { code: ['code.deploy.production'] },
  };

  it.each(Object.entries(good))('%s: takes a good one', (name, value) => {
    expect(checkSection(name as never, value)).toEqual([]);
  });

  it.each([
    ['agent_policy', { servers: [{ name: 'a', tools: [], url: 'https://a.b', command: ['x'] }] }, 'a url or a command, not both'],
    ['agent_policy', { server: [] }, 'no field "server"'],
    ['spend', [{ acts_for: 'usr_0123456789' }], 'needs "contextfile_agent_id"'],
    ['request_conditions', [{ match: 'x', time_window: { days: [7], start: '9', end: '17:00', timezone: 'Mars' } }], 'days[0]'],
    ['client_trust', { mode: 'domains' }, 'at least one domain'],
    ['toolsets', [{ schema: 'toolset/v2', slug: 'a1', tools: [], connect: {} }], 'toolset/v1'],
    ['egress_hosts', [{ subject: 'me', hosts: [] }], 'subject'],
    ['critical_classes', ['x'], 'must be a map'],
  ])('%s: names what is wrong', (name, value, part) => {
    expect(checkSection(name as never, value).join('; ')).toContain(part);
  });

  it('are checked in 0.2 files, do not change a decision, and an edited class list warns', () => {
    const fm = (o: Record<string, unknown>) => ['default: { effect: deny }', ...Object.entries(o).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)].join('\n');
    const { critical_classes, ...settings } = good;
    expect(codes({ fm: fm(settings) })).toEqual([]);
    expect(codes({ fm: fm({ critical_classes }) })).toEqual(['front-matter/critical-classes']);
    expect(codes({ fm: fm({ critical_classes: criticalClasses().classes }) })).toEqual([]);
    expect(codes({ fm: fm({ client_trust: { mode: 'all' } }) }, 'error')).toEqual(['front-matter/section']);
    expect(load({ fm: fm(settings) }).digest).toBe(load({ fm: 'default: { effect: deny }' }).digest);
  });
});

describe('item 10: note and the approval cap', () => {
  it('takes a note up to 200 characters and shows it with the rule', () => {
    const p = load({ rules: rule('effect: deny, note: Finance asked for this') });
    expect(p.rules[0]!.note).toBe('Finance asked for this');
    expect(renderBody(p)).toContain('- `a`: deny `x.y`. Finance asked for this.');
    expect(codes({ rules: rule(`effect: deny, note: "${'x'.repeat(201)}"`) })).toEqual(['rule/note']);
  });

  it('caps required_approvals at 10', () => {
    const n = (k: number) => codes({ rules: rule(`effect: require_approval, approvers: ["role:owner"], required_approvals: ${k}`) });
    expect(n(10)).toEqual([]);
    expect(n(11)).toEqual(['rule/required_approvals']);
  });
});

describe('the parts around the format', () => {
  it('policy.json names the 0.2 schema, and the schema takes it', () => {
    const p = load({
      rules: `- { id: a, match: { action: code.*.staging, when: "env == 'test' && context.ok" }, effect: require_approval, approvers: ["user:a@example.com"], risk: low, note: why, required_approvals: 2 }`,
      tests: '- { action: code.deploy.staging, env: test, context: { ok: true }, expect: require_approval }',
    });
    expect(p.diagnostics).toEqual([]);
    const j = policyJson(p);
    expect(j.$schema).toBe('https://policyascode.com/schema/v0.2.json');
    expect(j.spec).toBe('0.2');
    expect(j.tests).toEqual([{ action: 'code.deploy.staging', args: {}, env: 'test', context: { ok: true }, expect: 'require_approval' }]);
    const v02 = new Ajv2020.default({ allErrors: true, strict: false }).compile(loadSchema());
    expect(v02(j), JSON.stringify(v02.errors)).toBe(true);
    const base = { policy: 'x', spec: '0.2' };
    for (const bad of [
      { policy: 'x' },
      { ...base, rules: [{ id: 'a', match: { action: 'Code.x' }, effect: 'deny' }] },
      { ...base, rules: [{ id: 'a', match: { action: 'x' }, effect: 'deny', required_approvals: 11 }] },
      { ...base, tests: [{ action: 'x', env: {}, expect: 'deny' }] },
    ]) expect(v02(bad), JSON.stringify(bad)).toBe(false);
  });

  it('a config can write a 0.2 policy', () => {
    const md = renderConfig(
      definePolicy({
        policy: 'c',
        spec: '0.2',
        default: { effect: 'deny' },
        client_trust: { mode: 'any' },
        sections: [
          {
            heading: 'A',
            rules: [{ id: 'a', match: { action: 'x.*.y' }, effect: 'deny', risk: 'low', note: 'why' }],
            tests: [{ action: 'x.q.y', env: 'test', context: { a: 1 }, expect: 'deny' }],
          },
        ],
      }),
      'policy.config.ts',
    );
    const p = policyFrom({ 'POLICY.md': md });
    expect(p.spec).toBe('0.2');
    expect(p.diagnostics).toEqual([]);
  });

  it('say drafts in the spec of the file', () => {
    expect(ruleFields('0.1')).toBe(RULE_FIELDS);
    expect(ruleFields('0.2')).toContain('context.<field>');
    expect(ruleFields('0.2')).not.toContain('env.<field>');
    const draft = { rule: { id: 'a', match: { action: 'code.*.production' }, effect: 'deny' }, tests: [{ action: 'code.deploy.production', expect: 'deny' }] };
    expect(checkDraft(draft, '0.2')).toEqual([]);
    expect(checkDraft(draft)).not.toEqual([]);
  });

  it('a spec this CLI does not know is an error', () => {
    const p = policyFrom({ 'POLICY.md': '---\npolicy: t\nspec: "0.3"\n---\n' });
    expect(p.diagnostics).toMatchObject([{ severity: 'error', code: 'front-matter/spec', message: 'this CLI reads spec "0.1" and "0.2", not "0.3"' }]);
  });
});
