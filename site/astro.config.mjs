import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { unified } from '@astrojs/markdown-remark';
import remarkDocLinks from './src/lib/remark-doc-links.mjs';

export default defineConfig({
  site: 'https://policyascode.com',
  trailingSlash: 'never',
  integrations: [sitemap()],
  markdown: {
    // smartypants off: the site uses straight quotes and no typographic dashes.
    processor: unified({ remarkPlugins: [remarkDocLinks], smartypants: false }),
    shikiConfig: {
      theme: 'github-dark',
      langAlias: { rules: 'yaml', tests: 'yaml' },
    },
  },
});
