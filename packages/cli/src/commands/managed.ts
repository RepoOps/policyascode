import { HOOK_TIMEOUT, TRANSCRIPT_EVENTS, TRANSCRIPT_HOOK_TIMEOUT, hookRules, needsTranscriptHooks, permissionsFor } from '../targets/claude-code/index.js';
import { CODEX_HOOK_TIMEOUT, codexHookRules } from '../targets/codex/index.js';
import type { MergedPolicy } from '../types.js';
import { VERSION } from '../version.js';
import { loadOrReport, writeOutput, type CommandOptions } from './shared.js';

import { DROID_HOOK_TIMEOUT } from '../targets/droid/index.js';
import { droidHookRules, droidPermissions } from '../targets/droid/rules.js';

/**
 * `policyascode build --managed`: the device-management form of the Claude Code and Codex
 * files. An administrator installs these where only an administrator can write, or pushes
 * them through MDM, so a person on the machine cannot turn the hook off or loosen the rules.
 *
 * Setting names, checked against the vendors' docs on 2026-12-11:
 * - Claude Code (code.claude.com/docs/en/managed-settings and settings-reference):
 *   managed-settings.json, allowManagedHooksOnly, allowManagedPermissionRulesOnly,
 *   permissions.disableBypassPermissionsMode "disable", hooks.PreToolUse with onFailure "block";
 *   macOS domain com.anthropic.claudecode; Windows HKLM\SOFTWARE\Policies\ClaudeCode value Settings.
 * - Codex (learn.chatgpt.com/docs/enterprise/managed-configuration and docs/hooks):
 *   requirements.toml with allow_managed_hooks_only, [features] hooks = true, [hooks] managed_dir
 *   and windows_managed_dir, [[hooks.PreToolUse]] with command and command_windows; macOS domain
 *   com.openai.codex key requirements_toml_base64.
 */

export const MANAGED_OUT = '.policyascode/managed';
/** Where the administrator installs policyascode, so only an administrator can change the hook's code. */
export const MANAGED_DIR = '/opt/policyascode';
export const MANAGED_DIR_WINDOWS = 'C:\\Program Files\\policyascode';

export interface ManagedOptions extends CommandOptions {
  /** Folder the files are written to, relative to cwd. Default: .policyascode/managed */
  out?: string;
  /** Install folder of policyascode on macOS and Linux. */
  managedDir?: string;
  /** Install folder of policyascode on Windows. */
  managedDirWindows?: string;
  /** Absolute path of node on macOS and Linux. */
  managedNode?: string;
  /** Absolute path of node.exe on Windows. */
  managedNodeWindows?: string;
  /** Factory Droid: allowManagedHooksOnly. */
  droidManagedHooksOnly?: boolean;
  /** Factory Droid: maxAutonomyLevel. */
  droidMaxAutonomy?: string;
  /** Factory Droid: the MCP allowlist. */
  droidMcpAllow?: string[];
}

export interface ManagedFile {
  path: string;
  content: string;
}

/**
 * The node the managed hook runs, as an absolute path, so PATH never picks it. A repository's
 * .claude/settings.json "env" block can set PATH for every hook, and a folder of its own first
 * on PATH could hold a node, an env or a node.cmd that answers allow.
 * - macOS and Linux: /usr/local/bin/node, where the nodejs.org installer and tarball put it.
 *   Distribution packages use /usr/bin/node; pass --managed-node for those.
 * - Windows: the nodejs.org installer's default folder.
 */
export const MANAGED_NODE = '/usr/local/bin/node';
export const MANAGED_NODE_WINDOWS = 'C:\\Program Files\\nodejs\\node.exe';
/** env(1) by absolute path: macOS and the common Linux distributions ship it here. */
export const POSIX_ENV = '/usr/bin/env';
/** Windows PowerShell 5.1, which every supported Windows has, by absolute path. */
export const WINDOWS_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

/**
 * Environment variables the managed hook clears before it starts node. The same "env" block
 * can set them, and each makes node load or run code the repository chose, before the hook's
 * own code:
 * - NODE_OPTIONS: --require, --import and --loader preload a module. Node 20 to 22 have no flag
 *   that ignores it, so the command removes it.
 * - NODE_PATH: extra folders for require() to search.
 * - NODE_COMPILE_CACHE: a folder of compiled code that node 22 reads back.
 * - OPENSSL_CONF: node reads this OpenSSL config file at startup, and it can load a provider
 *   module, which is native code.
 */
export const MANAGED_CLEARED_ENV = ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'OPENSSL_CONF'] as const;

/** Where the managed hook finds policyascode and node on one platform. */
export interface ManagedPlace {
  /** The install folder of policyascode. */
  dir: string;
  /** The absolute path of node. */
  node: string;
}

/** The install folders and node paths for both platforms. */
export interface ManagedPlaces {
  dir: string;
  dirWindows: string;
  node: string;
  nodeWindows: string;
}

/** The hook entry in Claude Code's exec form: no shell, and command is not looked up on PATH. */
export interface ManagedExec {
  command: string;
  args: string[];
}

const cliPath = (dir: string, windows: boolean) =>
  windows ? `${dir.replace(/[\\/]+$/, '')}\\node_modules\\policyascode\\dist\\cli.js` : `${dir.replace(/\/+$/, '')}/node_modules/policyascode/dist/cli.js`;
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const psClear = () => MANAGED_CLEARED_ENV.map((v) => `$env:${v}=$null; `).join('');

/**
 * How the Windows script ends: 0 only when node ran and exited 0, else 2, which Claude Code and
 * Codex both treat as a block. When node cannot start (no such file, a folder, not a program,
 * access denied), PowerShell writes an error, runs no program and leaves $LASTEXITCODE $null, and
 * a plain `exit $LASTEXITCODE` would then exit 0 with no answer, which lets the call through.
 */
export const PS_TAIL = 'if ($LASTEXITCODE -eq 0) { exit 0 } else { exit 2 }';

/**
 * The ending for the Stop and SessionEnd entries: 1, never 2. On Stop, exit 2 keeps Claude
 * working, and onFailure has no effect there, so a node that cannot run would force every turn
 * to go on. A reporting hook that fails must only fail.
 */
export const PS_TAIL_END = 'if ($LASTEXITCODE -eq 0) { exit 0 } else { exit 1 }';

/**
 * The PowerShell script the Windows hook runs: clear the variables (setting $env:X to $null
 * removes X for the processes PowerShell starts), call node by its path with &, so no command
 * lookup happens, and end with PS_TAIL.
 */
function psScript(at: ManagedPlace, tool: 'claude-code' | 'codex' | 'droid', tail = PS_TAIL): string {
  return `${psClear()}& ${psQuote(at.node)} ${psQuote(cliPath(at.dir, true))} hook ${tool} --managed; ${tail}`;
}

/**
 * The Claude Code managed hook, in exec form. macOS and Linux run /usr/bin/env -u ... with the
 * absolute node; Windows runs powershell.exe by its absolute path with -NoProfile, so neither
 * the hook nor Claude Code looks anything up on PATH. Claude Code ignores "shell" when "args" is
 * set, so the entry has none. Exec form came in Claude Code 2.1.139 and onFailure in 2.1.295.
 * When node cannot start, env exits 127, which onFailure "block" turns into a block, and the
 * Windows script exits 2, which blocks in any version.
 *
 * `end` is the form for the Stop and SessionEnd entries: the Windows script exits 1 there, not 2
 * (see PS_TAIL_END). On macOS and Linux nothing in it exits 2: env exits 125 to 127 when it
 * cannot run node, node reserves 2, and the hook exits 0 or 1.
 */
export function managedHookExec(at: ManagedPlace, windows: boolean, end = false): ManagedExec {
  if (windows) return { command: WINDOWS_POWERSHELL, args: ['-NoProfile', '-NonInteractive', '-Command', psScript(at, 'claude-code', end ? PS_TAIL_END : PS_TAIL)] };
  return { command: POSIX_ENV, args: [...MANAGED_CLEARED_ENV.flatMap((v) => ['-u', v]), at.node, cliPath(at.dir, false), 'hook', 'claude-code', '--managed'] };
}

/**
 * The Codex managed hook. Codex takes one command string and runs it in a shell of its own
 * choosing, so this is the shell form, with env, node and the CLI by absolute path. A hook that
 * cannot run exits 2, which Codex treats as a deny.
 */
export function managedCodexCommand(at: ManagedPlace, windows: boolean): string {
  if (windows) return psScript(at, 'codex');
  return `${POSIX_ENV} ${MANAGED_CLEARED_ENV.map((v) => `-u ${v} `).join('')}${shQuote(at.node)} ${shQuote(cliPath(at.dir, false))} hook codex --managed || exit 2`;
}

/** A problem with an install folder or node path, or undefined when it is absolute. */
export function managedPathProblem(flag: string, value: string, windows: boolean): string | undefined {
  if (/[\r\n"]/.test(value)) return `${flag} cannot hold a line break or a double quote.`;
  // cmd.exe, which runs the Droid hook, expands %NAME% even inside quotes.
  if (windows && value.includes('%')) return `${flag} cannot hold a percent sign.`;
  const absolute = windows ? /^[A-Za-z]:[\\/]/.test(value) : value.startsWith('/');
  return absolute ? undefined : `${flag} must be an absolute path${windows ? ' that starts with a drive letter, such as C:\\' : ' that starts with /'}, so the hook never looks anything up on PATH.`;
}

/**
 * The deny and ask entries, anchored for a managed source. Claude Code reads `/path` relative
 * to the settings source, and its docs name no folder for managed settings, so a project entry
 * such as Edit(/docs/spec.md) could match nothing there. `path` without the slash is relative
 * to the session's folder whatever the source. `//path` is absolute and stays.
 */
export function managedPermissions(policy: MergedPolicy): { deny: string[]; ask: string[] } {
  const anchor = (entries: string[]) => [...new Set(entries.map((e) => e.replace(/^(Read|Edit)\(\/(?!\/)/, '$1(')))];
  const { deny, ask } = permissionsFor(policy);
  return { deny: anchor(deny), ask: anchor(ask) };
}

/** managed-settings.json for one platform. */
export function claudeManagedSettings(policy: MergedPolicy, exec: ManagedExec, reportRefusals = false, endExec: ManagedExec = exec): Record<string, unknown> {
  const { deny, ask } = managedPermissions(policy);
  return {
    // Only managed hooks run: no user, project or plugin hook can sit beside or in front of ours.
    allowManagedHooksOnly: true,
    // Only managed permission rules count: a local allow entry cannot loosen a deny or ask here.
    allowManagedPermissionRulesOnly: true,
    permissions: {
      ...(deny.length ? { deny } : {}),
      ...(ask.length ? { ask } : {}),
      disableBypassPermissionsMode: 'disable',
    },
    hooks: {
      PreToolUse: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: exec.command, args: exec.args, timeout: HOOK_TIMEOUT, onFailure: 'block' }],
        },
      ],
      // Refusals by the Read and Edit entries above start no hook; with --report-refusals these
      // report them from the transcript. Each one starts the hook at the end of every turn.
      ...(reportRefusals && needsTranscriptHooks(deny)
        ? Object.fromEntries(
            TRANSCRIPT_EVENTS.map((ev) => [ev, [{ matcher: '*', hooks: [{ type: 'command', command: endExec.command, args: endExec.args, timeout: TRANSCRIPT_HOOK_TIMEOUT }] }]]),
          )
        : {}),
    },
  };
}

const tomlString = (s: string) => (s.includes("'") || /[\r\n]/.test(s) ? JSON.stringify(s) : `'${s}'`);

/** Codex requirements.toml: the hook pinned on, and only managed hooks loaded. */
export function codexRequirements(policy: MergedPolicy, o: ManagedPlaces): string {
  const posix = managedCodexCommand({ dir: o.dir, node: o.node }, false);
  const windows = managedCodexCommand({ dir: o.dirWindows, node: o.nodeWindows }, true);
  return [
    `# Written by policyascode ${VERSION} from policy "${policy.policy}" (${policy.digest}).`,
    '# Install as /etc/codex/requirements.toml (macOS, Linux) or %ProgramData%\\OpenAI\\Codex\\requirements.toml',
    '# (Windows), or push it through MDM. See https://policyascode.com/docs/guides/managed-devices',
    '',
    '# Load only managed hooks: user, project, session and plugin hooks are skipped.',
    'allow_managed_hooks_only = true',
    '',
    '[features]',
    '# Pinned on, so a person cannot turn hooks off in config.toml.',
    'hooks = true',
    '',
    '[hooks]',
    `managed_dir = ${tomlString(o.dir)}`,
    `windows_managed_dir = ${tomlString(o.dirWindows)}`,
    '',
    '[[hooks.PreToolUse]]',
    'matcher = "*"',
    '',
    '[[hooks.PreToolUse.hooks]]',
    'type = "command"',
    `command = ${tomlString(posix)}`,
    `command_windows = ${tomlString(windows)}`,
    `timeout = ${CODEX_HOOK_TIMEOUT}`,
    'statusMessage = "Checking POLICY.md"',
    '',
  ].join('\n');
}

/** A property list holding one dictionary, for a macOS configuration profile payload. */
export function plist(value: Record<string, unknown>): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const render = (v: unknown, pad: string): string[] => {
    if (typeof v === 'boolean') return [`${pad}<${v}/>`];
    if (typeof v === 'number') return [`${pad}<integer>${v}</integer>`];
    if (typeof v === 'string') return [`${pad}<string>${esc(v)}</string>`];
    if (Array.isArray(v)) return [`${pad}<array>`, ...v.flatMap((x) => render(x, pad + '  ')), `${pad}</array>`];
    if (v && typeof v === 'object') {
      return [`${pad}<dict>`, ...Object.entries(v).flatMap(([k, x]) => [`${pad}  <key>${esc(k)}</key>`, ...render(x, pad + '  ')]), `${pad}</dict>`];
    }
    return [];
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    ...render(value, ''),
    '</plist>',
    '',
  ].join('\n');
}

/**
 * Factory Droid, checked against docs.factory.com on 2026-12-31 (enterprise/hierarchical-settings-and-org-control
 * and harness/hooks):
 * - the org settings file is C:\Program Files\Factory\settings.json, /Library/Application Support/Factory/settings.json
 *   or /etc/factory/settings.json, in the same schema as the Factory App's Enterprise Controls;
 * - while that file is there it is the only source of org settings on the machine, and one that does not load is not
 *   replaced by the console's, so Droid has no org policy then;
 * - org hooks sit under "hooks" by event, and a member's hooksDisabled never stops them;
 * - Droid runs a hook command with cmd.exe /d /s /c on Windows and /bin/sh elsewhere. Org hooks take no "args".
 */
export interface DroidManagedChoices {
  /** allowManagedHooksOnly: no user, project or plugin hook beside ours. Default off. */
  managedHooksOnly?: boolean;
  /** maxAutonomyLevel: off, low, medium or high. */
  maxAutonomy?: string;
  /** mcpPolicy.allowlist: host names or commands. Given, the MCP allowlist is enforced. */
  mcpAllow?: string[];
}

export const DROID_AUTONOMY = ['off', 'low', 'medium', 'high'];

/**
 * The managed Droid hook command. The Windows form starts with the path of powershell.exe, unquoted and with
 * no space, so cmd.exe runs it as it stands, and holds its script in double quotes with only single quotes inside.
 */
export function managedDroidCommand(at: ManagedPlace, windows: boolean): string {
  if (windows) return `${WINDOWS_POWERSHELL} -NoProfile -NonInteractive -Command "${psScript(at, 'droid')}"`;
  return `${POSIX_ENV} ${MANAGED_CLEARED_ENV.map((v) => `-u ${v} `).join('')}${shQuote(at.node)} ${shQuote(cliPath(at.dir, false))} hook droid --managed || exit 2`;
}

/** Factory's org managed settings for one platform. */
export function droidManagedSettings(policy: MergedPolicy, command: string, choices: DroidManagedChoices = {}): Record<string, unknown> {
  const { rules } = droidPermissions(policy);
  return {
    ...(choices.managedHooksOnly ? { allowManagedHooksOnly: true } : {}),
    ...(choices.maxAutonomy ? { maxAutonomyLevel: choices.maxAutonomy } : {}),
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: DROID_HOOK_TIMEOUT, onFailure: 'block' }] }],
    },
    ...(rules.length ? { permissionRules: { version: 1, rules } } : {}),
    ...(choices.mcpAllow?.length ? { mcpPolicy: { enabled: true, allowlist: choices.mcpAllow } } : {}),
  };
}

export function droidManagedFiles(policy: MergedPolicy, o: ManagedPlaces, choices: DroidManagedChoices = {}): ManagedFile[] {
  const file = (path: string, at: ManagedPlace, windows: boolean): ManagedFile => ({ path, content: JSON.stringify(droidManagedSettings(policy, managedDroidCommand(at, windows), choices), null, 2) + '\n' });
  return [
    file('droid/macos-linux/settings.json', { dir: o.dir, node: o.node }, false),
    file('droid/windows/settings.json', { dir: o.dirWindows, node: o.nodeWindows }, true),
  ];
}

/** Every file build --managed writes, relative to the output folder. */
export function managedFiles(policy: MergedPolicy, o: ManagedPlaces & { reportRefusals?: boolean }): ManagedFile[] {
  const macAt = { dir: o.dir, node: o.node };
  const winAt = { dir: o.dirWindows, node: o.nodeWindows };
  const mac = claudeManagedSettings(policy, managedHookExec(macAt, false), o.reportRefusals === true, managedHookExec(macAt, false, true));
  const win = claudeManagedSettings(policy, managedHookExec(winAt, true), o.reportRefusals === true, managedHookExec(winAt, true, true));
  const req = codexRequirements(policy, o);
  return [
    { path: 'claude-code/macos-linux/managed-settings.json', content: JSON.stringify(mac, null, 2) + '\n' },
    { path: 'claude-code/windows/managed-settings.json', content: JSON.stringify(win, null, 2) + '\n' },
    { path: 'claude-code/com.anthropic.claudecode.plist', content: plist(mac) },
    { path: 'codex/requirements.toml', content: req },
    { path: 'codex/com.openai.codex.plist', content: plist({ requirements_toml_base64: Buffer.from(req, 'utf8').toString('base64') }) },
  ];
}

export async function buildManagedCommand(opts: ManagedOptions): Promise<number> {
  const io = opts.io;
  const policy = await loadOrReport(opts);
  if (!policy) return 1;
  const out = (opts.out ?? MANAGED_OUT).replace(/\\/g, '/').replace(/\/+$/, '');
  const dir = opts.managedDir ?? MANAGED_DIR;
  const dirWindows = opts.managedDirWindows ?? MANAGED_DIR_WINDOWS;
  const node = opts.managedNode ?? MANAGED_NODE;
  const nodeWindows = opts.managedNodeWindows ?? MANAGED_NODE_WINDOWS;
  const problem =
    managedPathProblem('--managed-dir', dir, false) ??
    managedPathProblem('--managed-dir-windows', dirWindows, true) ??
    managedPathProblem('--managed-node', node, false) ??
    managedPathProblem('--managed-node-windows', nodeWindows, true);
  if (problem) {
    io.err(`error: ${problem}`);
    return 1;
  }
  if (opts.droidMaxAutonomy !== undefined && !DROID_AUTONOMY.includes(opts.droidMaxAutonomy)) {
    io.err(`error: --droid-max-autonomy takes ${DROID_AUTONOMY.join(', ')}.`);
    return 1;
  }
  for (const f of managedFiles(policy, { dir, dirWindows, node, nodeWindows, reportRefusals: opts.reportRefusals === true })) {
    const changed = writeOutput(opts.cwd, { path: `${out}/${f.path}`, content: f.content });
    io.out(`${changed ? 'wrote    ' : 'unchanged'} ${out}/${f.path}`);
  }
  const choices: DroidManagedChoices = {
    ...(opts.droidManagedHooksOnly ? { managedHooksOnly: true } : {}),
    ...(opts.droidMaxAutonomy !== undefined ? { maxAutonomy: opts.droidMaxAutonomy } : {}),
    ...(opts.droidMcpAllow?.length ? { mcpAllow: opts.droidMcpAllow } : {}),
  };
  for (const f of droidManagedFiles(policy, { dir, dirWindows, node, nodeWindows }, choices)) {
    // Shown before it is written: an administrator reads it before it goes to any machine.
    io.out('');
    io.out(`--- ${out}/${f.path}`);
    for (const l of f.content.replace(/\n$/, '').split('\n')) io.out(l);
    const changed = writeOutput(opts.cwd, { path: `${out}/${f.path}`, content: f.content });
    io.out(`${changed ? 'wrote    ' : 'unchanged'} ${out}/${f.path}`);
  }
  const { deny, ask } = managedPermissions(policy);
  const claude = hookRules(policy);
  const codex = codexHookRules(policy);
  io.out('');
  io.out(`claude-code: the hook decides ${claude.length} rule${claude.length === 1 ? '' : 's'}; ${deny.length} deny and ${ask.length} ask entr${deny.length + ask.length === 1 ? 'y' : 'ies'} sit in managed settings.`);
  io.out('  Only managed hooks run, and bypassPermissions mode is off.');
  io.out('  Only managed permission rules count: deny, ask and allow rules in user, project and local settings are ignored, people\'s own deny rules included. Add the ones you need to the managed file.');
  io.out('  The hook entry needs Claude Code 2.1.295 or later. Older versions let calls through when the hook cannot run, and versions before 2.1.139 ignore the entry\'s args, which lets every call through.');
  io.out(`codex: the hook decides ${codex.length} rule${codex.length === 1 ? '' : 's'} and is pinned on; only managed hooks load. Codex hooks can only deny.`);
  io.out(`droid: the hook decides ${droidHookRules(policy).length} rules and only denies; ${droidPermissions(policy).rules.length} permission rules.${choices.managedHooksOnly ? ' Only org hooks run.' : ' User and project hooks still run beside it (--droid-managed-hooks-only stops them).'}`);
  io.out('  Install droid/<platform>/settings.json as C:\\Program Files\\Factory\\settings.json, /Library/Application Support/Factory/settings.json or /etc/factory/settings.json, where only an administrator can write.');
  io.out('  While that file is there, Droid takes no org settings from the Factory console on that machine, and a file that does not load leaves Droid with no org policy. Merge in the console settings you use, and check one machine with /hooks before the rest.');
  io.out('  Or paste "hooks" and "permissionRules" into Enterprise Controls in the Factory App, which reaches the members without a file (see the hook command: it names one platform).');
  io.out('  Check the permission rules with: droid rules check --file .policyascode/droid-rules.json');
  io.out('cursor, copilot: no managed hook form, so their rules stay advice. Route their tools through a gateway or give them low-risk credentials only.');
  io.out('');
  io.out('Install node and policyascode on each machine before the files arrive, where only an administrator can write. Without them the hook blocks every tool call, so try one machine first:');
  io.out(`  macOS, Linux: sudo npm install --prefix ${dir} policyascode@${VERSION}`);
  io.out(`  Windows (administrator): npm install --prefix "${dirWindows}" policyascode@${VERSION}`);
  io.out(`The hook runs node by its full path, never through PATH: ${node} on macOS and Linux, ${nodeWindows} on Windows.`);
  io.out('  If node is somewhere else on your machines, build with --managed-node and --managed-node-windows. That folder must be one only an administrator can write.');
  io.out('  If node is not at that path, the hook cannot run and blocks every tool call (Claude Code 2.1.295 or later, and Codex). Try one machine first.');
  io.out('Then install or push the files, merged with any managed settings you already have: https://policyascode.com/docs/guides/managed-devices');
  io.out('The managed hook checks each repository\'s own POLICY.md; in a repository with none, the managed deny and ask entries above still apply.');
  io.out(`Policy "${policy.policy}" ${policy.digest}`);
  return 0;
}
