import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { buildData } from '../plan/page/model.js';
import { renderPage } from '../plan/page/render.js';
import type { CommandOptions } from './shared.js';

export interface PlanOptions extends CommandOptions {
  sub: 'page' | 'verify' | 'restore';
  /** page: where to write. Default openspec/master-plan.html. */
  out?: string;
  /** verify and restore: the file and, for restore, the folder. */
  args?: string[];
}

export const PAGE_PATH = 'openspec/master-plan.html';
/** Every page this command writes carries this tag, so it never replaces a file it did not write. */
export const PAGE_MARK = '<meta name="generator" content="policyascode plan page">';

/** Where the plan lives: the folder itself when it holds openspec/changes, else the git root above it. */
export function planRoot(cwd: string): string {
  return existsSync(join(cwd, 'openspec', 'changes')) ? cwd : (gitRoot(cwd) ?? cwd);
}

/** Writes `text` to `rel` under `root` unless it is already that. Returns 'wrote', 'unchanged' or null on refusal. */
export function savePage(root: string, rel: string, text: string, io: CommandOptions['io']): 'wrote' | 'unchanged' | null {
  const path = join(root, rel);
  if (existsSync(path)) {
    if (lstatSync(path).isSymbolicLink()) { io.err(`error: ${rel} is a link; not writing through it`); return null; }
    const have = readFileSync(path, 'utf8');
    if (!have.includes(PAGE_MARK)) { io.err(`error: ${rel} exists and was not written by policyascode plan page; not replacing it`); return null; }
    if (have === text) return 'unchanged';
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return 'wrote';
}

/**
 * policyascode plan page: write master-plan.html from openspec/changes/*\/tasks.md. Offline: it reads files, runs `git log`
 * and sends nothing. A second run on the same inputs writes nothing.
 */
export async function planCommand(opts: PlanOptions): Promise<number> {
  const io = opts.io;
  const root = planRoot(opts.cwd);
  const data = buildData(root);
  if (data.tasks.length === 0) {
    io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing".');
    return 1;
  }
  const rel = opts.out ?? PAGE_PATH;
  const r = savePage(root, rel, renderPage(data), io);
  if (!r) return 1;
  io.out(r === 'wrote' ? `wrote ${rel}` : `${rel} is already current`);
  io.out('Open it from disk in a browser. It makes no request.');
  return 0;
}
