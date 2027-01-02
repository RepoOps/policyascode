import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main, type MainDeps } from '../src/cli.js';
import { scanCommand } from '../src/commands/scan.js';
import { terminalIo } from '../src/ui/lines.js';
import * as screens from '../src/ui/screens.js';
import { createScreen } from '../src/ui/terminal.js';
import { gh, MACHINE, PLACES } from './setup-fixture.js';
import { cli } from './helpers.js';
import { DOWN, ENTER, fakeTerminal } from './terminal-fixture.js';

// What a person sees at a terminal (PromptReports wp-201 44.103). Every folder here is a new temporary one, the home folder too.
const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'policyascode-screens-'));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

let dir = '';
let home = '';
beforeAll(() => {
  dir = temp();
  home = temp();
  writeFileSync(join(dir, 'CLAUDE.md'), '# Notes\nBe kind.\n');
});

const see = (argv: string[], deps: MainDeps = {}, env: Record<string, string> = { NO_COLOR: '1' }, where = dir) => {
  const t = fakeTerminal({ env });
  const code = main([...argv, '--cwd', where], terminalIo(argv, t.opts)!, { home, hooks: { home }, github: gh('octo', null), ...deps });
  return { t, code };
};
const shown = async (argv: string[], deps?: MainDeps) => {
  const { t, code } = see(argv, deps);
  return { code: await code, text: t.text(), raw: t.written() };
};

describe('the screens of the commands', () => {
  it('help is short, and --all prints every command', async () => {
    const r = await shown(['help']);
    expect(r.text).toContain('Start   setup  scan  init');
    expect(r.text.split('\n').length).toBeLessThan(10);
    expect((await shown(['help', '--all'])).text).toContain('--managed-node-windows');
  });

  it('a mistyped command names the near one', async () => {
    const r = await shown(['tset']);
    expect(r.code).toBe(1);
    expect(r.text).toBe('✗ No command named "tset".\n  Did you mean test?');
  });

  it('init, then init again', async () => {
    const r = await shown(['init', '--repo-only']);
    expect(r.text).toContain('✓ Wrote POLICY.md from CLAUDE.md\n  ✓ 2 rules, 3 tests\n  targets: Claude Code');
    expect(r.text).toContain('Next: policyascode build');
    expect((await shown(['init'])).text).toBe('  ! POLICY.md is already here. Nothing was changed.\n    To check it: policyascode test');
  });

  it('diff counts, build says what is enforced, and --verbose prints the whole text', async () => {
    const d = await shown(['diff']);
    expect(d.text).toMatch(/build would change 2 files\n\n {2}CLAUDE\.md\n {4}\+ \d+ lines\n\n {2}\.claude\/settings\.json {3}new file/);
    expect(existsSync(join(dir, '.claude'))).toBe(false);
    const b = await shown(['build']);
    expect(b.text).toContain('✓ Claude Code  2 rules enforced');
    expect(b.text).toContain('✓ 2 files written, 0 unchanged');
    expect((await shown(['build'])).text).toContain('Nothing to write: 2 files already match');
    expect((await shown(['build', '--verbose'])).text).toContain('no-force-push-main');
    expect((await shown(['diff'])).text).toBe('✓ Every agent file matches POLICY.md.');
  });

  it('tests are counted when they pass and explained when they fail', async () => {
    expect((await shown(['test'])).text).toMatch(/^✓ 3 tests passed {3}\d+\.\d s$/);
    const p = join(dir, 'POLICY.md');
    const was = readFileSync(p, 'utf8');
    writeFileSync(p, was.replace('expect: deny', 'expect: auto_approve'));
    const r = await shown(['test']);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/✗ 1 of 3 tests failed\n\n {2}force push to main is blocked {3}POLICY\.md:\d+\n {4}code\.branch\.push .*\n {4}expected auto_approve, got deny by no-force-push-main\n\nexit 1$/);
    writeFileSync(p, was.replace('effect: deny', 'efect: deny'));
    const v = await shown(['validate']);
    expect(v.code).toBe(1);
    expect(v.text).toContain('Did you mean effect?');
    writeFileSync(p, was);
    expect((await shown(['validate'])).text).toContain('POLICY.md is valid   2 rules, 3 tests');
  });

  it('doctor is one list, with the setup and the panels in one line', async () => {
    const r = await shown(['doctor']);
    expect(r.text).toMatch(/^This repo {3}policyascode /);
    expect(r.text).toContain('✓ POLICY.md loads: 2 rules, 3 tests');
    expect(r.text).toMatch(/Setup: \d+ done, 0 skipped, \d+ not started · Plan page: \d+ panels empty/);
    expect(r.text).not.toContain('empty  Costs');
  });

  it('next shows one thing for a person and one for an agent; plan page counts', async () => {
    mkdirSync(join(dir, 'openspec/changes/wp-1-a'), { recursive: true });
    writeFileSync(join(dir, 'openspec/changes/wp-1-a/tasks.md'), '# A\n\n- [x] 1.1 Agent: one\n- [ ] 1.2 Owner: choose the name\n- [ ] 1.3 Agent: after 1.2 build it\n- [ ] 1.4 Agent: write the docs\n- [ ] 1.5 Agent: write more docs\n');
    const r = await shown(['next']);
    expect(r.text).toContain('Do this first\n\n  wp-1 1.2  choose the name\n    frees 1 task');
    expect(r.text).toContain('An agent can start\n\n  wp-1 1.4  write the docs');
    expect(r.text).not.toContain('1.5');
    expect((await shown(['plan', 'page'])).text).toContain('openspec/master-plan.html   4 open, 1 done');
  });

  it('scan counts what it found and lists the gaps', () => {
    const t = fakeTerminal({ env: { NO_COLOR: '1' } });
    const io = terminalIo(['scan'], t.opts)!;
    expect(scanCommand({ cwd: dir, io, repoOnly: true, machine: { home, env: { STRIPE_SECRET_KEY: 'sk_live_notreal' }, onPath: () => false } })).toBe(0);
    expect(t.text()).toMatch(/What is on this machine\n\n {2}Assistants {3}0/);
    expect(t.text()).toContain('risky action');
    expect(t.text()).not.toContain('sk_live');
  });

  it('is in color by default, and a program gets the plain text', async () => {
    const { t, code } = see(['test'], {}, {});
    expect(await code).toBe(0);
    expect(t.written()).toContain('\u001b[38;2;95;211;141m✓ 3 tests passed');
    const plain = await cli(['test', '--cwd', dir]);
    expect(plain.out).toContain('3 passed, 0 failed');
    expect(plain.out).not.toContain('\u001b');
  });
});

describe('screens from figures', () => {
  const draw = (m: string) => createScreen(fakeTerminal({ env: { NO_COLOR: '1' } }).opts)!.paint(m);

  it('build marks a tool that mostly advises', () => {
    const text = draw(screens.built({ targets: [{ name: 'droid', holds: new Map([['a', 'hook'], ['b', 'hook'], ['c', 'advice']]) }, { name: 'cursor', holds: new Map([['a', 'advice'], ['b', 'allow']]) }], wrote: [], unchanged: 2, notes: [], rules: 3 }));
    expect(text).toContain('✓ Factory Droid  2 enforced, 1 advice only');
    expect(text).toContain('! Cursor         1 advice only');
  });

  it('coverage draws a bar for each part', () => {
    const text = draw(screens.covered([{ tool: 'claude-code', actions: 100, held: 50, allowed: 20, adviceOnly: 15, byDefault: 0, noRule: 15, adviceBuckets: [], defaultBuckets: [], noRuleBuckets: [] }], 14));
    expect(text).toContain(`Decided by a rule     ${'█'.repeat(14)}${'░'.repeat(6)}   70%`);
    expect(text).toContain('policyascode learn');
  });

  it('the record and the sessions', () => {
    expect(draw(screens.runsRecorded([{ outcome: 'merged', costUsd: 1 }, { outcome: 'open', costUsd: null }], 1, 1, 0, 7))).toContain('Runs   2     merged 1   waiting 1   failed 0\n  Cost   $1.00');
    expect(draw(screens.workingNow([{ tool: 'claude', kind: 'session', state: 'running', task: 'r: 1.1' }, { tool: 'droid', kind: 'worker', state: 'paused', task: '' }], undefined))).toContain('droid   worker   paused   no claim');
  });
});

describe('the guided setup at a terminal', () => {
  it('one question a screen: shows a write first, its lines on request, and ends with what is left', async () => {
    const repo = temp();
    mkdirSync(join(repo, '.git'));
    const { t, code } = see(['setup', '--repo-only'], { setup: { places: PLACES(), tty: true, machine: MACHINE, env: { CI: '1' }, hooks: { home } as never, github: gh('octo', { octo: 'admin' }) } }, undefined, repo);
    await t.until('› Run it');
    expect(t.text()).toContain('Set up this repo   2 of 11\n\n  ✓ Look   › Rules\n  Level · Roles');
    await t.press(ENTER);
    await t.until('› Write it');
    expect(t.text()).toMatch(/This step writes {3}in this folder only\n\n {2}POLICY\.md {2}\+ \d+ lines/);
    expect(t.text()).not.toContain('no-force-push-main');
    await t.press(DOWN, ENTER);
    await t.until('no-force-push-main');
    expect(existsSync(join(repo, 'POLICY.md'))).toBe(false);
    await t.press(ENTER);
    await t.until('.claude/settings.json');
    await t.until(/Write these agent files[\s\S]*› Write it/);
    expect(existsSync(join(repo, 'POLICY.md'))).toBe(true);
    await t.press(ENTER);
    await t.until(/3 of 11[\s\S]*› Run it/);
    await t.press(ENTER);
    await t.until('› Rules and a plan');
    await t.press('k', ENTER);
    await t.until(/Write the choice to POLICY\.md\?[\s\S]*› Write it/);
    await t.press(ENTER);
    await t.until(/4 of 11[\s\S]*› Run it/);
    await t.press('n');
    await t.until('background service');
    // the questions of the last step: no to each
    for (let i = 0; i < 20 && !/✓ Set up {3}/.test(t.text()); i++) {
      await t.press('n');
      await new Promise((r) => setTimeout(r, 50));
    }
    await t.until(/✓ Set up {3}\d done, \d skipped/);
    expect(await code).toBe(0);
    expect(readFileSync(join(repo, 'POLICY.md'), 'utf8')).toContain('level: rules');
    expect(t.text()).toContain('Run a skipped step again: policyascode setup --step roles');
  });

  it('q stops it, and nothing more is written', async () => {
    const repo = temp();
    mkdirSync(join(repo, '.git'));
    const { t, code } = see(['setup', '--repo-only'], { setup: { places: PLACES(), tty: true, machine: MACHINE, env: { CI: '1' }, github: gh('octo', null) } }, undefined, repo);
    await t.until('› Run it');
    await t.press('q');
    expect(await code).toBe(0);
    expect(t.text()).toContain('Stopped. Run policyascode setup to pick up where it stopped.');
    expect(existsSync(join(repo, 'POLICY.md'))).toBe(false);
  });
});
