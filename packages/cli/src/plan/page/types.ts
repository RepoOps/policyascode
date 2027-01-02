import type { BoardData } from './board.js';
import type { PlanTask } from '../tasks.js';

// The data the master plan page is drawn from. The page is a pure function of this object, so a build is repeatable and the
// same object, embedded in the file, reproduces every figure on the page without the repo.

/** Bumped when the page drawing changes in a way a reader of an old file should know about. */
export const RENDERER_VERSION = 4;
export const DATA_SCHEMA = 'policyascode-master-plan/v1';

/** A panel a user adds without code: any plan field or factory measure shown as a table, a tile or a chart. */
export interface CustomPanel {
  show: 'table' | 'tile' | 'chart';
  /** What to show, each `plan:<field>` or `measure:<name>`. */
  sources: string[];
}

export interface PanelSetting {
  id: string;
  visible: boolean;
  title: string;
  /** Which section of the page the panel sits in: readiness, factory, plan or notes. */
  section: string;
  /** full takes the width of the page; half sits beside another half. */
  place: 'full' | 'half';
  options: Record<string, number | string | boolean>;
  /** Present on a custom panel only. */
  custom?: CustomPanel;
  /** Set by migrate on a panel an update added. A person clears it with plan layout seen. */
  new?: boolean;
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
  /** The name in the heading of the page. Left out, the one product the accepted sources name, else none. */
  title?: string;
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
  /** True when a worker's run reported no cost, so costUsd is 0 and is not a reading. */
  costUnknown?: true;
  /** True when the line says it is example data (`"sample": true`). The page then carries the sample data marker. */
  sample?: true;
}

/**
 * One move of the model learner (work/learner.ts), read from openspec/factory/learner.json. A move is a change of the model a class of
 * task uses, never a number, so it shows as a model change beside the tuner's own steps.
 */
export interface LearnerMove {
  at: string;
  /** The task class the move is about. */
  class: string;
  /** The model before and after; from is empty for a proposal. */
  from: string;
  to: string;
  /** applied, reverted or proposed (a change the gate refused, left for a person). */
  step: 'applied' | 'reverted' | 'proposed';
  note: string;
}

export interface TuningEntry {
  at: string;
  change: string;
  kept: boolean;
  note: string;
  /** The step of the tuner this line records: suggested, applied, kept, reverted or refused. Left out of a line written by hand. */
  step?: string;
}

/** An interactive session or a subagent, shown apart from the worker runs. It holds no user or organization: a page may be shared. */
export interface PageSession {
  at: string;
  /** interactive or agent, then the assistant. */
  source: string;
  repo: string;
  task: string;
  result: string;
  minutes: number;
  tokens: number | null;
  costUsd: number | null;
}

export interface FactoryData {
  /** True when openspec/factory held a record. */
  present: boolean;
  runs: FactoryRun[];
  /** Present only when the record holds session lines. None of the run figures count them. */
  sessions?: PageSession[];
  /** The counts and sums of those sessions, with a session's reported cost not added to its subagents' again. */
  sessionTotals?: { interactive: number; agents: number; tokens: number; costUsd: number | null };
  /** Lines of runs.jsonl or tuning.jsonl that were not read. */
  skipped: number;
  measures: Record<string, string> | null;
  tuning: TuningEntry[];
  /** The learner's moves, newest last. */
  learner: LearnerMove[];
  /**
   * True when the tuner is on: the policy has a factory section whose tuner is not off, or the record holds a tuning line or a
   * learner move. The notice of the fixed limits is then required on the page.
   */
  tunerOn: boolean;
  /** The files that say their figures are sample data, by path. Empty when every figure is real. */
  sample: string[];
}

export interface IndexEntry {
  path: string;
  title: string;
}

/** What the plan keeps in files other than the task lists. Each is null when the file is absent or cannot be read as JSON. */
export interface PlanSettings {
  roles: unknown;
  valueWeights: unknown;
  costs: unknown;
  routing: unknown;
}

/** One claim in the "being worked on now" snapshot: who holds what, and when they last said so. */
export interface ClaimRow {
  /** The plan task ref, or the session id for a session that holds no task. */
  task: string;
  title: string;
  session: string;
  repo: string;
  branch: string;
  /** Last heartbeat, ISO. */
  seen: string;
}

/**
 * The claims at the moment of the build (wp-201 25.6). It is a snapshot, marked with its time, taken from the claims this machine can
 * see without the network; the claims themselves are never written to the repo. A page built without it has no `claims` at all.
 */
export interface ClaimsSnapshot {
  at: string;
  /** Where the claims were read from, in words. */
  source: string;
  rows: ClaimRow[];
}

export interface SourceRow {
  name: string;
  kind: string;
  product: string;
  figures: { name: string; value: string }[];
  notes: string[];
  bills?: Bill[];
  site?: SiteFacts;
}

export interface OmittedFile {
  path: string;
  reason: string;
}

export interface TaskDates {
  added?: string;
  finished?: string;
  sha?: string;
}

export interface Design {
  name: string;
  /** The day the file last changed, YYYY-MM-DD. */
  changed: string;
  source: string;
  product: string;
}

/** Counts from one assistant's session logs, as `learn` reads them. Command prefixes only, never an argument. */
export interface Behavior {
  assistant: string;
  source: string;
  calls: number;
  own: number;
  approved: number;
  rejected: number;
  /** Stopped by the assistant's own settings, a hook or a safety check. */
  blocked: number;
  sessions: number;
  kinds: { kind: string; own: number; approved: number; rejected: number }[];
  days: { day: string; own: number; asked: number }[];
  /** The reasons of the rules `learn` would suggest. */
  suggestions: string[];
}

/** What a website source holds: its offer, its pages, the sentences that promise something and what is missing. */
export interface SiteFacts {
  site: string;
  offer: string[];
  pages: { path: string; title: string }[];
  claims: { text: string; page: string }[];
  missing: string[];
  broken: string[];
}

/** One bill read from an accepted file. */
export interface Bill {
  vendor: string;
  usd: number;
  /** The file and row it came from. */
  ref: string;
  /** The date or month the file gives, or ''. */
  date: string;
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
  /** Every plan source file by path, with its exact text. restore writes these back. */
  files: Record<string, string>;
  /** Source files left out of the record and why. */
  omitted: OmittedFile[];
  /** The decision records and strategy notes of the repo, by path and title. They are indexed, not restored. */
  index: { decisions: IndexEntry[]; strategy: IndexEntry[] };
  settings: PlanSettings;
  /** The accepted sources and what each gave. Present only when the plan has an openspec/sources.json. */
  sources?: SourceRow[];
  /** The setup interview, by question. Present only when the plan has an openspec/interview.json. */
  interview?: { label: string; answer: string | null }[];
  /** Launch tasks and weights or dates the answers hold that are not written into the plan. */
  interviewPending?: { tasks: number; weights: number };
  /** The strategy and owner parts a person kept from a draft. */
  strategy?: { title: string; lines: string[]; horizons: string[]; from: string }[];
  /** Who is working on what at build time. Present only when the build took a snapshot (`plan page --claims`). */
  claims?: ClaimsSnapshot;
  /** When each task was added and finished, from the git history read for the flow. Absent with no history. */
  dates?: Record<string, TaskDates>;
  /** What the background service measured, only on the live page it writes. */
  live?: LiveMachine;
  /** Which of the files that carry the rules to an assistant are in the repo. */
  setup?: { files: string[] };
  /** The designs of the accepted design folders, by name and date. Present only when one gave a file. */
  designs?: Design[];
  /** What the person's assistants asked for, from accepted session logs. */
  behavior?: Behavior[];
  /** The runs, measures, roles and workbench rows of the factory, models and roles panels. Absent when there are none. */
  board?: BoardData;
  /** Set on a shared copy only: what was left out of it, in words. */
  share?: { leftOut: string[] };
  /** The first 12 hex digits of the hash, after "mp-". Present once the record is sealed. */
  snapshot?: string;
  /** sha256 of the canonical form of everything above. Present once the record is sealed. */
  hash?: string;
}

/** What the background service measured at its last tick (wp-201 42.9). */
export interface LiveMachine {
  at: string;
  intervalMinutes: number;
  serviceOn: boolean;
  /** True when the service may start workers in this repo. */
  workers: boolean;
  /** What `work sessions --json` reported, or null when it could not be read. */
  machine: {
    banner: string;
    load: { reading: { cpuPercent: number; memoryFreeMb: number } | null; holding: boolean; memoryTotalMb: number };
    sessions: { id: string; kind: string; tool: string; cpuPercent: number | null; memoryMb: number; state: string; task: string }[];
  } | null;
  today: { at: string; cpuPercent: number; memoryFreeMb: number }[];
  /** The line about a newer version, or null. */
  update: string | null;
}
