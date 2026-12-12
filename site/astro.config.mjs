import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { unified } from '@astrojs/markdown-remark';
import remarkDocLinks from './src/lib/remark-doc-links.mjs';
import remarkSchemaTables from './src/lib/remark-schema-tables.mjs';
import remarkRowSources from './src/lib/remark-row-sources.mjs';
import agentFiles from './src/integrations/agent-files.mjs';
import { lastModified } from './src/lib/agent-pages.mjs';

export default defineConfig({
  site: 'https://policyascode.com',
  trailingSlash: 'never',
  integrations: [
    sitemap({
      filter: (page) => !/\/404\/?$/.test(page),
      serialize: (item) => ({ ...item, lastmod: lastModified(new URL(item.url).pathname) }),
    }),
    agentFiles(),
  ],
  markdown: {
    // smartypants off: the site uses straight quotes and no typographic dashes.
    processor: unified({ remarkPlugins: [remarkDocLinks, remarkSchemaTables, remarkRowSources], smartypants: false }),
    shikiConfig: {
      theme: 'github-dark',
      langAlias: { rules: 'yaml', tests: 'yaml' },
      // Tag each code block with its language, as class="language-<lang>" on <code>.
      transformers: [{ code(node) { this.addClassToHast(node, `language-${this.options.lang}`); } }],
    },
  },
});
