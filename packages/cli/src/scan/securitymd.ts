import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { plain } from './render.js';
import type { ScanReport } from './types.js';

/**
 * The headings of docs/SECURITY.md, in order. An org that wants more adds to this list through the
 * `headings` option; the three here are the starting set (PromptReports wp-242 1.2, proposed).
 */
export const SECURITY_MD_HEADINGS = ['What we protect', 'What we accept', 'What we do not defend'] as const;

/** Where the draft goes, relative to the repo. */
export const SECURITY_MD_FILE = 'docs/SECURITY.md';

const list = (xs: string[], max = 30) => (xs.length > max ? `${xs.slice(0, max).join(', ')}, and ${xs.length - max} more` : xs.join(', '));
const uniq = (xs: string[]) => [...new Set(xs.map(plain).filter(Boolean))].sort();

export interface SecurityMdOptions {
  /** Headings after the three starting ones, each with the sentence that goes under it. */
  extra?: { heading: string; text: string }[];
}

/**
 * A first draft of docs/SECURITY.md from a scan. Names only: a service, a login store, an environment
 * variable or an MCP server is named, and no value, path, user name or address from the machine is in it.
 * The sections "what we accept" and "what we do not defend" are for a person to fill, because a scan
 * cannot know a decision nobody has made.
 */
export function renderSecurityMd(r: ScanReport, opts: SecurityMdOptions = {}): string {
  const services = uniq(r.services.filter((s) => s.category !== 'family').map((s) => s.label));
  const logins = uniq(r.connections.map((c) => c.label));
  const envNames = uniq(r.env.map((e) => e.name));
  const holders = r.mcp
    .filter((m) => m.holds.length)
    .map((m) => `${plain(m.name)} (holds ${list(uniq(m.holds), 6)})`)
    .sort();
  const out: string[] = [];
  out.push('# Security', '');
  out.push(
    `> Draft written by \`policyascode scan\` ${plain(r.version)}. A person must read and edit it before anyone relies on it. It names services, login stores and variables that scan found on the machine that ran it, and never a value. Check each name before you commit this file to a public repo.`,
    '',
  );

  out.push(`## ${SECURITY_MD_HEADINGS[0]}`, '');
  out.push('Found by scan, by name only. Add what scan cannot see: customer data, signing keys, production access.', '');
  out.push(`- Services the tools and repos here reach: ${services.length ? list(services) : 'none found'}.`);
  out.push(`- Logins and credential stores: ${logins.length ? list(logins) : 'none found'}.`);
  out.push(`- Environment variables that hold credentials (names only): ${envNames.length ? list(envNames) : 'none found'}.`);
  out.push(`- MCP servers that are handed a credential: ${holders.length ? list(holders, 12) : 'none found'}.`);
  out.push('');

  out.push(`## ${SECURITY_MD_HEADINGS[1]}`, '');
  out.push(
    'Nobody has decided yet. List each risk this team accepts, one per line, with the reason. A review reads this section and may post a finding that matches a line here at a lower severity. A rule in POLICY.md still applies in full, whatever this file says.',
    '',
  );

  out.push(`## ${SECURITY_MD_HEADINGS[2]}`, '');
  out.push(
    'Nobody has decided yet. List what this repo does not try to defend against, one per line, so a review does not raise it as a defect. An example: a person who already holds production admin access acting in bad faith.',
    '',
  );

  for (const x of opts.extra ?? []) out.push(`## ${plain(x.heading)}`, '', plain(x.text), '');
  return out.join('\n').replace(/\n+$/, '\n');
}

export type SecurityMdWrite = { status: 'written' | 'exists' | 'refused'; reason?: string };

/**
 * Writes the draft to docs/SECURITY.md in `cwd` only when nothing is there. It never overwrites, and it
 * refuses when docs or the file itself is a link, since a link could lead out of the repo.
 */
export function writeSecurityMd(cwd: string, text: string): SecurityMdWrite {
  const dir = join(cwd, 'docs');
  const target = join(cwd, SECURITY_MD_FILE);
  const kind = (p: string) => {
    try {
      return lstatSync(p);
    } catch {
      return undefined;
    }
  };
  const d = kind(dir);
  if (d?.isSymbolicLink()) return { status: 'refused', reason: 'docs is a link, so scan did not write through it' };
  if (d && !d.isDirectory()) return { status: 'refused', reason: 'docs exists and is not a folder' };
  const f = kind(target);
  if (f?.isSymbolicLink()) return { status: 'refused', reason: `${SECURITY_MD_FILE} is a link, so scan did not write through it` };
  if (f) return { status: 'exists' };
  if (!d) mkdirSync(dir, { recursive: true });
  try {
    // "wx" fails when the file appears between the check and the write, so a race never overwrites.
    writeFileSync(target, text.endsWith('\n') ? text : `${text}\n`, { encoding: 'utf8', mode: 0o644, flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { status: 'exists' };
    throw e;
  }
  return { status: existsSync(target) ? 'written' : 'refused', ...(existsSync(target) ? {} : { reason: 'the file was not created' }) };
}
