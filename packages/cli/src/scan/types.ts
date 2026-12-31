import type { FoundTool } from '../commands/discover.js';
import type { Category, RuleDef } from './catalog.js';

export const SCAN_FORMAT = 'policyascode-scan/v1';

/** Where the scan looks. Every field can be replaced in a test. */
export interface ScanEnv {
  home: string;
  cwd: string;
  platform: NodeJS.Platform;
  /** The environment. Only the names leave the scan, and the words live and test for keys that say which they are. */
  env: Record<string, string | undefined>;
  onPath: (name: string) => boolean;
  /** Folders to search for repos. Default: the usual code folders under home, and the parent of cwd. */
  roots?: string[];
  maxDepth?: number;
  maxRepos?: number;
  /** Stop looking for repos after this many milliseconds. */
  budgetMs?: number;
  /** Look at the repo in cwd only. */
  repoOnly?: boolean;
}

export interface McpServer {
  name: string;
  /** The file it was found in, shown with ~ for the home folder. */
  source: string;
  scope: 'user' | 'repo';
  transport: 'http' | 'stdio' | 'unknown';
  /** A host and path for a remote server, or the program and package for a local one. Never a query, a login or an argument that looks like a secret. */
  target: string;
  /** Names of the environment variables and headers the config hands the server. */
  holds: string[];
  /** The config holds a value that looks like a secret, rather than a reference to a variable. */
  inlineSecret: boolean;
}

export interface EnvName {
  name: string;
  /** "process" or the repo file it was in. */
  where: string;
  /** For a key that says so by its prefix, live or test. */
  mode?: 'live' | 'test';
}

export interface EnvFile {
  file: string;
  names: string[];
  ignored: boolean;
  tracked: boolean;
  live: boolean;
}

export interface RepoFinding {
  /** With ~ for the home folder. */
  path: string;
  name: string;
  /** host/owner/repo, with no login. */
  remote?: string;
  /** Files that tell an agent what to do. */
  agentFiles: string[];
  policy: 'none' | 'POLICY.md' | 'built';
  claude: { hook: boolean; deny: number; ask: number };
  /** Set when the repo has a .factory folder: whether it runs the Droid hook. */
  droid?: { hook: boolean };
  stack: string[];
  /** Service ids the repo's files and CI workflows point at. */
  services: string[];
  /** Service ids a CI workflow acts on, such as npm for a publish step. */
  ci: string[];
  envFiles: EnvFile[];
  mcp: string[];
  trackedSecrets: string[];
}

export interface Connection {
  /** A service id from the catalog, or a store such as ssh. */
  id: string;
  label: string;
  evidence: string[];
  /** Names found inside the store: GitHub hosts, AWS profiles, Kubernetes contexts. Never a key or a token. */
  names: string[];
}

export interface ServiceFinding {
  id: string;
  label: string;
  category: Category;
  evidence: string[];
  repos: string[];
}

export type GapKind = 'unenforced-tool' | 'unmanaged-machine' | 'repo-without-policy' | 'env-file' | 'inline-secret' | 'live-key' | 'tracked-secret' | 'production-context' | 'mcp-unknown' | 'no-hook';

export interface Gap {
  kind: GapKind;
  /** One sentence, plain words. */
  text: string;
  /** What to do about it. */
  fix: string;
}

export type StepState = 'done' | 'todo' | 'optional';

export interface FamilyStep {
  product: string;
  state: StepState;
  /** Why the step applies to this machine. */
  why: string;
  /** What scan found that makes the step done. */
  found?: string;
  /** The command or the page for the step. */
  how: string;
}

export interface Suggestion extends RuleDef {
  /** The detection that led to it: a service id, or "baseline". */
  because: string;
}

export interface ScanReport {
  format: typeof SCAN_FORMAT;
  version: string;
  platform: string;
  machine: {
    tools: FoundTool[];
    managed: { claudeCode: boolean; codex: boolean };
  };
  mcp: McpServer[];
  connections: Connection[];
  env: EnvName[];
  /** Variables whose names look like a secret and match no service, counted and not listed. */
  otherSecretNames: number;
  services: ServiceFinding[];
  repos: RepoFinding[];
  /** Linked worktrees skipped, so a repo is not counted once per checkout. */
  worktrees: number;
  gaps: Gap[];
  family: FamilyStep[];
  suggestions: Suggestion[];
  /** What the scan did not or could not read. */
  notes: string[];
}
