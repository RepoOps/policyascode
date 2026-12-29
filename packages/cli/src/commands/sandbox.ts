import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { sandboxFor } from '../sandbox/index.js';
import { loadOrReport, type CommandOptions } from './shared.js';

export const SANDBOX_FILE = '.claude/sandbox.settings.json';

export interface SandboxOptions extends CommandOptions {
  json?: boolean;
  write?: boolean;
}

/**
 * Print the Claude Code sandbox settings a policy gives, which rules they hold and which stay with
 * the hook. With --write, save them to .claude/sandbox.settings.json, a file this command owns and
 * rewrites whole, so it never touches the person's own settings. Reads POLICY.md and nothing else.
 */
export async function sandboxCommand(opts: SandboxOptions): Promise<number> {
  const io = opts.io;
  const policy = await loadOrReport(opts, true);
  if (!policy) return 1;
  const r = sandboxFor(policy);
  const text = JSON.stringify(r.settings, null, 2) + '\n';
  if (opts.json) {
    io.out(text.trimEnd());
    return 0;
  }
  if (opts.write) {
    const file = resolve(opts.cwd, SANDBOX_FILE);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, 'utf8');
    io.out(`wrote ${SANDBOX_FILE}`);
  } else {
    io.out(text.trimEnd());
  }
  io.out('');
  if (r.expressed.length === 0) io.out('No rule names its files or hosts exactly enough for the sandbox, so it holds none of them.');
  for (const e of r.expressed) io.out(`sandbox ${e.key}: ${e.values.join(', ')} (rule ${e.rule})`);
  for (const l of r.left) io.out(`not in the sandbox: rule ${l.rule}: ${l.why}`);
  io.out('');
  io.out('The sandbox limits the shell commands Claude runs (Bash, PowerShell, Monitor) and the programs they start, on macOS, Linux and WSL2. It is not a security boundary: the Read, Edit, Write and WebFetch tools, hooks and local MCP servers run outside it, and Claude can ask to run a command outside it unless sandbox.allowUnsandboxedCommands is false.');
  if (opts.write) io.out(`To use it for one session: claude --settings ${SANDBOX_FILE}. To keep it, copy the sandbox keys into .claude/settings.json.`);
  else io.out('Run "policyascode sandbox --write" to save it to .claude/sandbox.settings.json.');
  return 0;
}
