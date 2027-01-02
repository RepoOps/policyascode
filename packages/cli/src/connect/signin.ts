/**
 * The sign-in `connect` uses when no key is given (PromptReports wp-201 44.67): the browser sign-in
 * of the family at PromptCompute, OAuth with PKCE and a loopback callback on this machine, as
 * `promptcompute connect` does it. The person picks the organization there and nothing is pasted.
 * What comes back is a key for this machine, kept where `promptcompute` keeps it,
 * ~/.promptcompute/credentials.json, readable only by this user, so one sign-in serves both
 * programs and `promptcompute disconnect` revokes it. It is never printed and never written in the
 * repository.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { openInBrowser } from '../shared/open.js';
import { ConnectError } from './promptcompute.js';
import { noRedirects } from './safe.js';

export const SIGNIN_APP_URL = 'https://app.promptcompute.ai';
/** The public client and scope the sign-in of PromptCompute knows for a command line. No secret. */
const CLIENT_ID = 'promptcompute-cli';
const SCOPE = 'connect:cli';
const WAIT_MS = 10 * 60_000;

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

export interface SignInOptions {
  home: string;
  /** The API host the key will be used with. */
  base: string;
  out: (line: string) => void;
  app?: string;
  fetch?: typeof fetch;
  open?: (url: string) => void;
  waitMs?: number;
}

/** Signs the person in through the browser, keeps the key and returns it. Throws ConnectError with a sentence to act on. */
export async function signInForKey(o: SignInOptions): Promise<StoredKey> {
  const file = credentialsFile(o.home);
  if (existsSync(file)) throw new ConnectError(`${file} holds a sign-in that cannot be used with ${o.base}. Run "promptcompute disconnect", then run this again.`);
  const app = o.app ?? SIGNIN_APP_URL;
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  let answer: (v: URLSearchParams) => void = () => undefined;
  const callback = new Promise<URLSearchParams>((ok) => { answer = ok; });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    // only the answer to this sign-in counts; anything else is ignored
    if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' }).end('Done. You can close this tab and go back to the terminal.');
    answer(url.searchParams);
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    const url = `${app}/oauth/authorize?${new URLSearchParams({
      client_id: CLIENT_ID, response_type: 'code', redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256', state, scope: SCOPE, resource: 'https://api.promptcompute.ai', external_ref: hostname(),
    }).toString()}`;
    o.out('Opening your browser to sign in. If it does not open, visit:');
    o.out(`  ${url}`);
    (o.open ?? ((u) => { openInBrowser(u); }))(url);
    const timeout = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new ConnectError('no sign-in within 10 minutes. Nothing was written.')), o.waitMs ?? WAIT_MS); });
    const got = await Promise.race([callback, timeout]);
    const refused = got.get('error');
    if (refused) throw new ConnectError(refused === 'access_denied' ? 'the sign-in was refused in the browser. Nothing was written.' : `the sign-in failed: ${refused.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)}. Nothing was written.`);
    const code = got.get('code');
    if (!code) throw new ConnectError('the sign-in came back with no code. Nothing was written.');
    let res: Response;
    try {
      res = await noRedirects(o.fetch)(`${app}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': 'policyascode' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT_ID, code, code_verifier: verifier, redirect_uri: redirect }).toString(),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new ConnectError(`could not finish the sign-in at ${app}: ${(e as Error).message}`);
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof body.access_token !== 'string') {
      const why = typeof body.error_description === 'string' ? body.error_description.replace(/[^\x20-\x7e]/g, '').slice(0, 300) : `HTTP ${res.status}`;
      throw new ConnectError(`the sign-in could not finish: ${why}`);
    }
    const field = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string) : '');
    mkdirSync(join(o.home, '.promptcompute'), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify({ api_key: body.access_token, api_url: o.base, app_url: app, key_id: field('key_id'), org_id: field('org_id'), env_id: field('env_id'), env: field('env') }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    if (process.platform !== 'win32') chmodSync(file, 0o600);
    return { key: body.access_token, org: field('org_id'), env: field('env') };
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
  }
}
