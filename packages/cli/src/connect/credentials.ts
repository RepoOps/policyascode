/**
 * The key a sign-in left for this machine, ~/.promptcompute/credentials.json, as `promptcompute connect` writes it. Reading it is
 * apart from signing in (signin.ts), so the hooks that only read it hold no code that reaches the network.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const credentialsFile = (home: string): string => join(home, '.promptcompute', 'credentials.json');

export interface StoredKey {
  key: string;
  org: string;
  env: string;
}

/** The key kept by a sign-in, when it is for the host `base`. A key for another host is never sent to this one. */
export function storedKey(home: string | undefined, base: string): StoredKey | undefined {
  if (home === undefined) return undefined;
  try {
    const c = JSON.parse(readFileSync(credentialsFile(home), 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    if (typeof c.api_key !== 'string' || !c.api_key || typeof c.api_url !== 'string' || c.api_url.replace(/\/+$/, '') !== base) return undefined;
    return { key: c.api_key, org: typeof c.org_id === 'string' ? c.org_id : '', env: typeof c.env === 'string' ? c.env : '' };
  } catch {
    return undefined;
  }
}
