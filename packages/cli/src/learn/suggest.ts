import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import type { Effect, MergedPolicy } from '../types.js';
import { STRICTNESS } from '../types.js';
import { hasSecret, looksLikeValue, redact, valueHasSecret } from '../redact.js';
import { commandPrefix, namesOneAction, runsAnything } from './prefix.js';
import type { SeenAction } from './logs.js';

export { commandPrefix } from './prefix.js';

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

/** Commands that only look around. A tool call that also runs something else is about that. */
const QUIET = new Set(['cd', 'echo', 'ls', 'dir', 'pwd', 'cat', 'head', 'tail', 'grep', 'rg', 'find', 'true', 'false', 'test', 'sleep', 'export', 'set', 'printf', 'which', 'wc', 'sort', 'uniq', 'Get-ChildItem', 'Get-Content', 'Write-Output', 'Write-Host', 'Select-Object', 'Where-Object']);

/**
 * Commands that change or remove things outside the edit loop, and the prefixes a rule names.
 * Each prefix is written here, never cut from the command, which may hold a value.
 */
const RISKY: Array<[RegExp, string[]]> = [
  [/^npm publish(\s|$)/, ['npm publish']],
  [/^pnpm publish(\s|$)/, ['pnpm publish']],
  [/^yarn npm publish(\s|$)/, ['yarn npm publish']],
  // The four ways to write it, so the rule covers the one that ran.
  [/^rm -(rf|fr|Rf|fR)(\s|$)/, ['rm -rf', 'rm -fr', 'rm -Rf', 'rm -fR']],
  [/^git reset --hard(\s|$)/, ['git reset --hard']],
  [/^git clean -[a-z]*f/, ['git clean']],
  [/^terraform apply(\s|$)/, ['terraform apply']],
  [/^terraform destroy(\s|$)/, ['terraform destroy']],
  [/^kubectl delete(\s|$)/, ['kubectl delete']],
  [/^vercel --prod(\s|$)/, ['vercel --prod']],
  [/^vercel deploy --prod(\s|$)/, ['vercel deploy --prod']],
  [/^gh release create(\s|$)/, ['gh release create']],
  [/^gh repo delete(\s|$)/, ['gh repo delete']],
];

interface Pattern {
  key: string;
  action: string;
  when?: string;
  /** Short name, for the rule id. */
  label: string;
  /** The arguments its test uses: made from what the rule names, never from the command or path seen. */
  sample: Record<string, unknown>;
  /** For a shell command, the program alone: a block of one command is no reason to deny them all. */
  wide?: boolean;
  /** What the action is, in a sentence: "rm -rf", "a write to .env". */
  phrase?: string;
}

function words(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean);
}

function prefixWhen(prefix: string): string {
  return `args.command == ${quote(prefix)} || args.command.startsWith(${quote(prefix + ' ')})`;
}

/** True for a path, a branch or a host with no part that looks like a secret value. */
const plain = (s: string) => !hasSecret(s) && !looksLikeValue(s);

/** The rule match that covers this action and the ones like it. */
export function patternFor(a: Pick<SeenAction, 'action' | 'args'>): Pattern | undefined {
  const args = a.args;
  switch (a.action) {
    case 'shell.command.run': {
      const command = String(args.command ?? '');
      const risky = RISKY.find(([re]) => re.test(command));
      const prefixes = risky ? risky[1] : [commandPrefix(command)];
      const prefix = prefixes[0]!;
      // A rule and its test name the command prefix (the program, and the subcommand for git, npm
      // and the like) and nothing else from the command line, which can carry a password or a token.
      if (!prefix || hasSecret(prefix)) return undefined;
      return { key: `shell ${prefix}`, action: 'shell.command.run', when: prefixes.map(prefixWhen).join(' || '), label: prefix, phrase: `\`${prefix}\``, sample: { command: prefix }, ...(risky || namesOneAction(prefix) ? {} : { wide: true }) };
    }
    case 'code.branch.push':
    case 'git.push':
      if (args.force === true) return { key: 'push force', action: a.action, when: 'args.force', label: 'force push', phrase: 'a force push', sample: { force: true } };
      if (typeof args.branch === 'string' && plain(args.branch)) return { key: `push ${args.branch}`, action: a.action, when: `args.branch == ${quote(args.branch)}`, label: `push to ${args.branch}`, phrase: `a push to ${args.branch}`, sample: { branch: args.branch } };
      return undefined;
    case 'file.write':
    case 'file.read': {
      const path = String(args.path ?? '');
      if (!path || path === '.' || !plain(path)) return undefined;
      const parts = path.split('/');
      const verb = a.action === 'file.write' ? 'a write to' : 'a read of';
      if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || parts.length === 1) {
        return { key: `${a.action} ${path}`, action: a.action, when: `args.path == ${quote(path)}`, label: path, phrase: `${verb} ${path}`, sample: { path } };
      }
      const dir = parts.slice(0, -1).join('/');
      return { key: `${a.action} ${dir}/**`, action: a.action, when: `glob(args.path, ${quote(dir + '/**')})`, label: `${dir}/`, phrase: `${verb} ${dir}/`, sample: { path: `${dir}/file` } };
    }
    case 'web.fetch':
      if (typeof args.host === 'string' && args.host && plain(args.host)) return { key: `fetch ${args.host}`, action: 'web.fetch', when: `args.host == ${quote(args.host)}`, label: args.host, phrase: `a fetch from ${args.host}`, sample: { host: args.host } };
      return undefined;
    default:
      if (/^mcp\./.test(a.action) && plain(a.action)) return { key: a.action, action: a.action, label: a.action, phrase: `the MCP tool ${a.action}`, sample: {} };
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
      // A settings entry stopped one command. When the rule can only name the whole program, ask
      // a person instead of denying everything the program does.
      const effect: Effect = kind === 'blocked' && !pattern.wide ? 'deny' : 'require_approval';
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
    // "node x.js" and "npm run x" run anything, so a rule for the program would stop far more than was turned down.
    if (g.pattern.action === 'shell.command.run' && runsAnything(g.pattern.label)) {
      dropped.push({ label: g.pattern.label, why: 'it runs whatever it is given, so a rule for it would cover too much; write a rule for the script yourself' });
      continue;
    }
    const tests = [{ action: g.pattern.action, args: g.pattern.sample, expect: g.effect }];
    if (policy) {
      // The calls themselves are checked here and never shown: the policy may decide more from them than from the test.
      const already = g.samples.every((s) => STRICTNESS[evaluate(policy, { action: s.action, args: s.args }).effect] >= STRICTNESS[g.effect]);
      if (already) continue;
    }
    let id = `learn-${g.effect === 'deny' ? 'deny' : 'ask'}-${slug(g.pattern.label)}`;
    for (let n = 2; ids.has(id); n++) id = `learn-${g.effect === 'deny' ? 'deny' : 'ask'}-${slug(g.pattern.label)}-${n}`;
    const s: Suggestion = {
      id,
      action: g.pattern.action,
      ...(g.pattern.when ? { when: g.pattern.when } : {}),
      effect: g.effect,
      ...(g.effect === 'require_approval' ? { approvers: [policy?.spec === '0.2' ? 'group:maintainers' : 'role:maintainer'] } : {}),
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

function reasonFor(g: Group): string {
  const n = g.samples.length;
  const times = `${n} time${n === 1 ? '' : 's'} in ${g.sessions.size} session${g.sessions.size === 1 ? '' : 's'}`;
  const who = [...g.agents].join(' and ');
  const what = g.pattern.phrase ?? g.pattern.label;
  if (g.kind === 'rejected') return `A person said no to ${what} ${times} (${who}).`;
  if (g.kind === 'blocked' && g.pattern.wide) return `A Claude Code permission entry stopped a ${what} command ${times}. This rule covers every ${what} command, so it asks a person; narrow it, or change it to deny.`;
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
export function check(s: Suggestion, policyText: string | undefined, file: string, cwd: string): string | undefined {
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
