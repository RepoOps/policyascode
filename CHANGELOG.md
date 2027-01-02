# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Screens in color at a terminal: a short result for `help`, `init`, `scan`, `build`, `test`, `diff`, `watch`, `validate`, `coverage`, `doctor`, `next`, `plan page`, `work record` and `work sessions`, and lists to pick from in `setup`, `sources`, `say`, `update` and `migrate`. `--verbose` prints every line as before. Pipes, CI, `TERM=dumb`, `--json` and agents get the same plain text as 0.10.0, and `NO_COLOR` keeps the screens without color. See [what a terminal shows](docs/cli.md#what-a-terminal-shows) (PromptReports wp-201 44.103).
- `policyascode help --all`, and "Did you mean" for a mistyped command or field at a terminal.
- `dist/terminal.js`, exported as `@policyascode/cli/terminal`: the terminal module the screens use, with color, symbols, lists, typed lines and hidden secrets, for another package to draw the same way. It adds no dependency.
- `build --target warp` writes a hook that checks POLICY.md inside a Warp factory run, and the strict `hooks` lines for `factory.yaml`. `build --target ofs` starts an Open Factory Spec definition from the policy, also in the form Warp's service takes. `plan build` reads a `factory.yaml` and proposes what it lacks. None of it has been run in Warp yet. See the [Warp guide](docs/guides/warp.md) (PromptReports wp-201 44.110).
- `work warp send` gives one plan task to your Warp factory with your own `WARP_API_KEY`, and `work warp sync` writes the run's result and cost to the factory record. Not yet run against a live Warp account (PromptReports wp-201 44.109).
- `work handoffs` runs a task a PromptReports workflow hands to this machine: it claims one, runs Claude Code on it in its own worktree, and sends the result back. Off until a person turns it on at a terminal, and it refuses to run with permission checks off. Not yet run against the live service. See [tasks a workflow hands off](docs/cli.md#tasks-a-workflow-hands-off) (PromptReports wp-256 3.4).

### Added

- The briefing a Droid session gets names up to five decision records of `docs/decisions`, the ones that name its task first (PromptReports wp-201 44.43).

### Added

- `plan share` writes a copy of the master plan to send to someone, with vendor costs, source files, approval records and anything marked `(private)` left out unless you include them. The copy says what was left out (PromptReports wp-201 44.23).

### Added

- `work learn` compares the strongest model of `learner.ladder` with the cheaper ones on each low risk task class for the same money, by quality and cost per merged task, and picks neither when there are too few runs. It changes no route. See [the learner](docs/cli.md#phases-the-learner-context-limits-and-lean-workers) (PromptReports wp-201 33.17).
- The master plan file carries the panels of the factory dashboards, the models and context panels and the role pages, each drawn from the data in the file, so it reads the same offline (PromptReports wp-201 39.4). Rows only a hosted account or a person holds come from `openspec/factory/workbench.json`. A layout file made before this release is offered the new panels; `policyascode migrate` adds them. The page renderer is version 4.

### Changed

- `connect` needs no pasted key: with none set, you sign in through the browser and pick the organization, and the key for your machine is kept in `~/.promptcompute/credentials.json`, the file `promptcompute connect` uses. The approval hooks use it when `PROMPTCOMPUTE_API_KEY` is not set and it is for the connected organization (PromptReports wp-201 44.67).
- The Droid hook asks PromptCompute to mark an approval used before it allows the held call, so one approval passes one call on any machine, and the refusal carries the link a person opens to decide it (PromptReports wp-201 44.33). PromptCompute answers that call only while its `SINGLE_USE_APPROVALS` switch is on; until then the pass is used up on the machine that filed the request, as before.

### Fixed

- A held Droid call to an MCP tool is bound to every argument. In 0.10.0 a changed `description`, `summary` or risk field passed on an approval given for another text. The request now shows the approver the call's arguments, with what looks like a secret left out.

## [0.10.0] - 2027-01-01

### Added

- A background service, off until a person turns it on at a terminal: `service on`, `off` and `status`. It registers a tick with Task Scheduler, launchd or systemd that measures load and sessions, rebuilds a live page in `.policyascode/live/` whose machine panel says when it was updated, runs the tuner and learner once a day, and starts workers only with `--start-workers` and your yes (PromptReports wp-201 42.8 and 42.9). See [service](docs/cli.md#service).
- The guided setup asks at a terminal about the service, workers for it, the claim and advice hooks and a daily update check, each no by default, and `doctor` lists what runs and what is off (wp-201 42.10).
- With the daily check on, one line says a newer version is published, on the next command, in `doctor` and on the live page. Nothing is installed, and with the check off no request is made (wp-201 42.11).
- The managed hook says so on stderr when it started slowly, naming load on the machine as the cause (wp-201 42.6).

### Changed

- A repository set up with `--yes`, an answers file or `--assistant` starts workers only after a person says yes at a terminal. An answer passed by an assistant no longer counts. See [unattended setup](docs/cli.md#workers-after-an-unattended-setup).

### Fixed

- `work` skips a task that waits on an unfinished task and says so, reads `builds on` as a written dependency, and for 7 days leaves a task a recent worker run did not build. A worker now runs the repo's lint and typecheck beside its tests and fixes what fails before it opens a pull request.

### Added

- The factory record takes your own assistant sessions and their subagents, not only the workers `work` starts. `work record on` records Claude Code and Factory Droid sessions as they run, and `work record import --since <date>` reads past ones. It is off until you turn it on, stays on this machine and keeps no message text. Session lines are marked interactive or agent, are shown apart on the plan page and are not counted in any worker measure. See [sessions in the record](docs/cli.md#sessions-in-the-record).
- `work startup` shows what your own session loads before its task (instruction files, memory index, tool servers, skills, start hooks), as sizes only, with what to trim and about how much each saves. It changes nothing.
- Sessions and subagents get their plan task ids from their prompts as well as their claims, branch and commits. With recording on, a session with no task is asked once to name one, and `work measures` shows the share of runs and sessions that name a plan task.
- `work measures --compare <days>` shows pull requests merged and tasks closed against the period before, with the time from opened to merged and from added to ticked.

### Fixed

- `plan page --out` with an absolute path joined it onto the repo folder, which failed on Windows.
- The plan page's run panels did not read the lines `work` writes, so worker runs did not show.

### Changed

- An unattended `setup` (`--yes`, an answers file, `--assistant` or no terminal) prints the build, floor probe and worker commands for a person to run, instead of running them, says they were not run and records the step as not done. A person at a terminal is asked as before. See [unattended setup](docs/cli.md#unattended-setup).

### Fixed

- A worker could create a repository to open its pull request: in the first live Droid worker run, whose origin was a local folder, it created a public one on GitHub. Workers are now told never to create or fork a repository, change a remote or push anywhere but origin, and Droid and Claude Code workers are started with those commands blocked. On Windows, an assistant argument with a space or a bracket is now quoted.
- The setup interview no longer writes launch tasks or value weights without asking. `setup` and `sources interview` show the exact tasks, weights and needed-by dates with the answer each came from, and write each group only after a yes (`interview.write_tasks` and `interview.write_weights`, both no by default, so `--yes` alone writes neither). A no writes nothing and the page says what is not written. A weight that is already there is still never changed.
- What a run of `setup --assistant` with Claude Code itself showed (PromptReports wp-201 43.16). A folder, repo or project that is on no longer reads a file or folder that has its own line and is off, such as `package.json` after a no. It also no longer reads the package's own proposals and records, which made the proposals nest inside themselves on each answer. In an assistant's setup each new file is printed whole, the proposals are shown before the question that accepts them, and after a no to the agent files they are not printed again. The paste-in prompt and the first output tell the assistant not to open project files itself, not to filter the output and to pass an answer only to the question it asked. The review lists a notes folder and a feedback export inside the project.

### Added

- Factory Droid can be the worker (PromptReports wp-201 44.54). With `models.assistant: droid`, `work run` and `work up` start `droid exec --output-format json --auto medium` with the model from the routing table, in the same worktrees, claims, time budget and guardrails. The factory record keeps turns, tokens and Factory credits, and the learner compares credits when no run has a dollar cost. `work probe droid --model <id> --go` has to pass first. A worker does not start when the repo has a POLICY.md and no Droid hook, or when hooks are switched off. With no sign in, plan or model key, the run says so plainly and `work up` starts no further worker. A worker is also kept off the `.factory` hook and settings files.
- `work sessions` names Factory Droid sessions and workers on Windows, macOS and Linux, and the pool pauses and resumes a Droid worker like any other (wp-201 44.55).
- A Factory Droid session gets its briefing through `SessionStart` and `UserPromptSubmit` hooks, and `policyascode brief` prints it: task, place in the plan, blockers, value, rules, lessons, claims, routing and budget, as size limited data from what a person accepted (wp-201 44.43, policyascode part).
- `setup` says before the first question what is free, what needs a plan and what needs your own model key; asks first, with no as the default, in a home folder or outside a repository (so `setup --yes` there now stops); and names the scope of each write (wp-201 44.41).
- A held Factory Droid call files one approval request in PromptCompute in a connected repository, the refusal names it, and the same call passes once after a person approves it (wp-201 44.33, client half).
- `build --managed` writes Factory Droid's org managed settings (hook, `permissionRules`, and on request `allowManagedHooksOnly`, `maxAutonomyLevel` and `mcpPolicy`), shown before they are written (wp-201 44.34).
- `init`, `scan`, `setup` and `learn` know Factory Droid (wp-201 44.35). `init` finds `.factory/` and Droid on the machine and says what Droid enforces; `setup` offers the droid target; `scan` reads Droid's MCP files and says when a repo has no Droid hook; `learn --droid-sessions` reads Droid's local sessions, and only with that flag.
- Factory Droid (PromptReports wp-201 44.30 to 44.32). `policyascode hook droid` checks Droid's tool calls against POLICY.md and only denies, because a Droid hook that answers "ask" prompts nobody; a call it cannot read and a tool it does not know are denied. `build --target droid` writes `.factory/hooks.json` (every tool, `"onFailure": "block"`), Droid `permissionRules` for the shell rules a prefix can express, and an `AGENTS.md` block. Not yet run in a live Droid session. See `docs/guides/droid.md`.

### Fixed

- The Droid hook reads MCP tool names as a live Droid sends them, `<server>__<tool>`, as well as `<server>___<tool>`. Before, every such call was denied as an unknown tool and no `mcp.<server>.<tool>` rule applied.
- A refusal carries the matched rule's own note. Without one, it says that the text it quotes is the note of the whole section, so advice about another rule does not read as this rule's.
- The `AGENTS.md` block for Factory Droid no longer states testing status. Files an assistant reads hold the rules and what enforces them; status stays in the build output and the docs.

- The Claude Code hook let Droid's calls through, because Droid names its tools `Execute`, `Create`, `FetchUrl` and `<server>___<tool>`. It now hands such a call to the Droid adapter. Every hook also protects the `.factory` settings files.

### Added

- The setup interview, drafting with your own assistant, and `setup --assistant` (PromptReports wp-201 43.12 to 43.14). The plan step now asks six questions, each skippable, kept in `openspec/interview.json` and shown on the page, where a skipped one says not filled in. After you are told that what is read goes to your model provider and say yes, the package writes `.policyascode/draft/request.md` with your answers and the accepted sources fenced off as data; your assistant writes `draft.json`, the package refuses it unless every part has the right shape and names accepted sources, and you keep, edit or leave out each part. The package calls no model. `policyascode setup --assistant` walks the whole setup one question at a time for your coding assistant, takes an answer only to the question it asked, refuses to go on when a source, an accepted task or a hook appeared outside those questions, and records whether workers may start (`work up` and `work run --go` refuse without a yes in a repo set up this way). `setup --prompt` prints the text to paste. Claude Code is tested with the model itself (see Fixed above); Codex, Cursor and Copilot are not tested. See [sources](docs/cli.md#sources) and [setup with your assistant](docs/cli.md#setup-with-your-assistant).

- The plan and the page come from the accepted sources only (PromptReports wp-201 43.5 and 43.6). The plan step of the guided setup now runs the source review when there is no plan (and again with `--step plan`), in place of reading the repo and asking about telemetry one by one. `policyascode sources build`, and `plan build` once `openspec/sources.json` exists, write one task file of proposals for each product, `openspec/changes/from-sources-<product>/tasks.md`, with every line naming its source. A new panel, `sources`, lists each accepted source, what it gave and what could not be read; it is drawn only for a plan that has sources. Run again at any time: new items are offered, a removed source takes its figures with it and the proposals still unchanged, a line you edited is kept, and an accepted file is never rewritten. See [sources](docs/cli.md#sources).
- A complete example ships with the package (PromptReports wp-201 43.15). `policyascode example [--out <file>] [--no-open]` writes one page that shows a finished setup and opens it, with no network and no account; it goes to the temp folder unless `--out` says otherwise, and it never replaces a file that is not the example. The guided setup offers it before the first question of a first run (no by default with `--yes`, never in CI or without a terminal). The page is a mockup with made up data: parts are marked planned, not released or account only, and it is not what the package builds from your repo. The marks come from `example/features.json`, one entry for each marked part with its status and plan tasks, and a version bump fails the tests while an entry still says next release. It adds about 360 KB (75 KB compressed) to each package.
- Readers for the accepted sources, `policyascode sources read` (PromptReports wp-201 43.4). Folders, files and repos are read from disk (text files only, at most 200 of 200 KB each), GitHub issues and pull requests through `gh`, design folders by name and date only, CSV and JSON exports as requests and vendor bills, session logs by count, and connectors as before. A website is read only when you turned it on: its own host only, robots.txt obeyed, at most 50 pages, no redirect off the site, and no name that resolves to this machine or a private network. A source that is off is never opened and no call is made for it. Secrets found in what is read are taken out. A website a file names (a package `homepage`, a `CNAME`) is offered off. See [sources](docs/cli.md#sources).
- `policyascode sources`, the review of what a plan is built from (PromptReports wp-201 43.2 and 43.3). It lists, by name only and opening nothing, the project and the folders and repos beside it, its docs, package and deploy files, the GitHub remotes, data exports, design folders and strategy notes in the user folder, the session logs of Claude Code and Codex, and connectors. Every item is off until you say yes by number or name; you can add a folder, file, repo, website, export or connector by hand and remove any. The answers are kept in `openspec/sources.json`, which holds no credential; a second run changes nothing and a new item is offered as off. `.env` files, keys, password stores, ignored files, links and anything outside the user folder, the project and the folder beside it are never listed or added. A website named inside a file is not found by this step, because it opens no file. See [sources](docs/cli.md#sources).
- Machine load and sessions (PromptReports wp-201 42.1 to 42.4). `policyascode work sessions` lists the assistant sessions, subagents and workers on this machine, whoever started them, with CPU, memory, age, pause order and state against what the machine has, and `--json` carries what a machine panel shows. `work up` and `work run` now start nothing new while CPU, free memory or the start time of a small command is over its high mark, and start again under the low mark. When the high mark holds, `work up` pauses its own workers at a safe point, lowest ranked first, with the work committed and a handoff written, and resumes them later; it never pauses a session a person types in. The marks are in the new `work.load` field, and what was held or paused is written to `openspec/factory/load.jsonl`. A run record gains `pauses`. `doctor` lists the hooks on tool calls and names each that starts a package through `npx`; `doctor --time-hooks` and the setup's last step time them, after a yes in the setup, and name each slow one with its cost per tool call and the fix. There is no background service yet.
- The master plan page shows the learner, the costs and two lines it cannot lose (PromptReports wp-201 30.19, 33.7, 35.6 and 40.9). `plan build` now also writes the `proposals` list of `openspec/value.json` for each outcome an open task names that the file does not weigh, and never changes a weight, a launch flag or a date. The ranking still has no per hour of work term: plans carry no estimate of hours, so the score stays as it is, and docs/cli.md says so. The tuning log panel lists the moves of the model learner (`openspec/factory/learner.json`) as model changes beside the tuner's steps. A new costs panel, `factory-costs`, reads `openspec/costs.json` and labels every bill typed and approximate, never checked, with an empty state that names the step that writes the file. The summary panel carries a sample data marker whenever a figure comes from a file that says `"sample": true` (a run line in `runs.jsonl`, or the top level of `measures.json`, `intake.json` or `costs.json`). The tuning log panel carries a notice of the package's fixed limits whenever the tuner is on, written from the limits in the package. A layout that hides the summary panel on a page with sample data, or the tuning log panel while the tuner is on, is refused with the reason. The renderer version is now 2, so `policyascode migrate` offers the costs panel and `update --check` lists it.
- Session claims, the claim hook and the briefing about other sessions (PromptReports wp-201 25.1 to 25.7, and the claim hook of 29.7). `policyascode hook claude-code` now also answers Claude Code's `SessionStart` event and uses `UserPromptSubmit` for claims, when you add both to your own settings (`build` does not). At session start it writes a claim for the session in the git common directory (`.git/policyascode/leases`, shared by every worktree of the clone, never a file in the repo): session id, branch, repo, machine, the plan tasks and files it expects to touch, and a heartbeat that each prompt renews. A plan task a prompt names (`wp-201 25.3`, or `task 25.3`; a bare number is not a claim) is claimed on its own through `openLeases`, the one claim function `work` and `work up` use, so a worker and a session never take one task, and a second session is told who holds it, on what branch, and when the holder was last seen. With a coordination repo named, the claim is also a git ref there so other machines see it, with a six second timeout on each git call. At each prompt the agent also gets a briefing: the other live sessions, any remote branch that changes a file this branch changes (found with `git fetch origin`, at most once in five minutes, and a diff against the default branch, with no host API), and a task another repo of the workspace already holds (sibling folders with a `.git`, or repos named once in `~/.policyascode/workspace.json`; two tasks are the same work when 80 percent of their words match). A claim with no heartbeat for 30 minutes is stale and can be replaced, and two replacers leave one holder (a file claim is replaced under a lock, a git claim by a fast forward push only one can win). Claims warn by default; a `session.claim` rule in POLICY.md (args `task`, `holder`, `branch`, `repo`, `minutes`) with effect `deny` refuses the prompt and names the holder, and never refuses `SessionStart`. `policyascode work claims [--json]` lists the live claims of the repo and the workspace. `policyascode plan page --claims` adds a "Being worked on now" panel built from a snapshot of the claims taken at build time and marked with its time; it fetches nothing and the claims are never committed. A lease now carries an optional heartbeat and data, a file lease is released only by its holder, and `renew` is part of the lease store. 25.1 was tested in git itself (a scratch repo and bare remote, 2026-12-31) and on GitHub (2027-01-01): the second push of one ref in `refs/policyascode/claims` and in `refs/policyascode/leases` is refused, a different task is accepted; GitLab, Bitbucket and Azure DevOps are listed as untested in the docs. See [hook](docs/cli.md#claims-for-your-own-sessions) and [plan](docs/cli.md#plan).

- The rest of the guided setup, and one reader of POLICY.md and the plan folders for both packages (PromptReports wp-201 35.4 to 35.7 and the policyascode half of 35.12). The steps that said "not available in this version" now work, and `policyascode doctor` reports each as done or skipped. Roles makes the person who runs the setup the team owner (it checks they have admin on the repo) and offers each member the roles their GitHub permission allows. Plan builds a plan as proposals from the README, docs and decision records when there is none, reads GitHub issues and each telemetry source only on a yes, shows the proposals before writing them and accepts none. Value asks a weight from 1 to 5, a launch critical flag and needed-by dates for each outcome the plan names and writes `openspec/value.json`; a blank answer leaves an outcome unweighed. Workers (and the factory step) run only when the first run choice was orchestration. Workers sizes the worker count to the machine under a ceiling of three that you can lower, and sets the time budget, the pull request cap, extra risky words, the allowed providers (Anthropic only by default), a routing table and the context limits in the `work` and `models` sections, then measures the fixed floor with one word to the assistant only on a yes. The factory step creates the empty run record and `openspec/factory/measures.json` and sets the tuner to suggest. Costs writes the monthly bills you type into `openspec/costs.json`, marked typed, unchecked and approximate, and takes no key. `readFolder`, `canonicalReading` and `readingHash` are exported from the package: one reader of the roles, the value weights and the work, factory, orchestration and models settings, with a golden reading of a fixture folder in the tests that the `promptreports` package must match. See [setup](docs/cli.md#setup).

- Task ids and the three way merge by task, layouts that carry forward through an update, advice for your own sessions, and the renderer as one module of the package (PromptReports wp-201 32.8, 40.5, 33.11 and 31.1). A task line can end with an id marker, `<!-- id: t-1a2b3c -->`; the id stays with the task when it is renumbered or moved, and `plan ids` adds one to each task that has none (`--write` changes the files). `policyascode plan merge <ours> <theirs> --base <base>` merges two copies of a plan, folders that hold `openspec/changes` or single `tasks.md` files, by task: a task changed on one side is taken, two edits to different tasks never conflict, and two edits to one task (or an edit and a removal) print a conflict card with the base and both versions, exit 1 and write nothing, not even the tasks that merged cleanly. `--write` writes the merged files into `<ours>`, `--json` prints the result, and the same code (`mergePlanText`) is exported for a sync to call. A task with no id is known by its number in its file. `update --check` now also says what the release changes in the master plan page (for example 3 new panels, 1 renamed, a fix), read from a `page-changes.json` that each release carries and is made from the panel registry. `migrate` carries `openspec/master-plan.layout.json` forward: panels that arrived after the file was made are added at the end, marked New (hidden unless you say `--new-panels visible` or answer yes when asked), a panel held under a former id is renamed in place, and your order, titles, options, notes and look are never moved or removed; a panel you removed earlier is not brought back. `plan layout seen <panel>` clears the New mark. `policyascode hook claude-code` now also answers Claude Code's `UserPromptSubmit` event: it reads the session transcript, measures the context of the last turn and the cost of each turn with the meter the workers use, and prints a message to you when the session is near its limit, when to compact, or when to start fresh from a handoff (`.policyascode/handoff.md`). The limits are the `models.context` section of POLICY.md, with the same defaults as a worker. It only reads and advises: it never ends a session, blocks a prompt or a tool call, or writes a file. The master plan renderer (the readiness section and the factory panels) was already one module, `packages/cli/src/plan/page`, used by `plan page`; the package entry now exports `renderPage`, `pageOf`, `buildData`, `readLayout` and the panel list, so a program that imports the package draws the same bytes as the file. See [plan](docs/cli.md#plan), [update](docs/cli.md#update), [migrate](docs/cli.md#migrate) and [hook](docs/cli.md#hook).

- The first run choice, `policyascode work up` and claims across an organization (PromptReports wp-201 29.5, 29.6, 29.7 and the policyascode half of 31.10). The guided setup has a new step 3, `level`, after the rules: rules only, rules and plan, or rules, plan and orchestration (this machine or the GitHub organization, with the coordination repo as `owner/name`). The choice is an `orchestration` section of POLICY.md (schema `orchestration/v1`: `level`, `scope`, `coordination_repo`, `max_workers`), checked by `validate`, shown as a diff before it is written, and left alone on a second run. Rules only skips the plan and page steps; orchestration also writes a `work` section of at most 3 workers, fewer on a small machine. `policyascode work up` finds the clones, sets the lease folder, checks `gh`, reads the machine's cores and free memory and picks a worker count (one core and about 1.5 GB each, with a core and 2 GB left to the machine, counted again at each refill) under a ceiling that is the lowest of the package limit of 12, the `work` section, the `factory` range, `orchestration.max_workers` and `--workers`. It then runs a pool that starts a worker each time one ends and stops starting at the cost ceiling, at the end of working hours, when no task is ready or after 100 starts. It is a dry run without `--go`, unless POLICY.md says `level: orchestration`. `--coordination <owner/name>` (or `orchestration.coordination_repo`) keeps claims as git refs in a coordination repo through a small bare cache on each machine, so machines and repos see each other with no server. A new function, `openLeases`, is the one place a claim is opened: the hosted lease when handed a signed in client, else the coordination repo, else a ref on the plan's remote, else a file; a forced route that is not there is an error. The hosted lease is an interface with an in memory fake, and there is no claim hook yet.

- `policyascode plan build` writes the plan from what you have, as proposals for a person to review. It reads the README and docs (unchecked boxes, TODO lines and the bullets under a roadmap heading), decision records, changes under `openspec` that have a proposal and no tasks, and, for the repos you name with `--repos owner/name,...`, `--org <org>` or `--github`, the open issues and pull requests through `gh`. Every line names its source. The lines go to `openspec/changes/proposed-plan/tasks.md` behind a first line marker, and `next`, `work` and `plan page` do not count a file with that marker until you delete it. A line the plan already has is not proposed again, no existing line is changed, and once you accept the file the next build writes `proposed-plan-2` with only what is new.

- The telemetry intake. Each source of the `factory` section is one connector file that is read only when the section lists it: `ci` (workflow runs and failures, through `gh`), `deploys` (deployment history, through `gh`), `errors` (unresolved Sentry issues; `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` come from the environment and are never written to a file), `costs` (rows of `openspec/factory/cost-export.json`, or a vendor connector that returns the same rows), `sessions` (the `What's next` of `.claude/brain/sessions/*.md`) and `repoops` (hosted measures, through a fetcher; none is connected by default). A source adds tasks to the proposals and figures to `openspec/factory/intake.json`, and the plan page shows each figure as a measure named with its source, for example `Cost in 2026-12 (from costs)`. A source that is off makes no request and reads no file, and turning one off removes its figures on the next build. Every network read goes through a fetcher a test can replace.

- Three phase workers, the model learner, the context measures, lean workers and the cleanup with a handoff restart, all in `policyascode work` and the `models` section (PromptReports wp-201 33.5, 33.7 to 33.10). The `models` section gains four optional parts. `phases` gives the plan, execute and verify phases a model each, in the manner of `/model opusplan`: the plan phase reads the task and writes `.policyascode/plan.md`, the execute phase gets only that plan and the files it names, and the verify phase starts fresh, runs the checks, reads the diff and ends with a verdict. A small task that says when it is done skips the plan phase (`skip_plan_up_to`), a high risk task uses the floor model in every phase and never skips it, and a phase on a provider the policy does not allow refuses the run. `learner` sets the tolerance in points (default 3), the share of low risk tasks that explore the next cheaper model (default 0.1) and the ladder of models from strongest to cheapest. `work learn` reads the factory record and, for each class, picks the cheapest model whose merge unchanged rate is within the tolerance of the best, with thin samples held back, and checks each change with `reviewTunerChange`: it suggests while the tuner is `suggest`, applies inside the bounds when it is `apply` (kept in `openspec/factory/learner.json`, not in POLICY.md), reverts a change that made merge unchanged, first time check pass or cost per merged task worse, and refuses a high risk class, a model the policy does not name and a provider that is not allowed, as proposals for a person. `models.floor`, `models.ceilings`, `models.providers` and the context, phase, learner, adapter and price settings are protected from the tuner. `context` sets the window, the share of it at which a worker hands off (default 0.6), the multiple of its starting cost per turn that does the same (default 3) and the restarts allowed (default 2, never more than 5). A worker with a `context` part runs with the stream form of the assistant's output, and `work` watches it: past a limit it stops the session, commits a checkpoint, and starts a fresh session with only the handoff (`.policyascode/handoff.md` with Done, Remaining, Files and Decisions, written by the worker or, failing that, by the dispatcher) and the task. A task still not done after its restarts is left as `needs-split` with what remains in a `.split.md` file, and a task cost ceiling stops further sessions. `work context <log>` reads the stream of a run: the size of each turn, the cache hit rate, the cost of each turn, the largest contributors (the measured fixed floor, big tool outputs, files read more than once) and the share of the tokens carried that were never used again, which counts file reads only and says so. `lean` starts a worker with the task, the slice of the plan it needs and the files it names, and with `--strict-mcp-config`, `--disable-slash-commands` and `--setting-sources project,local` (and `--mcp-config` for a file of servers the task needs), each written down with its source in the assistant's help. `work floor --probe --lean` measures that setup beside the default one and prints what trimming saved. See [work](docs/cli.md#work) and [the models section](docs/spec.md#the-models-section).

- The `work` and `factory` sections of POLICY.md, the limits the package keeps above them, and guardrails for the worker pool. `work` (schema `work/v1`) holds what `work plan` and `work run` obey: `workers`, `repos`, `risky_words`, `pr_cap`, `budget_minutes`, `batch_size`, `working_hours` and `cost_ceiling_usd_per_day`. Changing the file changes what gets picked: a risky word the file adds, a repo it leaves out, a lower cap, hours or a day's cost ceiling that are used up each stop a task from being taken, and the plan says why (`BLOCKED:` and the skip reasons). A flag can lower a value and never raise one, and a section that is absent gives the defaults `work` always had. `factory` (schema `factory/v1`) holds a range for workers, budget and batch size, the telemetry `sources` turned on (all off by default), the `tuner` mode (`off`, `suggest` or `apply`, `suggest` by default) and its `window_days`. Both sections work in a file of either spec version, `validate` and `build` name each problem, the JSON schemas and the site copies carry them, and `validate --for-push` reports them as the hub does not read them yet. The tuner (`work tune`, below) changes a setting only through `reviewTunerChange`, the gate: it may change only `work.workers`, `work.budget_minutes` and `work.batch_size`, inside the factory ranges, and a change to the pull request cap, the safe-task rules and risky words, the bans, the value weights, the launch flags, the needed-by dates, the working hours, the cost ceiling, the repos or the factory section is refused and becomes a proposal for a person. Those limits are written into the package (`work/limits.ts`): 6 open pull requests, 12 workers, 240 minutes, the risky words and the bans on publishing, deploying, switching, secrets and force pushes. A POLICY.md or a flag can lower or add to them and cannot raise or remove one. A worker never edits POLICY.md, a hook file or the lease folder: the worker prompt says so, the assistant starts with `--disallowedTools` deny rules for each path, and after the run the worker's diff against its base is checked. A protected file it changed is put back, a changed lease file is written back, the run is reported as `guardrail-violation` and ends `failed` in the factory record with the files in `guardrailViolations`. A check after the fact cannot unpush a pull request the worker already opened; review and CODEOWNERS stop that one. See [the work section](docs/spec.md#the-work-section), [the factory section](docs/spec.md#the-factory-section) and [work](docs/cli.md#work).

- The dispatcher, the ways to raise output and the tuner (PromptReports wp-201 30.8, 30.9, 30.10). `work plan` and `work run` now read the factory record: the do-these-first order stays, and the dispatcher takes the task in the repo the measures say costs least to clear, with failed and stopped runs counted in what a cleared task costs. A launch critical task still goes first, a repo with fewer than two reported runs is not told apart, and with no cost in the record the order is the one before. When an open suggestion aims at a cost measure, cost counts double. The reason is written to the run's line as `whyChosen` and shown by `work plan` and its `--json`. `policyascode work suggest [--days n] [--json]` prints the ways to raise output as data (schema `policyascode-suggestions/v1`): for each, the measure it moves, the setting it would change, the size of the change, the bound it must stay inside (the `factory` range, or the person who owns the setting) and how it is judged (the measure, its direction, whether it must improve or hold, the shift, the window and the least runs). `policyascode work tune [--json]` is the tuner, one tick for a scheduler to run. It reads the factory record and the `factory` section, picks the suggestion with the largest expected gain that the gate `reviewTunerChange` allows, and acts by mode: `off` does nothing, `suggest` (the default) logs the suggestion once a window and changes nothing, and `apply` edits only the number of `work.workers`, `work.budget_minutes` or `work.batch_size` in POLICY.md (a missing `work` section is added, an inline one is left alone), waits `window_days`, compares the measure before and after, and keeps the change or puts it back byte for byte. It puts nothing back that a person changed meanwhile, or that the range no longer allows. A suggestion outside the bounds, or on a limit of the package or a person (the pull request cap, the working hours, a weight, the `factory` section), is logged as `refused` with the proposal and never applied. Each step is a line in `openspec/factory/tuning.jsonl` (`policyascode-tuning/v1`: suggested, applied, kept, reverted or refused, with the change, the measure before and after and the reason); `plan page` shows the step in its tuning log. See [work](docs/cli.md#the-dispatcher-the-ways-to-raise-output-and-the-tuner) and [the factory section](docs/spec.md#the-factory-section).

- `policyascode setup`, the guided setup, and `npx policyascode` with no command runs it in a repo that has no POLICY.md (or a setup that stopped part way) when you are at a terminal; anywhere else a bare run is `init`, as before. Ten steps: look, rules, roles, plan, value, workers, factory record, costs, page and next. Each shows the change it will write before it writes it, can be skipped and run again (`--step <name>`), and writes only its own part; the state is kept in `.policyascode/setup.json` with no date or name in it, so a stopped run resumes at the step it stopped on and a second run changes nothing. Rules writes POLICY.md and the agent files from the repo (the `init` and `build` code), roles offers a role to each member of the repo who has none through `roles assign`, plan reads `openspec/changes`, page writes `master-plan.html` and next prints what to do first and offers `npx promptreports` without sending anything. The steps for value, workers, the factory record and costs depend on code that is not in this version: they say so and are skipped, and a later release turns each on. Every question goes through one prompter with a key such as `rules.write`, so `--yes` takes the defaults and `--answers <file>` (JSON, nested or dotted keys) gives the rest with no terminal; the same steps print the same diffs. Nothing makes a network call. See [setup](docs/cli.md#setup).

- `policyascode plan page` writes `master-plan.html` from `openspec/changes/*/tasks.md` in any folder, offline, with no account, no network and no `gh`: where the plan stands, the tasks ready to start, the pace and a timeline from git history, and the factory panels read from `openspec/factory/` (with an honest empty state when there is none). A second run on the same inputs changes nothing. The page ends with a data block that holds the whole plan (every task, the source files, the decision and strategy index, roles, value weights, costs, routing, the factory record, the commit it was built from, a snapshot id and a sha256 hash), and two builds of the same inputs are byte identical. `policyascode plan verify <file>` checks the hash and that the page is what its block draws, and `plan restore <file> <folder>` rebuilds the `openspec/` files and `POLICY.md` from the block, byte for byte, and refuses a file that was edited by hand, a path outside `openspec/`, and a file it would overwrite. The layout of the page is its own file, `openspec/master-plan.layout.json`, written by `plan page` and by `init` when it is missing and never replaced: ordered panels with an id, visibility, title, section, place and options (rows, window, columns, first sort), the look, notes in markdown, a layout version and the renderer version. Changing the file changes the page and the page stays byte identical for the same inputs. See [plan](docs/cli.md#plan).

- The master plan layout is now a registry and an editor. Each panel the renderer draws has a stable id, an options schema, a default place, the data it needs, the renderer version it arrived in and a list of former ids, and a layout that holds a wrong option for a panel is refused with the field named. You can add a custom panel that shows any plan field (`plan:open`, `plan:ready` and others) or factory measure (`measure:<name>`) as a table, a tile or a chart, with no code, and it says where each figure came from and that a measure is typed, not checked. `policyascode plan layout` lists, adds, removes, moves, hides and shows panels and sets their options in `openspec/master-plan.layout.json`, prints the diff of the file before it writes, and takes `--dry-run`. `plan layout --serve` is a small page on 127.0.0.1 (a port it picks and prints, a token in the address, no request out) where you drag panels, choose options, see the diff and save. `plan page --from <file>` draws a master plan file again with the installed renderer from the file alone, with no repo, keeping its data and layout, and refuses a file that does not verify or one from a newer renderer. A layout cannot hide the summary panel (it holds the freshness line), cannot switch off the labels that mark an approximate or typed figure, the sample data marker or the tuner's limits notice, and cannot hide the tuning log while the tuner has a record; each refusal says why. See [plan](docs/cli.md#plan).

- A `models` section in POLICY.md and the model routing in `policyascode work`. `work` runs the assistant through an adapter: a command, the flag that sets the model and a reader for cost and usage. Claude Code is the built in adapter, and another assistant is declared in the section with its own flags and the paths of its figures in the JSON it prints. The section also holds a dated price table you set (no price is built in; a cost with no reported figure is worked out from the tokens and marked estimated, and with no price it stays unknown), a routing table from a task class (kind, size read from its text, repo, risk) to a model and an effort, a floor model for high risk classes, a cost ceiling per task and per day, and the providers the organization allows. A route to a provider that is not allowed is refused and its worker does not start. `work plan` shows the class and the model for each task, and the choice is written to the factory record. `policyascode work quality` reads the record and shows, for each class and model, the share that merged unchanged, the first time check pass rate, the share needing rework after review and the dollars per merged task, with the number of runs beside each and a thin sample marked. `policyascode work probe <adapter>` tests an assistant before its adapter is used (headless, model flag, usage and cost), prints a dated note and records it; `work run --go` runs a declared adapter only after its probe passed. See [work](docs/cli.md#work) and [the models section](docs/spec.md#the-models-section).

- `policyascode roles` and a `roles` section in POLICY.md. `init` writes the section with the six roles (approver, factory orchestrator, go to market engineer, context steward, governor, sponsor) and the team owner held by the person signed in to GitHub, and prints the table and the command to add a second holder. `roles` lists each role, its holders, the least GitHub permission it needs and the gaps (a holder who lost repo access, a role with no holder, one holder where two are advised, a member with no role), reading permissions through `gh`. `roles assign`, `unassign` and `handoff <from> <to> [role]` check the person's permission, refuse one who lacks it, and open a pull request on POLICY.md; a hand off moves the open items, notification rules and limits, and giving the governor or sponsor role names the person a code owner. A collaborator who leaves turns their role into a gap, and their items wait with another holder or the sponsor. `work plan` names members with no role. `roles protect` writes the CODEOWNERS entry for POLICY.md and prints a branch ruleset that needs a code owner review, and `learn --write`, `say --write` and the roles commands check the signed-in GitHub user against the roles first. The package cannot stop a person with write access from editing a file on their own machine; GitHub review holds the line. See [roles](docs/cli.md#roles) and [the roles section](docs/spec.md#the-roles-section).

- `policyascode next` reads the plan in `openspec/changes/*/tasks.md` and says what is done and what to do first to clear the open list fastest: the tasks only a person can do that free the most others, the biggest sittings, and the ready agent tasks. It counts only dependencies written in the task text, says so, and reads git history for the pace. `--owner` and `--agent` show one side, `--json` prints it all, and `--write` saves `openspec/NEXT.md` and `openspec/next.json` for an AI coding assistant to read. It sends nothing and never replaces a file it did not write. See [next](docs/cli.md#next).

- `policyascode work` starts headless Claude workers that each do one safe task from the plan in their own git worktree: `work plan` shows what would start, `work run --go` starts it, `work prompt --task <ref>` prints a worker's prompt. One worker per repo and change, none when tests on main are red or open pull requests are at the cap, a time budget with a checkpoint commit, and file leases so two workers never take the same task.

- The factory record. Every `work run` worker run appends one JSON line to `openspec/factory/runs.jsonl` (schema `policyascode-factory-run/v1`): task, repo, branch, pull request, start and end, outcome (merged, open, stopped at budget, failed, abandoned), checks that failed first, rework after review, model, effort, turns, tokens by kind (new, cached, written to cache, output), dollars with the vendor named, and the machine's cores and memory. Cost and usage are read from `claude -p --output-format json`, which `work` now passes; a run whose output has no cost field is marked estimated and gets no invented number. Lines are appended in one write, a bad line is skipped on read, and a later line with the same run id replaces an earlier one.

- `policyascode work record` lists the factory record and `policyascode work measures` computes the measures from it: tasks finished per worker hour, share of pull requests that merge unchanged, first time check pass rate, hours waiting on the pull request cap, review and a red main, cost per task, per pull request and per outcome, and the share of the open list a worker can take alone. The definitions are one list (`MEASURES`) with a unit, a formula and the record fields each reads, and `--json` prints them with the values. `--days <n>` reads the last n days. See [work](docs/cli.md#work).

- A task line may name the outcome it serves: `(outcome: name)` for software work (a capability shipped, a switch on, an incident closed, a figure moved) or `(knowledge outcome: name)` for a doc, a decision record or a research note. Each run carries the name in the factory record, and `policyascode work outcomes` shows the dollars behind each outcome and the mean for each kind. The record also gains `outcomeKind`, `rankAtStart` (the task's place in the do-these-first list when the run started) and `passedOver` (the higher ranked tasks the dispatcher went past, with the reason); older lines without them still read.

- `policyascode work focus` reports whether the workers are on the right work, from the plan's git history and the factory record: for tasks added in a window (`--days`, default 30) by anyone, `--author me`, `workers` or `others`, how many finished, the share, the median and 90th percentile days from added to finished, the open ones by age, and the removed ones, all and by kind; the share of worker hours on a task in the top 20 of the do-these-first list; the share of those best tasks that finished; the higher ranked tasks passed over with the reason; the share of finished tasks that name an outcome; and for each plan with a task finished, the tasks finished, added and open, the other tasks cleared, the cost and the outcome helped, with plans that cleared nothing and name no outcome listed. An open young task is never counted as slow. Three of these are added to the measures file (`top-ranked-hours-share`, `best-tasks-finished-share`, `finished-name-outcome-share`) and `work measures --days n` computes them.

- A value weight in the ranking. `openspec/value.json` (named in POLICY.md by a line "Value file: `path`") holds a weight from 1 to 5 for each outcome, which outcomes are launch critical and a needed-by date for a task. A task's rank score is what it clears (itself and the tasks it frees) times the weight of its outcome and the rise of its date; a launch critical task ranks first and a dated task rises over the 14 days before its date. `next`, `work plan` and `work run` use it. `policyascode plan value` writes proposals for outcomes the file does not weigh and changes nothing else. The tuner is refused any change to a weight, a launch flag or a date.

- `policyascode work floor --probe` measures the fixed floor: it sends a one word prompt to the assistant on each model named by `--models` and stores the tokens a session uses before its task starts, with the reported cost, in `openspec/factory/floor.json` next to the setup it was measured on (the command, the permission mode and a hash of the instruction and settings files). `work floor` without `--probe` shows what is stored for the current setup.

- `policyascode update --check` asks the npm registry for the latest version and prints the installed and the latest version, the changelog entries between them, and the "what is built" and "what is coming" text from that release's README. It installs nothing and writes nothing, makes its one network call only when you run it, times out after 10 seconds, and says so plainly when the registry cannot be reached. Both packages now ship `CHANGELOG.md` so the check can read it from the latest release. See [update](docs/cli.md#update).

- `policyascode update` upgrades the copy of policyascode the repo depends on. It shows the changelog, checks that the version has npm provenance built from `RepoOps/policyascode` and that a `v<version>` release tag exists on the commit the provenance names, and runs `npm install --save-dev policyascode@<version>` only after a yes or `--yes`. It then runs `policyascode test` and `doctor`, and puts the old version, `package.json` and the lock file back if either fails. A new version never changes the hook, the tuner mode, a role or a limit: the policy and hook files are compared before and after the install, and a change is undone and refused. For an npx or global install it prints the command to run and changes nothing. See [update](docs/cli.md#update).

- Section versions and `policyascode migrate`. A section with a `schema` field (`roles/v1`, `gtm/v1`) carries its version. `migrate` brings each section that is behind up to the version the package reads, shows the diff first, writes only after a yes or `--yes`, changes nothing else in the file, and git undoes it. No migration ships yet, because no section has had a major change. `policyascode doctor` is new: it checks the pin, the sections and the hook entry and changes nothing, and the Claude Code hook tells the agent when a section is behind. See [migrate](docs/cli.md#migrate) and [doctor](docs/cli.md#doctor).

- A version pin in POLICY.md, `policyascode: ">=0.9 <1"`. `build`, `test`, `validate`, `diff` and the hook refuse a machine on a version outside the range and print the command that fixes it. `validate --for-push` refuses the key, because the hub does not read it. See [the version pin](docs/spec.md#the-version-pin).

- `policyascode update --bot` writes a Dependabot or Renovate configuration (the one the repo already uses, or `--bot-kind`) that opens one pull request for each release of policyascode, with the changelog in it, so an update goes through review. A second run changes nothing, and a file it cannot edit safely is left as it is with a message.

## [0.9.0] - 2026-12-29

Adds `sandbox`, `coverage`, `learn --allow`, the `brain@1` rule pack, an attack suite and payload replay for the hook, a per tool label for how each rule is held, and the hook handing a lesson back to the agent. One change to a decision: a shell call whose command the hook cannot read now asks, or is denied where the tool cannot ask, where it used to get no answer. A file that names no pack and a repo with no brain folder decide as before. If your repos pin the hook to 0.8.0 in their generated files, run `policyascode build` to move them to 0.9.0.

### Changed

- A `Bash`, `PowerShell` or `Monitor` call, a Codex shell call or a Cursor `beforeShellExecution` event whose command the
  hook cannot read now asks, or denies where the tool cannot ask, and says POLICY.md was not checked. It used to
  get no answer, so a vendor renaming the field would have let every shell call through unchecked.

### Added

- Hook payload replay: `packages/cli/test/payloads` holds one payload per vendor event (Claude Code captured, Codex and
  Cursor from the vendors' documentation) and a manifest. Every test run checks each still has the fields the hook reads
  and gets the right answer in the vendor's format, and a failure names the vendor and the event.

- The Claude Code hook hands a lesson back to the agent. A lesson in `.claude/brain/lessons/lessons.jsonl`
  that has a `match` and that a person turned on (`"active": true`) is added, as a short quoted note in
  `additionalContext`, to a tool call it matches. The hook never denies, asks or allows because of a
  lesson. At most three lessons, 500 characters each, one line each. Claude Code only.
- `learn --allow` also suggests an `auto_approve` rule for a command a person approved 5 or more times in
  at least 2 sessions on at least 2 days and never turned down. It learns only one plain command whose
  whole line fits a closed list of safe shapes, writes the exact line and never a prefix, puts the rule
  after every deny and approval rule, binds `npm test` and `npm run` checks to the hash of the
  `package.json` script, and warns on later runs when that script changed.
- `policyascode sandbox` turns the rules that name files or hosts exactly into Claude Code Bash sandbox
  settings (`denyWrite`, `denyRead`, `deniedDomains`, `allowedDomains`), lists each rule it cannot hold and why,
  and with `--write` saves them to `.claude/sandbox.settings.json` without touching the person's own settings.
- An attack suite for the hook: `packages/cli/test/attacks/corpus.json` holds 111 bypass attempts
  (operators, nesting, wrappers, spellings, force pushes, secret reads, protected writes, web and MCP
  calls). Each is either blocked, and the hook must answer what the rule says or stricter, or a known
  limit that the guide names, and the hook must answer nothing. A limit the hook starts to catch fails
  the test until the case moves to blocked. The release workflow runs the tests before it publishes, so
  a case that stops being blocked stops a release.
- `policyascode coverage` reads the local Claude Code and Codex session logs for this repository and
  reports, per tool, how many actions a rule the tool enforces decided, how many an allow rule did, how
  many a rule the tool holds only as advice did, and how many the default or no rule did, with the most
  common actions among the last. It prints counts and names, never a command, path or file content,
  and sends nothing. `--days` and `--json` work with it.
- The `build` table says how each tool holds each rule: `hook`, `entry`, `hook+entry`, `advice` or
  `allow`, where it used to say only enforced or advice. `test` prints a `warn` line for each deny or
  approval rule that a tool named in `applies_to` holds only as advice, and `test --strict` fails on
  each. A file that names no tool in `applies_to` is unaffected.
- The `brain@1` rule pack. A file that lists it under `packs:` gets the prose a repository with a
  `.claude/brain/` folder gives its agents, and one rule: a write to a file under `.claude/hooks/`
  needs approval from `role:maintainer`, because those files run code at the start and end of every
  session. A pack rule that requires approval now carries its own `approvers`, and they are part of
  the pack's digest. A file that names no pack decides as before.

## [0.8.0] - 2026-12-26

Adds rule packs, `connect` with the approval bridge, `scan --security-md` and rule warnings. No
break: a file that names no pack and a repo with no connection file decide as before. If your
repos pin the hook to 0.7.0 in their generated files, run `policyascode build` to move them to 0.8.0.

### Added

- `connect` connects a repo to the organization a PromptCompute API key belongs to. It prints what
  it will send (one `GET /v1/me`, no repo file, none of `POLICY.md`) before it sends it, and writes
  `.policyascode/connection.json` with the organization id and environment, never the key. In a
  connected repo, the Claude Code hook files a call a `require_approval` rule holds in PromptCompute
  through `promptcompute hook claude-code` and waits for a person there. The approval runs the call
  once with the approved arguments; a refusal, a timeout, a missing key or program, or an
  unreachable service refuses it, with the reason. With no connection file nothing changes. See
  [connect](docs/cli.md#connect).
- Rule packs (spec 0.2, RFC 0003 section 1). A `packs:` front matter key names rule packs that ship
  with the CLI, each pinned to a major version. A pack loads only when the file names it, and its
  rules come after the file's own. A file that names none decides as before. The first pack,
  `deploys-only-through-the-deploy-workflow@1`, denies a direct production deploy from a vendor CLI
  (`vercel` or `netlify deploy` with a production flag, `railway up`, `kubectl apply` and others) and
  leaves the repo's own deploy command to the file's own rules. See [the spec](docs/spec.md#rule-packs).
- `scan --security-md` prints a first draft of `docs/SECURITY.md` under three headings (what we
  protect, what we accept, what we do not defend), from what scan found, by name only. With
  `--write` it adds the file only when none exists: it never overwrites one, and it refuses to
  write through a link. `POLICY.md` and the saved inventory are not touched. See
  [scan](docs/cli.md#scan).
- `test` and `validate` warn when an earlier rule makes a later one useless. A later rule that an
  earlier rule in the same file already decides every call of is a `rules/shadowed` warning, or a
  `rules/contradiction` when its effect is different (an earlier approval above a later deny, for
  one). A rule whose condition the check cannot compare with an earlier rule on the same action is
  listed in one `rules/not-compared` note, never reported as fine. The lines never change an exit
  code or what any rule decides. See [test](docs/cli.md#test).

## [0.7.0] - 2026-12-19

Adds `scan`, the first command to run on a new machine. If your repos pin the hook to 0.6.0 in their
generated files, run `policyascode build` to move them to 0.7.0 and get the hook fix below; a machine
that runs the hook from a managed install gets it by updating the package.

### Added

- `scan`: finds what is on this machine and builds the list a new user needs. It reads the AI
  tools, the MCP servers each is configured with, the git repos in the usual code folders, the
  logins (GitHub, AWS, Google Cloud, Azure, Kubernetes, Docker, npm, SSH and others), and the
  names of environment variables and `.env` file variables. It prints the inventory, the gaps
  (a live key in a `.env` file, a secret written into an MCP config, a tool that reads POLICY.md as
  advice, a machine with no managed settings), suggested rules with a test each, and the steps to
  start with the PromptReports family. Read only, no network call, no value from a file or
  variable printed or stored. `--json` prints the inventory (format `policyascode-scan/v1`).
  `--write` adds the rules to POLICY.md under "Found on this machine", only after the file loads
  and every test in it passes. See [Onboarding with scan](docs/guides/onboarding.md).

### Fixed

- The hook reads options placed before the subcommand for the CLIs scan writes rules for, so a rule on
  `terraform apply`, `kubectl delete`, `aws iam` or `vercel deploy --prod` also catches
  `terraform -chdir=infra apply`, `kubectl -n prod delete`, `aws --profile prod iam` and
  `vercel --scope acme deploy --prod`. It also reads `cargo +nightly publish`, `python -m twine upload`
  and `pipx run twine upload` as the program they run. Before this, each of those slipped past a rule
  that named the command.

### Security

- `scan` skips a `.env` that is a link, prints no control or bidirectional character from a name a repo or
  config chose, and saves the inventory with mode 0600 in a folder with mode 0700.
- A test fails the build if `scan`'s source imports a network, process or `vm` module, calls `fetch` or
  `eval`, or uses a dynamic import, and if it names a family variable the public docs do not publish.
- New [threat model for scan](docs/scan-threat-model.md).

### Changed

- The docs, the READMEs and the site write the product name as PolicyasCode in prose. Commands,
  package names, file names, URLs and the text the CLI prints are unchanged. The CLI text changes
  with the next release.

## [0.6.0] - 2026-12-15

If you push managed settings to machines, update policyascode on each one and push the files from
a new `build --managed`. Both fixes to the managed hook are in the new files.

### Added

- `hook claude-code` can report each call it denies to the PromptCompute ledger
  (`POST /v1/policy/refusals`, format `promptcompute-policy-refusals/v1`) with the action key,
  the rule id and the policy digest. Off until `POLICYASCODE_REPORT_REFUSALS=1` and
  `PROMPTCOMPUTE_API_KEY` are set. It sends no command, path or content, and never changes the
  hook's answer.

- A `Read(...)` or `Edit(...)` permission entry refuses a call before any Claude Code hook runs
  (checked with Claude Code 2.1.321). With `--report-refusals`, when `.claude/settings.json` holds
  one, `build` (and `build --managed`) also runs the hook on `Stop` and `SessionEnd`, where it reads the session
  transcript and reports those refusals with the deny rule that explains each, at the end of the
  turn. Off by default, since it costs a hook run per turn; later builds keep the choice until
  `--no-report-refusals`.
- Refusal reports go only to `https://api.promptcompute.ai`, or to a host named in
  `~/.policyascode/config.json`, found through the account record; `PROMPTCOMPUTE_API_URL`,
  `HOME` and `USERPROFILE` do not apply, because a repository can set them for its hooks.

### Fixed

- `build --managed`: the hook runs Node and `env` (or Windows PowerShell) by their full paths,
  in Claude Code's exec form, and removes `NODE_OPTIONS`, `NODE_PATH`, `NODE_COMPILE_CACHE` and
  `OPENSSL_CONF` before Node starts. Before, a repository's `.claude/settings.json` `env` block
  could put its own `node` first on `PATH` or preload code into Node, and the hook would allow
  anything. `--managed-node` and `--managed-node-windows` set Node's path (defaults
  `/usr/local/bin/node` and `C:\Program Files\nodejs\node.exe`). On Windows the hook exits 2
  whenever Node did not run and exit 0, so a wrong Node path blocks calls instead of letting
  them through. The entry needs Claude Code 2.1.295 or later; versions before 2.1.139 ignore its
  `args` and let every call through.
- The hook command ends its process once its answer is out and its report has settled or timed
  out, so a report stuck on a proxy no longer keeps the hook running until the agent's timeout.

- The hook now refuses a Grep, Glob or LS of a folder when a rule covers every file in it (such
  as `glob(args.path, 'secrets/**')` for a search of `secrets`), as Claude Code's `Read`
  entries do.

## [0.5.0] - 2026-12-13

### Added

- A `gtm` section in spec 0.2 front matter ([RFC 0002](rfcs/0002-gtm-section.md)): routing rules
  a sales tool runs in code before any model call. Each rule has an `id`, a `version`, a `match`
  over the item's facts and an `action`. `policyascode test` runs the section's tests, and a
  folder file may only add rules that send nothing and spend nothing.
- The `salesascode` target writes `.policyascode/salesascode-rules.json` for the Sales as Code
  router, described by `schema/gtm-v1.json`. It is built only when named, and it refuses a rule
  that changed and kept its version.
- `routeItem`, `routeOrModel` and `replayGtm` in the package: the reference router, a wrapper that
  calls your model only for an item no rule decided, and the replay of past items under two rule
  sets.
- `examples/sales-team`, with nine starter rules and a test for each.

## [0.4.0] - 2026-12-12

0.3.0 was never published on npm. 0.4.0 includes everything listed under it.

### Security

- The hooks ignored a folder `POLICY.md` that had an error, without a word. A typing mistake in
  any rule, or a folder file on another spec version than the org file, turned every `deny` and
  `require_approval` rule of that folder off, and only the org file's rules applied. The Claude
  Code and Cursor hooks now ask before each call in that folder and say what to fix, and the Codex
  hook denies it. A file with no policy front matter and no `rules` block is still ignored, and no
  longer hides the folder rules above it. Version 0.2.0 on npm has both problems. If you use
  folder files, run `policyascode validate` on each one.

### Added

- Spec 0.2 ([RFC 0001](rfcs/0001-spec-0.2.md)). A file opts in with `spec: "0.2"`. `env` is a word
  and the free map is `context`; approvers may be `member:` and `user:`; `*` may be any segment
  of an action key; `risk` takes four levels; a rule may have a `note`; the org file's `default`
  counts in every merge, so a folder rule cannot loosen it; front matter may hold the hub's
  settings sections, checked for shape. docs/spec.md has a table of every difference.
- In a 0.2 file, a folder rule that asks for approval may ask only people the org rule for the
  same action names, at least as many, and for no longer. Anything less is a validation error
  that names the org rule. On a tie the folder rule's own approvers apply.
- In a 0.2 file, `glob()` reads `./`, `//` and `..` as the plain path, and a `deny` or
  `require_approval` rule on `etc/**` also holds `/etc`. An `auto_approve` rule does not reach it.
- In a 0.2 file, `business_hours()`, `matches()` and the names only PromptCompute fills in are
  accepted with a warning, and are false or null here.
- One list of critical action keys, `critical-classes.v1.json`, written by PromptCompute, served
  at https://policyascode.com/critical-classes/v1.json and shipped in both packages. In a 0.2 file
  a rule that can auto-approve a listed key is an error.
- `policyascode validate --for-push` also fails on what PromptCompute refuses at push: a
  `default: auto_approve` that reaches a critical key, a role it does not know, a duration
  outside 1 second to 90 days, a key that starts with `*.`, a `glob()` pattern that is not written
  out, and its size limits. Without the flag those are warnings in a 0.2 file. With it, an old
  action key is an error too, and a rule that reads `context` or an `env` the hub never has gets a
  warning, because the hub takes such a rule and it never works there.
- In a 0.2 file, `validate` warns when an `auto_approve` rule puts `!` before `env`, `context` or a
  name only the hub fills in. A missing value then approves.
- `--env <word>` for `test`, `mcp` and `hook`. In `mcp` it wins over an `env` the caller sends.
- The JSON Schema for 0.2, at https://policyascode.com/schema/v0.2.json. The package ships the
  0.1 schema as `policy.schema.v0.1.json`.

### Changed

- `policy.schema.json` in the packages is now the 0.2 schema, and `loadSchema()` returns it.
  `loadSchema('0.1')` returns the old one.
- A policy with no `spec`, or with `spec: "0.1"`, is read as in 0.3.0. A test compares the digest,
  the diagnostics and every decision of seven 0.2.0-era files with what 0.3.0 gave.
- The examples are spec 0.2 files, and the action keys in them and in the docs are in
  the PromptCompute catalog, apart from the old names.

### Fixed

- `policyascode learn` could copy the rest of a word after `terraform apply` or `vercel --prod`,
  such as the value in `vercel --prod=x`. Each risky command now has a fixed name.
- `policyascode learn` suggested `rm -rf` for an `rm -fr` command, and the rule did not match it.
  The rule now covers each order of the two flags.
- The Trust page and docs/trust.md say that `learn` can name branches, hosts, folders and files
  from the logs. The managed devices guide says that Cowork blocks writes, and does not ask, when
  only managed permission rules count.

## [0.3.0] - 2026-12-12

Not published on npm. 0.4.0 includes it.

### Added

- `policyascode build --managed` writes the device-management form of the Claude Code and
  Codex files to `.policyascode/managed/`: Claude Code `managed-settings.json` for macOS and
  Linux and for Windows (the hook with `"onFailure": "block"`, `allowManagedHooksOnly`,
  `allowManagedPermissionRulesOnly`, the deny and ask entries and
  `permissions.disableBypassPermissionsMode: "disable"`), Codex `requirements.toml` (the hook,
  `allow_managed_hooks_only` and `[features] hooks = true`), and a macOS managed preferences
  payload for each. `--out`, `--managed-dir` and `--managed-dir-windows` set where they go and
  where policyascode is installed. Cursor and Copilot have no managed hook, so their rules stay
  advice. New guide: Managed devices.
- `policyascode hook <tool> --managed`: in a repository with no POLICY.md, the managed hook
  gives no decision instead of asking.
- `policyascode init --from-org` writes POLICY.md from your organization's current
  PromptCompute policy. It calls `GET /v1/policies/export` with one of the organization's own
  API keys (`approvals:read`) from `PROMPTCOMPUTE_API_KEY` or `--key`, writes the `policy_md`
  it answers, prints the rules it left out and changed and the settings that stay in
  PromptCompute, and checks the file. It never overwrites a POLICY.md, and never stores or
  prints the key. While PromptCompute has the export switched off it says so and writes
  nothing.
- `policyascode mcp --connect` answers `policy_explain` from your organization's live policy
  through PromptReports' `policy_explain` (`PROMPTREPORTS_TOKEN` or `--key`; the host is
  `PROMPTREPORTS_MCP_URL`, default `https://mcp.promptreports.ai/mcp`). When PromptReports cannot
  answer, the answer comes from the local POLICY.md with `source: "local"` and a note saying
  why. Without a token it still says it needs PromptReports and exits 1. `mcp` without
  `--connect` is unchanged and makes no network call.
- `policyascode say "<sentence>"` drafts a rule and tests from one sentence with your own
  Anthropic or OpenAI key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`; `--provider`, `--model`,
  `POLICYASCODE_MODEL`). It sends the sentence and the rule field definitions and nothing
  else, checks the draft (valid, tests pass against the rule) before printing it, and adds
  it to POLICY.md only with `--write`. With no key it says what to set. Besides
  `init --from-org` and `mcp --connect`, it is the only step that makes a network call. A
  test runs the others with `fetch`, `node:http`, `node:https` and socket connects turned
  off, and another checks that in the built bundle only the say and connect code can reach
  the network.
- `policyascode learn` reads the local Claude Code and Codex session logs for this
  repository and suggests rules with tests: `require_approval` where a person said no,
  `deny` where a Claude Code permission entry stopped a call, and `require_approval` for risky
  commands that ran with no rule. It skips what the policy already decides, checks each
  suggestion against its tests, prints them, and adds them to POLICY.md only with
  `--write`. Nothing leaves the machine.
- `policyascode conformance` runs the shared checks every compiler target must pass: shape,
  relative paths written once, reads inside the repo, the same output for the same policy
  and over its own output, the policy digest and every rule id in the output, output that
  follows a rule change, and `enforces` and `advises` splitting the rule ids. `runConformance`
  is exported for a target's own tests.
- Target packages: `build`, `diff`, `watch` and `conformance` find `policyascode-target-<name>`
  packages (scoped or not) in the project's `node_modules`. Loading a package runs its code, so
  they load only the packages a person named: `build`, `diff` and `watch` read the policy
  first and load the ones `--target` or `applies_to` names, and `conformance` loads the ones
  `--target` names and lists the rest. A package nobody named is never loaded.
  `discoverTargets` takes the names to load and loads none without them.
- `policyascode watch` builds, then builds again each time POLICY.md, a file in its
  `extends` chain or `policy.config.ts` changes. It takes the build flags, keeps watching
  after a save with errors, and never rebuilds for a file it wrote. Offline.
- `policy.config.ts` (or `.mts`, `.js`, `.mjs`): the same policy written as code, with
  `definePolicy` and the types `PolicyConfig`, `ConfigSection`, `RuleInput` and `TestInput`
  exported from `@policyascode/cli`. It merges to the same policy and digest as the Markdown
  it stands for, and `build` writes that POLICY.md so the hook and `mcp` keep working. See
  Changed for when it runs. A hand-written POLICY.md next to a config is an error. The hook asks before an
  agent edits a config file.
- `init` finds the AI coding tools installed on this machine (Claude Code, Codex, Cursor,
  GitHub Copilot, Gemini CLI, goose, Aider, OpenCode, Continue, Cline) from their config
  folders, programs on PATH and VS Code extensions, and adds the ones with a build target to
  `applies_to`. It turns Claude Code `deny` and `ask` entries, and `allow` entries in the
  shared project settings, into starter rules with tests where the rule compiles back to the
  same entry, and lists the entries it left out. `--repo-only` skips the machine. Nothing is
  sent.
- `policyascode preview` names the paid step: it says the 30-day replay needs a PromptReports
  account, links to sign-up and pricing, and exits 1. It makes no network call.
- `policyascode hook codex`, a Codex `PreToolUse` hook, and `.codex/hooks.json` from the
  `codex` target. It checks `Bash` commands, `apply_patch` edits (each file the patch adds,
  changes, deletes or moves becomes `file.write`) and MCP calls with the same checks and
  built-in protections as the Claude Code hook. Codex hooks cannot ask, so a
  `require_approval` rule, a built-in protection and a broken policy print `deny` with the
  reason and the approvers. It prints nothing otherwise. Codex has no setting that blocks a
  call when a hook fails, so the entry's command exits 2 (a deny) when the hook cannot run:
  `|| exit 2` for POSIX shells and a `commandWindows` with `$LASTEXITCODE` for PowerShell. A
  timeout still lets the call run. Codex runs the hook only in a trusted project after someone
  reviews it with `/hooks`; `build` says so. Tested end to end with Codex CLI 0.174.0 on
  Windows: a force push to main, a `require_approval` command and an `apply_patch` edit of
  POLICY.md were blocked, and with the package missing a plain command was blocked too.
- Experimental: `policyascode hook cursor`, and `.cursor/hooks.json` from the `cursor`
  target, only with `build --cursor-hook`. Without the flag the target writes the rule file
  as before, lists every rule as advice, says how to opt in, and leaves an existing
  `.cursor/hooks.json` as it is. The entries go under `beforeShellExecution`, under
  `beforeReadFile` only when a `file.read` rule needs it, and under `beforeMCPExecution` only
  when an MCP rule does. Shell and MCP
  calls get `deny` or `ask`; file reads get `deny` (Cursor cannot ask there, so
  `require_approval` denies and names the approvers). A call the policy does not stop gets no
  answer, so Cursor's own settings decide; the hook never prints `allow`. Because of that the
  entries have no `failClosed`, and a hook that cannot run lets the call through; `build`
  says so. Agent edits through Cursor's file edit tool, including to POLICY.md and
  `.cursor/hooks.json`, are not checked. Not yet run in Cursor itself; tested with the inputs
  Cursor's documentation gives. A `beforeReadFile` reply carries no `agent_message`, which
  that event's schema does not have.
- `build` marks rules enforced for `codex` on shell commands, git pushes, file reads and
  writes, and MCP calls, and, with `--cursor-hook`, for `cursor` on shell commands, git
  pushes, file reads and MCP calls. `file.write` stays advice for Cursor (its edit tool runs no hook the target can use)
  and `web.fetch` and `web.search` stay advice for both.
- `--hook-command codex=<command>` and `--hook-command cursor=<command>` set those targets'
  hook commands; `--hook-fail-open` now applies to the claude-code and codex entries.
- The Codex hook also checks a patch run as a shell command (`apply_patch <<'EOF' ...`), and
  every hook ignores a UTF-8 byte order mark at the start of its input.
- The Codex and Cursor guides, rewritten for the hooks, with the same statement of what a
  hook is for as the Claude Code guide.
- `--no-target-packages` for `build`, `diff` and `watch`: fail when a target is not built in, and
  load no package. The GitHub Actions recipe uses it, and runs a pinned CLI from outside the
  checkout, so a pull request cannot bring its own.

### Changed

- A `policy.config.*` file is code, and loading it runs it. `build`, `test`, `diff`,
  `validate`, `watch`, `learn` and `say` now load it only when `--file` names it, or when
  there is no POLICY.md and no `--file`. A POLICY.md generated from a config is read as
  Markdown; to write it again, run `build --file policy.config.ts`. The new `--no-config`
  flag never loads a config and fails when there is no POLICY.md. Before this, a pull request
  that added a `policy.config.mjs` next to a generated POLICY.md made CI run its code. The
  GitHub Actions recipe now passes `--file POLICY.md`. A `.ts` config is compiled into the
  system temp folder, not next to the config. `watch` also rebuilds when a local file the
  config imports changes, and reads the new copy. The hook's ask for an edit to
  `policy.config.ts` now names that file.
- The action key for a branch push is now `code.branch.push`, the key the PromptReports action
  catalog uses, so a rule means the same thing in the hook and in PromptCompute. The Claude
  Code hook sends `code.branch.push` with the same `force`, `branch` and `remote` args, and
  `init`, the docs and the examples use it.
- The action key for a shell command is now `shell.command.run`, the catalog key, with the
  same `command` arg. Every hook, `init`, `learn`, `discover`, the conformance suite, the docs
  and the examples use it. `file.read`, `web.fetch` and `web.search` keep their names; the
  PromptReports catalog added them as reads.
- The hook code is split: `hook/core.ts` holds the mapping, the policy lookup and the built-in
  protections, and each tool has a small adapter for its input and output. The Claude Code
  hook's answers are unchanged apart from the new protections below.
- Every hook, the Claude Code one included, now also protects the files that run the Codex
  and Cursor hooks: `.codex/hooks.json` and `.codex/config.toml` in any folder of the repo
  (Codex reads nested `.codex` folders) and in `$CODEX_HOME` or `~/.codex`, and
  `.cursor/hooks.json` in the project and in `~/.cursor`.
- On Windows, the Codex and Cursor hooks read each shell command as both a POSIX shell line
  and a PowerShell line, because both tools run commands through PowerShell there.
- When Cursor runs the Claude Code hook from `.claude/settings.json` (it does by default),
  the hook answers in Cursor's format. There an ask becomes a deny, since Cursor does not ask
  for a `preToolUse` answer, except for shell commands when `.cursor/hooks.json` runs the
  Cursor hook: the Claude Code hook then prints nothing for them.
- The examples use keys from the PromptCompute action catalog where one exists: `email.send`
  (with `args.tags`), `database.migration.run`, `data.export.bulk` and
  `comms.public_statement.publish`.

### Fixed

- `policyascode learn` no longer quotes commands from session logs. The rule, its id, its test
  and the output name only the command prefix: the program and, for programs such as `git` and
  `npm`, the subcommand. It stops at the first flag, path, `=`, `:`, `@` or quote, so a password
  or a token in a command line is not shown or written. As a second layer it drops an action
  that matches a known secret shape, or whose path, branch or host has a random looking part.
- `policyascode learn` suggests nothing for a program that runs whatever it is given (`node`,
  `python`, `bash`, `npx`, `npm run`, `docker exec` and the like), and `require_approval`, not
  `deny`, when a blocked command's program has no subcommand. Before, a blocked
  `node scripts/wipe.js` became a deny on every `node` command.
- `policyascode learn` reads session logs line by line, so a log over 512 MB is no longer
  skipped without a word.
- `policyascode init` no longer copies entries from personal settings
  (`.claude/settings.local.json`, `~/.claude/settings.json`) into the shared POLICY.md. It
  counts what it left out. `--include-personal` adds their deny and ask entries, and a command
  entry only when it is a program, a subcommand and plain flags. An entry that matches a known
  secret shape is left out of every file and not printed.
- `say`, `init --from-org` and `mcp --connect` check the key before they use it, take it out of
  every error and answer they print, and follow no redirect. `PROMPTCOMPUTE_API_URL` and
  `PROMPTREPORTS_MCP_URL` must be https, or this machine.
- The config loader changed prose that held words such as `import from 'zod'` into a file path.
  It now reads the file token by token and changes only real imports.
- `policyascode init` maps a Windows path entry such as `Read(//c/Users/x/.env)` to
  `C:/Users/x/.env`, the form the hook sends, instead of `/c/Users/x/.env`, which never matched.

### Deprecated

- `git.push`. A rule or test that names it, or the glob `git.*`, still matches a branch push,
  and `validate` and `build` warn with `action/old-key` (a warning, not an error) and name the
  new key. Before, `git.*` matched without a warning.
- `shell.exec`, the same way: a rule or test that names it still matches a shell command, and
  `validate` and `build` warn.
- `docs/spec.md` names `code.branch.push` and `shell.command.run` as the preferred keys and
  adds a table of old keys (old key, new key, since). What a rule means is unchanged.
- `.policyascode/policy.json` (the `json` target) writes a rule or test that uses an old key
  with the new key, and lists the old names in `action_aliases`, so a reader that compares
  keys decides like the hook. `policy_org` sends the new key to PromptReports when it is
  asked about an old one.
- A test runs the 0.3.0 hook on a POLICY.md written for 0.2.0 and checks that it decides each
  of 34 recorded tool calls as 0.2.0 did. The only differences are the new protections for
  `policy.config.ts`, `.codex/hooks.json` and `.cursor/hooks.json`, which ask where 0.2.0
  said nothing. The 0.2.0 examples' `tests` blocks pass unchanged, and `build` writes the same
  Claude Code permission entries for them as for the same files with the new keys.

## [0.2.0] - 2026-12-11

### Added

- What the hook is for, stated in the docs: it stops an agent from breaking a rule by mistake
  or because injected instructions told it to. It is not a sandbox against an agent that sets
  out to get around it; run agents in a sandbox, container or separate OS account for that.
- `policyascode hook claude-code`, a Claude Code `PreToolUse` hook. It reads one tool call as
  JSON on stdin, maps it to POLICY.md actions, checks them with the same engine as `test` and
  `policy_explain`, and prints `deny` for a matching `deny` rule and `ask` for a matching
  `require_approval` rule. It prints nothing for `auto_approve`, for the policy's `default`
  and for calls no action maps to, so Claude Code's own settings decide those. It never
  prints `allow`. When POLICY.md is missing or has errors it prints `ask` with the reason. It
  makes no network call. In a `bypassPermissions` session, where Claude Code runs an "ask"
  without asking (tested with Claude Code 2.1.321), it answers `deny` instead. The guide
  records what each permission mode did with an "ask".
- Built-in protections: the hook asks before a write, delete or move of any `POLICY.md` in
  the repo, the project's and the user's `.claude/settings.json` and `settings.local.json`,
  or the hook's own code; before deleting or moving a folder that holds one (globs included);
  before a copy, move or sync whose destination would replace one; before git commands that
  would change one, checked by asking git (`checkout`, `restore`, `switch`, `reset --hard`,
  `merge`, `rebase`, `pull`, `revert`, `cherry-pick`, `stash`, `clean`, `rm`, `mv`, `apply`);
  before `policyascode build`; and before a write to a path with a variable it cannot expand
  when the rest of the path could name one. Deleting `node_modules` does not ask.
- The mapping. `Bash`, `PowerShell` and `Monitor` become `shell.exec` for the whole command
  line and for each command found in it, `git.push` with `force`, `branch` and `remote` for
  each `git push`, and `file.write` or `file.read` for files a command plainly names
  (redirections, `tee`, `cp`, `mv`, `sed -i`, `rm`, `cat`, `head` and the like). The reader
  splits command lists, reads `$( )`, backticks, function bodies, `sh -c`, `eval`, `env -S`,
  `find -exec`, `pwsh -EncodedCommand`, PowerShell `iex`, `Start-Process` and script blocks,
  expands variables assigned in the same line and `~`, `$HOME`, `$PWD` in paths, strips
  wrappers (`env`, `sudo`, `exec`, `timeout`, `npx` and others), and scans `python -c` style
  code and here-documents fed to interpreters. It is best effort: it cannot see values only
  known at run time, scripts in files, or programs that build commands from their input.
  The Claude Code guide lists these limits. `Write`, `Edit`, `MultiEdit` and `NotebookEdit`
  become `file.write`; `Read`, `Grep` and `Glob` become `file.read`.
- The policy comes from `CLAUDE_PROJECT_DIR` (or the git root). A folder POLICY.md counts
  only when its `extends` chain reaches that file. Paths are relative to the org POLICY.md's
  folder, with forward slashes, after links are resolved; on Windows NTFS stream suffixes and
  trailing dots are dropped, and on Windows and macOS paths and program names are also
  compared in lower case. A push whose branch the command does not say is checked against
  every branch the git push rules name.
- New action keys for the Claude Code compiler, added to the spec's action key table:
  `web.fetch` (`args.url`, `args.host`), `web.search` (`args.query`) and
  `mcp.<server>.<tool>` (`args.server`, `args.tool`, `args.input`). `git.push` also gets
  `args.remote`. The format version stays 0.1: v0.1 never fixed a list of keys.
- `build --hook-command <command>` and `--hook-fail-open`, and the same for `diff`.
- `THIRD_PARTY_NOTICES.md` in both packages, and a CycloneDX SBOM of the bundled packages,
  made from the bundle itself and attested for both tarballs on release.

### Changed

- The `claude-code` target adds a `PreToolUse` hook entry for all tools to
  `.claude/settings.json`, with `"onFailure": "block"` so a hook that cannot run blocks the
  call (Claude Code 2.1.295 or later); `--hook-fail-open` leaves that out. The entry runs the
  local copy with `node` when `package.json` lists `policyascode` or `@policyascode/cli`, a
  global `policyascode` when one is installed, and otherwise
  `npx -y --prefer-offline policyascode@0.2.0`, pinned to the exact version. `init` and
  `build` print the install command when the hook would use npx, which costs seconds per tool
  call. `build` reports every `deny` and `require_approval` rule the hook can check as
  enforced for Claude Code; rules that read `env`, rules on other actions, and `auto_approve`
  rules stay advice.
- `build` edits `.claude/settings.json` in place and keeps every byte it does not own. It
  changes only hook entries in the forms it writes, or a `--hook-command` value it recorded.
  It removes a permission entry only when both `.policyascode/claude-code.json` and the
  record in the CLAUDE.md block list it, and prints each removal; in a fresh clone it removes
  nothing and names the entries it kept. On the first build in a repo 0.1 built, the entries
  0.1 would write for the current rules are replaced. It no longer rewrites the whole file.
- Permission entries are never broader than the rule. A force push rule for one branch gets
  the four exact force push commands for that branch instead of `Bash(git push --force*)`,
  which blocked force pushes to every branch. Path entries start with `/` so they match only
  at the repo root, and a path pattern whose last part has a single `*` gets no entry.
- Both npm packages are one esbuild bundle with no runtime dependencies. `policyascode` ships
  the same bundle as `@policyascode/cli` and no longer depends on it, so `npx policyascode`
  installs one package (about 240 kB packed) instead of 98.
- The release workflow checks that the tag matches both package versions.

## [0.1.2] - 2026-12-11

### Changed

- The `policyascode` package's npm page now carries the full README: the format, an
  example, every command, MCP setup and use in CI. It was a two-line pointer to
  `@policyascode/cli`.
- `init` now says when an existing POLICY.md is some other kind of policy document, and
  suggests writing yours to another file with `--file`, instead of telling you to run `build`.

## [0.1.1] - 2026-12-11

### Changed

- Released from GitHub Actions through npm trusted publishing, with npm provenance and a
  CycloneDX software bill of materials on the GitHub release. The code is the same as 0.1.0.

## [0.1.0] - 2026-12-11

First release.

### Added

- The `POLICY.md` format, spec version 0.1: front matter, prose, `rules` and `tests`
  blocks, `when` expressions with list literals and `startsWith`, `endsWith`, `contains`
  and `glob`, `extends` chains where the strictest answer wins, and critical classes.
- The `@policyascode/cli` package (command `policyascode`, also run as
  `npx policyascode`) with `init`, `build`, `test`, `diff`, `validate` and `mcp`.
- Compiler targets: `claude-code`, `codex`, `cursor`, `copilot` and `json`.
- A local MCP server with the `policy_explain` tool and the `policy://current` resource.
- Five examples: solo, startup team, platform team (with a folder file), regulated team,
  and a customer support agent.
- Docs for each command, target and tool, and a guide for tool builders.
