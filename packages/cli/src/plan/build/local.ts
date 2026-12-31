import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Proposal } from './types.js';

// What a repo already holds, read from files only: the README and docs, the decision records, and changes under openspec that have a
// proposal and no task list. Each proposal names the file and line it came from.

const DECISION_DIRS = ['docs/decisions', 'docs/adr', 'docs/rfcs', 'adr', 'decisions', 'rfcs'];
const SKIP = new Set(['node_modules', '.git', 'dist', 'vendor', 'openspec']);
const MAX_FILES = 200;
const ROADMAP = /^#{1,4}\s*(roadmap|planned|coming|todo|next|not built|what is coming)\b/i;

function markdown(root: string, rel: string, depth: number, out: string[]): void {
  if (out.length >= MAX_FILES || depth > 3) return;
  const dir = join(root, rel);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const r = rel ? `${rel}/${name}` : name;
    const st = statSync(join(root, r));
    if (st.isDirectory()) markdown(root, r, depth + 1, out);
    else if (/\.md$/i.test(name) && st.size < 400_000) out.push(r);
  }
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').replace(/[*_`]/g, '').trim().slice(0, 160);

/** Unchecked boxes, TODO lines and the bullets under a roadmap heading of one markdown text. Pure. */
export function docProposals(file: string, text: string, repo: string): Proposal[] {
  const out: Proposal[] = [];
  let inRoadmap = false;
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    if (/^#{1,6}\s/.test(line)) inRoadmap = ROADMAP.test(line);
    const box = /^\s*[-*]\s+\[ \]\s+(.+)$/.exec(line);
    const todo = /\bTODO:?\s+(.+)$/.exec(line);
    const bullet = inRoadmap ? /^\s*[-*]\s+(?!\[)(.+)$/.exec(line) : null;
    const t = clean(box?.[1] ?? todo?.[1] ?? bullet?.[1] ?? '');
    if (t.length < 4) return;
    const source = `${file}:${i + 1}`;
    out.push({ key: source, source, group: 'docs', kind: 'Agent', repo, text: t });
  });
  return out;
}

/** One decision record: a proposed or draft status becomes a task to decide it; an accepted one becomes a task to carry it out. Pure. */
export function decisionProposal(file: string, text: string, repo: string): Proposal | null {
  const title = /^#\s+(.+)$/m.exec(text)?.[1];
  const status = /^\s*(?:[-*]\s*)?\**status\**:?\s*\**\s*([A-Za-z]+)/im.exec(text)?.[1]?.toLowerCase();
  if (!title || !status) return null;
  const t = clean(title.replace(/^\d+[.:\-\s]+/, ''));
  if (status === 'proposed' || status === 'draft') return { key: file, source: `decision record ${file}`, group: 'decisions', kind: 'Owner', repo: '', text: `Decide: ${t}` };
  if (status === 'accepted') return { key: file, source: `decision record ${file}`, group: 'decisions', kind: 'Agent', repo, text: `Check that the accepted decision "${t}" is carried out, and write the missing work` };
  return null;
}

/** Everything the local files propose, in a fixed order. */
export function readLocal(root: string, repo: string): { proposals: Proposal[]; files: number } {
  const files: string[] = [];
  if (existsSync(join(root, 'README.md'))) files.push('README.md');
  markdown(root, 'docs', 0, files);
  const decided = new Set<string>();
  const proposals: Proposal[] = [];
  for (const d of DECISION_DIRS) {
    const found: string[] = [];
    markdown(root, d, 0, found);
    for (const f of found) {
      decided.add(f);
      const p = decisionProposal(f, readFileSync(join(root, f), 'utf8'), repo);
      if (p) proposals.push(p);
    }
  }
  for (const f of files.filter((x) => !decided.has(x))) proposals.push(...docProposals(f, readFileSync(join(root, f), 'utf8'), repo));
  const changes = join(root, 'openspec', 'changes');
  if (existsSync(changes)) {
    for (const c of readdirSync(changes).sort()) {
      const dir = join(changes, c);
      if (!statSync(dir).isDirectory() || c.startsWith('proposed-plan')) continue;
      if (existsSync(join(dir, 'proposal.md')) && !existsSync(join(dir, 'tasks.md'))) {
        const source = `openspec/changes/${c}/proposal.md`;
        proposals.push({ key: source, source, group: 'plan', kind: 'Agent', repo, text: `Write the task list for the change "${c}", which has a proposal and no tasks.md` });
      }
    }
  }
  return { proposals, files: files.length };
}
