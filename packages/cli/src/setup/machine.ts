import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceCommand } from '../commands/service.js';
import { gitRoot } from '../hook/claude-code.js';
import { readService, sameRepo, writeService } from '../service/settings.js';
import { VERSION } from '../version.js';
import type { Ctx } from './ctx.js';
import { showChange } from './diff.js';

/**
 * The questions about what runs on this machine (PromptReports wp-201 42.10 and 42.11): the background service, whether it may start
 * workers, the claim and advice hooks and the daily update check. Each is no by default and asked only of a person at a terminal;
 * every other setup prints the commands. What is already on is not asked again.
 */

const HOOK_FILE = '.claude/settings.local.json';
const EVENTS = ['SessionStart', 'UserPromptSubmit'] as const;

/** The claim and advice hooks in the person's own Claude Code settings, added to what is there. Null when the file does not read. */
export function withClaimHooks(text: string | undefined, command: string): string | null {
  let o: Record<string, unknown> = {};
  if (text !== undefined) {
    try {
      const v: unknown = JSON.parse(text);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
      o = v as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const hooks = { ...((o.hooks as Record<string, unknown[]> | undefined) ?? {}) };
  let added = false;
  for (const event of EVENTS) {
    const have = Array.isArray(hooks[event]) ? hooks[event]! : [];
    if (JSON.stringify(have).includes('hook claude-code')) continue;
    hooks[event] = [...have, { hooks: [{ type: 'command', command, timeout: 15 }] }];
    added = true;
  }
  if (!added) return text ?? null;
  return `${JSON.stringify({ ...o, hooks }, null, 2)}\n`;
}

const hookCommand = (cwd: string): string => {
  const local = ['policyascode', '@policyascode/cli'].find((p) => existsSync(join(cwd, 'node_modules', p, 'dist', 'cli.js')));
  return local ? `node \${CLAUDE_PROJECT_DIR}/node_modules/${local}/dist/cli.js hook claude-code` : `npx -y --prefer-offline policyascode@${VERSION} hook claude-code`;
};

export async function machineQuestions(c: Ctx): Promise<void> {
  if (!c.attended) {
    c.io.out('Nothing runs in the background. To turn it on, run these yourself: policyascode service on (add --start-workers to let it start workers).');
    return;
  }
  const home = c.opts.places?.home;
  const repo = gitRoot(c.cwd) ?? c.cwd;
  const ask = (key: string, q: string) => c.opts.prompter.confirm(key, q, false);
  const s = readService(home);
  const mine = s.on ? s.repos.find((r) => sameRepo(r.path, repo)) : undefined;
  if (!mine && (await ask('service.on', 'Run a background service that measures this machine and keeps a live dashboard current? It runs one short process every 5 minutes.'))) {
    const workers = existsSync(join(c.cwd, c.file)) && /level:\s*orchestration/.test(readFileSync(join(c.cwd, c.file), 'utf8'))
      ? await ask('service.workers', 'May the service start workers here? They open pull requests and spend on your model plan or key.')
      : false;
    // the yes above is the person's answer at this terminal
    await serviceCommand({ cwd: c.cwd, file: c.file, io: c.io, sub: 'on', workers, confirm: async () => true, ...(home ? { home } : {}), ...(c.opts.scheduler ? { scheduler: c.opts.scheduler } : {}) });
  }
  if (existsSync(join(c.cwd, '.claude'))) {
    const path = join(c.cwd, HOOK_FILE);
    const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const after = withClaimHooks(before, hookCommand(c.cwd));
    if (after !== null && after !== before) {
      showChange(c.io, HOOK_FILE, before, after);
      if (await ask('service.hooks', `Add the claim and advice hooks to ${HOOK_FILE}? They tell a session what other sessions hold and when its context is large.`)) {
        mkdirSync(join(c.cwd, '.claude'), { recursive: true });
        writeFileSync(path, after);
        c.io.out(`Wrote ${HOOK_FILE}.`);
      }
    }
  }
  const now = readService(home);
  if (!now.updates && (await ask('service.updates', 'Check once a day whether a newer policyascode is published? It asks the npm registry and installs nothing.'))) {
    writeService({ ...now, updates: true }, home);
    c.io.out('The daily check is on.');
  }
}
