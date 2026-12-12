import { VERSION } from '../version.js';
import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { stripBlock } from '../targets/common.js';
import { TARGETS } from '../targets/index.js';
import { POLICY_FILE, fsContext, type CommandOptions } from './shared.js';

interface Imported {
  path: string;
  text: string;
}

/** Agent instruction files whose prose init copies into POLICY.md. */
export function findAgentFiles(cwd: string): Imported[] {
  const ctx = fsContext(cwd);
  const out: Imported[] = [];
  const add = (path: string, transform: (s: string) => string = (s) => s) => {
    const text = ctx.read(path);
    if (text === undefined) return;
    const cleaned = transform(stripBlock(text.replace(/^﻿/, '').replace(/\r\n?/g, '\n'))).trim();
    if (cleaned) out.push({ path, text: cleaned });
  };
  add('CLAUDE.md');
  add('AGENTS.md');
  add('.github/copilot-instructions.md');
  const rulesDir = join(cwd, '.cursor', 'rules');
  if (existsSync(rulesDir)) {
    for (const f of readdirSync(rulesDir).sort()) {
      if (f.endsWith('.mdc') && f !== 'policy.mdc') add(`.cursor/rules/${f}`, stripFrontMatter);
    }
  }
  add('.cursorrules');
  return out;
}

function stripFrontMatter(s: string): string {
  const m = /^---\n[\s\S]*?\n---\n?/.exec(s);
  return m ? s.slice(m[0].length) : s;
}

/** Push every heading down so the shallowest one sits at `minLevel`. Code fences stay as they are. */
export function demoteHeadings(text: string, minLevel: number): string {
  const lines = text.split('\n');
  let fence: string | undefined;
  let shallowest = 7;
  const isHeading: boolean[] = [];
  for (const line of lines) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1]![0];
      else if (f[1]![0] === fence) fence = undefined;
      isHeading.push(false);
      continue;
    }
    const h = !fence && /^(#{1,6})\s/.exec(line);
    isHeading.push(Boolean(h));
    if (h) shallowest = Math.min(shallowest, h[1]!.length);
  }
  if (shallowest === 7 || shallowest >= minLevel) return text;
  const shift = minLevel - shallowest;
  return lines
    .map((line, i) => (isHeading[i] ? line.replace(/^(#{1,6})/, (m) => '#'.repeat(Math.min(6, m.length + shift))) : line))
    .join('\n');
}

export function starterPolicy(name: string, detected: string[], imported: Imported[]): string {
  const fm = ['---', `policy: ${yamlString(name)}`, 'spec: "0.1"'];
  if (detected.length) fm.push(`applies_to: [${detected.join(', ')}]`);
  fm.push(
    '# Anything no rule covers is allowed. To lock down, change auto_approve to',
    '# require_approval and add approvers, for example [role:maintainer].',
    'default:',
    '  effect: auto_approve',
  );
  fm.push('---', '');

  const body: string[] = [
    `# ${name} agent policy`,
    '',
    'This file sets what AI agents may do in this repository. The prose is guidance for every agent.',
    '',
    '<!-- The rules blocks are checked in order and the first match wins. The tests blocks check the rules.',
    'After an edit, run "npx policyascode test", then "npx policyascode build" to update each agent\'s files.',
    'Docs and the format spec: https://policyascode.com -->',
  ];

  for (const f of imported) {
    body.push('', `## From ${f.path}`, '', `<!-- policyascode:imported-from ${f.path} -->`, '', demoteHeadings(f.text, 3));
  }

  body.push(
    '',
    '## Git and shell',
    '',
    'Never force push to main. Ask a maintainer before deleting files in bulk.',
    '',
    '```rules',
    '- id: no-force-push-main',
    '  match:',
    '    action: code.branch.push',
    '    when: "args.force && args.branch == \'main\'"',
    '  effect: deny',
    '- id: ask-before-rm-rf',
    '  match:',
    '    action: shell.exec',
    '    when: "args.command.startsWith(\'rm -rf\')"',
    '  effect: require_approval',
    '  approvers: [role:maintainer]',
    '```',
    '',
    '```tests',
    '- name: force push to main is blocked',
    '  action: code.branch.push',
    '  args: { force: true, branch: main }',
    '  expect: deny',
    '- name: bulk delete needs a maintainer',
    '  action: shell.exec',
    '  args: { command: "rm -rf build" }',
    '  expect: require_approval',
    '- name: a normal push matches no rule, so the default allows it',
    '  action: code.branch.push',
    '  args: { force: false, branch: feature }',
    '  expect: auto_approve',
    '```',
    '',
  );
  return fm.join('\n') + body.join('\n');
}

function yamlString(s: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(s) ? s : JSON.stringify(s);
}

export function initCommand(opts: CommandOptions): number {
  const file = opts.file ?? POLICY_FILE;
  const target = resolve(opts.cwd, file);
  if (existsSync(target)) {
    if (!hasPolicyFrontMatter(readFileSync(target, 'utf8'))) {
      opts.io.out(
        `${file} already exists but is not a policyascode file (it has no "policy:" front matter), so init left it alone. ` +
          `If it is another kind of policy document, keep it and write yours to a different file, for example "policyascode init --file AGENT-POLICY.md".`,
      );
      return 0;
    }
    opts.io.out(`${file} already exists, so init left it alone. Run "policyascode build" to update the agent files from it.`);
    return 0;
  }
  const ctx = fsContext(opts.cwd);
  const detected = TARGETS.filter((t) => t.name !== 'json' && t.detect(ctx)).map((t) => t.name);
  const imported = findAgentFiles(opts.cwd);
  const name = basename(resolve(opts.cwd)) || 'repo';
  writeFileSync(target, starterPolicy(name, detected, imported), { encoding: 'utf8', flag: 'wx' });

  opts.io.out(`wrote ${file}`);
  opts.io.out(detected.length ? `found: ${detected.join(', ')}` : 'found no agent files; build will write all four (claude-code, codex, cursor, copilot)');
  for (const f of imported) opts.io.out(`copied the prose of ${f.path} into ${file} (the original stays as it is)`);
  opts.io.out('added 2 starter rules and 3 tests');
  opts.io.out('');
  opts.io.out('next: edit POLICY.md, then run "policyascode test" and "policyascode build"');
  if (!detected.length || detected.includes('claude-code')) {
    const pkg = existsSync(join(opts.cwd, 'package.json'));
    opts.io.out('');
    opts.io.out(
      pkg
        ? `Claude Code runs the policy hook before every tool call. Add policyascode to this repo so the hook runs a local copy, not npx: npm install --save-dev policyascode@${VERSION}`
        : `Claude Code runs the policy hook before every tool call. Install policyascode so the hook runs a local copy, not npx: npm install --global policyascode@${VERSION}`,
    );
  }
  return 0;
}

/** True when the text starts with front matter that names a policy, the mark of a policyascode file. */
export function hasPolicyFrontMatter(text: string): boolean {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return !!m && /^policy\s*:/m.test(m[1]!);
}
