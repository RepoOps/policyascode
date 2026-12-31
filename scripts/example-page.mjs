#!/usr/bin/env node
// The example page `policyascode example` writes is a copy of one mockup in PromptReports (packages/cli/example/source.json).
//   node scripts/example-page.mjs <PromptReports clone>          copy it from that clone's origin/main and record the commit
//   node scripts/example-page.mjs <PromptReports clone> --check  fail when the copy in the package differs from origin/main
//   node scripts/example-page.mjs --release <version>            at a release: every part marked "next release" in
//                                                                features.json becomes released in that version
// Fetch in the clone first. The script itself makes no network call.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'cli', 'example');
const source = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));
const [clone, flag] = process.argv.slice(2);
if (clone === '--release') {
  if (!/^\d+\.\d+\.\d+$/.test(flag ?? '')) {
    console.error('usage: node scripts/example-page.mjs --release <version>');
    process.exit(2);
  }
  const path = join(dir, 'features.json');
  let n = 0;
  const features = JSON.parse(readFileSync(path, 'utf8')).map((f) => {
    if (f.status !== 'next release') return f;
    n++;
    const { markedAfter, ...rest } = f;
    return { ...rest, status: 'released', shippedIn: flag };
  });
  writeFileSync(path, '[\n' + features.map((f) => '  ' + JSON.stringify(f)).join(',\n') + '\n]\n');
  console.log(`${n} part${n === 1 ? '' : 's'} marked released in ${flag}.`);
  process.exit(0);
}
if (!clone || (flag !== undefined && flag !== '--check')) {
  console.error('usage: node scripts/example-page.mjs <PromptReports clone> [--check]');
  process.exit(2);
}
const git = (...args) => execFileSync('git', ['-C', clone, ...args], { maxBuffer: 64 * 1024 * 1024 });
const commit = git('log', '-1', '--format=%H', 'origin/main', '--', source.path).toString().trim();
if (!commit) {
  console.error(`${source.path} is not on origin/main of ${clone}`);
  process.exit(1);
}
const page = git('show', `origin/main:${source.path}`);
const file = join(dir, 'complete-setup.html');
if (flag === '--check') {
  if (!page.equals(readFileSync(file))) {
    console.error(`The example page differs from ${source.path} at ${commit}. Run this script without --check, then review the change.`);
    process.exit(1);
  }
  console.log(`The example page is the same as ${source.path} at ${commit}.`);
} else {
  const bad = /[\u2013\u2014\u2018\u2019\u201c\u201d]|&[mn]dash;/.exec(page.toString('utf8'));
  if (bad) {
    console.error(`The source page holds a dash or a curly quote near byte ${bad.index}. Fix it in PromptReports first.`);
    process.exit(1);
  }
  writeFileSync(file, page);
  writeFileSync(join(dir, 'source.json'), JSON.stringify({ ...source, commit, sha256: createHash('sha256').update(page).digest('hex') }, null, 2) + '\n');
  console.log(`Copied ${source.path} at ${commit}.`);
}
