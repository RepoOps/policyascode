/**
 * What of a policy Factory Droid can hold: the rules its hook decides, and the shell rules that
 * can also be written as Droid permission rules, which match a command by an ordered prefix of
 * words (https://docs.factory.com/autonomy-and-safety/permission-rules.md). A rule is written only
 * when the prefix matches no more than the rule does, as far as the policy and its tests show.
 */
import { canonicalAction, evaluate, parseExpr } from '../../eval/index.js';
import { DROID_ACTIONS, hookChecks } from '../../hook/actions.js';
import type { MergedPolicy, MergedRule } from '../../types.js';
import { STRICTNESS } from '../../types.js';
import { claudePermissions, namedValues } from '../permissions.js';

/** Every id the droid target writes starts with this, so a later build can replace its own. */
export const DROID_RULE_PREFIX = 'policyascode/';

export interface DroidPermissionRule {
  id: string;
  decision: 'block' | 'ask';
  reason: string;
  match: { prefix: Array<string | string[]> };
  tests: { match: string[]; noMatch: string[] };
}

export interface DroidPermissions {
  rules: DroidPermissionRule[];
  /** Deny and approval rules with no permission rule, and why. */
  skipped: Array<{ id: string; why: string }>;
  /** Shell rules written with no command of their own in the POLICY.md tests. */
  untested: string[];
}

/** Rule ids the Droid hook decides, with the droid.tool.* rules that hold an unknown tool. */
export function droidHookRules(policy: MergedPolicy): string[] {
  return policy.rules.filter((r) => hookChecks(r, DROID_ACTIONS) || (r.match.action.startsWith('droid.tool.') && r.effect !== 'auto_approve')).map((r) => r.id);
}

const WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
const FORCE = ['--force', '-f', '--force-with-lease'];

/** The words of a command with no quoting, piping or expansion, else undefined. */
function words(command: string): string[] | undefined {
  const w = command.trim().split(/ +/);
  return w.length && w.every((x) => WORD.test(x)) ? w : undefined;
}

export function prefixMatches(prefix: Array<string | string[]>, command: string): boolean {
  const w = words(command);
  return w !== undefined && prefix.every((p, i) => (Array.isArray(p) ? p.includes(w[i] ?? '') : p === w[i]));
}

/** One command per alternative the prefix allows. */
function samples(prefix: Array<string | string[]>): string[] {
  let out: string[][] = [[]];
  for (const p of prefix) out = (Array.isArray(p) ? p : [p]).flatMap((a) => out.map((o) => [...o, a]));
  return out.map((o) => o.join(' '));
}

type Prefixes = { prefixes: Array<Array<string | string[]>>; near: string } | { why: string };

/** The prefixes that say what a rule says, or why none does. */
function prefixesFor(rule: MergedRule): Prefixes {
  const action = canonicalAction(rule.match.action);
  if (rule.match.when) {
    try {
      parseExpr(rule.match.when);
    } catch {
      return { why: 'its condition cannot be read' };
    }
  }
  if (action === 'code.branch.push') {
    const entries = claudePermissions(rule)?.entries;
    if (!entries) return { why: 'a command prefix cannot say this push condition' };
    if (entries[0] === 'Bash(git push:*)') return { prefixes: [['git', 'push']], near: 'git status' };
    if (entries[0] === 'Bash(git push --force*)') return { prefixes: [['git', 'push', FORCE]], near: 'git push origin main' };
    const branch = /^Bash\(git push --force origin (.+)\)$/.exec(entries[0]!)![1]!;
    return { prefixes: [['git', 'push', FORCE, 'origin', branch], ['git', 'push', 'origin', `+${branch}`]], near: `git push origin ${branch}` };
  }
  if (action !== 'shell.command.run') return { why: 'it is not about one shell command' };
  const values = namedValues(rule, 'command');
  if (!values || values.some((v) => v.kind !== 'prefix')) return { why: 'only a condition made of args.command.startsWith tests can be a prefix' };
  const prefixes: string[][] = [];
  for (const v of values) {
    const w = words(v.value);
    if (!w) return { why: `"${v.value}" is not a list of plain words` };
    prefixes.push(w);
  }
  return { prefixes, near: 'echo policyascode-no-match' };
}

export function droidPermissions(policy: MergedPolicy): DroidPermissions {
  const out: DroidPermissions = { rules: [], skipped: [], untested: [] };
  const commands: string[] = [];
  for (const t of policy.tests) {
    const c = t.args?.command;
    if (t.action && canonicalAction(t.action) === 'shell.command.run' && typeof c === 'string' && words(c) && !commands.includes(c)) commands.push(c);
  }
  const decide = (command: string) => evaluate(policy, { action: 'shell.command.run', args: { command } });
  policy.rules.forEach((rule, index) => {
    if (rule.effect === 'auto_approve') return;
    const found = prefixesFor(rule);
    if ('why' in found) {
      out.skipped.push({ id: rule.id, why: found.why });
      return;
    }
    const shell = canonicalAction(rule.match.action) === 'shell.command.run';
    if (shell) {
      // Droid has no rule order: a prefix must not hold what an earlier rule of the policy lets go.
      const earlier = policy.rules.slice(0, index).filter((r) => STRICTNESS[r.effect] < STRICTNESS[rule.effect] && canonicalAction(r.match.action) === 'shell.command.run');
      const named = earlier.flatMap((r) => (namedValues(r, 'command') ?? []).map((v) => v.value));
      const clash = [...named, ...commands, ...found.prefixes.flatMap(samples)].find((c) => found.prefixes.some((p) => prefixMatches(p, c)) && STRICTNESS[decide(c).effect] < STRICTNESS[rule.effect]);
      if (clash !== undefined) {
        out.skipped.push({ id: rule.id, why: `the policy decides "${clash}" less strictly, and a prefix would hold it too` });
        return;
      }
    }
    let tested = false;
    found.prefixes.forEach((prefix, i) => {
      const own = shell ? commands.filter((c) => prefixMatches(prefix, c) && decide(c).rule === rule.id) : [];
      tested ||= own.length > 0;
      // Droid also matches commands inside wrappers, so an example of no match names none of the first words.
      const first: string[] = Array.isArray(prefix[0]) ? prefix[0] : [prefix[0]!];
      const others = commands.filter((c) => !words(c)!.some((w) => first.includes(w))).slice(0, 3);
      const who = rule.approvers?.length ? ` from ${rule.approvers.join(' or ')}` : '';
      out.rules.push({
        id: `${DROID_RULE_PREFIX}${rule.id}${i ? `/${i + 1}` : ''}`,
        decision: rule.effect === 'deny' ? 'block' : 'ask',
        reason: `POLICY.md rule ${rule.id}${rule.effect === 'deny' ? '' : ` needs approval${who}`}.`,
        match: { prefix },
        tests: { match: [...new Set([...samples(prefix), ...own])], noMatch: [...new Set([found.near, ...others])] },
      });
    });
    if (shell && !tested) out.untested.push(rule.id);
  });
  return out;
}
