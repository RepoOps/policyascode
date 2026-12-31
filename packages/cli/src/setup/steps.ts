/**
 * The eleven steps of the guided setup and the panels of the master plan page each one fills. The design is in the
 * setup workflow note of the plan; the terminal walkthrough shows each step. A step that depends on code that is not in
 * this version has `available: false`: the setup says so, records it as skipped and goes on, and a later version turns it on
 * without the setup changing shape.
 */
export type StepId = 'look' | 'rules' | 'level' | 'roles' | 'plan' | 'value' | 'workers' | 'factory' | 'costs' | 'page' | 'next';

export interface StepInfo {
  id: StepId;
  /** 1 to 11. */
  n: number;
  label: string;
  /** What the step does, in one line. */
  does: string;
  /** False when the code the step needs is not in this version. */
  available: boolean;
}

export const NOT_AVAILABLE = 'not available in this version';

export const STEPS: readonly StepInfo[] = [
  { id: 'look', n: 1, label: 'Look', does: 'repo, GitHub sign in, existing POLICY.md and openspec/', available: true },
  { id: 'rules', n: 2, label: 'Rules', does: 'write POLICY.md from the repo and build the agent files', available: true },
  { id: 'level', n: 3, label: 'Level', does: 'choose rules only, rules and plan, or rules, plan and orchestration, and write the choice to POLICY.md', available: true },
  { id: 'roles', n: 4, label: 'Roles', does: 'show who holds each role and offer a role to members with none', available: true },
  { id: 'plan', n: 5, label: 'Plan', does: 'read the plan in openspec/changes', available: true },
  { id: 'value', n: 6, label: 'Value', does: 'name the outcomes and set weights', available: false },
  { id: 'workers', n: 7, label: 'Workers', does: 'size the workers, set the budget, the models and the context limits', available: false },
  { id: 'factory', n: 8, label: 'Factory record', does: 'turn on the run record, the measures and the tuner in suggest mode', available: false },
  { id: 'costs', n: 9, label: 'Costs', does: 'enter each vendor bill', available: false },
  { id: 'page', n: 10, label: 'Page', does: 'write master-plan.html and open it', available: true },
  { id: 'next', n: 11, label: 'Next', does: 'say what to do first and offer the hosted dashboard', available: true },
];

export const STEP_IDS: readonly StepId[] = STEPS.map((s) => s.id);
export const stepInfo = (id: StepId): StepInfo => STEPS.find((s) => s.id === id)!;
export const isStepId = (s: string): s is StepId => (STEP_IDS as readonly string[]).includes(s);

/** One panel of the master plan page and what feeds it. `hosted` panels are filled by `npx promptreports`, never by this package. */
export interface PanelInfo {
  id: string;
  title: string;
  /** The policyascode steps that must be done for the panel to have data. */
  steps: StepId[];
  /** The hosted step that fills it, for a panel this package cannot fill. */
  hosted?: string;
}

export const PANELS: readonly PanelInfo[] = [
  { id: 'factory', title: 'Factory: tiles, workers and what limits output', steps: ['workers', 'factory'] },
  { id: 'efficiency', title: 'Efficiency: measures, ways to raise output and the tuning log', steps: ['factory'] },
  { id: 'costs', title: 'Costs: by vendor, per task and per outcome', steps: ['costs'] },
  { id: 'right-work', title: 'Are the workers on the right work', steps: ['plan', 'value'] },
  { id: 'value', title: 'Value: set the value of each outcome and do these first', steps: ['value'] },
  { id: 'models', title: 'Models and context', steps: ['workers'] },
  { id: 'roles', title: 'Roles and hand off', steps: ['roles'] },
  { id: 'governor', title: 'Governor: rule coverage and providers', steps: ['rules', 'workers'] },
  { id: 'approvals', title: 'Approver queue', steps: [], hosted: 'promptreports step 6' },
  { id: 'go-to-market', title: 'Go to market map and campaigns', steps: [], hosted: 'promptreports step 6' },
  { id: 'context-steward', title: 'Context steward', steps: [], hosted: 'promptreports step 6' },
];
