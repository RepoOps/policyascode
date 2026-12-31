import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, type MainDeps } from '../src/cli.js';
import { PROPOSAL_MARK } from '../src/plan/build/build.js';
import { sentryIssues } from '../src/plan/build/connectors/errors.js';
import type { Fetchers, GhApi } from '../src/plan/build/types.js';
import { buildData } from '../src/plan/page/model.js';
import { defaultLayout } from '../src/plan/page/layout.js';
import { readPlan } from '../src/plan/tasks.js';
import { cleanup, tempDir } from './helpers.js';
import { planFolder } from './plan-fixture.js';

const put = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const policy = (sources: string[]) => `---\nspec: "0.2"\nfactory:\n  schema: factory/v1\n  sources: [${sources.join(', ')}]\n---\n\n# Policy\n`;

/** A gh that answers from fixtures and counts every call, so a test can say what was never asked. */
function fakeGh(): GhApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    orgRepos: (o) => { calls.push(`org ${o}`); return ['acme/app', 'acme/api']; },
    issues: (r) => { calls.push(`issues ${r}`); return r === 'acme/app' ? [{ number: 12, title: 'Login fails on Safari', url: 'https://x/12', labels: ['bug'] }] : []; },
    pulls: (r) => { calls.push(`pulls ${r}`); return r === 'acme/app' ? [{ number: 5, title: 'Add rate limit', url: 'https://x/5', labels: [], draft: true }] : []; },
    runs: (r) => { calls.push(`runs ${r}`); return [
      { name: 'test', conclusion: 'failure', url: 'https://x/run/1', branch: 'main', createdAt: '2026-12-29T10:00:00Z' },
      { name: 'test', conclusion: 'success', url: 'https://x/run/0', branch: 'main', createdAt: '2026-12-28T10:00:00Z' },
      { name: 'lint', conclusion: 'success', url: 'https://x/run/2', branch: 'main', createdAt: '2026-12-29T10:00:00Z' },
    ]; },
    deployments: (r) => { calls.push(`deployments ${r}`); return [{ environment: 'production', createdAt: '2026-12-20T00:00:00Z', state: 'success' }]; },
  };
}

async function run(dir: string, args: string[], deps: MainDeps = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(['plan', 'build', ...args, '--cwd', dir], { out: (l) => out.push(l), err: (l) => err.push(l) }, deps);
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const deps = (fetchers: Fetchers, env: Record<string, string> = {}): MainDeps => ({ planBuild: { fetchers, env, today: '2026-12-30' } });
const proposed = (dir: string, n = '') => join(dir, 'openspec', 'changes', `proposed-plan${n}`, 'tasks.md');

describe('plan build', () => {
  it('turns a repo with only issues and a README into a plan with a source on every line', async () => {
    const dir = tempDir();
    try {
      put(dir, 'README.md', '# App\n\n## Roadmap\n\n- Add single sign on\n- Export to CSV\n\n## Notes\n\n- [ ] write the install guide\n');
      const gh = fakeGh();
      const r = await run(dir, ['--repos', 'acme/app'], deps({ gh }));
      expect(r.code).toBe(0);
      const text = readFileSync(proposed(dir), 'utf8');
      expect(text.startsWith(PROPOSAL_MARK)).toBe(true);
      const lines = text.split('\n').filter((l) => l.startsWith('- [ ]'));
      expect(lines.length).toBe(5);
      for (const l of lines) expect(l).toMatch(/\(source: \S.*\)$/);
      expect(text).toContain('Resolve issue #12: Login fails on Safari (source: gh issue acme/app#12)');
      expect(text).toContain('Get pull request #5 landed: Add rate limit (draft) (source: gh pr acme/app#5)');
      expect(text).toContain('Add single sign on (source: README.md:5)');
      expect(text).not.toMatch(/[\u2013\u2014\u2018\u2019\u201c\u201d]/);
    } finally { cleanup(dir); }
  });

  it('is not counted as accepted work until a person deletes the marker', async () => {
    const dir = planFolder();
    try {
      put(dir, 'README.md', '## Roadmap\n\n- Add single sign on\n');
      const before = readPlan(dir).length;
      await run(dir, [], deps({}));
      expect(readPlan(dir).length).toBe(before);
      const f = proposed(dir);
      writeFileSync(f, readFileSync(f, 'utf8').replace(`${PROPOSAL_MARK}\n`, ''));
      expect(readPlan(dir).length).toBe(before + 1);
    } finally { cleanup(dir); }
  });

  it('never changes a line the plan has, and a second run writes nothing new', async () => {
    const dir = planFolder();
    try {
      put(dir, 'README.md', '## Roadmap\n\n- Add single sign on\n');
      const existing = readFileSync(join(dir, 'openspec/changes/wp-1-first/tasks.md'), 'utf8');
      await run(dir, [], deps({}));
      const first = readFileSync(proposed(dir), 'utf8');
      const again = await run(dir, [], deps({}));
      expect(readFileSync(proposed(dir), 'utf8')).toBe(first);
      expect(again.out).toContain('wrote openspec/changes/proposed-plan/tasks.md');
      expect(readFileSync(join(dir, 'openspec/changes/wp-1-first/tasks.md'), 'utf8')).toBe(existing);
      // accept the file, add a source, build again: only the new line is proposed, in a folder of its own
      writeFileSync(proposed(dir), first.replace(`${PROPOSAL_MARK}\n`, ''));
      put(dir, 'README.md', '## Roadmap\n\n- Add single sign on\n- Export to CSV\n');
      const third = await run(dir, [], deps({}));
      expect(third.out).toContain('1 already in the plan');
      expect(existsSync(proposed(dir, '-2'))).toBe(true);
      const t = readFileSync(proposed(dir, '-2'), 'utf8');
      expect(t).toContain('Export to CSV');
      expect(t).not.toContain('single sign on');
      expect(readFileSync(proposed(dir), 'utf8')).toBe(first.replace(`${PROPOSAL_MARK}\n`, ''));
    } finally { cleanup(dir); }
  });

  it('reads a source only when the factory section lists it, and makes no GitHub call without a named repo', async () => {
    const dir = tempDir();
    try {
      put(dir, 'POLICY.md', policy([]));
      put(dir, 'README.md', '- [ ] one thing\n');
      const gh = fakeGh();
      const errors = async () => { throw new Error('errors source was read'); };
      const costs = async () => { throw new Error('costs source was read'); };
      const repoops = async () => { throw new Error('repoops source was read'); };
      const r = await run(dir, [], deps({ gh, errors, costs, repoops }));
      expect(r.code).toBe(0);
      expect(gh.calls).toEqual([]);
      expect(existsSync(join(dir, 'openspec/factory/intake.json'))).toBe(false);
      expect(r.out).toContain('sources on: none');
      // with a repo named, issues are read but the sources that are off still are not
      await run(dir, ['--repos', 'acme/app'], deps({ gh, errors, costs, repoops }));
      expect(gh.calls).toEqual(['issues acme/app', 'pulls acme/app']);
      expect(existsSync(join(dir, 'openspec/factory/intake.json'))).toBe(false);
    } finally { cleanup(dir); }
  });

  it('adds a task and a labeled figure from one source that is on, and both reach the plan page', async () => {
    const dir = planFolder();
    try {
      put(dir, 'POLICY.md', policy(['costs']));
      put(dir, 'openspec/factory/cost-export.json', JSON.stringify([
        { vendor: 'modelco', usd: 40, period: '2026-11' }, { vendor: 'modelco', usd: 100, period: '2026-12' }, { vendor: 'hosting', usd: 20, period: '2026-12' },
      ]));
      const gh = fakeGh();
      const r = await run(dir, [], deps({ gh }));
      expect(r.code).toBe(0);
      const text = readFileSync(proposed(dir), 'utf8');
      expect(text).toContain('Operator: Look at why the modelco cost went from $40.00 in 2026-11 to $100.00 in 2026-12 (source: cost export 2026-12)');
      const intake = JSON.parse(readFileSync(join(dir, 'openspec/factory/intake.json'), 'utf8')) as { lines: { source: string; name: string; value: string }[] };
      expect(intake.lines).toEqual([{ source: 'costs', name: 'Cost in 2026-12', value: '$120.00', note: 'all vendors, from the cost export' }]);
      const data = buildData(dir, defaultLayout());
      expect(data.factory.measures).toEqual({ 'Cost in 2026-12 (from costs)': '$120.00 (all vendors, from the cost export)' });
      expect(gh.calls).toEqual([]);
    } finally { cleanup(dir); }
  });

  it('adds CI tasks and figures only when ci and deploys are on, and takes the source off again', async () => {
    const dir = tempDir();
    try {
      put(dir, 'POLICY.md', policy(['ci', 'deploys']));
      const gh = fakeGh();
      const r = await run(dir, ['--repos', 'acme/api'], deps({ gh }));
      const text = readFileSync(proposed(dir), 'utf8');
      expect(text).toContain('Fix the failing "test" workflow on main (its latest run failure) (source: ci run https://x/run/1)');
      expect(text).not.toContain('lint');
      const intake = readFileSync(join(dir, 'openspec/factory/intake.json'), 'utf8');
      expect(intake).toContain('"name": "CI runs failed, acme/api"');
      expect(intake).toContain('"name": "Deployments in 30 days, acme/api"');
      expect(r.out).toContain('sources on: ci, deploys');
      // turn both off: the figures go, nothing is read from the repo's runs
      put(dir, 'POLICY.md', policy([]));
      gh.calls.length = 0;
      await run(dir, ['--repos', 'acme/api'], deps({ gh }));
      expect(gh.calls).toEqual(['issues acme/api', 'pulls acme/api']);
      expect(JSON.parse(readFileSync(join(dir, 'openspec/factory/intake.json'), 'utf8')).lines).toEqual([]);
      expect(buildData(dir, defaultLayout()).factory.measures).toBeNull();
    } finally { cleanup(dir); }
  });

  it('reads session notes and the hosted measures through their sources, and names a source that gave nothing', async () => {
    const dir = tempDir();
    try {
      put(dir, 'POLICY.md', policy(['sessions', 'repoops', 'errors']));
      put(dir, '.claude/brain/sessions/2026-12-30-a.md', "# s\n\n## What got built\n\nx\n\n## What's next\n\nFinish the importer tests.\n\n## Auto-logged facts\n\n- **Commits today:**\n  - f7163fd68 one\n  - dc0934eec two\n");
      put(dir, '.claude/brain/sessions/2026-12-30-b.md', "# s\n\n## What's next\n\n_(fill in: the immediate next action)_\n");
      const r = await run(dir, [], deps({
        repoops: async () => [{ name: 'Tasks finished per worker hour', value: '1.4', note: 'last 7 days' }],
        errors: async () => null,
      }));
      const text = readFileSync(proposed(dir), 'utf8');
      expect(text).toContain('Finish the importer tests. (source: session note 2026-12-30-a.md)');
      expect(text).not.toContain('fill in');
      expect(r.out).toContain('note: errors: the tracker gave no answer');
      const m = buildData(dir, defaultLayout()).factory.measures ?? {};
      expect(m['Session notes (from sessions)']).toBe('2 (2 commits logged)');
      expect(m['Tasks finished per worker hour (from repoops)']).toBe('1.4 (last 7 days)');
    } finally { cleanup(dir); }
  });

  it('turns tracker issues into tasks and never writes the token', async () => {
    const dir = tempDir();
    try {
      put(dir, 'POLICY.md', policy(['errors']));
      const token = 'sntrys_SECRET_TOKEN_VALUE';
      let seen = '';
      const errors = (env: Record<string, string | undefined>) => sentryIssues(env, (async (url: string, init: { headers: Record<string, string> }) => {
        seen = `${url} ${init.headers.Authorization}`;
        return { ok: true, json: async () => [{ id: '7', title: 'TypeError in checkout', count: '42', permalink: 'https://sentry.io/i/7', lastSeen: '2026-12-29T00:00:00Z' }, { id: '8', title: 'rare', count: '2', permalink: '', lastSeen: '2026-12-01T00:00:00Z' }] };
      }) as never);
      await run(dir, [], deps({ errors }, { SENTRY_AUTH_TOKEN: token, SENTRY_ORG: 'acme', SENTRY_PROJECT: 'web' }));
      expect(seen).toContain('/projects/acme/web/issues/');
      expect(seen).toContain(`Bearer ${token}`);
      const text = readFileSync(proposed(dir), 'utf8');
      expect(text).toContain('Fix the error "TypeError in checkout" (42 events, last seen 2026-12-29) (source: error tracker issue https://sentry.io/i/7)');
      expect(text).not.toContain('rare');
      for (const f of [proposed(dir), join(dir, 'openspec/factory/intake.json')]) expect(readFileSync(f, 'utf8')).not.toContain(token);
      expect(await sentryIssues({}, (async () => { throw new Error('no call'); }) as never)).toBeNull();
    } finally { cleanup(dir); }
  });

  it('lists an organization through gh, and refuses a repo that is not owner/name', async () => {
    const dir = tempDir();
    try {
      const gh = fakeGh();
      await run(dir, ['--org', 'acme'], deps({ gh }));
      expect(gh.calls).toEqual(['org acme', 'issues acme/app', 'pulls acme/app', 'issues acme/api', 'pulls acme/api']);
      const bad = await run(dir, ['--repos', 'nope'], deps({ gh }));
      expect(bad.code).toBe(1);
      const stray = await main(['plan', 'page', '--org', 'x', '--cwd', dir], { out: () => {}, err: () => {} });
      expect(stray).toBe(1);
    } finally { cleanup(dir); }
  });

  it('proposes decision records and changes with no task list', async () => {
    const dir = tempDir();
    try {
      put(dir, 'docs/decisions/0001-pick-db.md', '# 0001 Pick the database\n\nStatus: proposed\n');
      put(dir, 'docs/decisions/0002-auth.md', '# 0002 Use passkeys\n\n- Status: Accepted\n');
      put(dir, 'openspec/changes/wp-9-thing/proposal.md', '# Thing\n');
      await run(dir, [], deps({}));
      const text = readFileSync(proposed(dir), 'utf8');
      expect(text).toContain('Owner: Decide: Pick the database (source: decision record docs/decisions/0001-pick-db.md)');
      expect(text).toContain('"Use passkeys" is carried out');
      expect(text).toContain('Write the task list for the change "wp-9-thing"');
    } finally { cleanup(dir); }
  });
});
