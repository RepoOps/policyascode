/**
 * `update --bot`: a Dependabot or Renovate configuration that opens one pull request for each release of policyascode,
 * with the release notes in it, so an update goes through review like any other change. It reads and writes files
 * under the folder it is given and nothing else. A second run changes nothing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMap, isSeq, parseDocument } from 'yaml';

export type BotKind = 'dependabot' | 'renovate';
export const BOT_KINDS: readonly BotKind[] = ['dependabot', 'renovate'];

export interface BotResult {
  kind: BotKind;
  path: string;
  /** wrote: a new file or an added entry. unchanged: already there. refused: the file needs a person. */
  status: 'wrote' | 'unchanged' | 'refused';
  /** Said when status is refused, or to explain what was added. */
  note?: string;
}

const PACKAGE = 'policyascode';
const RENOVATE_FILES = ['renovate.json', '.github/renovate.json', '.renovaterc', '.renovaterc.json', 'renovate.json5', '.github/renovate.json5'];
const RENOVATE_DESCRIPTION = 'policyascode: one pull request for each release, with its changelog';

/** Which bot the repo already uses: Renovate when a Renovate file exists, else Dependabot. */
export function detectBot(cwd: string): BotKind {
  return RENOVATE_FILES.some((f) => existsSync(join(cwd, f))) ? 'renovate' : 'dependabot';
}

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf8');
};

const NEW_DEPENDABOT = `# Written by "policyascode update --bot". Dependabot opens one pull request for each
# release of policyascode, and puts the release notes in the pull request.
version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: daily
    allow:
      - dependency-name: policyascode
    open-pull-requests-limit: 1
    commit-message:
      prefix: "chore(deps-dev)"
`;

function dependabot(cwd: string): BotResult {
  const rel = '.github/dependabot.yml';
  const file = join(cwd, rel);
  if (!existsSync(file)) {
    write(file, NEW_DEPENDABOT);
    return { kind: 'dependabot', path: rel, status: 'wrote' };
  }
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const updates = doc.get('updates');
  if (!isSeq(updates)) return { kind: 'dependabot', path: rel, status: 'refused', note: `${rel} has no "updates" list. Add an npm entry that allows "${PACKAGE}" by hand` };
  const npm = updates.items.find((i) => isMap(i) && i.get('package-ecosystem') === 'npm' && (i.get('directory') === '/' || i.get('directory') === undefined));
  if (npm && isMap(npm)) {
    const allow = npm.get('allow');
    const allowed = isSeq(allow) && allow.items.some((a) => isMap(a) && (a.get('dependency-name') === PACKAGE || a.get('dependency-name') === '*'));
    if (allowed) return { kind: 'dependabot', path: rel, status: 'unchanged' };
    return {
      kind: 'dependabot',
      path: rel,
      status: 'refused',
      note: `${rel} already has an npm entry for "/", and Dependabot allows one per folder. ${allow === undefined ? 'It has no "allow" list, so it already covers every dependency, policyascode included' : `Add "- dependency-name: ${PACKAGE}" to its allow list`}. Nothing was changed`,
    };
  }
  updates.add(doc.createNode({ 'package-ecosystem': 'npm', directory: '/', schedule: { interval: 'daily' }, allow: [{ 'dependency-name': PACKAGE }], 'open-pull-requests-limit': 1 }));
  write(file, String(doc));
  return { kind: 'dependabot', path: rel, status: 'wrote', note: 'added an npm entry that watches policyascode only' };
}

function renovate(cwd: string): BotResult {
  const existing = RENOVATE_FILES.find((f) => existsSync(join(cwd, f)));
  const rel = existing ?? 'renovate.json';
  const file = join(cwd, rel);
  const rule = { description: RENOVATE_DESCRIPTION, matchPackageNames: [PACKAGE], enabled: true, schedule: ['at any time'], prCreation: 'immediate' };
  if (!existing) {
    const config = {
      $schema: 'https://docs.renovatebot.com/renovate-schema.json',
      extends: ['config:recommended'],
      packageRules: [{ description: 'Only policyascode is updated by this file', matchPackageNames: ['*'], enabled: false }, rule],
    };
    write(file, JSON.stringify(config, null, 2) + '\n');
    return { kind: 'renovate', path: rel, status: 'wrote' };
  }
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { kind: 'renovate', path: rel, status: 'refused', note: `${rel} is not plain JSON (a comment or JSON5), so it was not edited. Add this package rule by hand: ${JSON.stringify(rule)}` };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { kind: 'renovate', path: rel, status: 'refused', note: `${rel} is not a Renovate configuration object` };
  const obj = config as Record<string, unknown>;
  const rules = obj.packageRules === undefined ? [] : obj.packageRules;
  if (!Array.isArray(rules)) return { kind: 'renovate', path: rel, status: 'refused', note: `${rel} has a "packageRules" that is not a list` };
  if (rules.some((r) => r && typeof r === 'object' && (r as Record<string, unknown>).description === RENOVATE_DESCRIPTION)) return { kind: 'renovate', path: rel, status: 'unchanged' };
  obj.packageRules = [...rules, rule];
  write(file, JSON.stringify(obj, null, 2) + '\n');
  return { kind: 'renovate', path: rel, status: 'wrote', note: 'added a package rule for policyascode' };
}

/** Write the configuration for `kind`, or for the bot the repo already uses. */
export function writeBotConfig(cwd: string, kind?: BotKind): BotResult {
  return (kind ?? detectBot(cwd)) === 'renovate' ? renovate(cwd) : dependabot(cwd);
}
