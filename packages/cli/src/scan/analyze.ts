import { existsSync } from 'node:fs';
import { findMachineTools, type FoundTool } from '../commands/discover.js';
import { VERSION } from '../version.js';
import { BASELINE_RULES, SERVICES, mcpWriteRule, type Category, type RuleDef } from './catalog.js';
import { collectConnections, collectMcp, collectProcessEnv, droidManagedFile, findRepos, inspectRepo, managedFiles, serviceForEnv } from './collect.js';
import { SCAN_FORMAT, type EnvName, type FamilyStep, type Gap, type McpServer, type RepoFinding, type ScanEnv, type ScanReport, type ServiceFinding, type Suggestion } from './types.js';

export const SIGNUP_URL = 'https://promptcompute.ai/signup?from=policyascode';
export const MCP_URL = 'https://mcp.promptreports.ai/mcp';
export const CLAUDE_MCP_ADD = `claude mcp add --transport http promptreports ${MCP_URL}`;

/** Categories where a tool that changes something can cost money, data, access or a public statement. */
const SENSITIVE: Category[] = ['cloud', 'deploy', 'payments', 'database', 'registry', 'source', 'secrets', 'messaging', 'crm', 'auth'];

export function serviceForMcp(server: McpServer): string | undefined {
  const hay = `${server.name} ${server.target}`;
  for (const s of SERVICES) if (s.mcp?.test(hay)) return s.id;
  return undefined;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';

/** Tools that read their policy: those with a build target and a hook that enforces it. */
const ENFORCED: Record<string, string> = { 'claude-code': 'enforced by a hook', codex: 'enforced by a hook', droid: 'enforced by a hook' };

export function scan(env: ScanEnv): ScanReport {
  const notes: string[] = [];
  const tools: FoundTool[] = findMachineTools({ home: env.home, onPath: env.onPath });

  // Repos: the one in cwd, and the rest from the usual code folders.
  const found = env.repoOnly ? { repos: [env.cwd], worktrees: 0, truncated: false } : findRepos(env);
  let repoDirs = found.repos;
  if (found.truncated) notes.push(`stopped looking for repos after ${repoDirs.length}; narrow it with --roots`);
  repoDirs = repoDirs.slice(0, env.maxRepos ?? 150);
  const repos: RepoFinding[] = repoDirs.map((d) => inspectRepo(d, env));
  if (!repos.length) notes.push('found no git repos; pass --roots <folder> to look somewhere else');

  const mcp = collectMcp(env, env.repoOnly ? [env.cwd] : repoDirs);
  const connections = env.repoOnly ? [] : collectConnections(env);
  const proc = env.repoOnly ? { names: [] as EnvName[], other: 0 } : collectProcessEnv(env);
  const envNames: EnvName[] = [...proc.names];
  for (const r of repos) {
    for (const f of r.envFiles) {
      for (const n of f.names) if (serviceForEnv(n)) envNames.push({ name: n, where: `${r.name}/${f.file}` });
    }
  }
  let otherSecretNames = proc.other;
  for (const r of repos) for (const f of r.envFiles) otherSecretNames += f.names.filter((n) => !serviceForEnv(n)).length;
  const managed = env.repoOnly ? { claudeCode: false, codex: false } : managedFiles(env);

  // Services: every piece of evidence, joined by service id.
  const evidence = new Map<string, Set<string>>();
  const reposOf = new Map<string, Set<string>>();
  const add = (id: string, e: string) => {
    if (!evidence.has(id)) evidence.set(id, new Set());
    evidence.get(id)!.add(e);
  };
  const inFiles = new Map<string, Map<string, Set<string>>>();
  for (const e of envNames) {
    const id = serviceForEnv(e.name);
    if (!id) continue;
    if (e.where === 'process') add(id, `env ${e.name}${e.mode ? ` (${e.mode} key)` : ''}`);
    else {
      const repo = e.where.split('/')[0]!;
      if (!inFiles.has(id)) inFiles.set(id, new Map());
      if (!inFiles.get(id)!.has(repo)) inFiles.get(id)!.set(repo, new Set());
      inFiles.get(id)!.get(repo)!.add(e.name);
    }
  }
  for (const [id, byRepo] of inFiles) {
    const names = new Set([...byRepo.values()].flatMap((s) => [...s]));
    add(id, `${names.size} variable${names.size === 1 ? '' : 's'} in .env files of ${[...byRepo.keys()].slice(0, 3).join(', ')}${byRepo.size > 3 ? `, and ${byRepo.size - 3} more` : ''}`);
  }
  for (const c of connections) for (const ev of c.evidence) add(c.id, ev);
  for (const m of mcp) {
    const id = serviceForMcp(m);
    if (id) add(id, `MCP server ${m.name}`);
  }
  for (const r of repos) {
    for (const id of r.services) {
      add(id, `${r.name}${r.ci.includes(id) ? ' (CI acts on it)' : ''}`);
      if (!reposOf.has(id)) reposOf.set(id, new Set());
      reposOf.get(id)!.add(r.name);
    }
  }
  // docker, kubectl and the like are on every developer machine; a bare program is a weak signal.
  const services: ServiceFinding[] = SERVICES.filter((s) => evidence.has(s.id)).map((s) => ({
    id: s.id,
    label: s.label,
    category: s.category,
    evidence: [...evidence.get(s.id)!].slice(0, 8),
    repos: [...(reposOf.get(s.id) ?? [])].sort(),
  }));
  const have = new Set(services.map((s) => s.id));

  const gaps = findGaps({ env, tools, repos, mcp, managed, envNames, have });
  const suggestions = suggest(services, mcp);
  const family = familySteps({ env, tools, repos, mcp, have, services, managed, envNames });

  return {
    format: SCAN_FORMAT,
    version: VERSION,
    platform: env.platform,
    machine: { tools, managed },
    mcp,
    connections,
    env: envNames,
    otherSecretNames,
    services,
    repos,
    worktrees: found.worktrees,
    gaps,
    family,
    suggestions,
    notes,
  };
}

function findGaps(a: { env: ScanEnv; tools: FoundTool[]; repos: RepoFinding[]; mcp: McpServer[]; managed: { claudeCode: boolean; codex: boolean }; envNames: EnvName[]; have: Set<string> }): Gap[] {
  const gaps: Gap[] = [];
  const { tools, repos, mcp, managed } = a;
  const label = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  const unenforced = tools.filter((t) => !ENFORCED[t.target ?? '']);
  for (const t of unenforced) {
    gaps.push({
      kind: 'unenforced-tool',
      text: t.target === 'cursor' ? `Cursor reads POLICY.md rules as advice. Its hooks are experimental.` : t.target === 'copilot' ? 'GitHub Copilot has no hook, so POLICY.md rules reach it as advice only.' : `${t.label} has no build target yet, so it does not read POLICY.md.`,
      fix: t.target === 'cursor' ? 'Run "policyascode build --cursor-hook" and keep its credentials low risk.' : t.target === 'copilot' ? 'Let Copilot reach tools only through the PromptReports gateway, or give it low-risk credentials only.' : 'See https://policyascode.com/docs/guides/other-agents',
    });
  }
  if (tools.some((t) => t.target === 'claude-code') && !managed.claudeCode) {
    gaps.push({ kind: 'unmanaged-machine', text: 'Claude Code runs here with no managed settings, so a person or a repo can turn the policy hook off.', fix: 'policyascode build --managed, then install the files it writes (see docs/guides/claude-code).' });
  }
  if (tools.some((t) => t.target === 'codex') && !managed.codex) {
    gaps.push({ kind: 'unmanaged-machine', text: 'Codex runs here with no managed requirements file.', fix: 'policyascode build --managed writes it.' });
  }
  if (tools.some((t) => t.target === 'droid')) {
    const unhooked = repos.filter((r) => r.policy !== 'none' && r.droid && !r.droid.hook);
    if (unhooked.length) {
      gaps.push({ kind: 'no-hook', text: `${label(unhooked.length, 'repo with', 'repos with')} a .factory folder and a POLICY.md ${unhooked.length === 1 ? 'has' : 'have'} no Droid hook: ${unhooked.slice(0, 5).map((r) => r.name).join(', ')}.`, fix: 'Run "policyascode build --target droid" in each.' });
    }
    if (!a.env.repoOnly && !existsSync(droidManagedFile(a.env.platform))) {
      gaps.push({ kind: 'unmanaged-machine', text: 'Factory Droid runs here with no system settings file, so a person can turn a project hook off.', fix: 'policyascode build --managed writes one for an administrator to review and install.' });
    }
  }
  const bare = repos.filter((r) => r.policy === 'none');
  if (bare.length) {
    gaps.push({ kind: 'repo-without-policy', text: `${label(bare.length, 'repo has', 'repos have')} no POLICY.md: ${bare.slice(0, 5).map((r) => r.name).join(', ')}${bare.length > 5 ? `, and ${bare.length - 5} more` : ''}.`, fix: 'Run "policyascode init" in each, or write one org file and let each repo extend it.' });
  }
  const needsHook = repos.filter((r) => r.policy !== 'none' && !r.claude.hook && tools.some((t) => t.target === 'claude-code'));
  if (needsHook.length) gaps.push({ kind: 'no-hook', text: `${label(needsHook.length, 'repo has', 'repos have')} a POLICY.md but no Claude Code hook: ${needsHook.slice(0, 5).map((r) => r.name).join(', ')}.`, fix: 'Run "policyascode build" in each.' });
  const files = (r: RepoFinding, pick: (f: RepoFinding['envFiles'][number]) => boolean) => r.envFiles.filter(pick).map((f) => f.file);
  for (const r of repos) {
    const tracked = files(r, (f) => f.tracked);
    if (tracked.length) gaps.push({ kind: 'tracked-secret', text: `${r.name}: ${tracked.join(', ')} ${tracked.length === 1 ? 'is' : 'are'} committed to git.`, fix: 'Remove from git, rotate what it holds, and add to .gitignore.' });
    const loose = files(r, (f) => !f.tracked && !f.ignored);
    if (loose.length) gaps.push({ kind: 'env-file', text: `${r.name}: ${loose.join(', ')} ${loose.length === 1 ? 'is' : 'are'} not in .gitignore.`, fix: 'Add to .gitignore before the next commit.' });
    const live = files(r, (f) => f.live);
    if (live.length) gaps.push({ kind: 'live-key', text: `${r.name}: ${live.join(', ')} ${live.length === 1 ? 'holds' : 'hold'} a live key an agent can read.`, fix: 'Use a test key in files an agent can read, or move the live key into the PromptCompute broker.' });
    if (r.trackedSecrets.length) gaps.push({ kind: 'tracked-secret', text: `${r.name}: ${label(r.trackedSecrets.length, 'private key file is', 'private key files are')} committed to git (${r.trackedSecrets.slice(0, 2).join(', ')}${r.trackedSecrets.length > 2 ? ', ...' : ''}).`, fix: 'Remove from git and rotate. A key used only as a test fixture can stay, but then use a fixture folder name scan skips.' });
  }
  for (const e of a.envNames) {
    if (e.where === 'process' && e.mode === 'live') gaps.push({ kind: 'live-key', text: `${e.name} in your shell environment is a live key, so every agent you start can read it.`, fix: 'Start agents from a shell without it, or move the key into the PromptCompute broker.' });
  }
  for (const m of mcp) {
    if (m.inlineSecret) gaps.push({ kind: 'inline-secret', text: `The MCP server "${m.name}" in ${m.source} has a secret written into its config.`, fix: 'Reference a variable instead of the value, or move the credential into the PromptCompute broker.' });
  }
  const unknown = mcp.filter((m) => !serviceForMcp(m) && !/promptreports|promptcompute|contextfile|repoops/i.test(m.name));
  if (unknown.length) {
    gaps.push({ kind: 'mcp-unknown', text: `${label(unknown.length, 'MCP server is', 'MCP servers are')} not one scan knows: ${[...new Set(unknown.map((m) => m.name))].slice(0, 8).join(', ')}. No rule covers their tools.`, fix: 'Add a rule for each with mcp.<server>.<tool>, or let the PromptReports gateway decide.' });
  }
  return gaps;
}

function suggest(services: ServiceFinding[], mcp: McpServer[]): Suggestion[] {
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const push = (r: RuleDef, because: string) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({ ...r, because });
  };
  // Order matters: the first rule that matches decides. The readable example files go first.
  for (const r of BASELINE_RULES) push(r, 'baseline');
  for (const s of services) {
    const def = SERVICES.find((d) => d.id === s.id);
    for (const r of def?.rules ?? []) push(r, s.id);
  }
  for (const m of mcp) {
    const id = serviceForMcp(m);
    const def = id ? SERVICES.find((d) => d.id === id) : undefined;
    if (def && SENSITIVE.includes(def.category) && /^[A-Za-z0-9_-]+$/.test(m.name)) push(mcpWriteRule(m.name, slug(m.name)), `${def.id} MCP server`);
  }
  return out;
}

function familySteps(a: { env: ScanEnv; tools: FoundTool[]; repos: RepoFinding[]; mcp: McpServer[]; have: Set<string>; services: ServiceFinding[]; managed: { claudeCode: boolean; codex: boolean }; envNames: EnvName[] }): FamilyStep[] {
  const steps: FamilyStep[] = [];
  const { tools, repos, mcp, have } = a;
  const connected = (re: RegExp) => mcp.some((m) => re.test(`${m.name} ${m.target}`));
  const hasEnv = (n: string) => a.envNames.some((e) => e.name === n);
  const claude = tools.some((t) => t.target === 'claude-code');
  const policyRepos = repos.filter((r) => r.policy !== 'none');
  const github = have.has('github') || repos.some((r) => r.remote?.split('/')[0] === 'github.com');
  const risky = a.services.filter((s) => SENSITIVE.includes(s.category) && s.category !== 'source');

  steps.push({
    product: 'policyascode',
    state: policyRepos.length ? 'done' : 'todo',
    why: 'One POLICY.md says what every agent may do, and build writes each tool its own file.',
    ...(policyRepos.length ? { found: `${policyRepos.length} of ${repos.length} repo${repos.length === 1 ? ' has' : 's have'} a POLICY.md` } : {}),
    how: policyRepos.length ? 'policyascode scan --write adds the rules below to the one in this folder.' : 'policyascode scan --write writes POLICY.md with the rules below, and tests for each.',
  });
  steps.push({
    product: 'PromptReports',
    state: connected(/promptreports/i) || hasEnv('PROMPTREPORTS_TOKEN') ? 'done' : 'todo',
    ...(connected(/promptreports/i) ? { found: 'an MCP server for it is configured' } : hasEnv('PROMPTREPORTS_TOKEN') ? { found: 'PROMPTREPORTS_TOKEN is set' } : {}),
    why: 'One account, one MCP server and one bill for the family. Your agents sign in once.',
    how: claude ? `${SIGNUP_URL}, then: ${CLAUDE_MCP_ADD}` : `${SIGNUP_URL}, then add ${MCP_URL} as an MCP server in your agent.`,
  });
  steps.push({
    product: 'PromptCompute',
    state: hasEnv('PROMPTCOMPUTE_API_KEY') ? 'done' : 'todo',
    ...(hasEnv('PROMPTCOMPUTE_API_KEY') ? { found: 'PROMPTCOMPUTE_API_KEY is set' } : {}),
    why: risky.length ? `A named person approves the risky actions found here: ${risky.slice(0, 5).map((s) => s.label).join(', ')}.` : 'A named person approves risky agent actions, and each decision goes in a signed record.',
    how: hasEnv('PROMPTCOMPUTE_API_KEY') ? 'policyascode init --from-org starts from the policy you already run; promptcompute policies push publishes this one.' : 'Create an API key with the approvals:read scope, set PROMPTCOMPUTE_API_KEY, then run: policyascode init --from-org',
  });
  const keys = a.envNames.filter((e) => e.where === 'process' && serviceForEnv(e.name) && !['promptcompute', 'promptreports'].includes(serviceForEnv(e.name)!)).length;
  const inline = mcp.filter((m) => m.inlineSecret).length;
  if (keys + inline > 0) {
    steps.push({ product: 'PromptCompute broker', state: 'todo', why: `${keys} key${keys === 1 ? ' sits' : 's sit'} in your shell environment and ${inline} MCP config${inline === 1 ? ' holds' : 's hold'} a secret. An agent should hold no long-lived key.`, how: 'Move each credential into the broker; the gateway then gives the agent a per-call token.' });
  }
  const withContext = repos.filter((r) => r.agentFiles.some((f) => /CLAUDE|AGENTS|copilot|cursor/i.test(f)));
  if (withContext.length) {
    steps.push({ product: 'ContextFile', state: connected(/contextfile/i) ? 'done' : 'todo', ...(connected(/contextfile/i) ? { found: 'an MCP server for it is configured' } : {}), why: `${withContext.length} repo${withContext.length === 1 ? ' has' : 's have'} agent instructions (${withContext.slice(0, 3).map((r) => r.name).join(', ')}). ContextFile serves reviewed context next to the rule it explains.`, how: 'https://contextfile.ai' });
  }
  if (github) {
    steps.push({ product: 'RepoOps', state: connected(/repoops/i) ? 'done' : 'todo', ...(connected(/repoops/i) ? { found: 'an MCP server for it is configured' } : {}), why: 'You have GitHub repos. When an agent breaks something, RepoOps traces it to the session and the fix becomes a lesson every agent reads.', how: 'https://repoops.ai' });
  }
  if (have.has('crm')) {
    steps.push({ product: 'SalesasCode', state: connected(/salesascode/i) ? 'done' : 'optional', ...(connected(/salesascode/i) ? { found: 'an MCP server for it is configured' } : {}), why: 'A CRM is connected here. The gtm section of POLICY.md sets who may be contacted and when.', how: 'https://policyascode.com/docs/spec#the-gtm-section' });
  }
  if (have.has('crm') || have.has('messaging') || have.has('work')) {
    steps.push({ product: 'CommitOps', state: connected(/commitops/i) ? 'done' : 'optional', ...(connected(/commitops/i) ? { found: 'an MCP server for it is configured' } : {}), why: 'Customer messaging, a CRM or a ticket tracker is connected. CommitOps keeps the ledger of what you promised customers.', how: 'https://promptreports.ai' });
  }
  return steps;
}

