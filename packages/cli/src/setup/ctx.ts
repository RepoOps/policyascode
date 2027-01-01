import type { CommandOptions, Io } from '../commands/shared.js';
import type { Fetchers } from '../plan/build/types.js';
import type { PullRequestOpener, RolesGithub } from '../roles/github.js';
import type { WorkDeps } from '../work/run.js';
import type { MachineSnapshot } from '../work/orchestration.js';
import type { Prompter } from './prompter.js';
import type { Places } from '../sources/places.js';
import type { ReadDeps } from '../sources/read.js';
import type { ReviewAnswers } from '../sources/review.js';

export interface SetupOptions extends CommandOptions {
  prompter: Prompter;
  /** True when no person is at a terminal (--yes or an answers file): nothing is opened and every prompt takes its answer. */
  nonInteractive?: boolean;
  /** Run only this step, even when it is done. */
  step?: string;
  /** Look only in the repo for AI tools (init's --repo-only). */
  repoOnly?: boolean;
  /** roles: write the changed files here instead of opening a pull request. */
  noPr?: boolean;
  /** service: the scheduler, so a test registers nothing. */
  scheduler?: import('../service/scheduler.js').Platform;
  /** Seams so a test touches no network and opens no browser. */
  github?: RolesGithub;
  pulls?: PullRequestOpener;
  open?: (path: string) => void;
  /** Whether stdin and stdout are a terminal, and the environment. Left out, the real ones. */
  tty?: boolean;
  env?: NodeJS.ProcessEnv;
  today?: string;
  /** The machine the level and workers steps size the workers for. Left out, this one. */
  machine?: () => MachineSnapshot;
  /** plan: what reads GitHub and the telemetry sources. Left out, gh and the environment. */
  fetchers?: Fetchers;
  /** workers: how the floor probe starts the assistant. Left out, the real one. */
  work?: WorkDeps;
  /** plan: the user folder and git reads of discovery, what reads the sources, and the source answers of an answers file. */
  places?: Partial<Omit<Places, 'root'>>;
  reader?: Pick<ReadDeps, 'gh' | 'web' | 'fetchers' | 'today'>;
  reviewAnswers?: ReviewAnswers;
  /** True when the person's assistant runs the setup: the sources are asked by name, and the draft is written during the run. */
  assistant?: boolean;
  /** next: where the hook settings are read and how a hook is timed. Left out, this machine. */
  hooks?: import('../work/hooks.js').HookPlaces & { run?: import('../work/hooks.js').HookRunner };
}

export type Outcome = 'done' | 'skipped';

export interface Ctx {
  opts: SetupOptions;
  cwd: string;
  /** Output for the step: each line is indented under its label. */
  io: Io;
  /** True when a person at a terminal answers each question: not --yes, not an answers file and not an assistant. */
  attended: boolean;
  /** The step was named with --step, so it runs even when it is done. */
  forced: boolean;
  github: RolesGithub;
  file: string;
}
