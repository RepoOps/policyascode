import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { planCommand } from '../src/commands/plan.js';
import { dayStart, sessionRecordCommand, type SessionRecordOptions } from '../src/commands/session-record.js';
import { workCommand } from '../src/commands/work.js';
import { readFactory } from '../src/plan/page/factory.js';
import { comparePeriods } from '../src/work/compare.js';
import { computeMeasures } from '../src/work/measures.js';
import { readRecords, RECORD_PATH } from '../src/work/record.js';
import { refsIn, sessionTotals, setHooks } from '../src/work/session-record.js';
import { cleanup, cli, tempDir } from './helpers.js';

// Made up logs that hold only the shape the reader takes. The text fields say SECRET so a test can show none of it is kept.
const at = (m: number) => new Date(Date.parse('2026-12-31T10:00:00Z') + m * 60_000).toISOString();
const lines = (rows: object[]) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
const reply = (id: string, minute: number, cwd: string, out: number, extra: object = {}) => ({
  type: 'assistant', sessionId: 's1', cwd, gitBranch: 'build/wp-1-2.3', entrypoint: 'claude-vscode', timestamp: at(minute), ...extra,
  message: { id, model: 'claude-sonnet-x', content: [{ type: 'text', text: 'SECRET reply' }], usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: out } },
});

function world(cost = true) {
  const home = tempDir();
  const root = tempDir();
  spawnSync('git', ['init', '-q', '-b', 'main', root]);
  mkdirSync(join(root, 'openspec', 'changes', 'wp-1-thing'), { recursive: true });
  writeFileSync(join(root, 'openspec', 'changes', 'wp-1-thing', 'tasks.md'), '- [ ] 2.3 Agent: do it (done when done)\n- [ ] 2.4 Agent: more (done when done)\n');
  const proj = join(home, '.claude', 'projects', 'p');
  const session = join(proj, 's1.jsonl');
  const agent = join(proj, 's1', 'subagents', 'agent-a1.jsonl');
  mkdirSync(join(proj, 's1', 'subagents'), { recursive: true });
  writeFileSync(session, lines([
    { type: 'user', sessionId: 's1', cwd: root, timestamp: at(0), message: { role: 'user', content: 'SECRET prompt wp-1 2.4' } },
    { type: 'session-owner', sessionId: 's1', organizationUuid: 'org-9' },
    // one response written twice
    reply('m1', 1, root, 20), reply('m1', 1, root, 20), reply('m2', 30, root, 7),
    { type: 'pr-link', sessionId: 's1', prNumber: 5, prUrl: 'https://github.com/o/r/pull/5', prRepository: 'o/r', timestamp: at(31) },
    ...(cost ? [{ type: 'cost-state', sessionId: 's1', totalCostUSD: 1.5, hasUnknownModelCost: false }] : []),
  ]));
  writeFileSync(agent, lines([reply('m3', 2, root, 3, { isSidechain: true, agentId: 'a1' })]));
  writeFileSync(agent.replace('.jsonl', '.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'SECRET task', finished: true }));
  const out: string[] = [];
  const err: string[] = [];
  const run = (o: Partial<SessionRecordOptions> & Pick<SessionRecordOptions, 'action'>, stdin = '') =>
    sessionRecordCommand({ cwd: root, io: { out: (l) => out.push(l), err: (l) => err.push(l) }, ...o } as SessionRecordOptions, { home, script: '/x/cli.js', stdin: () => stdin });
  const file = join(root, RECORD_PATH);
  return { home, root, session, agent, run, file, out, err, done: () => { cleanup(home); cleanup(root); } };
}

describe('recording sessions', () => {
  it('records nothing until it is turned on, and stops when turned off', () => {
    const w = world();
    const stop = JSON.stringify({ hook_event_name: 'Stop', transcript_path: w.session });
    w.run({ action: 'hook', assistant: 'claude-code' }, stop);
    expect(readRecords(w.file).sessions).toHaveLength(0);
    w.run({ action: 'on' });
    const hooks = JSON.parse(readFileSync(join(w.home, '.claude', 'settings.json'), 'utf8')).hooks;
    expect(Object.keys(hooks).sort()).toEqual(['SessionEnd', 'Stop', 'SubagentStop']);
    w.run({ action: 'hook', assistant: 'claude-code' }, stop);
    w.run({ action: 'hook', assistant: 'claude-code' }, JSON.stringify({ hook_event_name: 'SubagentStop', transcript_path: w.session, agent_transcript_path: w.agent }));
    expect(readRecords(w.file).sessions.map((s) => s.runId)).toEqual(['claude-code:s1', 'claude-code:s1:a1']);
    w.run({ action: 'off' });
    expect(JSON.parse(readFileSync(join(w.home, '.claude', 'settings.json'), 'utf8')).hooks).toBeUndefined();
    w.done();
  });

  it('imports a day, once, with the figures and no message text', () => {
    const w = world();
    expect(w.run({ action: 'import', since: '2026-12-30', until: '2027-01-01' })).toBe(0);
    const [main, sub] = readRecords(w.file).sessions;
    expect(main).toMatchObject({
      kind: 'interactive', assistant: 'claude-code', organization: 'org-9', sessionId: 's1', parentSessionId: null, model: 'claude-sonnet-x', turns: 2,
      tokens: { new: 20, cached: 200, cacheWritten: 10, output: 27 }, startedAt: at(0), endedAt: at(31), durationMs: 31 * 60_000,
      taskRefs: ['wp-1 2.3', 'wp-1 2.4'], pullRequests: [{ number: 5 }], result: 'pull-request', costUsd: 1.5, costSource: 'assistant',
    });
    expect(sub).toMatchObject({ kind: 'agent', agentId: 'a1', agentType: 'Explore', parentSessionId: 's1', costUsd: null, costSource: null });
    expect(readFileSync(w.file, 'utf8')).not.toContain('SECRET');
    const before = readFileSync(w.file, 'utf8');
    w.run({ action: 'import', since: '2026-12-30' });
    expect(readFileSync(w.file, 'utf8')).toBe(before);
    w.done();
  });

  it('prices only from a configured price, and never adds a subagent to a reported session figure', () => {
    const w = world(false);
    w.run({ action: 'import', since: '2026-12-30' });
    expect(readRecords(w.file).sessions.map((s) => s.costUsd)).toEqual([null, null]);
    writeFileSync(join(w.root, 'POLICY.md'), '---\npolicy: t\nspec: "0.2"\nmodels:\n  schema: models/v1\n  prices:\n    - model: claude-sonnet-x\n      date: "2026-01-01"\n      per_million: { new: 1, cached: 0.1, cache_written: 1, output: 10 }\n---\n# t\n');
    w.run({ action: 'import', since: '2026-12-30' });
    const priced = readRecords(w.file).sessions;
    expect(priced[0]).toMatchObject({ costSource: 'price' });
    expect(priced[0]!.costUsd).toBeGreaterThan(0);
    const reported = [{ ...priced[0]!, costSource: 'assistant' as const, costUsd: 2 }, priced[1]!];
    expect(sessionTotals(reported).costUsd).toBe(2);
    w.done();
  });

  it('keeps sessions out of the worker measures and labels them on the page', () => {
    const w = world();
    w.run({ action: 'import', since: '2026-12-30' });
    const r = readRecords(w.file);
    expect(r.records).toHaveLength(0);
    expect(computeMeasures(r.records).runs).toBe(0);
    const f = readFactory(w.root);
    expect(f.runs).toHaveLength(0);
    expect(f.sessions?.map((s) => s.source)).toEqual(['agent, claude-code', 'interactive, claude-code']);
    expect(JSON.stringify(f)).not.toContain('org-9');
    w.done();
  });

  it('reads a Droid session and its calling session', () => {
    const w = world();
    const dir = join(w.home, '.factory', 'sessions', 'f');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'd1.jsonl'), lines([
      { type: 'session_start', id: 'd1', cwd: w.root, callingSessionId: 'd0', organizationId: 'org-d', title: 'SECRET', timestamp: at(0) },
      { type: 'message', timestamp: at(4), message: { role: 'assistant', content: 'SECRET' } },
    ]));
    writeFileSync(join(dir, 'd1.settings.json'), JSON.stringify({ model: 'm-d', tokenUsage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4, factoryCredits: 9 } }));
    w.run({ action: 'import', since: '2026-12-30' });
    expect(readRecords(w.file).sessions.find((s) => s.assistant === 'droid')).toMatchObject({ kind: 'agent', parentSessionId: 'd0', model: 'm-d', factoryCredits: 9, costUsd: null, organization: 'org-d', tokens: { new: 1, cached: 3, cacheWritten: 4, output: 2 } });
    w.done();
  });

  it('leaves settings it cannot read alone', () => {
    const dir = tempDir();
    const file = join(dir, 'settings.json');
    writeFileSync(file, '// mine\n{}');
    expect(setHooks(file, 'node x work record hook droid', true)).toBe('unreadable');
    expect(readFileSync(file, 'utf8')).toBe('// mine\n{}');
    cleanup(dir);
  });

  it('matches task ids as the plan writes them', () => {
    expect(refsIn('build/wp-1-2.3', ['wp-1 2.3', 'wp-1 2.33', 'wp-11 2.3'])).toEqual(['wp-1 2.3']);
    expect(refsIn('wp-1 2.3 and 2.4.', ['wp-1 2.3', 'wp-1 2.4'])).toEqual(['wp-1 2.3', 'wp-1 2.4']);
  });

  it('reads a date as the start of that day, and refuses one that is not a date', () => {
    expect(dayStart('2026-12-31')).toBe(new Date(2026, 11, 31).getTime());
    expect(dayStart('2026-02-30')).toBeNull();
    expect(dayStart('yesterday')).toBeNull();
  });

  it('is reached from the command line', async () => {
    const r = await cli(['work', 'record', 'sideways']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('work record takes');
    expect((await cli(['work', 'plan', '--since', '2026-01-01'])).err).toContain('work record on');
  });
});

describe('worker runs on the page', () => {
  it('shows a line `work` wrote, with a cost it did not report left blank', () => {
    const w = world();
    mkdirSync(join(w.root, 'openspec', 'factory'), { recursive: true });
    writeFileSync(w.file, lines([{ schema: 'policyascode-factory-run/v1', runId: 'r1', taskRef: 'wp-1 2.3', repo: 'app', startedAt: at(0), endedAt: at(12), outcome: 'merged', vendor: 'anthropic' }]));
    const f = readFactory(w.root);
    expect(f.skipped).toBe(0);
    expect(f.runs).toMatchObject([{ task: 'wp-1 2.3', outcome: 'finished', minutes: 12, costUnknown: true }]);
    w.done();
  });
});

describe('a period against the one before', () => {
  const now = Date.parse('2026-12-31T00:00:00Z');
  const history = {
    added: { a: '2026-12-25T00:00:00Z', b: '2026-12-10T00:00:00Z' }, addedBy: {}, removed: {},
    finished: { a: { at: '2026-12-27T00:00:00Z', sha: 'x', subject: '' }, b: { at: '2026-12-20T00:00:00Z', sha: 'y', subject: '' }, c: { at: '2026-12-19T00:00:00Z', sha: 'z', subject: '' } },
  };
  const pulls = [{ repo: 'r', number: 1, createdAt: '2026-12-30T00:00:00Z', mergedAt: '2026-12-30T06:00:00Z' }];

  it('counts and times both periods', () => {
    const c = comparePeriods({ days: 7, now, history, pulls });
    expect(c.current.pulls).toEqual({ merged: 1, medianHours: 6, meanHours: 6 });
    expect(c.current.tasks).toMatchObject({ closed: 1, timed: 1, medianDays: 2 });
    expect(c.previous.pulls).toEqual({ merged: 0, medianHours: null, meanHours: null });
    expect(c.previous.tasks).toMatchObject({ closed: 2, timed: 1, medianDays: 10 });
    expect(comparePeriods({ days: 7, now, history: null, pulls: null }).current).toMatchObject({ pulls: null, tasks: null });
  });

  it('is printed by work measures', async () => {
    const w = world();
    const out: string[] = [];
    const gh = { openPrCount: () => 0, openPrNames: () => false, greenOnMain: () => true, mergedPulls: () => pulls };
    const code = await workCommand({ cwd: w.root, sub: 'measures', compare: 7, io: { out: (l) => out.push(l), err: (l) => out.push(l) } }, { git: () => ({ status: 1, stdout: '' }), spawn: async () => ({ code: 0, timedOut: false }), now: () => now, pid: 1 }, gh);
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('pull requests merged: 1');
    w.done();
  });
});

describe('plan page --out', () => {
  it('takes an absolute path', async () => {
    const w = world();
    const elsewhere = tempDir();
    const to = join(elsewhere, 'page.html');
    const code = await planCommand({ cwd: w.root, sub: 'page', out: to, io: { out: () => {}, err: () => {} } });
    expect(code).toBe(0);
    expect(readFileSync(to, 'utf8')).toContain('policyascode plan page');
    w.done();
    cleanup(elsewhere);
  });
});
