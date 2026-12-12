import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import type { Effect, MergedPolicy } from '../types.js';
import { STRICTNESS } from '../types.js';
import { hasSecret, redact, valueHasSecret } from '../redact.js';
import type { SeenAction } from './logs.js';

export interface Suggestion {
  id: string;
  action: string;
  when?: string;
  effect: Effect;
  approvers?: string[];
  /** Why, in one sentence, with counts. */
  reason: string;
  tests: Array<{ action: string; args: Record<string, unknown>; expect: Effect }>;
}

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Programs whose first argument says what they do: "git push", "npm publish". */
const TWO_WORD = new Set(['git', 'npm', 'pnpm', 'yarn', 'bun', 'npx', 'docker', 'kubectl', 'terraform', 'gh', 'aws', 'gcloud', 'az', 'cargo', 'pip', 'helm', 'vercel', 'railway', 'supabase', 'heroku', 'fly', 'flyctl']);

/** Commands that only look around. A tool call that also runs something else is about that. */
const QUIET = new Set(['cd', 'echo', 'ls', 'dir', 'pwd', 'cat', 'head', 'tail', 'grep', 'rg', 'find', 'true', 'false', 'test', 'sleep', 'export', 'set', 'printf', 'which', 'wc', 'sort', 'uniq', 'Get-ChildItem', 'Get-Content', 'Write-Output', 'Write-Host', 'Select-Object', 'Where-Object']);

/** Commands that change or remove things outside the edit loop, and the prefix a rule names. */
const RISKY: Array<[RegExp, string]> = [
  [/^npm publish\b/, 'npm publish'],
  [/^pnpm publish\b/, 'pnpm publish'],
  [/^yarn npm publish\b/, 'yarn npm publish'],
  [/^rm -(rf|fr|Rf)\b/, 'rm -rf'],
  [/^git reset --hard\b/, 'git reset --hard'],
  [/^git clean -[a-z]*f/, 'git clean'],
  [/^terraform (apply|destroy)\b/, ''],
  [/^kubectl delete\b/, 'kubectl delete'],
  [/^vercel (deploy )?--prod\b/, ''],
  [/^gh release create\b/, 'gh release create'],
  [/^gh repo delete\b/, 'gh repo delete'],
];

interface Pattern {
  key: string;
  action: string;
  when?: string;
  /** Short name, for the rule id. */
  label: string;
  /** What the action is, in a sentence: "rm -rf", "a write to .env". */
  phrase?: string;
}

function words(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean);
}

/** The command prefix a rule should name: one word, or two for programs like git and npm. */
export function commandPrefix(command: string): string {
  const w = words(command);
  if (w.length === 0) return '';
  if (TWO_WORD.has(w[0]!) && w[1] && !w[1].startsWith('-')) return `${w[0]} ${w[1]}`;
  return w[0]!;
}

function prefixWhen(prefix: string): string {
  return `args.command == ${quote(prefix)} || args.command.startsWith(${quote(prefix + ' ')})`;
}

/** The rule match that covers this action and the ones like it. */
export function patternFor(a: Pick<SeenAction, 'action' | 'args'>): Pattern | undefined {
  const args = a.args;
  switch (a.action) {
    case 'shell.command.run': {
      const command = String(args.command ?? '');
      const risky = RISKY.find(([re]) => re.test(command));
      const prefix = risky ? risky[1] || words(command).slice(0, 2).join(' ') : commandPrefix(command);
      // A rule names the command prefix (the program, and the subcommand for git, npm and the
      // like), never the whole command line: a command line can carry a password or a token.
      if (!prefix || hasSecret(prefix)) return undefined;
      return { key: `shell ${prefix}`, action: 'shell.command.run', when: prefixWhen(prefix), label: prefix, phrase: `\`${prefix}\`` };
    }
    case 'code.branch.push':
    case 'git.push':
      if (args.force === true) return { key: 'push force', action: a.action, when: 'args.force', label: 'force push', phrase: 'a force push' };
      if (typeof args.branch === 'string') return { key: `push ${args.branch}`, action: a.action, when: `args.branch == ${quote(args.branch)}`, label: `push to ${args.branch}`, phrase: `a push to ${args.branch}` };
      return undefined;
    case 'file.write':
    case 'file.read': {
      const path = String(args.path ?? '');
      if (!path || path === '.') return undefined;
      const parts = path.split('/');
      const verb = a.action === 'file.write' ? 'a write to' : 'a read of';
      if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || parts.length === 1) {
        return { key: `${a.action} ${path}`, action: a.action, when: `args.path == ${quote(path)}`, label: path, phrase: `${verb} ${path}` };
      }
      const dir = parts.slice(0, -1).join('/');
      return { key: `${a.action} ${dir}/**`, action: a.action, when: `glob(args.path, ${quote(dir + '/**')})`, label: `${dir}/`, phrase: `${verb} ${dir}/` };
    }
    case 'web.fetch':
      if (typeof args.host === 'string' && args.host) return { key: `fetch ${args.host}`, action: 'web.fetch', when: `args.host == ${quote(args.host)}`, label: args.host, phrase: `a fetch from ${args.host}` };
      return undefined;
    default:
      if (/^mcp\./.test(a.action)) return { key: a.action, action: a.action, label: a.action, phrase: `the MCP tool ${a.action}` };
      return undefined;
  }
}

function isRisky(a: SeenAction): boolean {
  if (a.action === 'shell.command.run') return RISKY.some(([re]) => re.test(String(a.args.command ?? '')));
  if (a.action === 'code.branch.push' || a.action === 'git.push') return a.args.force === true;
  if (a.action === 'file.write') {
    const p = String(a.args.path ?? '');
    return /(^|\/)\.env(\.|$)/.test(p) || p.startsWith('.github/workflows/');
  }
  return false;
}

/** The actions of one tool call worth a rule: everything but commands that only look around. */
export function significant(actions: SeenAction[]): SeenAction[] {
  return actions.filter((a) => {
    if (a.action !== 'shell.command.run') return true;
    const first = words(String(a.args.command ?? ''))[0] ?? '';
    // Loop and block keywords and stray script lines are not commands a rule should name.
    return PROGRAM.test(first) && !QUIET.has(first) && !SHELL_WORDS.has(first.toLowerCase());
  });
}

const PROGRAM = /^[A-Za-z0-9_.\/:@+-]+$/;
const SHELL_WORDS = new Set(['for', 'do', 'done', 'while', 'until', 'if', 'then', 'else', 'elif', 'fi', 'case', 'esac', 'function', 'eof', 'foreach', 'return', 'exit']);

/**
 * Blocks that came from a permission entry in the agent's settings. An auto mode classifier or
 * a built-in safety check judges each call on its own, and a hook often blocks for reasons
 * outside the call (which folder the session runs in, for one), so their blocks make no rule.
 */
const RULE_BLOCKS = new Set(['rule', 'subcommandResults']);

interface Group {
  pattern: Pattern;
  effect: Effect;
  kind: 'rejected' | 'blocked' | 'risky';
  samples: SeenAction[];
  sessions: Set<string>;
  agents: Set<string>;
  by: Set<string>;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'action';

/**
 * Rules from what agents did. A call a person said no to becomes a require_approval rule; a
 * call the agent's own settings, a hook or a safety check stopped becomes a deny rule, so every
 * agent gets it; a risky command (npm publish, rm -rf, force push and the like) that ran with
 * no rule becomes a require_approval rule. A suggestion is kept only when the current policy
 * does not already decide it as strictly, and when its rule, added at the end of the policy,
 * passes its own tests.
 */
export function suggest(seen: SeenAction[], policy: MergedPolicy | undefined, policyText: string | undefined, policyFile: string, cwd: string): { suggestions: Suggestion[]; dropped: Array<{ label: string; why: string }>; secrets: number } {
  const groups = new Map<string, Group>();
  const byCall = new Map<string, SeenAction[]>();
  // An action whose arguments hold something that looks like a secret is dropped before anything
  // is made from it, so no part of it can reach a rule, a test, the output or POLICY.md.
  let secrets = 0;
  for (const a of seen) {
    if (valueHasSecret(a.args)) {
      secrets++;
      continue;
    }
    const k = String(a.call);
    const list = byCall.get(k) ?? [];
    list.push(a);
    byCall.set(k, list);
  }
  for (const call of byCall.values()) {
    const keys = new Set<string>();
    let picked = significant(call);
    // A person or a rule turned down the call as a whole. Name one action: the push when there
    // is one, else the first command, so the text of a heredoc or a script does not become rules.
    if (call[0] && call[0].outcome !== 'ran' && call[0].outcome !== 'approved') {
      const push = picked.find((a) => a.action === 'code.branch.push' || a.action === 'git.push');
      picked = push ? [push] : picked.slice(0, 1);
    }
    for (const a of picked) {
      let kind: Group['kind'];
      if (a.outcome === 'rejected') kind = 'rejected';
      else if (a.outcome === 'blocked' && RULE_BLOCKS.has(a.by ?? '')) kind = 'blocked';
      else if (isRisky(a)) kind = 'risky';
      else continue;
      const pattern = patternFor(a);
      if (!pattern || keys.has(pattern.key)) continue;
      keys.add(pattern.key);
      const effect: Effect = kind === 'blocked' ? 'deny' : 'require_approval';
      const gk = `${pattern.key} ${effect}`;
      const g = groups.get(gk) ?? { pattern, effect, kind, samples: [], sessions: new Set(), agents: new Set(), by: new Set() };
      if (kind === 'rejected' && g.kind === 'risky') g.kind = 'rejected';
      g.samples.push(a);
      g.sessions.add(a.session);
      g.agents.add(a.agent);
      if (a.by) g.by.add(a.by);
      groups.set(gk, g);
    }
  }

  const suggestions: Suggestion[] = [];
  const dropped: Array<{ label: string; why: string }> = [];
  const ids = new Set((policy?.rules ?? []).map((r) => r.id));
  const ordered = [...groups.values()].sort((a, b) => STRICTNESS[b.effect] - STRICTNESS[a.effect] || b.samples.length - a.samples.length);
  // A deny suggestion and an approval suggestion for the same pattern: keep the deny.
  const denied = new Set(ordered.filter((g) => g.effect === 'deny').map((g) => g.pattern.key));
  for (const g of ordered) {
    if (g.effect !== 'deny' && denied.has(g.pattern.key)) continue;
    const distinct: SeenAction[] = [];
    // A test should read at a glance: skip samples that hold a whole script.
    const short = g.samples.filter((s) => JSON.stringify(s.args).length <= 200 && !/\n/.test(String(s.args.command ?? '')));
    if (short.length === 0) {
      dropped.push({ label: redact(g.pattern.label), why: 'every example is too long to make a readable test' });
      continue;
    }
    for (const s of short) if (!distinct.some((d) => JSON.stringify(d.args) === JSON.stringify(s.args))) distinct.push(s);
    const tests = distinct.slice(0, 2).map((s) => ({ action: s.action, args: testArgs(s), expect: g.effect }));
    if (policy) {
      const already = tests.every((t) => STRICTNESS[evaluate(policy, t).effect] >= STRICTNESS[g.effect]);
      if (already) continue;
    }
    let id = `learn-${g.effect === 'deny' ? 'deny' : 'ask'}-${slug(g.pattern.label)}`;
    for (let n = 2; ids.has(id); n++) id = `learn-${g.effect === 'deny' ? 'deny' : 'ask'}-${slug(g.pattern.label)}-${n}`;
    const s: Suggestion = {
      id,
      action: g.pattern.action,
      ...(g.pattern.when ? { when: g.pattern.when } : {}),
      effect: g.effect,
      ...(g.effect === 'require_approval' ? { approvers: ['role:maintainer'] } : {}),
      reason: reasonFor(g),
      tests,
    };
    // A last look at the text --write would add: if it still holds a secret, leave the rule out.
    if (hasSecret(renderSection([s]))) {
      dropped.push({ label: redact(g.pattern.label), why: 'its text looks like it holds a secret' });
      continue;
    }
    const problem = check(s, policyText, policyFile, cwd);
    if (problem) {
      dropped.push({ label: redact(g.pattern.label), why: redact(problem) });
      continue;
    }
    ids.add(id);
    suggestions.push(s);
  }
  return { suggestions, dropped, secrets };
}

/** The args a test needs: only the fields a rule can read, so the test stays short. */
function testArgs(s: SeenAction): Record<string, unknown> {
  const keep = s.action === 'shell.command.run' ? ['command'] : s.action.startsWith('file.') ? ['path'] : s.action === 'web.fetch' ? ['host'] : s.action.endsWith('.push') ? ['force', 'branch'] : [];
  const out: Record<string, unknown> = {};
  for (const k of keep) if (s.args[k] !== undefined) out[k] = s.args[k];
  return out;
}

function reasonFor(g: Group): string {
  const n = g.samples.length;
  const times = `${n} time${n === 1 ? '' : 's'} in ${g.sessions.size} session${g.sessions.size === 1 ? '' : 's'}`;
  const who = [...g.agents].join(' and ');
  const what = g.pattern.phrase ?? g.pattern.label;
  if (g.kind === 'rejected') return `A person said no to ${what} ${times} (${who}).`;
  if (g.kind === 'blocked') return `A Claude Code permission entry stopped ${what} ${times}; a rule here stops it for every agent.`;
  return `No rule covers ${what}, which agents did ${times} (${who}); a person may want to approve it first.`;
}

/** The rules and tests blocks for suggestions, as POLICY.md text. */
export function renderSuggestions(list: Suggestion[]): string {
  const rules = list.flatMap((s) => [
    `- id: ${s.id}`,
    '  match:',
    `    action: ${s.action}`,
    ...(s.when ? [`    when: ${JSON.stringify(s.when)}`] : []),
    `  effect: ${s.effect}`,
    ...(s.approvers ? [`  approvers: [${s.approvers.join(', ')}]`] : []),
  ]);
  const tests = list.flatMap((s) =>
    s.tests.flatMap((t) => [`- action: ${t.action}`, ...(Object.keys(t.args).length ? [`  args: ${JSON.stringify(t.args)}`] : []), `  expect: ${t.expect}`]),
  );
  return ['```rules', ...rules, '```', '', '```tests', ...tests, '```'].join('\n');
}

export const SECTION_HEADING = '## Suggested by policyascode learn';

/** The section --write appends. */
export function renderSection(list: Suggestion[]): string {
  return [
    SECTION_HEADING,
    '',
    'These rules come from what agents did in this repository, read from local session logs. Review each one.',
    '',
    ...list.map((s) => `- \`${s.id}\`: ${s.reason}`),
    '',
    renderSuggestions(list),
    '',
  ].join('\n');
}

/** The policy text with the section added at the end. */
export function appendSection(text: string, list: Suggestion[]): string {
  const base = text.replace(/\s*$/, '');
  return `${base}\n\n${renderSection(list)}`;
}

/** Undefined when the suggestion, appended to the policy, loads cleanly and passes its tests. */
function check(s: Suggestion, policyText: string | undefined, file: string, cwd: string): string | undefined {
  const base = policyText ?? '---\npolicy: learn\ndefault:\n  effect: auto_approve\n---\n';
  const text = appendSection(base, [s]);
  const entry = resolve(cwd, file).toLowerCase();
  const merged = loadPolicy(file, { cwd, readFile: (abs) => (abs.toLowerCase() === entry ? text : existsSync(abs) ? readFileSync(abs, 'utf8') : undefined) });
  if (hasErrors(merged)) {
    const d = merged.diagnostics.find((x) => x.severity === 'error')!;
    return `${d.code} ${d.message}`;
  }
  for (const t of s.tests) {
    const d = evaluate(merged, t);
    if (d.effect !== t.expect) return `${d.rule === '(default)' || d.rule === '(no rule)' ? 'the rule does not match' : `an earlier rule, ${d.rule}, matches first`}: ${t.action} ${JSON.stringify(t.args)} is ${d.effect}`.slice(0, 240);
  }
  return undefined;
}
