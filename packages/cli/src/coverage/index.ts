import { evaluate } from '../eval/index.js';
import { holdsFor } from '../enforcement/index.js';
import { commandPrefix } from '../learn/prefix.js';
import type { SeenAction } from '../learn/logs.js';
import { getTarget } from '../targets/index.js';
import type { TargetContext } from '../targets/common.js';
import type { MergedPolicy } from '../types.js';

/**
 * Coverage (wp-201 21.8): for the actions agents took in this repository, which ones a rule
 * decided and the tool enforces, which ones only a rule the tool holds as advice decided, and
 * which ones no rule decided. Counts and names only. It never holds a command, a path or file
 * content: a shell command is named by its program and subcommand (`npm test`), a file action by
 * its action key alone.
 */

export interface Bucket {
  /** `shell.command.run (npm test)`, `file.write`, `mcp.github.create_issue`. */
  key: string;
  count: number;
  /** For an advice-only bucket: the rule that decided. */
  rule?: string;
}

export interface ToolCoverage {
  tool: string;
  actions: number;
  /** Decided by a deny or approval rule the tool enforces, by hook, entry or both. */
  held: number;
  /** Decided by a rule that allows. */
  allowed: number;
  /** Decided by a deny or approval rule the tool holds only as advice. */
  adviceOnly: number;
  /** Decided by the policy's default. */
  byDefault: number;
  /** Decided by no rule and no default. */
  noRule: number;
  adviceBuckets: Bucket[];
  defaultBuckets: Bucket[];
  noRuleBuckets: Bucket[];
}

/** The most buckets listed for one kind. */
export const MAX_BUCKETS = 10;

const bucketKey = (a: SeenAction): string => {
  if (a.action === 'shell.command.run' && typeof a.args.command === 'string') {
    const prefix = commandPrefix(a.args.command);
    if (prefix) return `${a.action} (${prefix})`;
  }
  return a.action;
};

const top = (m: Map<string, Bucket>): Bucket[] => [...m.values()].sort((x, y) => y.count - x.count || x.key.localeCompare(y.key)).slice(0, MAX_BUCKETS);

function bump(m: Map<string, Bucket>, key: string, rule?: string): void {
  const k = rule ? `${key}\u0000${rule}` : key;
  const b = m.get(k);
  if (b) b.count += 1;
  else m.set(k, { key, count: 1, ...(rule ? { rule } : {}) });
}

/** Coverage per tool, for the tools the logs name. */
export function coverageOf(policy: MergedPolicy, actions: SeenAction[], ctx?: TargetContext): ToolCoverage[] {
  const out: ToolCoverage[] = [];
  for (const tool of [...new Set(actions.map((a) => a.agent))]) {
    const target = getTarget(tool);
    const holds = target ? holdsFor(policy, target, ctx) : new Map();
    const advice = new Map<string, Bucket>();
    const dflt = new Map<string, Bucket>();
    const none = new Map<string, Bucket>();
    const c: ToolCoverage = { tool, actions: 0, held: 0, allowed: 0, adviceOnly: 0, byDefault: 0, noRule: 0, adviceBuckets: [], defaultBuckets: [], noRuleBuckets: [] };
    for (const a of actions.filter((x) => x.agent === tool)) {
      c.actions += 1;
      const d = evaluate(policy, { action: a.action, args: a.args });
      if (d.rule === '(default)') {
        c.byDefault += 1;
        bump(dflt, bucketKey(a));
      } else if (d.rule === '(no rule)') {
        c.noRule += 1;
        bump(none, bucketKey(a));
      } else if (d.effect === 'auto_approve') {
        c.allowed += 1;
      } else if (holds.get(d.rule) === 'advice') {
        c.adviceOnly += 1;
        bump(advice, bucketKey(a), d.rule);
      } else {
        c.held += 1;
      }
    }
    c.adviceBuckets = top(advice);
    c.defaultBuckets = top(dflt);
    c.noRuleBuckets = top(none);
    out.push(c);
  }
  return out;
}
