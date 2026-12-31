import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const spy = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => (opened.push(String(a[0])), f(...a));
  return { ...fs, readFileSync: spy(fs.readFileSync as (...a: unknown[]) => unknown), openSync: spy(fs.openSync), createReadStream: spy(fs.createReadStream) };
});

import { main } from '../src/cli.js';
import { publicUrl, secretName } from '../src/sources/safe.js';
import { publicAddress } from '../src/sources/address.js';
import { discover } from '../src/sources/discover.js';
import { checkPath } from '../src/sources/places.js';
import { command, reviewSources } from '../src/sources/review.js';
import { handSource, readSourcesFile, SOURCES_PATH } from '../src/sources/store.js';
import { sourceName } from '../src/sources/types.js';
import { answersPrompter } from '../src/setup/prompter.js';
import { cleanup, read } from './helpers.js';
import { put, workspace } from './sources-fixture.js';

const made: string[] = [];
const ws = () => {
  const w = workspace();
  made.push(join(w.home, '..'));
  return w;
};
afterEach(() => made.splice(0).forEach(cleanup));
const io = () => {
  const out: string[] = [];
  return { out: (l: string) => out.push(l), err: (l: string) => out.push(l), text: () => out.join('\n') };
};
const review = (w: ReturnType<typeof ws>, answers: object = {}) => {
  const o = io();
  return reviewSources({ places: w.places, io: o, prompter: answersPrompter(), nonInteractive: true, answers, env: {} }).then((r) => ({ ...r, text: o.text() }));
};

describe('discovery', () => {
  it('lists the expected names, all off', () => {
    const w = ws();
    const found = discover(w.places, { env: {} });
    expect(found.sources.map((s) => `${s.kind} ${s.at}`).sort()).toEqual([
      'designs ~/Design/bookly-screens',
      'export ~/Downloads/client-feedback.csv',
      'file ./README.md',
      'file ./package.json',
      'folder ./docs',
      'folder ~/Documents/invoices',
      'folder ~/Documents/pantry-notes',
      'logs ~/.claude/projects',
      'repo .',
      'repo ../trailmix',
      'repo github:rivera/bookly',
      'repo github:rivera/trailmix',
      'strategy ~/Documents/studio-strategy.md',
    ].map((x) => x.replace('../trailmix', '~/Code/trailmix')).sort());
    expect(found.sources.every((s) => !s.on)).toBe(true);
    expect(found.tools).toEqual(['Claude Code']);
  });

  it('lists a notes folder and a feedback export inside the project', () => {
    const w = ws();
    put(w.root, 'notes/strategy.md');
    put(w.root, 'feedback.csv', 'request\nx\n');
    put(w.root, 'data.csv', 'a\n1\n');
    const found = discover(w.places, { env: {} }).sources.map((s) => `${s.kind} ${s.at}`);
    expect(found).toEqual(expect.arrayContaining(['folder ./notes', 'export ./feedback.csv']));
    expect(found.join()).not.toContain('data.csv');
  });

  it('opens no file, and never lists a secret, a key or an ignored file', async () => {
    const w = ws();
    opened.length = 0;
    const r = await review(w);
    expect(opened.filter((p) => p.startsWith(w.home))).toEqual([]);
    expect(r.text + read(w.root, SOURCES_PATH)).not.toMatch(/SENTINEL|\.env|secrets|\.pem|passwords|ignored-feedback|\.ssh|id_ed25519/);
    expect(r.text).toContain('Only names were listed. Nothing has been opened.');
    expect(r.text).toContain('Nothing will be read.');
  });

  it('refuses secrets, links, ignored files, network paths and places outside the user folder', () => {
    const w = ws();
    const why = (at: string) => {
      const r = checkPath(w.places, at);
      return 'problem' in r ? r.problem : 'allowed';
    };
    expect(why('.env')).toMatch(/secret/);
    expect(why('docs/../.env')).toMatch(/secret/);
    expect(why('~/.ssh/id_ed25519')).toMatch(/secret/);
    expect(why('~/Downloads/ignored-feedback.csv')).toBe('git ignores it');
    expect(why('../../../../outside-does-not-exist')).toBe('not found');
    put(join(w.home, '..'), 'other/file.md');
    expect(why('../../../other/file.md')).toMatch(/outside/);
    expect(why(join(w.home, '..', 'other', 'file.md'))).toMatch(/outside/);
    expect(why('~')).toMatch(/whole user folder/);
    expect(why('//server/share')).toMatch(/network path/);
    // a link that leaves the user folder, and a folder reached through one
    mkdirSync(join(w.home, '..', 'away'), { recursive: true });
    put(join(w.home, '..'), 'away/plan.md');
    symlinkSync(join(w.home, '..', 'away'), join(w.home, 'Documents', 'way'), 'junction');
    expect(why('~/Documents/way')).toMatch(/link|outside/);
    expect(why('~/Documents/way/plan.md')).toMatch(/outside/);
    expect(discover(w.places, { env: {} }).sources.map((s) => s.at).join()).not.toContain('Documents/way');
  });

  it('knows the names of secrets and the addresses that are not public', () => {
    for (const n of ['.env', '.env.local', 'prod.env', 'id_rsa', 'x.pem', 'api-key.txt', 'my-passwords.md', '.ssh', 'vault.kdbx']) expect(secretName(n), n).toBe(true);
    for (const n of ['README.md', 'environment.md', 'keyboard-notes.md']) expect(secretName(n), n).toBe(false);
    for (const a of ['127.0.0.1', '10.0.0.1', '172.16.3.4', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'nonsense']) expect(publicAddress(a), a).toBe(false);
    for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) expect(publicAddress(a), a).toBe(true);
    for (const u of ['http://localhost', 'http://127.0.0.1', 'http://2130706433', 'http://[::1]/', 'https://printer.local', 'https://intranet', 'ftp://bookly.example', 'https://user:pw@bookly.example', 'https://bookly.example:8080', 'file:///etc/passwd']) expect(publicUrl(u), u).toHaveProperty('problem');
    expect(publicUrl('bookly.example/pricing?token=abc#x')).toEqual({ url: 'https://bookly.example/pricing' });
  });
});

describe('the review step', () => {
  it('writes an added website and a refused folder, and a second run changes nothing', async () => {
    const w = ws();
    const answers = { add: ['trailmix.example'], on: ['trailmix', 'client-feedback'], off: ['Documents/invoices'] };
    await review(w, { ...answers, on: ['~/Code/trailmix', 'Downloads/client-feedback.csv'] });
    const text = read(w.root, SOURCES_PATH);
    const file = JSON.parse(text) as { sources: { at: string; on: boolean; added?: boolean }[] };
    expect(file.sources.filter((s) => s.on).map((s) => s.at).sort()).toEqual(['https://trailmix.example', '~/Code/trailmix', '~/Downloads/client-feedback.csv']);
    expect(file.sources.find((s) => s.at === 'https://trailmix.example')?.added).toBe(true);
    expect(file.sources.find((s) => s.at === '~/Documents/invoices')?.on).toBe(false);
    const again = await review(w);
    expect(again.wrote).toBe(false);
    expect(read(w.root, SOURCES_PATH)).toBe(text);
  });

  it('takes typed lines, keeps a removed source away and offers a new one as off', async () => {
    const w = ws();
    const lines = ['add .env; add http://127.0.0.1; 1; remove Documents/invoices; done'];
    const o = io();
    await reviewSources({ places: w.places, io: o, env: {}, prompter: { confirm: async (_k, _q, d) => d, ask: async () => lines.shift() ?? 'done' } });
    expect(o.text()).toContain('Not added: .env: it names a secret');
    expect(o.text()).toMatch(/Not added: http:\/\/127\.0\.0\.1: /);
    expect(readSourcesFile(w.root).sources.filter((s) => s.on)).toHaveLength(1);
    put(w.home, 'Code/newthing/.git/HEAD');
    const next = await review(w);
    expect(next.fresh.map(sourceName)).toEqual(['Code/newthing']);
    expect(next.fresh[0]?.on).toBe(false);
    expect(next.text).toContain('is off until you turn it on');
    expect(readSourcesFile(w.root).sources.map((s) => s.at)).not.toContain('~/Documents/invoices');
  });

  it('drops an entry of a hand edited file that names a secret or a private address', () => {
    const w = ws();
    put(w.root, SOURCES_PATH, JSON.stringify({ schema: 'policyascode-sources/v1', sources: [{ kind: 'file', at: './.env', on: true }, { kind: 'website', at: 'http://10.0.0.1', on: true }, { kind: 'logs', at: '~/Documents', on: true }] }));
    const f = readSourcesFile(w.root);
    expect(f.sources).toEqual([]);
    expect(f.notes).toHaveLength(3);
  });

  it('refuses a name two sources share', () => {
    const w = ws();
    const file = { sources: [{ kind: 'folder' as const, at: './docs', product: 'all', on: false }, { kind: 'folder' as const, at: '~/docs', product: 'all', on: false }], removed: [] };
    const said: string[] = [];
    command(w.places, file, 'docs', (s) => said.push(s));
    expect(file.sources.some((s) => s.on)).toBe(false);
    expect(said).toEqual(['No source "docs".']);
    expect(handSource(w.places, 'owner/name', 'repo')).toHaveProperty('source.at', 'github:owner/name');
  });

  it('runs as a command: list, add, on and remove', async () => {
    const w = ws();
    const run = async (...args: string[]) => {
      const o = io();
      const code = await main(['sources', ...args, '--cwd', w.root], o, { sources: { places: w.places, env: {}, tty: false } });
      return { code, text: o.text() };
    };
    expect((await run('review')).code).toBe(1);
    expect((await run('add', 'bookly.example')).code).toBe(0);
    expect((await run('off', '1')).code).toBe(0);
    expect((await run('on', 'bookly.example')).text).toContain('[x]  bookly.example');
    expect((await run('add', '.env')).code).toBe(1);
    expect((await run('remove', '1')).code).toBe(0);
    expect((await run('nope')).code).toBe(1);
    expect(existsSync(join(w.root, SOURCES_PATH))).toBe(true);
  });
});
