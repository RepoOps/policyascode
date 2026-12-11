#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildCommand } from './commands/build.js';
import { diffCommand } from './commands/diff.js';
import { initCommand } from './commands/init.js';
import { consoleIo, type Io } from './commands/shared.js';
import { DOCS_LINE } from './targets/common.js';
import { testCommand } from './commands/test.js';
import { validateCommand } from './commands/validate.js';

export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export const HELP = `policyascode ${VERSION}: one POLICY.md for every AI agent

Usage:
  npx policyascode [command] [options]
  npx @policyascode/cli [command] [options]   (if the short name is not available)

Commands:
  init        Write a starter POLICY.md that keeps the prose of CLAUDE.md, AGENTS.md
              and similar files. Never overwrites an existing POLICY.md. (default)
  build       Validate, merge and write each target's files, then print which rules
              each target enforces and which it can only pass on as advice.
  test        Run every tests block against the merged policy. Exits 1 on a miss.
  diff        Show what build would change, without writing anything.
  validate    Check POLICY.md. Problems print as file:line:column code message.
  mcp         Run a local MCP server on stdio with the policy_explain tool and the
              policy://current resource. Read only.

Options:
  --cwd <dir>        Run in this folder instead of the current one
  --file <path>      Policy file to read (default: POLICY.md)
  --target <names>   build or diff only these targets, comma separated:
                     claude-code, codex, cursor, copilot, json
  --exit-code        diff exits 1 when a file would change
  -q, --quiet        init and build print only errors
  -h, --help         Show this help
  -v, --version      Show the version

policyascode makes no network calls and sends no telemetry.`;

const COMMANDS = ['init', 'build', 'test', 'diff', 'validate', 'mcp', 'help'];

export async function main(argv: string[], io: Io = consoleIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        cwd: { type: 'string' },
        file: { type: 'string' },
        target: { type: 'string', short: 't' },
        'exit-code': { type: 'boolean' },
        quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    io.err('Run "policyascode --help" to see the commands.');
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.out(VERSION);
    return 0;
  }
  const command = positionals[0] ?? 'init';
  if (values.help || command === 'help') {
    io.out(HELP);
    return 0;
  }
  if (!COMMANDS.includes(command)) {
    io.err(`error: unknown command "${command}". Commands: ${COMMANDS.filter((c) => c !== 'help').join(', ')}`);
    return 2;
  }
  if (positionals.length > 1) {
    io.err(`error: unexpected argument "${positionals[1]}"`);
    return 2;
  }
  if (values.target && command !== 'build' && command !== 'diff') {
    io.err('error: --target works with build and diff');
    return 2;
  }
  const opts = {
    cwd: resolve(values.cwd ?? process.cwd()),
    ...(values.file ? { file: values.file } : {}),
    ...(values.target ? { target: values.target } : {}),
    exitCode: Boolean(values['exit-code']),
    io: values.quiet && (command === 'init' || command === 'build') ? { out: () => {}, err: io.err } : io,
  };
  switch (command) {
    case 'init':
    case 'build': {
      const code = command === 'init' ? initCommand(opts) : buildCommand(opts);
      if (code === 0) opts.io.out(DOCS_LINE);
      return code;
    }
    case 'test':
      return testCommand(opts);
    case 'diff':
      return diffCommand(opts);
    case 'validate':
      return validateCommand(opts);
    case 'mcp': {
      const { runStdioServer } = await import('./mcp/server.js');
      await runStdioServer({ cwd: opts.cwd, ...(opts.file ? { file: opts.file } : {}), version: VERSION });
      return -1; // keep running until stdin closes
    }
  }
  return 2;
}

/** True when this module is the program being run, including through an npm bin link. */
export function isMain(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

export async function run(): Promise<void> {
  try {
    const code = await main(process.argv.slice(2));
    if (code >= 0) process.exitCode = code;
  } catch (e) {
    process.stderr.write(`policyascode failed: ${(e as Error).stack ?? String(e)}\n`);
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  void run();
}
