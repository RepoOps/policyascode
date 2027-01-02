/**
 * What a shared copy of the master plan holds (PromptReports wp-201 44.23). The copy is built from what is allowed to go, never by
 * searching a finished page for what should not: with nothing chosen it holds the plan itself, the tasks, changes and their dates.
 * Vendor costs, source files, approval records and anything marked private go only when the person names them. The copy says what
 * was left out.
 */
import type { FactoryData, PlanData } from './types.js';
import type { PlanTask } from '../tasks.js';

export const SHARE_GROUPS = ['costs', 'files', 'approvals', 'private'] as const;
export type ShareGroup = (typeof SHARE_GROUPS)[number];

export const SHARE_PATH = 'openspec/master-plan.shared.html';

/** What each group holds, in the words the page and the command use. */
export const SHARE_WORDS: Record<ShareGroup, string> = {
  costs: 'vendor costs, bills and the factory record with its costs',
  files: 'source files, what the sources and the setup answers gave, and the decision and strategy notes',
  approvals: 'approval records, roles, claims and what your assistants ran',
  private: 'anything marked (private), your notes and your own panels',
};

const MARK = /\(private\)/i;
const NO_FACTORY: FactoryData = { present: false, runs: [], skipped: 0, measures: null, tuning: [], learner: [], tunerOn: false, sample: [] };

export function shareData(d: PlanData, include: ReadonlySet<ShareGroup>): PlanData {
  const has = (g: ShareGroup): boolean => include.has(g);
  const privateChanges = new Set(d.changes.filter((c) => MARK.test(c.title)).map((c) => c.id));
  const keep = (t: PlanTask): boolean => has('private') || (!privateChanges.has(t.change) && !MARK.test(t.text));
  const tasks = d.tasks.filter(keep);
  const refs = new Set(tasks.map((t) => t.ref));
  const hidden = new Set(d.tasks.filter((t) => !keep(t)).map((t) => t.change));
  const changes = d.changes.filter((c) => has('private') || (!privateChanges.has(c.id) && tasks.some((t) => t.change === c.id)));

  // A source file goes only if the group its content belongs to goes too.
  const fileGoes = (path: string, text: string): boolean => {
    if (!has('files')) return false;
    if (!has('costs') && (path === 'openspec/costs.json' || path.startsWith('openspec/factory/') || path === 'openspec/sources-read.json')) return false;
    if (!has('approvals') && (path === 'openspec/roles.json' || path.startsWith('openspec/factory/') || path === 'openspec/sources-read.json')) return false;
    const change = /^openspec\/changes\/([^/]+)\//.exec(path)?.[1];
    return has('private') || (!MARK.test(text) && !(change && (hidden.has(change) || privateChanges.has(change))));
  };

  const dates = d.dates ? Object.fromEntries(Object.entries(d.dates).filter(([ref]) => refs.has(ref))) : undefined;
  const factory = has('costs') ? { ...d.factory, runs: has('private') ? d.factory.runs : d.factory.runs.filter((r) => [...refs].some((x) => x === r.task)) } : NO_FACTORY;
  if (!has('approvals')) { delete factory.sessions; delete factory.sessionTotals; }

  const out: PlanData = {
    schema: d.schema,
    rendererVersion: d.rendererVersion,
    commit: d.commit && !has('private') ? { ...d.commit, subject: '' } : d.commit,
    tasks,
    changes,
    flow: has('private') ? d.flow : null,
    factory,
    layout: has('private') ? d.layout : { ...d.layout, notes: [], panels: d.layout.panels.filter((p) => !p.custom) },
    files: Object.fromEntries(Object.entries(d.files).filter(([p, text]) => fileGoes(p, text))),
    omitted: has('files') ? d.omitted : [],
    index: has('files') ? d.index : { decisions: [], strategy: [] },
    settings: {
      roles: has('approvals') ? d.settings.roles : null,
      valueWeights: has('files') ? d.settings.valueWeights : null,
      costs: has('costs') ? d.settings.costs : null,
      routing: has('files') ? d.settings.routing : null,
    },
    ...(d.setup ? { setup: d.setup } : {}),
    ...(dates && Object.keys(dates).length ? { dates } : {}),
    ...(has('files') && d.sources ? { sources: d.sources.map((s) => (has('costs') ? s : (({ bills: _bills, ...rest }) => rest)(s))) } : {}),
    ...(has('files') && d.designs ? { designs: d.designs } : {}),
    ...(has('files') && d.interview ? { interview: d.interview } : {}),
    ...(has('files') && d.interviewPending ? { interviewPending: d.interviewPending } : {}),
    ...(has('files') && d.strategy ? { strategy: d.strategy } : {}),
    ...(has('approvals') && d.behavior ? { behavior: d.behavior } : {}),
    ...(has('approvals') && d.claims ? { claims: has('private') ? d.claims : { ...d.claims, rows: d.claims.rows.filter((r) => refs.has(r.task)) } } : {}),
    // the board holds runs with their costs beside the roles and the queues, and rows a hosted account holds
    ...(has('costs') && has('approvals') && has('private') && d.board ? { board: d.board } : {}),
  };
  out.share = { leftOut: SHARE_GROUPS.filter((g) => !has(g)).map((g) => SHARE_WORDS[g]) };
  return out;
}
