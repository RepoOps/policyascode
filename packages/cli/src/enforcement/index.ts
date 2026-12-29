import { hookChecks } from '../hook/actions.js';
import type { Target, TargetContext } from '../targets/common.js';
import { claudePermissions } from '../targets/permissions.js';
import type { MergedPolicy, MergedRule } from '../types.js';

/**
 * How a tool holds one rule (wp-201 21.4).
 *
 * - `hook`: a hook in the tool checks each call and blocks or asks.
 * - `entry`: a permission entry in the tool's settings blocks or asks, with no hook involved.
 * - `hook+entry`: both, so the rule still holds when the hook cannot run.
 * - `advice`: the agent gets the rule as text and is trusted to follow it.
 * - `allow`: the rule allows the action, so there is nothing to enforce.
 */
export type Hold = 'hook' | 'entry' | 'hook+entry' | 'advice' | 'allow';

/** What each label means, for the line under a table. */
export const HOLD_LEGEND =
  'hook: a hook in the tool blocks or asks. entry: a permission entry in its settings does. hook+entry: both, so the rule holds even when the hook cannot run. ' +
  'advice: the agent gets the rule as text and is trusted to follow it. allow: the rule allows the action, so nothing needs enforcing.';

/** How one target holds each rule of the policy, by rule id. */
export function holdsFor(policy: MergedPolicy, target: Target, ctx?: TargetContext): Map<string, Hold> {
  const enforced = new Set(target.enforces(policy, ctx));
  const out = new Map<string, Hold>();
  for (const r of policy.rules) {
    if (r.effect === 'auto_approve') {
      out.set(r.id, 'allow');
    } else if (target.name === 'claude-code') {
      const hook = hookChecks(r);
      const entry = claudePermissions(r) !== undefined;
      out.set(r.id, hook && entry ? 'hook+entry' : hook ? 'hook' : entry ? 'entry' : 'advice');
    } else {
      out.set(r.id, enforced.has(r.id) ? 'hook' : 'advice');
    }
  }
  return out;
}

export interface AdviceOnly {
  rule: MergedRule;
  tool: string;
}

/** The rules that deny or ask, and that a target holds only as advice. */
export function adviceOnly(policy: MergedPolicy, targets: Target[], ctx?: TargetContext): AdviceOnly[] {
  const out: AdviceOnly[] = [];
  for (const tool of targets) {
    const holds = holdsFor(policy, tool, ctx);
    for (const rule of policy.rules) {
      if (rule.effect !== 'auto_approve' && holds.get(rule.id) === 'advice') out.push({ rule, tool: tool.name });
    }
  }
  return out;
}

/** One line for `test`: the rule, what it does, and the tool that only has it as text. */
export function formatAdviceOnly(a: AdviceOnly): string {
  const verb = a.rule.effect === 'deny' ? 'denies' : 'asks for approval';
  return `${a.rule.loc.file}:${a.rule.loc.line}:${a.rule.loc.column} rule ${a.rule.id} ${verb}, but ${a.tool} holds it only as advice`;
}
