import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compareVersions, checkForUpdate, type UpdateCheckOptions } from './index.js';
import { readService, userDir } from '../service/settings.js';

/**
 * Says that a newer version is published, and installs nothing (PromptReports wp-201 42.11). It asks the registry at most once a day,
 * and only when a person turned the check on; with the switch off it makes no request and reads no cache.
 */

const DAY = 24 * 60 * 60_000;
const cachePath = (home?: string): string => join(userDir(home), 'update-notice.json');

export interface Notice {
  checkedAt: number;
  latest: string | null;
  /** What changed, in one line. */
  changed: string;
}

function read(home?: string): Notice | null {
  try {
    const v = JSON.parse(readFileSync(cachePath(home), 'utf8')) as Notice;
    return typeof v.checkedAt === 'number' ? v : null;
  } catch {
    return null;
  }
}

export interface NoticeOptions {
  home?: string | undefined;
  installed: string;
  now?: number;
  fetch?: UpdateCheckOptions['fetch'];
  registry?: string | undefined;
}

/** Asks the registry when the switch is on and the last answer is a day old. */
export async function refreshNotice(o: NoticeOptions): Promise<void> {
  if (!readService(o.home).updates) return;
  const now = o.now ?? Date.now();
  const have = read(o.home);
  if (have && now - have.checkedAt < DAY && have.checkedAt <= now) return;
  const r = await checkForUpdate({ installed: o.installed, timeoutMs: 3000, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.registry ? { registry: o.registry } : {}) });
  const first = r.status === 'newer' ? (r.changelog[0]?.text.split('\n').find((l) => l.startsWith('- '))?.slice(2) ?? '') : '';
  const next: Notice = { checkedAt: now, latest: r.status === 'newer' ? r.latest : null, changed: first.length > 160 ? `${first.slice(0, 157)}...` : first };
  const path = cachePath(o.home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next)}\n`);
}

/** The one line to show, or null: the switch is on and a newer version than this one was seen. */
export function noticeLine(installed: string, home?: string): string | null {
  if (!readService(home).updates) return null;
  const n = read(home);
  if (!n?.latest || compareVersions(n.latest, installed) <= 0) return null;
  return `policyascode ${n.latest} is published; you have ${installed}. ${n.changed ? `New: ${n.changed} ` : ''}See it with: policyascode update --check`;
}
