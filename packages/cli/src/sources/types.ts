// What a plan can be built from (PromptReports wp-201 43.2 to 43.6). Everything is off until a person says yes.

export const KINDS = ['folder', 'file', 'repo', 'website', 'designs', 'strategy', 'export', 'logs', 'connector'] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABEL: Record<Kind, string> = {
  folder: 'folder', file: 'file', repo: 'repo', website: 'website', designs: 'designs or mockups',
  strategy: 'strategy or research', export: 'data export', logs: 'assistant logs', connector: 'connector',
};

/** What a source of this kind is read for, and what the page shows from it. */
export const KIND_USE: Record<Kind, { read: string; shows: string }> = {
  folder: { read: 'ideas, decisions, open items', shows: 'decisions and open questions' },
  file: { read: 'open items and the services it names', shows: 'tasks with their source' },
  repo: { read: 'tasks, docs, pull requests, issues', shows: 'tasks' },
  website: { read: 'offer, pages, claims', shows: 'promises and missing pages' },
  designs: { read: 'screens and their dates', shows: 'mockups list and timeline' },
  strategy: { read: 'bets, offer, timing', shows: 'strategy and horizons' },
  export: { read: 'requests and figures', shows: 'requests turned into tasks' },
  logs: { read: 'approvals and refusals', shows: 'approval behavior' },
  connector: { read: 'measures and failures', shows: 'measures and tasks' },
};

export interface Source {
  kind: Kind;
  /** Where it is: `./x` in the project, `../x` beside it, `~/x` in the user folder, a web address, `github:owner/name` or `connector:name`. */
  at: string;
  /** The product its lines belong to, or "all". */
  product: string;
  /** False until a person says yes. A source that is off is never opened. */
  on: boolean;
  /** A person added it by hand. */
  added?: true;
}

export const sourceId = (s: { kind: Kind; at: string }): string => `${s.kind}:${s.at}`;

/** The name a person reads: the path without the `./` or `~/` in front, and the host for a website. */
export function sourceName(s: Source): string {
  if (s.at.startsWith('github:')) return `GitHub issues of ${s.at.slice(7)}`;
  if (s.at.startsWith('connector:')) return `${s.at.slice(10)} connector`;
  if (s.kind === 'logs') return s.at.includes('.codex') ? 'Codex session logs' : 'Claude Code session logs';
  if (s.at === '.') return 'this project';
  return s.at.replace(/^https?:\/\//, '').replace(/^(~|\.\.|\.)\//, '');
}
