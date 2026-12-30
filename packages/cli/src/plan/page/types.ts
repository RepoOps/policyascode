import type { PlanTask } from '../tasks.js';

// The data the master plan page is drawn from. The page is a pure function of this object, so a build is repeatable and the
// same object, embedded in the file, reproduces every figure on the page without the repo.

/** Bumped when the page drawing changes in a way a reader of an old file should know about. */
export const RENDERER_VERSION = 1;
export const DATA_SCHEMA = 'policyascode-master-plan/v1';

export interface PanelSetting {
  id: string;
  visible: boolean;
  title: string;
  /** Which section of the page the panel sits in: readiness, factory, plan or notes. */
  section: string;
  /** full takes the width of the page; half sits beside another half. */
  place: 'full' | 'half';
  options: Record<string, number | string | boolean>;
}

export interface Look {
  accent: string;
  font: 'system' | 'serif' | 'mono';
  density: 'comfortable' | 'compact';
}

export interface Note {
  id: string;
  title: string;
  markdown: string;
}

export interface Layout {
  layoutVersion: number;
  rendererVersion: number;
  look: Look;
  panels: PanelSetting[];
  notes: Note[];
}

export interface ChangeInfo {
  id: string;
  title: string;
}

export interface DayCount {
  added: number;
  finished: number;
}

/** Tasks added and finished per UTC day, read from git history, or null when the folder has none. */
export interface FlowData {
  days: Record<string, DayCount>;
}

export interface FactoryRun {
  at: string;
  worker: string;
  repo: string;
  task: string;
  outcome: 'finished' | 'stopped' | 'failed';
  minutes: number;
  costUsd: number;
}

export interface TuningEntry {
  at: string;
  change: string;
  kept: boolean;
  note: string;
}

export interface FactoryData {
  /** True when openspec/factory held a record. */
  present: boolean;
  runs: FactoryRun[];
  /** Lines of runs.jsonl or tuning.jsonl that were not read. */
  skipped: number;
  measures: Record<string, string> | null;
  tuning: TuningEntry[];
}

export interface PlanData {
  schema: typeof DATA_SCHEMA;
  rendererVersion: number;
  commit: { sha: string; at: string; subject: string } | null;
  tasks: PlanTask[];
  changes: ChangeInfo[];
  flow: FlowData | null;
  factory: FactoryData;
  layout: Layout;
}
