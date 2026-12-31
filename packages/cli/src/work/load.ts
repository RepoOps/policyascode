import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { HARD_LIMITS } from './limits.js';

/**
 * Machine load and the marks that hold new work (PromptReports wp-201 42.2 and 42.3). Three readings: CPU, free memory and the time a
 * small command takes to start. Above a high mark nothing new starts; new starts resume below the low mark; between the two the last
 * answer stands. A reading that cannot be taken holds new starts too, and never pauses anything. The reading, the clock and the log are
 * handed in, so a test sets any load it wants.
 */

export interface LoadMarks {
  cpuHigh: number;
  cpuLow: number;
  /** Nothing new starts with less memory free than this. */
  minFreeMb: number;
  startMsHigh: number;
  startMsLow: number;
  /** Seconds the high mark holds before the first worker is paused. */
  pauseAfterSeconds: number;
  /** Seconds below the low mark before a paused worker is resumed. */
  resumeAfterSeconds: number;
}

export const LOAD_DEFAULTS: Readonly<LoadMarks> = Object.freeze({ cpuHigh: 85, cpuLow: 65, minFreeMb: 2048, startMsHigh: 3000, startMsLow: 1500, pauseAfterSeconds: 120, resumeAfterSeconds: 120 });

/** The `work.load` field in POLICY.md for each mark. */
export const LOAD_FIELDS: Readonly<Record<keyof LoadMarks, string>> = Object.freeze({
  cpuHigh: 'cpu_high', cpuLow: 'cpu_low', minFreeMb: 'min_free_mb', startMsHigh: 'start_ms_high', startMsLow: 'start_ms_low', pauseAfterSeconds: 'pause_after_seconds', resumeAfterSeconds: 'resume_after_seconds',
});

const KEYS = Object.keys(LOAD_FIELDS) as (keyof LoadMarks)[];
const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Problems with `work.load`, as "path: what is wrong". */
export function checkLoad(v: unknown, path = 'work.load'): string[] {
  if (!isMap(v)) return [`${path} must be a map`];
  const out: string[] = [];
  const allowed = KEYS.map((k) => LOAD_FIELDS[k]);
  for (const k of Object.keys(v)) if (!allowed.includes(k)) out.push(`${path}.${k} is not a field; allowed: ${allowed.join(', ')}`);
  for (const k of KEYS) {
    const x = v[LOAD_FIELDS[k]];
    const { min, max } = HARD_LIMITS.load[k];
    if (x === undefined) continue;
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) out.push(`${path}.${LOAD_FIELDS[k]} must be a whole number from ${min} to ${max}, the range the package allows`);
  }
  const m = marksOf(v);
  if (m.cpuLow >= m.cpuHigh) out.push(`${path}.cpu_low (${m.cpuLow}) must be below cpu_high (${m.cpuHigh})`);
  if (m.startMsLow >= m.startMsHigh) out.push(`${path}.start_ms_low (${m.startMsLow}) must be below start_ms_high (${m.startMsHigh})`);
  return out;
}

function marksOf(v: unknown): LoadMarks {
  const out: LoadMarks = { ...LOAD_DEFAULTS };
  if (!isMap(v)) return out;
  for (const k of KEYS) {
    const x = v[LOAD_FIELDS[k]];
    if (typeof x === 'number' && Number.isInteger(x)) out[k] = Math.min(HARD_LIMITS.load[k].max, Math.max(HARD_LIMITS.load[k].min, x));
  }
  return out;
}

/** The marks of a parsed front matter: the `work.load` map over the defaults, each held inside the package's range. */
export function readMarks(frontMatter: Record<string, unknown>): LoadMarks & { fromFile: (keyof LoadMarks)[] } {
  const work = isMap(frontMatter.work) ? frontMatter.work : {};
  const v = isMap(work.load) ? work.load : {};
  const m = marksOf(v);
  if (m.cpuLow >= m.cpuHigh) m.cpuLow = m.cpuHigh - 10;
  if (m.startMsLow >= m.startMsHigh) m.startMsLow = Math.floor(m.startMsHigh / 2);
  return { ...m, fromFile: KEYS.filter((k) => v[LOAD_FIELDS[k]] !== undefined) };
}

export interface LoadReading {
  cpuPercent: number;
  memoryFreeMb: number;
  memoryTotalMb: number;
  /** Milliseconds a small command took to start and end, or null when it could not be started. */
  startMs: number | null;
}

export type LoadProbe = () => Promise<LoadReading | null>;

export interface LoadState {
  /** True while nothing new may start. */
  holding: boolean;
  /** Why it holds, in plain words. */
  why: string | null;
  /** Since when a high mark has been passed without a break. */
  highSince: number | null;
  /** Since when every reading has been below the low marks. */
  calmSince: number | null;
  at: number;
}

const over = (r: LoadReading, m: LoadMarks): string[] => [
  ...(r.cpuPercent >= m.cpuHigh ? [`CPU is ${Math.round(r.cpuPercent)}%, at or over the high mark of ${m.cpuHigh}%`] : []),
  ...(r.memoryFreeMb < m.minFreeMb ? [`${r.memoryFreeMb} MB of memory is free, under the least of ${m.minFreeMb} MB`] : []),
  ...(r.startMs !== null && r.startMs >= m.startMsHigh ? [`a small command took ${r.startMs} ms to start, at or over ${m.startMsHigh} ms`] : []),
];

const underLow = (r: LoadReading, m: LoadMarks): boolean => r.cpuPercent < m.cpuLow && r.memoryFreeMb >= Math.round(m.minFreeMb * 1.25) && (r.startMs === null || r.startMs < m.startMsLow);

/** The state after a reading. Pure. */
export function judge(prev: LoadState | null, r: LoadReading | null, marks: LoadMarks, now: number): LoadState {
  if (!r) return { holding: true, why: 'the load of this machine could not be read, so nothing new starts until it can', highSince: null, calmSince: null, at: now };
  const high = over(r, marks);
  if (high.length) return { holding: true, why: high.join('; '), highSince: prev?.highSince ?? now, calmSince: null, at: now };
  if (underLow(r, marks)) return { holding: false, why: null, highSince: null, calmSince: prev?.calmSince ?? now, at: now };
  const holding = prev?.holding ?? false;
  return { holding, why: holding ? `the load is under the high mark and not yet under the low mark (CPU ${Math.round(r.cpuPercent)}%, low mark ${marks.cpuLow}%)` : null, highSince: null, calmSince: null, at: now };
}

/** The high mark has held long enough to pause a worker. Pure. */
export const shouldShed = (s: LoadState, m: LoadMarks, now: number): boolean => s.highSince !== null && now - s.highSince >= m.pauseAfterSeconds * 1000;
/** The machine has been calm long enough to resume a paused worker. Pure. */
export const mayResume = (s: LoadState, m: LoadMarks, now: number): boolean => !s.holding && s.calmSince !== null && now - s.calmSince >= m.resumeAfterSeconds * 1000;

// ---- the record: what was held, paused and resumed, and why ----

export const LOAD_SCHEMA = 'policyascode-factory-load/v1';
export const LOAD_PATH = join('openspec', 'factory', 'load.jsonl');
/** A reading is written at most this often when nothing changed, so a day of load can be drawn by the quarter hour. */
export const SAMPLE_MS = 15 * 60_000;

export type LoadEventKind = 'sample' | 'hold' | 'start-again' | 'pause' | 'resume';

export interface LoadEvent {
  schema: typeof LOAD_SCHEMA;
  at: string;
  event: LoadEventKind;
  why: string;
  cpuPercent: number | null;
  memoryFreeMb: number | null;
  startMs: number | null;
  /** The task of the worker paused or resumed. */
  worker?: string;
  /** For a pause: how the work was kept. */
  workKept?: string;
}

export function loadEvent(event: LoadEventKind, why: string, r: LoadReading | null, now: number, extra: { worker?: string; workKept?: string } = {}): LoadEvent {
  return { schema: LOAD_SCHEMA, at: new Date(now).toISOString(), event, why, cpuPercent: r ? Math.round(r.cpuPercent) : null, memoryFreeMb: r?.memoryFreeMb ?? null, startMs: r?.startMs ?? null, ...extra };
}

/** Best effort: a record that cannot be written never stops the work. */
export function appendLoadEvent(file: string, e: LoadEvent): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(e)}\n`);
  } catch {
    /* the record is best effort */
  }
}

export function readLoadLog(file: string): LoadEvent[] {
  try {
    return readFileSync(file, 'utf8').split('\n').flatMap((l) => {
      try {
        const v = JSON.parse(l) as LoadEvent;
        return v && v.schema === LOAD_SCHEMA && typeof v.at === 'string' ? [v] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

/** A state older than this says nothing about the machine now. */
const STATE_MAX_AGE_MS = 10 * 60_000;

export function readLoadState(file: string, now: number): LoadState | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as LoadState;
    return typeof v.holding === 'boolean' && typeof v.at === 'number' && now - v.at < STATE_MAX_AGE_MS ? v : null;
  } catch {
    return null;
  }
}

export interface LoadCheck {
  state: LoadState;
  reading: LoadReading | null;
}

export interface LoadGate {
  marks: LoadMarks;
  /** Takes a reading, moves the state, and writes what changed to the record. */
  check(): Promise<LoadCheck>;
  /** Writes a line about a worker to the record. */
  note(event: 'pause' | 'resume', why: string, worker: string, workKept?: string): void;
}

export interface GateOptions {
  probe: LoadProbe;
  marks: LoadMarks;
  now: () => number;
  /** The load record. Left out, nothing is written. */
  logFile?: string;
  /** Where the state is kept between runs, so the low mark holds across them. */
  stateFile?: string;
}

export function loadGate(o: GateOptions): LoadGate {
  let state: LoadState | null = o.stateFile ? readLoadState(o.stateFile, o.now()) : null;
  let last: LoadReading | null = null;
  let sampled = 0;
  const write = (e: LoadEvent) => {
    if (o.logFile) appendLoadEvent(o.logFile, e);
  };
  return {
    marks: o.marks,
    async check() {
      let reading: LoadReading | null = null;
      try {
        reading = await o.probe();
      } catch {
        reading = null;
      }
      const now = o.now();
      const was = state?.holding ?? false;
      state = judge(state, reading, o.marks, now);
      last = reading;
      if (state.holding && !was) write(loadEvent('hold', state.why!, reading, now));
      else if (!state.holding && was) write(loadEvent('start-again', 'the load is under the low mark', reading, now));
      if (reading && now - sampled >= SAMPLE_MS) {
        sampled = now;
        write(loadEvent('sample', '', reading, now));
      }
      if (o.stateFile) {
        try {
          mkdirSync(dirname(o.stateFile), { recursive: true });
          writeFileSync(o.stateFile, `${JSON.stringify(state)}\n`);
        } catch {
          /* the state is a convenience */
        }
      }
      return { state, reading };
    },
    note(event, why, worker, workKept) {
      write(loadEvent(event, why, last, o.now(), { worker, ...(workKept ? { workKept } : {}) }));
    },
  };
}

// ---- the real readings ----

const times = () => cpus().reduce((a, c) => ({ busy: a.busy + c.times.user + c.times.nice + c.times.sys + c.times.irq, idle: a.idle + c.times.idle }), { busy: 0, idle: 0 });

/** Memory a new program can use. On Linux and macOS "free" alone leaves out memory the system gives back on demand. */
export function availableMb(platform: NodeJS.Platform = process.platform): number {
  try {
    if (platform === 'linux') {
      const kb = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1];
      if (kb) return Math.round(Number(kb) / 1024);
    }
    if (platform === 'darwin') {
      const r = spawnSync('vm_stat', [], { encoding: 'utf8', timeout: 5_000 });
      if (r.status === 0) return parseVmStat(r.stdout);
    }
  } catch {
    /* fall through to what Node says */
  }
  return Math.round(freemem() / 1048576);
}

/** Free, inactive, speculative and purgeable pages of `vm_stat`, in MB. Pure. */
export function parseVmStat(text: string): number {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 4096);
  const pages = ['free', 'inactive', 'speculative', 'purgeable'].reduce((n, k) => n + Number(new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0), 0);
  return Math.round((pages * size) / 1048576);
}

/** One reading of this machine: CPU over half a second, memory, and the start of an empty Node program. */
export const probeLoad: LoadProbe = async () => {
  const a = times();
  await new Promise((r) => setTimeout(r, 500));
  const b = times();
  const busy = b.busy - a.busy;
  const all = busy + (b.idle - a.idle);
  if (all <= 0) return null;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['-e', '0'], { stdio: 'ignore', windowsHide: true, timeout: 30_000 });
  return { cpuPercent: Math.round((busy / all) * 1000) / 10, memoryFreeMb: availableMb(), memoryTotalMb: Math.round(totalmem() / 1048576), startMs: r.status === 0 || r.error?.message.includes('ETIMEDOUT') ? Date.now() - t0 : null };
};
