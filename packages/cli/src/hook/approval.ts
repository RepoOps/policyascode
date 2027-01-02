/**
 * "Ask first" reaches a named person (PromptReports wp-202 6.1).
 *
 * With a repo connected to an organization (see connect.ts), a call that a `require_approval`
 * rule holds is filed in PromptCompute and waits for a person there, through the program that
 * already does it: `promptcompute hook claude-code`. This file starts that program with a one-call
 * gate file, passes it the hook input, and prints what it answers.
 *
 * - No `.policyascode/connection.json` in the repo: nothing here runs, no program starts and no
 *   network call is made. The rule asks at the terminal as before.
 * - Connected, but there is no key, the host is not usable, or the program is missing: the call
 *   is refused, and the reason says which.
 * - A decision comes back from PromptCompute: the approval allows the call, with the arguments
 *   the approver approved (`updatedInput`), and a refusal denies it.
 * - No answer in time, or a program that fails or prints nothing readable: the call is refused.
 *
 * Each filed request names the POLICY.md action key as its action, so a policy pushed to the same
 * organization (`promptcompute policy push`) routes it to the approvers its rule names. A person
 * cannot approve their own request: PromptCompute decides who may.
 *
 * The key comes from PROMPTCOMPUTE_API_KEY in the environment of the hook, else from the person's
 * sign-in (see connect/signin.ts) when it is for the connected organization, and goes to the program
 * only. The host is the one refusal reports use: a repository's settings cannot change it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENV } from '../connect/promptcompute.js';
import { cleanKey, withoutKey } from '../connect/safe.js';
import type { Held } from './claude-code.js';
import { accountHome, refusalsHost, USER_CONFIG } from './report.js';
import { storedKey } from '../connect/credentials.js';

export const CONNECTION_FILE = join('.policyascode', 'connection.json');
export const CONNECTION_FORMAT = 'policyascode-connection/v1';
/** Claude Code stops the hook entry after 60 seconds, so the default wait ends before that. */
export const DEFAULT_WAIT_SECONDS = 50;
export const MAX_WAIT_SECONDS = 600;
export const WAIT_ENV = 'POLICYASCODE_APPROVAL_WAIT_SECONDS';

export interface Connection {
  format: typeof CONNECTION_FORMAT;
  org: string;
  env: string;
}

/** The connection a repo's file records, `undefined` when the repo is not connected, or the reason the file cannot be read. */
export function readConnection(projectDir: string): Connection | { problem: string } | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, CONNECTION_FILE), 'utf8');
  } catch {
    return undefined;
  }
  try {
    const c = JSON.parse(text.replace(/^\uFEFF/, '')) as Partial<Connection>;
    if (c.format !== CONNECTION_FORMAT || typeof c.org !== 'string' || !c.org) return { problem: `${CONNECTION_FILE} is not a ${CONNECTION_FORMAT} file.` };
    return { format: CONNECTION_FORMAT, org: c.org, env: typeof c.env === 'string' ? c.env : '' };
  } catch {
    return { problem: `${CONNECTION_FILE} is not valid JSON.` };
  }
}

/** The key a held call is filed with: the one the environment sets, else the sign-in's when it is for the connected organization. */
export function approvalKey(env: Record<string, string | undefined>, home: string | undefined, base: string, org: string): string | undefined {
  const set = env[ENV.apiKey];
  if (set !== undefined && set.trim() !== '') return set;
  const kept = storedKey(home, base);
  return kept && kept.org === org ? kept.key : undefined;
}

/** What running the program gave. The tests replace the real one. */
export interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: { code?: string; message: string };
  timedOut?: boolean;
}
export type Runner = (command: string, args: string[], o: { input: string; env: Record<string, string | undefined>; timeoutMs: number }) => Ran;

const realRunner: Runner = (command, args, o) => {
  // On Windows the program is a .cmd shim, which only a shell starts. The command is a fixed name or
  // the one in the person's own file, never text from the call.
  const r = spawnSync(command, args, { input: o.input, env: o.env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: o.timeoutMs, windowsHide: true, shell: process.platform === 'win32', maxBuffer: 4_000_000 });
  const err = r.error as (NodeJS.ErrnoException & { code?: string }) | undefined;
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(err ? { error: { ...(err.code ? { code: err.code } : {}), message: err.message } } : {}), ...(err?.code === 'ETIMEDOUT' ? { timedOut: true } : {}) };
};

export interface BridgeContext {
  env: Record<string, string | undefined>;
  /** The folder a connection file is looked for in. */
  projectDir: string;
  /** The person's home folder, for ~/.policyascode/config.json. Default: from the account record. */
  home?: string;
  run?: Runner;
}

const deny = (reason: string): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

/** The program that files the request: `promptcompute`, or the command the person's own config file names. */
export function programFor(home: string | undefined): { command: string } | { problem: string } {
  if (home === undefined) return { command: 'promptcompute' };
  let text: string;
  try {
    text = readFileSync(join(home, USER_CONFIG), 'utf8');
  } catch {
    return { command: 'promptcompute' };
  }
  try {
    const c = (JSON.parse(text.replace(/^\uFEFF/, '')) as { promptcompute_command?: unknown }).promptcompute_command;
    if (c === undefined) return { command: 'promptcompute' };
    if (typeof c !== 'string' || !/^[\w@%+=:,./\\-]+$/.test(c)) return { problem: `promptcompute_command in ~/${USER_CONFIG.replace(/\\/g, '/')} must be one program name or path, without spaces.` };
    return { command: c };
  } catch {
    return { problem: `~/${USER_CONFIG.replace(/\\/g, '/')} is not valid JSON.` };
  }
}

function waitSeconds(env: Record<string, string | undefined>): number {
  const n = Number(env[WAIT_ENV]);
  return Number.isInteger(n) && n >= 5 && n <= MAX_WAIT_SECONDS ? n : DEFAULT_WAIT_SECONDS;
}

/**
 * The hook answer for a held call when the repo is connected, or `undefined` when it is not (the
 * caller then prints the "ask" it already has). `stdin` is the hook input as Claude Code sent it.
 */
export function fileApproval(stdin: string, held: Held, ctx: BridgeContext): string | undefined {
  const conn = readConnection(ctx.projectDir);
  if (!conn) return undefined;
  const why = `POLICY.md rule "${held.rule}" holds this call for approval in PromptCompute, and it was refused because`;
  if ('problem' in conn) return deny(`${why} ${conn.problem}`);
  const home = ctx.home ?? accountHome();
  const host = refusalsHost(home);
  if ('problem' in host) return deny(`${why} ${host.problem}`);
  const rawKey = approvalKey(ctx.env, home, host.base, conn.org);
  if (rawKey === undefined) return deny(`${why} this repo is connected to ${conn.org}, ${ENV.apiKey} is not set and there is no sign-in for that organization, so no request could be filed. Run "policyascode connect".`);
  const clean = cleanKey(rawKey, ENV.apiKey);
  if ('problem' in clean) return deny(`${why} ${clean.problem}`);
  const prog = programFor(home);
  if ('problem' in prog) return deny(`${why} ${prog.problem}`);
  const wait = waitSeconds(ctx.env);
  const dir = mkdtempSync(join(tmpdir(), 'policyascode-gate-'));
  try {
    const gates = join(dir, 'claude-code.json');
    // A bare tool name: the rule already decided this call needs a person, and the gate asks for just it.
    writeFileSync(gates, JSON.stringify({ gates: [{ match: held.toolName, action: held.action }], timeoutMs: wait * 1000 }));
    const env: Record<string, string | undefined> = {
      ...ctx.env,
      [ENV.apiKey]: clean.key,
      [ENV.apiUrl]: host.base,
      PROMPTCOMPUTE_GATES: gates,
      // Each call is its own request: an earlier approval is never reused for it.
      PROMPTCOMPUTE_GATE_CACHE: 'off',
    };
    const r = (ctx.run ?? realRunner)(prog.command, ['hook', 'claude-code'], { input: stdin, env, timeoutMs: (wait + 5) * 1000 });
    const safe = (t: string) => withoutKey(t, clean.key).trim().slice(0, 300);
    if (r.timedOut) return deny(`${why} PromptCompute gave no decision in ${wait} seconds. The request stays open there; ask the approver, then run the call again.`);
    if (r.error) {
      if (r.error.code === 'ENOENT') return deny(`${why} the "${prog.command}" program is not installed. Install the PromptCompute CLI (npm install -g promptcompute) so the request can be filed.`);
      return deny(`${why} the "${prog.command}" program could not start: ${safe(r.error.message)}`);
    }
    let out: { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } } | undefined;
    try {
      out = r.stdout.trim() ? JSON.parse(r.stdout) : undefined;
    } catch {
      out = undefined;
    }
    const d = out?.hookSpecificOutput;
    if (r.status === 0 && d && (d.permissionDecision === 'allow' || d.permissionDecision === 'deny')) {
      if (d.permissionDecision === 'allow') return JSON.stringify(out);
      return deny(`POLICY.md rule "${held.rule}" holds this call. ${safe(String(d.permissionDecisionReason ?? 'PromptCompute refused it.'))}`);
    }
    // No decision came back: PromptCompute may be unreachable, the key refused, or the program failed. Never an allow.
    return deny(`${why} the request could not be filed or decided${r.stderr.trim() ? `: ${safe(r.stderr)}` : r.status !== 0 ? ` (the program exited with ${r.status})` : ''}. Check that PromptCompute is reachable and the key is live.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
