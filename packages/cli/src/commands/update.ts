import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { VERSION } from '../version.js';
import { parseVersion } from '../semver.js';
import { checkForUpdate, type UpdateCheckOptions, type UpdateCheckResult } from '../update/index.js';
import { describeChanges } from '../plan/page/changes.js';
import { BOT_KINDS, writeBotConfig, type BotKind } from '../update/bot.js';
import { PACKAGE_FILES, PROTECTED_FILES, changedSince, defaultRunner, detectInstall, restoreSnapshot, takeSnapshot, type InstallKind, type Runner } from '../update/install.js';
import { verifyRelease, type ReleaseCheckOptions } from '../update/safety.js';
import { defaultConfirm, type Confirm } from './confirm.js';
import type { CommandOptions } from './shared.js';

export interface UpdateOptions extends CommandOptions {
  /** `--check`: look and print, install nothing. */
  check: boolean;
  /** `--bot`: write a Dependabot or Renovate configuration instead of updating. */
  bot?: boolean;
  botKind?: string;
  /** `--yes`: install without asking. */
  yes?: boolean;
  /** Overrides for tests: the version running, the fetch function, the registry address, the time limit. */
  installed?: string;
  fetch?: UpdateCheckOptions['fetch'];
  registry?: string;
  timeoutMs?: number;
  /** The renderer version of the page here, for tests. */
  renderer?: number;
  /** The seams `update` installs through. A test passes fakes, so no test starts npm. */
  run?: Runner;
  confirm?: Confirm;
  /** Where the release tag and provenance checks look. */
  release?: Pick<ReleaseCheckOptions, 'githubApi' | 'repository'>;
  installKind?: InstallKind;
}

function printNewer(io: CommandOptions['io'], r: Extract<UpdateCheckResult, { status: 'newer' }>): void {
  io.out(`Installed: ${r.installed}`);
  io.out(`Latest:    ${r.latest}`);
  io.out('');
  io.out(`Changelog, ${r.installed} to ${r.latest}:`);
  if (r.changelog.length) {
    io.out('');
    for (const e of r.changelog) {
      io.out(e.text);
      io.out('');
    }
  } else io.out(r.changelogMissing ? '  This release does not carry a changelog. See https://github.com/RepoOps/policyascode/blob/main/CHANGELOG.md' : '  No entries between these versions.');
  for (const l of r.pageChanges ? describeChanges(r.pageChanges) : []) io.out(l);
  if (r.pageChanges && describeChanges(r.pageChanges).length) io.out('');
  io.out(`What is built, and what is coming, at ${r.latest}:`);
  io.out('');
  io.out(r.builtAndComing ?? '  This release has no such section in its README.');
  io.out('');
}

/**
 * `update --check` says whether a newer version is published and what changed, and installs nothing. `update` does that
 * and then, after a yes, installs the version, runs `test` and `doctor`, and puts the old version back if either fails.
 * `update --bot` writes a Dependabot or Renovate configuration. The network calls are the registry lookup, the
 * provenance lookup and one GitHub tag lookup, and they happen because the person ran this command.
 */
export async function updateCommand(opts: UpdateOptions): Promise<number> {
  const io = opts.io;
  if (opts.bot) return botCommand(opts);
  const local = detectInstall(opts.cwd);
  const kind = opts.installKind ?? local.kind;
  const installed = opts.installed ?? (kind === 'local' ? local.version : undefined) ?? VERSION;
  const r = await checkForUpdate({
    installed,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.renderer !== undefined ? { renderer: opts.renderer } : {}),
  });
  if (r.status === 'unreachable') {
    io.out(`Could not check for a newer version: ${r.reason}.`);
    io.out(`Installed: ${installed}. Nothing was changed. Try again when you are online.`);
    return opts.check ? 0 : 1;
  }
  if (r.status === 'up-to-date') {
    io.out(r.ahead ? `Installed ${r.installed} is newer than the latest published version, ${r.latest}.` : `policyascode ${r.installed} is up to date.`);
    return 0;
  }
  printNewer(io, r);
  if (opts.check) {
    io.out('Nothing was installed. To upgrade, run: policyascode update');
    return 0;
  }
  if (!parseVersion(r.latest)) return 1;

  if (kind !== 'local') {
    io.out('Nothing was installed. This copy is not a dependency of the repo in this folder, so update does not change it.');
    if (kind === 'npx') {
      io.out('You run it with npx, which fetches the latest version each time unless one is pinned, so the next "npx policyascode" already gets the new one.');
      io.out(`The Claude Code hook needs a copy in the repo. To keep one and update it with this command, run: npm install --save-dev policyascode@${r.latest}`);
    } else io.out(`To update the global copy, run: npm install -g policyascode@${r.latest}`);
    return 0;
  }

  // Safety first: the package must carry provenance from this project's repository and a matching release tag.
  const release = await verifyRelease({
    version: r.latest,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.release ?? {}),
  });
  if (!release.ok) {
    io.err(`Refused: policyascode@${r.latest} did not pass the release checks, so it was not installed.`);
    for (const p of release.problems) io.err(`  - ${p}`);
    io.err('Nothing was changed.');
    return 1;
  }
  io.out(`Provenance: built from ${release.provenance!.repository}${release.provenance!.workflow ? ` by ${release.provenance!.workflow}` : ''}${release.provenance!.commit ? ` at ${release.provenance!.commit.slice(0, 7)}` : ''}.`);
  io.out(`Release tag v${r.latest}: found${release.tagCommit ? ` at ${release.tagCommit.slice(0, 7)}` : ''}.`);
  io.out('');

  const sure = opts.yes ? true : await (opts.confirm ?? defaultConfirm)(`Run "npm install --save-dev policyascode@${r.latest}" in ${opts.cwd}?`, { yes: 'Install, then test', no: 'Not now', start: true });
  if (sure === undefined) {
    io.err(`Nothing was installed. There is no terminal to ask in. To install, run: policyascode update --yes`);
    return 1;
  }
  if (!sure) {
    io.out('Nothing was installed.');
    return 0;
  }

  const run = opts.run ?? defaultRunner;
  const before = takeSnapshot(opts.cwd, [...PACKAGE_FILES, ...PROTECTED_FILES]);
  const rollBack = async (why: string): Promise<number> => {
    io.err(why);
    const back = await run('npm', ['install', '--save-dev', `${PACKAGE_NAME_ARG}@${installed}`], opts.cwd);
    restoreSnapshot(opts.cwd, before);
    io.err(back.code === 0 ? `Put policyascode ${installed} back.` : `Could not run npm to put policyascode ${installed} back. package.json and the lock file are restored; run: npm install`);
    return 1;
  };

  io.out(`Installing policyascode@${r.latest}.`);
  const install = await run('npm', ['install', '--save-dev', `${PACKAGE_NAME_ARG}@${r.latest}`], opts.cwd);
  if (install.code !== 0) {
    restoreSnapshot(opts.cwd, before, PACKAGE_FILES);
    io.err(`npm install failed (exit ${install.code}). package.json and the lock file are as they were.`);
    if (install.stderr.trim()) io.err(install.stderr.trim().split('\n').slice(-5).join('\n'));
    return 1;
  }

  // A new version never changes the hook, the tuner mode, a role or a limit by itself.
  const touched = changedSince(opts.cwd, takeSnapshotOf(before, PROTECTED_FILES));
  if (touched.length) {
    restoreSnapshot(opts.cwd, before, PROTECTED_FILES);
    return rollBack(`Refused: installing policyascode@${r.latest} changed ${touched.join(', ')}. An update never changes the hook, the tuner mode, a role or a limit. Those files are restored.`);
  }

  if (existsSync(join(opts.cwd, 'POLICY.md'))) {
    for (const cmd of ['test', 'doctor']) {
      io.out(`Running policyascode ${cmd}.`);
      const res = await run('npx', ['--no-install', 'policyascode', cmd], opts.cwd);
      if (res.code !== 0) {
        const tail = (res.stdout + res.stderr).trim().split('\n').slice(-8).join('\n');
        if (tail) io.err(tail);
        return rollBack(`policyascode ${cmd} failed (exit ${res.code}) with policyascode@${r.latest}.`);
      }
    }
  } else io.out('No POLICY.md here, so there was nothing to test.');

  io.out(`Updated policyascode ${installed} to ${r.latest}. Policy files, hook entries, roles and limits were not touched.`);
  io.out('If doctor listed a section that is behind, run: policyascode migrate');
  return 0;
}

/** The package name as npm takes it. */
const PACKAGE_NAME_ARG = 'policyascode';

function takeSnapshotOf(snap: ReturnType<typeof takeSnapshot>, only: readonly string[]): ReturnType<typeof takeSnapshot> {
  return new Map([...snap].filter(([f]) => only.includes(f)));
}

function botCommand(opts: UpdateOptions): number {
  const io = opts.io;
  if (opts.check) {
    io.err('error: --bot and --check do not go together. --check only looks; --bot writes a configuration');
    return 1;
  }
  if (opts.botKind !== undefined && !(BOT_KINDS as readonly string[]).includes(opts.botKind)) {
    io.err(`error: --bot-kind is ${BOT_KINDS.join(' or ')}`);
    return 1;
  }
  const r = writeBotConfig(opts.cwd, opts.botKind as BotKind | undefined);
  const name = r.kind === 'dependabot' ? 'Dependabot' : 'Renovate';
  if (r.status === 'refused') {
    io.err(`${name}: ${r.note}`);
    return 1;
  }
  io.out(r.status === 'wrote' ? `wrote     ${r.path} (${name})${r.note ? `: ${r.note}` : ''}` : `unchanged ${r.path} (${name})`);
  io.out(`${name} opens a pull request for each new release of policyascode, with the release notes in it. Review and merge it like any other change.`);
  return 0;
}
