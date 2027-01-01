import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** What a person turned on for this machine. One file in the user folder, so there is one copy of the service per machine. */
export interface ServiceSettings {
  /** The background service is installed. */
  on: boolean;
  intervalMinutes: number;
  /** Ask the registry once a day whether a newer version is published. */
  updates: boolean;
  /** The repos the service keeps current, and whether it may start workers in each. */
  repos: { path: string; workers: boolean }[];
}

export const SERVICE_SCHEMA = 'policyascode-service/v1';
export const DEFAULT_INTERVAL = 5;

export const userDir = (home: string = homedir()): string => join(home, '.policyascode');
export const settingsPath = (home?: string): string => join(userDir(home), 'service.json');

const none = (): ServiceSettings => ({ on: false, intervalMinutes: DEFAULT_INTERVAL, updates: false, repos: [] });

export function readService(home?: string): ServiceSettings {
  try {
    const v = JSON.parse(readFileSync(settingsPath(home), 'utf8')) as Partial<ServiceSettings> & { schema?: unknown };
    if (v.schema !== SERVICE_SCHEMA) return none();
    return {
      on: v.on === true,
      intervalMinutes: Number.isInteger(v.intervalMinutes) && v.intervalMinutes! >= 1 && v.intervalMinutes! <= 60 ? v.intervalMinutes! : DEFAULT_INTERVAL,
      updates: v.updates === true,
      repos: Array.isArray(v.repos) ? v.repos.filter((r) => r && typeof r.path === 'string').map((r) => ({ path: r.path, workers: r.workers === true })) : [],
    };
  } catch {
    return none();
  }
}

/** Writes the file when it changed. */
export function writeService(s: ServiceSettings, home?: string): boolean {
  const path = settingsPath(home);
  const text = `${JSON.stringify({ schema: SERVICE_SCHEMA, ...s }, null, 2)}\n`;
  try {
    if (readFileSync(path, 'utf8') === text) return false;
  } catch {
    /* not there yet */
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

export const sameRepo = (a: string, b: string): boolean =>
  process.platform === 'linux' ? resolve(a) === resolve(b) : resolve(a).toLowerCase() === resolve(b).toLowerCase();
