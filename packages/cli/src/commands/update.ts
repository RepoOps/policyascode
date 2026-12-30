import { VERSION } from '../version.js';
import { checkForUpdate, type UpdateCheckOptions } from '../update/index.js';
import type { CommandOptions } from './shared.js';

export interface UpdateOptions extends CommandOptions {
  check: boolean;
  /** Overrides for tests: the version running, the fetch function, the registry address, the time limit. */
  installed?: string;
  fetch?: UpdateCheckOptions['fetch'];
  registry?: string;
  timeoutMs?: number;
}

/**
 * `update --check`: say whether a newer version is published and what changed. It installs nothing and writes nothing.
 * The one network call is the registry lookup, made because the person ran this command.
 */
export async function updateCommand(opts: UpdateOptions): Promise<number> {
  const io = opts.io;
  if (!opts.check) {
    io.err('error: update only checks for now. Run: policyascode update --check');
    return 1;
  }
  const installed = opts.installed ?? VERSION;
  const r = await checkForUpdate({
    installed,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  if (r.status === 'unreachable') {
    io.out(`Could not check for a newer version: ${r.reason}.`);
    io.out(`Installed: ${installed}. Nothing was changed. Try again when you are online.`);
    return 0;
  }
  if (r.status === 'up-to-date') {
    io.out(r.ahead ? `Installed ${r.installed} is newer than the latest published version, ${r.latest}.` : `policyascode ${r.installed} is up to date.`);
    return 0;
  }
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
  io.out(`What is built, and what is coming, at ${r.latest}:`);
  io.out('');
  io.out(r.builtAndComing ?? '  This release has no such section in its README.');
  io.out('');
  io.out('Nothing was installed. To upgrade a dev dependency, run: npm install --save-dev policyascode@' + r.latest);
  return 0;
}
