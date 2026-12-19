// Runs after `astro build`. Fails when a file agents read is missing, malformed or out of
// step with the site: the Markdown copies, llms.txt, llms-full.txt, the sitemaps, the MCP
// server card, the agent skills digests, security.txt, the catalogs and vercel.json.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { builtPages, expectedVercelJson, markdownPath, siteDir, vercelPath } from './agent-routes.mjs';

const dist = path.join(siteDir, 'dist');
const SITE = 'https://policyascode.com';
const problems = [];
const fail = (msg) => problems.push(msg);
const read = (rel) => {
  const f = path.join(dist, rel);
  if (!existsSync(f)) {
    fail(`missing dist/${rel}`);
    return '';
  }
  return readFileSync(f, 'utf8');
};
const json = (rel) => {
  const text = read(rel);
  try {
    return text ? JSON.parse(text) : null;
  } catch (e) {
    fail(`dist/${rel} is not JSON: ${e.message}`);
    return null;
  }
};
const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The dist file a site URL is served from, or null. */
function distFileFor(url) {
  const p = decodeURIComponent(new URL(url).pathname);
  for (const rel of [p, `${p}/index.html`, `${p}.html`]) {
    const f = path.join(dist, rel);
    if (existsSync(f) && statSync(f).isFile()) return f;
  }
  return null;
}

// ---- pages and their Markdown copies ----
const pages = builtPages(dist);
if (pages.length < 10) fail(`sitemap.xml lists only ${pages.length} pages`);
const sitemap = read('sitemap.xml');
if ((sitemap.match(/<lastmod>/g) ?? []).length !== pages.length) fail('sitemap.xml: every <url> needs a <lastmod>');

for (const p of pages) {
  const htmlRel = p === '/' ? 'index.html' : `${p.slice(1)}/index.html`;
  const html = read(htmlRel);
  const md = read(markdownPath(p).slice(1));
  if (!html || !md) continue;
  const where = `page ${p}`;
  if (!html.includes(`<link rel="alternate" type="text/markdown" href="${markdownPath(p)}"`)) fail(`${where}: no <link rel="alternate" type="text/markdown">`);
  if (!html.includes('<link rel="describedby" type="text/plain" href="/llms.txt"')) fail(`${where}: no <link rel="describedby">`);
  if (!html.includes('<meta name="robots" content="max-snippet:-1, max-image-preview:large"')) fail(`${where}: no robots meta`);
  if (!html.includes(`<link rel="canonical" href="${SITE}${p === '/' ? '/' : p}"`)) fail(`${where}: canonical link is not ${SITE}${p}`);
  if (!html.includes('document.modelContext')) fail(`${where}: no WebMCP script`);
  const types = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => {
    try {
      return [JSON.parse(m[1])['@type']].flat();
    } catch {
      fail(`${where}: JSON-LD does not parse`);
      return [];
    }
  });
  for (const t of ['Organization', 'WebSite', 'SoftwareApplication', 'BreadcrumbList']) {
    if (!types.includes(t)) fail(`${where}: JSON-LD has no ${t}`);
  }
  if (!types.includes('WebPage') && !types.includes('TechArticle')) fail(`${where}: JSON-LD has no WebPage or TechArticle`);
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md)?.[1] ?? '';
  for (const key of ['title', 'description', 'url', 'last_updated']) {
    if (!new RegExp(`^${key}: .+`, 'm').test(front)) fail(`${markdownPath(p)}: front matter has no ${key}`);
  }
  if (!front.includes(`url: ${SITE}${p === '/' ? '/' : p}`)) fail(`${markdownPath(p)}: url is not the page URL`);
  if (!/^## Sitemap$/m.test(md)) fail(`${markdownPath(p)}: no ## Sitemap section`);
  if (md.split('---\n').slice(2).join('').trim().length < 200) fail(`${markdownPath(p)}: almost no content`);
}

// ---- every page uses the same family header and footer, byte for byte (2026-12-19) ----
{
  const cut = (html, open, close) => { const i = html.indexOf(open); const j = html.indexOf(close, i); return i < 0 || j < 0 ? '' : html.slice(i, j + close.length); };
  const htmlFiles = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.html')) htmlFiles.push(p); } };
  walk(dist);
  const ref = readFileSync(path.join(dist, 'index.html'), 'utf8');
  const header = cut(ref, '<header class="site">', '</header>');
  const footer = cut(ref, '<footer class="site">', '</footer>');
  if (!header || !footer) fail('home page: no family header or footer');
  for (const f of htmlFiles) {
    const html = readFileSync(f, 'utf8');
    const rel = path.relative(dist, f);
    if (cut(html, '<header class="site">', '</header>') !== header) fail(`${rel}: the header is not the family header of the home page`);
    if (cut(html, '<footer class="site">', '</footer>') !== footer) fail(`${rel}: the footer is not the family footer of the home page`);
    if (/class="site-(header|footer)"/.test(html)) fail(`${rel}: still has the old site header or footer`);
    if (!html.includes('<a class="skip-link" href="#content">') || !html.includes('<main class="') || !html.includes('id="content"')) fail(`${rel}: no skip link or no main landmark with id content`);
  }
}

// ---- the home page keeps what an agent follows (the 2026-12 redesign hides it from the eye) ----
{
  const html = read('index.html');
  const md = read('index.md');
  const links = [
    '/docs/for-tool-builders',
    '/docs/why',
    '/docs/cli',
    '/spec',
    '/llms.txt',
    '/llms-full.txt',
    '/AGENTS.md',
    '/.well-known/mcp/server-card.json',
    '/.well-known/ai-catalog.json',
    'https://github.com/RepoOps/policyascode',
    'https://www.npmjs.com/package/policyascode',
  ];
  for (const l of links) {
    if (!html.includes(`href="${l}"`)) fail(`home page: no link to ${l} in its agent links`);
    const abs = l.startsWith('http') ? l : `${SITE}${l}`;
    if (!md.includes(`(${abs})`)) fail(`index.md: no link to ${abs}`);
  }
  for (const needle of ['npx policyascode mcp', 'policy_explain', 'policy.json']) {
    if (!md.includes(needle)) fail(`index.md: lacks "${needle}"`);
  }
  if (!html.includes('<link rel="ai-catalog" href="/.well-known/ai-catalog.json"')) fail('home page: no ai-catalog link');
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const app = ld.find((n) => [n['@type']].flat().includes('SoftwareApplication'));
  if (!app?.codeRepository || !app?.installUrl) fail('home page: the SoftwareApplication JSON-LD has no codeRepository or installUrl');
  for (const f of ['.well-known/mcp/server-card.json', '.well-known/ai-catalog.json', 'llms-full.txt', 'AGENTS.md']) read(f);
  const mw = readFileSync(path.join(siteDir, 'middleware.js'), 'utf8');
  if (!/Vary: 'Accept'/.test(mw)) fail('middleware.js no longer sends Vary: Accept');
}

// ---- llms.txt, llms-full.txt, sitemap.md ----
const llms = read('llms.txt');
if (llms) {
  if (!/^# \S/.test(llms)) fail('llms.txt must start with an H1');
  if (!/^> \S/m.test(llms)) fail('llms.txt has no blockquote summary');
  if (!/^## Optional$/m.test(llms)) fail('llms.txt has no ## Optional section');
  for (const p of pages) if (!llms.includes(`(${SITE}${markdownPath(p)})`)) fail(`llms.txt does not list ${markdownPath(p)}`);
}
const full = read('llms-full.txt');
if (full) {
  if (full.length < 50000) fail(`llms-full.txt is only ${full.length} bytes`);
  for (const needle of ['## Rules blocks', '## When expressions', '## mcp', 'examples/solo/POLICY.md']) {
    if (!full.includes(needle)) fail(`llms-full.txt lacks "${needle}"`);
  }
}
const sitemapMd = read('sitemap.md');
for (const [name, text] of [['llms.txt', llms], ['sitemap.md', sitemapMd], ['AGENTS.md', read('AGENTS.md')], ['auth.md', read('auth.md')]]) {
  for (const m of text.matchAll(/\]\((https:\/\/policyascode\.com[^)\s#]*)/g)) {
    if (!distFileFor(m[1])) fail(`${name} links to ${m[1]}, which the build does not have`);
  }
}

// ---- robots.txt ----
const robots = read('robots.txt');
for (const needle of ['Content-Signal: search=yes, ai-input=yes, ai-train=yes', `Sitemap: ${SITE}/sitemap.xml`, `Sitemap: ${SITE}/sitemap-index.xml`, 'User-agent: GPTBot', 'User-agent: ClaudeBot']) {
  if (!robots.includes(needle)) fail(`robots.txt lacks "${needle}"`);
}
if (/^Disallow:\s*\S/m.test(robots)) fail('robots.txt disallows something; agents must be able to read every page');

// ---- MCP server card ----
const version = JSON.parse(readFileSync(path.join(siteDir, '../packages/policyascode/package.json'), 'utf8')).version;
const card = json('.well-known/mcp/server-card.json');
const cardCopy = json('.well-known/mcp.json');
const template = JSON.parse(readFileSync(path.join(siteDir, 'src/agent/mcp-server-card.json'), 'utf8'));
if (card) {
  if (!deepEqual(card, cardCopy)) fail('.well-known/mcp.json differs from .well-known/mcp/server-card.json');
  if (card.version !== version || card.serverInfo?.version !== version || card.packages?.[0]?.version !== version) {
    fail(`server card version is not ${version}, the policyascode package version`);
  }
  if (!deepEqual(card.tools, template.tools) || !deepEqual(card.resources, template.resources)) fail('server card tools or resources differ from src/agent/mcp-server-card.json');
  if (!card.tools?.some((t) => t.name === 'policy_explain')) fail('server card does not list policy_explain');
  // The MCP registry server.json schema: $schema, a namespaced name, a description of at most 100 characters.
  if (!/^https:\/\/static\.modelcontextprotocol\.io\/schemas\//.test(card.$schema ?? '')) fail('server card has no MCP $schema');
  if (!/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(card.name ?? '') || !(card.description?.length <= 100)) fail('server card name or description does not fit the MCP registry schema');
}

// ---- agent skills ----
const skills = json('.well-known/agent-skills/index.json');
if (skills) {
  if (skills.$schema !== 'https://schemas.agentskills.io/discovery/0.2.0/schema.json') fail('agent-skills index: wrong $schema');
  const dirs = readdirSync(path.join(dist, '.well-known/agent-skills')).filter((d) => existsSync(path.join(dist, '.well-known/agent-skills', d, 'SKILL.md')));
  if (skills.skills?.length !== dirs.length || dirs.length === 0) fail('agent-skills index does not list every SKILL.md');
  for (const s of skills.skills ?? []) {
    const file = path.join(dist, s.url ?? '');
    if (!existsSync(file)) {
      fail(`agent skill ${s.name}: ${s.url} is missing`);
      continue;
    }
    const digest = `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
    if (s.digest !== digest) fail(`agent skill ${s.name}: digest ${s.digest} does not match ${digest}`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.name ?? '') || s.name.length > 64) fail(`agent skill name "${s.name}" is not valid`);
    if (path.basename(path.dirname(file)) !== s.name) fail(`agent skill ${s.name}: folder name differs from name`);
    if (s.type !== 'skill-md' || !s.description || s.description.length > 1024) fail(`agent skill ${s.name}: bad type or description`);
  }
}

// ---- security.txt, catalogs ----
const security = read('.well-known/security.txt');
const expires = /^Expires: (\S+)$/m.exec(security)?.[1];
const days = expires ? (Date.parse(expires) - Date.now()) / 86400000 : -1;
if (!/^Contact: https:\/\//m.test(security)) fail('security.txt has no Contact');
if (!(days > 30 && days <= 366)) fail(`security.txt Expires ${expires} is not between 30 days and a year away`);
const apiCatalog = json('.well-known/api-catalog');
if (apiCatalog && !Array.isArray(apiCatalog.linkset)) fail('api-catalog has no linkset array');
for (const entry of apiCatalog?.linkset ?? []) {
  for (const rel of Object.keys(entry).filter((k) => k !== 'anchor')) {
    for (const l of entry[rel]) if (new URL(l.href).origin === SITE && !distFileFor(l.href)) fail(`api-catalog links to ${l.href}, which the build does not have`);
  }
}
const aiCatalog = json('.well-known/ai-catalog.json');
if (aiCatalog) {
  if (!aiCatalog.specVersion || !aiCatalog.host?.displayName || !aiCatalog.host?.identifier) fail('ai-catalog.json: needs specVersion and host');
  for (const e of aiCatalog.entries ?? []) {
    if (!e.identifier || !e.displayName || !e.type || !e.url || !distFileFor(e.url)) fail(`ai-catalog.json entry ${e.identifier} is incomplete or points at a missing file`);
  }
}

// ---- vercel.json ----
if (!deepEqual(JSON.parse(readFileSync(vercelPath, 'utf8')), expectedVercelJson(pages))) {
  fail('vercel.json headers are out of date: run `npm -w site run agent:sync` and commit vercel.json');
}

// ---- no dashes or curly quotes in generated text ----
const generated = ['llms.txt', 'llms-full.txt', 'sitemap.md', ...pages.map((p) => markdownPath(p).slice(1))];
for (const rel of generated) {
  const text = existsSync(path.join(dist, rel)) ? readFileSync(path.join(dist, rel), 'utf8') : '';
  if (/[\u2013\u2014\u2018\u2019\u201C\u201D]/.test(text)) fail(`dist/${rel} has an em or en dash or a curly quote`);
}

if (problems.length) {
  console.error(problems.map((p) => `agent files: ${p}`).join('\n'));
  console.error(`${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`Agent files OK: ${pages.length} pages with Markdown copies, llms.txt, llms-full.txt, sitemaps, server card, skills, security.txt, catalogs.`);
