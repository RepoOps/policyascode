import { existsSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { besideRoot, checkPath, list, storedPath, type Places } from './places.js';
import { sourceId, type Kind, type Source } from './types.js';

// Discovery lists names only. It opens no file, page or record (wp-201 43.2). A website a repo or a file names is offered after that
// source is turned on and read, never before.

const DESIGNS = /design|mockup|wireframe|figma|screens?|prototype/i;
const STRATEGY = /strategy|research|roadmap|vision|market|pitch/i;
const COSTS = /invoice|billing|receipt|expense/i;
const NOTES = /notes|ideas|journal|plans?$/i;
const EXPORT_NAME = /feedback|export|request|survey|ticket|review|customer|lead/i;
const DATA_FILE = /\.(csv|json)$/i;
const TEXT_FILE = /\.(md|txt)$/i;
/** Files that name hosts and services. */
const SERVICE_FILES = /^(package\.json|vercel\.json|netlify\.toml|fly\.toml|railway\.(json|toml)|wrangler\.(toml|jsonc?)|dockerfile|docker-compose\.ya?ml|render\.yaml|CNAME|README\.md)$/i;
/** Folders under the user folder that are looked at, one level. */
const USER_FOLDERS = ['Documents', 'Downloads', 'Design', 'Desktop', 'Code', 'Projects'];
const MAX_EACH = 40;

export const productOf = (name: string): string => name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 60);

export interface Found {
  sources: Source[];
  /** Assistant tools whose settings folder is on this machine. Names only. */
  tools: string[];
}

export interface DiscoverOptions {
  env?: Record<string, string | undefined>;
}

/** Everything that could be a source, all off. */
export function discover(p: Places, o: DiscoverOptions = {}): Found {
  const out: Source[] = [];
  const seen = new Set<string>();
  const add = (kind: Kind, at: string, product: string) => {
    const s: Source = { kind, at, product, on: false };
    if (!seen.has(sourceId(s))) { seen.add(sourceId(s)); out.push(s); }
  };
  const addPath = (kind: Kind, abs: string, product: string) => {
    const at = storedPath(p, abs);
    if ('path' in checkPath(p, at)) add(kind, at, product);
  };
  const isRepo = (dir: string) => existsSync(join(dir, '.git'));
  const project = (dir: string) => {
    const name = basename(dir);
    addPath('repo', dir, productOf(name));
    const remote = p.git.remote(dir);
    if (remote) add('repo', `github:${remote}`, productOf(name));
    return remote;
  };

  // this project, then what is beside it
  const here = productOf(basename(p.root));
  let remote: string | null = null;
  if (isRepo(p.root)) remote = project(p.root);
  else addPath('folder', p.root, here);
  const inHere = list(p, p.root);
  for (const e of inHere) {
    if (e.dir && /^docs?$/i.test(e.name)) addPath('folder', e.path, here);
    else if (e.dir && DESIGNS.test(e.name)) addPath('designs', e.path, here);
    else if (e.dir && STRATEGY.test(e.name)) addPath('strategy', e.path, here);
    else if (e.dir && NOTES.test(e.name)) addPath('folder', e.path, here);
    else if (!e.dir && DATA_FILE.test(e.name) && EXPORT_NAME.test(e.name)) addPath('export', e.path, here);
    else if (!e.dir && SERVICE_FILES.test(e.name)) addPath('file', e.path, here);
    else if (!e.dir && STRATEGY.test(e.name) && TEXT_FILE.test(e.name)) addPath('strategy', e.path, here);
  }
  const beside = besideRoot(p);
  const sibling = (beside ? list(p, beside) : []).filter((e) => e.dir && e.path !== p.root);
  for (const e of sibling.filter((x) => isRepo(x.path)).slice(0, MAX_EACH)) project(e.path);
  for (const e of sibling.filter((x) => !isRepo(x.path) && x.path !== p.home).slice(0, MAX_EACH)) {
    if (!USER_FOLDERS.includes(e.name)) addPath(kindOfFolder(e.name) ?? 'folder', e.path, productOf(e.name));
  }

  // the usual folders of the user: only names that look like something a plan is built from
  for (const top of USER_FOLDERS) {
    const dir = join(p.home, top);
    if (!existsSync(dir) || !statSync(dir).isDirectory() || dir === beside) continue;
    let n = 0;
    for (const e of list(p, dir)) {
      if (n >= MAX_EACH || e.path === p.root) continue;
      const before = out.length;
      if (e.dir && isRepo(e.path)) project(e.path);
      else if (e.dir) {
        const kind = kindOfFolder(e.name);
        if (kind) addPath(kind, e.path, kind === 'folder' && !COSTS.test(e.name) ? productOf(e.name) : 'all');
        else if (top === 'Design') addPath('designs', e.path, productOf(e.name));
      } else if (DATA_FILE.test(e.name) && EXPORT_NAME.test(e.name)) addPath('export', e.path, 'all');
      else if (TEXT_FILE.test(e.name) && STRATEGY.test(e.name)) addPath('strategy', e.path, 'all');
      n += out.length - before;
    }
  }

  // tools on this machine
  const tools: string[] = [];
  for (const [dir, name, logs] of [['.claude', 'Claude Code', 'projects'], ['.codex', 'Codex', 'sessions'], ['.cursor', 'Cursor', ''], ['.copilot', 'Copilot', '']] as const) {
    if (!existsSync(join(p.home, dir))) continue;
    tools.push(name);
    if (logs && existsSync(join(p.home, dir, logs))) add('logs', `~/${dir}/${logs}`, 'all');
  }
  if (remote && existsSync(join(p.root, '.github', 'workflows'))) add('connector', 'connector:ci', 'all');
  if (remote && inHere.some((e) => /^(vercel\.json|netlify\.toml|fly\.toml|railway\.(json|toml))$/i.test(e.name))) add('connector', 'connector:deploys', 'all');
  if (o.env?.SENTRY_AUTH_TOKEN) add('connector', 'connector:errors', 'all');
  if (existsSync(join(p.root, 'openspec', 'factory', 'cost-export.json'))) add('connector', 'connector:costs', 'all');
  return { sources: out, tools };
}

function kindOfFolder(name: string): Kind | null {
  if (DESIGNS.test(name)) return 'designs';
  if (STRATEGY.test(name)) return 'strategy';
  if (COSTS.test(name) || NOTES.test(name)) return 'folder';
  return null;
}
