import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The process table of this machine (PromptReports wp-201 42.1). One cheap read, per system:
 *   Windows  one PowerShell call to Win32_Process (wmic is gone from current Windows)
 *   Linux    files under /proc, with no process started
 *   macOS    one `ps` call
 * Every caller takes a `ProcessList`, so a test hands in a fixture and never reads, pauses or stops a real process.
 */

export interface Proc {
  pid: number;
  ppid: number;
  /** The whole command line, or the program name when the system will not give it. */
  command: string;
  memoryMb: number;
  /** CPU time used since the process started, in milliseconds. */
  cpuMs: number;
  /** Milliseconds since 1970, or null when the system does not say. */
  startedMs: number | null;
}

/** The table now, or null when it could not be read. */
export type ProcessList = () => Proc[] | null;

export interface SampledProc extends Proc {
  /** Share of all cores, 0 to 100, between two reads. null when there was one read only. */
  cpuPercent: number | null;
}

/** Puts a CPU share on each process of `now` from the time it used since `before`. A process that is new, or whose pid was reused, is null. Pure. */
export function withCpu(before: readonly Proc[], now: readonly Proc[], elapsedMs: number, cores: number): SampledProc[] {
  const old = new Map(before.map((p) => [p.pid, p] as const));
  const room = Math.max(1, elapsedMs) * Math.max(1, cores);
  return now.map((p) => {
    const o = old.get(p.pid);
    const used = o && o.startedMs === p.startedMs ? p.cpuMs - o.cpuMs : null;
    return { ...p, cpuPercent: used === null || used < 0 ? null : Math.min(100, Math.round((used / room) * 1000) / 10) };
  });
}

/**
 * The same for this machine. On Windows one PowerShell does it all, because starting it is most of the cost: the CPU times are read
 * twice with `Get-Process`, which is quick, and the whole table (parents and command lines) once.
 */
export async function sampleMachine(o: { cores: number; gapMs?: number }): Promise<SampledProc[] | null> {
  const gap = o.gapMs ?? 1000;
  if (process.platform !== 'win32') return sampleProcesses(listProcesses, { cores: o.cores, gapMs: gap, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  const cpu = `Get-Process | ForEach-Object { if ($_.TotalProcessorTime) { 'c|{0}|{1}' -f $_.Id, [long]$_.TotalProcessorTime.TotalMilliseconds } }`;
  const text = runPowerShell(`${WINDOWS_SETUP}\n$ErrorActionPreference = 'SilentlyContinue'\n${cpu}\n$clock = [Diagnostics.Stopwatch]::StartNew()\nStart-Sleep -Milliseconds ${gap}\n'---' + $clock.ElapsedMilliseconds\n${cpu}\n$ErrorActionPreference = 'Stop'\n${WINDOWS_READ}`);
  return text === null ? null : parseWindowsSample(text, o.cores);
}

/** The table, with each process's share from the two "c|pid|ms" reads around the "---<ms between them>" line. Pure. */
export function parseWindowsSample(text: string, cores: number): SampledProc[] | null {
  const m = /^---(\d+)\r?$/m.exec(text);
  if (!m) return null;
  const times = (part: string) => new Map([...part.matchAll(/^c\|(\d+)\|(\d+)\r?$/gm)].map((x) => [Number(x[1]), Number(x[2])] as const));
  const before = times(text.slice(0, m.index));
  const after = times(text.slice(m.index + m[0].length));
  const rows = parseWindows(text);
  const room = Math.max(1, Number(m[1])) * Math.max(1, cores);
  return rows.length
    ? rows.map((p) => {
        const a = before.get(p.pid);
        const b = after.get(p.pid);
        return { ...p, cpuPercent: a === undefined || b === undefined || b < a ? null : Math.min(100, Math.round(((b - a) / room) * 1000) / 10) };
      })
    : null;
}

/** Two reads `gapMs` apart, so each process has a CPU share. null when the table cannot be read. */
export async function sampleProcesses(list: ProcessList, o: { cores: number; gapMs?: number; now: () => number; sleep: (ms: number) => Promise<void> }): Promise<SampledProc[] | null> {
  const first = list();
  if (!first) return null;
  const t0 = o.now();
  await o.sleep(o.gapMs ?? 1000);
  const second = list();
  if (!second) return null;
  return withCpu(first, second, o.now() - t0, o.cores);
}

// ---- Windows ----

const WINDOWS_SETUP = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`;
const WINDOWS_READ = `
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,CreationDate,KernelModeTime,UserModeTime | ForEach-Object {
  $at = 0; if ($_.CreationDate) { $at = [DateTimeOffset]::new($_.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() }
  $line = $_.CommandLine; if (-not $line) { $line = $_.Name }
  '{0}|{1}|{2}|{3}|{4}|{5}' -f $_.ProcessId, $_.ParentProcessId, $_.WorkingSetSize, ($_.KernelModeTime + $_.UserModeTime), $at, ($line -replace '[\\r\\n]', ' ')
}`;

function runPowerShell(script: string): string | null {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

/** The lines the Windows script prints: pid|ppid|working set bytes|CPU in 100 ns units|start ms|command line. Pure. */
export function parseWindows(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split('\n')) {
    const m = /^(\d+)\|(\d+)\|(\d+)\|(\d+)\|(\d+)\|(.*?)\r?$/.exec(line);
    if (!m) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), memoryMb: Math.round(Number(m[3]) / 1048576), cpuMs: Math.round(Number(m[4]) / 10_000), startedMs: Number(m[5]) || null, command: m[6] ?? '' });
  }
  return out;
}

const listWindows: ProcessList = () => {
  const text = runPowerShell(`${WINDOWS_SETUP}\n${WINDOWS_READ}`);
  const rows = text === null ? [] : parseWindows(text);
  return rows.length ? rows : null;
};

// ---- macOS and other systems with ps ----

/** "[[dd-]hh:]mm:ss[.cc]" as milliseconds. Pure. */
export function clockMs(s: string): number {
  const [days, rest] = s.includes('-') ? [Number(s.split('-')[0]), s.split('-')[1]!] : [0, s];
  const seconds = rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return Math.round((days * 86_400 + seconds) * 1000);
}

/** The lines of `ps -axww -o pid=,ppid=,rss=,time=,etime=,command=`. Pure. */
export function parsePs(text: string, now: number): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+([\d:-]+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    // etime counts whole seconds, so the start is rounded to the second and stays the same from one read to the next
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), memoryMb: Math.round(Number(m[3]) / 1024), cpuMs: clockMs(m[4]!), startedMs: Math.round((now - clockMs(m[5]!)) / 5000) * 5000, command: m[6]! });
  }
  return out;
}

const listPs: ProcessList = () => {
  const r = spawnSync('ps', ['-axww', '-o', 'pid=,ppid=,rss=,time=,etime=,command='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const rows = parsePs(r.stdout, Date.now());
  return rows.length ? rows : null;
};

// ---- Linux ----

/** One /proc/<pid>/stat line. Ticks are 1/100 of a second, which Linux reports to programs whatever the kernel's own clock. Pure. */
export function parseStat(stat: string, bootMs: number): Omit<Proc, 'command' | 'memoryMb'> | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const pid = Number(stat.slice(0, stat.indexOf(' ')));
  const f = stat.slice(close + 2).split(' ');
  if (!Number.isInteger(pid) || f.length < 20) return null;
  return { pid, ppid: Number(f[1]), cpuMs: (Number(f[11]) + Number(f[12])) * 10, startedMs: bootMs ? bootMs + Number(f[19]) * 10 : null };
}

const listProc: ProcessList = () => {
  try {
    const bootMs = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1] ?? 0) * 1000;
    const out: Proc[] = [];
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const base = parseStat(readFileSync(`/proc/${name}/stat`, 'utf8'), bootMs);
        if (!base) continue;
        const rss = Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${name}/status`, 'utf8'))?.[1] ?? 0);
        const command = readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ');
        if (command) out.push({ ...base, command, memoryMb: Math.round(rss / 1024) });
      } catch {
        /* the process ended while we read it */
      }
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
};

export const listProcesses: ProcessList = () => (process.platform === 'win32' ? listWindows() : process.platform === 'linux' ? listProc() : listPs());

// ---- what Claude Code says about its own sessions ----

/** What Claude Code writes about a running session in ~/.claude/sessions/<pid>.json. It is not a documented format, so every field may be missing. */
export interface SessionFile {
  pid: number;
  sessionId: string;
  cwd: string;
  /** "interactive" for a session a person types in. */
  kind: string;
}

export function readSessionFiles(dir: string = join(homedir(), '.claude', 'sessions')): SessionFile[] {
  const out: SessionFile[] = [];
  try {
    for (const f of readdirSync(dir)) {
      if (!/^\d+\.json$/.test(f)) continue;
      try {
        const v = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
        if (typeof v.pid !== 'number' || typeof v.sessionId !== 'string') continue;
        out.push({ pid: v.pid, sessionId: v.sessionId, cwd: typeof v.cwd === 'string' ? v.cwd : '', kind: typeof v.kind === 'string' ? v.kind : '' });
      } catch {
        /* a file being written */
      }
    }
  } catch {
    /* no folder: Claude Code is not used here, or does not write it */
  }
  return out;
}

/** The working folder of a process where the system gives it for free (Linux). */
export function cwdOf(pid: number): string | null {
  if (process.platform !== 'linux') return null;
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}
