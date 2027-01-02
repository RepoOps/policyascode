import type { ToolCoverage } from '../coverage/index.js';
import type { Hold } from '../enforcement/index.js';
import type { PanelReport, StepReport } from '../setup/report.js';
import type { ScanReport } from '../scan/types.js';
import type { Ranked } from '../plan/rank.js';
import type { Diagnostic } from '../types.js';
import { bar, esc, nearest } from './terminal.js';

// What each command shows at a terminal (PromptReports wp-201 44.103, mockup docs/mockups/cli/terminal-screens.html there). Each
// function takes what the command already worked out and returns markup. A command that has finished never waits for a key, so a
// script run at a terminal does not stop: what the mockup puts behind a key is in the last line as a command.

const n = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

const NAMES: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', droid: 'Factory Droid', copilot: 'GitHub Copilot', json: 'JSON' };
export const toolName = (target: string): string => NAMES[target] ?? target;

/** Pads the first column of some rows. */
const column = (rows: [string, string][]): string[] => {
  const w = Math.max(0, ...rows.map(([a]) => a.length));
  return rows.map(([a, b]) => `${esc(a)}${' '.repeat(w - a.length)}  ${b}`);
};

export const welcome = (version: string): string => `{b|policyascode}  {d|${version}}
One POLICY.md for every AI agent.

  {b|Start}   {c|setup}  {c|scan}  {c|init}
  {b|Daily}   {c|build}  {c|test}  {c|next}  {c|doctor}
  {b|Plan}    {c|plan}   {c|work}

{d|All commands: policyascode help --all}`;

export function unknownCommand(word: string, commands: readonly string[]): string {
  const near = nearest(word, commands);
  return `{r|✗} No command named "${esc(word)}".\n  ${near ? `Did you mean {c|${near}}?` : '{d|All commands: policyascode help --all}'}`;
}

/** One problem in a policy file, with the nearest allowed name when a name is unknown. */
export function problem(d: Diagnostic): string {
  const mark = d.severity === 'warning' ? '{y|!}' : '{r|✗}';
  const head = `${mark} ${esc(`${d.file}:${d.line}:${d.column}`)}  {b|${esc(d.code)}}\n  ${esc(d.message)}`;
  const m = /unknown [^"]*"([^"]+)".*?(?:allowed|known [a-z ]+): ([^(]+)/.exec(d.message);
  const near = m ? nearest(m[1]!, m[2]!.split(',').map((w) => w.trim()).filter(Boolean)) : undefined;
  return near ? `${head}\n  Did you mean {c|${esc(near)}}?` : head;
}

export function validated(source: string, rules: number, tests: number, warnings: number, digest: string, forPush: boolean): string {
  return `${warnings ? '{y|!}' : '{g|✓}'} ${esc(source)} is valid${forPush ? ' for the hub' : ''}   {d|${n(rules, 'rule')}, ${n(tests, 'test')}${warnings ? `, ${n(warnings, 'warning')}` : ''}}\n  {d|${esc(digest)}}`;
}

export interface Built {
  targets: { name: string; holds: Map<string, Hold> }[];
  wrote: string[];
  unchanged: number;
  notes: string[];
  rules: number;
}

export function built(b: Built): string {
  const out: string[] = [];
  const rows = b.targets.map(({ name, holds }): [string, string, string] => {
    const all = [...holds.values()].filter((h) => h !== 'allow');
    const advice = all.filter((h) => h === 'advice').length;
    const held = all.length - advice;
    const text = all.length === 0 ? '{d|no rule to enforce}' : [held ? `${held} ${advice ? 'enforced' : `${held === 1 ? 'rule' : 'rules'} {g|enforced}`}` : '', advice ? `{y|${advice} advice only}` : ''].filter(Boolean).join(', ');
    return [advice > 0 && advice >= held ? '{y|!}' : '{g|✓}', toolName(name), text];
  });
  const lines = column(rows.map(([, a, c]) => [a, c]));
  rows.forEach(([mark], i) => out.push(`  ${mark} ${lines[i]}`));
  if (b.rules === 0) out.push('  {d|No rules yet. Prose was written to each target.}');
  if (b.notes.length) out.push('', ...b.notes.map((x) => `  {y|!} ${esc(x)}`));
  out.push('', `  ${b.wrote.length ? `{g|✓} ${n(b.wrote.length, 'file')} written{d|, ${b.unchanged} unchanged}` : `{d|Nothing to write: ${n(b.unchanged, 'file')} already match}`}`);
  out.push('', '  {d|Which rules, and why: policyascode build --verbose}');
  return out.join('\n');
}

export interface Failed {
  name: string;
  where: string;
  what: string;
  expected: string;
  got: string;
}

const effectStyle = (e: string) => (e === 'deny' ? 'r' : e === 'auto_approve' ? 'g' : 'y');

export function tested(passed: number, failed: Failed[], ms: number, warnings: string[], strict: boolean): string {
  const out: string[] = [];
  const total = passed + failed.length;
  if (failed.length) {
    out.push(`{r|✗ ${failed.length} of ${n(total, 'test')} failed}`);
    for (const f of failed) out.push('', `  {b|${esc(f.name)}}   {d|${esc(f.where)}}`, `    ${esc(f.what)}`, `    expected {g|${esc(f.expected)}}, got {r|${esc(f.got)}}`);
  } else if (total) out.push(`{g|✓ ${n(total, 'test')} passed}   {d|${(ms / 1000).toFixed(1)} s}`);
  if (warnings.length) out.push('', ...warnings.slice(0, 5).map((w) => `  ${strict ? '{r|✗}' : '{y|!}'} ${esc(w)}`));
  if (warnings.length > 5) out.push(`  {d|and ${warnings.length - 5} more: policyascode test --verbose}`);
  if (failed.length || (strict && warnings.length)) out.push('', '{d|exit 1}');
  return out.join('\n');
}

export interface FileChange {
  path: string;
  added: string[];
  removed: string[];
  /** The changed lines in order, each with its + or -. */
  lines: string[];
  isNew: boolean;
}

/** Reads unified diff lines back into one entry for each file. */
export function changesOf(diff: readonly string[]): FileChange[] {
  const out: FileChange[] = [];
  let from = '';
  for (const raw of diff.flatMap((l) => l.split('\n'))) {
    if (/^--- \S/.test(raw)) from = raw.slice(4);
    else if (/^\+\+\+ \S/.test(raw)) out.push({ path: raw.slice(4).replace(/^b\//, '').replace(/ \(new file, \d+ lines\)$/, ''), added: [], removed: [], lines: [], isNew: from === '/dev/null' });
    else if (raw.startsWith('+')) {
      out.at(-1)?.added.push(raw.slice(1));
      out.at(-1)?.lines.push(raw);
    } else if (raw.startsWith('-')) {
      out.at(-1)?.removed.push(raw.slice(1));
      out.at(-1)?.lines.push(raw);
    }
  }
  return out;
}

const changed = (l: string) => `{${l.startsWith('+') ? 'g' : 'r'}|${esc(l)}}`;
const counts = (c: FileChange) => [c.added.length ? `{g|+ ${n(c.added.length, 'line')}}` : '', c.removed.length ? `{r|- ${n(c.removed.length, 'line')}}` : ''].filter(Boolean).join('  ');

export function diffed(files: FileChange[], source: string): string {
  if (!files.length) return `{g|✓} Every agent file matches ${esc(source)}.`;
  const out = [`{b|build would change ${n(files.length, 'file')}}`];
  for (const f of files) {
    out.push('', `  ${esc(f.path)}${f.isNew ? '   {d|new file}' : ''}`);
    if (f.isNew || f.lines.length > 12) out.push(`    ${counts(f)}`);
    else out.push(...f.lines.map((l) => `    ${changed(l)}`));
  }
  out.push('', '{d|Nothing was written. Every line: policyascode diff --verbose}');
  return out.join('\n');
}

/** What a setup step is about to write, as one row for each file. */
export const writes = (files: FileChange[]): string => ['{b|This step writes}   {d|in this folder only}', '', ...column(files.map((f) => [f.path, counts(f) || '{d|no change}'])).map((l) => `  ${l}`)].join('\n');

/** Every changed line, for "Show the lines". */
export const everyLine = (files: FileChange[]): string => files.flatMap((f) => [`  {b|${esc(f.path)}}`, ...f.lines.map((l) => `  ${changed(l)}`), '']).join('\n');

export function doctored(version: string, lines: { state: 'ok' | 'warn' | 'fail' | 'note'; text: string }[], steps: StepReport[], panels: PanelReport[]): string {
  const mark = { ok: '{g|✓}', warn: '{y|!}', fail: '{r|✗}', note: '{d|·}' };
  const show = (t: string) => {
    const m = /^(.*?)\.? Run: (.+)$/.exec(t);
    return m ? `${esc(m[1])}   {c|${esc(m[2])}}` : esc(t);
  };
  const count = (s: StepReport['status']) => steps.filter((x) => x.status === s).length;
  const empty = panels.filter((p) => !p.full).length;
  return [
    `{b|This repo}   {d|policyascode ${version}}`, '',
    ...lines.map((l) => (l.state === 'note' ? `  {d|· ${esc(l.text)}}` : l.text.startsWith(' ') ? `    {d|${esc(l.text.trim())}}` : `  ${mark[l.state]} ${show(l.text)}`)), '',
    `  {d|Setup: ${count('done')} done, ${count('skipped')} skipped, ${count('not started')} not started · Plan page: ${n(empty, 'panel')} empty}`,
    '  {d|Each step and panel: policyascode doctor --verbose}',
  ].join('\n');
}

export function initDone(o: { file: string; from: string[]; rules: number; tests: number; targets: string[]; roles: string | undefined; leftOut: number; hookPackage: string | undefined }): string {
  return [
    `  {g|✓} Wrote ${esc(o.file)}${o.from.length ? ` from ${esc(o.from.join(' and '))}` : ''}`,
    `  {g|✓} ${n(o.rules, 'rule')}, ${n(o.tests, 'test')}`,
    `  {d|targets: ${esc(o.targets.map(toolName).join(', '))}}`,
    o.roles ? `  {d|roles: all held by ${esc(o.roles)}, from your GitHub sign-in}` : '  {y|!} No GitHub sign-in was found, so no role has a holder.   {c|policyascode roles assign <github-login> all}',
    ...(o.leftOut ? [`  {y|!} ${n(o.leftOut, 'permission entry', 'permission entries')} left out.   {d|No rule says exactly the same, or it was personal or held a secret.}`] : []),
    '',
    '  {b|Next:} {c|policyascode build}',
    ...(o.hookPackage ? [`  {d|Claude Code runs the hook before every tool call. Keep a copy here so it does not go through npx:}`, `  {c|${esc(o.hookPackage)}}`] : []),
  ].join('\n');
}

export const initExists = (file: string, ours: boolean): string =>
  ours
    ? `  {y|!} ${esc(file)} is already here. Nothing was changed.\n    To check it: {c|policyascode test}`
    : `  {y|!} ${esc(file)} is here and is another kind of document. Nothing was changed.\n    To write yours next to it: {c|policyascode init --file AGENT-POLICY.md}`;

export function scanned(r: ScanReport): string {
  const risky = r.suggestions.filter((s) => s.effect !== 'auto_approve').length;
  const none = r.repos.filter((p) => p.policy === 'none').length;
  const cell = (label: string, v: number) => `${label.padEnd(12)} ${String(v).padEnd(5)}`;
  const gaps = r.gaps.filter((g) => g.kind !== 'repo-without-policy');
  const out = [
    '{b|What is on this machine}', '',
    `  ${cell('Assistants', r.machine.tools.length)} ${cell('MCP servers', r.mcp.length)} ${cell('Repos', r.repos.length)}`.trimEnd(),
    `  ${cell('Services', r.services.filter((s) => s.category !== 'family').length)} {d|env names only, never values}`,
    '', '{b|Gaps}',
  ];
  if (risky) out.push(`  {r|✗} ${n(risky, 'risky action')} ${risky === 1 ? 'has' : 'have'} no rule`);
  if (none) out.push(`  {y|!} ${n(none, 'repo')} ${none === 1 ? 'has' : 'have'} no POLICY.md`);
  for (const g of gaps.slice(0, 6)) out.push(`  {y|!} ${esc(g.text)}`);
  if (gaps.length > 6) out.push(`  {d|and ${gaps.length - 6} more}`);
  if (!risky && !none && !gaps.length) out.push('  {g|✓} none found');
  out.push('', `  {c|›} See the suggested rules and every gap: {c|policyascode scan --verbose}`, '  {d|Nothing was sent. --write adds the rules to POLICY.md.}');
  return out.join('\n');
}

export function covered(tools: ToolCoverage[], days: number): string {
  const sum = (f: (t: ToolCoverage) => number) => tools.reduce((a, t) => a + f(t), 0);
  const all = sum((t) => t.actions);
  const out = ['{b|What agents did here}   {d|read on this machine only}', ''];
  if (!all) return [...out, `  {d|No Claude Code or Codex action in the last ${n(days, 'day')}.}`].join('\n');
  const row = (label: string, v: number, style: 'g' | 'y' | 'r' | 'd') => `  ${label.padEnd(20)}  ${bar(v / all, style)}  ${`${Math.round((v / all) * 100)}%`.padStart(4)}`;
  const byDefault = sum((t) => t.byDefault);
  out.push(row('Decided by a rule', sum((t) => t.held + t.allowed), 'g'), row('Advice only', sum((t) => t.adviceOnly), 'y'));
  if (byDefault) out.push(row('Only the default', byDefault, 'd'));
  out.push(row('No rule', sum((t) => t.noRule), 'r'));
  out.push('', `  {d|${n(all, 'action')} in ${n(days, 'day')}. Which ones: policyascode coverage --verbose}`, '', '  {c|›} See suggested rules: {c|policyascode learn}');
  return out.join('\n');
}

const cut = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t);

export function nextUp(person: Ranked[], agent: Ranked[], open: number, done: number, view: 'owner' | 'agent' | undefined): string {
  const one = (r: Ranked) => [`  {c|${esc(r.ref)}}  ${esc(cut(r.text.replace(/\s+/g, ' '), 160))}`, `    {d|${[r.frees ? `frees ${n(r.frees, 'task')}` : '', r.repo, r.launch ? 'launch' : ''].filter(Boolean).map(esc).join(' · ') || 'frees none by a written dependency'}}`];
  const out: string[] = [];
  const me = view === 'agent' ? undefined : person[0];
  const it = view === 'owner' ? undefined : agent[0];
  if (me) out.push('{b|Do this first}', '', ...one(me), '');
  if (it) out.push('{b|An agent can start}', '', ...one(it), '');
  if (!me && !it) out.push('{g|✓} Nothing is ready to start.', '');
  out.push(`{d|${n(open, 'task')} open, ${done.toLocaleString('en-US')} done. The whole list: policyascode next --verbose}`);
  if (it ?? me) out.push(`{d|About this one: policyascode brief --task "${esc((it ?? me)!.ref)}"}`);
  return out.join('\n');
}

export const planWritten = (path: string, open: number, done: number, fresh: boolean): string => `  {g|✓} ${esc(path)}${fresh ? '' : ' {d|is already current}'}   {d|${open.toLocaleString('en-US')} open, ${done.toLocaleString('en-US')} done}\n    {d|Open it from disk in a browser. It makes no request.}`;

/** The steps of the setup, with the one that runs now. */
export function setupHead(at: number, total: number, steps: { label: string; state: 'done' | 'skipped' | 'now' | 'later' }[]): string {
  const past = steps.filter((s) => s.state === 'done' || s.state === 'skipped').map((s) => (s.state === 'done' ? `{g|✓} ${s.label}` : `{d|· ${s.label} skipped}`));
  const now = steps.find((s) => s.state === 'now');
  const later = steps.filter((s) => s.state === 'later').map((s) => s.label);
  return [`{b|Set up this repo}   {d|${at} of ${total}}`, '', `  ${[...past, now ? `{c|› ${now.label}}` : ''].filter(Boolean).join('   ')}`, ...(later.length ? [`  {d|${later.join(' · ')}}`] : [])].join('\n');
}

export function setupDone(done: string[], skipped: { id: string; label: string }[]): string {
  return [
    `{g|✓ Set up}   {d|${done.length} done, ${skipped.length} skipped}`, '',
    '  {b|Next:} {c|policyascode doctor}',
    ...(skipped.length ? [`  {d|Run a skipped step again: policyascode setup --step ${skipped[0]!.id}}`] : []),
  ].join('\n');
}

export function runsRecorded(runs: { outcome: string; costUsd: number | null }[], waiting: number, merged: number, failed: number, days: number | undefined): string {
  const costs = runs.filter((r) => r.costUsd !== null);
  const total = costs.reduce((a, r) => a + r.costUsd!, 0);
  return [
    `{b|${days ? `Last ${n(days, 'day')}` : 'Every run on record'}}`, '',
    `  Runs   ${String(runs.length).padEnd(6)}{g|merged ${merged}}   {y|waiting ${waiting}}   {r|failed ${failed}}`,
    `  Cost   ${costs.length ? `$${total.toFixed(2)}   {d|$${(total / costs.length).toFixed(2)} a run, ${n(costs.length, 'run')} with a cost}` : '{d|not reported}'}`,
    '', '  {d|Each run: policyascode work record --verbose}',
  ].join('\n');
}

export function workingNow(sessions: { kind: string; tool: string; state: string; task: string | null | undefined }[], held: string | undefined): string {
  const out = ['{b|Working now}', ''];
  if (!sessions.length) out.push('  {d|No session or worker is running on this machine.}');
  const a = Math.max(0, ...sessions.map((s) => s.tool.length));
  const b = Math.max(0, ...sessions.map((s) => s.kind.length));
  const c = Math.max(0, ...sessions.map((s) => s.state.length));
  for (const s of sessions) out.push(`  ${esc(s.tool.padEnd(a))}  ${esc(s.kind.padEnd(b))}  {${s.state === 'running' ? 'g' : s.state === 'paused' ? 'y' : 'd'}|${esc(s.state.padEnd(c))}}  ${s.task ? esc(s.task) : '{d|no claim}'}`);
  if (held) out.push('', `  {y|!} ${esc(held)}`);
  out.push('', '  {d|Load, memory and hooks: policyascode work sessions --verbose}');
  return out.join('\n');
}

/** The effect of a rule in its color. */
export const effect = (e: string): string => `{${effectStyle(e)}|${esc(e === 'auto_approve' ? 'allow' : e === 'require_approval' ? 'ask' : e)}}`;
