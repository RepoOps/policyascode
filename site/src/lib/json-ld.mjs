// Structured data (schema.org JSON-LD) for every page: the publisher, the site, the CLI,
// the page itself and its breadcrumb trail.
import { GITHUB, NPM, SITE_URL, lastModified, markdownPath, packageVersion } from './agent-pages.mjs';

const ORG_ID = `${SITE_URL}/#organization`;
const SITE_ID = `${SITE_URL}/#website`;
const APP_ID = `${SITE_URL}/#software`;

export function organization() {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: 'PromptReports',
    url: 'https://promptreports.ai/',
    logo: `${SITE_URL}/apple-touch-icon.png`,
    sameAs: ['https://github.com/RepoOps'],
  };
}

export function website() {
  return {
    '@type': 'WebSite',
    '@id': SITE_ID,
    name: 'policyascode',
    url: `${SITE_URL}/`,
    description: 'Docs and spec for POLICY.md, one policy file for every AI agent, and the open source policyascode CLI.',
    inLanguage: 'en-US',
    publisher: { '@id': ORG_ID },
    license: 'https://creativecommons.org/licenses/by/4.0/',
  };
}

export function software() {
  return {
    '@type': ['SoftwareApplication', 'SoftwareSourceCode'],
    '@id': APP_ID,
    name: 'policyascode',
    alternateName: '@policyascode/cli',
    description:
      'Command line tool that validates, tests and compiles POLICY.md for Claude Code, Codex, Cursor, Copilot and JSON, and serves it to MCP clients over a local stdio server.',
    url: `${SITE_URL}/`,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Windows, macOS, Linux',
    softwareRequirements: 'Node.js 20 or later',
    softwareVersion: packageVersion(),
    downloadUrl: NPM,
    installUrl: `${SITE_URL}/docs/quickstart`,
    codeRepository: GITHUB,
    programmingLanguage: 'TypeScript',
    runtimePlatform: 'Node.js',
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', availability: 'https://schema.org/InStock', url: NPM },
    author: { '@id': ORG_ID },
    publisher: { '@id': ORG_ID },
  };
}

function crumbs(pathname, title) {
  const items = [{ name: 'Home', url: `${SITE_URL}/` }];
  if (pathname.startsWith('/docs/')) items.push({ name: 'Docs', url: `${SITE_URL}/docs` });
  if (pathname !== '/') items.push({ name: title, url: `${SITE_URL}${pathname}` });
  return {
    '@type': 'BreadcrumbList',
    '@id': `${items[items.length - 1].url}#breadcrumb`,
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: it.url })),
  };
}

/** The JSON-LD nodes for one page, each a standalone document for its own script tag. */
export function jsonLd({ pathname, title, description, article }) {
  const url = pathname === '/' ? `${SITE_URL}/` : `${SITE_URL}${pathname}`;
  const page = {
    '@type': article ? 'TechArticle' : 'WebPage',
    '@id': `${url}#page`,
    url,
    name: title,
    headline: title,
    description,
    inLanguage: 'en-US',
    dateModified: lastModified(pathname),
    isPartOf: { '@id': SITE_ID },
    publisher: { '@id': ORG_ID },
    about: { '@id': APP_ID },
    license: 'https://creativecommons.org/licenses/by/4.0/',
    encoding: { '@type': 'MediaObject', encodingFormat: 'text/markdown', contentUrl: `${SITE_URL}${markdownPath(pathname)}` },
  };
  const trail = crumbs(pathname, title);
  page.breadcrumb = { '@id': trail['@id'] };
  if (article) page.author = { '@id': ORG_ID };
  return [organization(), website(), software(), page, trail].map((node) => ({ '@context': 'https://schema.org', ...node }));
}
