import { guardPolicyWrite } from '../roles/guard.js';
import type { RolesGithub } from '../roles/github.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { droidSessions, scanLogs } from '../learn/logs.js';
import { staleAllows, suggestAllows } from '../learn/allow.js';
import { appendSection, renderSuggestions, suggest, SECTION_HEADING } from '../learn/suggest.js';
import { loadSource, resolveSource, type CommandOptions } from './shared.js';

export interface LearnOptions extends CommandOptions {
  /** Read sessions from the last this many days. Default 14. */
  days?: number;
  /** Also suggest allow rules for commands a person approved often. */
  allow?: boolean;
  /** Add the suggestions to POLICY.md. Without it, learn only prints. */
  write?: boolean;
  /** Who signed in to GitHub, for the roles check before a write. Default: gh. */
  github?: RolesGithub;
  /** Read Factory Droid's sessions too: the person's yes, given as --droid-sessions. */
  droidSessions?: boolean;
  /** Where the session logs live. Default: the home folder. */
  home?: string;
}

/**
 * Read local agent session logs and suggest rules from what agents did in this repository.
 * Reads files on this machine only and sends nothing. Writes POLICY.md only with --write.
 */
export async function learnCommand(opts: LearnOptions): Promise<number> {
  const io = opts.io;
  const days = opts.days ?? 14;
  if (!Number.isFinite(days) || days <= 0) {
    io.err('error: --days must be a number above 0');
    return 1;
  }
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const home = opts.home ?? homedir();
  io.out(`reading the Claude Code and Codex${opts.droidSessions ? ' and Factory Droid' : ''} sessions from the last ${days} days that ran in ${root}`);
  const scan = scanLogs({ root, home, since, ...(opts.droidSessions ? { droid: true } : {}) });
  if (!opts.droidSessions && droidSessions({ root, home, since }).length) {
    io.out('Factory Droid sessions for this repository are here too and were not read. To read them: policyascode learn --droid-sessions');
  }

  let src;
  try {
    src = resolveSource(opts.cwd, opts.file, opts.noConfig);
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    return 1;
  }
  const file = src.entry;
  const abs = resolve(opts.cwd, file);
  const exists = existsSync(abs) || Boolean(src.config);
  const loaded = exists ? await loadSource(opts.cwd, opts.file, opts.noConfig).catch(() => undefined) : undefined;
  const usable = loaded && !loaded.diagnostics.some((d) => d.severity === 'error') ? loaded : undefined;
  if (exists && !usable) {
    io.err(`error: ${src.config ?? file} has errors; run "policyascode validate" and fix them first.`);
    return 1;
  }
  const text = usable?.generated?.content ?? (existsSync(abs) ? readFileSync(abs, 'utf8') : undefined);

  const read = Object.entries(scan.sessions).map(([agent, n]) => `${n} ${agent} session${n === 1 ? '' : 's'}`);
  io.out(read.length ? `read ${read.join(' and ')}: ${scan.calls} tool calls` : 'found none');
  io.out('Session logs are read on this machine. Nothing is sent.');

  const found = suggest(scan.actions, usable, text, file, opts.cwd);
  const { secrets } = found;
  let { suggestions, dropped } = found;
  if (opts.allow) {
    const allows = suggestAllows(scan.actions, usable, text, file, opts.cwd);
    suggestions = [...suggestions, ...allows.suggestions];
    dropped = [...dropped, ...allows.dropped];
  }
  // A learned allow rule is bound to the script it was approved for; say when the script has changed.
  if (text) for (const w of staleAllows(text, opts.cwd)) io.out(`warning: ${w}`);
  const secretNote = secrets ? `left out ${secrets} action${secrets === 1 ? '' : 's'} that looked like ${secrets === 1 ? 'it' : 'they'} held a secret (a key, a token or a password); nothing from ${secrets === 1 ? 'it' : 'them'} is shown or written` : undefined;
  if (suggestions.length === 0) {
    io.out('');
    io.out(usable ? `No suggestions: ${usable.source} already decides everything these sessions show.` : 'No suggestions from these sessions.');
    for (const d of dropped) io.out(`left out ${d.label}: ${d.why}`);
    if (secretNote) io.out(secretNote);
    return 0;
  }
  io.out('');
  io.out(`${suggestions.length} suggested rule${suggestions.length === 1 ? '' : 's'}, each with tests from the actions seen:`);
  io.out('');
  for (const s of suggestions) io.out(`- ${s.id}: ${s.reason}`);
  io.out('');
  io.out(renderSuggestions(suggestions));
  for (const d of dropped) io.out(`left out ${d.label}: ${d.why}`);
  if (secretNote) io.out(secretNote);
  io.out('');

  if (!opts.write) {
    io.out(`Review them, then run "policyascode learn --write" to add them to ${file}, or copy the ones you want.`);
    return 0;
  }
  if (src.config || src.generatedFrom) {
    io.err(`error: the policy is written in ${src.config ?? src.generatedFrom}; copy the rules you want into it. learn --write only edits a POLICY.md.`);
    return 1;
  }
  if (text === undefined) {
    io.err(`error: ${file} does not exist; run "policyascode init" first, then learn --write.`);
    return 1;
  }
  if (text.includes(SECTION_HEADING)) {
    io.err(`error: ${file} already has a "${SECTION_HEADING.slice(3)}" section; review it, rename or remove it, then run learn --write again.`);
    return 1;
  }
  const may = guardPolicyWrite(opts.cwd, text, `add rules to ${file}`, opts.github);
  if (!may.ok) {
    io.err(`error: ${may.reason}`);
    return 1;
  }
  writeFileSync(abs, appendSection(text, suggestions), 'utf8');
  io.out(`added ${suggestions.length} rule${suggestions.length === 1 ? '' : 's'} to ${file}. Run "policyascode test", then "policyascode build".`);
  return 0;
}
