import { readState, type StepState } from './state.js';
import { detectDone } from './run.js';
import { NOT_AVAILABLE, PANELS, STEPS, stepInfo, type PanelInfo, type StepId, type StepInfo } from './steps.js';

export type StepStatus = 'done' | 'skipped' | 'not started';

export interface StepReport {
  step: StepInfo;
  status: StepStatus;
  /** Why it is skipped or not started, when that helps. */
  note: string;
}

export interface PanelReport {
  panel: PanelInfo;
  full: boolean;
  /** For an empty panel: the step that fills it and the command to run. */
  fill?: { text: string; command: string };
}

export const stepCommand = (id: StepId): string => `policyascode setup --step ${id}`;

/** Each step as done, skipped or not started. A step in the state file says so; with no state the files in the repo decide. */
export function stepReports(cwd: string, file?: string): StepReport[] {
  const state = readState(cwd);
  return STEPS.map((step): StepReport => {
    const recorded: StepState | undefined = state[step.id];
    if (recorded === 'done') return { step, status: 'done', note: '' };
    if (recorded === 'skipped') return { step, status: 'skipped', note: step.available ? 'you skipped it' : NOT_AVAILABLE };
    if (step.id !== 'look' && step.id !== 'next' && detectDone(cwd, step.id, file)) return { step, status: 'done', note: 'already in the repo' };
    return { step, status: 'not started', note: step.available ? '' : NOT_AVAILABLE };
  });
}

/** Each panel of the master plan page as full or empty, and for an empty one the step that fills it and the command. */
export function panelReports(steps: StepReport[]): PanelReport[] {
  const by = new Map(steps.map((s) => [s.step.id, s] as const));
  return PANELS.map((panel): PanelReport => {
    if (panel.hosted) return { panel, full: false, fill: { text: `needs ${panel.hosted}`, command: 'npx promptreports' } };
    const missing = panel.steps.find((id) => by.get(id)!.status !== 'done');
    if (missing === undefined) return { panel, full: true };
    const info = stepInfo(missing);
    return { panel, full: false, fill: { text: `step ${info.n}, ${info.label.toLowerCase()}${info.available ? '' : `, ${NOT_AVAILABLE}`}`, command: stepCommand(missing) } };
  });
}

/** The lines doctor prints after its other checks. */
export function setupLines(cwd: string, file?: string): string[] {
  const steps = stepReports(cwd, file);
  const out: string[] = ['', 'guided setup (policyascode setup)'];
  for (const status of ['done', 'skipped', 'not started'] as const) {
    const list = steps.filter((s) => s.status === status);
    out.push(`  ${status.padEnd(11)} ${list.length ? list.map((s) => `${s.step.n} ${s.step.label.toLowerCase()}${s.note && status !== 'done' ? ` (${s.note})` : ''}`).join(', ') : 'none'}`);
  }
  out.push('', 'panels of the master plan page');
  for (const p of panelReports(steps)) {
    out.push(p.full ? `  full   ${p.panel.title}` : `  empty  ${p.panel.title}: ${p.fill!.text}. Run: ${p.fill!.command}`);
  }
  return out;
}
