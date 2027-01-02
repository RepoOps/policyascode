import { noticeLine } from '../update/notice.js';
import { serviceLines } from './service.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { hookLines, hookReports, isToolHook, listHooks, readTimings, secondsPerCall, timeHooks, type HookPlaces, type HookRunner } from '../work/hooks.js';
import { sectionNotices, sectionStatuses } from '../migrate/index.js';
import { parsePolicy } from '../parse/index.js';
import { parseRange, pinFixCommand, satisfies } from '../semver.js';
import { panelReports, setupLines, stepReports } from '../setup/report.js';
import { doctored } from '../ui/screens.js';
import { VERSION } from '../version.js';
import { loadOrReport, POLICY_FILE, type CommandOptions } from './shared.js';

/**
 * `doctor`: look at this repo and say what is out of step, without changing anything. It checks that the policy loads,
 * that the version in use is inside the pin in POLICY.md, that no section is behind what this package reads, and that
 * the Claude Code hook entry is there. It lists the hooks on this machine and, with `--time-hooks`, times them. Warnings exit 0; a policy that does not load, or a version outside the pin, exit 1.
 */
export type DoctorOptions = CommandOptions & {
  installed?: string;
  /** Run each tool call hook once and time it. */
  timeHooks?: boolean;
  hooks?: HookPlaces & { run?: HookRunner };
  /** The user folder, for a test. */
  home?: string | undefined;
};

export async function doctorCommand(opts: DoctorOptions): Promise<number> {
  const { screen } = opts.io;
  const shown: { state: 'ok' | 'warn' | 'fail' | 'note'; text: string }[] = [];
  // at a terminal the lines are kept for the screen at the end; headings and blank lines are its own
  const io = screen ? { ...opts.io, out: (l: string) => void (/^ {2,}\S/.test(l) && shown.push({ state: 'note', text: l.trim() })) } : opts.io;
  const installed = opts.installed ?? VERSION;
  let failed = false;
  const line = (state: 'ok' | 'warn' | 'fail', text: string) => {
    if (state === 'fail') failed = true;
    if (screen) return void shown.push({ state, text });
    io.out(`${state === 'ok' ? 'ok  ' : state === 'warn' ? 'warn' : 'FAIL'}  ${text}`);
  };

  const finish = () => {
    if (!screen) return;
    const steps = stepReports(opts.cwd, opts.file ?? POLICY_FILE);
    screen.print(doctored(installed, shown, steps, panelReports(steps)));
  };

  io.out(`policyascode ${installed}`);
  const file = opts.file ?? POLICY_FILE;
  const path = join(opts.cwd, file);
  if (!existsSync(path)) {
    line('fail', `${file} not found. Run "policyascode init" to write one`);
    finish();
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

  // The hook budget: every hook on the machine, what it costs per tool call, and the fix for each slow one.
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const hooks = listHooks(root, opts.hooks);
  if (hooks.some(isToolHook)) {
    io.out('');
    io.out('hooks on this machine');
    const timings = opts.timeHooks ? timeHooks(hooks, root, opts.hooks, opts.hooks?.run) : readTimings(opts.hooks);
    const reports = hookReports(hooks, timings);
    for (const l of hookLines(reports)) line(l.state, l.text);
    const cost = secondsPerCall(reports);
    if (cost !== null) io.out(`      about ${cost} s is added to each tool call by the timed hooks`);
    if (reports.some((r) => r.runsPerCall && r.seconds === null)) io.out('      To time them, run: policyascode doctor --time-hooks (it runs each tool call hook once with a sample call)');
  }

  io.out('');
  io.out('what runs on this machine');
  for (const l of serviceLines(root, opts.home)) io.out(`      ${l}`);
  const claimHooks = ['.claude/settings.local.json', '.claude/settings.json'].some((f) => {
    const p = join(root, f);
    return existsSync(p) && /"SessionStart"[\s\S]*hook claude-code|hook claude-code[\s\S]*"SessionStart"/.test(readFileSync(p, 'utf8'));
  });
  io.out(`      claim and advice hooks: ${claimHooks ? 'on' : 'off'}`);
  const newer = noticeLine(installed, opts.home);
  if (newer) line('warn', newer);

  // The guided setup: each step as done, skipped or not started, and each panel of the master plan page as full or empty.
  if (screen) finish();
  else for (const l of setupLines(opts.cwd, file)) io.out(l);

  return failed ? 1 : 0;
}
