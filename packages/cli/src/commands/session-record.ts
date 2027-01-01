import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { RECORD_PATH, type SessionRecord } from '../work/record.js';
import { readClaudeSession, readDroidSession, sessionLogs } from '../work/session-read.js';
import { openRecorder, readSettings, saveSessions, sessionRecord, sessionTotals, setHooks, settingsPath, writeSettings, type RecordSettings } from '../work/session-record.js';
import type { CommandOptions } from './shared.js';

export type RecordAction = 'on' | 'off' | 'status' | 'import' | 'hook';

export interface SessionRecordOptions extends CommandOptions {
  action: RecordAction;
  /** hook: claude-code or droid. */
  assistant?: string;
  since?: string;
  until?: string;
  allRepos?: boolean;
  user?: string;
  organization?: string;
  json?: boolean;
}

export interface SessionRecordSeams {
  home?: string;
  /** The script the hooks run. */
  script?: string;
  stdin?: () => string;
}

/** The start of a day given as YYYY-MM-DD, or today, in this machine's time. Null when it does not read. */
export function dayStart(v: string | undefined, now = new Date()): number | null {
  if (v === undefined || v === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 ? d.getTime() : null;
}

const assistants = (home: string) =>
  [
    { id: 'claude-code', name: 'Claude Code', dir: join(home, '.claude'), file: join(home, '.claude', 'settings.json'), wrapped: true },
    // Droid reads hooks.json keyed by event, or settings.json with a hooks key: the one the person already has
    existsSync(join(home, '.factory', 'hooks.json'))
      ? { id: 'droid', name: 'Factory Droid', dir: join(home, '.factory'), file: join(home, '.factory', 'hooks.json'), wrapped: false }
      : { id: 'droid', name: 'Factory Droid', dir: join(home, '.factory'), file: join(home, '.factory', 'settings.json'), wrapped: true },
  ] as const;

/**
 * `work record on|off|status|import`: the person's choice to record their own assistant sessions, and a backfill of past ones. `hook`
 * is what the assistant runs; it never fails a session and prints nothing.
 */
export function sessionRecordCommand(opts: SessionRecordOptions, seams: SessionRecordSeams = {}): number {
  const io = opts.io;
  const home = seams.home ?? homedir();
  if (opts.action === 'hook') {
    try {
      runHook(home, opts.assistant, (seams.stdin ?? (() => readFileSync(0, 'utf8')))());
    } catch (e) {
      io.err(`policyascode: the session was not recorded: ${(e as Error).message}`);
    }
    return 0;
  }
  const have = readSettings(home);
  if (opts.action === 'off') {
    for (const a of assistants(home)) {
      const r = setHooks(a.file, null, a.wrapped);
      if (r === 'changed') io.out(`Removed the record hooks of ${a.name} from ${a.file}.`);
      if (r === 'unreadable') io.out(`${a.file} is not plain JSON, so it was left alone. Remove the "work record hook" entries by hand; while recording is off they record nothing.`);
    }
    if (have) writeSettings(home, { ...have, on: false });
    io.out('Session recording is off. Lines already in the record stay.');
    return 0;
  }
  if (opts.action === 'status') {
    if (opts.json) io.out(JSON.stringify({ on: have?.on ?? false, settings: have }, null, 2));
    else if (!have?.on) io.out('Session recording is off. Turn it on with "policyascode work record on".');
    else io.out(`Session recording is on: ${have.allRepos ? 'sessions of every repo' : 'sessions of this repo and its worktrees'} go to ${join(have.root, RECORD_PATH)}. Settings: ${settingsPath(home)}.`);
    return 0;
  }
  const root = resolve(gitRoot(opts.cwd) ?? opts.cwd);
  const settings: RecordSettings = {
    on: opts.action === 'on' ? true : (have?.on ?? false),
    root: opts.action === 'on' ? root : (have?.on ? have.root : root),
    allRepos: opts.allRepos ?? (opts.action === 'on' ? false : (have?.allRepos ?? false)),
    ...((opts.user ?? have?.user) ? { user: opts.user ?? have!.user! } : {}),
    ...((opts.organization ?? have?.organization) ? { organization: opts.organization ?? have!.organization! } : {}),
  };
  if (opts.action === 'on') {
    const script = seams.script ?? resolve(process.argv[1] ?? '');
    writeSettings(home, settings);
    for (const a of assistants(home)) {
      if (!existsSync(a.dir)) continue;
      const r = setHooks(a.file, `node "${script.replace(/\\/g, '/')}" work record hook ${a.id}`, a.wrapped);
      io.out(r === 'unreadable' ? `${a.file} is not plain JSON, so no hook was added for ${a.name}. "work record import" still reads its sessions.` : `${a.name}: hooks ${r === 'changed' ? 'added to' : 'already in'} ${a.file}.`);
    }
    io.out(`Session recording is on. ${settings.allRepos ? 'Sessions of every repo' : 'Sessions of this repo and its worktrees'} go to ${join(root, RECORD_PATH)}.`);
    io.out('Each line holds ids, your user name, the organization, the model, token counts, times, task ids, pull requests and cost. No message text is kept, and nothing is sent anywhere. The file is in the repo: what you commit, others see.');
    io.out('Codex is not read: OpenAI does not document its session log format.');
    return 0;
  }
  // import
  const since = dayStart(opts.since);
  const last = opts.until === undefined ? Date.now() : dayStart(opts.until);
  if (since === null || last === null) {
    io.err('error: --since and --until are dates, YYYY-MM-DD, or "today"');
    return 1;
  }
  const until = opts.until === undefined ? last : new Date(new Date(last).setHours(24, 0, 0, 0)).getTime();
  const rec = openRecorder(settings, opts.file);
  const found: SessionRecord[] = [];
  let failed = 0;
  for (const log of sessionLogs(home, since)) {
    try {
      const f = log.assistant === 'droid' ? readDroidSession(log.file, rec) : readClaudeSession(log.file, rec);
      // a session with any activity in the range is recorded whole
      if (!f || f.endedMs < since || f.startedMs >= until) continue;
      const r = sessionRecord(rec, f);
      if (r) found.push(r);
    } catch {
      failed++;
    }
  }
  // a session starts before its subagents, so its tasks are stored before theirs are read
  found.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.runId.localeCompare(b.runId));
  const saved = saveSessions(rec, found);
  const t = sessionTotals(found);
  if (opts.json) {
    io.out(JSON.stringify({ file: rec.file, ...saved, unreadable: failed, totals: t }, null, 2));
    return 0;
  }
  io.out(`Read ${found.length} session${found.length === 1 ? '' : 's'} (${t.interactive} interactive, ${t.agents} agent): ${saved.added} added, ${saved.updated} updated, ${saved.unchanged} unchanged in ${rec.file}.`);
  if (failed) io.out(`${failed} log${failed === 1 ? '' : 's'} could not be read.`);
  if (!settings.allRepos) io.out('Only sessions of this repo and its worktrees were taken. --all-repos takes every repo.');
  return 0;
}

/** One hook call: the log the assistant names, recorded when recording is on. */
function runHook(home: string, assistant: string | undefined, stdin: string): void {
  const settings = readSettings(home);
  if (!settings?.on) return;
  const input = JSON.parse(stdin) as { hook_event_name?: string; transcript_path?: string; agent_transcript_path?: string };
  const path = input.hook_event_name === 'SubagentStop' && input.agent_transcript_path ? input.agent_transcript_path : input.transcript_path;
  if (!path) return;
  const file = path.startsWith('~') ? join(home, path.slice(1)) : path;
  if (!existsSync(file)) return;
  const rec = openRecorder(settings);
  const f = assistant === 'droid' ? readDroidSession(file, rec) : readClaudeSession(file, rec);
  if (!f) return;
  const r = sessionRecord(rec, f);
  if (r) saveSessions(rec, [r]);
}
