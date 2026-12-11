import { canonicalPolicy } from '../../merge/index.js';
import { GENERATED_LINE, allIds, type Target } from '../common.js';
import type { MergedPolicy } from '../../types.js';

export const POLICY_JSON = '.policyascode/policy.json';
export const SCHEMA_URL = 'https://policyascode.com/schema/v0.1.json';

/** The merged policy as plain JSON, for agents and frameworks that do not run this parser. */
export function policyJson(policy: MergedPolicy): Record<string, unknown> {
  const c = canonicalPolicy(policy);
  return {
    $schema: SCHEMA_URL,
    spec: policy.spec,
    policy: policy.policy,
    digest: policy.digest,
    generated_by: GENERATED_LINE,
    note: 'Edit POLICY.md, not this file.',
    files: policy.layers.map((l) => ({ path: l.file, policy: l.policy })),
    ...(policy.appliesTo ? { applies_to: policy.appliesTo } : {}),
    evaluation:
      'Within each file, rules are checked in order and the first match is that file\'s answer. Across files the strictest answer wins (deny, then require_approval, then auto_approve). If no file matches, default applies; with no default the result is require_approval.',
    ...(c.default ? { default: c.default } : {}),
    rules: policy.rules.map((r, i) => ({ ...c.rules[i], source: r.file, line: r.loc.line })),
    tests: policy.tests.map((t) => ({ ...(t.name ? { name: t.name } : {}), action: t.action, args: t.args, env: t.env, expect: t.expect })),
    sections: policy.sections.map((s) => ({
      heading: s.heading,
      level: s.level,
      prose: s.prose,
      source: s.file,
      rule_ids: policy.rules.filter((r) => r.section === s).map((r) => r.id),
    })),
  };
}

export const json: Target = {
  name: 'json',
  detect: (ctx) => ctx.exists(POLICY_JSON),
  compile: (policy) => [{ path: POLICY_JSON, content: JSON.stringify(policyJson(policy), null, 2) + '\n' }],
  enforces: () => [],
  advises: allIds,
};
