// Fails when an em dash, en dash, their HTML entities, or a curly quote
// appears in site/src or site/public.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const roots = ['src', 'public'].map((r) => path.resolve(here, '..', r));
const bad = [
  [/\u2014|\u2013/, 'em or en dash'],
  [/&(mdash|ndash);|&#(8212|8211);|&#x201[34];/i, 'dash entity'],
  [/[\u2018\u2019\u201C\u201D]/, 'curly quote'],
];
let fails = 0;
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (!/\.(astro|md|mjs|ts|css|txt|svg|json|html)$/.test(name)) continue;
    readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      for (const [re, what] of bad) {
        if (re.test(line)) { console.log(`${p}:${i + 1}: ${what}`); fails++; }
      }
    });
  }
}
roots.forEach(walk);
if (fails) { console.error(`${fails} problem(s)`); process.exit(1); }
console.log('No dashes or curly quotes found.');
