import path from 'node:path';
import { visit } from 'unist-util-visit';
import { docsDir } from './docs-dir.mjs';

const REPO = 'https://github.com/RepoOps/policyascode/blob/main/';

export function docUrl(relFromDocs) {
  const slug = relFromDocs
    .replace(/\\/g, '/')
    .replace(/\.md$/i, '')
    .replace(/(^|\/)(index|readme)$/i, '')
    .toLowerCase();
  if (slug === 'spec') return '/spec';
  return slug ? `/docs/${slug}` : '/docs';
}

// Docs are written to read well on GitHub, so they link to each other as
// relative .md files. Point those links at the site pages instead, and send
// links that leave docs/ (examples, the CLI source) to GitHub.
export default function remarkDocLinks() {
  return (tree, file) => {
    const fromDir = file?.path ? path.dirname(file.path) : docsDir;
    visit(tree, ['link', 'definition'], (node) => {
      const url = node.url;
      if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') || url.startsWith('/')) return;
      const [target, hash] = url.split('#');
      const abs = path.resolve(fromDir, target);
      const relDocs = path.relative(docsDir, abs);
      const suffix = hash ? `#${hash}` : '';
      if (!relDocs.startsWith('..') && !path.isAbsolute(relDocs)) {
        if (/\.md$/i.test(target)) node.url = docUrl(relDocs) + suffix;
        // Other files in docs/ (docs/LICENSE) are not site pages; send them to GitHub.
        else if (target) node.url = REPO + path.relative(path.resolve(docsDir, '..'), abs).replace(/\\/g, '/') + suffix;
        return;
      }
      const relRepo = path.relative(path.resolve(docsDir, '..'), abs).replace(/\\/g, '/');
      if (!relRepo.startsWith('..')) node.url = REPO + relRepo + suffix;
    });
  };
}
