// Compares the built site with pinned shots, pixel for pixel, at 1440 and 390 pixels wide, in light
// and dark (wp-201 10.3). It works like the PromptReports visual test (test/visual/compare.mjs in that repo).
//
// What the built pages are compared with:
// - The home page, and the header and the footer of every page, are compared with the approved family
//   redesign mockup, test/visual/mockup/home.html: docs/mockups/family-redesign-2026-12/policyascode.html in
//   the PromptReports repo, copied as it is. Every page uses the same family header and footer
//   (src/layouts/FamilyLayout.astro, src/components/FamilyHeader.astro and FamilyFooter.astro), so the
//   header and footer of /404, /spec, /docs/quickstart and /trust must equal the mockup's header and
//   footer, the same shots the home page is held to.
// - The docs page /docs/quickstart and the trust page are compared whole with baselines, the PNG files in
//   test/visual/baseline/. They have no mockup in the new design; the baseline is the page as approved in
//   the pull request that moved it to the family layout. Baselines are shot on the CI runner (Linux, the
//   fonts it loads), so a laptop does not make them. To change one on purpose after an approved page change:
//   push the change, let the visual job fail, download its visual-diffs artifact (the new shots are in
//   baseline-new/), look at them, copy them into test/visual/baseline/ and push again. A baseline that is
//   missing fails the run and the new shot is written to baseline-new/. --update writes the shots straight
//   into test/visual/baseline/ (run it on a Linux machine with the same fonts, or in CI).
//
// Every shot gets the same font stylesheet. The home page and its mockup ask Google Fonts for one list of
// families and every other page asks for a longer one, so a part check across the two could draw its two
// sides from two separate answers. On 2027-01-01 one run drew the mockup's bold text a few pixels off on
// all four other pages, and the same commit passed when run again. The test answers every request with the
// longer list, read from src/layouts/FamilyLayout.astro.
//
// Two kinds of check:
// - A part, such as the header, is compared alone. Both sides place it at the top left
//   of the page at the page's width, so only the part itself counts.
// - A page is compared whole, from the top of the page to the bottom.
//
// A check that differs on purpose is listed in expected-diffs.json with the reason. The run
// fails when any other check differs, or when a check listed there now matches.
//
// Usage:
//   npm -w site run build && npm -w site run test:visual
//   node test/visual/compare.mjs [--dist dist] [--out test/visual/out] [--only home] [--update]
// Needs @playwright/test and its Chromium (npx playwright install chromium). CHROMIUM_PATH names a
// Chromium or Chrome program to use in place of Playwright's own.

import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const DIST = resolve(SITE, arg('--dist', 'dist'));
const OUT = resolve(SITE, arg('--out', 'test/visual/out'));
const ONLY = arg('--only', '');
const MOCKUP = join(SITE, 'test/visual/mockup');
const BASELINE = join(SITE, 'test/visual/baseline');
const UPDATE = process.argv.includes('--update');
const expected = JSON.parse(readFileSync(join(SITE, 'test/visual/expected-diffs.json'), 'utf8')).checks;

// Puts one part at the top left of the page over the page color, so neither side's other
// content can move it. The width is set in pixels from the shot's width. The rest of the page is
// hidden: Chromium rasterizes the corners of the header's mark a pixel differently on one short page
// (/404) when the page behind it is there, though the header is the same.
const place = (sel) => (width) =>
  `body::before{content:"";position:absolute;left:0;top:0;width:4000px;height:4000px;background:inherit;z-index:99998}` +
  `body>*:not(${sel}):not(:has(${sel})){display:none!important}` +
  `${sel}{position:absolute!important;left:0!important;top:0!important;width:${width}px!important;margin:0!important;z-index:99999!important}`;

/**
 * A check is { name, built, mockup: [file, mockup selector] } (compared with the mockup) or
 * { name, built, baseline: true } (compared with the baseline PNGs). A part check cuts the part out
 * of the page by the mockup selector, the same on both sides.
 */
export function checks() {
  const c = [];
  const home = ['home.html'];
  // The header and the footer of the family design, shot on the home page and on a page of each other kind.
  for (const [key, path] of [['home', '/'], ['404', '/404'], ['spec', '/spec'], ['docs', '/docs/quickstart'], ['trust', '/trust']]) {
    c.push({ name: `part/${key}-header`, built: path, mockup: [...home, 'header.site'] });
    c.push({ name: `part/${key}-footer`, built: path, mockup: [...home, 'footer.site'] });
  }
  c.push({ name: 'page/home', built: '/', mockup: ['home.html'] });
  // Whole pages with no mockup in the new design.
  c.push({ name: 'page/docs-quickstart', built: '/docs/quickstart', baseline: true });
  c.push({ name: 'page/trust', built: '/trust', baseline: true });
  return c;
}

const FONT_REQUESTS = 'https://fonts.googleapis.com/css2?**';

/** The stylesheet URL FamilyLayout.astro gives every page but the home page. It lists every family the site uses. */
export function fontSheet(layout = readFileSync(join(SITE, 'src/layouts/FamilyLayout.astro'), 'utf8')) {
  const urls = layout.match(/https:\/\/fonts\.googleapis\.com\/css2\?[^'"]+/g) ?? [];
  const families = (u) => u.split('family=').length;
  const url = urls.sort((a, b) => families(b) - families(a))[0];
  if (!url) throw new Error('no Google Fonts stylesheet in src/layouts/FamilyLayout.astro');
  return url;
}

/** Answers every font stylesheet request of the page with one answer, fetched once. */
async function oneFontSheet(page) {
  const url = fontSheet();
  let answer;
  await page.route(FONT_REQUESTS, async (route) => {
    answer ??= route.fetch({ url }).then(async (r) => {
      if (!r.ok()) throw new Error(`${url}: HTTP ${r.status()}`);
      return { status: 200, headers: r.headers(), body: await r.body() };
    });
    await route.fulfill(await answer);
  });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.woff2': 'font/woff2' };

function serve(dir) {
  return new Promise((ok) => {
    const server = createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let f = join(dir, p);
      if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
      else if (!existsSync(f) && existsSync(f + '.html')) f += '.html';
      else if (!existsSync(f) && existsSync(join(f, 'index.html'))) f = join(f, 'index.html');
      if (!existsSync(f)) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[extname(f)] ?? 'application/octet-stream' });
      res.end(readFileSync(f));
    });
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

async function shoot(page, url, width, theme, selector) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.goto(url, { waitUntil: 'networkidle' });
  // The mockup file has a bar on top that says it is a mockup. It is not part of the page.
  await page.addStyleTag({ content: '.mockbar{display:none!important}' });
  if (selector) await page.addStyleTag({ content: place(selector)(width) });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  if (!selector) return page.screenshot({ fullPage: true, animations: 'disabled' });
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`${url}: nothing matches ${selector}`);
  return page.screenshot({ fullPage: true, animations: 'disabled', clip: { x: 0, y: 0, width, height: Math.ceil(box.height) } });
}

async function diff(page, a, b) {
  return page.evaluate(async ([a, b]) => {
    const load = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = src; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
    const ctx = (img) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#ff00ff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h); };
    const da = ctx(ia), db = ctx(ib);
    const out = document.createElement('canvas'); out.width = w; out.height = h; const ox = out.getContext('2d'); const od = ox.createImageData(w, h);
    let n = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const same = da.data[i] === db.data[i] && da.data[i + 1] === db.data[i + 1] && da.data[i + 2] === db.data[i + 2];
      if (!same) n++;
      od.data[i] = same ? da.data[i] * 0.3 + 178 : 255; od.data[i + 1] = same ? da.data[i + 1] * 0.3 + 178 : 0; od.data[i + 2] = same ? da.data[i + 2] * 0.3 + 178 : 0; od.data[i + 3] = 255;
    }
    ox.putImageData(od, 0, 0);
    return { n, mock: [ia.width, ia.height], built: [ib.width, ib.height], png: out.toDataURL('image/png') };
  }, [a, b]);
}

async function main() {
  const pw = await import('@playwright/test');
  if (!existsSync(DIST)) throw new Error(`no build at ${DIST}; run npm -w site run build first`);
  mkdirSync(OUT, { recursive: true });
  const server = await serve(DIST);
  const base = `http://127.0.0.1:${server.address().port}`;
  // Grayscale text on both sides, so subpixel color fringes do not count.
  const browser = await pw.chromium.launch({ args: ['--disable-lcd-text'], executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage();
  await oneFontSheet(page);
  const scratch = await browser.newPage();
  const results = [];
  const missing = [];
  for (const { name, built, mockup, baseline } of checks().filter(({ name: n }) => !ONLY || n.includes(ONLY))) {
    const [file, sel] = mockup ?? [];
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark']) {
        const shot = `${name.replace(/\//g, '_')}-${width}-${theme}`;
        const baseFile = join(BASELINE, `${shot}.png`);
        let a, b, d;
        if (baseline && !UPDATE && !existsSync(baseFile)) {
          b = await shoot(page, base + built, width, theme, null);
          mkdirSync(join(OUT, 'baseline-new'), { recursive: true });
          writeFileSync(join(OUT, 'baseline-new', `${shot}.png`), b);
          missing.push(shot);
          results.push({ check: name, built, width, theme, pixels: -1 });
          console.log(`MISS ${''.padStart(8)}  ${name} ${width} ${theme}  no baseline; the new shot is in baseline-new/`);
          continue;
        }
        // On the tall phone pages Chromium sometimes rounds the edge of a block that ends on a
        // fraction of a pixel up and sometimes down, for the same file. So shoot a page that
        // differs again, up to twice. A real change differs every time and still fails.
        for (let shots = 1; shots <= 3; shots++) {
          if (baseline && UPDATE) {
            b = await shoot(page, base + built, width, theme, null);
            mkdirSync(BASELINE, { recursive: true });
            writeFileSync(baseFile, b);
            a = b;
          } else {
            a = baseline ? readFileSync(baseFile) : await shoot(page, pathToFileURL(join(MOCKUP, file)).href, width, theme, sel);
            b = await shoot(page, base + built, width, theme, baseline ? null : sel);
          }
          d = await diff(scratch, 'data:image/png;base64,' + a.toString('base64'), 'data:image/png;base64,' + b.toString('base64'));
          if (!d.n) break;
          if (shots < 3) console.log(`again ${String(d.n).padStart(7)}  ${name} ${width} ${theme}`);
        }
        if (d.n) {
          writeFileSync(join(OUT, `${shot}-expected.png`), a);
          writeFileSync(join(OUT, `${shot}-built.png`), b);
          writeFileSync(join(OUT, `${shot}-diff.png`), Buffer.from(d.png.split(',')[1], 'base64'));
        }
        results.push({ check: name, built, width, theme, pixels: d.n, expectedSize: d.mock, builtSize: d.built });
        console.log(`${d.n ? 'DIFF' : 'same'} ${String(d.n).padStart(8)}  ${name} ${width} ${theme}${d.n && d.mock[1] !== d.built[1] ? `  height ${d.mock[1]} vs ${d.built[1]}` : ''}`);
      }
    }
  }
  await browser.close();
  server.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  const by = new Map();
  for (const r of results) by.set(r.check, (by.get(r.check) ?? 0) + Math.max(r.pixels, 0));
  const unexpected = [...by].filter(([c, n]) => n > 0 && !expected[c]);
  const stale = [...by].filter(([c, n]) => n === 0 && expected[c]);
  console.log(`\n${[...by].filter(([, n]) => n === 0).length} of ${by.size} checks match their mockup or baseline at every width and theme.`);
  for (const m of missing) console.log(`MISSING: no baseline test/visual/baseline/${m}.png`);
  for (const [c] of unexpected) console.log(`UNEXPECTED: ${c} differs and is not in expected-diffs.json`);
  for (const [c] of stale) console.log(`STALE: ${c} matches now; remove it from expected-diffs.json`);
  if (unexpected.length || stale.length || missing.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
