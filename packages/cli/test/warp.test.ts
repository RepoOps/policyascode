import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { repoFromRemote } from '../src/commands/shared.js';
import { workCommand } from '../src/commands/work.js';
import { runWarpHook } from '../src/hook/warp.js';
import { factoryProposals } from '../src/plan/build/factory-file.js';
import { ofsFactory } from '../src/targets/ofs/index.js';
import { RECORD_PATH, readRecords } from '../src/work/record.js';
import type { WorkDeps } from '../src/work/run.js';
import { foldRun } from '../src/work/warp.js';
import { cleanup, cli, FIXTURES, policyFrom, tempDir } from './helpers.js';

// Every Warp answer and event here is a stand-in written from Warp's documents. None was captured from a live account.

const dirs: string[] = [];
const temp = () => { const d = tempDir(); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) cleanup(d); });

const POLICY = `---
policy: acme
---

# Rules

\`\`\`rules
- id: no-force
  match:
    action: code.branch.push
    when: args.force == true
  effect: deny
- id: ask-deploy
  match:
    action: shell.exec
    when: args.command.startsWith('deploy')
  effect: require_approval
  approvers: [role:owner]
- id: no-mail
  match:
    action: mcp.gmail.send_message
  effect: deny
- id: no-legal
  match:
    action: file.write
    when: glob(args.path, 'legal/**')
  effect: deny
\`\`\`
`;
const repo = (policy = POLICY) => { const d = temp(); writeFileSync(join(d, 'POLICY.md'), policy); return d; };
const ask = (dir: string, event: unknown) => JSON.parse(runWarpHook(typeof event === 'string' ? event : JSON.stringify(event), { projectDir: dir })) as { permission: string; agent_message?: string };
const tool = (tool_name: string, tool_input: unknown, more: object = {}) => ({ hook_event_name: 'preToolUse', tool_name, tool_input, ...more });

describe('hook warp', () => {
  it('always answers, so a strict source never reads silence as a denial', () => {
    const d = repo();
    for (const e of [{ hook_event_name: 'beforeShellExecution', command: 'ls', cwd: d }, tool('Shell', { command: 'git status' }), tool('Read', { file_path: 'README.md' }), tool('Grep', { pattern: 'x' }), tool('Task', {}), { hook_event_name: 'stop' }]) {
      expect(ask(d, e), JSON.stringify(e)).toEqual({ permission: 'allow' });
    }
  });
  it('denies what a rule denies, from either shell event', () => {
    const d = repo();
    expect(ask(d, { hook_event_name: 'beforeShellExecution', command: 'git push --force origin main', cwd: d })).toMatchObject({ permission: 'deny' });
    expect(ask(d, tool('Shell', { command: 'git push --force origin main' })).agent_message).toMatch(/no-force/);
    expect(ask(d, tool('ShellWrite', { input: 'git push --force origin main' })).permission).toBe('deny');
  });
  it('turns an approval rule into a denial that names the approvers', () => {
    const r = ask(repo(), tool('Shell', { command: 'deploy now' }));
    expect(r.permission).toBe('deny');
    expect(r.agent_message).toMatch(/role:owner/);
  });
  it('checks each file of an edit, a delete and a move', () => {
    const d = repo();
    const edit = (kind: string, file_path: string, move_to?: string) => ({ file_path, edits: [{ kind, file_path, ...(move_to ? { move_to } : {}) }] });
    expect(ask(d, tool('Write', edit('edit', 'src/a.ts'))).permission).toBe('allow');
    expect(ask(d, tool('Write', edit('create', 'legal/a.md'))).permission).toBe('deny');
    expect(ask(d, tool('Delete', { file_path: 'legal/a.md' })).permission).toBe('deny');
    expect(ask(d, tool('Write', edit('edit', 'src/a.ts', 'legal/a.md'))).permission).toBe('deny');
  });
  it('checks an MCP call against every server a rule names when Warp gives only an id', () => {
    const d = repo();
    expect(ask(d, { hook_event_name: 'beforeMCPExecution', tool_name: 'send_message', tool_input: '{}', mcp_server_id: 'a1' }).agent_message).toMatch(/no-mail/);
    expect(ask(d, tool('MCP:send_message', {})).permission).toBe('deny');
    expect(ask(d, tool('MCP:list_labels', {})).permission).toBe('allow');
    expect(ask(d, { hook_event_name: 'beforeMCPExecution', tool_name: 'send_message', tool_input: '{}', mcp_server_name: 'slack' }).permission).toBe('allow');
  });
  it('denies input it cannot read, and a policy it cannot read', () => {
    const d = repo();
    for (const e of ['not json', '', '[]', tool('Shell', {}), tool('Write', { edits: [{ kind: 'edit' }] }), { hook_event_name: 'beforeMCPExecution' }, tool('ShellWrite', {})]) expect(ask(d, e).permission, JSON.stringify(e)).toBe('deny');
    expect(ask(repo('---\npolicy: [\n---\n'), tool('Shell', { command: 'ls' })).permission).toBe('deny');
  });
  it('guards its own hooks file', () => {
    const d = repo();
    expect(ask(d, tool('Write', { file_path: '.policyascode/warp/hooks.json', edits: [] })).permission).toBe('deny');
  });
});

const withOrigin = (d: string, url = 'https://github.com/acme/app.git') => { spawnSync('git', ['init', '-q', d]); spawnSync('git', ['-C', d, 'remote', 'add', 'origin', url]); return d; };

describe('build --target warp and ofs', () => {
  it('reads the owner and name of a remote, and no credential in it', () => {
    expect(repoFromRemote('git@github.com:acme/app.git')).toEqual({ owner: 'acme', name: 'app', codeForge: 'github' });
    expect(repoFromRemote('https://user:secret@gitlab.com/group/sub/app')).toEqual({ owner: 'group/sub', name: 'app', codeForge: 'gitlab' });
    expect(repoFromRemote('ssh://git@host.example:22/acme/app.git')).toEqual({ owner: 'acme', name: 'app' });
    expect(repoFromRemote('C:\\repos\\app')).toBeUndefined();
  });
  it('writes a hook directory for a factory, and says it was not run in one', async () => {
    const d = withOrigin(repo());
    const r = await cli(['build', '--target', 'warp', '--cwd', d]);
    expect(r.code, r.err).toBe(0);
    const h = JSON.parse(readFileSync(join(d, '.policyascode/warp/hooks.json'), 'utf8')) as { version: number; hooks: Record<string, { command: string; failClosed: boolean }[]> };
    expect(h.version).toBe(1);
    expect(Object.keys(h.hooks)).toEqual(['beforeShellExecution', 'beforeMCPExecution', 'preToolUse']);
    for (const list of Object.values(h.hooks)) expect(list[0]).toMatchObject({ command: expect.stringMatching(/hook warp$/), failClosed: true });
    const rules = readFileSync(join(d, '.policyascode/warp/rules.md'), 'utf8');
    expect(rules).toContain('strict: true');
    expect(rules).toContain('"acme"');
    expect(r.out).toMatch(/has not been run inside a Warp factory/);
    expect(existsSync(join(d, '.cursor'))).toBe(false);
  });
  it('writes an Open Factory Spec tree the published schemas accept', async () => {
    const d = withOrigin(repo());
    const r = await cli(['build', '--target', 'ofs', '--cwd', d]);
    expect(r.code, r.err).toBe(0);
    const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
    for (const n of ['factory', 'worker', 'common', 'import']) ajv.addSchema(JSON.parse(readFileSync(join(FIXTURES, 'open-factory-spec', `${n}.schema.json`), 'utf8')) as object, `https://ofs.test/${n}.schema.json`);
    const ok = (n: string, v: unknown) => { const f = ajv.getSchema(`https://ofs.test/${n}.schema.json`)!; expect(f(v), JSON.stringify(f.errors)).toBe(true); };
    const factory = parse(readFileSync(join(d, '.policyascode/ofs/factory.yaml'), 'utf8')) as Record<string, never>;
    ok('factory', factory);
    expect(factory.hooks).toEqual([{ format: 'cursor', repository: { owner: 'acme', name: 'app' }, path: '.policyascode/warp', strict: true, onAsk: 'deny' }]);
    expect(JSON.stringify(factory)).toContain('ask-deploy');
    for (const w of ['foreman', 'builder']) ok('worker', parse(readFileSync(join(d, `.policyascode/ofs/workers/${w}/worker.md`), 'utf8').split('---\n')[1]!));
    expect(existsSync(join(d, 'factory.yaml'))).toBe(false);
    // Warp's own service: the same factory, with its version and its capital letters.
    const own = parse(readFileSync(join(d, '.policyascode/ofs-warp/factory.yaml'), 'utf8')) as object;
    expect(own).toEqual({ ...factory, schemaVersion: 'v1alpha1', codeForges: ['GITHUB'] });
    expect(readFileSync(join(d, '.policyascode/ofs-warp/workers/foreman/worker.md'), 'utf8')).toContain('workerRole: FOREMAN');
  });
  it('has no gate when no rule asks a person, and needs a remote', async () => {
    const p = policyFrom({ 'POLICY.md': POLICY.replace('require_approval\n  approvers: [role:owner]', 'deny') });
    expect(JSON.stringify(ofsFactory(p, { owner: 'a', name: 'b' }))).not.toContain('gates');
    const r = await cli(['build', '--target', 'ofs', '--cwd', repo()]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/origin/);
  });
});

describe('plan build reads a factory.yaml', () => {
  const FACTORY = `schemaVersion: v1alpha1
name: web
repositories: [{ owner: acme, name: app }]
blueprint:
  worker: foreman
  stages:
    scope: { worker: foreman, prompt: { file: prompts/scope.md }, to: build }
    build: { worker: builder, to: end }
    shared: { worker: acme/shared/checker, to: end }
`;
  it('proposes what the factory lacks, each with its source', () => {
    const r = factoryProposals('factory.yaml', FACTORY, 'acme/app', (f) => f === 'workers/foreman/worker.md');
    expect(r.proposals.map((p) => p.source)).toEqual(['factory.yaml#blueprint.stages.build.worker', 'factory.yaml#blueprint.stages.scope.prompt', 'factory.yaml#blueprint.gates', 'factory.yaml#hooks']);
    expect(r.proposals.find((p) => p.source.endsWith('gates'))!.kind).toBe('Owner');
    expect(r.note).toContain('stages scope, build, shared');
  });
  it('proposes nothing for a complete one, and asks for strict when it is missing', () => {
    const whole = `${FACTORY.replace('to: build }', 'to: build, gates: { ok: { prompt: x } } }')}hooks: [{ format: cursor, path: h, strict: true }]\n`;
    expect(factoryProposals('factory.yaml', whole, 'r', () => true).proposals).toEqual([]);
    expect(factoryProposals('factory.yaml', whole.replace(', strict: true', ''), 'r', () => true).proposals.map((p) => p.source)).toEqual(['factory.yaml#hooks.strict']);
  });
  it('leaves another kind of factory.yaml alone', () => {
    expect(factoryProposals('factory.yaml', 'a: [', 'r', () => true).proposals).toEqual([]);
    expect(factoryProposals('factory.yaml', 'name: x\n', 'r', () => true).proposals).toEqual([]);
  });
  it('puts the lines in the proposed plan', async () => {
    const d = repo('---\nspec: "0.2"\nfactory:\n  schema: factory/v1\n  sources: [repo]\n---\n\n# Policy\n');
    writeFileSync(join(d, 'factory.yaml'), FACTORY);
    const r = await cli(['plan', 'build', '--cwd', d]);
    expect(r.code, r.err).toBe(0);
    const text = readFileSync(join(d, 'openspec/changes/proposed-plan/tasks.md'), 'utf8');
    expect(text).toContain('From the factory definition');
    expect(text).toContain('(source: factory.yaml#hooks)');
  });
});

const KEY = 'wk-stand-in-key';
const T0 = Date.parse('2027-01-02T12:00:00Z');

function plan(): string {
  const d = withOrigin(repo('# Notes\n'));
  spawnSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  mkdirSync(join(d, 'openspec/changes/wp-1'), { recursive: true });
  writeFileSync(join(d, 'openspec/changes/wp-1/tasks.md'), '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n- [ ] 1.2 Owner: pick the name\n');
  return d;
}
const git: WorkDeps['git'] = (cwd, args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); return { status: r.status ?? 1, stdout: r.stdout ?? '' }; };
const deps: WorkDeps = { git, spawn: async () => { throw new Error('no worker starts here'); }, now: () => T0, pid: 1 };

type Answer = [number, unknown] | Error;
function warp(answers: Record<string, Answer | Answer[]>) {
  const calls: { at: string; init: RequestInit }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const at = `${init.method} ${url.replace('https://app.warp.dev/api/v1', '').split('?')[0]}`;
    calls.push({ at, init });
    const a = answers[at];
    const one = Array.isArray(a) && (Array.isArray(a[0]) || a[0] instanceof Error) ? (a as Answer[]).shift() : (a as Answer | undefined);
    if (!one) throw new Error(`no stand-in for ${at}`);
    if (one instanceof Error) throw one;
    return new Response(JSON.stringify(one[1]), { status: one[0] });
  };
  return { calls, fetch };
}
async function work(d: string, action: string, f: ReturnType<typeof warp>, more: object = {}, env: Record<string, string> = { WARP_API_KEY: KEY }) {
  const out: string[] = [];
  const io = { out: (s: string) => { out.push(s); }, err: (s: string) => { out.push(s); } };
  const code = await workCommand({ cwd: d, io, sub: 'warp', action, noGithubChecks: true, ...(action === 'send' ? { tasks: ['wp-1 1.1'], factory: 'fac_1' } : {}), ...more } as never, deps, undefined, undefined, { warp: { env, fetch: f.fetch } });
  const text = out.join('\n');
  expect(text).not.toContain(KEY);
  return { code, text };
}
const HOLDS: Answer = [200, { repositories: [{ owner: 'acme', repo: 'app' }] }];
const usage = (usd: number) => ({ request_usage: { inference_cost_usd: usd, compute_cost_usd: 0.1, total_tokens: 100, model_token_usage: [{ model_id: 'm', total_tokens: 100 }] } });
const pull = (status: string) => ({ artifacts: [{ artifact_type: 'PULL_REQUEST', data: { url: 'https://github.com/acme/app/pull/7', branch: 'worker/x', status } }] });
const ended = (status = 'merged') => ({ run_id: 'r1', state: 'SUCCEEDED', started_at: '2027-01-02T12:00:00Z', finished_at: '2027-01-02T12:30:00Z', session_link: 'https://app.warp.dev/s/1', ...usage(1), ...pull(status) });
const sentFile = (d: string) => join(d, '.git/policyascode/warp-runs.json');
const START = { 'GET /factory/fac_1': HOLDS, 'POST /factory/fac_1/runs': [201, { run_id: 'r1', run_url: 'https://app.warp.dev/r/1' }] as Answer };

describe('work warp', () => {
  it('shows the text and calls nothing without --go', async () => {
    const d = plan();
    const f = warp({});
    const r = await work(d, 'send', f, {}, {});
    expect(r.code, r.text).toBe(0);
    expect(f.calls).toEqual([]);
    expect(r.text).toContain('acme/app');
    expect(r.text).toMatch(/not been run against a live Warp account/);
    expect(r.text).not.toContain('your own git worktree');
  });
  it('sends one task once, with the key in the header only', async () => {
    const d = plan();
    const f = warp(START);
    const r = await work(d, 'send', f, { go: true });
    expect(r.code, r.text).toBe(0);
    expect(f.calls.map((c) => c.at)).toEqual(['GET /factory/fac_1', 'POST /factory/fac_1/runs']);
    expect((f.calls[1]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(f.calls[1]!.init.body as string)).toMatchObject({ ticket_ref: 'policyascode:wp-1-1.1' });
    expect(readFileSync(sentFile(d), 'utf8')).not.toContain(KEY);
    const again = await work(d, 'send', f, { go: true });
    expect(again.code).toBe(1);
    expect(f.calls).toHaveLength(2);
  });
  it('needs a key, a task for an agent, and a factory that holds the repo', async () => {
    const d = plan();
    expect((await work(d, 'send', warp({}), { go: true }, {})).text).toContain('WARP_API_KEY');
    expect((await work(d, 'send', warp({}), { go: true, tasks: ['wp-1 1.2'] })).code).toBe(1);
    const f = warp({ 'GET /factory/fac_1': [200, { repositories: [] }] });
    expect((await work(d, 'send', f, { go: true })).text).toMatch(/does not hold acme\/app/);
    expect(f.calls).toHaveLength(1);
  });
  it('frees the task when Warp refuses, and holds it when nobody knows', async () => {
    const d = plan();
    const refused = await work(d, 'send', warp({ ...START, 'POST /factory/fac_1/runs': [402, { type: 'https://x/errors/insufficient_credits', detail: 'secret text' }] }), { go: true });
    expect(refused.text).toContain('402 (insufficient_credits)');
    expect(refused.text).not.toContain('secret text');
    const lost = await work(d, 'send', warp({ ...START, 'POST /factory/fac_1/runs': new Error('reset') }), { go: true });
    expect(lost.text).toMatch(/not known if a run started/);
    const f = warp(START);
    expect((await work(d, 'send', f, { go: true })).code).toBe(1);
    expect(f.calls.filter((c) => c.at.startsWith('POST'))).toHaveLength(0);
  });
  it('records the result and the cost of the run and its children', async () => {
    const d = plan();
    await work(d, 'send', warp(START), { go: true });
    const kids: Answer = [200, { runs: [{ run_id: 'r2', ...usage(2) }], page_info: { has_next_page: false } }];
    const going = warp({ 'GET /agent/runs/r1': [200, { run_id: 'r1', state: 'BLOCKED' }], 'GET /agent/runs': kids });
    expect((await work(d, 'sync', going)).text).toContain('waits for a person');
    expect(existsSync(join(d, RECORD_PATH))).toBe(false);
    const open = { 'GET /agent/runs/r1': [200, ended('open')] as Answer, 'GET /agent/runs': kids };
    expect((await work(d, 'sync', warp(open))).code).toBe(0);
    await work(d, 'sync', warp(open)); // the same answer adds no line
    expect(readFileSync(join(d, RECORD_PATH), 'utf8').trim().split('\n')).toHaveLength(1);
    await work(d, 'sync', warp({ ...open, 'GET /agent/runs/r1': [200, ended()] }));
    const records = readRecords(join(d, RECORD_PATH)).records;
    const last = records[records.length - 1]!;
    expect(last).toMatchObject({ outcome: 'merged', costUsd: 3.2, costEstimated: false, endedAt: '2027-01-02T12:30:00.000Z', outside: { system: 'warp', runId: 'r1', totalTokens: 200, runs: 2 } });
    expect(JSON.parse(readFileSync(sentFile(d), 'utf8'))).toEqual([]);
    expect((await work(d, 'sync', warp({}))).text).toContain('no task');
  });
  it('marks a cost that may be short, and never makes one up', () => {
    expect(foldRun(ended(), [{ run_id: 'r2' }])).toMatchObject({ costUsd: 1.1, costPartial: true });
    expect(foldRun({ run_id: 'r1', state: 'FAILED' }, [])).toMatchObject({ costUsd: null, done: true, totalTokens: null });
  });
  it('takes --factory on work warp only', async () => {
    expect((await cli(['work', 'run', '--factory', 'x'])).code).toBe(1);
  });
});
