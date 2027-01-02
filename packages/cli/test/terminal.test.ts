import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lineStyler, terminalIo } from '../src/ui/lines.js';
import { bar, colorLevel, createScreen, esc, hasPerson, nearest, TerminalCancelled } from '../src/ui/terminal.js';
import { DOWN, ENTER, fakeTerminal, UP } from './terminal-fixture.js';

describe('who gets a screen', () => {
  it('a person at a terminal does, and a pipe, TERM=dumb, CI or an agent does not', () => {
    expect(hasPerson(fakeTerminal().opts)).toBe(true);
    for (const env of [{ TERM: 'dumb' }, { CI: '1' }, { CLAUDECODE: '1' }, { FACTORY_SESSION_ID: 'x' }, { CURSOR_AGENT: '1' }]) expect(hasPerson(fakeTerminal({ env }).opts), JSON.stringify(env)).toBe(false);
    const t = fakeTerminal();
    expect(hasPerson({ ...t.opts, output: { write: () => undefined } })).toBe(false);
    expect(createScreen({ ...t.opts, output: { write: () => undefined } })).toBeUndefined();
  });

  it('never for output a program reads', () => {
    const t = fakeTerminal();
    for (const argv of [['hook', 'claude-code'], ['mcp'], ['scan', '--json'], ['setup', '--assistant'], ['--version']]) expect(terminalIo(argv, t.opts), argv.join(' ')).toBeUndefined();
    expect(terminalIo(['test'], t.opts)).toBeDefined();
  });
});

describe('color', () => {
  it('is on by default, in the colors of the mockup, and steps down to what the terminal has', () => {
    const at = (depth: number, env = {}) => createScreen(fakeTerminal({ depth, env }).opts)!.paint('{g|✓} ok');
    expect(at(24)).toBe('\u001b[38;2;95;211;141m✓\u001b[0m ok');
    expect(at(8)).toBe('\u001b[38;5;78m✓\u001b[0m ok');
    expect(at(4)).toBe('\u001b[32m✓\u001b[0m ok');
  });

  it('NO_COLOR keeps the screen and drops the color; an empty value does not count', () => {
    const o = fakeTerminal({ env: { NO_COLOR: '1' } }).opts;
    expect(createScreen(o)!.paint('{g|✓} {b|ok}')).toBe('✓ ok');
    expect(colorLevel(fakeTerminal({ env: { NO_COLOR: '' } }).opts)).toBe(24);
  });

  it('uses letters for the symbols where the terminal may not have them', () => {
    expect(createScreen(fakeTerminal({ env: { LANG: 'C', NO_COLOR: '1' } }).opts)!.paint('{g|✓} a › b ◼ c')).toBe('+ a > b [x] c');
    expect(createScreen({ ...fakeTerminal({ env: { TERM: '', NO_COLOR: '1' }, platform: 'win32' }).opts, osRelease: '10.0.19045' })!.paint('{r|✗}')).toBe('x');
    expect(createScreen({ ...fakeTerminal({ env: { TERM: '', NO_COLOR: '1' }, platform: 'win32' }).opts, osRelease: '10.0.26300' })!.paint('{r|✗}')).toBe('✗');
  });

  it('nests, and text from outside cannot add color, move the cursor or start a line', () => {
    const s = createScreen(fakeTerminal({ depth: 4 }).opts)!;
    expect(s.paint('{d|a {b|b} c}')).toBe('\u001b[90ma \u001b[0m\u001b[1;90mb\u001b[0m\u001b[90m c\u001b[0m');
    const bad = esc('\u001b[2J{r|x}\u001b]0;title\u0007 a\nb\u202e');
    expect(s.paint(`{g|${bad}}`)).toBe('\u001b[32m{r|x} a b\u001b[0m');
  });
});

describe('questions', () => {
  it('select starts on the named row, moves with the arrows and leaves one line', async () => {
    const t = fakeTerminal({ env: { NO_COLOR: '1' } });
    const s = createScreen(t.opts)!;
    const a = s.select('How much should it run?', [{ value: 'a', label: 'Rules only' }, { value: 'b', label: 'Rules and a plan', hint: '{d|more}' }, { value: 'c', label: 'All', disabled: 'not here' }], { start: 'b' });
    await t.until('› Rules and a plan');
    expect(t.text()).toContain('All                not here');
    await t.press(DOWN);
    expect(t.text()).toContain('› Rules only');
    await t.press(UP, ENTER);
    expect(await a).toBe('b');
    expect(t.text()).toBe('✓ How much should it run?  Rules and a plan');
    expect(t.raw).toEqual([true, false]);
    expect(t.written().endsWith('\n')).toBe(true);
    expect(t.written()).toContain('\u001b[?25h');
  });

  it('multiselect picks with space, skips a row that cannot be picked, and shows details on d', async () => {
    const t = fakeTerminal({ env: { NO_COLOR: '1' } });
    const s = createScreen(t.opts)!;
    const a = s.multiselect('Which?', [{ value: 'x', label: 'Droid', details: ['Writes one file'] }, { value: 'y', label: 'Codex', disabled: 'cannot write' }, { value: 'z', label: 'Cursor' }], { on: ['x', 'y'] });
    await t.until('◼ Droid');
    await t.press('d');
    expect(t.text()).toContain('Writes one file');
    await t.press('d', DOWN, ' ', ENTER);
    expect(await a).toEqual(['x', 'z']);
  });

  it('confirm selects the default, and y and n answer', async () => {
    for (const [keys, start, want] of [[[ENTER], undefined, false], [[ENTER], true, true], [['y'], false, true], [['n'], true, false]] as const) {
      const t = fakeTerminal();
      const a = createScreen(t.opts)!.confirm('Go?', start === undefined ? {} : { start });
      await t.until('Go?');
      await t.press(...keys);
      expect(await a).toBe(want);
    }
  });

  it('a secret is never drawn', async () => {
    const t = fakeTerminal({ env: { NO_COLOR: '1' } });
    const a = createScreen(t.opts)!.secret('Paste a key');
    await t.until('Paste a key');
    await t.press('pk_abcXYZ', '\u007f');
    expect(t.text()).toContain('********  8 characters');
    await t.press(ENTER);
    expect(await a).toBe('pk_abcXY');
    expect(t.written()).not.toMatch(/pk_|abc|XY/);
    expect(t.text()).toBe('✓ Paste a key  8 characters, not shown');
  });

  it('a line takes its default on enter', async () => {
    const t = fakeTerminal();
    const a = createScreen(t.opts)!.text('Name', { start: 'rules' });
    await t.until('Name');
    await t.press(ENTER);
    expect(await a).toBe('rules');
  });

  it('Ctrl+C, q and the end of the input cancel and put the terminal back', async () => {
    for (const key of ['\u0003', 'q']) {
      const t = fakeTerminal();
      const a = createScreen(t.opts)!.select('Pick', [{ value: 'a', label: 'A' }]);
      const gone = expect(a).rejects.toBeInstanceOf(TerminalCancelled);
      await t.until('Pick');
      await t.press(key);
      await gone;
      expect(t.raw.at(-1)).toBe(false);
      expect(t.written().endsWith('\u001b[?25h')).toBe(true);
    }
    const t = fakeTerminal();
    const a = createScreen(t.opts)!.text('Name');
    const gone = expect(a).rejects.toBeInstanceOf(TerminalCancelled);
    (t.opts.input as unknown as NodeJS.WritableStream).end();
    await gone;
  });

  it('a long list scrolls, and a narrow terminal wraps without breaking the redraw', async () => {
    const t = fakeTerminal({ env: { NO_COLOR: '1' }, columns: 40 });
    const a = createScreen(t.opts)!.select('A question that is longer than the terminal is wide, by some way', Array.from({ length: 30 }, (_, i) => ({ value: String(i), label: `row ${i}` })));
    await t.until('› row 0');
    expect(t.text()).toContain('↓ 18 more');
    for (const l of t.text().split('\n')) expect(l.length).toBeLessThan(40);
    await t.press(UP);
    expect(t.text()).toContain('› row 29');
    expect(t.text().match(/A question/g)).toHaveLength(1);
    await t.press(ENTER);
    expect(await a).toBe('29');
  });

  it('wait turns until the work settles, and passes its failure on', async () => {
    const t = fakeTerminal();
    const s = createScreen(t.opts)!;
    expect(await s.wait('Waiting', new Promise((r) => setTimeout(() => r(7), 200)))).toBe(7);
    await expect(s.wait('Waiting', Promise.reject(new Error('no network')))).rejects.toThrow('no network');
    expect(t.text()).toBe('');
    let copied = 0;
    const a = s.wait('Waiting', new Promise<number>((r) => setTimeout(() => r(1), 300)), { c: () => void copied++ });
    await t.until('Waiting');
    await t.press('c');
    await a;
    expect(copied).toBe(1);
  });
});

describe('lines of the other commands', () => {
  it('get a mark and a color, and a diff only inside a diff', () => {
    const s = createScreen(fakeTerminal({ depth: 4 }).opts)!;
    const style = lineStyler();
    const at = (l: string) => s.paint(style(l));
    expect(at('error: no plan')).toBe('\u001b[31m✗\u001b[0m no plan');
    expect(at('wrote a.md')).toBe('\u001b[32m✓\u001b[0m wrote a.md');
    expect(at('then run "policyascode build"')).toBe('then run \u001b[36mpolicyascode build\u001b[0m');
    expect(at('- a list item')).toBe('- a list item');
    at('--- a/x');
    expect(at('- gone')).toBe('\u001b[31m- gone\u001b[0m');
    at('');
    expect(at('- a list item')).toBe('- a list item');
  });

  it('bar and nearest', () => {
    expect(bar(0, 'g')).toBe(`{g|${'░'.repeat(20)}}`);
    expect(bar(0.001, 'g')).toBe(`{g|█${'░'.repeat(19)}}`);
    expect(nearest('tset', ['test', 'setup'])).toBe('test');
    expect(nearest('bild', ['build', 'hook'])).toBe('build');
    expect(nearest('zzzzzz', ['build', 'hook'])).toBeUndefined();
  });
});

describe('the built file', () => {
  it('dist/terminal.js loads on its own and gives no screen to a pipe', () => {
    const url = JSON.stringify(new URL(`file:///${join(import.meta.dirname, '..', 'dist', 'terminal.js').replace(/\\/g, '/').replace(/^\//, '')}`).href);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const t = await import(${url}); console.log(typeof t.createScreen, t.createScreen(), typeof t.esc)`], { encoding: 'utf8' });
    expect(r.stdout.trim()).toBe('function undefined function');
  });
});
