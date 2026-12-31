import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Connector, IntakeLine, Proposal } from '../types.js';

// Session metadata the repo keeps in .claude/brain/sessions/*.md: the "What's next" paragraph of each session that filled it in becomes a
// task, and the count of sessions and of commits they logged becomes a measure. Local files only.

const DIR = join('.claude', 'brain', 'sessions');
const PLACEHOLDER = /^_?\(fill in/i;

export const sessions: Connector = {
  id: 'sessions',
  async read(ctx) {
    const dir = join(ctx.root, DIR);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return { proposals: [], lines: [], note: `sessions: no ${DIR.replace(/\\/g, '/')} folder` };
    const proposals: Proposal[] = [];
    let n = 0;
    let commits = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
      const text = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');
      n++;
      commits += (text.match(/^ {2}- [0-9a-f]{7,40}\b/gm) ?? []).length;
      const m = /^## What'?s next\s*\n+([\s\S]*?)(?=\n## |\n*$)/im.exec(text);
      const body = m?.[1]?.trim().replace(/\s+/g, ' ') ?? '';
      if (!body || PLACEHOLDER.test(body)) continue;
      proposals.push({ key: `session ${f}`, source: `session note ${f}`, group: 'sessions', kind: 'Agent', repo: '', text: body.slice(0, 200) });
    }
    const lines: IntakeLine[] = [{ source: 'sessions', name: 'Session notes', value: String(n), note: `${commits} commits logged` }];
    return { proposals, lines };
  },
};
