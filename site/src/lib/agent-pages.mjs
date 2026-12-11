// Shared by the page layout, the sitemap and the build step that writes the files for
// agents (Markdown copies, llms.txt, the MCP server card and the rest).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE_URL = 'https://policyascode.com';
export const GITHUB = 'https://github.com/RepoOps/policyascode';
export const NPM = 'https://www.npmjs.com/package/policyascode';

// Walk up to the folder with astro.config.mjs: Astro bundles this module into
// dist/.prerender, so a fixed relative path from import.meta.url would be wrong.
function findSiteRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(path.join(dir, 'astro.config.mjs'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return process.cwd();
    dir = up;
  }
}
export const siteRoot = findSiteRoot();
export const repoRoot = path.resolve(siteRoot, '..');
// Same as docs-dir.mjs, but safe to bundle.
const docsDir = path.resolve(siteRoot, process.env.POLICYASCODE_DOCS_DIR || '../docs');

/** The version of the `policyascode` npm package in this checkout. */
export function packageVersion() {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'packages/policyascode/package.json'), 'utf8'));
  return pkg.version;
}

/** "/" -> "/index.md", "/docs/quickstart" -> "/docs/quickstart.md". */
export function markdownPath(pathname) {
  const p = pathname.replace(/\/+$/, '');
  return p === '' ? '/index.md' : `${p}.md`;
}

/** The file a page is built from, relative to the repo root, or null. */
export function sourceFile(pathname) {
  const p = pathname.replace(/\/+$/, '') || '/';
  const candidates = [];
  if (p === '/spec') candidates.push(path.join(docsDir, 'spec.md'));
  if (p.startsWith('/docs/')) {
    const slug = p.slice('/docs/'.length);
    candidates.push(path.join(docsDir, `${slug}.md`), path.join(docsDir, slug, 'index.md'), path.join(docsDir, slug, 'README.md'));
  }
  const page = p === '/' ? 'index' : p.slice(1);
  candidates.push(path.join(siteRoot, 'src/pages', `${page}.astro`), path.join(siteRoot, 'src/pages', page, 'index.astro'));
  const hit = candidates.find((f) => existsSync(f));
  return hit ? path.relative(repoRoot, hit).replace(/\\/g, '/') : null;
}

const buildTime = new Date().toISOString();
const dateCache = new Map();

/**
 * When a page's source last changed, from git. Falls back to the build time when git has no
 * answer (a file not yet committed, or a checkout without history).
 */
export function lastModified(pathname) {
  const file = sourceFile(pathname);
  if (!file) return buildTime;
  if (dateCache.has(file)) return dateCache.get(file);
  let date = '';
  try {
    date = execFileSync('git', ['log', '-1', '--format=%cI', '--', file], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    date = '';
  }
  const iso = date ? new Date(date).toISOString() : buildTime;
  dateCache.set(file, iso);
  return iso;
}
