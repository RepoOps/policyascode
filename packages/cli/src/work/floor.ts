import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseClaudeOutput, type TokenCounts } from './record.js';

// The fixed floor: the tokens a session uses before its task starts. A headless assistant loads its instructions, its skills and its tool
// servers first, so even a one word prompt costs tens of thousands of input tokens. The floor is measured by running a one word prompt
// for each worker setup, and stored next to the setup it was measured on, so the cost of a session is known before work starts.
// The probe run is injected: tests use a fake, and the command runs the real assistant only when asked.

export const FLOOR_SCHEMA = 'policyascode-floor/v1';
export const FLOOR_PATH = join('openspec', 'factory', 'floor.json');
export const PROBE_PROMPT = 'ok';
/** Files in the working folder that change what a session loads first. Their contents are part of the setup. */
export const SETUP_FILES = ['CLAUDE.md', 'AGENTS.md', '.mcp.json', join('.claude', 'settings.json'), join('.claude', 'settings.local.json')];

export interface WorkerSetup {
  /** The program that runs the assistant. */
  command: string;
  permissionMode: string;
  /** The instruction and settings files present, with a hash of each, so a change to one is a different setup. */
  files: { path: string; sha256: string }[];
  /** Flags added to the command that trim the floor (the lean flags). Left out for the assistant's own setup. */
  args?: string[];
}

/** The setup of a worker in `dir`: its command and mode, and the files that decide what it loads. */
export function describeSetup(dir: string, command: string, permissionMode: string, args: readonly string[] = []): WorkerSetup {
  const files = SETUP_FILES.filter((f) => existsSync(join(dir, f))).map((f) => ({ path: f.replace(/\\/g, '/'), sha256: createHash('sha256').update(readFileSync(join(dir, f))).digest('hex') }));
  return { command, permissionMode, files, ...(args.length ? { args: [...args] } : {}) };
}

/** A short stable id of a setup. Two setups with the same command, mode and file contents have the same id. */
export function setupId(s: WorkerSetup): string {
  return createHash('sha256').update(JSON.stringify({ c: s.command, m: s.permissionMode, f: [...s.files].sort((a, b) => a.path.localeCompare(b.path)), ...(s.args?.length ? { a: s.args } : {}) })).digest('hex').slice(0, 12);
}

export interface ProbeResult {
  code: number | null;
  /** What the assistant printed. */
  output: string;
}
/** Runs the one word prompt on a model (null for the assistant's default) and returns what it printed. */
export type ProbeRun = (a: { model: string | null; prompt: string }) => Promise<ProbeResult>;

export interface ModelFloor {
  /** The model asked for, null for the default. */
  asked: string | null;
  /** The model the output says did the work. */
  model: string | null;
  ok: boolean;
  tokens: TokenCounts | null;
  /** Input side tokens before any work: new, read from the cache and written to the cache. null when the run gave no usage. */
  floorTokens: number | null;
  /** Dollars as the assistant reported them for the probe. null when it reported none. */
  costUsd: number | null;
  error?: string;
}

export interface FloorEntry {
  setupId: string;
  setup: WorkerSetup;
  measuredAt: string;
  /** The word the probe sent. */
  prompt: string;
  models: ModelFloor[];
}

export interface FloorFile {
  schema: typeof FLOOR_SCHEMA;
  /** One entry for each setup measured, by setup id. */
  setups: Record<string, FloorEntry>;
}

export const sumFloor = (t: TokenCounts): number => t.new + t.cached + t.cacheWritten;

/** Runs the probe once for each model and returns the entry. A probe that fails or reports no usage is recorded as not ok, never as zero. */
export async function measureFloor(setup: WorkerSetup, models: readonly (string | null)[], run: ProbeRun, nowMs: number): Promise<FloorEntry> {
  const out: ModelFloor[] = [];
  for (const asked of models.length ? models : [null]) {
    let res: ProbeResult;
    try {
      res = await run({ model: asked, prompt: PROBE_PROMPT });
    } catch (e) {
      out.push({ asked, model: null, ok: false, tokens: null, floorTokens: null, costUsd: null, error: (e as Error).message.slice(0, 160) });
      continue;
    }
    const u = parseClaudeOutput(res.output);
    if (res.code !== 0 || !u.tokens) {
      out.push({ asked, model: u.model, ok: false, tokens: u.tokens, floorTokens: null, costUsd: u.costUsd, error: res.code !== 0 ? `the probe exited with ${res.code}` : 'the probe output had no usage' });
      continue;
    }
    out.push({ asked, model: u.model, ok: true, tokens: u.tokens, floorTokens: sumFloor(u.tokens), costUsd: u.costUsd });
  }
  return { setupId: setupId(setup), setup, measuredAt: new Date(nowMs).toISOString(), prompt: PROBE_PROMPT, models: out };
}

export function readFloor(root: string): FloorFile {
  const path = join(root, FLOOR_PATH);
  const empty: FloorFile = { schema: FLOOR_SCHEMA, setups: {} };
  if (!existsSync(path)) return empty;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<FloorFile>;
    return v && v.schema === FLOOR_SCHEMA && v.setups && typeof v.setups === 'object' ? { schema: FLOOR_SCHEMA, setups: v.setups } : empty;
  } catch {
    return empty;
  }
}

/** Stores an entry under its setup id. A model measured again replaces its older figure; models measured before and not now are kept. */
export function storeFloor(root: string, entry: FloorEntry): FloorFile {
  const file = readFloor(root);
  const before = file.setups[entry.setupId];
  const kept = (before?.models ?? []).filter((m) => m.ok && !entry.models.some((n) => n.asked === m.asked && n.ok));
  const merged: FloorEntry = { ...entry, models: [...kept, ...entry.models].sort((a, b) => String(a.asked).localeCompare(String(b.asked))) };
  file.setups[entry.setupId] = merged;
  const path = join(root, FLOOR_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  return file;
}
