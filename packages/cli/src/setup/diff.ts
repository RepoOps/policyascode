import { setSectionInPolicy, unifiedDiff } from '../migrate/index.js';
import type { Io } from '../commands/shared.js';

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
