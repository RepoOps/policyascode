import { machineQuestions } from './machine.js';
import { markUnattended } from '../work/consent.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { buildCommand } from '../commands/build.js';
import { EXAMPLE_IS, writeExample } from '../commands/example.js';
import { diffCommand } from '../commands/diff.js';
import { initCommand } from '../commands/init.js';
import { nextCommand } from '../commands/next.js';
import { PAGE_PATH, planCommand, planRoot } from '../commands/plan.js';
import { renderTable, rolesCommand } from '../commands/roles.js';
import { fsContext, loadOrReport, loadWithTargets, POLICY_FILE, selectTargets, type CommandOptions, type Io } from '../commands/shared.js';
import { droidEnforces } from '../targets/droid/index.js';
import { gitRoot } from '../hook/claude-code.js';
import { setSectionInPolicy } from '../migrate/index.js';
import { hookLines, hookReports, isToolHook, listHooks, readTimings, timeHooks } from '../work/hooks.js';
import { parsePolicy } from '../parse/index.js';
import { readLayout } from '../plan/page/layout.js';
import { buildData, pageOf } from '../plan/page/model.js';
import { PROPOSAL_MARK, readPlan } from '../plan/tasks.js';
import { analyze, assign, atLeast, canHold, isRoleName, readRoles, ROLE_IDS, roleInfo, setRolesInPolicy, startingRoles, TEAM_OWNER, type Permission, type RolesSection } from '../roles/index.js';
import { realGithub } from '../roles/github.js';
import { COORDINATION_REPO, measureWorkers, orchestrationSection, parseLevel, readMachine, readOrchestration, SCOPES, type Level, type OrchestrationSettings, type Scope } from '../work/orchestration.js';
import { FACTORY_SCHEMA, FACTORY_SOURCES, readFactory, WORK_SCHEMA, type FactorySource } from '../work/section.js';
import { buildFromSources, buildLines } from '../sources/build.js';
import { places } from '../sources/places.js';
import { applyInterview } from '../sources/answers.js';
import { interview } from '../sources/interview.js';
import { applyKept, draftFlow } from '../sources/plan-flow.js';
import { reviewSources, type ReviewAnswers } from '../sources/review.js';
import { readSourcesFile } from '../sources/store.js';
import { readValue, VALUE_PATH } from '../work/value.js';
import { VERSION } from '../version.js';
import { canOpen, openFile } from '../shared/open.js';
import { frontMatterOf } from '../shared/reader.js';
import { notRun, onScreen, showChange } from './diff.js';
import { setupDone, setupHead } from '../ui/screens.js';
import { esc } from '../ui/terminal.js';
import type { Ctx, Outcome, SetupOptions } from './ctx.js';
import { costsStep, COSTS_PATH, factoryStep, MEASURES_PATH, valueStep, workersStep } from './later.js';
import { choose, SetupStopped } from './prompter.js';
import { readState, writeState, type SetupState } from './state.js';
import { NOT_AVAILABLE, STEPS, isStepId, stepInfo, type StepId, type StepInfo } from './steps.js';

export { showChange } from './diff.js';

export type { SetupOptions } from './ctx.js';

const indent = (io: Io, pad: string, whole: boolean): Io => ({ whole, ...(io.screen ? { screen: io.screen } : {}), out: (l) => io.out(l === '' ? '' : pad + l), err: (l) => io.err(pad + l) });

async function look(c: Ctx): Promise<Outcome> {
  const login = c.github.currentLogin(c.cwd);
  const perm = login ? c.github.collaborators(c.cwd)?.find((p) => p.login.toLowerCase() === login.toLowerCase())?.permission : undefined;
  c.io.out(`repo ${basename(c.cwd)}  you: ${login ? `@${login}${perm ? ` (${perm})` : ''}` : 'no GitHub sign in found (run "gh auth login")'}`);
  c.io.out(`${c.file}: ${existsSync(join(c.cwd, c.file)) ? 'found' : 'none yet'}   openspec/: ${existsSync(join(c.cwd, 'openspec')) ? 'found' : 'none'}`);
  return 'done';
}

async function rules(c: Ctx): Promise<Outcome> {
  const path = join(c.cwd, c.file);
  const { prompter } = c.opts;
  if (existsSync(path)) {
    const loaded = await loadOrReport({ ...c.opts, io: { out: c.io.out, err: c.io.err } }, true);
    if (!loaded) {
      c.io.out(`${c.file} is there but does not load. Fix it, then run policyascode setup again.`);
      return 'skipped';
    }
    c.io.out(`${c.file} is there: ${loaded.rules.length} rule${loaded.rules.length === 1 ? '' : 's'}, ${loaded.tests.length} test${loaded.tests.length === 1 ? '' : 's'}. Left as it is.`);
  } else {
    const base = { cwd: c.cwd, file: c.file, io: c.io, repoOnly: c.opts.repoOnly ?? false, github: c.github };
    let text: string | undefined;
    initCommand({ ...base, io: { out: () => undefined, err: c.io.err }, dryRun: (t) => (text = t) });
    if (text === undefined) return 'skipped';
    showChange(c.io, c.file, undefined, text);
    if (!(await prompter.confirm('rules.write', `Write ${c.file}?`, true))) return 'skipped';
    if (initCommand(c.io.screen ? { ...base, io: { out: () => undefined, err: c.io.err } } : base) !== 0) return 'skipped';
    if (c.io.screen) c.io.out(`Wrote ${c.file}`);
  }
  // The agent files: show what would change, then write them when a person at a terminal says yes. A second run finds nothing to write.
  const quiet = { ...c.opts, io: c.io, exitCode: false };
  const probe: string[] = [];
  const diffOpts = { ...quiet, io: { out: (l: string) => probe.push(l), err: c.io.err } };
  let waiting = false;
  if ((await diffCommand(diffOpts)) === 0 && !probe.some((l) => l.startsWith('No changes'))) {
    // an assistant's setup runs this step once for each later answer, so the files are shown the first time only
    if (!(c.opts.assistant && readState(c.cwd).rules === 'skipped') && !(c.attended && onScreen(c.io, probe))) for (const l of probe) c.io.out(l);
    if (!c.attended) {
      notRun(c, 'an unattended setup writes no agent files.', c.opts.target ? `build --target ${c.opts.target}` : 'build');
      waiting = true;
    } else if (await prompter.confirm('rules.build', 'Write these agent files (policyascode build)?', true)) {
      if ((await buildCommand(quiet)) !== 0) return 'skipped';
    } else return 'skipped';
  } else c.io.out('The agent files already match POLICY.md.');
  if (await droidStep(c)) waiting = true;
  return waiting ? 'skipped' : 'done';
}

/**
 * A repo with a .factory folder: say what Droid enforces, and offer the droid target when its hook is not there. An unattended setup
 * prints the command and returns true, because the files are still to be written.
 */
async function droidStep(c: Ctx): Promise<boolean> {
  if (!existsSync(join(c.cwd, '.factory'))) return false;
  const quiet = { ...c.opts, io: c.io, exitCode: false };
  const loaded = await loadWithTargets({ ...quiet, io: { out: () => undefined, err: c.io.err } }, true);
  if (!loaded) return false;
  const { policy, extra } = loaded;
  c.io.out('Found .factory/ (Factory Droid).');
  for (const l of droidEnforces(policy)) c.io.out(l);
  const hooks = join(c.cwd, '.factory', 'hooks.json');
  if (existsSync(hooks) && /hook droid/.test(readFileSync(hooks, 'utf8'))) return false;
  if (c.attended && !(await c.opts.prompter.confirm('rules.droid', 'Add the Factory Droid target: write .factory/hooks.json, .factory/settings.json and AGENTS.md in this repository?', true))) return false;
  const ctx = fsContext(c.cwd, c.opts);
  const names = [...new Set([...selectTargets(policy, ctx, undefined, extra).map((t) => t.name), 'droid'])];
  const leftOut = `Add droid to applies_to in ${c.file}, or a later "policyascode build" leaves the Droid files behind.`;
  const inList = !policy.appliesTo?.length || policy.appliesTo.includes('droid');
  if (!c.attended) {
    notRun(c, 'an unattended setup writes no Factory Droid files (.factory/hooks.json, .factory/settings.json, AGENTS.md).', `build --target ${names.join(',')}`);
    if (!inList) c.io.out(leftOut);
    return true;
  }
  if ((await buildCommand({ ...quiet, target: names.join(',') })) === 0 && !inList) c.io.out(leftOut);
  return false;
}

const LEVEL_TEXT: Record<Level, string> = {
  rules: 'rules only: POLICY.md and the agent files. The plan and the workers are left out',
  plan: 'rules and plan: also the plan in openspec/ and master-plan.html',
  orchestration: 'rules, plan and orchestration: also workers that take tasks from the plan',
};

const describeChoice = (o: OrchestrationSettings): string =>
  `${LEVEL_TEXT[o.level ?? 'rules']}${o.level === 'orchestration' ? `, ${o.scope === 'organization' ? `across the GitHub organization, claims in ${o.coordinationRepo}` : 'on this machine'}` : ''}`;

/** The first run choice (wp-201 29.5): how far to go, written to the orchestration section of POLICY.md so a person can read and change it. */
async function level(c: Ctx): Promise<Outcome> {
  const path = join(c.cwd, c.file);
  if (!existsSync(path)) {
    c.io.out(`No ${c.file} yet. Run the rules step first: policyascode setup --step rules`);
    return 'skipped';
  }
  const text = readFileSync(path, 'utf8');
  let fm: Record<string, unknown>;
  try {
    fm = parsePolicy(text, c.file).frontMatter;
  } catch {
    c.io.out(`${c.file} does not load, so the choice is not written. Fix it, then run policyascode setup --step level.`);
    return 'skipped';
  }
  const have = readOrchestration(fm);
  if (have.present && have.level && !c.forced) {
    c.io.out(`Your choice is in ${c.file}: ${describeChoice(have)}. Left as it is. To change it: policyascode setup --step level`);
    return 'done';
  }
  const { prompter } = c.opts;
  if (!prompter.choose) for (const l of ['1  rules only', '2  rules and plan', '3  rules, plan and orchestration (workers that take tasks from the plan)']) c.io.out(l);
  const ans = await choose(prompter, 'level.choice', 'Which do you want? 1, 2 or 3', 'How much should it run?', [
    { value: 'rules', label: 'Rules only' }, { value: 'plan', label: 'Rules and a plan' }, { value: 'orchestration', label: 'Rules, a plan and workers', hint: '{d|workers take tasks from the plan}' },
  ], have.level ?? 'plan');
  const lvl = parseLevel(ans);
  if (!lvl) {
    c.io.out(`"${ans}" is not a choice. Left ${c.file} as it is.`);
    return 'skipped';
  }
  let scope: Scope | null = null;
  let repo: string | null = null;
  if (lvl === 'orchestration') {
    const sa = (await choose(prompter, 'level.scope', 'Run the workers on this machine, or across this GitHub organization? machine or organization', 'Where do the workers run?', [
      { value: 'machine', label: 'On this machine' }, { value: 'organization', label: 'Across this GitHub organization', hint: '{d|needs a coordination repo}' },
    ], have.scope ?? 'machine')).trim().toLowerCase();
    if (!(SCOPES as readonly string[]).includes(sa)) {
      c.io.out(`"${sa}" is not machine or organization. Left ${c.file} as it is.`);
      return 'skipped';
    }
    scope = sa as Scope;
    if (scope === 'organization') {
      repo = (await prompter.ask('level.coordination_repo', 'The coordination repo that holds the claims, as owner/name', have.coordinationRepo ?? '')).trim();
      if (!repo || !COORDINATION_REPO.test(repo)) {
        c.io.out('An organization needs a coordination repo, as owner/name on GitHub or a git URL. Left ' + c.file + ' as it is.');
        return 'skipped';
      }
    }
  }
  let after: string;
  try {
    after = setSectionInPolicy(text, 'orchestration', orchestrationSection({ level: lvl, scope, coordinationRepo: repo }));
    if (lvl === 'orchestration' && fm.work === undefined) {
      // the trial of three workers is the default ceiling; a smaller machine gets fewer, and a person raises it in the file
      const n = measureWorkers((c.opts.machine ?? readMachine)(), 3);
      c.io.out(`Workers: ${n.reason}. The work section starts at ${n.count}; raise it in ${c.file}, up to 12.`);
      after = setSectionInPolicy(after, 'work', { schema: WORK_SCHEMA, workers: n.count });
    }
  } catch (e) {
    c.io.out(`Could not write the choice: ${(e as Error).message}`);
    return 'skipped';
  }
  if (after === text) {
    c.io.out(`${c.file} already says this: ${LEVEL_TEXT[lvl]}.`);
    return 'done';
  }
  showChange(c.io, c.file, text, after);
  if (!(await prompter.confirm('level.write', `Write the choice to ${c.file}?`, true))) return 'skipped';
  writeFileSync(path, after);
  c.io.out(`Wrote ${c.file}: ${LEVEL_TEXT[lvl]}.`);
  return 'done';
}

/** The roles a person with this permission can hold, in the order of the table. */
const rolesFor = (p: Permission): string[] => [...(canHold(p, TEAM_OWNER) ? [TEAM_OWNER] : []), ...ROLE_IDS.filter((r) => canHold(p, r))];

/**
 * Step roles (wp-201 34.19 to 34.22 and 34.27): the founder becomes the team owner and holds the six roles, each member is offered a role
 * by the GitHub permission the member has, and the signed-in user's permission is checked before anything is written. The team owner
 * needs admin on the repo. A change for a member goes through `roles assign`, which checks the permission again.
 */
async function roles(c: Ctx): Promise<Outcome> {
  const path = join(c.cwd, c.file);
  if (!existsSync(path)) {
    c.io.out(`No ${c.file} yet. Run the rules step first: policyascode setup --step rules`);
    return 'skipped';
  }
  let text = readFileSync(path, 'utf8');
  const got = frontMatterOf(text, c.file);
  if (!('fm' in got)) {
    c.io.out(`${c.file} does not load (${got.problem}), so no role is read or written. Fix it, then run policyascode setup --step roles.`);
    return 'skipped';
  }
  let section: RolesSection | undefined = readRoles(got.fm);
  const login = c.github.currentLogin(c.cwd);
  const people = c.github.collaborators(c.cwd);
  const mine = login ? people?.find((p) => p.login.toLowerCase() === login.toLowerCase())?.permission : undefined;
  // the founder: team owner, and holder of the six roles until a handoff
  if (!section || section.team_owners.length === 0) {
    if (!login) {
      c.io.out('No GitHub sign in was found (run "gh auth login"), so no team owner can be named. Then: policyascode setup --step roles');
      return 'skipped';
    }
    if (mine !== undefined && !atLeast(mine, 'admin')) {
      c.io.out(`@${login} has ${mine} access to this repo and the team owner needs admin, so nothing is written. Ask an admin to run the setup, or to run: policyascode roles assign ${login} team-owner`);
      return 'skipped';
    }
    if (!people) c.io.out('GitHub could not be read, so the admin permission of the team owner was not checked.');
    const start = startingRoles(login);
    const next: RolesSection = section ? assign(section, login, TEAM_OWNER) : start;
    let after: string;
    try {
      after = setRolesInPolicy(text, next);
    } catch (e) {
      c.io.out(`Could not write the roles section: ${(e as Error).message}`);
      return 'skipped';
    }
    c.io.out(section ? `${c.file} has a roles section with no team owner. @${login} would be the team owner.` : `${c.file} has no roles section. @${login}, who ran this, would be the team owner and hold all six roles.`);
    showChange(c.io, c.file, text, after);
    if (!(await c.opts.prompter.confirm('roles.owner', `Make @${login} the team owner?`, true))) return 'skipped';
    writeFileSync(path, after);
    text = after;
    section = next;
    c.io.out(`@${login} is the team owner${section.holders.approver.includes(login) ? ' and holds all six roles' : ''}. To add a holder: policyascode roles assign <github-login> <role>`);
  }
  const report = analyze(section, people);
  for (const l of renderTable(report)) c.io.out(l);
  if (!report.checked) c.io.out('GitHub could not be read (gh is missing or not signed in), so no permission was checked.');
  const low = (people ?? []).filter((p) => !atLeast(p.permission, 'write') && p.login.toLowerCase() !== login?.toLowerCase());
  for (const p of low) c.io.out(`@${p.login} has ${p.permission} access and can hold no role until the repo gives write access.`);
  let failed = false;
  for (const m of report.noRole) {
    const can = rolesFor(m.permission);
    const answer = (await choose(c.opts.prompter, `roles.assign.${m.login}`, `Give @${m.login} (${m.permission}) a role now? A ${m.permission} member can hold: ${can.join(', ')}. Name one, or skip`, `Give @${m.login} a role?`, [
      { value: 'skip', label: 'Not now' }, ...can.map((r) => ({ value: r, label: isRoleName(r) ? roleInfo(r).label : r })),
    ], 'skip')).trim().toLowerCase();
    if (answer === 'skip' || answer === '') continue;
    if (!isRoleName(answer)) {
      c.io.out(`"${answer}" is not a role. Left @${m.login} without one.`);
      continue;
    }
    if (!canHold(m.permission, answer)) {
      c.io.out(`@${m.login} has ${m.permission} access and ${roleInfo(answer).label} needs ${roleInfo(answer).needs}. Left @${m.login} without it.`);
      continue;
    }
    const noPr = c.opts.noPr ?? !(await c.opts.prompter.confirm('roles.pull_request', 'Open a pull request for the change? (no writes it here)', true));
    const code = await rolesCommand({
      cwd: c.cwd, file: c.file, io: c.io, sub: 'assign', args: [m.login, answer], noPr, github: c.github,
      ...(c.opts.pulls ? { pulls: c.opts.pulls } : {}), ...(c.opts.today ? { today: c.opts.today } : {}),
    });
    if (code !== 0) failed = true;
  }
  return failed ? 'skipped' : 'done';
}

/** What a person said to the sources question, as names to turn on and places to add. "all" names nothing. */
function namedSources(said: string): ReviewAnswers {
  const on: string[] = [];
  const add: string[] = [];
  for (const part of said.split(';').map((p) => p.trim()).filter(Boolean)) {
    if (/^add\s+/i.test(part)) add.push(part.replace(/^add\s+/i, ''));
    else if (!/^none$/i.test(part)) on.push(part);
  }
  return { on, add };
}

/** A connector a person turned on is also listed in the factory section, which is what `plan build` and the dashboards read. */
async function recordConnectors(c: Ctx, on: FactorySource[]): Promise<void> {
  const path = join(c.cwd, c.file);
  if (!on.length || !existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  const got = frontMatterOf(text, c.file);
  if (!('fm' in got)) return;
  const fm = got.fm;
  if (on.join() === readFactory(fm).sources.join()) return;
  const before = typeof fm.factory === 'object' && fm.factory !== null && !Array.isArray(fm.factory) ? (fm.factory as Record<string, unknown>) : {};
  let after: string;
  try {
    after = setSectionInPolicy(text, 'factory', { ...before, schema: FACTORY_SCHEMA, sources: on });
  } catch {
    return;
  }
  showChange(c.io, c.file, text, after);
  if (!(await c.opts.prompter.confirm('plan.sources.write', `Write the sources to ${c.file}?`, true))) return;
  writeFileSync(path, after);
}

/**
 * Step plan (wp-201 29.2 and 43): adopt the plan in openspec/changes, or build one from the sources the person says yes to. Discovery
 * lists names only, every source is off until a yes, and every proposed line names its source. Nothing is accepted work until a yes.
 */
async function plan(c: Ctx): Promise<Outcome> {
  const root = planRoot(c.cwd);
  let tasks = readPlan(root);
  // --step plan opens the review again, so a new source can be turned on or one removed
  if (tasks.length === 0 || c.forced) {
    if (tasks.length === 0) c.io.out('No plan found yet. A plan is openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing".');
    if (!(await c.opts.prompter.confirm('plan.build', 'Choose what a plan is built from, and get proposals you review?', tasks.length === 0))) {
      if (tasks.length === 0) {
        c.io.out('Skipped. Write the file, or run: policyascode sources. Then: policyascode setup --step plan');
        return 'skipped';
      }
    } else {
      const where = places(root, c.opts.places);
      c.io.out(`Step ${stepInfo('plan').n} of ${STEPS.length}: sources`);
      const byName = c.opts.assistant ? async () => namedSources(await c.opts.prompter.ask('sources.on', 'Which sources may be read? Say each by name or number, separated by ";", "add <path or address>" for one not listed, or "none".', 'none')) : undefined;
      const reviewed = await reviewSources({
        places: where, io: c.io, prompter: c.opts.prompter, nonInteractive: byName ? true : (c.opts.nonInteractive ?? false), env: process.env,
        ...(c.opts.reviewAnswers ? { answers: c.opts.reviewAnswers } : {}), ...(byName ? { choose: byName } : {}),
      });
      const on = reviewed.file.sources.filter((s) => s.on);
      c.io.out('Step 2: a short interview. Six questions; skip any, and the page shows that part as not filled in.');
      const answers = await interview(root, c.opts.prompter);
      if (!on.length) c.io.out('Nothing was turned on, so nothing was read. Turn a source on with policyascode sources, or start from a blank plan.');
      else {
        await recordConnectors(c, FACTORY_SOURCES.filter((f) => on.some((s) => s.at === `connector:${f}`)));
        const built = await buildFromSources({ places: where, env: process.env, today: c.opts.today ?? new Date().toISOString().slice(0, 10), ...(c.opts.fetchers ? { fetchers: c.opts.fetchers } : {}), ...(c.opts.fetchers?.gh ? { gh: c.opts.fetchers.gh } : {}), ...(c.opts.reader ?? {}) });
        for (const l of buildLines(built)) c.io.out(l);
        const kept = await draftFlow({ root, prompter: c.opts.prompter, io: c.io, readings: built.readings, answers, assistant: c.opts.assistant ?? false, again: 'policyascode setup --step plan' });
        const fresh = built.proposed;
        // an assistant is shown every proposal it is about to ask about, also one written on an earlier answer
        for (const f of c.opts.assistant ? fresh : built.files.filter((x) => fresh.includes(x))) showChange(c.io, f, undefined, readFileSync(join(root, f), 'utf8'));
        if (fresh.length && (await c.opts.prompter.confirm('plan.accept', 'Accept all of them as the plan now? Say no to review them first.', false))) {
          for (const f of fresh) {
            const file = join(root, f);
            const text = readFileSync(file, 'utf8');
            if (text.startsWith(PROPOSAL_MARK)) writeFileSync(file, text.slice(PROPOSAL_MARK.length).replace(/^\r?\n/, ''));
            c.io.out(`Accepted: the marker line is gone from ${f}.`);
          }
        }
        // written after the last question, so a run that stops part way asks again
        applyKept(root, kept, c.io);
      }
      await applyInterview(root, answers, c.opts.prompter, c.io.out);
      tasks = readPlan(root);
      if (tasks.length === 0) {
        c.io.out('The plan has no accepted task yet, so the value and the ranking wait. Review the proposals, or add a source, then: policyascode setup --step plan');
        return 'skipped';
      }
    }
  }
  const changes = new Set(tasks.map((t) => t.change)).size;
  c.io.out(`Found the plan: ${changes} change${changes === 1 ? '' : 's'}, ${tasks.length} task${tasks.length === 1 ? '' : 's'}, ${tasks.filter((t) => t.done).length} done.`);
  return 'done';
}

async function page(c: Ctx): Promise<Outcome> {
  const root = planRoot(c.cwd);
  if (readPlan(root).length === 0 && !readSourcesFile(root).sources.some((s) => s.on)) {
    c.io.out('No plan to draw yet (step 5). Run policyascode setup --step plan, then this step.');
    return 'skipped';
  }
  const lay = readLayout(root);
  if (lay.errors.length) {
    for (const e of lay.errors) c.io.err(`error: openspec/master-plan.layout.json: ${e}`);
    return 'skipped';
  }
  const text = pageOf(buildData(root, lay.layout));
  const path = join(root, PAGE_PATH);
  const have = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  if (have === text) c.io.out(`${PAGE_PATH} is already current.`);
  else {
    c.io.out(have === undefined ? `Will write ${PAGE_PATH} (${text.length} bytes, new file)` : `Will rewrite ${PAGE_PATH} (${have.length} bytes now, ${text.length} after)`);
    if (!(await c.opts.prompter.confirm('page.write', `Write ${PAGE_PATH}?`, true))) return 'skipped';
    const code = await planCommand({ cwd: c.cwd, io: c.io, sub: 'page' });
    if (code !== 0) return 'skipped';
  }
  if (await c.opts.prompter.confirm('page.open', 'Open it in your browser?', !c.opts.nonInteractive)) (c.opts.open ?? openFile)(resolve(root, PAGE_PATH));
  return 'done';
}

async function next(c: Ctx): Promise<Outcome> {
  if (readPlan(planRoot(c.cwd)).length > 0) {
    const lines: string[] = [];
    await nextCommand({ cwd: c.cwd, io: { out: (l) => lines.push(l), err: c.io.err }, top: 3, view: 'agent' });
    for (const l of lines.slice(0, 6)) c.io.out(l);
  }
  const lvl = levelOf(c.cwd, c.file);
  if (lvl !== 'orchestration') c.io.out('Start workers:  policyascode work plan');
  else if (c.attended) c.io.out('Start workers:  policyascode work up');
  else notRun(c, 'setup started no worker.', 'work up');
  c.io.out('Approvals by a named person:  policyascode connect');
  c.io.out('Rules proposed from how you approve:  policyascode learn');
  await machineQuestions(c);
  await hookBudget(c);
  c.io.out('Want the hosted dashboard, roles managed for you, and costs that arrive on their own?  npx promptreports   (nothing was sent)');
  return 'done';
}

/**
 * The hook budget (wp-201 42.4). The hooks of the repo and of this person are listed; after a yes, each tool call hook is run once with
 * a sample call and timed. With no terminal the default is no, so a CI run never runs a command from a settings file.
 */
async function hookBudget(c: Ctx): Promise<void> {
  const root = gitRoot(c.cwd) ?? c.cwd;
  const seams = c.opts.hooks;
  const hooks = listHooks(root, seams);
  const tool = hooks.filter(isToolHook);
  if (!tool.length || (process.env.POLICYASCODE_NO_HOOK_RUN && !seams?.run)) return;
  c.io.out(`${tool.length} hook command${tool.length === 1 ? ' runs' : 's run'} on your tool calls:`);
  for (const h of tool) c.io.out(`  ${h.source}  ${[h.command, ...(h.args ?? [])].join(' ').slice(0, 140)}`);
  const yes = await c.opts.prompter.confirm('next.time_hooks', 'Time them? Each is run once with a sample call, and the times are saved in ~/.policyascode/hook-times.json', !c.opts.nonInteractive);
  const reports = hookReports(hooks, yes ? timeHooks(hooks, root, seams, seams?.run) : readTimings(seams));
  for (const l of hookLines(reports)) c.io.out(`${l.state === 'warn' ? 'warn ' : ''}${l.text}`);
}

/** The level the file records, or null when it records none. */
function levelOf(cwd: string, file: string): Level | null {
  const p = join(cwd, file);
  if (!existsSync(p)) return null;
  try {
    return readOrchestration(parsePolicy(readFileSync(p, 'utf8'), file).frontMatter).level;
  } catch {
    return null;
  }
}

const RUN: Record<StepId, ((c: Ctx) => Promise<Outcome>) | undefined> = {
  look, rules, level, roles, plan, value: valueStep, workers: workersStep, factory: factoryStep, costs: costsStep, page, next,
};

/** Steps the first run choice leaves out. The workers and the factory record are for the workers, which only orchestration starts. */
const LEFT_OUT_OF_PLAN: StepId[] = ['workers', 'factory'];
const LEFT_OUT_OF_RULES: StepId[] = ['plan', 'value', 'workers', 'factory', 'costs', 'page'];

/** Steps with no question of their own: they read or print, so there is nothing to skip. */
const ALWAYS: StepId[] = ['look', 'next'];

/** The front matter of the policy file, or null when it is missing or does not load. */
function frontOf(cwd: string, file: string): Record<string, unknown> | null {
  const p = join(cwd, file);
  if (!existsSync(p)) return null;
  try {
    return parsePolicy(readFileSync(p, 'utf8'), file).frontMatter;
  } catch {
    return null;
  }
}

/** Whether the repo already shows the step done, for a repo set up by hand. Doctor reads it when the setup never ran. */
export function detectDone(cwd: string, id: StepId, file = POLICY_FILE): boolean {
  switch (id) {
    case 'rules':
      return existsSync(join(cwd, file));
    case 'level':
      return levelOf(cwd, file) !== null;
    case 'roles': {
      const p = join(cwd, file);
      return existsSync(p) && (readRoles(parsePolicy(readFileSync(p, 'utf8'), file).frontMatter)?.team_owners.length ?? 0) > 0;
    }
    case 'plan':
      return readPlan(planRoot(cwd)).length > 0;
    case 'value':
      return Object.keys(readValue(planRoot(cwd), VALUE_PATH).value.outcomes).length > 0;
    case 'workers': {
      const fm = frontOf(cwd, file);
      return fm !== null && fm.work !== undefined && typeof fm.models === 'object' && fm.models !== null && (fm.models as Record<string, unknown>).context !== undefined;
    }
    case 'factory': {
      const fm = frontOf(cwd, file);
      return fm !== null && fm.factory !== undefined && existsSync(join(planRoot(cwd), MEASURES_PATH));
    }
    case 'costs':
      return existsSync(join(planRoot(cwd), COSTS_PATH));
    case 'page':
      return existsSync(join(planRoot(cwd), PAGE_PATH));
    default:
      return false;
  }
}

/**
 * Before the first question of a first run: the offer to see a complete example (wp-201 43.15). Never asked without a
 * terminal or in CI, and the default is no with --yes. A quit here stops the setup like any other question.
 */
async function offerExample(opts: SetupOptions): Promise<void> {
  if (!canOpen(opts.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY), opts.env ?? process.env)) {
    opts.io.out(`To see an example of a complete setup: policyascode example (${EXAMPLE_IS}).`);
    return;
  }
  if (!(await opts.prompter.confirm('example.open', `Open an example of a complete setup first? It is ${EXAMPLE_IS}`, !opts.nonInteractive))) return;
  try {
    const path = writeExample(opts.cwd);
    opts.io.out(`Wrote ${path}`);
    (opts.open ?? openFile)(path);
  } catch (e) {
    opts.io.out(`The example could not be written: ${(e as Error).message}`);
  }
}

/** What costs money and what does not, said before the first question (wp-201 44.41). */
export const COST_LINES: readonly string[] = [
  'Free: policyascode, POLICY.md, the hooks and the plan page. Open source, no account.',
  'Needs a PromptReports plan: asking a named person through PromptCompute, and the hosted dashboard.',
  'Needs your own plan or model key: your coding agent. Factory Droid on its Free plan runs on your own model key.',
];

/** Why this folder is a doubtful place to set up, or undefined. */
export function doubtfulFolder(cwd: string, home: string = homedir()): string | undefined {
  const same = (a: string, b: string) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());
  if (same(resolve(cwd), resolve(home))) return 'This is your home folder: the files would apply to every agent session started in it or below it.';
  if (!gitRoot(cwd)) return 'This folder is not in a git repository, so the files are not versioned or shared with anyone.';
  return undefined;
}

/** The guided setup. Each step is skippable and can run again, shows what it will write before it writes, and writes its own part only. */
export async function runSetup(opts: SetupOptions): Promise<number> {
  const cwd = resolve(opts.cwd);
  const file = opts.file ?? POLICY_FILE;
  const github = opts.github ?? realGithub;
  if (opts.step !== undefined && !isStepId(opts.step)) {
    opts.io.err(`error: "${opts.step}" is not a step. Steps: ${STEPS.map((s) => s.id).join(', ')}`);
    return 1;
  }
  const state: SetupState = readState(cwd);
  // --yes, an answers file, an assistant or no terminal: nobody is there to say yes, so no build runs and nothing is started
  const attended = !opts.nonInteractive && !opts.assistant && (opts.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const total = STEPS.length;
  const { screen } = opts.io;
  if (!screen) opts.io.out(`policyascode ${VERSION}  guided setup. Each step shows what it will write first. Quit with q; run it again to pick up where it stopped.`);
  const mark = (s: StepInfo, outcome: Outcome) => {
    state[s.id] = outcome;
    writeState(cwd, state);
  };
  if (screen) screen.print(['{b|policyascode setup}   {d|each step shows what it writes first}', '', ...COST_LINES.map((l) => `  {d|${esc(l)}}`), ''].join('\n'));
  else for (const l of COST_LINES) opts.io.out(l);
  opts.io.out('Setup writes in this folder. The one exception is ~/.policyascode/hook-times.json (your user account), only if you say yes to timing your hooks.');
  try {
    const doubt = doubtfulFolder(cwd, opts.places?.home);
    if (doubt) {
      opts.io.out(`warning: ${doubt}`);
      if (!(await opts.prompter.confirm('setup.here', `Set up here anyway, in ${cwd}?`, false))) {
        opts.io.out('Nothing was written. Run policyascode setup inside your repository, or answer setup.here: true in an answers file.');
        return opts.nonInteractive && !opts.assistant ? 1 : 0;
      }
    }
    // workers in this folder now need a yes typed at a terminal (work/consent.ts)
    if (opts.nonInteractive || opts.assistant) markUnattended(cwd);
    if (opts.step === undefined && Object.keys(state).length === 0) await offerExample(opts);
    for (const s of STEPS) {
      if (opts.step !== undefined && opts.step !== s.id) continue;
      const label = `[${s.n}/${total}] ${s.label.padEnd(14)}`;
      // at a terminal the steps that are behind are in the head of the next one
      const line = (text: string) => { if (!screen) opts.io.out(`${label} ${text}`); };
      const io = indent(opts.io, screen ? '  ' : ' '.repeat(label.length + 1), opts.assistant ?? false);
      const forced = opts.step === s.id;
      if (!forced && state[s.id] === 'done') {
        line('done');
        continue;
      }
      // the first run choice leaves steps out: rules only has no plan, no value, no costs and no page, and rules and plan has no workers
      const chosen = levelOf(cwd, file);
      const left = chosen === 'rules' ? LEFT_OUT_OF_RULES : chosen === 'plan' ? LEFT_OUT_OF_PLAN : [];
      if (!forced && left.includes(s.id)) {
        line(`not in your choice (${chosen === 'rules' ? 'rules only' : 'rules and plan'}), skipped`);
        mark(s, 'skipped');
        continue;
      }
      if (!s.available) {
        line(`${NOT_AVAILABLE}, skipped`);
        mark(s, 'skipped');
        continue;
      }
      line(s.does);
      if (screen) {
        const at = (x: StepInfo) => (x.id === s.id ? 'now' as const : x.n < s.n || state[x.id] === 'done' ? (state[x.id] === 'done' ? 'done' as const : 'skipped' as const) : 'later' as const);
        screen.print(`\n${setupHead(s.n, total, STEPS.map((x) => ({ label: x.label, state: at(x) })))}\n\n  ${esc(s.does)}`);
      }
      if (!ALWAYS.includes(s.id) && !(await opts.prompter.confirm(`${s.id}.run`, 'Run this step?', true))) {
        io.out('Skipped. Run policyascode setup --step ' + s.id + ' to do it later.');
        mark(s, 'skipped');
        continue;
      }
      const outcome = await RUN[s.id]!({ opts, cwd, io, github, file, forced, attended });
      mark(s, outcome);
    }
  } catch (e) {
    if (e instanceof SetupStopped) {
      writeState(cwd, state);
      opts.io.out(opts.assistant ? 'Waiting for the person.' : 'Stopped. Run policyascode setup to pick up where it stopped.');
      return 0;
    }
    throw e;
  } finally {
    opts.prompter.close?.();
  }
  if (opts.step === undefined && !opts.assistant && screen) {
    const named = (want: Outcome) => STEPS.filter((s) => state[s.id] === want);
    screen.print(`\n${setupDone(named('done').map((s) => s.label), named('skipped').map((s) => ({ id: s.id, label: s.label })))}`);
  } else if (opts.step === undefined && !opts.assistant) opts.io.out('Setup finished. Run policyascode doctor to see what each panel of the master plan still needs.');
  return 0;
}
