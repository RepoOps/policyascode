import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { userDir } from './settings.js';

/**
 * Registers `service tick` with the scheduler the operating system already has, for the current user only: Task Scheduler on Windows,
 * a launchd agent on macOS and a systemd user timer on Linux. No process stays running between ticks, and a restart keeps the entry.
 */

export interface Platform {
  platform?: NodeJS.Platform;
  home?: string;
  /** Runs the scheduler's own program. A test passes a fake, so nothing is registered. */
  exec?: (command: string, args: string[]) => { status: number | null; stderr: string };
  node?: string;
  cli?: string;
  path?: string;
}

export const TASK_NAME = 'policyascode-service';
export const LAUNCHD_LABEL = 'com.policyascode.service';

const realExec: NonNullable<Platform['exec']> = (command, args) => {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return { status: r.status, stderr: r.error ? r.error.message : (r.stderr ?? '') };
};

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quoted = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;

interface Entry {
  files: { path: string; content: string }[];
  install: [string, string[]][];
  uninstall: [string, string[]][];
}

export function entryFor(intervalMinutes: number, p: Platform = {}): Entry {
  const platform = p.platform ?? process.platform;
  const home = p.home ?? homedir();
  const node = p.node ?? process.execPath;
  const cli = p.cli ?? process.argv[1]!;
  const path = p.path ?? process.env.PATH ?? '';
  if (platform === 'win32') {
    const vbs = join(userDir(home), 'service.vbs');
    // wscript starts node with no window, which Task Scheduler alone cannot do
    const q = (s: string) => `""${s}""`;
    return {
      files: [{ path: vbs, content: `CreateObject("WScript.Shell").Run "${q(node)} ${q(cli)} service tick", 0, True\r\n` }],
      install: [['schtasks', ['/Create', '/F', '/SC', 'MINUTE', '/MO', String(intervalMinutes), '/TN', TASK_NAME, '/TR', `wscript.exe //B "${vbs}"`]]],
      uninstall: [['schtasks', ['/Delete', '/F', '/TN', TASK_NAME]]],
    };
  }
  if (platform === 'darwin') {
    const plist = join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LAUNCHD_LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(cli)}</string><string>service</string><string>tick</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
<key>StartInterval</key><integer>${intervalMinutes * 60}</integer>
<key>RunAtLoad</key><true/>
<key>Nice</key><integer>10</integer>
<key>LowPriorityIO</key><true/>
</dict></plist>
`;
    return { files: [{ path: plist, content }], install: [['launchctl', ['load', '-w', plist]]], uninstall: [['launchctl', ['unload', '-w', plist]]] };
  }
  const dir = join(home, '.config', 'systemd', 'user');
  const service = join(dir, 'policyascode.service');
  const timer = join(dir, 'policyascode.timer');
  return {
    files: [
      { path: service, content: `[Unit]\nDescription=policyascode background service\n\n[Service]\nType=oneshot\nNice=10\nEnvironment=${quoted(`PATH=${path}`)}\nExecStart=${quoted(node)} ${quoted(cli)} service tick\nKillMode=process\n` },
      { path: timer, content: `[Unit]\nDescription=policyascode background service timer\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=${intervalMinutes}min\n\n[Install]\nWantedBy=timers.target\n` },
    ],
    install: [['systemctl', ['--user', 'daemon-reload']], ['systemctl', ['--user', 'enable', '--now', 'policyascode.timer']]],
    uninstall: [['systemctl', ['--user', 'disable', '--now', 'policyascode.timer']]],
  };
}

/** Why this copy cannot be scheduled, or null. */
export const unschedulable = (cli: string): string | null =>
  /[\\/]_npx[\\/]/.test(cli)
    ? 'this copy of policyascode is in the npx cache, which npm clears. Install it first: npm install --save-dev policyascode (or npm install -g policyascode)'
    : null;

/** Writes the entry and registers it. Returns the problem, or null. */
export function install(intervalMinutes: number, p: Platform = {}): string | null {
  const why = unschedulable(p.cli ?? process.argv[1]!);
  if (why) return why;
  const e = entryFor(intervalMinutes, p);
  const exec = p.exec ?? realExec;
  for (const f of e.files) {
    mkdirSync(join(f.path, '..'), { recursive: true });
    writeFileSync(f.path, f.content);
  }
  for (const [command, args] of e.install) {
    const r = exec(command, args);
    if (r.status !== 0) {
      uninstall(p);
      return `${command} failed: ${r.stderr.trim().split('\n')[0] ?? `exit ${r.status}`}`;
    }
  }
  return null;
}

export function uninstall(p: Platform = {}): string | null {
  const e = entryFor(5, p);
  const exec = p.exec ?? realExec;
  const failed: string[] = [];
  for (const [command, args] of e.uninstall) {
    const r = exec(command, args);
    if (r.status !== 0) failed.push(`${command} ${args.join(' ')}: ${r.stderr.trim().split('\n')[0] ?? ''}`);
  }
  for (const f of e.files) if (existsSync(f.path)) rmSync(f.path, { force: true });
  return failed.length ? failed.join('; ') : null;
}
