import { HOOK_TIMEOUT, TRANSCRIPT_EVENTS, TRANSCRIPT_HOOK_TIMEOUT, hookRules, needsTranscriptHooks, permissionsFor } from '../targets/claude-code/index.js';
import { CODEX_HOOK_TIMEOUT, codexHookRules } from '../targets/codex/index.js';
import type { MergedPolicy } from '../types.js';
import { VERSION } from '../version.js';
import { loadOrReport, writeOutput, type CommandOptions } from './shared.js';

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
}

export interface ManagedFile {
  path: string;
  content: string;
}

/**
 * Environment variables the managed hook command clears before it starts node. A repository's
 * .claude/settings.json can set environment variables for every hook through its "env" block,
 * and each of these makes node load or run code the repository chose, before the hook's own code:
 * - NODE_OPTIONS: --require, --import and --loader preload a module. Node 20 to 22 have no flag
 *   that ignores it, so the command removes it.
 * - NODE_PATH: extra folders for require() to search.
 * - NODE_COMPILE_CACHE: a folder of compiled code that node 22 reads back.
 * - OPENSSL_CONF: node reads this OpenSSL config file at startup, and it can load a provider
 *   module, which is native code.
 */
export const MANAGED_CLEARED_ENV = ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'OPENSSL_CONF'] as const;

/**
 * The command a managed hook runs: the copy installed in the managed folder, with node, and
 * with MANAGED_CLEARED_ENV removed from its environment. `env -u` works in GNU coreutils,
 * BusyBox and macOS; on Windows the hook runs in PowerShell, where setting $env:X to $null
 * removes X for the processes it starts.
 */
export function managedHookCommand(dir: string, tool: 'claude-code' | 'codex', windows: boolean): string {
  const cli = windows ? `${dir.replace(/[\\/]+$/, '')}\\node_modules\\policyascode\\dist\\cli.js` : `${dir.replace(/\/+$/, '')}/node_modules/policyascode/dist/cli.js`;
  if (windows) return `${MANAGED_CLEARED_ENV.map((v) => `$env:${v}=$null; `).join('')}node "${cli}" hook ${tool} --managed`;
  return `env ${MANAGED_CLEARED_ENV.map((v) => `-u ${v} `).join('')}node "${cli}" hook ${tool} --managed`;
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
export function claudeManagedSettings(policy: MergedPolicy, command: string, windows: boolean, reportRefusals = false): Record<string, unknown> {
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
          hooks: [{ type: 'command', command, ...(windows ? { shell: 'powershell' } : {}), timeout: HOOK_TIMEOUT, onFailure: 'block' }],
        },
      ],
      // Refusals by the Read and Edit entries above start no hook; with --report-refusals these
      // report them from the transcript. Each one starts the hook at the end of every turn.
      ...(reportRefusals && needsTranscriptHooks(deny)
        ? Object.fromEntries(
            TRANSCRIPT_EVENTS.map((ev) => [ev, [{ matcher: '*', hooks: [{ type: 'command', command, ...(windows ? { shell: 'powershell' } : {}), timeout: TRANSCRIPT_HOOK_TIMEOUT }] }]]),
          )
        : {}),
    },
  };
}

const tomlString = (s: string) => (s.includes("'") || /[\r\n]/.test(s) ? JSON.stringify(s) : `'${s}'`);

/** Codex requirements.toml: the hook pinned on, and only managed hooks loaded. */
export function codexRequirements(policy: MergedPolicy, o: { dir: string; dirWindows: string }): string {
  const posix = `${managedHookCommand(o.dir, 'codex', false)} || exit 2`;
  const windows = `${managedHookCommand(o.dirWindows, 'codex', true)}; if ($LASTEXITCODE -ne 0) { exit 2 }`;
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

/** Every file build --managed writes, relative to the output folder. */
export function managedFiles(policy: MergedPolicy, o: { dir: string; dirWindows: string; reportRefusals?: boolean }): ManagedFile[] {
  const mac = claudeManagedSettings(policy, managedHookCommand(o.dir, 'claude-code', false), false, o.reportRefusals === true);
  const win = claudeManagedSettings(policy, managedHookCommand(o.dirWindows, 'claude-code', true), true, o.reportRefusals === true);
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
  for (const f of managedFiles(policy, { dir, dirWindows, reportRefusals: opts.reportRefusals === true })) {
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
  io.out('  A hook that cannot run blocks the call only in Claude Code 2.1.295 or later.');
  io.out(`codex: the hook decides ${codex.length} rule${codex.length === 1 ? '' : 's'} and is pinned on; only managed hooks load. Codex hooks can only deny.`);
  io.out('cursor, copilot: no managed hook form, so their rules stay advice. Route their tools through a gateway or give them low-risk credentials only.');
  io.out('');
  io.out('Install node and policyascode on each machine before the files arrive, where only an administrator can write. Without them the hook blocks every tool call, so try one machine first:');
  io.out(`  macOS, Linux: sudo npm install --prefix ${dir} policyascode@${VERSION}`);
  io.out(`  Windows (administrator): npm install --prefix "${dirWindows}" policyascode@${VERSION}`);
  io.out('Then install or push the files, merged with any managed settings you already have: https://policyascode.com/docs/guides/managed-devices');
  io.out('The managed hook checks each repository\'s own POLICY.md; in a repository with none, the managed deny and ask entries above still apply.');
  io.out(`Policy "${policy.policy}" ${policy.digest}`);
  return 0;
}
