import { homedir } from 'node:os';
import { coverageOf, type Bucket, type ToolCoverage } from '../coverage/index.js';
import { gitRoot } from '../hook/claude-code.js';
import { scanLogs } from '../learn/logs.js';
import { covered } from '../ui/screens.js';
import { fsContext, loadOrReport, type CommandOptions } from './shared.js';

export interface CoverageOptions extends CommandOptions {
  /** Read sessions from the last this many days. Default 14. */
  days?: number;
  json?: boolean;
  /** Where the session logs live. Default: the home folder. */
  home?: string;
}

const pct = (n: number, of: number): string => (of === 0 ? '0%' : `${Math.round((n / of) * 100)}%`);

function lines(c: ToolCoverage): string[] {
  const row = (label: string, n: number) => `  ${label.padEnd(52)} ${String(n).padStart(6)}  ${pct(n, c.actions).padStart(4)}`;
  return [
    `${c.tool}: ${c.actions} action${c.actions === 1 ? '' : 's'}`,
    row('decided by a rule the tool enforces (deny or ask)', c.held),
    row('allowed by a rule', c.allowed),
    row('decided by a rule the tool holds only as advice', c.adviceOnly),
    row('decided by the default', c.byDefault),
    row('decided by no rule', c.noRule),
  ];
}

function section(title: string, buckets: Bucket[]): string[] {
  if (buckets.length === 0) return [];
  return ['', title, ...buckets.map((b) => `  ${String(b.count).padStart(6)}  ${b.key}${b.rule ? `  (rule ${b.rule})` : ''}`)];
}

/**
 * Read local agent session logs and report which actions a rule decided, which only advice
 * covers, and which no rule decided. Reads files on this machine only and sends nothing. It
 * prints counts and names, never a command, a path or file content.
 */
export async function coverageCommand(opts: CoverageOptions): Promise<number> {
  const io = opts.io;
  const days = opts.days ?? 14;
  if (!Number.isFinite(days) || days <= 0) {
    io.err('error: --days must be a number above 0');
    return 1;
  }
  const policy = await loadOrReport(opts, true);
  if (!policy) return 1;
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const scan = scanLogs({ root, home: opts.home ?? homedir(), since, all: true });
  const tools = coverageOf(policy, scan.actions, fsContext(opts.cwd, opts));

  if (opts.json) {
    io.out(JSON.stringify({ policy: policy.source, digest: policy.digest, days, sessions: scan.sessions, calls: scan.calls, tools }, null, 2));
    return 0;
  }
  if (io.screen) {
    io.screen.print(covered(tools, days));
    return 0;
  }
  const read = Object.entries(scan.sessions).map(([agent, n]) => `${n} ${agent} session${n === 1 ? '' : 's'}`);
  io.out(`reading the Claude Code and Codex sessions from the last ${days} days that ran in ${root}`);
  io.out(read.length ? `read ${read.join(' and ')}: ${scan.calls} tool calls` : 'found none');
  io.out('Session logs are read on this machine. Nothing is sent, and no command, path or file content is shown.');
  if (tools.length === 0) return 0;
  for (const c of tools) {
    io.out('');
    for (const l of lines(c)) io.out(l);
    for (const l of section('rules the tool holds only as advice, by what they decided most:', c.adviceBuckets)) io.out(l);
    for (const l of section('decided by the default, most common first:', c.defaultBuckets)) io.out(l);
    for (const l of section('decided by no rule, most common first:', c.noRuleBuckets)) io.out(l);
  }
  io.out('');
  io.out('Run "policyascode learn" to get rules suggested for what the default decided.');
  return 0;
}
