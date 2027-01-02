#!/usr/bin/env node
import { slowStartLine } from './hook/slow-start.js';
import { defaultConfirm } from './commands/confirm.js';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildCommand } from './commands/build.js';
import { diffCommand } from './commands/diff.js';
import { initCommand } from './commands/init.js';
import type { PullRequestOpener, RolesGithub } from './roles/github.js';
import type { UpdateOptions } from './commands/update.js';
import type { SetupCommandOptions } from './commands/setup.js';
import type { ExampleOptions } from './commands/example.js';
import { consoleIo, type Io } from './commands/shared.js';
import { terminalIo } from './ui/lines.js';
import { unknownCommand, welcome } from './ui/screens.js';
import { DOCS_LINE } from './targets/common.js';
import { testCommand } from './commands/test.js';
import { validateCommand } from './commands/validate.js';
import { setupPending } from './setup/state.js';
import { CONNECTED_MCP_NEEDS_ACCOUNT, PREVIEW_NEEDS_ACCOUNT } from './paid.js';

import { VERSION } from './version.js';

export { VERSION };

export const HELP = `policyascode ${VERSION}: one POLICY.md for every AI agent

Usage:
  npx policyascode [command] [options]
  npx @policyascode/cli [command] [options]   (if the short name is not available)

Commands:
  init        Write a starter POLICY.md that keeps the prose of CLAUDE.md, AGENTS.md
              and similar files, targets the AI tools found in the repo and on this
              machine, and turns Claude Code deny and ask entries in the shared
              .claude/settings.json into rules where they map exactly. Never overwrites
              an existing POLICY.md. (default)
              --from-org writes it from your organization's current PromptCompute
              policy instead, with PROMPTCOMPUTE_API_KEY or --key.
  scan        Find what is on this machine and build the list a new user needs: the AI
              tools, MCP servers, repos, logins, environment variable names (never
              values) and the services they reach. Prints the gaps, suggests rules with
              tests for each risky action found, and lists the steps to start with the
              PromptReports family. Read only; --write adds the rules to POLICY.md after
              checking they pass. --json prints the whole inventory.
  build       Validate, merge and write each target's files, then print which rules
              each target enforces and which it can only pass on as advice.
              --managed writes the device-management form instead.
  test        Run every tests block against the merged policy. Exits 1 on a miss.
  diff        Show what build would change, without writing anything.
  watch       Build, then build again each time POLICY.md, policy.config.ts or a file
              in the extends chain changes. Offline. Ctrl+C stops it.
  update      Upgrade the copy of policyascode this repo depends on. Prints the changelog,
              checks the package's npm provenance and its release tag, runs npm install
              --save-dev policyascode@<version> after a yes (or --yes), then runs test and
              doctor and puts the old version back if either fails. A new version never
              changes the hook, the tuner mode, a role or a limit. npx and global installs
              get the command to run instead.
  update --check
              Look up the latest published version on npm, and print the installed and the
              latest version, the changelog entries between them, what the release changes in the
              master plan page (new panels, renamed panels, fixes), and what is built and what
              is coming at the latest. Installs nothing. Makes one network call, to the npm
              registry, only when you run it.
  update --bot
              Write a Dependabot or Renovate configuration that opens a pull request for each
              release of policyascode, with the changelog in it. A second run changes nothing.
  migrate     Bring each versioned section of POLICY.md (roles, gtm, models) that is behind up to the
              version this package reads, and carries openspec/master-plan.layout.json forward: panels an
              update added go at the end, marked New (hidden unless --new-panels visible), a renamed
              panel keeps its place, and the arrangement you made is never moved. Shows the diff,
              writes after a yes (or --yes), and git undoes it.
  setup       The guided setup, eleven steps (look, rules, level, roles, plan, value, workers, factory
              record, costs, page, next). The level step is the first run choice: rules only, rules and
              plan, or rules, plan and orchestration (this machine or this GitHub organization), written
              to the orchestration section of POLICY.md. Run with no command in a repo with no POLICY.md, in a terminal. Each
              step shows what it will write first, can be skipped and run again, and writes only its
              own part. It remembers where it stopped in .policyascode/setup.json. --step <name> runs
              one step. --yes takes every default and --answers <file> (JSON, keys such as
              rules.write) gives the rest, with no terminal. Offline: it sends nothing. The build of the
              agent files, the one word floor probe and the start of workers happen only after a person
              at a terminal says yes; with --yes, --answers, --assistant or no terminal, setup prints
              those commands for you to run, and workers start in that repository only after a
              person says yes at a terminal. The plan
              step asks which sources may be read, six interview questions and whether your assistant
              may draft. --assistant lets your coding assistant walk the setup in chat, one question
              at a time (--answer <key>=<value>); --prompt prints the text to paste into it.
  example     Write an example of a complete setup, one page you can open from disk, and open it.
              It is a mockup with made up data: parts are marked planned, not released or account
              only, and it is not what this version builds from your repo. It goes to a new folder
              under the system temp folder; --out <file> sets the place, and a file that is not the
              example is never replaced. --no-open only writes it, and it is never opened without a
              terminal or in CI. No network, no account.
  sources     What the plan is built from. Lists folders, files, repos, websites, designs, strategy
              notes, data exports, session logs and connectors by name only, all off. Turn on what
              may be used, add what was not found and remove what you do not want. Writes
              openspec/sources.json, which holds no credential. Never lists .env files, keys,
              password stores or ignored files. sources list, add <what>, on <n>, off <n>,
              remove <n>. sources build reads what is on and writes proposals, each naming its source.
              sources interview asks six questions; sources draft asks your own assistant for a draft
              you keep part by part. sources read opens only what is on: files, repos through gh, the pages of a
              website you named (robots.txt obeyed, at most 50), exports and connectors. --answers <file> (JSON, sources.on, add, off, remove) asks nothing.
  service     The background service, off until a person turns it on at a terminal: service on
              registers a tick every 5 minutes (--interval <n>) with Task Scheduler, launchd or systemd,
              which measures load and sessions, rebuilds .policyascode/live/master-plan.html and runs
              the tuner once a day. --start-workers also lets it start workers in this repository.
              service off stops it and removes the entry. service status says what runs.
  doctor      Say what is out of step: the version pin, a section that is behind, the hook entry. It
              also lists each setup step as done, skipped or not started, and each panel of the master
              plan page as full or empty with the command that fills it.
              Changes nothing.
  say "<sentence>"
              Draft a rule and tests from one sentence with your own model key
              (ANTHROPIC_API_KEY or OPENAI_API_KEY). Sends the sentence and the rule
              field definitions to that provider, nothing else. Checks the draft
              before printing it; --write adds it to POLICY.md.
  learn       Read local Claude Code and Codex session logs for this repo and suggest
              rules, with tests, from what agents did and what was stopped or turned
              down. Nothing leaves the machine. Prints only; --write adds them.
  coverage    Read local Claude Code and Codex session logs for this repo and report which
              actions a rule decided, which only advice covers, and which no rule decided.
              Counts and names only. Nothing leaves the machine.
  roles       Show the six roles of a factory and the team owner: who holds each, the least GitHub
              permission each needs, and the gaps (a holder who lost repo access, a role with no
              holder, one holder where two are advised, a member with no role). roles assign,
              unassign and handoff <from> <to> [role] check the person's permission with GitHub, refuse
              one who lacks it, and open a pull request on POLICY.md (--no-pr writes the files here).
              roles protect writes the CODEOWNERS entry and prints a branch ruleset. Roles are held
              by GitHub logins; --json prints the report.
  brief       Print what a session is told about its work: the task (--task <ref>), its
              place and blockers, value, rules, lessons, model routing and budget.
              Droid gets it through its hooks.
  next        Read the plan in openspec/changes/<change>/tasks.md and say what is done and what to
              do first to clear the open list fastest: the tasks only a person can do that free the
              most others, the biggest sittings, and the ready agent tasks. Counts only dependencies
              written in the task text (after 2.1, waits on wp-1 2.4, Unlocks 3.10). Reads files and
              runs git log here; sends nothing. --write saves openspec/NEXT.md and openspec/next.json
              for an AI coding assistant to read. --owner or --agent shows one side, --top <n> sets
              how many, --json prints it all.
  plan share [--include costs,files,approvals,private] [--out <file>]
              Write openspec/master-plan.shared.html to send to someone: the tasks and changes,
              with vendor costs, source files, approval records and anything marked (private)
              left out unless you include them. The copy says what was left out. Sends nothing.
  plan verify <file>
              Check that a master plan file is intact: its content hash matches and the page is
              what its data block draws. Exits 1 on a hand edited file.
  plan restore <file> <folder>
              Rebuild the source files (openspec/ and POLICY.md) from the data block of a file
              that verifies, into <folder>. Refuses a file that fails, and never overwrites a
              file that holds other content.
  plan layout [list|add|remove|move|hide|show|seen|set] [panel]
              Change openspec/master-plan.layout.json: list the panels, add a built in one or your
              own (--source plan:<field> or measure:<name>, --as table|tile|chart), remove, move
              (--to <n>), hide, show, clear the New mark (seen), or set options (--set name=value, --title, --place,
              --section). It prints the diff of the file before it writes; --dry-run writes
              nothing. --serve starts a page on 127.0.0.1 to drag panels and save, --port picks
              the port. The summary panel, with the freshness line, cannot be hidden.
  plan page   Write master-plan.html from openspec/changes/*/tasks.md: what is done and open, the
              tasks ready to start, the pace and a timeline from git history, and the factory
              record if openspec/factory has one. Offline, no account, no network. A second run on
              the same inputs changes nothing. --out <file> sets where it is written. --from <file> draws
              a file again with the installed renderer from the data and layout inside it, with no
              repo needed. --claims adds a snapshot of the claims at build time (who is working on
              what, read from this machine with no network) to the "Being worked on now" panel.
  work sessions
              The assistant sessions, subagents and workers running on this machine, whoever started
              them, with CPU, memory, age and pause order, against what the machine has, and what each
              tool call hook costs. Reads this machine only. --json prints it all for a dashboard.
  work startup
              What a session of this repo loads before its task, from this machine's Claude Code logs:
              instruction files, the memory index, skills, tool servers and start hooks, as sizes
              only, with what to trim and about how much each saves. Changes nothing. --json prints it.
  work warp send --task <ref> --factory <uid>
              Give one plan task to your Warp factory. Shows the text that would leave this machine;
              --go sends it with your own WARP_API_KEY, which is never stored. The run is charged to
              your Warp account. Not yet run against a live Warp account.
  work warp sync
              Read the runs Warp has, and write each finished one to the factory record with its
              pull request and its cost in dollars. A run with an open pull request is read again.
  work handoffs on|off|status
              Let a PromptReports workflow hand tasks to Claude Code on this machine, for this clone. Off
              until a person says yes at a terminal. off stops it; status says how it stands.
  work handoffs take
              Say what taking a task would do. --go claims at most one task for this repo and runs it in
              its own worktree, within this machine's limits. It opens a pull request, reports the
              result to the workflow and stops. Not yet run against the live service.
  work record The factory record: worker runs, and apart from them the assistant sessions recorded here.
  work record on|off|status|import
              Record your own Claude Code and Factory Droid sessions and their subagents in
              openspec/factory/runs.jsonl. Off until you turn it on; kept on this machine; no message
              text. on adds hooks to your user settings, off takes them out, import reads past logs.
  work claims Who is working on what: the live session claims of this repo and the other repos of
              the workspace (sibling folders with a .git, or the repos named in
              ~/.policyascode/workspace.json). Reads this machine only. --json prints them.
  plan ids    Put an id marker (<!-- id: t-1a2b3c -->) at the end of every task line that has none, so a task keeps its identity when it is renumbered or moved. Shows the count; --write changes the files.
  plan merge <ours> <theirs> --base <base>
              The three way merge of two copies of a plan by task (folders holding openspec/changes, or
              single tasks.md files). Two edits to different tasks never conflict; two edits to one task print a
              conflict card with the base and both versions, and nothing is written. --write writes the merged
              files into <ours>. --json prints the result. Reads files only.
  plan build  Write the plan from what you have, as proposals for a person to review: open issues and
              pull requests (gh, only for the repos you name with --repos owner/name,... or --org <org>,
              or the origin of this clone with --github), the README and docs, decision records,
              changes under openspec with no tasks, and each telemetry source you turned on in the
              factory section of POLICY.md (ci, deploys, errors, costs, sessions, repoops). Every
              line names its source. Proposals go to openspec/changes/proposed-plan/tasks.md behind
              a marker, so no command counts them until you delete the first line. A line the plan
              already has is not proposed again, and no existing line is touched. Figures from the
              telemetry go to openspec/factory/intake.json and show on the plan page with their source.
              A source that is not listed in the section is never read, and no network call is made
              without --repos, --org or --github, or a source that needs one.
  plan value  Write proposals into openspec/value.json for each outcome an open task names and the
              file does not weigh. It never changes a weight, a launch flag or a date.
  sandbox     Print the Claude Code sandbox settings a policy gives (denied paths and hosts for
              shell commands), and which rules stay with the hook. --write saves them to
              .claude/sandbox.settings.json.
  conformance Run the shared checks every compiler target must pass, on the built-in
              targets and on the policyascode-target-<name> packages --target names.
  validate    Check POLICY.md. Problems print as file:line:column code message.
              --for-push checks it the way PromptCompute will when you push it.
  mcp         Run a local MCP server on stdio with the policy_explain tool and the
              policy://current resource. Read only. --connect answers from the live
              org policy in PromptReports (PROMPTREPORTS_TOKEN or --key), and from
              POLICY.md when PromptReports cannot answer.
  connect     Connect this repo to your organization in PromptCompute. With no key set,
              you sign in through the browser and pick the organization; else it uses
              PROMPTCOMPUTE_API_KEY or --key. Says what it will send first, checks the key
              with one GET /v1/me, and writes .policyascode/connection.json with the org id
              and never a key. Then a require_approval rule files its request in
              PromptCompute, through "promptcompute hook claude-code", and waits.
  hook claude-code|codex|cursor|droid|warp
              The hook for that tool: reads one tool call as JSON on stdin and prints
              deny or ask (Codex and Factory Droid: deny only) when a POLICY.md rule
              says so. For Droid a deny also exits 2. build installs it.
  preview     Replay 30 days of your organization's decisions against POLICY.md.
              Needs PromptReports; prints how to get it and exits 1.

The policy can also be written as code in policy.config.ts (or .mts, .js, .mjs) with
definePolicy from @policyascode/cli. That file is code: loading it runs it with your
permissions. The CLI loads it only when --file names it, or when there is no POLICY.md
and no --file. A POLICY.md that build generated from it is read as Markdown and the config
is not run; to rebuild that POLICY.md, run build --file policy.config.ts. In CI, pass
--file POLICY.md (or --no-config) so a config in a pull request never runs.

Options:
  --cwd <dir>        Run in this folder instead of the current one
  --file <path>      Policy file to read (default: POLICY.md, else policy.config.ts)
  --no-config        Never load policy.config.*: read POLICY.md, or fail when there is none
  --target <names>   build, diff, watch or conformance only these targets, comma separated:
                     claude-code, codex, cursor, copilot, json, droid,
                     warp (the rule check for a Warp factory), ofs (an Open Factory
                     Spec definition). Neither has been run in Warp yet
  --exit-code        diff exits 1 when a file would change
  --strict           test exits 1 when a deny or approval rule is only advice on a tool applies_to names
  --no-target-packages
                     build, diff, watch: fail when a target is not built in, so no
                     policyascode-target package in node_modules runs (use it in CI)
  --for-push         validate: also fail on what PromptCompute refuses when you push the
                     policy, such as default: auto_approve over critical actions
  --env <word>       test, mcp and hook: the word a spec 0.2 policy reads as env, such as
                     production. A test case's own env wins
  --hook-command <c> build, diff, watch: the command the claude-code hook entry
                     runs. Prefix codex=, cursor=, droid= or warp= to set that target's
                     command instead; repeat the option for more than one.
  --hook-fail-open   build, diff, watch: write hook entries that let tool calls
                     through unchecked when the hook cannot run (no "onFailure":
                     "block" for claude-code, no "|| exit 2" for codex; cursor
                     entries always fail open)
  --cursor-hook      build, diff, watch: also install the experimental Cursor hooks
                     in .cursor/hooks.json (not yet run in Cursor itself)
  --report-refusals  build, diff, watch: also run the claude-code hook at the end of
                     each turn, to report to PromptCompute the calls its Read and
                     Edit deny entries refused (needs POLICYASCODE_REPORT_REFUSALS=1
                     and PROMPTCOMPUTE_API_KEY at run time). Later builds keep it
                     until --no-report-refusals. Costs one hook run per turn
  --managed          build: write the device-management form of the Claude Code and
                     Codex files (managed-settings.json, requirements.toml and macOS
                     profiles) to .policyascode/managed, instead of the repo files.
                     hook: the copy device management installed; a repo with no
                     POLICY.md gets no decision
  --out <dir>        build --managed: write here instead of .policyascode/managed
  --managed-dir <d>  build --managed: where policyascode is installed on macOS and
                     Linux (default /opt/policyascode)
  --managed-dir-windows <d>
                     build --managed: the same on Windows (default
                     C:\\Program Files\\policyascode)
  --managed-node <path>
                     build --managed: the absolute path of node on macOS and Linux
                     (default /usr/local/bin/node); the hook never looks node up
                     on PATH
  --managed-node-windows <path>
                     build --managed: the same on Windows (default
                     C:\\Program Files\\nodejs\\node.exe)
  --droid-managed-hooks-only
                     build --managed: Factory Droid runs only org hooks
  --droid-max-autonomy <level>
                     build --managed: Droid's maxAutonomyLevel (off, low, medium, high)
  --droid-mcp-allow <host>
                     build --managed: allow only these MCP hosts or commands in Droid
                     (repeatable)
  --repo-only        init, scan and setup: look only in the repo, not at the tools and settings
                     on this machine
  --include-personal init: also turn the deny and ask entries in your personal settings
                     (.claude/settings.local.json, ~/.claude/settings.json) into rules.
                     Entries that look like they hold a secret are always left out.
  --no-open          example: write the page and do not open it
  --out <file>       example: where to write the page
  --no-pr            roles: write the changed files here instead of opening a pull request
  --json             scan: print the inventory as JSON (format policyascode-scan/v1)
  --roots <dirs>     scan: look for repos here instead of the usual code folders
                     (comma separated, or repeat the option)
  --depth <n>        scan: how many folders deep to look for repos (default 3)
  --approver <a>     scan --write: the approver on each rule that asks (default role:approver)
  --verbose          init, build, test, diff, validate, coverage, doctor, next, plan page,
                     work record, work sessions: every line, where a terminal shows
                     a short screen. scan: list every repo and MCP server
  --security-md      scan: print a first draft of docs/SECURITY.md (what we protect, what
                     we accept, what we do not defend), names only. With --write it adds
                     the file only when none exists; POLICY.md is not touched
  --from-org         init: write POLICY.md from your organization's PromptCompute policy
  --connect          mcp: serve the live org policy from PromptReports (needs an account)
  --key <key>        init --from-org and connect: a PromptCompute API key (default: PROMPTCOMPUTE_API_KEY);
                     mcp --connect: a PromptReports token (default: PROMPTREPORTS_TOKEN).
                     Used for that run only, never stored. An environment variable keeps
                     it out of your shell history.
  --provider <name>  say: anthropic or openai (default: whichever key is set)
  --model <id>       say: the model to ask (default: POLICYASCODE_MODEL, else claude-opus-5-5
                     for Anthropic; OpenAI needs --model); work probe: the model to test the model flag with
  --since <date>     work record import: sessions active on or after this day (YYYY-MM-DD; default today)
  --until <date>     work record import: sessions started on or before this day (default now)
  --all-repos        work record on and import: every repo's sessions, not only this repo and its worktrees
  --user <name>      work record on and import: the user name to write (default: git user.name)
  --organization <n> work record on and import: the organization to write (default: the one the assistant logs)
  --compare <days>   work measures: pull requests merged and tasks closed in the last n days against the n before
  --days <n>         learn and coverage: read sessions from the last n days (default 14); work record, measures, outcomes and quality: runs from the last n days; work suggest: runs for the suggestions (default the factory window); work focus: tasks added in the last n days (default 30)
  --base <path>      plan merge: the last common copy of the plan
  --new-panels <s>   migrate: add the panels an update brought to the page layout as visible or hidden (default hidden)
  --write            learn, say and scan: add the rules to POLICY.md
  --droid-sessions   learn: also read Factory Droid's sessions for this repository
  --allow            learn: also suggest allow rules for commands a person approved 5 or more times
  --check            update: look up the latest version and print what changed; installs nothing
  --yes              update and migrate: go ahead without asking. setup: take every default
  --answers <file>   setup: a JSON file of answers by key, with no terminal (implies --yes)
  --step <name>      setup: run only this step, even when it is done
  --bot              update: write a Dependabot or Renovate configuration instead of updating
  --bot-kind <name>  update --bot: dependabot or renovate (default: the one the repo already uses)
  --module <path>    conformance: also check the target this module exports
  -q, --quiet        init and build print only errors
  -h, --help         Show this help
  -v, --version      Show the version

policyascode sends no telemetry. It makes a network call only when you ask for one:
say, to the model provider whose key you set; update, to the npm registry and GitHub; work warp, to Warp with your own key;
work handoffs take --go, to PromptCompute with your own key, once a person turned it on at a terminal;
init --from-org, to PromptCompute; and mcp --connect, to PromptReports. Only preview, init --from-org and
mcp --connect need a PromptReports account.
connect also calls PromptCompute, and in a repo it has connected the hook files the calls a
require_approval rule holds there. Both need a PromptCompute key.`;

/** A hook from a repository runs at that repository's root. Warp also names a project folder, for a hook that starts elsewhere. */
const warpProjectDir = (file: string): string | undefined => (existsSync(join(process.cwd(), file)) ? process.cwd() : process.env.WARP_PROJECT_DIR || process.env.CURSOR_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR);

const COMMANDS = ['init', 'scan', 'build', 'test', 'diff', 'watch', 'learn', 'coverage', 'sandbox', 'next', 'brief', 'plan', 'work', 'roles', 'setup', 'example', 'sources', 'service', 'update', 'migrate', 'doctor', 'say', 'conformance', 'validate', 'mcp', 'connect', 'hook', 'preview', 'help'];
/** Commands with a short screen at a terminal, where --verbose prints every line. */
const VERBOSE = ['init', 'scan', 'build', 'test', 'diff', 'validate', 'coverage', 'doctor', 'next', 'plan', 'work'];
const HOOKS = ['claude-code', 'codex', 'cursor', 'droid', 'warp'];

/** Seams a test hands in so no command calls GitHub. */
export interface MainDeps {
  /** Seams for doctor's hook report, so a test reads no real settings and runs no real hook. */
  hooks?: import('./commands/doctor.js').DoctorOptions['hooks'];
  /** Seams for update and migrate, so a test never reaches the network or starts npm. */
  update?: Pick<UpdateOptions, 'fetch' | 'registry' | 'run' | 'confirm' | 'installed' | 'installKind' | 'release'>;
  github?: RolesGithub;
  pulls?: PullRequestOpener;
  /** plan build: fetchers, environment and date a test passes in place of the real ones. */
  planBuild?: { fetchers: import('./plan/build/types.js').Fetchers; env?: Record<string, string | undefined>; today?: string };
  /** Setup: a prompter, the browser opener and whether stdin and stdout are a terminal, so a test needs no terminal. */
  setup?: Pick<SetupCommandOptions, 'prompter' | 'open' | 'tty' | 'env' | 'today' | 'machine' | 'fetchers' | 'work' | 'places' | 'reader' | 'scheduler'>;
  /** example: the browser opener, whether there is a terminal, and the environment. */
  example?: Pick<ExampleOptions, 'open' | 'tty' | 'env'>;
  /** sources: the user folder, the git reads and a prompter, so a test stays in its own folder. */
  sources?: Pick<import('./commands/sources.js').SourcesOptions, 'prompter' | 'places' | 'tty' | 'env' | 'reader'>;
  /** plan layout --serve: called with the running editor in place of waiting for Ctrl+C. */
  onServe?: (e: import('./plan/page/editor.js').Editor) => Promise<void>;
  /** The user folder, for a test: where the service settings and the terminal yes for workers are kept. */
  home?: string;
  /** Asks at a terminal whether workers may start. Left out, asked only when there is a terminal. */
  workersConfirm?: import('./commands/confirm.js').Confirm;
  /** service: the scheduler, the question and the tick, so a test registers nothing. */
  service?: Pick<import('./commands/service.js').ServiceOptions, 'scheduler' | 'confirm' | 'seams'>;
  /** The seconds this process has run, for the slow start note of the managed hook. */
  uptime?: () => number;
}

export async function main(argv: string[], io: Io = consoleIo, deps: MainDeps = {}): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        cwd: { type: 'string' },
        file: { type: 'string' },
        'no-config': { type: 'boolean' },
        'no-target-packages': { type: 'boolean' },
        'time-hooks': { type: 'boolean' },
        'for-push': { type: 'boolean' },
        env: { type: 'string' },
        target: { type: 'string', short: 't' },
        'exit-code': { type: 'boolean' },
        strict: { type: 'boolean' },
        allow: { type: 'boolean' },
        'droid-sessions': { type: 'boolean' },
        'hook-command': { type: 'string', multiple: true },
        'hook-fail-open': { type: 'boolean' },
        'cursor-hook': { type: 'boolean' },
        'report-refusals': { type: 'boolean' },
        'no-report-refusals': { type: 'boolean' },
        provider: { type: 'string' },
        model: { type: 'string' },
        write: { type: 'boolean' },
        base: { type: 'string' },
        'new-panels': { type: 'string' },
        module: { type: 'string' },
        'repo-only': { type: 'boolean' },
        'include-personal': { type: 'boolean' },
        managed: { type: 'boolean' },
        'no-open': { type: 'boolean' },
        out: { type: 'string' },
        include: { type: 'string' },
        from: { type: 'string' },
        serve: { type: 'boolean' },
        port: { type: 'string' },
        'dry-run': { type: 'boolean' },
        source: { type: 'string', multiple: true },
        as: { type: 'string' },
        to: { type: 'string' },
        set: { type: 'string', multiple: true },
        title: { type: 'string' },
        section: { type: 'string' },
        place: { type: 'string' },
        'managed-dir': { type: 'string' },
        'managed-dir-windows': { type: 'string' },
        'managed-node': { type: 'string' },
        'managed-node-windows': { type: 'string' },
        'droid-managed-hooks-only': { type: 'boolean' },
        'droid-max-autonomy': { type: 'string' },
        'droid-mcp-allow': { type: 'string', multiple: true },
        connect: { type: 'boolean' },
        'from-org': { type: 'boolean' },
        key: { type: 'string' },
        days: { type: 'string' },
        json: { type: 'boolean' },
        roots: { type: 'string', multiple: true },
        depth: { type: 'string' },
        approver: { type: 'string' },
        verbose: { type: 'boolean' },
        all: { type: 'boolean' },
        'security-md': { type: 'boolean' },
        owner: { type: 'boolean' },
        agent: { type: 'boolean' },
        top: { type: 'string' },
        workers: { type: 'string' },
        'start-workers': { type: 'boolean' },
        interval: { type: 'string' },
        repos: { type: 'string' },
        org: { type: 'string' },
        github: { type: 'boolean' },
        'repos-dir': { type: 'string' },
        cap: { type: 'string' },
        'budget-minutes': { type: 'string' },
        lease: { type: 'string' },
        'lease-remote': { type: 'string' },
        coordination: { type: 'string' },
        go: { type: 'boolean' },
        check: { type: 'boolean' },
        yes: { type: 'boolean' },
        answers: { type: 'string' },
        step: { type: 'string' },
        bot: { type: 'boolean' },
        'bot-kind': { type: 'string' },
        task: { type: 'string', multiple: true },
        factory: { type: 'string' },
        'no-github-checks': { type: 'boolean' },
        'no-pr': { type: 'boolean' },
        author: { type: 'string' },
        since: { type: 'string' },
        until: { type: 'string' },
        'all-repos': { type: 'boolean' },
        user: { type: 'string' },
        organization: { type: 'string' },
        compare: { type: 'string' },
        models: { type: 'string' },
        probe: { type: 'boolean' },
        assistant: { type: 'boolean' },
        answer: { type: 'string', multiple: true },
        prompt: { type: 'boolean' },
        lean: { type: 'boolean' },
        claims: { type: 'boolean' },
        'claude-command': { type: 'string' },
        'permission-mode': { type: 'string' },
        quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    io.err('Run "policyascode --help" to see the commands.');
    return 1;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.out(VERSION);
    return 0;
  }
  // With no command, an unconfigured repo (or a setup that stopped part way) gets the guided setup when someone is at a
  // terminal or asked for the no terminal form; every other case is init, as before.
  const interactive = deps.setup?.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const cwdForSetup = resolve(values.cwd ?? process.cwd());
  const wantsSetup =
    positionals.length === 0 && !values.file && !values['from-org'] && !values['include-personal'] && !values.quiet &&
    (interactive || values.yes || values.answers !== undefined || deps.setup?.prompter !== undefined) &&
    (!existsSync(resolve(cwdForSetup, 'POLICY.md')) || setupPending(cwdForSetup));
  const command = positionals[0] ?? (wantsSetup ? 'setup' : 'init');
  if (values.all && command !== 'help') {
    io.err('error: --all works with help');
    return 1;
  }
  if (values.help || command === 'help') {
    if (io.screen && !values.all) io.screen.print(welcome(VERSION));
    else io.out(HELP);
    return 0;
  }
  if (!COMMANDS.includes(command)) {
    if (io.screen) {
      io.screen.print(unknownCommand(command, COMMANDS));
      return 1;
    }
    io.err(`error: unknown command "${command}". Commands: ${COMMANDS.filter((c) => c !== 'help').join(', ')}`);
    return 1;
  }
  if (command === 'hook') {
    if (!positionals[1] || !HOOKS.includes(positionals[1]) || positionals.length > 2) {
      io.err(`error: name the hook to run: policyascode hook ${HOOKS.join('|')}`);
      return 1;
    }
  } else if (command !== 'say' && command !== 'roles' && !(command === 'work' && (positionals.length === 2 || (positionals.length === 3 && (positionals[1] === 'probe' || positionals[1] === 'context' || positionals[1] === 'warp' || positionals[1] === 'handoffs')) || (positionals[1] === 'record' && (positionals.length === 3 || (positionals.length === 4 && positionals[2] === 'hook'))))) && !(command === 'plan' && positionals.length <= 4) && command !== 'sources' && !(command === 'service' && positionals.length === 2) && positionals.length > 1) {
    io.err(`error: unexpected argument "${positionals[1]}"`);
    return 1;
  }
  const layoutFlags = [values.from, values.serve, values.port, values['dry-run'], values.source, values.as, values.to, values.set, values.title, values.section, values.place];
  if (layoutFlags.some((v) => v !== undefined && v !== false) && command !== 'plan') {
    io.err('error: --from, --serve, --port, --dry-run, --source, --as, --to, --set, --title, --section and --place work with plan');
    return 1;
  }
  if (values.from !== undefined && positionals[1] !== undefined && positionals[1] !== 'page') {
    io.err('error: --from works with plan page');
    return 1;
  }
  if (values.claims && !(command === 'plan' && (positionals[1] === undefined || positionals[1] === 'page'))) {
    io.err('error: --claims works with plan page');
    return 1;
  }
  if (values.include !== undefined && command !== 'plan') {
    io.err('error: --include works with plan share');
    return 1;
  }
  if (values['new-panels'] !== undefined && command !== 'migrate') {
    io.err('error: --new-panels works with migrate');
    return 1;
  }
  if (values['new-panels'] !== undefined && values['new-panels'] !== 'visible' && values['new-panels'] !== 'hidden') {
    io.err('error: --new-panels must be visible or hidden');
    return 1;
  }
  if (values.base !== undefined && !(command === 'plan' && positionals[1] === 'merge')) {
    io.err('error: --base works with plan merge');
    return 1;
  }
  if (values.check && command !== 'update') {
    io.err('error: --check works with update');
    return 1;
  }
  if (values.yes && command !== 'update' && command !== 'migrate' && command !== 'setup' && command !== 'sources') {
    io.err('error: --yes works with update and migrate, and with setup');
    return 1;
  }
  if ((values.bot || values['bot-kind'] !== undefined) && command !== 'update') {
    io.err('error: --bot and --bot-kind work with update');
    return 1;
  }
  if (values['bot-kind'] !== undefined && !values.bot) {
    io.err('error: --bot-kind works with --bot');
    return 1;
  }
  if ((values.provider !== undefined && command !== 'say') || (values.model !== undefined && command !== 'say' && command !== 'work')) {
    io.err('error: --provider works with say, and --model works with say and work probe');
    return 1;
  }
  if (values.write && command !== 'say' && command !== 'learn' && command !== 'scan' && command !== 'sandbox' && command !== 'next' && !(command === 'plan' && (positionals[1] === 'ids' || positionals[1] === 'merge'))) {
    io.err('error: --write works with learn, say, scan, sandbox, next, plan ids and plan merge');
    return 1;
  }
  if (values['droid-sessions'] && command !== 'learn') {
    io.err('error: --droid-sessions works with learn');
    return 1;
  }
  if (values.allow && command !== 'learn') {
    io.err('error: --allow works with learn');
    return 1;
  }
  if (values.strict && command !== 'test') {
    io.err('error: --strict works with test');
    return 1;
  }
  if ((values['hook-command'] !== undefined || values['hook-fail-open'] || values['cursor-hook']) && !['build', 'diff', 'watch'].includes(command)) {
    io.err('error: --hook-command, --hook-fail-open and --cursor-hook work with build, diff and watch');
    return 1;
  }
  if ((values['report-refusals'] || values['no-report-refusals']) && !['build', 'diff', 'watch'].includes(command)) {
    io.err('error: --report-refusals and --no-report-refusals work with build, diff and watch');
    return 1;
  }
  if (values['report-refusals'] && values['no-report-refusals']) {
    io.err('error: give --report-refusals or --no-report-refusals, not both');
    return 1;
  }
  if (values.managed && command !== 'build' && command !== 'hook') {
    io.err('error: --managed works with build and hook');
    return 1;
  }
  const managedOnly = [command === 'plan' || command === 'example' ? undefined : values.out, values['managed-dir'], values['managed-dir-windows'], values['managed-node'], values['managed-node-windows']];
  if (managedOnly.some((v) => v !== undefined) && !(command === 'build' && values.managed)) {
    io.err('error: --out, --managed-dir, --managed-dir-windows, --managed-node and --managed-node-windows work with build --managed (--out also with plan and example)');
    return 1;
  }
  if ((values['droid-managed-hooks-only'] || values['droid-max-autonomy'] !== undefined || values['droid-mcp-allow'] !== undefined) && !(command === 'build' && values.managed)) {
    io.err('error: --droid-managed-hooks-only, --droid-max-autonomy and --droid-mcp-allow work with build --managed');
    return 1;
  }
  if (values.managed && command === 'build' && (values.target || values['hook-command'] !== undefined || values['hook-fail-open'] || values['cursor-hook'])) {
    io.err('error: build --managed writes the Claude Code and Codex managed files only; --target, --hook-command, --hook-fail-open and --cursor-hook do not apply');
    return 1;
  }
  if ((values.answers !== undefined && command !== 'setup' && command !== 'sources') || (values.step !== undefined && command !== 'setup')) {
    io.err('error: --answers works with setup and sources, and --step with setup');
    return 1;
  }
  if (values['no-open'] && command !== 'example') {
    io.err('error: --no-open works with example');
    return 1;
  }
  if ((values.assistant || values.prompt || values.answer !== undefined) && command !== 'setup') {
    io.err('error: --assistant, --answer and --prompt work with setup');
    return 1;
  }
  if ((values['start-workers'] || values.interval !== undefined) && command !== 'service') {
    io.err('error: --start-workers and --interval work with service');
    return 1;
  }
  if (values['time-hooks'] && command !== 'doctor') {
    io.err('error: --time-hooks works with doctor');
    return 1;
  }
  if (values['repo-only'] && command !== 'init' && command !== 'scan' && command !== 'setup') {
    io.err('error: --repo-only works with init, scan and setup');
    return 1;
  }
  if (values['include-personal'] && (command !== 'init' || values['from-org'])) {
    io.err('error: --include-personal works with init, without --from-org');
    return 1;
  }
  if ((values.json || values.roots !== undefined || values.depth !== undefined || values.approver !== undefined) && command !== 'scan' && !((command === 'coverage' || command === 'sandbox' || command === 'next' || command === 'work' || command === 'roles' || (command === 'plan' && (positionals[1] === 'layout' || positionals[1] === 'merge'))) && values.json && values.roots === undefined && values.depth === undefined && values.approver === undefined && !values.verbose)) {
    io.err(`error: --roots, --depth and --approver work with scan, and --json with scan, coverage, sandbox, next, work, roles, plan layout and plan merge`);
    return 1;
  }
  if (values.verbose && !VERBOSE.includes(command)) {
    io.err(`error: --verbose works with ${VERBOSE.join(', ')}`);
    return 1;
  }
  if (values['security-md'] && command !== 'scan') {
    io.err('error: --security-md works with scan');
    return 1;
  }
  if (values['security-md'] && (values.json || values.approver !== undefined)) {
    io.err('error: --security-md prints a draft of docs/SECURITY.md; --json and --approver are for the inventory and the rules');
    return 1;
  }
  if (values.depth !== undefined && !/^[0-9]+$/.test(values.depth)) {
    io.err('error: --depth takes a whole number, such as 3');
    return 1;
  }
  if (values.connect && command !== 'mcp') {
    io.err('error: --connect works with mcp');
    return 1;
  }
  if (values['from-org'] && command !== 'init') {
    io.err('error: --from-org works with init');
    return 1;
  }
  if (values['from-org'] && values['repo-only']) {
    io.err('error: --from-org and --repo-only do not go together: --from-org reads no repo files');
    return 1;
  }
  if (values.key !== undefined && !(command === 'init' && values['from-org']) && !(command === 'mcp' && values.connect) && command !== 'connect') {
    io.err('error: --key works with init --from-org and mcp --connect, and with connect');
    return 1;
  }
  const planBuild = command === 'plan' && positionals[1] === 'build';
  if ((values.org !== undefined || values.github) && !planBuild) {
    io.err('error: --org and --github work with plan build');
    return 1;
  }
  if (values.factory !== undefined && !(command === 'work' && positionals[1] === 'warp')) {
    io.err('error: --factory works with work warp send');
    return 1;
  }
  if ((values.workers !== undefined || (values.repos !== undefined && !planBuild) || values['repos-dir'] !== undefined || values.cap !== undefined || values['budget-minutes'] !== undefined || values.lease !== undefined || values['lease-remote'] !== undefined || values.coordination !== undefined || values.go || (values.task !== undefined && command !== 'brief') || values['no-github-checks'] || values['claude-command'] !== undefined || values['permission-mode'] !== undefined || values.author !== undefined || values.models !== undefined || values.probe || values.lean) && command !== 'work') {
    io.err('error: --workers, --repos, --repos-dir, --cap, --budget-minutes, --lease, --lease-remote, --coordination, --go, --task, --no-github-checks, --claude-command, --permission-mode, --author, --models, --probe and --lean work with work');
    return 1;
  }
  if ((values.owner || values.agent || values.top !== undefined) && command !== 'next') {
    io.err('error: --owner, --agent and --top work with next');
    return 1;
  }
  if (values.owner && values.agent) {
    io.err('error: choose --owner or --agent, not both');
    return 1;
  }
  const recordAction = command === 'work' && positionals[1] === 'record' ? positionals[2] : undefined;
  if ((values.since !== undefined || values.until !== undefined || values['all-repos'] || values.user !== undefined || values.organization !== undefined) && recordAction !== 'on' && recordAction !== 'import') {
    io.err('error: --since, --until, --all-repos, --user and --organization work with work record on and work record import');
    return 1;
  }
  if (values.compare !== undefined && !(command === 'work' && positionals[1] === 'measures')) {
    io.err('error: --compare works with work measures');
    return 1;
  }
  if (values.days !== undefined && command !== 'learn' && command !== 'coverage' && command !== 'work') {
    io.err('error: --days works with learn, coverage and work');
    return 1;
  }
  if (values.module !== undefined && command !== 'conformance') {
    io.err('error: --module works with conformance');
    return 1;
  }
  if (values['no-target-packages'] && !['build', 'diff', 'watch'].includes(command)) {
    io.err('error: --no-target-packages works with build, diff and watch');
    return 1;
  }
  if (values['for-push'] && command !== 'validate') {
    io.err('error: --for-push works with validate');
    return 1;
  }
  if (values.env !== undefined && !['test', 'mcp', 'hook'].includes(command)) {
    io.err('error: --env works with test, mcp and hook');
    return 1;
  }
  if (values['no-config'] && !['build', 'test', 'diff', 'validate', 'watch', 'learn', 'say'].includes(command)) {
    io.err('error: --no-config works with build, test, diff, validate, watch, learn and say');
    return 1;
  }
  if (values.target && !['build', 'diff', 'watch', 'conformance'].includes(command)) {
    io.err('error: --target works with build, diff, watch and conformance');
    return 1;
  }
  // --hook-command <c> sets the claude-code command; codex=<c>, cursor=<c>, droid=<c> and warp=<c> set theirs.
  let hookCommand: string | undefined;
  const hookCommands: { codex?: string; cursor?: string; droid?: string; warp?: string } = {};
  for (const v of values['hook-command'] ?? []) {
    const m = /^(codex|cursor|droid|warp)=([\s\S]*)$/.exec(v);
    if (m) hookCommands[m[1] as 'codex' | 'cursor' | 'droid' | 'warp'] = m[2]!;
    else hookCommand = v.replace(/^claude-code=/, '');
  }
  const opts = {
    cwd: resolve(values.cwd ?? process.cwd()),
    ...(values.file ? { file: values.file } : {}),
    ...(values['no-config'] ? { noConfig: true } : {}),
    ...(values['no-target-packages'] ? { noTargetPackages: true } : {}),
    ...(values['for-push'] ? { forPush: true } : {}),
    ...(values.strict ? { strict: true } : {}),
    ...(values.env ? { envWord: values.env } : {}),
    ...(values.target ? { target: values.target } : {}),
    ...(hookCommand !== undefined ? { hookCommand } : {}),
    ...(Object.keys(hookCommands).length ? { hookCommands } : {}),
    ...(values['hook-fail-open'] ? { hookFailOpen: true } : {}),
    ...(values['cursor-hook'] ? { cursorHook: true } : {}),
    ...(values['report-refusals'] ? { reportRefusals: true } : values['no-report-refusals'] ? { reportRefusals: false } : {}),
    exitCode: Boolean(values['exit-code']),
    // --verbose prints every line in place of the screen
    io: values.quiet && (command === 'init' || command === 'build') ? { out: () => {}, err: io.err } : values.verbose ? { out: io.out, err: io.err } : io,
  };
  // The one line about a newer version, on the next command, only where a person turned the daily check on. It goes to
  // stderr, so no output another program reads changes. Hooks, the MCP server and the service's own tick are left alone.
  if (command !== 'hook' && command !== 'mcp' && command !== 'service' && command !== 'doctor' && command !== 'update') {
    const { refreshNotice, noticeLine } = await import('./update/notice.js');
    await refreshNotice({ installed: deps.update?.installed ?? VERSION, home: deps.home, ...(deps.update?.fetch ? { fetch: deps.update.fetch } : {}), ...(deps.update?.registry ? { registry: deps.update.registry } : {}) });
    const newer = noticeLine(deps.update?.installed ?? VERSION, deps.home);
    if (newer) io.err(newer);
  }
  switch (command) {
    case 'init':
    case 'build': {
      if (command === 'init' && values['from-org']) {
        const { initFromOrgCommand } = await import('./commands/init-org.js');
        const code = await initFromOrgCommand({ ...opts, ...(values.key !== undefined ? { key: values.key } : {}) });
        if (code === 0) opts.io.out(DOCS_LINE);
        return code;
      }
      if (command === 'build' && values.managed) {
        const { buildManagedCommand } = await import('./commands/managed.js');
        return buildManagedCommand({
          ...opts,
          ...(values.out !== undefined ? { out: values.out } : {}),
          ...(values['managed-dir'] !== undefined ? { managedDir: values['managed-dir'] } : {}),
          ...(values['managed-dir-windows'] !== undefined ? { managedDirWindows: values['managed-dir-windows'] } : {}),
          ...(values['managed-node'] !== undefined ? { managedNode: values['managed-node'] } : {}),
          ...(values['managed-node-windows'] !== undefined ? { managedNodeWindows: values['managed-node-windows'] } : {}),
          ...(values['droid-managed-hooks-only'] ? { droidManagedHooksOnly: true } : {}),
          ...(values['droid-max-autonomy'] !== undefined ? { droidMaxAutonomy: values['droid-max-autonomy'] } : {}),
          ...(values['droid-mcp-allow'] !== undefined ? { droidMcpAllow: values['droid-mcp-allow'] } : {}),
        });
      }
      const code = command === 'init' ? initCommand({ ...opts, repoOnly: Boolean(values['repo-only']), includePersonal: Boolean(values['include-personal']), ...(deps.github ? { github: deps.github } : {}) }) : await buildCommand(opts);
      if (code === 0 && !opts.io.screen) opts.io.out(DOCS_LINE);
      return code;
    }
    case 'test':
      return testCommand(opts);
    case 'diff':
      return diffCommand(opts);
    case 'watch': {
      const { watchCommand } = await import('./commands/watch.js');
      const stop = new AbortController();
      const onSignal = () => stop.abort();
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      try {
        return await watchCommand(opts, { signal: stop.signal });
      } finally {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
      }
    }
    case 'update': {
      const { updateCommand } = await import('./commands/update.js');
      return updateCommand({ ...opts, ...(deps.update ?? {}), check: Boolean(values.check), bot: Boolean(values.bot), ...(values['bot-kind'] !== undefined ? { botKind: values['bot-kind'] } : {}), yes: Boolean(values.yes) });
    }
    case 'migrate': {
      const { migrateCommand } = await import('./commands/migrate.js');
      return migrateCommand({ ...opts, yes: Boolean(values.yes), ...(values['new-panels'] ? { newPanels: values['new-panels'] as 'visible' | 'hidden' } : {}), ...(deps.update?.confirm ? { confirm: deps.update.confirm } : {}) });
    }
    case 'doctor': {
      const { doctorCommand } = await import('./commands/doctor.js');
      return doctorCommand({ ...opts, ...(deps.home ? { home: deps.home } : {}), ...(values['time-hooks'] ? { timeHooks: true } : {}), ...(deps.hooks ? { hooks: deps.hooks } : {}) });
    }
    case 'say': {
      const { sayCommand } = await import('./commands/say.js');
      return sayCommand({
        ...opts,
        ...(deps.github ? { github: deps.github } : {}),
        sentence: positionals.slice(1).join(' '),
        ...(values.provider !== undefined ? { provider: values.provider } : {}),
        ...(values.model !== undefined ? { model: values.model } : {}),
        write: Boolean(values.write),
      });
    }
    case 'scan': {
      const { scanCommand } = await import('./commands/scan.js');
      return scanCommand({
        ...opts,
        json: Boolean(values.json),
        write: Boolean(values.write),
        verbose: Boolean(values.verbose),
        securityMd: Boolean(values['security-md']),
        repoOnly: Boolean(values['repo-only']),
        ...(values.roots ? { roots: values.roots.flatMap((r) => r.split(',')).filter(Boolean) } : {}),
        ...(values.depth !== undefined ? { depth: Number(values.depth) } : {}),
        ...(values.approver !== undefined ? { approver: values.approver } : {}),
      });
    }
    case 'sandbox': {
      const { sandboxCommand } = await import('./commands/sandbox.js');
      return sandboxCommand({ ...opts, json: Boolean(values.json), write: Boolean(values.write) });
    }
    case 'example': {
      const { exampleCommand } = await import('./commands/example.js');
      return exampleCommand({ ...opts, ...(values.out !== undefined ? { out: values.out } : {}), noOpen: Boolean(values['no-open']), ...(deps.example ?? {}) });
    }
    case 'setup': {
      const { setupCommand } = await import('./commands/setup.js');
      return setupCommand({
        ...opts, yes: Boolean(values.yes), repoOnly: Boolean(values['repo-only']),
        ...(values.assistant ? { assistant: true } : {}), ...(values.answer !== undefined ? { answer: values.answer } : {}), ...(values.prompt ? { prompt: true } : {}),
        ...(values['no-pr'] ? { noPr: true } : {}), ...(values.answers !== undefined ? { answers: values.answers } : {}), ...(values.step !== undefined ? { step: values.step } : {}),
        ...(deps.github ? { github: deps.github } : {}), ...(deps.pulls ? { pulls: deps.pulls } : {}), ...(deps.setup ?? {}),
      });
    }
    case 'sources': {
      const { sourcesCommand, SOURCE_SUBS } = await import('./commands/sources.js');
      const sub = (positionals[1] ?? 'review') as (typeof SOURCE_SUBS)[number];
      if (!SOURCE_SUBS.includes(sub)) {
        io.err(`error: sources takes ${SOURCE_SUBS.join(', ')}, or no word to review them`);
        return 1;
      }
      return sourcesCommand({ ...opts, sub, args: positionals.slice(2), yes: Boolean(values.yes), ...(values.answers !== undefined ? { answers: values.answers } : {}), ...(deps.sources ?? {}) });
    }
    case 'service': {
      const sub = positionals[1] ?? 'status';
      if (sub !== 'on' && sub !== 'off' && sub !== 'status' && sub !== 'tick') {
        io.err('error: service takes on, off, status or tick');
        return 1;
      }
      const { serviceCommand } = await import('./commands/service.js');
      return serviceCommand({ ...opts, sub, workers: Boolean(values['start-workers']), ...(values.interval !== undefined ? { intervalMinutes: Number(values.interval) } : {}), ...(deps.home ? { home: deps.home } : {}), ...deps.service });
    }
    case 'roles': {
      const sub = positionals[1] ?? 'list';
      if (!['list', 'assign', 'unassign', 'handoff', 'protect'].includes(sub)) {
        io.err('error: roles takes assign, unassign, handoff or protect, or no word to list the roles');
        return 1;
      }
      const { rolesCommand } = await import('./commands/roles.js');
      return rolesCommand({ ...opts, sub: sub as 'list', args: positionals.slice(2), json: Boolean(values.json), noPr: Boolean(values['no-pr']), ...(deps.github ? { github: deps.github } : {}), ...(deps.pulls ? { pulls: deps.pulls } : {}) });
    }
    case 'work': {
      const sub = positionals[1] ?? 'plan';
      if (sub !== 'plan' && sub !== 'run' && sub !== 'up' && sub !== 'prompt' && sub !== 'record' && sub !== 'measures' && sub !== 'quality' && sub !== 'probe' && sub !== 'outcomes' && sub !== 'focus' && sub !== 'floor' && sub !== 'learn' && sub !== 'context' && sub !== 'suggest' && sub !== 'tune' && sub !== 'claims' && sub !== 'sessions' && sub !== 'startup' && sub !== 'warp' && sub !== 'handoffs') {
        io.err('error: work takes plan, run, up, prompt, record, measures, quality, probe, outcomes, focus, floor, learn, context, suggest, tune, claims, sessions, startup, warp or handoffs');
        return 1;
      }
      if (((sub === 'run' || sub === 'warp') && values.go) || sub === 'up') {
        const { workersRefusal } = await import('./setup/assistant.js');
        const typed = deps.workersConfirm ?? (process.stdin.isTTY && process.stdout.isTTY ? defaultConfirm : undefined);
        const refused = await workersRefusal(cwdForSetup, typed, deps.home);
        if (refused) {
          io.err(`error: ${refused}`);
          return 1;
        }
      }
      if (values.model !== undefined && sub !== 'probe') {
        io.err('error: --model works with work probe');
        return 1;
      }
      if (recordAction !== undefined) {
        if (recordAction !== 'on' && recordAction !== 'off' && recordAction !== 'status' && recordAction !== 'import' && recordAction !== 'hook') {
          io.err('error: work record takes on, off, status or import, or nothing to list the record');
          return 1;
        }
        const { sessionRecordCommand } = await import('./commands/session-record.js');
        return sessionRecordCommand({ ...opts, action: recordAction, ...(positionals[3] ? { assistant: positionals[3] } : {}), json: Boolean(values.json), ...(values.since !== undefined ? { since: values.since } : {}), ...(values.until !== undefined ? { until: values.until } : {}), ...(values['all-repos'] ? { allRepos: true } : {}), ...(values.user !== undefined ? { user: values.user } : {}), ...(values.organization !== undefined ? { organization: values.organization } : {}) });
      }
      if (sub === 'startup') return (await import('./commands/startup.js')).startupCommand({ ...opts, json: Boolean(values.json) });
      const { workCommand } = await import('./commands/work.js');
      return workCommand({ ...opts, sub, ...((sub === 'warp' || sub === 'handoffs') && positionals[2] ? { action: positionals[2] } : {}), ...(values.factory !== undefined ? { factory: values.factory } : {}), ...(sub === 'probe' && positionals[2] ? { adapterId: positionals[2] } : {}), ...(sub === 'context' && positionals[2] ? { logFile: positionals[2] } : {}), lean: Boolean(values.lean), ...(values.model !== undefined ? { model: values.model } : {}), json: Boolean(values.json), go: Boolean(values.go), noGithubChecks: Boolean(values['no-github-checks']), ...(values.compare !== undefined ? { compare: Number(values.compare) } : {}), ...(values.days !== undefined ? { days: Number(values.days) } : {}), ...(values.author !== undefined ? { author: values.author } : {}), ...(values.models !== undefined ? { models: values.models.split(',').map((s: string) => s.trim()).filter(Boolean) } : {}), probe: Boolean(values.probe), ...(values.workers !== undefined ? { workers: Number(values.workers) } : {}), ...(values.repos !== undefined ? { repos: values.repos.split(',').map((s: string) => s.trim()).filter(Boolean) } : {}), ...(values['repos-dir'] !== undefined ? { reposDir: values['repos-dir'] } : {}), ...(values.cap !== undefined ? { cap: Number(values.cap) } : {}), ...(values['budget-minutes'] !== undefined ? { budgetMinutes: Number(values['budget-minutes']) } : {}), ...(values.lease !== undefined ? { lease: values.lease as 'file' | 'git' } : {}), ...(values['lease-remote'] !== undefined ? { leaseRemote: values['lease-remote'] } : {}), ...(values.coordination !== undefined ? { coordination: values.coordination } : {}), ...(values.task !== undefined ? { tasks: values.task } : {}), ...(values['claude-command'] !== undefined ? { claude: values['claude-command'] } : {}), ...(values['permission-mode'] !== undefined ? { permissionMode: values['permission-mode'] } : {}) });
    }
    case 'plan': {
      const sub = positionals[1] ?? 'page';
      if (sub !== 'page' && sub !== 'share' && sub !== 'verify' && sub !== 'restore' && sub !== 'layout' && sub !== 'value' && sub !== 'build' && sub !== 'ids' && sub !== 'merge') {
        io.err('error: plan takes page, share, verify, restore, layout, value, build, ids or merge');
        return 1;
      }
      if (sub !== 'layout' && (values.serve || values.port !== undefined || values['dry-run'] || values.source !== undefined || values.as !== undefined || values.to !== undefined || values.set !== undefined || values.title !== undefined || values.section !== undefined || values.place !== undefined)) {
        io.err('error: --serve, --port, --dry-run, --source, --as, --to, --set, --title, --section and --place work with plan layout');
        return 1;
      }
      if (values.port !== undefined && !(Number.isInteger(Number(values.port)) && Number(values.port) >= 0 && Number(values.port) <= 65535)) {
        io.err('error: --port must be a whole number from 0 to 65535');
        return 1;
      }
      if (values.include !== undefined && sub !== 'share') {
        io.err('error: --include works with plan share');
        return 1;
      }
      if (sub === 'share' && (positionals.length > 2 || values.from !== undefined)) {
        io.err('error: plan share takes --include and --out');
        return 1;
      }
      const { planCommand } = await import('./commands/plan.js');
      return planCommand({
        ...opts, sub, args: positionals.slice(2), ...(sub === 'ids' || sub === 'merge' ? { write: Boolean(values.write), json: Boolean(values.json), ...(values.base !== undefined ? { base: values.base } : {}) } : {}), ...(values.out !== undefined ? { out: values.out } : {}), ...(values.from !== undefined ? { from: values.from } : {}), ...(values.claims ? { claims: true } : {}), ...(values.include !== undefined ? { include: values.include.split(',').map((x: string) => x.trim()).filter(Boolean) } : {}),
        ...(sub === 'build' ? { build: { repos: values.repos !== undefined ? values.repos.split(',').map((x: string) => x.trim()).filter(Boolean) : [], ...(values.org !== undefined ? { org: values.org } : {}), github: Boolean(values.github), ...(deps.planBuild ? { fetchers: deps.planBuild.fetchers, ...(deps.planBuild.env ? { env: deps.planBuild.env } : {}), ...(deps.planBuild.today ? { today: deps.planBuild.today } : {}) } : {}) } } : {}),
        ...(sub === 'layout' ? { layout: { serve: Boolean(values.serve), dryRun: Boolean(values['dry-run']), json: Boolean(values.json), ...(values.port !== undefined ? { port: Number(values.port) } : {}), ...(values.source !== undefined ? { source: values.source } : {}), ...(values.as !== undefined ? { as: values.as } : {}), ...(values.to !== undefined ? { to: values.to } : {}), ...(values.set !== undefined ? { set: values.set } : {}), ...(values.title !== undefined ? { title: values.title } : {}), ...(values.section !== undefined ? { section: values.section } : {}), ...(values.place !== undefined ? { place: values.place } : {}), ...(deps.onServe ? { onServe: deps.onServe } : {}) } } : {}),
      });
    }
    case 'brief': {
      const { buildBrief } = await import('./hook/droid-brief.js');
      const { gitRoot } = await import('./hook/core.js');
      const text = buildBrief(gitRoot(opts.cwd) ?? opts.cwd, { ...(values.task ? { names: values.task.join(' task ') } : {}), ...(opts.file ? { policyFile: opts.file } : {}) });
      io.out(text || 'Nothing to tell: there is no plan in openspec/changes and no policy here.');
      return 0;
    }
    case 'next': {
      const { nextCommand } = await import('./commands/next.js');
      return nextCommand({ ...opts, json: Boolean(values.json), write: Boolean(values.write), ...(values.owner ? { view: 'owner' as const } : values.agent ? { view: 'agent' as const } : {}), ...(values.top !== undefined ? { top: Number(values.top) } : {}) });
    }
    case 'coverage': {
      const { coverageCommand } = await import('./commands/coverage.js');
      return coverageCommand({ ...opts, ...(values.days !== undefined ? { days: Number(values.days) } : {}), json: Boolean(values.json) });
    }
    case 'learn': {
      const { learnCommand } = await import('./commands/learn.js');
      return learnCommand({ ...opts, ...(deps.github ? { github: deps.github } : {}), ...(values.days !== undefined ? { days: Number(values.days) } : {}), write: Boolean(values.write), allow: Boolean(values.allow), droidSessions: Boolean(values['droid-sessions']) });
    }
    case 'conformance': {
      const { conformanceCommand } = await import('./commands/conformance.js');
      return conformanceCommand({ ...opts, ...(values.module !== undefined ? { module: resolve(opts.cwd, values.module) } : {}) });
    }
    case 'validate':
      return validateCommand(opts);
    case 'hook': {
      // run() ends the process once the answer is out: a report still in flight must not keep
      // the hook running until the agent's timeout (see endProcess).
      endWhenDone = true;
      const stdin = await readStdin();
      const name = positionals[1];
      // Claude Code and Cursor name the folder the session started in; Codex does not, and the
      // hook starts from the git root of the call's working folder.
      const projectDir = name === 'cursor' ? process.env.CURSOR_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR : name === 'warp' ? warpProjectDir(opts.file ?? 'POLICY.md') : name === 'claude-code' ? process.env.CLAUDE_PROJECT_DIR : undefined;
      const hookOpts = {
        ...(values.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.file ? { file: opts.file } : {}),
        ...(projectDir ? { projectDir } : {}),
        ...(values.managed ? { managed: true } : {}),
        ...(values.env ? { env: values.env } : {}),
      };
      let out: string;
      // a managed hook blocks when it cannot decide: a slow start is said aloud, so load is not taken for a rule
      if (values.managed) {
        const slow = slowStartLine(deps.uptime?.() ?? process.uptime(), deps.home);
        if (slow) io.err(slow);
      }
      if (name === 'droid') {
        // A deny goes out twice: as JSON, and as exit code 2 with the reason on stderr, which
        // blocks even when something else wrote to stdout first.
        const { droidBrief } = await import('./hook/droid-brief.js');
        const brief = droidBrief(stdin, hookOpts);
        if (brief) {
          if (brief.out) io.out(brief.out);
          return 0;
        }
        const { droidApprovalContext, runDroidHookWithApprovals } = await import('./hook/droid-approval.js');
        const run = await runDroidHookWithApprovals(stdin, hookOpts, droidApprovalContext(process.env, `policyascode/${VERSION}`));
        if (run.out) io.out(run.out);
        if (run.err) io.err(run.err);
        return run.code ?? 0;
      }
      if (name === 'codex') out = (await import('./hook/codex.js')).runCodexHook(stdin, hookOpts);
      else if (name === 'warp') out = (await import('./hook/warp.js')).runWarpHook(stdin, hookOpts);
      else if (name === 'cursor') out = (await import('./hook/cursor.js')).runCursorHook(stdin, hookOpts);
      else {
        const cc = await import('./hook/claude-code.js');
        const input = cc.parseInput(stdin);
        if (typeof input !== 'string' && (input.hook_event_name === 'Stop' || input.hook_event_name === 'SessionEnd')) {
          // The end of a turn or a session: report the refusals Claude Code's own Read and Edit
          // entries made, which no PreToolUse hook saw. Prints nothing and never fails the session.
          const { reportTranscriptRefusals } = await import('./hook/transcript.js');
          const r = await reportTranscriptRefusals(input, hookOpts, { env: process.env, userAgent: `policyascode/${VERSION}` });
          if (r.problem) io.err(r.problem);
          return 0;
        }
        const run = cc.runHookFull(stdin, hookOpts);
        out = run.out;
        if (run.code) {
          if (out) io.out(out);
          if (run.err) io.err(run.err);
          return run.code;
        }
        if (run.refusal) {
          // The answer goes out first; the report never changes it.
          if (out) io.out(out);
          const { reportRefusal } = await import('./hook/report.js');
          const sent = await reportRefusal(run.refusal, 'claude_code', { env: process.env, userAgent: `policyascode/${VERSION}` });
          if (sent.problem) io.err(sent.problem);
          return 0;
        }
        if (run.held) {
          // With the repo connected to an org, the call is filed in PromptCompute and waits there;
          // without a connection this returns nothing and the "ask" below stands.
          const { fileApproval } = await import('./hook/approval.js');
          const dir = hookOpts.projectDir ?? (typeof input !== 'string' && typeof input.cwd === 'string' ? input.cwd : opts.cwd);
          const filed = fileApproval(stdin, run.held, { env: process.env, projectDir: dir });
          if (filed) {
            io.out(filed);
            return 0;
          }
        }
      }
      if (out) io.out(out);
      return 0;
    }
    case 'connect': {
      const { connectCommand } = await import('./commands/connect.js');
      return connectCommand({ ...opts, ...(values.key !== undefined ? { key: values.key } : {}) });
    }
    case 'preview':
      io.err(PREVIEW_NEEDS_ACCOUNT);
      return 1;
    case 'mcp': {
      const { runStdioServer } = await import('./mcp/server.js');
      if (values.connect) {
        const { ENV, mcpUrl } = await import('./connect/promptcompute.js');
        const token = values.key ?? process.env[ENV.token];
        if (!token) {
          io.err(CONNECTED_MCP_NEEDS_ACCOUNT);
          return 1;
        }
        const { promptReportsPolicySource } = await import('./connect/promptreports.js');
        const url = mcpUrl(process.env);
        const { cleanKey, hostProblem } = await import('./connect/safe.js');
        const clean = cleanKey(token, values.key !== undefined ? '--key' : ENV.token);
        const bad = 'problem' in clean ? clean.problem : hostProblem(url, ENV.mcpUrl);
        if ('problem' in clean || bad) {
          io.err(`error: ${bad}`);
          return 1;
        }
        io.err(`policyascode mcp: policy_explain asks the live org policy at ${url}; when it cannot answer, it answers from ${opts.file ?? 'POLICY.md'} and says so.`);
        const connect = promptReportsPolicySource({ url, token: clean.key, version: VERSION });
        await runStdioServer({ cwd: opts.cwd, ...(opts.file ? { file: opts.file } : {}), version: VERSION, connect, ...(opts.envWord ? { env: opts.envWord } : {}) });
        return -1;
      }
      await runStdioServer({ cwd: opts.cwd, ...(opts.file ? { file: opts.file } : {}), version: VERSION, ...(opts.envWord ? { env: opts.envWord } : {}) });
      return -1; // keep running until stdin closes
    }
  }
  return 1;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** True when this module is the program being run, including through an npm bin link. */
export function isMain(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

/** Set by the hook command: run() ends the process when main returns. */
let endWhenDone = false;

/**
 * End the process once stdout and stderr have flushed. The hook has printed its answer and its
 * report has settled or hit its time limit by now, but work the report started can outlive it:
 * with NODE_USE_ENV_PROXY and a proxy that drops connections, Node's proxy agent kept retrying
 * after the fetch was cancelled and held the process open for more than 20 seconds.
 */
async function endProcess(code: number): Promise<never> {
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise<void>((done) => s.write('', () => done()))));
  process.exit(code);
}

export async function run(): Promise<void> {
  let code = 1;
  try {
    const argv = process.argv.slice(2);
    code = await main(argv, terminalIo(argv) ?? consoleIo);
    if (code >= 0) process.exitCode = code;
  } catch (e) {
    process.stderr.write(`policyascode failed: ${(e as Error).stack ?? String(e)}\n`);
    process.exitCode = 1;
  }
  if (endWhenDone) await endProcess(code >= 0 ? code : 1);
}

if (isMain(import.meta.url, process.argv[1])) {
  void run();
}
