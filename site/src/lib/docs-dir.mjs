import { fileURLToPath } from 'node:url';
import path from 'node:path';

const siteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// The repo's top-level docs/ folder. Set POLICYASCODE_DOCS_DIR (relative to site/)
// to render the test fixtures in src/fixtures instead.
export const docsDir = path.resolve(siteRoot, process.env.POLICYASCODE_DOCS_DIR || '../docs');
