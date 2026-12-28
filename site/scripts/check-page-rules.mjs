#!/usr/bin/env node
// Page rules (2026-12-10), checked on the build: every table row opens the source of its
// item (data-href) and every table has a heading row to sort by. tables.js adds the sorting
// and the cell and code tooltips when the page loads.
// No page has the PromptReports family bar above the site header (removed 2026-12-16).
// Every page uses the family header and footer (2026-12-19); the old site-header and site-footer are gone.
// Every page has the family block, with its Start box, once and in its footer (added 2026-12-16).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const pages = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.html')) pages.push(p); } };
walk(dist);
const problems = [];
// Favicon (2026-12-17): the icon files exist and every page's head links them.
for (const f of ['favicon.ico', 'favicon.svg', 'favicon.png', 'apple-touch-icon.png']) if (!existsSync(join(dist, f))) problems.push(`dist/${f} is missing`);
// The icon letter stands upright (2026-12-20): no italic in the source svg.
if (existsSync(join(dist, 'favicon.svg')) && /font-style\s*=\s*["']?italic|font-style\s*:\s*italic/i.test(readFileSync(join(dist, 'favicon.svg'), 'utf8'))) problems.push('dist/favicon.svg sets the letter in italic');
// No italic second sentence in headings (owner decision 2026-12-28): a heading is one plain style.
const ITALIC_RULE = /(?:^|[}\s,])(?:h[1-6]|\.lead|\.kicker|\.phero)[^{}]*\s(?:em|i|cite)\s*[,{][^}]*font-style\s*:\s*(?:italic|oblique)/i;
const ITALIC_IN_HEADING = /<(?:h[1-6]|p class="lead[^"]*")[^>]*>[^<]*<(?:em|i|cite)>/i;
const ITALIC_LINE = /\.(?:title|sub|subtitle|tagline|line|kicker|lead)\b[^{}]*\{[^}]*font-style\s*:\s*(?:italic|oblique)/i;
const iconLinks = ['href="/favicon.ico"', 'href="/favicon.svg"', 'href="/favicon.png"', 'href="/apple-touch-icon.png"'];
for (const p of pages) {
  const html = readFileSync(p, 'utf8');
  if (ITALIC_IN_HEADING.test(html)) problems.push(`${p}: a heading or lead line has an italic part`);
  if (ITALIC_LINE.test(html)) problems.push(`${p}: a title, sub or lead line is italic`);
  if (ITALIC_RULE.test(html)) problems.push(`${p}: a css rule makes part of a heading or lead line italic`);
  for (const l of iconLinks) if (!html.includes(l)) problems.push(`${p}: the head does not link ${l}`);
  const top = html.slice(html.indexOf('<body'), html.search(/<header class="site"/));
  if (/PromptReports family/.test(top)) problems.push(`${p}: the PromptReports family bar is above the header`);
  const footer = html.slice(html.search(/<footer class="site"/), html.indexOf('</footer>'));
  if (html.split('<li class="fui-start here"').length !== 2 || !footer.includes('<li class="fui-start here"')) problems.push(`${p}: the family block with its Start box is not in the footer once`);
  for (const t of html.match(/<table[\s\S]*?<\/table>/g) ?? []) {
    if (!/<thead/.test(t)) problems.push(`${p}: a table with no heading row`);
    const body = t.match(/<tbody[\s\S]*?<\/tbody>/)?.[0] ?? '';
    for (const tr of body.match(/<tr\b[^>]*>/g) ?? []) if (!/data-href=/.test(tr)) problems.push(`${p}: a row with no source: ${tr}`);
  }
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`page rules: every table row in ${pages.length} pages opens its source`);
