import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { visit } from 'unist-util-visit';

// Page rules (2026-12-10): every table row opens the source of its item. A table in a doc
// is written in that doc's Markdown, so its rows open the line on GitHub where the row is
// written. A row that already names its source (the generated rule field table) keeps it.
const BLOB = 'https://github.com/RepoOps/policyascode/blob/main/';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export default function remarkRowSources() {
  return (tree, file) => {
    if (!file?.path) return;
    const rel = path.relative(REPO_ROOT, file.path).replace(/\\/g, '/');
    if (rel.startsWith('..')) return;
    visit(tree, 'table', (table) => {
      table.children.forEach((row, i) => {
        if (i === 0) return;
        const props = (row.data ??= {}).hProperties ??= {};
        if (props.dataHref) return;
        const line = row.position?.start?.line;
        if (!line) return;
        props.dataHref = `${BLOB}${rel}?plain=1#L${line}`;
        props.title ??= `Opens line ${line} of ${rel} on GitHub`;
      });
    });
  };
}
