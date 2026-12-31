// Holds the page `policyascode plan page` builds to the approved design (wp-201 43.7), at 1440 and 390 pixels wide, in light
// and dark. The approved design is the example the package ships (packages/cli/example/complete-setup.html). The two pages hold
// different plans, so their pixels cannot be compared. Two checks stand in for that, in the manner of compare.mjs:
// - the look: the computed style of the same part (menu, header, tiles, cards, tables) must be equal on both pages;
// - the drawing: the built page of a fixed made up plan is compared, pixel for pixel, with the PNG baselines in
//   test/visual/baseline/plan-page-*.png. Baselines are shot on the CI runner. To change one on purpose, push, let the visual job
//   fail, download its visual-diffs artifact (the new shots are in baseline-new/), look at them and copy them in.
//
// Usage: node test/visual/plan-page.mjs [--update] [--no-pixels]   (from site/; builds the CLI bundle first)

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(SITE, '../packages/cli');
const OUT = join(SITE, 'test/visual/out');
const BASELINE = join(SITE, 'test/visual/baseline');
const APPROVED = join(CLI, 'example/complete-setup.html');
const UPDATE = process.argv.includes('--update');
const PIXELS = !process.argv.includes('--no-pixels');

/** A made up plan with fixed git dates, so the page is the same bytes on every run. */
export function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'plan-page-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  let at = 0;
  const commit = (message, date) => {
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { env, stdio: 'pipe' });
    if (!at++) git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  const launch = (done) => `# Open the shop\n- [${done ? 'x' : ' '}] 1.1 Agent: shop: the order form\n- [ ] 1.2 Owner only: open the payment account\n- [ ] 1.3 Operator: shop: switch payments on after 1.2\n- [ ] 1.4 Agent: shop: the privacy page\n`;
  put('openspec/changes/sh-01-launch/tasks.md', launch(false));
  put('openspec/changes/sh-02-export/tasks.md', '# Export the orders\n- [ ] 1.1 Agent: shop: export as CSV\n- [ ] 1.2 Owner: decide whether cancelled orders are in it\n');
  commit('add the plan', '2026-03-02T10:00:00Z');
  put('openspec/changes/sh-01-launch/tasks.md', launch(true));
  commit('the order form', '2026-03-05T16:00:00Z');
  put('openspec/factory/runs.jsonl', '{"at":"2026-03-05T12:00:00Z","worker":"w1","repo":"shop","task":"sh-01 1.1","outcome":"finished","minutes":30,"costUsd":1.5}\n{"at":"2026-03-05T14:00:00Z","worker":"w2","repo":"shop","task":"sh-02 1.1","outcome":"stopped","minutes":40,"costUsd":1}\n');
  put('POLICY.md', '---\nspec: "0.2"\n---\n\n# Rules\n\n```rules\n- id: no-force-push\n  match: { action: code.branch.push, when: args.force }\n  effect: deny\n- id: deploys\n  match: { action: code.deploy.production }\n  effect: require_approval\n  approvers: [role:owner]\n```\n');
  put('openspec/costs.json', JSON.stringify({ vendors: [{ vendor: 'Host', usd: 20 }, { vendor: 'Mail', usd: 5 }] }));
  commit('a run record and the bills', '2026-03-06T09:00:00Z');
  execFileSync(process.execPath, [join(CLI, 'dist/cli.js'), 'plan', 'page', '--cwd', root], { stdio: 'pipe' });
  return root;
}

// [name, selector on the approved page, selector on the built page, computed properties]
const LOOK = [
  ['page', 'body', 'body', ['backgroundColor', 'color', 'fontFamily', 'fontSize', 'lineHeight']],
  ['menu', '#menu', '#menu', ['backgroundColor', 'borderRightColor', 'borderRightWidth', 'fontSize', 'paddingLeft', 'width']],
  ['menu group', '#menu summary', '#menu summary', ['color', 'fontSize', 'fontWeight', 'textTransform', 'letterSpacing', 'paddingLeft']],
  ['menu link', '#menu li a', '#menu li a', ['color', 'paddingLeft', 'paddingTop', 'borderRadius']],
  ['menu find', '#menu-find', '#menu-find', ['backgroundColor', 'borderColor', 'borderRadius', 'minHeight']],
  ['title', 'h1', 'h1', ['fontSize', 'fontWeight', 'letterSpacing', 'lineHeight']],
  ['header', 'header.top', 'header.top', ['paddingTop', 'borderBottomColor', 'borderBottomWidth']],
  ['card', '#readiness > details.fold', 'details.fold', ['backgroundColor', 'borderColor', 'borderRadius', 'borderWidth']],
  ['card title', 'details.fold > summary h2', 'details.fold > summary h2', ['fontSize', 'fontWeight', 'letterSpacing']],
  ['card head', 'details.fold > summary', 'details.fold > summary', ['paddingTop', 'paddingLeft']],
  ['table head', '#family th', 'main th', ['color', 'fontSize', 'fontWeight', 'paddingTop', 'paddingLeft', 'borderBottomColor'], 'wide'],
  ['table cell', '#family td', 'main td', ['fontSize', 'paddingTop', 'paddingLeft', 'borderBottomColor'], 'wide'],
];

const styles = (page, selector, props) => page.evaluate(([selector, props]) => {
  const el = document.querySelector(selector);
  if (!el) return null;
  const s = getComputedStyle(el);
  return Object.fromEntries(props.map((p) => [p, s[p]]));
}, [selector, props]);

// The parts shot for the baselines: the top of the page (the shell) and two sections.
const SHOTS = [
  ['shell', null],
  ['factory', '#factory'],
  ['every-change', '#panel-changes'],
  ['by-product', '#panel-by-product'],
  ['launch', '#panel-readiness'],
];

async function main() {
  execSync('npm run build', { cwd: CLI, stdio: 'pipe' }); // the bundle needs the declarations tsc writes first
  const pw = await import('@playwright/test');
  const root = fixture();
  const built = pathToFileURL(join(root, 'openspec/master-plan.html')).href;
  const approved = pathToFileURL(APPROVED).href;
  const browser = await pw.chromium.launch({ args: ['--disable-lcd-text'], executablePath: process.env.CHROMIUM_PATH || undefined });
  const a = await browser.newPage();
  const b = await browser.newPage();
  const problems = [];
  mkdirSync(join(OUT, 'baseline-new'), { recursive: true });
  for (const width of [1440, 390]) {
    for (const colorScheme of ['light', 'dark']) {
      const at = `${width} ${colorScheme}`;
      for (const [page, url] of [[a, approved], [b, built]]) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.goto(url, { waitUntil: 'load' });
      }
      for (const [name, one, two, props, only] of LOOK) {
        if (only === 'wide' && width < 760) continue;
        const [x, y] = [await styles(a, one, props), await styles(b, two, props)];
        if (!x || !y) { problems.push(`${name} at ${at}: not on the ${x ? 'built' : 'approved'} page`); continue; }
        for (const p of props) if (x[p] !== y[p]) problems.push(`${name} at ${at}: ${p} is ${y[p]}, the approved page has ${x[p]}`);
      }
      // the phone layout: no sideways scroll, the menu is a drawer behind a Menu button
      const layout = await b.evaluate(() => ({ wide: document.documentElement.scrollWidth, bar: getComputedStyle(document.querySelector('.topbar')).display, menu: getComputedStyle(document.querySelector('#menu')).visibility }));
      if (layout.wide > width) problems.push(`page at ${at}: scrolls sideways (${layout.wide} pixels)`);
      if (width < 1000 && (layout.bar !== 'flex' || layout.menu !== 'hidden')) problems.push(`page at ${at}: the menu is not a drawer`);
      if (width >= 1000 && (layout.bar !== 'none' || layout.menu !== 'visible')) problems.push(`page at ${at}: the menu is not beside the page`);
      if (!PIXELS) continue;
      await b.addStyleTag({ content: '[data-built]{display:none}' });
      for (const [name, selector] of SHOTS) {
        await b.evaluate((s) => s && document.querySelectorAll(`${s} details.fold`).forEach((d) => { d.open = true; }), selector);
        // the phone bar sticks to the top and would cover a section taller than the screen
        if (selector) await b.addStyleTag({ content: '.topbar{display:none!important}' });
        const shot = selector ? await b.locator(selector).screenshot({ animations: 'disabled' }) : await b.screenshot({ animations: 'disabled' });
        const file = `plan-page-${name}-${width}-${colorScheme}.png`;
        if (UPDATE) { writeFileSync(join(BASELINE, file), shot); continue; }
        if (!existsSync(join(BASELINE, file))) { writeFileSync(join(OUT, 'baseline-new', file), shot); problems.push(`no baseline test/visual/baseline/${file}; the new shot is in out/baseline-new/`); continue; }
        if (!readFileSync(join(BASELINE, file)).equals(shot)) { writeFileSync(join(OUT, 'baseline-new', file), shot); problems.push(`${name} at ${at}: the drawing differs from its baseline; the new shot is in out/baseline-new/`); }
      }
    }
  }
  await browser.close();
  rmSync(root, { recursive: true, force: true });
  for (const p of problems) console.log(`UNEXPECTED: plan page: ${p}`);
  console.log(problems.length ? `plan page: ${problems.length} problem(s)` : 'plan page: matches the approved look and its baselines at both widths and themes.');
  if (problems.length) process.exit(1);
}

await main();
