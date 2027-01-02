import { VERSION } from '../version.js';
import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { LAYOUT_PATH, writeLayoutIfMissing } from '../plan/page/layout.js';
import { basename, join, resolve } from 'node:path';
import { stripBlock } from '../targets/common.js';
import { TARGETS } from '../targets/index.js';
import { findMachineTools, machineEnv, passingTests, rulesFromSettings, type FoundTool, type MachineEnv, type SettingsImport } from './discover.js';
import { initDone, initExists } from '../ui/screens.js';
import { POLICY_FILE, fsContext, type CommandOptions } from './shared.js';
import { analyze, renderRoles, startingRoles, type RolesSection } from '../roles/index.js';
import { realGithub, type RolesGithub } from '../roles/github.js';
import { renderTable } from './roles.js';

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

export interface StarterExtras {
  /** Rules made from settings already in place, in order. */
  settings?: SettingsImport;
  /** A prepared section (scan --write) added after the imported prose. */
  section?: string;
  /** Leave out the two starter rules, because the section carries them. */
  noStarterRules?: boolean;
  /** The spec version to write. Default 0.1. */
  spec?: string;
  /** The roles section to write into the front matter. */
  roles?: RolesSection;
}

export function starterPolicy(name: string, detected: string[], imported: Imported[], extras: StarterExtras = {}): string {
  const fm = ['---', `policy: ${yamlString(name)}`, `spec: "${extras.spec ?? '0.1'}"`];
  if (detected.length) fm.push(`applies_to: [${detected.join(', ')}]`);
  fm.push(
    '# Anything no rule covers is allowed. To lock down, change auto_approve to',
    '# require_approval and add approvers, for example [role:maintainer].',
    'default:',
    '  effect: auto_approve',
  );
  if (extras.roles) fm.push('# Who has each role. One person can have them all. Run "policyascode roles" to see the gaps.', renderRoles(extras.roles));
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

  const fromSettings = extras.settings?.rules ?? [];
  if (fromSettings.length) {
    const sources = [...new Set(fromSettings.map((r) => r.from))];
    body.push(
      '',
      '## From your Claude Code settings',
      '',
      `These rules come from permission entries already in ${sources.join(' and ')}. Each one means exactly what its entry means. Claude Code goes on enforcing the entries itself; here every agent gets them, and the tests check them.`,
      '',
      '```rules',
      ...fromSettings.flatMap((r) => [
        `- id: ${r.id}`,
        '  match:',
        `    action: ${r.action}`,
        ...(r.when ? [`    when: ${JSON.stringify(r.when)}`] : []),
        `  effect: ${r.effect}`,
        ...(r.effect === 'require_approval' ? ['  approvers: [role:maintainer]'] : []),
      ]),
      '```',
    );
    const tested = passingTests(fromSettings, 'auto_approve');
    if (tested.length) {
      body.push(
        '',
        '```tests',
        ...tested.flatMap((r) => [
          `- name: ${JSON.stringify(`${r.entry} in ${r.from}`)}`,
          `  action: ${r.test.action}`,
          ...(Object.keys(r.test.args).length ? [`  args: ${JSON.stringify(r.test.args)}`] : []),
          `  expect: ${r.effect}`,
        ]),
        '```',
      );
    }
  }

  if (extras.section) body.push('', extras.section);
  if (extras.noStarterRules) return fm.join('\n') + body.join('\n') + '\n';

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
    '    action: shell.command.run',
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
    '  action: shell.command.run',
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

export interface InitOptions extends CommandOptions {
  /** Look only in the repo: no tools on this machine, no user settings. */
  repoOnly?: boolean;
  /** Where to look on this machine. Default: the home folder and PATH. */
  machine?: MachineEnv;
  /** Also turn deny and ask entries in personal settings (.claude/settings.local.json, ~/.claude/settings.json) into rules. */
  includePersonal?: boolean;
  /** Who signed in to GitHub. The real one asks gh, or reads POLICYASCODE_GITHUB_USER. */
  github?: RolesGithub;
  /** Work out the starter file, hand its text to this function, and write nothing. The guided setup shows it before it writes. */
  dryRun?: (text: string) => void;
}

/** In a folder that has a plan (openspec/), init also saves the default layout of the master plan page, unless one is there. */
function planLayout(opts: InitOptions): void {
  if (!existsSync(join(opts.cwd, 'openspec', 'changes'))) return;
  if (writeLayoutIfMissing(opts.cwd)) opts.io.out(`wrote ${LAYOUT_PATH}: the layout of the master plan page, which "policyascode plan page" builds. Edit it to arrange the page.`);
}

export function initCommand(opts: InitOptions): number {
  if (!opts.dryRun) planLayout(opts);
  return initPolicy(opts);
}

function initPolicy(opts: InitOptions): number {
  const file = opts.file ?? POLICY_FILE;
  const target = resolve(opts.cwd, file);
  if (existsSync(target)) {
    if (opts.io.screen) {
      opts.io.screen.print(initExists(file, hasPolicyFrontMatter(readFileSync(target, 'utf8'))));
      return 0;
    }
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
  const inRepo = TARGETS.filter((t) => t.name !== 'json' && t.detect(ctx)).map((t) => t.name);
  const machine = opts.repoOnly ? undefined : (opts.machine ?? machineEnv());
  const tools: FoundTool[] = machine ? findMachineTools(machine) : [];
  // The targets to build: the tools the repo uses, and the ones installed here.
  const detected = TARGETS.map((t) => t.name).filter((n) => inRepo.includes(n) || tools.some((t) => t.target === n));
  const imported = findAgentFiles(opts.cwd);
  const settings = rulesFromSettings(opts.cwd, machine?.home, { includePersonal: opts.includePersonal === true });
  const name = basename(resolve(opts.cwd)) || 'repo';
  const login = (opts.github ?? realGithub).currentLogin(opts.cwd);
  const roles = startingRoles(login ?? undefined);
  const text = starterPolicy(name, detected, imported, { settings, roles });
  if (opts.dryRun) {
    opts.dryRun(text);
    return 0;
  }
  writeFileSync(target, text, { encoding: 'utf8', flag: 'wx' });

  if (opts.io.screen) {
    const tested = passingTests(settings.rules, 'auto_approve').length;
    const hooked = !detected.length || detected.includes('claude-code');
    opts.io.screen.print(initDone({
      file, from: imported.map((f) => f.path), rules: settings.rules.length + 2, tests: tested + 3, targets: detected.length ? detected : ['claude-code', 'codex', 'cursor', 'copilot'],
      roles: login ?? undefined, leftOut: settings.skipped.length + settings.personal.entries + settings.secrets + settings.personalAllows,
      hookPackage: hooked ? `npm install ${existsSync(join(opts.cwd, 'package.json')) ? '--save-dev' : '--global'} policyascode@${VERSION}` : undefined,
    }));
    return 0;
  }
  opts.io.out(`wrote ${file}`);
  opts.io.out(inRepo.length ? `found in the repo: ${inRepo.join(', ')}` : 'found no agent files in the repo');
  if (machine) {
    opts.io.out(tools.length ? 'found on this machine (read here, nothing sent):' : 'found no AI coding tools on this machine');
    for (const t of tools) opts.io.out(`  ${t.label}${t.target ? '' : ' (no build target yet; see https://policyascode.com/docs/guides/other-agents)'}: ${t.evidence.join(', ')}`);
  }
  if (!detected.length) opts.io.out('build will write all four: claude-code, codex, cursor, copilot');
  else if (detected.some((n) => !inRepo.includes(n))) opts.io.out(`applies_to: ${detected.join(', ')}`);
  if (detected.includes('droid')) opts.io.out('Factory Droid: build writes .factory/hooks.json (a hook that denies what POLICY.md denies or holds for approval) and permission rules in .factory/settings.json. Prose stays advice.');
  for (const f of imported) opts.io.out(`copied the prose of ${f.path} into ${file} (the original stays as it is)`);
  const n = settings.rules.length;
  if (n) opts.io.out(`turned ${n} permission entr${n === 1 ? 'y' : 'ies'} from ${settings.read.join(', ')} into rule${n === 1 ? '' : 's'}, with tests`);
  if (settings.skipped.length) {
    opts.io.out(`left out ${settings.skipped.length} entr${settings.skipped.length === 1 ? 'y' : 'ies'} no rule says exactly:`);
    for (const s of settings.skipped.slice(0, 10)) opts.io.out(`  ${s.entry} (${s.from}): ${s.why}`);
    if (settings.skipped.length > 10) opts.io.out(`  and ${settings.skipped.length - 10} more`);
  }
  if (settings.personal.entries) {
    const k = settings.personal.entries;
    opts.io.out(`left out ${k} entr${k === 1 ? 'y' : 'ies'} from personal settings (${settings.personal.files.join(', ')}): POLICY.md is shared. Run "policyascode init --include-personal" to add their deny and ask entries.`);
  }
  if (settings.secrets) {
    opts.io.out(`left out ${settings.secrets} entr${settings.secrets === 1 ? 'y' : 'ies'} that looked like ${settings.secrets === 1 ? 'it' : 'they'} held a secret (a key, a token or a password)`);
  }
  if (settings.personalAllows) {
    opts.io.out(`left out ${settings.personalAllows} allow entr${settings.personalAllows === 1 ? 'y' : 'ies'} from personal settings: the starter already allows what no rule covers`);
  }
  opts.io.out('added 2 starter rules and 3 tests');
  opts.io.out('');
  if (login) {
    opts.io.out(`roles: every role is held by ${login}, read from your GitHub sign-in. Roles and who holds them:`);
    for (const l of renderTable(analyze(roles, null))) opts.io.out(`  ${l}`);
    opts.io.out('To add a second holder, run: policyascode roles assign <github-login> <role>');
  } else {
    opts.io.out('roles: no GitHub sign-in was found (run "gh auth login", or set POLICYASCODE_GITHUB_USER), so the roles section is written with no holders.');
    opts.io.out('To fill it in, run: policyascode roles assign <github-login> team-owner, then policyascode roles assign <github-login> all');
  }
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
