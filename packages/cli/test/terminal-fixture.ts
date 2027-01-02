import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { TermInput, TermOptions } from '../src/ui/terminal.js';

/** A terminal for a test: keys go in, and `text()` is what a person would see after the cursor moves and the clears. */
export function fakeTerminal(o: { env?: Record<string, string>; columns?: number; depth?: number; platform?: NodeJS.Platform } = {}) {
  const input = new PassThrough() as unknown as PassThrough & TermInput;
  const raw: boolean[] = [];
  Object.assign(input, { isTTY: true, isRaw: false, setRawMode: (on: boolean) => { raw.push(on); input.isRaw = on; } });
  let written = '';
  const seen = new EventEmitter();
  const output = { isTTY: true, columns: o.columns ?? 100, getColorDepth: () => o.depth ?? 24, write: (t: string) => { written += t; seen.emit('write'); } };
  const text = (): string => {
    const rows: string[] = [''];
    let y = 0;
    for (const m of written.matchAll(/\u001b\[(\?25[hl]|\d*(?:;\d+)*[A-Za-z])|\n|\r|[^\u001b\n\r]+/g)) {
      const t = m[0];
      if (t === '\n') { y++; rows[y] ??= ''; }
      else if (t === '\r') continue;
      else if (/^\u001b\[\d+A$/.test(t)) y = Math.max(0, y - Number(t.slice(2, -1)));
      else if (t === '\u001b[0J') { rows.length = y + 1; rows[y] = ''; }
      else if (t.startsWith('\u001b')) continue;
      else rows[y] += t;
    }
    return rows.join('\n').trimEnd();
  };
  const until = async (want: string | RegExp): Promise<void> => {
    const hit = () => (typeof want === 'string' ? text().includes(want) : want.test(text()));
    for (let i = 0; i < 400 && !hit(); i++) await new Promise((r) => setTimeout(r, 5));
    if (!hit()) throw new Error(`never saw ${String(want)} in:\n${text()}`);
  };
  const opts: TermOptions = { env: { TERM: 'xterm-256color', LANG: 'en_US.UTF-8', ...o.env }, input, output, platform: o.platform ?? 'linux' };
  return {
    opts, text, until, raw,
    written: () => written,
    press: async (...keys: string[]) => {
      for (const k of keys) {
        input.write(k);
        await new Promise((r) => setTimeout(r, k === '\u001b' ? 560 : 5));
      }
    },
  };
}

export const UP = '\u001b[A';
export const DOWN = '\u001b[B';
export const ENTER = '\r';
