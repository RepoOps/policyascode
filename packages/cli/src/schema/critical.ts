import { matchAction, patternsOverlap } from '../eval/index.js';
import list from './critical-classes.v1.json' with { type: 'json' };

/** Key prefixes spec 0.1 calls critical. In 0.2 they cover keys the list does not name. */
export const CRITICAL_PREFIXES = [
  'code.deploy.',
  'database.migration.',
  'access.',
  'credentials.',
  'bank.',
  'payment.',
  'payout.',
  'members.',
  'comms.public_statement.',
] as const;

/** True when an action pattern can match an action with a critical prefix. */
export function touchesCritical(pattern: string): boolean {
  return CRITICAL_PREFIXES.some((c) => patternsOverlap(pattern, `${c}*`));
}

export interface CriticalClasses {
  format: string;
  version: number;
  updated: string;
  /** The six classes, each with its exact action keys. */
  classes: Record<string, string[]>;
  /** Keys that name their class in an argument. They count as critical too. */
  class_from_arg: Record<string, string>;
}

/**
 * The critical keys PromptCompute holds for a person, from critical-classes.v1.json. The hub
 * writes the file, the CLI ships this copy, and policyascode.com serves the same bytes. The CLI
 * never fetches it.
 */
export function criticalClasses(): CriticalClasses {
  return list;
}

/** Every listed key with its class. */
export function criticalKeys(): Array<{ key: string; cls: string }> {
  const c = criticalClasses();
  return [
    ...Object.entries(c.classes).flatMap(([cls, keys]) => keys.map((key) => ({ key, cls }))),
    ...Object.keys(c.class_from_arg).map((key) => ({ key, cls: 'named in its args' })),
  ];
}

interface RuleLike {
  action: string;
  when?: unknown;
  effect: unknown;
}

/**
 * The listed keys each auto_approve rule can decide, by rule index, and those the default can
 * decide. For one key, the rules that can decide it are the matching rules in order up to the
 * first with no `when`; the default can decide it when no such rule is there.
 */
export function listedKeysDecided(rules: ReadonlyArray<RuleLike>): { byRule: Map<number, string[]>; byDefault: string[] } {
  const byRule = new Map<number, string[]>();
  const byDefault: string[] = [];
  for (const { key } of criticalKeys()) {
    let settled = false;
    for (let i = 0; i < rules.length && !settled; i++) {
      const r = rules[i]!;
      if (!matchAction(r.action, key)) continue;
      if (r.effect === 'auto_approve') byRule.set(i, [...(byRule.get(i) ?? []), key]);
      settled = r.when === undefined || r.when === null || String(r.when).trim() === '';
    }
    if (!settled) byDefault.push(key);
  }
  return { byRule, byDefault };
}

/** "a, b and 4 more", for a message. */
export function someKeys(keys: readonly string[], n = 3): string {
  if (keys.length <= n) return keys.join(', ');
  return `${keys.slice(0, n).join(', ')} and ${keys.length - n} more`;
}
