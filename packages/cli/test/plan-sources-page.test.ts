import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { readPlan } from '../src/plan/tasks.js';
import { applyAnswers, INTERVIEW_LAUNCH, launchItems } from '../src/sources/answers.js';
import { buildFromSources, READ_PATH } from '../src/sources/build.js';
import { projectFolder } from '../src/learn/logs.js';
import { places } from '../src/sources/places.js';
import { writeSourcesFile } from '../src/sources/store.js';
import type { Source } from '../src/sources/types.js';
import type { WebProvider } from '../src/sources/web.js';
import { cleanup, read, tempDir } from './helpers.js';
import { fakeGit, put } from './sources-fixture.js';

// wp-201 43.5 and 43.12: designs, session logs, websites and invoices show what they hold on the page, and the interview answers
// become launch tasks and value weights.

const made: string[] = [];
afterEach(() => made.splice(0).forEach(cleanup));

const on = (kind: Source['kind'], at: string, product = 'Kiln'): Source => ({ kind, at, product, on: true });

function person() {
  const home = join(realpathSync(tempDir()), 'home');
  made.push(join(home, '..'));
  const root = join(home, 'Code', 'kiln');
  put(root, 'README.md', '# Kiln\n');
  return { home, root, p: places(root, { home, git: fakeGit() }) };
}

const PAGES: Record<string, string> = {
  '/': '<title>Kiln, classes for potters</title><p>Book a pottery class in two minutes. Classes start at $40 a seat.</p><a href="/pricing">Pricing</a><a href="/gallery">Gallery</a><a href="/faq">Questions</a>',
  '/pricing': '<title>Pricing</title><p>A seat is $40. You can cancel for free until the day before.</p>',
  '/faq': '<title>Questions</title><p>We never share your address.</p>',
};
const web: WebProvider = {
  get: async (url) => {
    const path = new URL(url).pathname;
    const body = PAGES[path];
    return body === undefined ? { status: 404, type: 'text/html', body: '' } : { status: 200, type: 'text/html', body };
  },
};

const page = async (root: string) => {
  const err: string[] = [];
  expect(await main(['plan', 'page', '--cwd', root], { out: () => {}, err: (l) => err.push(l) }), err.join()).toBe(0);
  return read(root, 'openspec/master-plan.html');
};
const panel = (html: string, id: string): string => {
  const at = html.indexOf(`id="panel-${id}"`);
  expect(at, id).toBeGreaterThan(0);
  const next = html.indexOf('id="panel-', at + 20);
  return html.slice(at, next < 0 ? html.indexOf('</main>') : next);
};

describe('what the accepted sources hold shows on the page (43.5)', () => {
  it('lists the designs with their dates and a timeline', async () => {
    const { home, root, p } = person();
    for (const [name, at] of [['booking.png', '2026-03-04'], ['calendar.png', '2026-04-10'], ['checkout.fig', '2026-04-12']] as const) {
      put(home, `Design/kiln-screens/${name}`, 'x');
      utimesSync(join(home, 'Design/kiln-screens', name), new Date(`${at}T12:00:00Z`), new Date(`${at}T12:00:00Z`));
    }
    writeSourcesFile(root, { sources: [on('designs', '~/Design/kiln-screens')], removed: [] });
    await buildFromSources({ places: p });
    const m = panel(await page(root), 'mockups');
    expect(m).toContain('2026-04: 2 changed');
    expect(m).toContain('2026-03: 1 changed');
    expect(m).toContain('<td>Design/kiln-screens/booking.png</td>');
    expect(m.indexOf('checkout.fig')).toBeLessThan(m.indexOf('booking.png'));
    expect(m).toContain('2026-04-10');
  });

  it('shows the approval behavior of the session logs, as learn reads them', async () => {
    const { home, root, p } = person();
    const dir = join(home, '.claude', 'projects', projectFolder(root));
    const line = (o: unknown) => JSON.stringify(o);
    const use = (id: string, command: string) => line({ type: 'assistant', cwd: root, sessionId: 's1', timestamp: '2026-04-10T10:00:00Z', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    const result = (id: string, decision?: 'accept' | 'reject') => line({ type: 'user', cwd: root, ...(decision ? { permissionDecision: { decision, source: 'user_temporary' } } : {}), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 's1.jsonl'), [use('a', 'npm test'), result('a'), use('b', 'npm publish --token SENTINELVALUE'), result('b', 'accept'), use('c', 'git push --force'), result('c', 'reject')].join('\n'));
    writeSourcesFile(root, { sources: [on('logs', '~/.claude/projects', 'all')], removed: [] });
    await buildFromSources({ places: p, today: '2026-04-11' });
    const html = await page(root);
    const a = panel(html, 'approvals-dashboard');
    expect(a).toContain('<b>3</b><span>tool calls seen</span>');
    expect(a).toContain('<b>1</b><span>ran without asking</span>');
    expect(a).toContain('<b>1</b><span>you said yes</span>');
    expect(a).toContain('<b>1</b><span>you said no</span>');
    expect(a).toContain('<code>npm test</code>');
    expect(a).toContain('<code>code.branch.push</code>');
    expect(html).not.toContain('SENTINELVALUE');
    expect(read(root, READ_PATH)).not.toContain('SENTINELVALUE');
  });

  it('shows a website with its offer, pages, claims and missing pages', async () => {
    const { root, p } = person();
    writeSourcesFile(root, { sources: [on('website', 'https://kiln.example')], removed: [] });
    await buildFromSources({ places: p, web });
    const w = panel(await page(root), 'websites');
    expect(w).toContain('<li>Kiln, classes for potters</li>');
    expect(w).toContain('Classes start at $40 a seat.');
    expect(w).toContain('<td><code>/faq</code></td><td>Questions</td>');
    expect(w).toContain('<td>We never share your address.</td><td><code>/faq</code></td>');
    expect(w).toContain('You can cancel for free until the day before.');
    for (const missing of ['privacy page', 'terms page', 'contact page']) expect(w).toContain(missing);
    expect(w).toContain('<code>/gallery</code></td><td>linked from the site and not found');
    expect(w).not.toContain('pricing page</td>');
  });

  it('feeds the bills of accepted files into the costs panel, apart from the typed ones', async () => {
    const { home, root, p } = person();
    put(home, 'Documents/invoices/2026-03.csv', 'vendor,usd,date\nHost,20,2026-03-01\nMail,5,2026-03-01\n');
    put(home, 'Documents/invoices/2026-04.json', '[{"vendor":"Host","amount":"$24.00","date":"2026-04-01"}]');
    put(home, 'Documents/invoices/invoice-may.pdf', 'pdf');
    put(root, 'openspec/changes/wp-1/tasks.md', '- [ ] 1.1 Agent: kiln: open the studio\n');
    writeSourcesFile(root, { sources: [on('folder', '~/Documents/invoices', 'all')], removed: [] });
    const built = await buildFromSources({ places: p });
    expect(built.readings[0]!.notes.join(' ')).toContain('1 invoice file is not text');
    let c = panel(await page(root), 'factory-costs');
    expect(c).toContain('No bill is typed');
    expect(c).toContain('<b>$29.00</b> is the latest bill of each of 2 vendors');
    expect(c).toContain('Documents/invoices/2026-04.json:2');
    put(root, 'openspec/costs.json', JSON.stringify({ vendors: [{ vendor: 'Claude', usd: 100 }] }));
    c = panel(await page(root), 'factory-costs');
    expect(c).toContain('$100.00 a month across 1 vendor');
    expect(c).toContain('From your invoices');
    // a source that is turned off takes its bills with it
    writeSourcesFile(root, { sources: [{ ...on('folder', '~/Documents/invoices', 'all'), on: false }], removed: [] });
    expect(panel(await page(root), 'factory-costs')).not.toContain('From your invoices');
  });
});

const ANSWERS = { launched: 'Kiln: the first paid class booking.', cannot_slip: 'Spring timetable by 2026-05-01; nothing' };

describe('the interview becomes launch tasks and value weights (43.12)', () => {
  it('writes them from an answers file, and they show on the page', async () => {
    const { root } = person();
    put(root, 'answers.json', JSON.stringify({ 'interview.launched': ANSWERS.launched, 'interview.cannot_slip': ANSWERS.cannot_slip, 'interview.write_tasks': true, 'interview.write_weights': true }));
    const out: string[] = [];
    expect(await main(['sources', 'interview', '--cwd', root, '--answers', 'answers.json'], { out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0);
    expect(out.join('\n')).toContain(`wrote ${INTERVIEW_LAUNCH}`);
    const tasks = readPlan(root);
    expect(tasks.map((t) => [t.kind, t.launch, t.outcome])).toEqual([['owner', true, 'launched-kiln'], ['owner', true, 'on-time-spring-timetable-by-2026-05-01']]);
    const value = JSON.parse(read(root, 'openspec/value.json'));
    expect(value.outcomes['launched-kiln']).toEqual({ weight: 5, launchCritical: true });
    expect(value.outcomes[tasks[1]!.outcome!]).toEqual({ weight: 4 });
    expect(value.neededBy).toEqual({ 'launch-interview 1.2': '2026-05-01' });
    const html = await page(root);
    expect(panel(html, 'launch-list')).toContain('the first paid class booking');
    expect(panel(html, 'factory-outcomes')).toContain('launched-kiln');
    expect(panel(html, 'factory-outcomes')).toContain('2026-05-01');
  });

  it('shows the tasks and weights with their answer and writes none without a yes', async () => {
    const { root } = person();
    put(root, 'answers.json', JSON.stringify({ 'interview.launched': ANSWERS.launched, 'interview.cannot_slip': ANSWERS.cannot_slip }));
    const out: string[] = [];
    expect(await main(['sources', 'interview', '--cwd', root, '--answers', 'answers.json'], { out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('Launched means: the first paid class booking (outcome: launched-kiln)');
    expect(text).toContain('from your answer to "Launched means": the first paid class booking');
    expect(text).toContain('launched-kiln: weight 5, launch critical');
    expect(text).toContain('The launch tasks were not written.');
    expect(text).toContain('The weights and dates were not written.');
    expect(existsSync(join(root, INTERVIEW_LAUNCH))).toBe(false);
    expect(existsSync(join(root, 'openspec/value.json'))).toBe(false);
    put(root, 'openspec/changes/wp-1/tasks.md', '- [ ] 1.1 Agent: kiln: open the studio\n');
    expect(panel(await page(root), 'interview')).toContain('Not written into the plan from these answers: 2 launch tasks, 3 weights or dates.');
  });

  it('takes each group on its own yes', async () => {
    const { root } = person();
    put(root, 'answers.json', JSON.stringify({ 'interview.cannot_slip': ANSWERS.cannot_slip, 'interview.write_tasks': true, 'interview.write_weights': 'no' }));
    expect(await main(['sources', 'interview', '--cwd', root, '--answers', 'answers.json'], { out: () => undefined, err: () => undefined })).toBe(0);
    expect(existsSync(join(root, INTERVIEW_LAUNCH))).toBe(true);
    expect(existsSync(join(root, 'openspec/value.json'))).toBe(false);
  });

  it('never overwrites a weight, a flag, a date or a line a person set', () => {
    const { root } = person();
    put(root, 'openspec/value.json', JSON.stringify({ schema: 'policyascode-value/v1', outcomes: { 'launched-kiln': { weight: 2 } }, neededBy: {}, note: 'mine' }));
    applyAnswers(root, ANSWERS);
    const file = join(root, INTERVIEW_LAUNCH);
    writeFileSync(file, readFileSync(file, 'utf8').replace('the first paid class booking', 'ten paid bookings').replace('- [ ] 1.1', '- [x] 1.1'));
    const value = JSON.parse(read(root, 'openspec/value.json'));
    value.neededBy['launch-interview 1.2'] = '2026-06-01';
    writeFileSync(join(root, 'openspec/value.json'), JSON.stringify(value));
    const before = [readFileSync(file, 'utf8'), read(root, 'openspec/value.json')];
    expect(applyAnswers(root, ANSWERS).wrote).toEqual([]);
    expect([readFileSync(file, 'utf8'), read(root, 'openspec/value.json')]).toEqual(before);
    expect(value.outcomes['launched-kiln']).toEqual({ weight: 2 });
    expect(value.note).toBe('mine');
  });

  it('writes nothing for a skipped or an empty answer, and never writes over a value file it cannot read', () => {
    const { root } = person();
    expect(launchItems({})).toEqual([]);
    expect(applyAnswers(root, { launched: 'not sure', who: 'me' }).wrote).toEqual([]);
    put(root, 'openspec/value.json', '{ broken');
    const r = applyAnswers(root, ANSWERS);
    expect(r.notes.join()).toContain('could not be read');
    expect(read(root, 'openspec/value.json')).toBe('{ broken');
  });
});
