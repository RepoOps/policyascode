import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { places, type Places } from '../sources/places.js';
import { command, findSource, listLines, reviewSources, type ReviewAnswers } from '../sources/review.js';
import { buildFromSources, buildLines } from '../sources/build.js';
import { applyInterview } from '../sources/answers.js';
import { interview, readInterview } from '../sources/interview.js';
import { applyKept, draftFlow } from '../sources/plan-flow.js';
import { readSources, type ReadDeps } from '../sources/read.js';
import { offerWebsites, readSourcesFile, SOURCES_PATH, writeSourcesFile } from '../sources/store.js';
import { sourceName, type Source } from '../sources/types.js';
import { answersPrompter, consolePrompter, screenPrompter, SetupStopped, type Prompter } from '../setup/prompter.js';
import { planRoot } from './plan.js';
import type { CommandOptions } from './shared.js';

export const SOURCE_SUBS = ['review', 'list', 'add', 'on', 'off', 'remove', 'read', 'build', 'interview', 'draft'] as const;
export type SourceSub = (typeof SOURCE_SUBS)[number];

export interface SourcesOptions extends CommandOptions {
  sub: SourceSub;
  args: string[];
  yes?: boolean;
  answers?: string;
  /** Seams for a test. */
  prompter?: Prompter;
  places?: Partial<Omit<Places, 'root'>>;
  tty?: boolean;
  env?: Record<string, string | undefined>;
  reader?: Pick<ReadDeps, 'gh' | 'web' | 'fetchers' | 'today'>;
}

/** The `sources` object of an answers file. */
export function reviewAnswers(raw: unknown): ReviewAnswers {
  const o = (raw ?? {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
  const out: ReviewAnswers = {};
  for (const k of ['on', 'off', 'add', 'remove'] as const) {
    const v = list(o[k]);
    if (v) out[k] = v;
  }
  return out;
}

export function readAnswers(cwd: string, file: string): Record<string, unknown> | string {
  const path = resolve(cwd, file);
  if (!existsSync(path)) return `the answers file ${file} does not exist`;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return `the answers file ${file} must hold an object`;
    return raw as Record<string, unknown>;
  } catch (e) {
    return `the answers file ${file} is not valid JSON: ${(e as Error).message}`;
  }
}

/** `policyascode sources`: what the plan is built from. Lists names only; opens no source. */
export async function sourcesCommand(opts: SourcesOptions): Promise<number> {
  const { io } = opts;
  const root = planRoot(opts.cwd);
  const p = places(root, opts.places);
  if (opts.sub === 'review') {
    const nonInteractive = Boolean(opts.yes || opts.answers !== undefined);
    let answers: Record<string, unknown> = {};
    if (opts.answers !== undefined) {
      const got = readAnswers(opts.cwd, opts.answers);
      if (typeof got === 'string') { io.err(`error: ${got}`); return 1; }
      answers = got;
    }
    const tty = opts.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!opts.prompter && !nonInteractive && !tty) {
      io.err('error: sources asks questions, and there is no terminal. Run policyascode sources list, or give --answers <file>.');
      return 1;
    }
    const prompter = opts.prompter ?? (nonInteractive ? answersPrompter(answers) : io.screen ? screenPrompter(io.screen) : consolePrompter());
    try {
      await reviewSources({ places: p, io, prompter, nonInteractive, answers: reviewAnswers(answers.sources), env: opts.env ?? process.env });
    } catch (e) {
      if (!(e instanceof SetupStopped)) throw e;
      io.out('Stopped. Nothing was written.');
    } finally {
      prompter.close?.();
    }
    return 0;
  }
  const file = readSourcesFile(root);
  for (const n of file.notes) io.err(`warning: ${n}`);
  if (opts.sub === 'list') {
    if (!file.sources.length) io.out(`No sources yet (${SOURCES_PATH}). Run: policyascode sources`);
    for (const l of listLines(file.sources)) io.out(l);
    return 0;
  }
  if (opts.sub === 'interview' || opts.sub === 'draft') {
    const tty = opts.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    let answers: Record<string, unknown> = {};
    if (opts.answers !== undefined) {
      const got = readAnswers(opts.cwd, opts.answers);
      if (typeof got === 'string') { io.err(`error: ${got}`); return 1; }
      answers = got;
    } else if (!opts.prompter && !tty) {
      io.err(`error: sources ${opts.sub} asks questions, and there is no terminal. Give --answers <file>.`);
      return 1;
    }
    const prompter = opts.prompter ?? (opts.answers !== undefined ? answersPrompter(answers) : io.screen ? screenPrompter(io.screen) : consolePrompter());
    try {
      if (opts.sub === 'interview') await applyInterview(root, await interview(root, prompter), prompter, io.out);
      else {
        const readings = await readSources({ places: p, env: opts.env ?? process.env, ...(opts.reader ?? {}) }, file.sources, file.removed);
        if (!readings.length) { io.out('No source is on, so there is nothing to draft from. Run: policyascode sources'); return 0; }
        applyKept(root, await draftFlow({ root, prompter, io, readings, answers: readInterview(root) ?? {}, assistant: false, again: 'policyascode sources draft' }), io);
      }
    } catch (e) {
      if (!(e instanceof SetupStopped)) throw e;
      io.out('Stopped.');
    } finally {
      prompter.close?.();
    }
    return 0;
  }
  if (opts.sub === 'build') {
    const built = await buildFromSources({ places: p, env: opts.env ?? process.env, ...(opts.reader ?? {}) });
    if (!built.readings.length) io.out('No source is on, so nothing was read. Run: policyascode sources');
    for (const l of buildLines(built)) io.out(l);
    return 0;
  }
  if (opts.sub === 'read') {
    const readings = await readSources({ places: p, env: opts.env ?? process.env, ...(opts.reader ?? {}) }, file.sources, file.removed);
    if (!readings.length) io.out('No source is on, so nothing was read. Run: policyascode sources');
    for (const r of readings) {
      io.out(`${sourceName(r.source)}: ${r.figures.map((f) => `${f.name} ${f.value}`).join('; ') || 'nothing read'}`);
      for (const n of r.notes) io.out(`  note: ${n}`);
    }
    const offered = offerWebsites(root, readings.flatMap((r) => r.websites.map((url) => ({ url, product: r.source.product }))));
    for (const s of offered) io.out(`Found a website named there: ${sourceName(s)}. It is off. To read it: policyascode sources on ${sourceName(s)}`);
    return 0;
  }
  if (!opts.args.length) { io.err(`error: name what to ${opts.sub}: policyascode sources ${opts.sub} <number, name, path or address>`); return 1; }
  let failed = false;
  const say = (s: string) => {
    if (/^(Not added|No source)/.test(s)) failed = true;
    io.out(s);
  };
  if (opts.sub === 'add') command(p, file, `add ${opts.args.join(' ')}`, say);
  else if (opts.sub === 'remove') command(p, file, `remove ${opts.args.join(' ')}`, say);
  else {
    for (const a of opts.args) {
      const n = findSource(file.sources, a);
      if (n < 0) say(`No source "${a}".`);
      else (file.sources[n] as Source).on = opts.sub === 'on';
    }
    for (const l of listLines(file.sources)) io.out(l);
  }
  writeSourcesFile(root, file);
  return failed ? 1 : 0;
}
