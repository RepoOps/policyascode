// After `astro build`, write the files agents read, from the same sources as the pages, so
// they cannot drift from the site:
//   - a Markdown copy of every page (/index.md, /spec.md, /docs/<page>.md)
//   - /llms.txt, /llms-full.txt, /sitemap.xml, /sitemap.md
//   - /.well-known/mcp/server-card.json and /.well-known/mcp.json
//   - /.well-known/agent-skills/index.json, with a sha256 digest of each SKILL.md
//   - /.well-known/security.txt
// scripts/check-agent-files.mjs checks the result.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { GITHUB, NPM, SITE_URL, lastModified, markdownPath, packageVersion, repoRoot, siteRoot, sourceFile } from '../lib/agent-pages.mjs';
import { docsDir } from '../lib/docs-dir.mjs';
import { docUrl } from '../lib/remark-doc-links.mjs';

const REPO_BLOB = `${GITHUB}/blob/main/`;
const SUMMARY =
  'POLICY.md is one policy file for every AI agent: what it may do and who approves. The policyascode CLI is free and open source (Apache 2.0). It validates and tests the file, compiles it for Claude Code, Codex, Cursor, Copilot and JSON, and serves it to any MCP client over a local stdio server.';

// ---------- pages ----------

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const decode = (s) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function readFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { data, body: text.slice(m[0].length) };
}

// Pages whose <title> repeats a doc page's title get a distinct name in llms.txt.
const TITLES = { '/trust': 'Trust center' };

/** Every built HTML page except 404, with its title, description and source. */
function collectPages(outDir) {
  const pages = [];
  for (const file of walk(outDir)) {
    const rel = path.relative(outDir, file).replace(/\\/g, '/');
    if (!rel.endsWith('index.html')) continue;
    const pathname = '/' + rel.replace(/(^|\/)index\.html$/, '');
    const html = readFileSync(file, 'utf8');
    if (/<meta name="robots" content="noindex/.test(html)) continue;
    const title = decode(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '').replace(/ \| policyascode$/, '');
    const description = decode(/<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '');
    const source = sourceFile(pathname);
    const doc = source?.endsWith('.md') ? readFrontMatter(readFileSync(path.join(repoRoot, source), 'utf8')) : null;
    pages.push({
      pathname: pathname.replace(/\/$/, '') || '/',
      file,
      html,
      title: doc?.data.title ?? TITLES[pathname] ?? title,
      description: doc?.data.description ?? description,
      section: doc?.data.section ?? null,
      order: doc?.data.order !== undefined ? Number(doc.data.order) : 999,
      source,
      doc,
    });
  }
  return pages.sort((a, b) => a.pathname.localeCompare(b.pathname));
}

const pageUrl = (p) => (p === '/' ? `${SITE_URL}/` : `${SITE_URL}${p}`);
const mdUrl = (p) => `${SITE_URL}${markdownPath(p)}`;

// ---------- Markdown copies ----------

/** Rewrite the relative links of a doc in docs/ to absolute URLs: doc pages to their .md copy, other repo files to GitHub. */
function rewriteDocLinks(body, sourceAbs) {
  const fromDir = path.dirname(sourceAbs);
  const fix = (url) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#')) return url;
    if (url.startsWith('/')) return SITE_URL + url;
    const [target, hash] = url.split('#');
    const suffix = hash ? `#${hash}` : '';
    const abs = path.resolve(fromDir, target);
    const relDocs = path.relative(docsDir, abs);
    if (!relDocs.startsWith('..') && !path.isAbsolute(relDocs) && /\.md$/i.test(target)) {
      return SITE_URL + markdownPath(docUrl(relDocs)) + suffix;
    }
    const relRepo = path.relative(path.resolve(docsDir, '..'), abs).replace(/\\/g, '/');
    if (!relRepo.startsWith('..')) return `${GITHUB}/${target.endsWith('/') ? 'tree' : 'blob'}/main/${relRepo}${suffix}`;
    return url;
  };
  let fence = null;
  return body
    .split('\n')
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
        return line;
      }
      if (fence) return line;
      return line.replace(/\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (_, url, t) => `](${fix(url)}${t})`);
    })
    .join('\n');
}

function turndown() {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  td.use(gfm);
  td.remove(['script', 'style', 'form', 'svg', 'button']);
  td.addRule('pre', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_, node) => {
      const code = node.textContent.replace(/\n+$/, '');
      const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((r) => r.length));
      const fence = '`'.repeat(Math.max(3, longest + 1));
      return `\n\n${fence}\n${code}\n${fence}\n\n`;
    },
  });
  return td;
}

function htmlToMarkdown(html) {
  const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
  // Cards put a title and its text in sibling inline elements; keep a space between them.
  const spaced = main.replace(/(<\/(?:span|strong|a|code|em|b)>)(?=<(?:span|strong|a|code|em|b)[\s>])/g, '$1 ');
  const abs = spaced.replace(/(href|src)="\/(?!\/)([^"]*)"/g, (_, attr, rest) => `${attr}="${SITE_URL}/${rest}"`);
  return turndown()
    .turndown(abs)
    .replace(/\[([^\]]*)\]\((https:\/\/policyascode\.com[^)]*)\)/g, (_, text, url) => `[${text.trim()}](${url})`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function yamlString(s) {
  return JSON.stringify(String(s));
}

const SITEMAP_FOOTER = `## Sitemap

Every page on this site is listed in the [sitemap](${SITE_URL}/sitemap.md), and [llms.txt](${SITE_URL}/llms.txt) gives a summary of each one.
`;

function pageBody(page) {
  if (page.doc) {
    const body = rewriteDocLinks(page.doc.body.trim(), path.join(repoRoot, page.source));
    return `# ${page.title}\n\n${page.description ? `${page.description}\n\n` : ''}${body}`;
  }
  return htmlToMarkdown(page.html);
}

function markdownCopy(page, body) {
  const front = [
    '---',
    `title: ${yamlString(page.title)}`,
    `description: ${yamlString(page.description)}`,
    `url: ${pageUrl(page.pathname)}`,
    `canonical: ${pageUrl(page.pathname)}`,
    `last_updated: ${lastModified(page.pathname).slice(0, 10)}`,
    ...(page.source ? [`source: ${REPO_BLOB}${page.source}`] : []),
    'license: CC-BY-4.0',
    '---',
  ].join('\n');
  return `${front}\n\n${body}\n\n${SITEMAP_FOOTER}`;
}

// ---------- llms.txt, sitemaps ----------

/** Pages grouped for llms.txt and sitemap.md. */
function groups(pages) {
  const by = (p) => pages.find((x) => x.pathname === p);
  const docs = pages.filter((p) => p.section);
  const inSection = (name) => docs.filter((d) => d.section === name).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  const planned = (p) => /planned/i.test(p.title);
  const start = [by('/'), ...inSection('Get started')].filter(Boolean);
  const reference = [...inSection('Reference').filter((p) => !planned(p)), by('/compilers')].filter(Boolean);
  const guides = inSection('Guides');
  const trust = [by('/trust'), ...inSection('Trust')].filter(Boolean);
  const listed = new Set([...start, ...reference, ...guides, ...trust]);
  const optional = pages.filter((p) => !listed.has(p));
  return [
    ['Start here', start],
    ['Reference', reference],
    ['Guides', guides],
    ['Trust', trust],
    ['More pages', optional],
  ];
}

const AGENT_FILES = [
  ['AGENTS.md', `${SITE_URL}/AGENTS.md`, 'How agents should use this site, the CLI and the MCP server.'],
  ['Agent skill: write-policy-md', `${SITE_URL}/.well-known/agent-skills/write-policy-md/SKILL.md`, 'Teaches an agent to write, test and build a POLICY.md with the CLI.'],
  ['auth.md', `${SITE_URL}/auth.md`, 'Nothing here needs authentication; the CLI and MCP server run locally with no account.'],
];

const MACHINE_FILES = [
  ['MCP server card', `${SITE_URL}/.well-known/mcp/server-card.json`, 'The local stdio MCP server: npx -y policyascode mcp, tool policy_explain, resource policy://current.'],
  ['JSON Schema for POLICY.md v0.2', `${SITE_URL}/schema/v0.2.json`, 'Schema for a parsed POLICY.md: front matter, rules and tests.'],
  ['JSON Schema for POLICY.md v0.1', `${SITE_URL}/schema/v0.1.json`, 'The same for a file that says spec 0.1 or names no spec.'],
  ['Critical key list', `${SITE_URL}/critical-classes/v1.json`, 'The action keys that always wait for a person, in six classes.'],
  ['Agent skills index', `${SITE_URL}/.well-known/agent-skills/index.json`, 'Agent Skills discovery index, v0.2.0, with sha256 digests.'],
  ['API catalog', `${SITE_URL}/.well-known/api-catalog`, 'RFC 9727 linkset of the schema, the MCP server card and the docs.'],
];

const link = (title, url, note) => `- [${title}](${url})${note ? `: ${note}` : ''}`;

function llmsTxt(pages) {
  const out = [
    '# policyascode',
    '',
    `> ${SUMMARY}`,
    '',
    'Every page below links to its Markdown copy: the page URL plus `.md`, and `/index.md` for the home page. Sending `Accept: text/markdown` to a page URL returns the same Markdown. The site is static and public: no API, no sign-in.',
    '',
  ];
  for (const [name, list] of groups(pages)) {
    if (name === 'More pages' || list.length === 0) continue;
    out.push(`## ${name}`, '', ...list.map((p) => link(p.title, mdUrl(p.pathname), p.description)), '');
  }
  out.push('## For agents', '', ...AGENT_FILES.map((f) => link(...f)), '');
  out.push(
    '## Optional',
    '',
    link('llms-full.txt', `${SITE_URL}/llms-full.txt`, 'The spec, every doc page and the example policies in one file.'),
    link('Sitemap', `${SITE_URL}/sitemap.md`, 'Every page on the site, with its HTML and Markdown URLs.'),
    ...groups(pages).find(([n]) => n === 'More pages')[1].map((p) => link(p.title, mdUrl(p.pathname), p.description)),
    ...MACHINE_FILES.map((f) => link(...f)),
    link('Source on GitHub', GITHUB, 'The site, the docs, the CLI and the examples, in one repo.'),
    link('npm package', NPM, 'policyascode on npm; it runs @policyascode/cli.'),
    '',
  );
  return out.join('\n');
}

function exampleFiles() {
  const dir = path.join(repoRoot, 'examples');
  if (!existsSync(dir)) return [];
  return walk(dir)
    .filter((f) => path.basename(f) === 'POLICY.md')
    .map((f) => path.relative(repoRoot, f).replace(/\\/g, '/'))
    .sort();
}

function llmsFullTxt(pages, bodies) {
  const order = groups(pages).flatMap(([, list]) => list);
  const out = [
    '# policyascode: full text',
    '',
    `> ${SUMMARY}`,
    '',
    `This file holds every page of ${SITE_URL} as Markdown, followed by the example POLICY.md files from the repo. A short index is at ${SITE_URL}/llms.txt. Docs are CC BY 4.0; code is Apache 2.0.`,
  ];
  for (const p of order) {
    out.push('', '---', '', `Source: ${pageUrl(p.pathname)}`, `Markdown: ${mdUrl(p.pathname)}`, '', bodies.get(p.pathname));
  }
  out.push('', '---', '', '# Example policies', '', `Each of these passes \`policyascode test\`. Source: ${GITHUB}/tree/main/examples`);
  for (const rel of exampleFiles()) {
    out.push('', `## ${rel}`, '', `Source: ${REPO_BLOB}${rel}`, '', '`````md', readFileSync(path.join(repoRoot, rel), 'utf8').trimEnd(), '`````');
  }
  return out.join('\n') + '\n';
}

function sitemapXml(pages) {
  const urls = pages
    .map((p) => `  <url>\n    <loc>${pageUrl(p.pathname)}</loc>\n    <lastmod>${lastModified(p.pathname)}</lastmod>\n  </url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

function sitemapMd(pages) {
  const out = ['# Sitemap of policyascode.com', '', `> Every page on ${SITE_URL}, with its HTML URL and its Markdown copy. Summaries are in [llms.txt](${SITE_URL}/llms.txt).`, ''];
  for (const [name, list] of groups(pages)) {
    if (list.length === 0) continue;
    out.push(`## ${name}`, '');
    for (const p of list) out.push(`- [${p.title}](${pageUrl(p.pathname)}) ([Markdown](${mdUrl(p.pathname)})): ${p.description}`);
    out.push('');
  }
  out.push('## Files for agents', '', ...[...AGENT_FILES, ...MACHINE_FILES].map((f) => link(...f)), link('llms.txt', `${SITE_URL}/llms.txt`), link('llms-full.txt', `${SITE_URL}/llms-full.txt`), link('sitemap.xml', `${SITE_URL}/sitemap.xml`), '');
  return out.join('\n');
}

// ---------- .well-known ----------

function serverCard() {
  const version = packageVersion();
  const card = JSON.parse(readFileSync(path.join(siteRoot, 'src/agent/mcp-server-card.json'), 'utf8'));
  card.version = version;
  card.serverInfo.version = version;
  card.packages = card.packages.map((p) => ({ ...p, version }));
  return JSON.stringify(card, null, 2) + '\n';
}

export function skillsIndex(outDir) {
  const base = path.join(outDir, '.well-known/agent-skills');
  const skills = [];
  for (const name of readdirSync(base).sort()) {
    const file = path.join(base, name, 'SKILL.md');
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    const { data } = readFrontMatter(bytes.toString('utf8'));
    skills.push({
      name: data.name,
      type: 'skill-md',
      description: data.description,
      url: `/.well-known/agent-skills/${name}/SKILL.md`,
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    });
  }
  return JSON.stringify({ $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json', skills }, null, 2) + '\n';
}

function securityTxt() {
  const expires = new Date(Date.now() + 360 * 24 * 3600 * 1000);
  expires.setUTCHours(0, 0, 0, 0);
  return [
    'Contact: https://github.com/RepoOps/policyascode/security/advisories/new',
    `Expires: ${expires.toISOString().replace('.000Z', 'Z')}`,
    'Preferred-Languages: en',
    `Canonical: ${SITE_URL}/.well-known/security.txt`,
    `Policy: ${REPO_BLOB}SECURITY.md`,
    '',
  ].join('\n');
}

// ---------- integration ----------

function write(outDir, rel, content) {
  const file = path.join(outDir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

export function writeAgentFiles(outDir) {
  const pages = collectPages(outDir);
  const bodies = new Map();
  for (const page of pages) {
    const body = pageBody(page);
    bodies.set(page.pathname, body);
    write(outDir, markdownPath(page.pathname), markdownCopy(page, body));
  }
  write(outDir, 'llms.txt', llmsTxt(pages));
  write(outDir, 'llms-full.txt', llmsFullTxt(pages, bodies));
  write(outDir, 'sitemap.xml', sitemapXml(pages));
  write(outDir, 'sitemap.md', sitemapMd(pages));
  const card = serverCard();
  write(outDir, '.well-known/mcp/server-card.json', card);
  write(outDir, '.well-known/mcp.json', card);
  write(outDir, '.well-known/agent-skills/index.json', skillsIndex(outDir));
  write(outDir, '.well-known/security.txt', securityTxt());
  return pages;
}

export default function agentFiles() {
  return {
    name: 'policyascode-agent-files',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        const pages = writeAgentFiles(fileURLToPath(dir));
        logger.info(`wrote Markdown copies of ${pages.length} pages, llms.txt, sitemaps and .well-known files`);
      },
    },
  };
}
