import { canonicalPolicy } from '../../merge/index.js';
import { GENERATED_LINE, allIds, type Target } from '../common.js';
import type { MergedPolicy } from '../../types.js';

export const POLICY_JSON = '.policyascode/policy.json';

/** The merged policy as plain JSON, for agents and frameworks that do not run this parser. */
export function policyJson(policy: MergedPolicy): Record<string, unknown> {
  const c = canonicalPolicy(policy);
  return {
    $schema: 'https://policyascode.com/schema/v0.1.json',
    spec: policy.spec,
    policy: policy.policy,
    digest: policy.digest,
    generated_by: GENERATED_LINE,
    note: 'Edit POLICY.md, not this file.',
    sources: policy.chain,
    ...(policy.appliesTo ? { applies_to: policy.appliesTo } : {}),
    evaluation: 'Rules are checked in order; the first rule whose match.action and match.when both match decides. If none matches, default applies; with no default the result is require_approval.',
    ...(c.default ? { default: c.default } : {}),
    rules: policy.rules.map((r, i) => ({ ...c.rules[i], source: r.file })),
    tests: policy.tests.map((t) => ({ ...(t.name ? { name: t.name } : {}), action: t.action, args: t.args, env: t.env, expect: t.expect })),
    sections: policy.sections.map((s) => ({
      heading: s.heading,
      level: s.level,
      prose: s.prose,
      source: s.file,
      rules: policy.rules.filter((r) => r.section === s).map((r) => r.id),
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
