import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PlanTask } from '../plan/tasks.js';
import type { LeanDecl } from '../route/models.js';

/**
 * Start lean. A headless session loads its instructions, skills and tool servers before it reads the task (the fixed floor, `work floor`).
 * A lean worker starts with a trimmed floor and gets only the task, the slice of the plan it needs and the files it names.
 *
 * Which flags trim the floor was confirmed from the assistant's own help (`claude --help`, Claude Code 2.1.358) on 2026-12-30. They
 * are listed here with their source so a change in the assistant shows up as a change to this list, not as a surprise.
 */

export interface LeanFlag {
  flag: string;
  takes: string | null;
  /** What it drops from the floor, in the words of the help text where they say it. */
  effect: string;
  /** Where the flag was confirmed. */
  source: string;
  confirmed: string;
}

const HELP = 'claude --help, Claude Code 2.1.358';

export const LEAN_FLAGS: readonly LeanFlag[] = Object.freeze([
  { flag: '--strict-mcp-config', takes: null, effect: 'use only the MCP servers named by --mcp-config and ignore every other MCP configuration, so the tool lists of the connected servers are not loaded', source: `${HELP}: "--strict-mcp-config  Only use built-in MCP servers and those from --mcp-config, ignoring all other MCP configurations"`, confirmed: '2026-12-30' },
  { flag: '--mcp-config', takes: 'a file of MCP servers', effect: 'loads the servers in the file, the ones the task needs', source: `${HELP}: "--mcp-config <configs...>  Load MCP servers from JSON files or strings"`, confirmed: '2026-12-30' },
  { flag: '--disable-slash-commands', takes: null, effect: 'turns off all skills and commands, so the skills list is not loaded', source: `${HELP}: "--disable-slash-commands  Disable all skills and commands"`, confirmed: '2026-12-30' },
  { flag: '--setting-sources', takes: 'user, project, local', effect: 'loads settings from the listed sources only; `project,local` leaves out the user settings and the plugins and hooks they turn on', source: `${HELP}: "--setting-sources <sources>  Comma-separated list of setting sources to load (user, project, local)"`, confirmed: '2026-12-30' },
]);

/** Flags the help lists that this package does not use, and why. */
export const LEAN_NOT_USED: readonly { flag: string; why: string }[] = Object.freeze([
  { flag: '--bare', why: 'it also skips CLAUDE.md discovery and reads no OAuth or keychain login (the help says authentication is strictly ANTHROPIC_API_KEY), so a worker on a subscription login would not start' },
  { flag: '--tools', why: 'it limits the built in tools but a worker needs the ones it has; it is left to a person to set' },
]);

/** The arguments a lean worker adds to the assistant's command. */
export function leanArgs(lean: LeanDecl | null | undefined): string[] {
  if (!lean?.enabled) return [];
  return ['--strict-mcp-config', ...(lean.mcp_config ? ['--mcp-config', lean.mcp_config] : []), ...(lean.keep_skills ? [] : ['--disable-slash-commands']), '--setting-sources', 'project,local'];
}

/** The task numbers a task's text points at ("of 30.1", "the tuner of 30.10"). */
const REFS = /\b(\d{1,3}\.\d{1,3}[a-z]?)\b/g;

/**
 * The part of the plan a worker needs: its own line, the heading text of its group when the plan file has one, and the lines of the tasks
 * its text names. Not the rest of the plan.
 */
export function planSlice(tasks: readonly PlanTask[], t: PlanTask, groupHeading?: string): string {
  const refs = new Set<string>();
  for (const m of t.text.matchAll(REFS)) if (m[1] !== t.num) refs.add(m[1]!);
  const out: string[] = [];
  if (groupHeading) out.push(groupHeading);
  out.push(`- [ ] ${t.num} ${t.text}`);
  for (const o of tasks) if (o.change === t.change && refs.has(o.num)) out.push(`- [${o.done ? 'x' : ' '}] ${o.num} ${o.text.slice(0, 400)}`);
  return out.join('\n');
}

const FILE = /(?:^|[\s`'"(])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}|[A-Za-z0-9_-]+\.(?:md|ts|tsx|js|mjs|json|yml|yaml|css|html))(?=$|[\s`'"),.;:])/g;

/** Files a task names, as paths inside the worktree that exist. A path that is not there is not listed. */
export function namedFiles(text: string, dir: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(FILE)) {
    const p = m[1]!.replace(/\\/g, '/');
    if (!out.includes(p) && !p.includes('..') && existsSync(join(dir, p))) out.push(p);
  }
  return out;
}

/** The prompt of a lean worker: the task, its slice of the plan and the files it names. It reads nothing else first. */
export function leanBrief(t: PlanTask, slice: string, files: readonly string[]): string {
  return `Your task: ${t.ref}
Where it is written: ${t.file}, line ${t.line}
What it says: ${t.text}

The part of the plan you need:
${slice}

${files.length ? `Files the task names (read these first, and read little else):\n${files.map((f) => `- ${f}`).join('\n')}` : 'The task names no file that exists here. Find the files with a search, and read only what you need.'}`;
}

export interface FloorGain {
  defaultTokens: number;
  leanTokens: number;
  savedTokens: number;
  savedShare: number;
}

/** What trimming saved, from two measured floors on the same model. null when either is missing: nothing is guessed. */
export function floorGain(defaultTokens: number | null, leanTokens: number | null): FloorGain | null {
  if (defaultTokens === null || leanTokens === null || defaultTokens <= 0) return null;
  return { defaultTokens, leanTokens, savedTokens: defaultTokens - leanTokens, savedShare: (defaultTokens - leanTokens) / defaultTokens };
}
