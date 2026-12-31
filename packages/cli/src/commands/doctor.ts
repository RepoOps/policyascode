import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sectionNotices, sectionStatuses } from '../migrate/index.js';
import { parsePolicy } from '../parse/index.js';
import { parseRange, pinFixCommand, satisfies } from '../semver.js';
import { setupLines } from '../setup/report.js';
import { VERSION } from '../version.js';
import { loadOrReport, POLICY_FILE, type CommandOptions } from './shared.js';

/**
 * `doctor`: look at this repo and say what is out of step, without changing anything. It checks that the policy loads,
 * that the version in use is inside the pin in POLICY.md, that no section is behind what this package reads, and that
 * the Claude Code hook entry is there. Warnings exit 0; a policy that does not load, or a version outside the pin, exit 1.
 */
export async function doctorCommand(opts: CommandOptions & { installed?: string }): Promise<number> {
  const io = opts.io;
  const installed = opts.installed ?? VERSION;
  let failed = false;
  const line = (state: 'ok' | 'warn' | 'fail', text: string) => {
    if (state === 'fail') failed = true;
    io.out(`${state === 'ok' ? 'ok  ' : state === 'warn' ? 'warn' : 'FAIL'}  ${text}`);
  };

  io.out(`policyascode ${installed}`);
  const file = opts.file ?? POLICY_FILE;
  const path = join(opts.cwd, file);
  if (!existsSync(path)) {
    line('fail', `${file} not found. Run "policyascode init" to write one`);
    return 1;
  }
  const source = readFileSync(path, 'utf8');
  const fm = parsePolicy(source, file).frontMatter;

  const pin = fm.policyascode;
  if (pin === undefined) line('ok', 'no version pin in POLICY.md (add policyascode: ">=0.9 <1" to hold a range)');
  else {
    const range = typeof pin === 'string' ? parseRange(pin) : undefined;
    if (!range) line('fail', `the pin policyascode: ${JSON.stringify(pin)} is not a version range`);
    else if (satisfies(installed, range)) line('ok', `version ${installed} is inside the pin ${JSON.stringify(range.text)}`);
    else line('fail', `version ${installed} is outside the pin ${JSON.stringify(range.text)}. Run: ${pinFixCommand(range)}`);
  }

  // The policy loads quietly here: the pin is already said above, and loadOrReport prints the rest.
  const loaded = await loadOrReport({ ...opts, io: { out: io.out, err: (l) => io.out(`      ${l}`) } }, true);
  if (loaded) line('ok', `${loaded.source} loads: ${loaded.rules.length} rule${loaded.rules.length === 1 ? '' : 's'}, ${loaded.tests.length} test${loaded.tests.length === 1 ? '' : 's'}`);
  else line('fail', `${file} does not load (see above)`);

  const statuses = sectionStatuses(fm);
  if (statuses.length === 0) line('ok', 'no versioned section in POLICY.md');
  for (const s of statuses.filter((x) => x.state === 'current')) line('ok', `the ${s.section} section is version ${s.found}, as this package expects`);
  for (const n of sectionNotices(statuses)) line('warn', n);
  for (const s of statuses.filter((x) => x.state === 'unreadable')) line('warn', `the ${s.section} section has no readable schema field (expected ${s.section}/v${s.expected})`);

  const settings = join(opts.cwd, '.claude', 'settings.json');
  if (existsSync(settings)) {
    const text = readFileSync(settings, 'utf8');
    if (/policyascode[^"]*\bhook\b|hook claude-code/.test(text)) line('ok', 'the Claude Code hook entry is in .claude/settings.json');
    else line('warn', '.claude/settings.json has no policyascode hook entry. Run: policyascode build');
  } else line('warn', 'no .claude/settings.json. If you use Claude Code here, run: policyascode build');

  // The guided setup: each step as done, skipped or not started, and each panel of the master plan page as full or empty.
  for (const l of setupLines(opts.cwd, file)) io.out(l);

  return failed ? 1 : 0;
}
