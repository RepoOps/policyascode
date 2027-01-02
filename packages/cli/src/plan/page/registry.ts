import type { PanelSetting } from './types.js';

// The panel registry: every panel the renderer can draw, with the facts a layout, a migration and an editor need. The renderer
// version is the number a panel arrived in; an alias is a former id, so a layout that still uses it keeps working.

export type Need = 'tasks' | 'changes' | 'commit' | 'flow' | 'factory.runs' | 'factory.measures' | 'factory.tuning' | 'factory.learner' | 'factory.sample' | 'costs' | 'claims' | 'sources' | 'interview' | 'strategy';

export interface OptionSpec {
  type: 'number' | 'text' | 'boolean';
  help: string;
  min?: number;
  max?: number;
  choices?: readonly string[];
}

export interface PanelDef {
  id: string;
  /** What the panel is called in the editor and in `plan layout list`. */
  title: string;
  /** The renderer version the panel arrived in. */
  arrived: number;
  /** Former ids. A layout that holds one is read as this panel. */
  aliases: readonly string[];
  /** The renderer version that gave the panel its current id, when it was renamed. Needed for the list of changes of a release. */
  renamedIn?: number;
  /** The options the panel reads. A layout may set no others. */
  options: Readonly<Record<string, OptionSpec>>;
  /** The parts of the plan data the panel is drawn from. */
  needs: readonly Need[];
  /** What a new layout gets: the place, the section, the title and the option values. */
  defaults: PanelSetting;
  /** The guardrails the panel carries, by name (see guard.ts). */
  keeps: readonly string[];
}

const TABLE: Readonly<Record<string, OptionSpec>> = {
  top: { type: 'number', min: 1, max: 500, help: 'rows shown' },
  columns: { type: 'text', help: 'column names to show, comma separated' },
  sort: { type: 'text', help: 'column to sort by first, a leading - for the largest first' },
};
const WINDOW: Readonly<Record<string, OptionSpec>> = { window: { type: 'number', min: 1, max: 365, help: 'days the panel covers' } };

const def = (id: string, arrived: number, defaults: Omit<PanelSetting, 'id'>, options: Readonly<Record<string, OptionSpec>>, needs: readonly Need[], keeps: readonly string[] = [], aliases: readonly string[] = []): PanelDef =>
  ({ id, title: defaults.title, arrived, aliases, options, needs, keeps, defaults: { id, ...defaults } });

export const REGISTRY: readonly PanelDef[] = [
  def('summary', 1, { visible: true, title: 'Where the plan stands', section: 'readiness', place: 'full', options: {} }, {}, ['tasks', 'commit', 'factory.sample'], ['freshness', 'sample-marker']),
  def('burndown', 1, { visible: true, title: 'What clearing the open list takes', section: 'readiness', place: 'half', options: { days: 30 } }, { days: { type: 'number', min: 1, max: 365, help: 'days to clear the open list in' } }, ['tasks', 'flow']),
  def('timeline', 1, { visible: true, title: 'Tasks added and finished', section: 'readiness', place: 'half', options: { window: 28 } }, WINDOW, ['flow']),
  def('start-next', 1, { visible: true, title: 'Start these next', section: 'readiness', place: 'full', options: { top: 10, columns: '#,Task,Repo,What,Frees,Source', sort: '' } }, TABLE, ['tasks']),
  def('for-a-person', 1, { visible: true, title: 'Tasks only a person can do', section: 'readiness', place: 'full', options: { top: 10, columns: '#,Task,Repo,What,Frees,Source', sort: '' } }, TABLE, ['tasks']),
  def('factory-summary', 1, { visible: true, title: 'Workers and output', section: 'factory', place: 'full', options: { window: 7 } }, WINDOW, ['factory.runs']),
  def('factory-hours', 1, { visible: true, title: 'Where worker time went', section: 'factory', place: 'full', options: { window: 7 } }, WINDOW, ['factory.runs']),
  def('factory-runs', 1, { visible: true, title: 'Recent runs', section: 'factory', place: 'full', options: { top: 15, columns: 'When,Worker,Repo,Task,Outcome,Minutes,Cost', sort: '' } }, TABLE, ['factory.runs']),
  def('factory-measures', 1, { visible: true, title: 'Measures', section: 'factory', place: 'half', options: {} }, { columns: TABLE.columns as OptionSpec, sort: TABLE.sort as OptionSpec }, ['factory.measures']),
  def('factory-tuning', 1, { visible: true, title: 'Tuning log', section: 'factory', place: 'half', options: { top: 10 } }, TABLE, ['factory.tuning', 'factory.learner'], ['tuner-limits']),
  def('factory-costs', 2, { visible: true, title: 'What you pay each vendor', section: 'factory', place: 'half', options: { top: 20, columns: 'Vendor,Bill a month,Source,Label', sort: '' } }, TABLE, ['costs'], ['typed-labels']),
  def('changes', 1, { visible: true, title: 'Every change, with its tasks', section: 'plan', place: 'full', options: { openOnly: false } }, { openOnly: { type: 'boolean', help: 'leave out done tasks' } }, ['tasks', 'changes']),
  def('working-now', 1, { visible: true, title: 'Being worked on now', section: 'readiness', place: 'full', options: { top: 20, columns: 'Task,What,Session,Repo,Branch,Last heartbeat', sort: '' } }, TABLE, ['claims']),
  def('setup-steps', 3, { visible: true, title: 'Your setup', section: 'setup', place: 'full', options: {} }, {}, []),
  def('sources', 2, { visible: true, title: 'What this plan is built from', section: 'setup', place: 'full', options: {} }, {}, ['sources']),
  def('websites', 3, { visible: true, title: 'Your websites', section: 'setup', place: 'full', options: {} }, {}, ['sources']),
  def('interview', 2, { visible: true, title: 'Launch, priorities and who does what', section: 'setup', place: 'full', options: {} }, {}, ['interview']),
  def('strategy', 2, { visible: true, title: 'Strategy and horizons', section: 'plan', place: 'full', options: {} }, {}, ['strategy']),
  def('plumbing', 3, { visible: true, title: 'What the plumbing does', section: 'setup', place: 'full', options: {} }, {}, []),
  def('approvals', 3, { visible: true, title: 'Approval rules', section: 'setup', place: 'full', options: {} }, {}, []),
  def('approvals-dashboard', 3, { visible: true, title: 'Approvals and how your assistants behave', section: 'setup', place: 'full', options: {} }, {}, []),
  def('readiness', 3, { visible: true, title: 'Launch readiness', section: 'ready', place: 'full', options: {} }, {}, ['tasks', 'flow']),
  def('factory-efficiency', 3, { visible: true, title: 'Efficiency', section: 'factory', place: 'half', options: {} }, {}, ['factory.runs']),
  def('factory-outcomes', 3, { visible: true, title: 'Outcomes and what they are worth', section: 'factory', place: 'full', options: {} }, {}, ['tasks', 'factory.runs']),
  def('models', 3, { visible: true, title: 'Models and AI spend', section: 'launch', place: 'full', options: {} }, {}, []),
  def('machine', 3, { visible: true, title: 'Machine and sessions', section: 'launch', place: 'full', options: {} }, {}, ['claims']),
  def('launch-list', 3, { visible: true, title: 'Launch list', section: 'launch', place: 'full', options: {} }, {}, ['tasks']),
  def('by-product', 3, { visible: true, title: 'Left to build, by product', section: 'launch', place: 'full', options: {} }, {}, ['tasks']),
  def('task-timeline', 3, { visible: true, title: 'Timeline: tasks added and finished', section: 'added', place: 'full', options: { top: 100 } }, { top: TABLE.top as OptionSpec }, ['tasks']),
  def('mockups', 3, { visible: true, title: 'Mockups and designs', section: 'added', place: 'full', options: {} }, {}, []),
  def('operator-items', 3, { visible: true, title: 'Operator and owner items', section: 'queue', place: 'full', options: {} }, {}, ['tasks']),
  def('sittings', 3, { visible: true, title: 'Work through the operator and owner items', section: 'queue', place: 'full', options: {} }, {}, ['tasks']),
  def('owner-waiting', 3, { visible: true, title: 'Waiting on the owner', section: 'queue', place: 'full', options: {} }, {}, ['tasks']),
  def('each-product', 3, { visible: true, title: 'Each product', section: 'product', place: 'full', options: { top: 10 } }, { top: TABLE.top as OptionSpec }, ['tasks']),
  def('horizons', 3, { visible: true, title: 'Horizons', section: 'plan', place: 'full', options: {} }, {}, []),
  def('progress', 3, { visible: true, title: 'Progress by plan', section: 'plan', place: 'full', options: {} }, {}, ['tasks', 'changes']),
  def('factory-limits', 4, { visible: true, title: 'What limits output right now', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('factory-workers', 4, { visible: true, title: 'Workers', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('factory-focus', 4, { visible: true, title: 'Are the workers on the right work?', section: 'factory', place: 'full', options: {} }, {}, ['tasks', 'factory.runs']),
  def('factory-cost', 4, { visible: true, title: 'Cost', section: 'factory', place: 'full', options: {} }, {}, ['costs', 'factory.runs']),
  def('factory-value', 4, { visible: true, title: 'Set the value of each outcome', section: 'factory', place: 'full', options: {} }, {}, ['tasks', 'factory.runs']),
  def('factory-first', 4, { visible: true, title: 'Do these first', section: 'factory', place: 'full', options: { top: 15 } }, { top: TABLE.top as OptionSpec }, ['tasks']),
  def('factory-ways', 4, { visible: true, title: 'Ways to raise output', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-summary', 4, { visible: true, title: 'Models, context and AI spend', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-workers', 4, { visible: true, title: 'Model in use per worker', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-routing', 4, { visible: true, title: 'The routing table: which model for which kind of task', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-adapters', 4, { visible: true, title: 'Provider adapters', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-learner', 4, { visible: true, title: 'What the learner would change', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-context', 4, { visible: true, title: 'Where the context goes', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('models-restarts', 4, { visible: true, title: 'Restarts from a handoff', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('spend-keys', 4, { visible: true, title: 'AI spend on your own keys', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('spend-products', 4, { visible: true, title: 'AI spend by product', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('spend-models', 4, { visible: true, title: 'AI spend by model', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('spend-caps', 4, { visible: true, title: 'Caps and alerts', section: 'factory', place: 'full', options: {} }, {}, ['factory.runs']),
  def('approver-queue', 4, { visible: true, title: 'Approver queue', section: 'roles', place: 'full', options: {} }, {}, []),
  def('approver-rules', 4, { visible: true, title: 'Let the policy decide', section: 'roles', place: 'full', options: {} }, {}, []),
  def('orchestrator-waiting', 4, { visible: true, title: 'Factory orchestrator: waiting for your decision', section: 'roles', place: 'full', options: {} }, {}, []),
  def('gtm-map', 4, { visible: true, title: 'Go to market: what you can truthfully say', section: 'roles', place: 'full', options: {} }, {}, []),
  def('gtm-shipped', 4, { visible: true, title: 'Go to market: what shipped that a campaign could use', section: 'roles', place: 'full', options: {} }, {}, []),
  def('gtm-campaigns', 4, { visible: true, title: 'Go to market: campaigns', section: 'roles', place: 'full', options: {} }, {}, []),
  def('context-steward', 4, { visible: true, title: 'Context steward', section: 'roles', place: 'full', options: {} }, {}, []),
  def('governor', 4, { visible: true, title: 'Governor', section: 'roles', place: 'full', options: {} }, {}, []),
  def('learned', 4, { visible: true, title: 'What the system learned this week', section: 'roles', place: 'full', options: {} }, {}, []),
  def('roles', 4, { visible: true, title: 'Roles', section: 'roles', place: 'full', options: {} }, {}, []),
  def('roles-waiting', 4, { visible: true, title: 'Members waiting for a role', section: 'roles', place: 'full', options: {} }, {}, []),
  def('roles-changes', 4, { visible: true, title: 'Recent changes to roles', section: 'roles', place: 'full', options: {} }, {}, []),
  def('panel-sources', 4, { visible: true, title: 'What fills each panel', section: 'roles', place: 'full', options: {} }, {}, []),
];

const byId = new Map<string, PanelDef>(REGISTRY.map((d) => [d.id, d]));
const byAlias = new Map<string, PanelDef>(REGISTRY.flatMap((d) => d.aliases.map((a) => [a, d] as const)));

/** The registry entry for an id or for a former id of a panel; undefined for a custom or unknown id. */
export function panelDef(id: string): PanelDef | undefined {
  return byId.get(id) ?? byAlias.get(id);
}

/** True when `id` is taken by a built in panel or one of its former ids, so a custom panel may not use it. */
export const reservedId = (id: string): boolean => byId.has(id) || byAlias.has(id);

/** The first problem with an option value or name for a panel, else null. Pure. */
export function optionProblem(d: PanelDef, key: string, value: unknown): string | null {
  const spec = d.options[key];
  if (!spec) return `the panel ${d.id} has no option "${key}"${Object.keys(d.options).length ? ` (it has ${Object.keys(d.options).join(', ')})` : ' (it takes no options)'}`;
  if (spec.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${key} must be a number`;
    if (spec.min !== undefined && value < spec.min) return `${key} must be ${spec.min} or more`;
    if (spec.max !== undefined && value > spec.max) return `${key} must be ${spec.max} or less`;
  } else if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') return `${key} must be true or false`;
  } else if (typeof value !== 'string') return `${key} must be text`;
  else if (spec.choices && !spec.choices.includes(value)) return `${key} must be one of ${spec.choices.join(', ')}`;
  return null;
}

/** Turns the text of an option given on the command line into a number, true or false, or leaves it as text. Pure. */
export function coerceOption(spec: OptionSpec | undefined, raw: string): number | boolean | string {
  if (spec?.type === 'number' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
  if (spec?.type === 'boolean' && (raw === 'true' || raw === 'false')) return raw === 'true';
  return raw;
}
