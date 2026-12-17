#!/usr/bin/env node
// Compares the built site with the approved policyascode.com mockup, pixel for pixel, at
// 1440 and 390 pixels wide, in light and dark (wp-201 10.3). It works like the
// PromptReports visual test (test/visual/compare.mjs in that repo).
//
// The mockup is in test/visual/mockup/: the pages in PromptReports docs/mockups/policyascode/.
// The exception is home.html: since 2026-12-17 it is the approved family-redesign home page,
// docs/mockups/family-redesign-2026-12/policyascode.html, copied as it is. The home page, its header
// and its footer are built from it (src/layouts/FamilyLayout.astro and src/styles/family-home.css).
// Since 2026-12-12 they are drawn from an approved build of this site
// (scripts/policyascode-mockup.mjs --from-site site/dist there), under the standing yes for
// mockups, so every page is guarded pixel for pixel. After an approved page change, redraw
// them there and copy them here in the same pull request as the change.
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
//   node test/visual/compare.mjs [--dist dist] [--out test/visual/out] [--only home]
// Needs @playwright/test and its Chromium (npx playwright install chromium).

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
const expected = JSON.parse(readFileSync(join(SITE, 'test/visual/expected-diffs.json'), 'utf8')).checks;

// Puts one part at the top left of the page over the page color, so neither side's other
// content can move it. The width is set in pixels from the shot's width.
const place = (sel) => (width) =>
  `body::before{content:"";position:absolute;left:0;top:0;width:4000px;height:4000px;background:inherit;z-index:99998}` +
  `${sel}{position:absolute!important;left:0!important;top:0!important;width:${width}px!important;margin:0!important;z-index:99999!important}`;

/** [name, built path, mockup file, mockup selector, built selector] */
export function checks() {
  const c = [];
  // The header and the footer of the pages inside the site (the old shell), shot on /404 (no menu item is current there) and /spec.
  c.push(['part/header', '/404', 'header.html', 'header']);
  c.push(['part/footer', '/spec', 'footer.html', 'footer']);
  // The header and the footer of the home page (the family design), shot on the home page.
  c.push(['part/home-header', '/', 'home.html', 'header.site']);
  c.push(['part/home-footer', '/', 'home.html', 'footer.site']);
  for (const [name, path] of [['home', '/'], ['docs', '/docs'], ['spec', '/spec'], ['compilers', '/compilers'], ['terraform', '/terraform'], ['trust', '/trust']]) {
    c.push([`page/${name}`, path, `${name}.html`]);
  }
  return c;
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
  const browser = await pw.chromium.launch({ args: ['--disable-lcd-text'] });
  const page = await browser.newPage();
  const scratch = await browser.newPage();
  const results = [];
  for (const [name, built, file, mockSel, builtSel] of checks().filter(([n]) => !ONLY || n.includes(ONLY))) {
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark']) {
        let a, b, d;
        // On the tall phone pages Chromium sometimes rounds the edge of a block that ends on a
        // fraction of a pixel up and sometimes down, for the same file. So shoot a page that
        // differs again, up to twice. A real change differs every time and still fails.
        for (let shots = 1; shots <= 3; shots++) {
          a = await shoot(page, pathToFileURL(join(MOCKUP, file)).href, width, theme, mockSel);
          b = await shoot(page, base + built, width, theme, builtSel ?? mockSel);
          d = await diff(scratch, 'data:image/png;base64,' + a.toString('base64'), 'data:image/png;base64,' + b.toString('base64'));
          if (!d.n) break;
          if (shots < 3) console.log(`again ${String(d.n).padStart(7)}  ${name} ${width} ${theme}`);
        }
        const shot = `${name.replace(/\//g, '_')}-${width}-${theme}`;
        if (d.n) {
          writeFileSync(join(OUT, `${shot}-mock.png`), a);
          writeFileSync(join(OUT, `${shot}-built.png`), b);
          writeFileSync(join(OUT, `${shot}-diff.png`), Buffer.from(d.png.split(',')[1], 'base64'));
        }
        results.push({ check: name, built, width, theme, pixels: d.n, mockSize: d.mock, builtSize: d.built });
        console.log(`${d.n ? 'DIFF' : 'same'} ${String(d.n).padStart(8)}  ${name} ${width} ${theme}${d.n && d.mock[1] !== d.built[1] ? `  height ${d.mock[1]} vs ${d.built[1]}` : ''}`);
      }
    }
  }
  await browser.close();
  server.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  const by = new Map();
  for (const r of results) by.set(r.check, (by.get(r.check) ?? 0) + r.pixels);
  const unexpected = [...by].filter(([c, n]) => n > 0 && !expected[c]);
  const stale = [...by].filter(([c, n]) => n === 0 && expected[c]);
  console.log(`\n${[...by].filter(([, n]) => n === 0).length} of ${by.size} checks match the mockup at every width and theme.`);
  for (const [c] of unexpected) console.log(`UNEXPECTED: ${c} differs and is not in expected-diffs.json`);
  for (const [c] of stale) console.log(`STALE: ${c} matches now; remove it from expected-diffs.json`);
  if (unexpected.length || stale.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
