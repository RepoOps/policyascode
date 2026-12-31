import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The hook budget (PromptReports wp-201 42.4). Every hook the assistants on this machine run is listed from their settings files; the
 * tool call hooks can be timed; and each one that is slow, near or over its limit, or starts a package through `npx` is named with what
 * it costs per tool call and the fix. Listing reads files only. Timing runs the hook's own command once with a harmless sample call, so
 * it happens only when a person asks (`doctor --time-hooks`, or a yes in the setup): a settings file of a repo can hold any command.
 */

export interface HookEntry {
  /** A short name for a person. */
  name: string;
  /** Which settings file it is from. */
  source: 'managed' | 'user' | 'repo' | 'local';
  file: string;
  assistant: 'claude' | 'codex' | 'cursor';
  /** The events it runs on. */
  events: string[];
  matcher: string;
  command: string;
  args?: string[];
  timeoutSeconds: number;
  /** True when a call is blocked if the hook cannot run or runs out of time. */
  failClosed: boolean;
}

/** The limit taken for a hook that states none. */
export const DEFAULT_HOOK_TIMEOUT = 60;
/** A hook that takes longer than this is slow. */
export const SLOW_SECONDS = 2;
/** A hook that uses more than this share of its limit is near it. */
export const NEAR_SHARE = 1 / 3;

const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PermissionRequest', 'beforeShellExecution', 'beforeMCPExecution', 'afterFileEdit', 'beforeReadFile'];
const BLOCKING_EVENTS = ['PreToolUse', 'PermissionRequest', 'UserPromptSubmit', 'beforeShellExecution', 'beforeMCPExecution', 'beforeReadFile'];

export const isToolHook = (h: Pick<HookEntry, 'events'>): boolean => h.events.some((e) => TOOL_EVENTS.includes(e));

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `npx`, `pnpm dlx`, `yarn dlx`, `bunx` or `npm exec` as the program of a command, or null. Each starts a package manager on every call. Pure. */
export function packageRunner(command: string, args: readonly string[] = []): string | null {
  const line = [command, ...args].join(' ');
  const m = /(?:^|[\s;&|("'`/\\])(npx|bunx|pnpm\s+dlx|yarn\s+dlx|npm\s+exec)(?:\.cmd|\.exe)?(?=$|[\s"'])/i.exec(line);
  return m ? m[1]!.replace(/\s+/g, ' ').toLowerCase() : null;
}

/** A short name from the command: the program or script it runs. Pure. */
export function hookName(command: string, args: readonly string[] = []): string {
  const words = [...[command, ...args].join(' ').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
  const skip = /^(node|bun|bash|sh|cmd|powershell|pwsh|python3?|npx|bunx|pnpm|yarn|npm|exec|dlx|\/c|-.*)$/i;
  const at = words.findIndex((w) => !skip.test(w.split(/[\\/]/).pop()!.replace(/\.(exe|cmd)$/i, '')));
  if (at < 0) return words[0] ?? 'hook';
  const first = words[at]!.split(/[\\/]/).pop()!.replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, '');
  const rest = words.slice(at + 1).filter((w) => !w.startsWith('-') && !/[\\/$]/.test(w)).slice(0, 2);
  return [first, ...rest].join(' ').slice(0, 60);
}

const sources = (root: string, home: string, managed: string): { file: string; source: HookEntry['source']; assistant: HookEntry['assistant'] }[] => [
  { file: managed, source: 'managed', assistant: 'claude' },
  { file: join(home, '.claude', 'settings.json'), source: 'user', assistant: 'claude' },
  { file: join(root, '.claude', 'settings.json'), source: 'repo', assistant: 'claude' },
  { file: join(root, '.claude', 'settings.local.json'), source: 'local', assistant: 'claude' },
  { file: join(home, '.codex', 'hooks.json'), source: 'user', assistant: 'codex' },
  { file: join(root, '.codex', 'hooks.json'), source: 'repo', assistant: 'codex' },
  { file: join(home, '.cursor', 'hooks.json'), source: 'user', assistant: 'cursor' },
  { file: join(root, '.cursor', 'hooks.json'), source: 'repo', assistant: 'cursor' },
];

export const managedSettingsPath = (platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? 'C:\\Program Files\\ClaudeCode\\managed-settings.json' : platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json' : '/etc/claude-code/managed-settings.json';

export interface HookPlaces {
  /** The home folder. POLICYASCODE_HOOK_HOME sets it for a test or a CI run. */
  home?: string;
  managed?: string;
}

export const hookHome = (p: HookPlaces = {}): string => p.home ?? process.env.POLICYASCODE_HOOK_HOME ?? homedir();

/** Every hook command in the settings files. The same command of one file on several events is one entry. */
export function listHooks(root: string, places: HookPlaces = {}): HookEntry[] {
  const home = hookHome(places);
  const managed = places.managed ?? (process.env.POLICYASCODE_HOOK_HOME ? join(home, 'managed-settings.json') : managedSettingsPath());
  const out = new Map<string, HookEntry>();
  const seen = new Set<string>();
  for (const s of sources(root, home, managed)) {
    if (seen.has(s.file) || !existsSync(s.file)) continue;
    seen.add(s.file);
    let settings: unknown;
    try {
      settings = JSON.parse(readFileSync(s.file, 'utf8'));
    } catch {
      continue;
    }
    if (!isMap(settings) || !isMap(settings.hooks)) continue;
    for (const [event, groups] of Object.entries(settings.hooks)) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!isMap(group)) continue;
        // Claude Code and Codex nest the commands under a matcher; Cursor lists them
        const list = Array.isArray(group.hooks) ? group.hooks : [group];
        const matcher = typeof group.matcher === 'string' ? group.matcher : '';
        for (const h of list) {
          if (!isMap(h) || typeof h.command !== 'string') continue;
          const args = Array.isArray(h.args) ? h.args.filter((a): a is string => typeof a === 'string') : undefined;
          const failClosed = BLOCKING_EVENTS.includes(event) && (h.onFailure === 'block' || h.failClosed === true);
          const key = `${s.file}\n${h.command}\n${(args ?? []).join(' ')}\n${matcher}`;
          const have = out.get(key);
          if (have) {
            if (!have.events.includes(event)) have.events.push(event);
            have.failClosed ||= failClosed;
            continue;
          }
          out.set(key, { name: hookName(h.command, args), source: s.source, file: s.file, assistant: s.assistant, events: [event], matcher, command: h.command, ...(args ? { args } : {}), timeoutSeconds: typeof h.timeout === 'number' && h.timeout > 0 ? h.timeout : DEFAULT_HOOK_TIMEOUT, failClosed });
        }
      }
    }
  }
  return [...out.values()];
}

export interface Timing {
  seconds: number;
  timedOut: boolean;
  /** False when the command did not run: it exited with an error that is not a refusal. */
  ran: boolean;
  at: string;
}

export type HookRunner = (h: HookEntry, root: string) => Timing | null;

/** The sample call a timed hook is given: a read, an echo or a write it would only be asked about. */
export function sampleInput(h: Pick<HookEntry, 'events' | 'matcher'>, root: string): string {
  const event = h.events.find((e) => e === 'PreToolUse') ?? h.events.find((e) => TOOL_EVENTS.includes(e)) ?? h.events[0]!;
  const tool = /^[A-Za-z]+/.exec(h.matcher)?.[0] ?? 'Read';
  const input = tool === 'Bash' ? { command: 'echo policyascode-hook-timing' } : { file_path: join(root, 'policyascode-hook-timing.txt'), content: '' };
  return JSON.stringify({ session_id: 'policyascode-hook-timing', hook_event_name: event, cwd: root, tool_name: tool, tool_input: input, command: 'echo policyascode-hook-timing' });
}

const bashOnWindows = (): string | true => {
  for (const p of [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']) if (p && existsSync(p)) return p;
  return true;
};

/** Runs a hook's command once, the way the assistant does, and times it from start to end. Off when POLICYASCODE_NO_HOOK_RUN is set. */
export const runHook: HookRunner = (h, root) => {
  if (process.env.POLICYASCODE_NO_HOOK_RUN) return null;
  const project = root.replace(/\\/g, '/');
  const fill = (s: string) => s.replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|%CLAUDE_PROJECT_DIR%/g, project);
  const options = { cwd: root, input: sampleInput(h, root), encoding: 'utf8' as const, windowsHide: true, timeout: Math.ceil(h.timeoutSeconds * 1000), env: { ...process.env, CLAUDE_PROJECT_DIR: root }, maxBuffer: 4 * 1024 * 1024 };
  const started = Date.now();
  const r = h.args ? spawnSync(fill(h.command), h.args.map(fill), options) : spawnSync(fill(h.command), { ...options, shell: process.platform === 'win32' ? bashOnWindows() : true });
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  // 0 is allow and 2 is a refusal: both mean the hook ran
  return { seconds, timedOut, ran: timedOut || r.status === 0 || r.status === 2, at: new Date().toISOString() };
};

// ---- the stored timings ----

export const hookKey = (h: Pick<HookEntry, 'file' | 'command' | 'args' | 'matcher'>): string => createHash('sha256').update(`${h.file}\n${h.command}\n${(h.args ?? []).join(' ')}\n${h.matcher}`).digest('hex').slice(0, 16);
export const timingsPath = (places: HookPlaces = {}): string => join(hookHome(places), '.policyascode', 'hook-times.json');

export function readTimings(places: HookPlaces = {}): Record<string, Timing> {
  try {
    const v = JSON.parse(readFileSync(timingsPath(places), 'utf8')) as unknown;
    return isMap(v) ? (v as Record<string, Timing>) : {};
  } catch {
    return {};
  }
}

/** Times each tool call hook once and keeps the figures for `work sessions` and the next `doctor`. */
export function timeHooks(hooks: readonly HookEntry[], root: string, places: HookPlaces = {}, run: HookRunner = runHook): Record<string, Timing> {
  const all = readTimings(places);
  let changed = false;
  for (const h of hooks.filter(isToolHook)) {
    const t = run(h, root);
    if (!t) continue;
    all[hookKey(h)] = t;
    changed = true;
  }
  if (changed) {
    try {
      mkdirSync(dirname(timingsPath(places)), { recursive: true });
      writeFileSync(timingsPath(places), `${JSON.stringify(all, null, 2)}\n`);
    } catch {
      /* the figures are a convenience */
    }
  }
  return all;
}

// ---- what is wrong, and the fix ----

export interface HookReport {
  name: string;
  source: HookEntry['source'];
  file: string;
  events: string[];
  /** "before every tool call", and so on. */
  runs: string;
  /** Times it runs for one tool call. 0 for a hook that does not run on tool calls. */
  runsPerCall: number;
  /** Seconds from start to end, or null when it was never timed. */
  seconds: number | null;
  timedOut: boolean;
  limitSeconds: number;
  onTimeout: string;
  /** Seconds it adds to one tool call, or null when not timed. */
  costPerCall: number | null;
  findings: string[];
  fixes: string[];
  level: 'ok' | 'warn' | 'fail';
}

const before = (e: string) => e === 'PreToolUse' || e === 'PermissionRequest' || e.startsWith('before');
const after = (e: string) => e === 'PostToolUse' || e.startsWith('after');

function runsText(h: HookEntry): string {
  const b = h.events.some(before);
  const a = h.events.some(after);
  if (!b && !a) return `on ${h.events.join(', ')}`;
  const call = h.matcher && h.matcher !== '*' ? `${h.matcher} call` : 'tool call';
  return `${b && a ? 'before and after' : b ? 'before' : 'after'} every ${call}`;
}

/** What one hook costs and what is wrong with it. Pure. */
export function assessHook(h: HookEntry, t: Timing | undefined): HookReport {
  const runsPerCall = isToolHook(h) ? (h.events.some(before) ? 1 : 0) + (h.events.some(after) ? 1 : 0) : 0;
  const findings: string[] = [];
  const fixes: string[] = [];
  let level: HookReport['level'] = 'ok';
  const warn = (finding: string, fix: string, to: 'warn' | 'fail' = 'warn') => {
    findings.push(finding);
    if (!fixes.includes(fix)) fixes.push(fix);
    if (to === 'fail' || level === 'ok') level = to;
  };
  const runner = packageRunner(h.command, h.args);
  if (runner) warn(`starts a package through ${runner}${isToolHook(h) ? ' on every tool call' : ''}`, 'Install the package and run the installed command (npm install --save-dev <package>, or -g), not npx. For the policyascode hook, install it and run "policyascode build" again.');
  if (t && !t.ran) warn('the command did not run to an answer, so its time is not its real cost', 'Run the command by hand and read its error.');
  if (t) {
    const limit = h.timeoutSeconds;
    if (t.timedOut || t.seconds >= limit) warn(`took more than its ${limit} s limit${h.failClosed ? ', so it blocks every call it checks' : ''}`, 'Start it faster: install it locally, drop the package runner, or lower what it loads at start. If the machine is loaded, "policyascode work sessions" shows what is using it.', 'fail');
    else if (t.seconds > limit * NEAR_SHARE) warn(`takes ${t.seconds} s of its ${limit} s limit${h.failClosed ? '; it blocks the call when it runs out, so a loaded machine stops all work' : ''}`, 'Start it faster, or raise its "timeout". If the machine is loaded, "policyascode work sessions" shows what is using it.');
    else if (t.seconds > SLOW_SECONDS && isToolHook(h)) warn(`is slow: ${t.seconds} s`, 'Start it faster: install it locally and keep its start small.');
  }
  return {
    name: h.name, source: h.source, file: h.file, events: h.events, runs: runsText(h), runsPerCall,
    seconds: t ? t.seconds : null, timedOut: t?.timedOut ?? false, limitSeconds: h.timeoutSeconds,
    onTimeout: h.failClosed ? 'blocks the call' : h.events.some(before) ? 'the call runs unchecked' : 'records nothing',
    costPerCall: t && runsPerCall ? Math.round(t.seconds * runsPerCall * 10) / 10 : null,
    findings, fixes, level,
  };
}

export function hookReports(hooks: readonly HookEntry[], timings: Record<string, Timing>): HookReport[] {
  return hooks.map((h) => assessHook(h, timings[hookKey(h)]));
}

/** Seconds the timed hooks add to one tool call, or null when none is timed. */
export function secondsPerCall(reports: readonly HookReport[]): number | null {
  const timed = reports.filter((r) => r.costPerCall !== null);
  return timed.length ? Math.round(timed.reduce((n, r) => n + r.costPerCall!, 0) * 10) / 10 : null;
}

/** The lines doctor and the setup print: each tool call hook, what it costs, and the fix for each one named. */
export function hookLines(reports: readonly HookReport[]): { state: 'ok' | 'warn'; text: string }[] {
  const out: { state: 'ok' | 'warn'; text: string }[] = [];
  for (const r of reports) {
    if (!r.runsPerCall && r.level === 'ok') continue;
    const cost = r.seconds === null ? 'not timed' : `${r.seconds} s a run, ${r.costPerCall ?? 0} s per tool call, limit ${r.limitSeconds} s`;
    out.push({ state: r.level === 'ok' ? 'ok' : 'warn', text: `hook ${r.name} (${r.source}: ${r.file}), ${r.runs}: ${cost}${r.findings.length ? `; ${r.findings.join('; ')}` : ''}` });
    for (const f of r.fixes) out.push({ state: 'warn', text: `  fix for ${r.name}: ${f}` });
  }
  return out;
}
