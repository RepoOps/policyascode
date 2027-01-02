import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectCommand } from '../src/commands/connect.js';
import { credentialsFile, storedKey } from '../src/connect/credentials.js';
import { approvalKey } from '../src/hook/approval.js';
import { cleanup, tempDir } from './helpers.js';

const BASE = 'https://api.promptcompute.ai';
const KEY = 'pc_live_signedin_0123456789';

function run(dir: string, home: string, callback: (redirect: string, state: string) => Promise<unknown>) {
  const lines: string[] = [];
  const calls: { url: string; auth: string | null; body: string }[] = [];
  const f = (async (u: string | URL, init?: RequestInit) => {
    const url = String(u);
    calls.push({ url, auth: new Headers(init?.headers).get('authorization'), body: String(init?.body ?? '') });
    const body = url.endsWith('/oauth/token') ? { access_token: KEY, key_id: 'key_1', org_id: 'org_01abc', env_id: 'env_1', env: 'production' } : { org_id: 'org_01abc', env: 'production' };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  let asked: URL | undefined;
  const code = connectCommand({
    cwd: dir, io: { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) }, env: {}, home, fetch: f, interactive: true,
    signIn: { waitMs: 10_000, open: (u) => { asked = new URL(u); void callback(asked.searchParams.get('redirect_uri')!, asked.searchParams.get('state')!); } },
  });
  return { code, lines, calls, asked: () => asked! };
}

const repo = (): string => {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), '# p\n');
  return dir;
};

describe('connect with no key', () => {
  it('signs in through the browser, keeps the key in the home folder and never prints it', async () => {
    const dir = repo();
    const home = tempDir();
    try {
      const r = run(dir, home, async (redirect, state) => {
        // an answer to another sign-in is ignored
        expect((await fetch(`${redirect}?code=other&state=wrong`)).status).toBe(404);
        await fetch(`${redirect}?code=the-code&state=${state}`);
      });
      expect(await r.code).toBe(0);
      expect(r.asked().origin).toBe('https://app.promptcompute.ai');
      expect(r.asked().searchParams.get('client_id')).toBe('promptcompute-cli');
      expect(r.asked().searchParams.get('code_challenge_method')).toBe('S256');
      expect(new URLSearchParams(r.calls[0]!.body).get('code')).toBe('the-code');
      expect(r.calls[1]).toMatchObject({ url: `${BASE}/v1/me`, auth: `Bearer ${KEY}` });
      expect(r.lines.join('\n')).not.toContain(KEY);
      expect(JSON.parse(readFileSync(credentialsFile(home), 'utf8'))).toMatchObject({ api_key: KEY, api_url: BASE, org_id: 'org_01abc' });
      expect(readFileSync(join(dir, '.policyascode', 'connection.json'), 'utf8')).not.toContain(KEY);
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });

  it('writes nothing when the sign-in is refused', async () => {
    const dir = repo();
    const home = tempDir();
    try {
      const r = run(dir, home, (redirect, state) => fetch(`${redirect}?error=access_denied&state=${state}`));
      expect(await r.code).toBe(1);
      expect(r.lines.join('\n')).toContain('refused in the browser');
      expect(r.calls).toEqual([]);
      expect(storedKey(home, BASE)).toBeUndefined();
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });
});

describe('the key a held call is filed with', () => {
  it('is the environment one, else the sign-in of the same host and organization', () => {
    const home = tempDir();
    try {
      mkdirSync(join(home, '.promptcompute'));
      writeFileSync(credentialsFile(home), JSON.stringify({ api_key: KEY, api_url: BASE, org_id: 'org_01abc' }));
      expect(approvalKey({ PROMPTCOMPUTE_API_KEY: 'pc_live_env' }, home, BASE, 'org_01abc')).toBe('pc_live_env');
      expect(approvalKey({}, home, BASE, 'org_01abc')).toBe(KEY);
      expect(approvalKey({}, home, BASE, 'org_other')).toBeUndefined();
      expect(approvalKey({}, home, 'https://elsewhere.example', 'org_01abc')).toBeUndefined();
    } finally {
      cleanup(home);
    }
  });
});
