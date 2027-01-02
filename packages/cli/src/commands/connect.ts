import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ConnectError, ENV } from '../connect/promptcompute.js';
import { canOpen, openInBrowser } from '../shared/open.js';
import { cleanKey, hostProblem, noRedirects, withoutKey } from '../connect/safe.js';
import { credentialsFile, storedKey } from '../connect/credentials.js';
import type { SignInOptions } from '../connect/signin.js';
import { CONNECTION_FILE, CONNECTION_FORMAT, readConnection, WAIT_ENV } from '../hook/approval.js';
import { accountHome, refusalsHost } from '../hook/report.js';
import { VERSION } from '../version.js';
import { POLICY_FILE, type CommandOptions } from './shared.js';

export interface ConnectOptions extends CommandOptions {
  /** The API key given with --key. Read before PROMPTCOMPUTE_API_KEY. */
  key?: string;
  /** Environment to read the key from. Default: process.env. */
  env?: Record<string, string | undefined>;
  /** The person's home folder, for ~/.policyascode/config.json. Default: from the account record. */
  home?: string;
  fetch?: typeof fetch;
  /** Whether a person is at a terminal to sign in. Default: both input and output are one. */
  interactive?: boolean;
  /** How the sign-in opens the browser and where it signs in; the tests replace them. */
  signIn?: Partial<Pick<SignInOptions, 'open' | 'app' | 'waitMs'>>;
}

/**
 * `policyascode connect`: connect this repo to an organization in PromptCompute, so a `require_approval` rule files its request there (see hook/approval.ts). It says what it
 * will send and write first. With no key given, a person signs in through the browser (the family
 * sign-in, see connect/signin.ts) and nothing is pasted. Then one call, `GET /v1/me`, checks the
 * key: no file of the repo and no policy text leaves. It writes `.policyascode/connection.json` with
 * the organization id and the environment name, and never a key.
 */
export async function connectCommand(opts: ConnectOptions): Promise<number> {
  const io = opts.io;
  const env = opts.env ?? process.env;
  const file = opts.file ?? POLICY_FILE;
  if (!existsSync(resolve(opts.cwd, file))) {
    io.err(`error: there is no ${file} here to connect. Run "policyascode init" first.`);
    return 1;
  }
  const host = refusalsHost(opts.home ?? accountHome());
  if ('problem' in host) {
    io.err(`error: ${host.problem}`);
    return 1;
  }
  const bad = hostProblem(host.base, 'the PromptCompute host');
  if (bad) {
    io.err(`error: ${bad}`);
    return 1;
  }
  const url = `${host.base}/v1/me`;
  const target = join(opts.cwd, CONNECTION_FILE);
  const home = opts.home ?? accountHome();
  const fromFlag = opts.key ?? env[ENV.apiKey];
  const kept = fromFlag ? undefined : storedKey(home, host.base);
  const interactive = opts.interactive ?? canOpen(Boolean(process.stdin.isTTY && process.stdout.isTTY), process.env);
  io.out('policyascode connect will do exactly this:');
  if (!fromFlag && !kept) {
    io.out(`  sign in  you sign in at ${opts.signIn?.app ?? 'https://app.promptcompute.ai'} in your browser and pick the organization. There is no key to paste.`);
    if (home !== undefined) io.out(`  keep   the key that sign-in makes for this machine in ${credentialsFile(home)}, readable only by you. "promptcompute disconnect" revokes it.`);
  }
  io.out(`  send   one request, GET ${url}, with ${kept ? 'the key of your earlier sign-in' : 'that key'} in the authorization header.`);
  io.out('         It sends no file from this repository and none of POLICY.md.');
  io.out(`  write  ${CONNECTION_FILE}, holding your organization id and environment name. Never the key.`);
  io.out('After that, when a require_approval rule holds a Claude Code call, the hook files a request in PromptCompute with:');
  io.out('  the tool name, the rule\'s action key, the call\'s arguments (for a shell command, the command text),');
  io.out('  the session id and this repo\'s owner/name from its git remote. It waits for a person there to decide.');
  io.out('A held Factory Droid call files the same kind of request, with a hash of the call and the command, file path or URL (never file');
  io.out('  contents). It does not wait: the call is denied, names the request, and passes once when you run it again after the approval.');
  io.out(`The hook uses ${ENV.apiKey} when the shell that starts the agent sets it, else the key of your sign-in. A request not decided in time, or one PromptCompute cannot be reached for, refuses the call.`);
  io.out('');
  let given = fromFlag || kept?.key;
  if (!given) {
    if (!interactive || home === undefined) {
      io.err(`Nothing was sent: signing in needs a person at a terminal. Run "policyascode connect" there, or set ${ENV.apiKey}.`);
      return 1;
    }
    try {
      // loaded on its own: it is the only part that listens for the browser
      const { signInForKey } = await import('../connect/signin.js');
      given = (await signInForKey({ home, base: host.base, out: io.out, open: openInBrowser, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...opts.signIn })).key;
    } catch (e) {
      if (e instanceof ConnectError) {
        io.err(`error: ${e.message}`);
        return 1;
      }
      throw e;
    }
  }
  const clean = cleanKey(given, opts.key !== undefined ? '--key' : ENV.apiKey);
  if ('problem' in clean) {
    io.err(`error: ${clean.problem}`);
    return 1;
  }
  const key = clean.key;
  const safe = (t: string) => withoutKey(t, key);
  let me: { org_id?: unknown; env?: unknown };
  try {
    me = await whoami({ key, url, base: host.base, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  } catch (e) {
    if (e instanceof ConnectError) {
      io.err(`error: ${safe(e.message)}`);
      return 1;
    }
    throw e;
  }
  const org = typeof me.org_id === 'string' ? me.org_id : '';
  if (!org || !/^[A-Za-z0-9_-]{3,100}$/.test(org)) {
    io.err(`error: ${url} did not name the organization of this key, so nothing was written.`);
    return 1;
  }
  const envName = typeof me.env === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(me.env) ? me.env : '';
  const before = readConnection(opts.cwd);
  const body = `${JSON.stringify({ format: CONNECTION_FORMAT, org, env: envName }, null, 2)}\n`;
  if (before && !('problem' in before) && before.org === org && before.env === envName && existsSync(target) && readFileSync(target, 'utf8') === body) {
    io.out(`already connected to ${org}${envName ? ` (${envName})` : ''}; nothing changed.`);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body, 'utf8');
    io.out(`connected to ${org}${envName ? ` (${envName})` : ''}; wrote ${CONNECTION_FILE}.`);
  }
  io.out('');
  io.out('next:');
  io.out('  1. Install the PromptCompute CLI if it is not on this machine (npm install -g promptcompute): the hook runs it.');
  io.out(`  2. The hook waits ${WAIT_ENV} seconds (default 50) for a decision.`);
  io.out('  3. Push this policy so the rules that hold calls name their approvers there (promptcompute policy push).');
  io.out(`To disconnect, delete ${CONNECTION_FILE}. The rules then ask at the terminal again.`);
  return 0;
}

async function whoami(o: { key: string; url: string; base: string; fetch?: typeof fetch }): Promise<{ org_id?: unknown; env?: unknown }> {
  const f = noRedirects(o.fetch);
  const safe = (t: string) => withoutKey(t, o.key);
  let res: Response;
  try {
    res = await f(o.url, { headers: { authorization: `Bearer ${o.key}`, accept: 'application/json', 'user-agent': `policyascode/${VERSION}` }, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw new ConnectError(safe(`could not reach ${o.base}: ${(e as Error).message}`));
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new ConnectError(`${o.base} did not accept the key (${res.status}). It must be a live key of your organization.`);
  if (!res.ok) throw new ConnectError(safe(`${o.base} answered ${res.status}`));
  try {
    const j = JSON.parse(text) as unknown;
    if (j && typeof j === 'object') return j as { org_id?: unknown; env?: unknown };
  } catch {
    // fall through
  }
  throw new ConnectError(`${o.url} answered something that is not JSON`);
}
