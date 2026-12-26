import { canonicalAction, OLD_ACTION_KEYS } from '../../eval/index.js';
import { canonicalPolicy } from '../../merge/index.js';
import { GENERATED_LINE, allIds, type Target } from '../common.js';
import type { MergedPolicy, Spec } from '../../types.js';

export const POLICY_JSON = '.policyascode/policy.json';
export const schemaUrl = (spec: Spec): string => `https://policyascode.com/schema/v${spec}.json`;

/**
 * The merged policy as plain JSON, for agents and frameworks that do not run this parser.
 * A rule or test written with an old action key (git.push) is written with the new key
 * (code.branch.push), so a reader that compares keys gets the same answer as the hook.
 * `action_aliases` lists the old names, for wildcard patterns such as git.* that keep them.
 */
export function policyJson(policy: MergedPolicy): Record<string, unknown> {
  const c = canonicalPolicy(policy);
  return {
    $schema: schemaUrl(policy.spec),
    spec: policy.spec,
    policy: policy.policy,
    digest: policy.digest,
    generated_by: GENERATED_LINE,
    note: 'Edit POLICY.md, not this file.',
    ...(policy.packs ? { packs: policy.packs.map((k) => ({ name: k.name, major: k.major, digest: k.digest, source: k.file })) } : {}),
    files: policy.layers.map((l) => ({ path: l.file, policy: l.policy })),
    ...(policy.appliesTo ? { applies_to: policy.appliesTo } : {}),
    evaluation:
      'Within each file, rules are checked in order and the first match is that file\'s answer. Across files the strictest answer wins (deny, then require_approval, then auto_approve). ' +
      (policy.spec === '0.1'
        ? 'If no file matches, default applies; with no default the result is require_approval.'
        : 'The first file always answers: when none of its rules match, its answer is default, or require_approval with no default.') +
      ' An old action key in action_aliases counts as its new key, so the pattern git.* matches code.branch.push.',
    action_aliases: { ...OLD_ACTION_KEYS },
    ...(c.default ? { default: c.default } : {}),
    rules: policy.rules.map((r, i) => {
      const rule = c.rules[i]!;
      return { ...rule, match: { ...rule.match, action: canonicalAction(rule.match.action) }, source: r.file, line: r.loc.line, ...(r.pack ? { pack: r.pack } : {}) };
    }),
    tests: policy.tests.map((t) => ({ ...(t.name ? { name: t.name } : {}), action: canonicalAction(t.action), args: t.args, ...(t.env !== undefined ? { env: t.env } : {}), ...(t.context !== undefined ? { context: t.context } : {}), expect: t.expect })),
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
