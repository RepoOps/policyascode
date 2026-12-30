import { RENDERER_VERSION, type Layout, type PanelSetting } from './types.js';

export const LAYOUT_VERSION = 1;

/** The panels the page has, in the order and place a new layout gets them. */
export const DEFAULT_PANELS: readonly PanelSetting[] = [
  { id: 'summary', visible: true, title: 'Where the plan stands', section: 'readiness', place: 'full', options: {} },
  { id: 'burndown', visible: true, title: 'What clearing the open list takes', section: 'readiness', place: 'half', options: { days: 30 } },
  { id: 'timeline', visible: true, title: 'Tasks added and finished', section: 'readiness', place: 'half', options: { window: 28 } },
  { id: 'start-next', visible: true, title: 'Start these next', section: 'readiness', place: 'full', options: { top: 10 } },
  { id: 'for-a-person', visible: true, title: 'Tasks only a person can do', section: 'readiness', place: 'full', options: { top: 10 } },
  { id: 'factory-summary', visible: true, title: 'Workers and output', section: 'factory', place: 'full', options: { window: 7 } },
  { id: 'factory-hours', visible: true, title: 'Where worker time went', section: 'factory', place: 'full', options: { window: 7 } },
  { id: 'factory-runs', visible: true, title: 'Recent runs', section: 'factory', place: 'full', options: { top: 15 } },
  { id: 'factory-measures', visible: true, title: 'Measures', section: 'factory', place: 'half', options: {} },
  { id: 'factory-tuning', visible: true, title: 'Tuning log', section: 'factory', place: 'half', options: { top: 10 } },
  { id: 'changes', visible: true, title: 'Every change, with its tasks', section: 'plan', place: 'full', options: { openOnly: false } },
];

export const SECTION_TITLES: Readonly<Record<string, string>> = {
  readiness: 'Where the plan stands',
  factory: 'Factory: workers, output and cost',
  plan: 'The plan, change by change',
  notes: 'Notes',
};

export function defaultLayout(): Layout {
  return {
    layoutVersion: LAYOUT_VERSION,
    rendererVersion: RENDERER_VERSION,
    look: { accent: '#2e6b4f', font: 'system', density: 'comfortable' },
    panels: DEFAULT_PANELS.map((p) => ({ ...p, options: { ...p.options } })),
    notes: [],
  };
}
