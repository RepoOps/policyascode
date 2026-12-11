// Builds the `headers` list of site/vercel.json from the pages in dist/sitemap.xml.
// Each HTML page gets Link headers that point agents at its Markdown copy, llms.txt, the API
// catalog, the MCP server card and the docs; each Markdown copy gets a canonical Link back
// to its page. Run `npm -w site run agent:sync` after adding or removing a page;
// scripts/check-agent-files.mjs fails the build when vercel.json is out of date.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_URL = 'https://policyascode.com';
const here = path.dirname(fileURLToPath(import.meta.url));
export const siteDir = path.resolve(here, '..');
export const vercelPath = path.join(siteDir, 'vercel.json');

export const markdownPath = (p) => (p === '/' ? '/index.md' : `${p.replace(/\/+$/, '')}.md`);

/** Page paths from the built sitemap.xml, such as "/" and "/docs/quickstart". */
export function builtPages(distDir = path.join(siteDir, 'dist')) {
  const xml = readFileSync(path.join(distDir, 'sitemap.xml'), 'utf8');
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname.replace(/\/+$/, '') || '/');
}

const DISCOVERY = [
  '</llms.txt>; rel="describedby"; type="text/plain"',
  '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
  '</.well-known/mcp/server-card.json>; rel="service-desc"; type="application/json"',
  '</docs>; rel="service-doc"; type="text/html"',
];

const CORS = { key: 'Access-Control-Allow-Origin', value: '*' };

export function headers(pages) {
  const fixed = [
    {
      source: '/(.*)',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    },
    { source: '/(.*)\\.md', headers: [{ key: 'Content-Type', value: 'text/markdown; charset=utf-8' }, CORS] },
    { source: '/(llms|llms-full)\\.txt', headers: [{ key: 'Content-Type', value: 'text/plain; charset=utf-8' }, CORS] },
    { source: '/schema/(.*)', headers: [CORS] },
    { source: '/.well-known/(.*)', headers: [CORS, { key: 'Cache-Control', value: 'public, max-age=3600' }] },
    {
      source: '/.well-known/api-catalog',
      headers: [
        { key: 'Content-Type', value: 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"' },
        { key: 'Link', value: '</.well-known/api-catalog>; rel="api-catalog"' },
      ],
    },
    {
      source: '/.well-known/(mcp/server-card\\.json|mcp\\.json|ai-catalog\\.json|agent-skills/index\\.json)',
      headers: [{ key: 'Content-Type', value: 'application/json; charset=utf-8' }],
    },
    { source: '/.well-known/security.txt', headers: [{ key: 'Content-Type', value: 'text/plain; charset=utf-8' }] },
  ];
  const perPage = pages.flatMap((p) => {
    const md = markdownPath(p);
    return [
      {
        source: p,
        headers: [
          { key: 'Link', value: [`<${md}>; rel="alternate"; type="text/markdown"`, ...DISCOVERY].join(', ') },
          { key: 'Vary', value: 'Accept' },
        ],
      },
      {
        source: md,
        headers: [{ key: 'Link', value: `<${SITE_URL}${p === '/' ? '/' : p}>; rel="canonical", </llms.txt>; rel="describedby"; type="text/plain"` }],
      },
    ];
  });
  return [...fixed, ...perPage];
}

export function expectedVercelJson(pages) {
  const current = JSON.parse(readFileSync(vercelPath, 'utf8'));
  return { ...current, headers: headers(pages) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const next = expectedVercelJson(builtPages());
  writeFileSync(vercelPath, JSON.stringify(next, null, 2) + '\n');
  console.log(`vercel.json: headers for ${builtPages().length} pages`);
}
