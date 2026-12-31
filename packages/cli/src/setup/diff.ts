import { resolve } from 'node:path';
import { setSectionInPolicy, unifiedDiff } from '../migrate/index.js';
import { POLICY_FILE, type Io } from '../commands/shared.js';
import type { Ctx } from './ctx.js';

/** A command for the person to type, with the folder and policy flags this run was given. */
export function ownCommand(c: Ctx, args: string): string {
  const quoted = (s: string) => (/^[A-Za-z0-9_.:/\\-]+$/.test(s) ? s : `"${s}"`);
  const flags = [
    ...(c.file === POLICY_FILE ? [] : ['--file', quoted(c.file)]),
    ...(resolve(c.cwd) === process.cwd() ? [] : ['--cwd', quoted(resolve(c.cwd))]),
    ...(c.opts.noConfig ? ['--no-config'] : []),
    ...(c.opts.noTargetPackages ? ['--no-target-packages'] : []),
  ];
  return ['npx policyascode', args, ...flags].join(' ');
}

/** What an unattended setup says in place of running a build or starting an assistant or a worker. */
export function notRun(c: Ctx, why: string, args: string): void {
  c.io.out(`Not run: ${why} To do it, run this yourself:`);
  c.io.out(`  ${ownCommand(c, args)}`);
}

/** The change a step will make, shown before it is written. */
export function showChange(io: Io, rel: string, before: string | undefined, after: string): void {
  if (before !== after) io.out(`# ${rel}: scope is this folder only, not your user account`);
  if (before === undefined) {
    const lines = after.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    io.out(`--- /dev/null`);
    io.out(`+++ ${rel} (new file, ${lines.length} lines)`);
    const shown = io.whole ? lines.length : 12;
    for (const l of lines.slice(0, shown)) io.out(`+${l}`);
    if (lines.length > shown) io.out(`... and ${lines.length - shown} more lines`);
    return;
  }
  const d = unifiedDiff(before, after, rel);
  if (d) for (const l of d.split('\n')) io.out(l);
}

/** Sets several sections of POLICY.md in order, each by its own key, and changes nothing else in the file. */
export function setSections(text: string, sections: [string, unknown][]): string {
  let out = text;
  for (const [key, value] of sections) out = setSectionInPolicy(out, key, value);
  return out;
}
