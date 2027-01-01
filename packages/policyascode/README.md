<p align="center">
  <a href="https://policyascode.com"><img alt="One POLICY.md for every AI agent" src="https://raw.githubusercontent.com/RepoOps/policyascode/main/assets/banner-light.svg" width="100%"></a>
</p>

# PolicyasCode

**One POLICY.md for every AI agent.** Tell every agent how to act, what it may do, and who has to approve the rest. PolicyasCode turns your POLICY.md into the files Claude Code, Codex, Cursor and Copilot already read, and any other agent can read it as JSON or ask it over MCP.

[Website](https://policyascode.com) &middot; [Quickstart](https://policyascode.com/docs/quickstart) &middot; [Format spec](https://policyascode.com/spec) &middot; [GitHub](https://github.com/RepoOps/policyascode)

This package gives you the short command, `npx policyascode`. It ships the same bundled code as [`@policyascode/cli`](https://www.npmjs.com/package/@policyascode/cli), with no dependencies of its own, and both packages ship at the same version from the same repository.

## Start

```bash
npx policyascode            # find your AI tools, write a starter POLICY.md
npx policyascode build      # write each tool's files
npx policyascode test       # run the tests blocks, exit 1 on a miss
```

Install it in a project to pin the version:

```bash
npm install --save-dev policyascode
```

It needs Node.js 20 or later.

## A POLICY.md

````markdown
---
policy: acme-coding-agents
---

# How we ship

Ship small changes behind flags. Run the tests before you open a pull request.

```rules
- id: no-force-push-main
  match: { action: "code.branch.push", when: "args.force && args.branch == 'main'" }
  effect: deny
- id: prod-deploy
  match: { action: "code.deploy.*", when: "args.environment == 'production'" }
  effect: require_approval
  approvers: [group:platform-oncall]
```

```tests
- action: code.branch.push
  args: { force: true, branch: main }
  expect: deny
```
````

Prose is guidance. A `rules` block is a rule. A `tests` block proves it. It works the same for a support agent (`payment.refund`) or an ops agent as for code.

## Commands

| Command | What it does |
|---|---|
| `policyascode` / `init` | Writes a starter POLICY.md from your existing AGENTS.md, CLAUDE.md and other files. Never overwrites one. `--from-org` starts from your organization's PromptCompute policy instead (`PROMPTCOMPUTE_API_KEY`). |
| `example [--out <file>] [--no-open]` | Writes a complete example setup as one page and opens it. A mockup with made up data, not the output of this version. Next release. |
| `scan` | Finds the AI tools, MCP servers, repos, logins and environment variable names on this machine (names only), lists the gaps and suggests rules with tests. Read only; `--write` adds the rules to POLICY.md after checking they pass. `--security-md` prints a first draft of `docs/SECURITY.md` from what it found, and with `--write` adds it only when none exists. |
| `build [--target name]` | Writes the files for `claude-code`, `codex`, `cursor`, `copilot` or `json`, and prints what each tool enforces and what it only reads as advice. `--managed` writes the Claude Code and Codex managed settings for device management instead. |
| `test` | Runs every `tests` block. It warns when an earlier rule makes a later one useless (`rules/shadowed`, `rules/contradiction`). `--strict` fails when a deny or approval rule is only advice on a tool its `applies_to` names. |
| `diff` | Shows what `build` would change. |
| `learn` | Suggests rules, with tests, from your local Claude Code and Codex session logs. Sends nothing. `--allow` also suggests an `auto_approve` rule for one plain command a person approved five or more times across at least two days and never turned down. |
| `coverage` | Reads your local Claude Code and Codex session logs and reports, per tool, how many actions a rule decided, how many only advice covers, and how many no rule decided. Counts and names only, never a command, path or content. Sends nothing. |
| `sandbox` | Prints the Claude Code sandbox settings your rules give (denied paths and hosts for shell commands) and which rules stay with the hook. `--write` saves them to `.claude/sandbox.settings.json` without touching your own settings. |
| `watch` | Rebuilds each time POLICY.md, a file it extends, or `policy.config.ts` and the files it imports change. |
| `say "<sentence>"` | Drafts a rule and tests from one sentence with your own Anthropic or OpenAI key. |
| `conformance` | Runs the checks every compiler target must pass, built in or from a `policyascode-target-<name>` package you name with `--target`. |
| `validate` | Checks the file. Errors read `file:line:column code message`. `--for-push` also fails on what PromptCompute refuses when you push the policy. |
| `mcp` | A local MCP server. Agents call `policy_explain` before they act. `--connect` answers from your organization's live policy in PromptReports (`PROMPTREPORTS_TOKEN`), and from POLICY.md when it cannot. |
| `connect` | Connects this repo to the organization of a PromptCompute API key. It says what it will send first, sends one `GET /v1/me`, and writes `.policyascode/connection.json` with the organization and environment, never the key. After that the Claude Code hook files a `require_approval` call in PromptCompute and waits for a person there. With no connection file nothing changes. |
| `preview` | Replays 30 days of your org's decisions against the file. Needs PromptReports; today it says so and links to sign-up. |
| `hook claude-code` | The Claude Code `PreToolUse` hook that `build` installs. It checks the tool calls it maps against POLICY.md and blocks or asks before they run. Install the package in the repo (`npm install --save-dev policyascode`) so the hook does not start npx on each call. |

A `policy.config.ts` runs as code with your permissions. The CLI loads it only when `--file` names it, or when there is no POLICY.md; `--no-config` never loads it. In CI, pass `--file POLICY.md`.

Add it to any MCP client:

```bash
claude mcp add policyascode -- npx policyascode mcp
```

There is no telemetry. Everything runs on your machine. Three steps send anything, and only when you run them: `say` sends your sentence and the rule fields to the model provider whose key you set, `init --from-org` reads your organization's policy from PromptCompute, and `mcp --connect` asks PromptReports. Keys come from an environment variable or a flag and are never stored. Only `preview`, `init --from-org` and `mcp --connect` need a PromptReports account.

## How each tool holds each rule

A tool can hold a rule in different ways, and `build` and `test` say which, per rule and per tool: `hook` (the hook checks it before the call runs), `entry` (the tool's own permission entry), `hook+entry`, `allow`, or `advice` (the tool only reads it). The CLAUDE.md block says the same. Use `test --strict` in CI to fail when a deny or approval rule is only advice on a tool you named in `applies_to`.

## Rule packs

A `packs:` key in the front matter names rule packs that ship with the CLI, each pinned to a major version. A pack loads only when your file names it, and its rules come after your own. A file that names none decides as before. `deploys-only-through-the-deploy-workflow@1` denies a direct production deploy from a vendor CLI (`vercel` or `netlify deploy` with a production flag, `railway up`, `kubectl apply` and others) and leaves your own deploy command to your own rules. `brain@1` is for a repository with a `.claude/brain/` folder: it adds the brain prose for your agents and one rule, that a write to a file under `.claude/hooks/` needs approval from `role:maintainer`.

## How the hook is tested

- An attack suite of 111 bypass attempts (operators, nesting, wrappers, spellings, force pushes, secret reads, protected writes, web and MCP calls). Each is either blocked, and the hook must answer what the rule says or stricter, or a known limit that the guide names. The release workflow runs it before it publishes.
- One captured payload per vendor event is replayed through the hook on every test run. Claude Code's are captured; Codex's and Cursor's come from the vendors' documentation.
- A shell call whose command the hook cannot read asks, or is denied where the tool cannot ask, and says POLICY.md was not checked. It never gets through unchecked.

The hook never denies, asks or allows because of a lesson. On Claude Code only, an active lesson in `.claude/brain/lessons/lessons.jsonl` that matches a call is handed back to the agent as a short note, at most three, so it can fix the mistake the lesson names.

## In CI

`test` exits 1 when a rule does not give the answer its test expects, and `diff` shows when the generated files are out of date, so a pull request can run both:

```bash
npx policyascode validate --file POLICY.md
npx policyascode test --file POLICY.md
```

The [GitHub Actions guide](https://policyascode.com/docs/guides/github-actions) has a recipe that runs no code from a pull request.

## When advice is not enough

Most tools read a file as advice. When your team needs every rule to hold, for every agent, the [PromptReports family](https://promptreports.ai) has a named person approve risky actions and keeps a signed record of every decision, all through one MCP server.

```bash
claude mcp add --transport http promptreports https://mcp.promptreports.ai/mcp
```

## What is built, and what is coming

Written for version 0.9.0, and rewritten at every release: a release is not made with this section out of date.

**Built.** Everything in the command table above and in the sections after it is in version 0.9.0: `init`, `scan`, `build`, `test`, `diff`, `watch`, `learn` (with `--allow`), `coverage`, `sandbox`, `say`, `validate`, `conformance`, `mcp`, `connect`, `hook` and `preview`, the rule packs, the label for how each tool holds each rule, and the attack suite and payload replay behind the hook.

**Built, in the next release.** Factory Droid is a build target: `build --target droid` writes a hook, permission rules and an `AGENTS.md` block, and `hook droid` denies what the policy stops, what it cannot read and tools it does not know. Tested in a live Droid on Windows on 2026-12-31. With `droid exec` (1.44.1) the permission rule and the hook both refused a force push, a Task subagent was refused too, a `require_approval` `rm -rf` was denied, and an allowed file write worked. In an interactive session the permission rule blocked a force push, the hook denied `rm -rf` with no approval prompt first, and an allowed file write worked. MCP tools and other platforms are still untested. Also built: `init`, `scan`, `setup` and `learn` know Droid; `build --managed` writes Factory's org settings file; a held call files an approval request in a connected repository and passes once after a person approves it; and `brief` with two Droid hooks tells a session its task and rules. Those four are tested with samples, not yet in a live Droid or against PromptCompute. `work` and `work up` can run Droid as the worker (`models.assistant: droid`), with turns, tokens and Factory credits in the factory record, and `work sessions` names Droid sessions and workers. The setup interview shows the launch tasks and value weights your answers would make and writes them only after a yes.

`policyascode example` writes one page that shows a complete setup and opens it, with no network and no account, and the first run of the guided setup offers it before its first question. It is a mockup with made up data, so you can look around before you begin: parts are marked planned, not released yet or account only, and it is not what this version builds from your repo. The file is about 340 KB (70 KB compressed) and ships in the package.

`policyascode next` reads the plan in `openspec/changes/*/tasks.md` and says what is done and what to do first to clear the open list fastest: the tasks only a person can do that free the most others, the biggest sittings, and the ready agent tasks. `--write` saves `openspec/NEXT.md` and `next.json`, so an AI coding assistant pointed at the repo knows what is finished and what to start. It counts only dependencies written in the task text, and says so.

`policyascode plan page` is also in the next release. It writes `master-plan.html` from the same plan: where it stands, the tasks ready to start, the pace and a timeline from git history, and the factory panels when `openspec/factory` holds a record. It works offline with no account, and a second run on the same inputs changes nothing. The file holds the whole plan in a data block with a hash: `plan verify` checks it and `plan restore` rebuilds the plan files from it, and refuses a file edited by hand. How the page is laid out (which panels, in what order, with what options and look, and your own notes) is its own file, `openspec/master-plan.layout.json`, which a new release never overwrites. The page layout has a panel registry (each panel has an id, an options schema, the data it needs, the version it arrived in and former names), and `policyascode plan layout` lists, adds, removes, moves, hides and shows panels and sets their options, printing the diff of the layout file before it writes; `plan layout --serve` is a small page on 127.0.0.1 where you drag panels and save. You can add your own panel that shows any plan field or factory measure as a table, a tile or a chart, with no code. `plan page --from <file>` draws an older master plan file again with the installed renderer from the file alone, keeping its data and layout. The layout cannot hide what keeps the page honest: the freshness line, the labels that mark an approximate or typed figure, the sample data marker, and the notice of the tuner's fixed limits. The sample data marker and the tuner notice have no panel text yet, so today the layout refuses only the options that would switch them off, and refuses hiding the tuning log while the tuner has a record.

`policyascode init` also writes a `roles` section into POLICY.md, with the six roles of a factory and the team owner held by the person signed in to GitHub, and `policyascode roles` lists who holds each role, the GitHub permission each needs and the gaps. `roles assign`, `unassign` and `handoff` check the person's permission, refuse one who lacks it and open a pull request on POLICY.md, and `roles protect` writes the CODEOWNERS entry and prints a branch ruleset. These are in the next release. GitHub review holds the line; the package cannot stop a person with write access from editing a file on their own machine.

The `work` and `factory` sections of POLICY.md are in the next release too, for `policyascode work`, which starts headless workers on safe tasks from the plan. `work` holds the limits the dispatcher obeys: workers, the repos a worker may take a task in, extra risky words, the open pull request cap, the time budget, the batch size, working hours and a cost ceiling a day, so changing the file changes what gets picked. `factory` holds the ranges, the telemetry sources turned on, the tuner mode (off, suggest or apply, suggest by default) and its window. The package keeps its own limits above both: 6 open pull requests, the risky words and the bans on publishing, deploying, switching, secrets and force pushes can be lowered or added to in a file and never raised or removed, and no tuner change can touch them. A worker also never edits POLICY.md, a hook file or the lease folder: the prompt says so, the assistant starts with a deny rule for each, and a check of the worker's diff puts any such file back and fails the run. `policyascode plan build` is in the next release too. It writes the plan from what you have, as proposals for a person to review: the README and docs, decision records, changes with no task list, and the open issues and pull requests of the repos you name (through `gh`, and only those), each line with the source it came from. The lines go to `openspec/changes/proposed-plan/tasks.md` behind a marker that keeps every command from counting them until you delete it, and no line the plan already has is touched. Each telemetry source you list in the `factory` section (`ci`, `deploys`, `errors`, `costs`, `sessions`, `repoops`) is one connector file that adds tasks and labeled figures to the build, is read only, and is never read when it is not listed; the plan page shows the figures with the name of their source.
A task line can also name the outcome it serves, `(outcome: name)` for software or `(knowledge outcome: name)` for a doc, a decision record or a research note, and `policyascode work outcomes` shows the cost of the runs behind each. `policyascode work focus` reports, for the tasks added in a window and by a chosen author, how many finished, how long they took, how old the open ones are and how many were removed, how much worker time went to the top 20 of the do-these-first list, the higher ranked tasks passed over and why, and what each plan cleared. A weight from 1 to 5 for each outcome, launch critical flags and needed-by dates live in `openspec/value.json`, which a person edits and `policyascode plan value` only adds proposals to. The ranking multiplies what a task clears by its outcome's weight, ranks launch critical outcomes first and lifts a task as its date nears. `policyascode work floor --probe` sends one word to the assistant on each model you name and stores the tokens a session uses before any task starts, with the cost, next to the setup it was measured on. All of this is in the next release.

`policyascode work` now takes its next task from the factory record as well as the plan. The dispatcher keeps the do-these-first order, and where two tasks are close it takes the one in the repo the record says costs least to clear, counting failed and stopped runs in what a cleared task costs; a launch critical task still goes first, and a repo with fewer than two reported runs is not told apart from the rest. Each run's line in the record gains `whyChosen`: its place in the list, what it clears, what the cost figures said and the open ways to raise output. `policyascode work suggest` prints those ways as data, and each one names the measure it moves, the setting it would change in POLICY.md, the size of the change, the bound it must stay inside (a range in the `factory` section, or a note that a person owns the setting) and how it is judged afterward; `--json` prints them for an assistant. `policyascode work tune` is the tuner, one tick per run, for cron or Task Scheduler. It reads the record and the `factory` section, picks the suggestion with the largest expected gain inside the bounds and, in the default mode `suggest`, only writes it to `openspec/factory/tuning.jsonl`. In mode `apply` it changes `work.workers`, `work.budget_minutes` or `work.batch_size` in POLICY.md, waits a full `window_days`, compares the measure before and after, and keeps the change or puts it back exactly. Every step is a line in the log, every change goes through the gate `reviewTunerChange`, and one outside the bounds, or on a limit the package or a person owns, is logged as refused and left as a proposal. All of this is in the next release.

`policyascode work` also runs the assistant through an adapter, with a `models` section in POLICY.md for the model each kind of task gets: Claude Code and Factory Droid are built in, another assistant is declared with its flags and the paths of its cost and usage, and a dated price table is yours to set (no price is built in). A routing table maps a task's class to a model and an effort, a high risk class gets a floor model, and a cost ceiling per task and per day and a list of allowed providers bound the spend. `policyascode work quality` shows, for each class and model, the share that merged unchanged, the first time check pass rate, rework after review and the dollars per merged task, with the runs behind each and a thin sample marked. `policyascode work probe <adapter>` tests another assistant (headless, model flag, usage and cost) before its adapter is used. These are in the next release.

`policyascode work` can also run each task in three phases, in the manner of `/model opusplan`, with a `phases` part of the `models` section: a strong model plans with a small context and writes a plan file, a cheaper model reads only the plan and the files it names and does the work, and a fresh session verifies by running the checks and reading the diff. A small task that says when it is done skips the plan, and a high risk task uses the floor model in every phase. `policyascode work learn` is the model learner: for each task class it picks the cheapest model within the owner's tolerance of the best merge unchanged rate, sends a small share of low risk tasks to the next cheaper model to find out, and takes back a change that made a measure worse. It is a setting of the tuner, so it only suggests until the tuner is set to apply, and it never changes the floor model, the cost ceilings or the allowed providers. With a `context` part a worker's stream is measured (`work context <log>` shows the size of each turn, the cache hit rate, the cost of each turn, the largest contributors and the files read more than once), and when the context passes a share of the window, or a turn costs a multiple of what it started at, the worker leaves a handoff file, a checkpoint is committed and a fresh session starts with only the handoff and the task, a few times at most. With `lean` a worker starts with a trimmed floor (`--strict-mcp-config`, `--disable-slash-commands`, `--setting-sources project,local`, each confirmed from the assistant's own help), and `work floor --probe --lean` measures it: on one machine a one word prompt to the smallest model used 72,004 tokens before any work with the assistant's own setup and 35,059 with the lean flags.

The first run of `npx policyascode` now asks how far to go, and `policyascode work up` runs the workers. The guided setup has a `level` step after the rules: rules only, rules and plan, or rules, plan and orchestration, and for orchestration this machine or your GitHub organization. The choice is written to an `orchestration` section of POLICY.md, so you can read and change it; a second run changes nothing, and rules only leaves the plan and its page out. `policyascode work up` is orchestration on this machine as one command: it finds your clones, sets the lease folder, checks `gh`, reads the machine's cores and free memory and picks a worker count that it measures again as workers end, under a ceiling you can lower (never above 12, the `work` section, the `factory` range or `--workers`). Then it runs a pool that starts a new worker each time one ends, and stops starting at the cost ceiling, at the end of working hours or when no task is ready. Across an organization, claims are git refs in a coordination repo you name (`owner/name`), so sessions on several machines and several repos see each other with no server and no claim file; of two clones claiming one task, one push wins. Every claim goes through one function that takes the hosted lease when signed in, else the coordination repo, else a ref on your remote, else a file. The hosted lease is an interface with a fake for tests: the RepoOps side is not built here. The claim hook below calls the same function. All of this is in the next release.

Claims for your own sessions are in the next release too. Add the `SessionStart` and `UserPromptSubmit` events to your own Claude Code settings and `policyascode hook claude-code` writes a claim for each session (in the git directory, never in the repo), claims each plan task a prompt names so no second session or worker takes it, and tells the agent at each prompt what the other sessions are doing, which remote branches change the same files, and whether another repo of your workspace holds the same task. A claim with no heartbeat for 30 minutes goes stale and can be replaced. Claims only warn, until a `session.claim` rule in POLICY.md says deny: then the session is refused and told who holds the task. `policyascode work claims` lists them, and `policyascode plan page --claims` adds a "Being worked on now" list from a snapshot taken at build time. Git itself and GitHub were tested for refusing a second push of one ref; GitLab, Bitbucket and Azure DevOps are untested. All of this is in the next release.

`policyascode update --check` is also in the next release. It asks the npm registry for the latest version, and prints the installed and the latest version, the changelog entries between them, and the "what is built" and "what is coming" text from that release's README. It installs nothing and makes its one network call only when you run it. A release from the next one on carries its `CHANGELOG.md` in the package; for an older latest it says the changelog is not there.

`policyascode update` is in the next release too. It shows the changelog, checks that the new version carries npm provenance from this repository and a matching release tag, runs `npm install --save-dev policyascode@<version>` only after a yes (or `--yes`), then runs `test` and `doctor` and puts the old version back if either fails. An update never changes the hook, the tuner mode, a role or a limit: if an install touches those files they are restored and the update is refused. For npx and global installs it prints the command to run. Sections of POLICY.md that carry a `schema` (roles, gtm) have a version, `policyascode migrate` brings an older one up to date after showing its diff (git undoes it), and `doctor` and the hook say when a section is behind. A `policyascode: ">=0.9 <1"` pin in POLICY.md makes `build`, `test`, `validate` and the hook refuse a machine on a version outside the range, with the command to fix it. `policyascode update --bot` writes a Dependabot or Renovate configuration that opens a pull request for each release with the changelog in it. In this release the package ships no migration yet, because no section has had a major change.

`policyascode setup` is also in the next release. It is the guided setup, and `npx policyascode` with no command runs it in a repo that has no POLICY.md when you are at a terminal. It has eleven steps (look, rules, level, roles, plan, value, workers, factory record, costs, page, next). Each step shows what it will write before it writes, can be skipped and run again, writes only its own part, and remembers where it stopped in `.policyascode/setup.json`, so a stopped run resumes at the step it stopped on and a second run changes nothing. Every step is built. Roles makes you the team owner (it checks you have admin on the repo) and offers each member the roles their GitHub permission allows. Plan adopts the plan in `openspec/changes`, or builds one as proposals from your README, docs and decision records (and your GitHub issues, and the telemetry sources you turn on, only when you say yes), and accepts nothing for you. Value asks a weight from 1 to 5, a launch critical flag and a needed-by date for each outcome the plan names, and writes `openspec/value.json`; a blank answer leaves an outcome unweighed. Workers and the factory record step run only when you chose orchestration on the first run. Workers reads this machine's cores and memory, sets the worker count under a ceiling you can lower (three, the trial limit), the time budget, the pull request cap, the extra risky words, the allowed providers (Anthropic only by default), a routing table and the context limits, writes the `work` and `models` sections, and, if you say yes at a terminal, sends one word to the assistant to measure the fixed floor, which costs a few cents. The factory record step creates the empty run record and `openspec/factory/measures.json` and sets the tuner to suggest. Costs takes each vendor's monthly bill as you type it into `openspec/costs.json`, marked typed and approximate and never checked, and asks for no key; leave it blank and the hosted keys fill the figures later. `policyascode doctor` reports each of these steps as done or skipped. `--yes` takes every default and `--answers <file>` gives the rest, so CI and an assistant can run it with no terminal. Unattended like that, or with `--assistant`, it runs no build and starts no assistant or worker: it prints those commands for you to run and records the step as not done. It makes no network call of its own and sends nothing, apart from the floor probe in the workers step, which starts your assistant only when you say yes at a terminal. `policyascode doctor` now also lists each setup step as done, skipped or not started, and each panel of the master plan page as full or empty with the command that fills it.

Task ids and the merge by task are in the next release too. A task line can end with an id marker, `<!-- id: t-1a2b3c -->`, that stays with the task when it is renumbered or moved, and `policyascode plan ids` adds one to each task that has none. `policyascode plan merge <ours> <theirs> --base <base>` merges two copies of a plan by task: a change on one side is taken, two edits to different tasks never conflict, and two edits to one task print a conflict card with the base and both versions, write nothing and exit 1, so a sync stops there and nothing is overwritten. `update --check` also says what the release changes in the master plan page, and `migrate` carries `openspec/master-plan.layout.json` forward: new panels go at the end marked New (hidden unless you ask), a renamed panel keeps its place, and the arrangement you made is never moved. `policyascode hook claude-code` also answers the `UserPromptSubmit` event for your own sessions: it reads the transcript, and tells you when to compact or to start fresh from a handoff, using the `models.context` limits. It never ends a session, blocks a prompt or writes a file. The master plan renderer is one module, and the package exports it, so a program that imports it draws the same bytes as `plan page`. The package also exports one reader of POLICY.md and the plan folders, `readFolder`, with `canonicalReading` and `readingHash`, so another program reads the roles, the value weights and the work, factory, orchestration and models settings exactly as this package does.
Machine load is watched too, in the next release. `policyascode work sessions` lists the assistant sessions, subagents and workers on the machine with their CPU, memory and age. `work up` starts nothing new while CPU, free memory or the start time of a small command is over its high mark, and when that holds it pauses its own workers, lowest ranked first, with the work committed and a handoff written, then resumes them; it never pauses a session you type in. `doctor` names each tool call hook that starts through `npx`, and `doctor --time-hooks` says what each hook costs per tool call. The background service below runs it between commands, once you turn it on.

The background service is in the next release too, off until you turn it on at a terminal. `policyascode service on` registers a tick every five minutes with Task Scheduler, launchd or systemd: it measures the machine, rebuilds a live page in `.policyascode/live/`, runs the tuner once a day and starts workers only with `--start-workers` and your yes. `service off` removes it. The guided setup asks about it, about the session claim hooks and about a daily check for a newer version, each with no as the default. A repository set up with `--yes`, an answers file or `--assistant` now starts workers only after a person says yes at a terminal.

The master plan page gains four things in the next release. `policyascode plan build` also writes the `proposals` list of `openspec/value.json` for each outcome an open task names that the file does not weigh, and never changes a weight, a launch flag or a date. The tuning log panel shows the moves of the model learner (`openspec/factory/learner.json`) as model changes beside the tuner's steps. A costs panel shows `openspec/costs.json`, every bill labeled typed and approximate, never checked. Two lines that a layout cannot hide join the page: a sample data marker, shown whenever a figure comes from a file that says `"sample": true`, and a notice of the package's fixed limits (the pull request cap, the workers, the minutes, the batch size and the bans), shown whenever the tuner is on. The renderer version is now 2, and `policyascode migrate` offers the costs panel. The ranking has no per hour of work term, because plans carry no estimate of hours; the score stays as it is.

`policyascode sources` is in the next release too. It lists what your plan can be built from, by name only: the project and the folders and repos beside it, its docs and deploy files, data exports, designs and strategy notes in your user folder, session logs and connectors. It opens nothing. Every item is off until you say yes, you can add a folder, file, repo, website or export it did not find and remove any, and the answers are kept in `openspec/sources.json`, which holds no credential. It never lists `.env` files, keys, password stores, ignored files or anything outside your user folder, the project and the folder beside it. `policyascode sources read` then opens only what is on: folders and files, repos through `gh`, the pages of a website you named (robots.txt obeyed, at most 50 pages, never a private address), CSV and JSON exports and connectors. The guided setup asks this before it builds a plan, and the plan and the page then come from the accepted sources only: each proposed line names where it came from and the page lists each source and what it gave. Run it again at any time: new items are offered, a removed source takes its figures with it, and lines you edited are kept. The setup then asks six questions (what you are building, for whom, what launched means, what must not slip, who does what and how to rank), each skippable, and can have your own assistant draft goals, tasks, a launch list and a strategy page: you are told first that what is read goes to your model provider, the package checks the draft, and you keep, edit or leave out each part. `policyascode setup --assistant` lets your coding assistant walk the whole setup in chat (`setup --prompt` prints what to paste); the package takes a yes only to the question it asked. Tested with Claude Code itself up to the finished page on 2026-12-31, without a yes to installing hooks; Codex, Cursor and Copilot are not tested.

**Coming.** These are plans, not features. None is built yet and none has a date.

- **A master plan in your own repo, as a choice on the first run.** `next` above reads a plan you already have; this would also write one. `npx policyascode` would ask whether to also collect what your machine and repo already hold (plans, decision records, documents, session metadata) and write an `openspec/` master plan from it: changes, design, task lists and a page you can open from disk. Every task would cite the file it came from, guesses would be marked, and nothing would be written until you accept a draft. It would work for any repo and any host, with no setup.
- **Sessions that see each other.** The plan would be the shared record of history and of what each session is working on now. A session would claim a task through git, and a briefing at each prompt would name who holds what and warn of overlap, with no server.
- **Billing costs in the plan.** The vendors you turn on (Vercel, GitHub, Railway, Claude, OpenAI, OpenRouter, and others added one file at a time) would be read from their own bills into the costs table of the plan, one combined number per window with each vendor on hover. The typed bills of the setup already show in the costs panel, marked approximate.
- **A standard layout for the repo that holds the plan:** standards, strategy, mockups, tasks and manual work, with the standards your agents read first at the start of a session.
- **More trust.** Rule packs for common stacks, signed policy bundles, an AuthZEN mapping, every approval logged and tracked over time, and protection so a learned rule cannot be poisoned by fetched text.
- **Smaller gaps.** The enforcement label in the CLAUDE.md block, `init --pack brain`, and hook payloads captured from Codex and Cursor themselves.

Nothing in this list is a promise of a date. When one is built it moves into the Built paragraph at the release that ships it.

## License

Apache 2.0. The spec and docs are under CC BY 4.0. Made by [PromptReports](https://promptreports.ai).
