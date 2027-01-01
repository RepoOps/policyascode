import { homedir } from 'node:os';
import { gitRoot } from '../hook/claude-code.js';
import { adviseStartup, measureStartup, tokensOf } from '../work/startup.js';
import type { CommandOptions } from './shared.js';

/** `work startup`: what a session loads before its task, and what to trim. It reads this machine's logs and changes nothing. */
export function startupCommand(opts: CommandOptions & { json?: boolean }, home = homedir()): number {
  const io = opts.io;
  const s = measureStartup(gitRoot(opts.cwd) ?? opts.cwd, home);
  const advice = adviseStartup(s);
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-startup/v1', ...s, advice }, null, 2));
    return 0;
  }
  if (s.floorTokens === null) {
    io.out('No Claude Code session of this folder was found on this machine, so there is nothing to measure. "work floor --probe" measures a worker.');
    return 0;
  }
  io.out(`The newest session here used ${s.floorTokens.toLocaleString('en-US')} input tokens on its first response. The parts the log shows, with tokens estimated at one for each four characters:`);
  for (const p of s.parts.slice(0, 25)) {
    io.out(`  ${String(tokensOf(p.chars)).padStart(6)}  ${p.kind}: ${p.name}${p.count === undefined ? '' : `, ${p.count}`}${p.used === undefined ? '' : `, ${p.used} calls in ${s.sessions} sessions`}`);
  }
  const shown = s.parts.reduce((a, p) => a + tokensOf(p.chars), 0);
  io.out(`  ${shown.toLocaleString('en-US')} in the parts above. The rest is the assistant's own prompt, its loaded tool definitions and the first message, which the log does not size.`);
  if (advice.length) {
    io.out('What to trim (nothing was changed):');
    for (const a of advice) io.out(`  about ${a.savedTokens} tokens: ${a.text}`);
  }
  return 0;
}
