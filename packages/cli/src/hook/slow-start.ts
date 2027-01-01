import { readFileSync } from 'node:fs';
import { cpus, freemem } from 'node:os';
import { join } from 'node:path';
import { readService } from '../service/settings.js';
import { HOOK_TIMEOUT } from '../targets/claude-code/index.js';

/** The hook should start in under a tenth of its limit (PromptReports wp-201 42.6). */
export const START_BUDGET_SECONDS = HOOK_TIMEOUT / 10;

/** The sessions using the most memory at the service's last reading, when there is one. */
function busiest(home?: string): string {
  for (const r of readService(home).repos) {
    try {
      const v = JSON.parse(readFileSync(join(r.path, '.policyascode', 'live', 'machine.json'), 'utf8')) as { machine?: { sessions?: { id: string; tool: string; memoryMb: number }[] } };
      const top = [...(v.machine?.sessions ?? [])].sort((a, b) => b.memoryMb - a.memoryMb).slice(0, 3);
      if (top.length) return ` At the last reading the largest were: ${top.map((s) => `${s.tool} ${s.id} (${s.memoryMb} MB)`).join(', ')}.`;
    } catch {
      /* no reading for this repo */
    }
  }
  return '';
}

/** What to say when the hook took too long to start, or null. It names the load, never a rule. */
export function slowStartLine(seconds: number, home?: string): string | null {
  if (seconds <= START_BUDGET_SECONDS) return null;
  return `policyascode: this hook took ${seconds.toFixed(1)} s to start (it should take under ${START_BUDGET_SECONDS} s, and a call is blocked after ${HOOK_TIMEOUT} s). The cause is load on this machine, not a rule: ${Math.round(freemem() / 1048576)} MB of memory free on ${cpus().length} cores.${busiest(home)} See what is running with: policyascode work sessions`;
}
