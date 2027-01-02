import type { FactorySource } from '../../work/section.js';

// The plan build (`policyascode plan build`, PromptReports wp-201 29.2, 29.3 and 30.4). It reads what the user has and writes proposals.
// A proposal is a task line with the source it came from. Nothing here writes an accepted task, and every network read goes through a
// fetcher that a test can replace.

/** One proposed task. `key` is the stable id of its source, so a second build does not propose it twice. */
export interface Proposal {
  /** Stable id of the source item, for example "gh issue acme/app#12". Used to skip what the plan already has. */
  key: string;
  /** The label shown on the line after "source:". */
  source: string;
  group: 'issues' | 'pulls' | 'docs' | 'decisions' | 'plan' | 'factory' | 'sessions' | 'telemetry';
  kind: 'Agent' | 'Operator' | 'Owner';
  repo: string;
  text: string;
}

/** One line the telemetry intake adds to the factory dashboards: a figure with the name of the source that gave it. */
export interface IntakeLine {
  source: FactorySource;
  name: string;
  value: string;
  note?: string;
}

export interface Reading {
  proposals: Proposal[];
  lines: IntakeLine[];
  /** Why a source gave nothing, for example "gh is not signed in". Printed, never an error. */
  note?: string;
}

export interface GhItem { number: number; title: string; url: string; labels: string[]; draft?: boolean }
export interface CiRun { name: string; conclusion: string; url: string; branch: string; createdAt: string }
export interface Deployment { environment: string; createdAt: string; state: string }
export interface ErrorIssue { id: string; title: string; count: number; url: string; lastSeen: string }
export interface CostRow { vendor: string; usd: number; period: string }
export interface HostedMeasure { name: string; value: string; note?: string }

/** The GitHub reads, through `gh`. Each returns null when it cannot answer, and the build says so. */
export interface GhApi {
  orgRepos(org: string): string[] | null;
  issues(repo: string): GhItem[] | null;
  pulls(repo: string): GhItem[] | null;
  runs(repo: string): CiRun[] | null;
  deployments(repo: string): Deployment[] | null;
}

/** Everything that can reach out. A source is read through its fetcher only when `factory.sources` lists it. */
export interface Fetchers {
  gh?: GhApi;
  errors?: (env: Env) => Promise<ErrorIssue[] | null>;
  costs?: (root: string) => Promise<CostRow[] | null>;
  repoops?: (env: Env) => Promise<HostedMeasure[] | null>;
}

export type Env = Record<string, string | undefined>;

export interface ConnectorContext {
  root: string;
  /** owner/name of each repo to read, from --repos or --org. */
  repos: string[];
  fetchers: Fetchers;
  gh: GhApi;
  env: Env;
  /** ISO date the build treats as today, so a test is steady. */
  today: string;
}

/** A telemetry connector is one file that exports one of these. */
export interface Connector {
  id: FactorySource;
  read(ctx: ConnectorContext): Promise<Reading>;
}
