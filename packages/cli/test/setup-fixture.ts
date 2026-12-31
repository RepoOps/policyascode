import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeGit } from './sources-fixture.js';
import type { Collaborator, Permission } from '../src/roles/index.js';
import type { PullRequestChange, PullRequestOpener, RolesGithub } from '../src/roles/github.js';
import { answersPrompter, SetupStopped, type Prompter } from '../src/setup/prompter.js';
import type { WorkDeps } from '../src/work/run.js';

/** A GitHub that answers from a table, so a setup test makes no call. */
export const gh = (login: string | null, people: Record<string, Permission> | null): RolesGithub => ({
  currentLogin: () => login,
  collaborators: () => (people ? Object.entries(people).map(([l, permission]): Collaborator => ({ login: l, permission })) : null),
});

export const pulls = (): PullRequestOpener & { made: PullRequestChange[] } => {
  const made: PullRequestChange[] = [];
  return { made, open: (_c, change) => (made.push(change), { url: 'https://github.com/o/r/pull/1' }) };
};

export const sink = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, text: () => out.join('\n'), errText: () => err.join('\n') };
};

/** A machine of 16 cores and 48 GB, so the worker count does not depend on the one the test runs on. */
export const MACHINE = () => ({ cores: 16, memoryTotalMb: 49152, memoryFreeMb: 40000 });

/** An assistant that prints one result line, so the floor probe runs with no real assistant and no network. */
export const fakeWork = (calls: string[] = []): WorkDeps => ({
  git: () => ({ status: 1, stdout: '' }),
  spawn: async (command, args, o) => {
    calls.push(`${command} ${args.join(' ')}`);
    writeFileSync(o.logFile, `${JSON.stringify({ type: 'result', model: 'haiku', num_turns: 1, total_cost_usd: 0.012, usage: { input_tokens: 3, cache_read_input_tokens: 20000, cache_creation_input_tokens: 60000, output_tokens: 4 } })}\n`);
    return { code: 0, timedOut: false };
  },
  now: () => Date.parse('2026-12-30T12:00:00Z'),
  pid: 1,
});

/** Discovery for a test: no user folder to look through, nothing beside the project, and a git that answers from a table. */
export const PLACES = (remotes: Record<string, string> = {}) => ({ home: join(tmpdir(), 'policyascode-no-home', 'user'), git: fakeGit(remotes) });

/** A prompter that records each key it is asked and answers from a table, then the default. */
export function scripted(answers: Record<string, unknown> = {}, stopAt?: string): Prompter & { asked: string[] } {
  const inner = answersPrompter(answers);
  const asked: string[] = [];
  const guard = (key: string) => {
    asked.push(key);
    if (key === stopAt) throw new SetupStopped();
  };
  return { asked, confirm: (k, q, d) => (guard(k), inner.confirm(k, q, d)), ask: (k, q, d) => (guard(k), inner.ask(k, q, d)) };
}


/** Like scripted, and it keeps the text of each question by key, so a test can read what a member was offered. */
export function recording(answers: Record<string, unknown> = {}): Prompter & { asked: string[]; text: Record<string, string> } {
  const inner = answersPrompter(answers);
  const asked: string[] = [];
  const text: Record<string, string> = {};
  const note = (k: string, q: string) => {
    asked.push(k);
    text[k] = q;
  };
  return { asked, text, confirm: (k, q, d) => (note(k, q), inner.confirm(k, q, d)), ask: (k, q, d) => (note(k, q), inner.ask(k, q, d)) };
}

/** Makes a folder a git repository as far as setup looks, which otherwise asks before it writes outside one. */
export function asRepo(dir: string): string {
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  }
  return dir;
}
