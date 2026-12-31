---
title: POLICY.md spec v0.2
description: The POLICY.md file format, version 0.2, and how it differs from 0.1. Front matter, prose, rules blocks, when expressions, tests blocks, merging and critical classes.
order: 1
section: Reference
---

This page defines the `POLICY.md` file format. It is the reference for the PolicyasCode CLI
and for any tool that reads the file on its own. The words "must", "must not" and "should"
mean what RFC 2119 says they mean.

It describes version 0.2, which the CLI reads from 0.4.0. A file that says `spec: "0.1"`, or has
no `spec`, is read as 0.1. [What changed in 0.2](#what-changed-in-02) lists every difference.

## Layout

A `POLICY.md` is a Markdown file with optional YAML front matter. It has three kinds of
content:

1. Front matter, between `---` lines at the top of the file.
2. Prose: all Markdown outside a `rules` or `tests` block.
3. Fenced code blocks with the info string `rules` or `tests`.

````md
---
policy: example
spec: "0.2"
default:
  effect: require_approval
  approvers: [group:eng]
---

# Example policy

## Git

Never force push to main.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
```

```tests
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
```
````

The file is named `POLICY.md`. A repo has one at the root (the org file) and may have more
in folders (folder files); see [Merging](#merging-and-tighten-only).

## Front matter

| Key | Type | Required | Notes |
|---|---|---|---|
| `policy` | string | yes | Name of the policy. Shown in the header of every managed block. |
| `applies_to` | list of target names | no | Targets to build, such as `[claude-code, codex]`. |
| `extends` | string | no | Path to a parent `POLICY.md`, relative to this file. |
| `default` | rule without `id` and `match` | no | The rule used when no rule matches. Org file only. |
| `spec` | string | for 0.2 | Format version: `"0.2"` for this version. A file without it is 0.1. Every file in an `extends` chain must use the same version. |
| `agent_policy`, `spend`, `request_conditions`, `client_trust`, `toolsets`, `egress_hosts`, `critical_classes` | settings | no | Settings the hub (PromptCompute) applies. See [Settings sections](#settings-sections). Since 0.2. |
| `gtm` | map | no | Routing rules a sales tool runs before any model call. See [The gtm section](#the-gtm-section). Since 0.2. |
| `roles` | map | no | Who holds each of the six roles of a factory, and who is the team owner. See [The roles section](#the-roles-section). Any spec version. |
| `work` | map | no | What `policyascode work` obeys: workers, repos, risky words, the pull request cap, the time budget, the batch size, working hours and a cost ceiling a day. See [The work section](#the-work-section). Any spec version. |
| `factory` | map | no | What bounds the tuner: ranges, telemetry sources, the tuner mode and its window. See [The factory section](#the-factory-section). Any spec version. |
| `orchestration` | map | no | The first run choice: rules only, rules and plan, or rules, plan and orchestration, and for orchestration this machine or the GitHub organization. See [The orchestration section](#the-orchestration-section). Any spec version. |
| `policyascode` | string | no | A version range the package must be in to read this file, such as `">=0.9 <1"`. See [The version pin](#the-version-pin). Any spec version. |
| `models` | map | no | Which assistant `work` runs, a dated price table, the routing table from a kind of task to a model, a floor model, cost ceilings and the providers allowed. See [The models section](#the-models-section). Any spec version. |
| `packs` | list of strings | no | Rule packs the CLI ships, each pinned to a major version, such as `deploys-only-through-the-deploy-workflow@1`. See [Rule packs](#rule-packs). Since 0.2. |

Because `policy` is required, a file needs front matter to pass validation. A folder file must
not set `default`; it inherits the org file's.

### Settings sections

These hold settings for a whole organization, next to its rules. The hub applies them when the
file is pushed. A tool that reads the file locally must check that each has the right shape, may
ignore what it says, and must not let it change a decision.

| Section | Holds |
|---|---|
| `agent_policy` | The MCP servers and tools agents may use, and what needs approval. |
| `spend` | What an agent may spend, and for whom. |
| `request_conditions` | The device, network and hours a request may come from, by action. |
| `client_trust` | Which apps may sign members in. |
| `toolsets` | `toolset/v1` documents. |
| `egress_hosts` | The hosts each agent or workflow may reach. |
| `critical_classes` | Read only: the [critical key list](#critical-classes). The hub refuses a changed one. |

### Rule packs

A rule pack is a named, versioned list of rules that ships inside the CLI. A file loads a pack
only when its front matter names it, as `name@major`:

```yaml
packs:
  - deploys-only-through-the-deploy-workflow@1
```

A reader expands each pack after the file's own rules, in the order written, so a rule of the
file's own that comes first wins, as it does for any two rules. The pack's rules are ordinary
rules from then on: they merge, evaluate and compile like the rest, and each carries the pack's
name as its origin. A file that names no pack decides exactly as it did before. The major version
is pinned: a later minor version of a pack may add a rule that denies or asks, and never one that
allows. A reader that does not know `packs` warns and goes on, and so misses those rules. The hub
does not read `packs` yet, and `validate --for-push` refuses a file that has the key.

An entry that is not `name@major`, names a pack the CLI does not ship, names a major version it
does not ship, or repeats a pack is an error. `policyascode build` writes the name, major version
and a digest of each pack's rules into `.policyascode/policy.json`.

A pack rule whose effect is `require_approval` carries its own `approvers`, as any rule does.

This version ships two packs. `brain@1` adds the prose a repository with a `.claude/brain/` folder
gives its agents, and one rule: a write to a file under `.claude/hooks/` needs approval from
`role:maintainer`, because those files run code at the start and end of every session. It leaves
the brain pages to the file and its default.

`deploys-only-through-the-deploy-workflow@1` denies a direct
production deploy from a vendor CLI: `vercel` or `netlify deploy` with a production flag,
`railway up`, `kubectl apply`, `helm upgrade`, `fly deploy`, `firebase deploy` and
`wrangler deploy`. It names no deploy command of the repository's own, so that command matches no
pack rule and is decided by the file's own rules and its default. A file whose default asks adds an
`auto_approve` rule for its own command above the packs.

### The gtm section

`gtm` holds routing rules for a sales tool: hard rules that run in code before any model call,
such as "an account with an open opportunity goes to its owner". An item a rule decides gets the
rule's action and no model call; an item no rule decides goes on to the model. The `salesascode`
target compiles the section for the Sales as Code router ([Compilers](compilers.md)).
[RFC 0002](../rfcs/0002-gtm-section.md) gives the reasons.

```yaml
gtm:
  schema: gtm/v1
  lists:
    competitor_domains: [rival.example]
  rules:
    - id: open-opportunity-to-owner
      version: 1
      match:
        item: inbound
        when: "item.account.open_opportunity"
      action: { type: route, to: opportunity_owner }
  tests:
    - item: { kind: inbound, account: { known: true, open_opportunity: true } }
      expect: open-opportunity-to-owner
```

| Field | Holds |
|---|---|
| `schema` | Required: `gtm/v1`. |
| `lists` | Named lists of values, read in a `when` as `lists.<name>`. At most 50 lists of 5,000 values. |
| `rules` | At most 200 rules, checked in order. The first that matches decides the item. |
| `tests` | Cases of `name` (optional), `item` (the facts, with `kind`) and `expect`: a rule id, or `model` when no rule should decide. `policyascode test` runs them. |

Each rule has these fields:

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Lower case letters, digits, `_` and `-`, up to 80 characters. Unique in the chain. |
| `version` | yes | A whole number from 1. It must rise with every change to the rule's `match`, its `action` or a list it reads. |
| `match.item` | yes | `inbound`, `outbound` or `*`. |
| `match.when` | no | A [when expression](#when-expressions) over `item` and `lists`. Without it the rule matches every item of its kind. |
| `action.type` | yes | `route`, `reply`, `nurture`, `merge`, `drop`, `hold_enrichment` or `stop`. |
| `action.to` | for `route` | `opportunity_owner`, `account_owner`, `customer_success`, `support`, `sales`, `queue:<name>` or `group:<name>`. |
| `action.template` | for `reply` | The name of the reply template. |
| `action.program` | no | For `nurture`: the program the person joins. |
| `note` | no | Up to 200 characters. A change to it needs no new version. |

No action sends anything on its own. `route` hands the item to a person; `reply` and `nurture`
give it to the send path, which waits for a person; the others send nothing.

A `when` in this section may start a path only with `item` or `lists`. These are the item facts a
router fills in. A path under `item` that is not one of them is an error, so a typing mistake
cannot leave a rule that never fires. A tool's own fields go under `item.fields.<name>`.

| Fact | Holds |
|---|---|
| `item.id`, `item.kind`, `item.channel`, `item.topic` | The item, `inbound` or `outbound`, where it came from, and its topic as a form or mailbox gives it, never as a model guesses it |
| `item.touches` | Touches already sent to this person in the current sequence |
| `item.person.email`, `.email_domain`, `.free_email`, `.title`, `.days_since_last_item` | The person, and the days since their last item, null for a first |
| `item.account.known`, `.name`, `.domain`, `.employees`, `.fit`, `.customer`, `.open_opportunity` | The company, when the item matched one; `fit` is the fit score from 0 to 100 |

A missing fact reads as null, so `!item.account.known` is true for an item that matched no
company.

**Versions.** `policyascode build` compares each rule with the rule set it built before. A rule
whose match, action or lists changed and kept its version is an error, and so is a version that
went down. So every draft names the exact rule that decided it, and a replay can compare the old
version with the new one. The package exports `replayGtm`, which lists the past items two rule
sets route differently.

**Folder files.** A folder file may add gtm rules, and they are checked before the org file's.
They may use only `merge`, `drop`, `hold_enrichment` and `stop`, which send nothing and spend
nothing, so a folder file can make the router do less and never more. A list name is defined once
in a chain. Tests come from the file being checked.

**Digest.** The section is in the policy's digest, because the router acts on it. A file without
it keeps the digest it had.

**The hub.** The hub does not read `gtm` yet and refuses a file with a section it does not know,
so `policyascode validate --for-push` reports it as an error.

### The roles section

`roles` says who holds each role of a factory. A role is a lens on a seat, not a new seat: one person can hold all six, and a solo user does. `policyascode init` writes the section with every role held by the person who ran it, read from their GitHub sign-in, and `policyascode roles` reads and changes it ([roles](cli.md#roles)). The section works in a file of either spec version. PromptCompute does not read it yet, so `validate --for-push` reports it as an error, the way it does for `gtm` and `packs`.

```yaml
roles:
  schema: roles/v1
  team_owners: [alice]
  holders:
    approver: [alice, bob]
    factory-orchestrator: [alice]
    go-to-market-engineer: [alice]
    context-steward: [alice]
    governor: [alice]
    sponsor: [alice]
  items:
    - { id: pr-12, holder: bob, role: approver, title: "Approve the deploy" }
```

| Field | Holds |
|---|---|
| `schema` | Required: `roles/v1`. |
| `team_owners` | Required, a list of GitHub logins, empty or not. The organization: the account, billing and every role. It maps to repo admin, and to the `role:owner` that an approval rule names. An organization keeps at least one; an empty list is a warning. |
| `holders` | Required, a map from role to a list of GitHub logins. The roles are `approver`, `factory-orchestrator`, `go-to-market-engineer`, `context-steward`, `governor` and `sponsor`. A login is listed once in a role. |
| `notify` | Optional list of `holder`, `role`, `on` and `via`: a notification rule a holder set. |
| `limits` | Optional list of `holder`, `role`, `name` and `value`: a limit a holder set. |
| `items` | Optional list of `id`, `holder`, `role` and `title`: an open item waiting on a holder. |
| `previous` | Optional list of `holder`, `role` and `until` (a date): a holder who handed a role off and keeps read access until then, 30 days. |

Each list holds at most 1,000 entries and each login matches GitHub's login rules. An unknown role or field is an error.

The least GitHub permission each role needs: `admin` for the team owner, `write` for each of the six roles. The governor and the sponsor are also named code owners of the policy files, with the team owner. A check is made when a role is given, and again whenever `roles` lists them: a holder who has lost that permission is a gap, and the items waiting on them fall to another holder of the role, then to the sponsor, then to a team owner.

The section sets who is asked, not what is enforced. The package cannot stop a person who has write access from editing a file on their own machine, and it cannot stop a person with admin rights from bypassing a branch ruleset. GitHub review holds the line: see [roles protect](cli.md#roles-protect).

### The work section

`work` is what `policyascode work plan` and `work run` obey, so the limits of the worker pool live in the file a person reviews. A repo with no `work` section gets the defaults. The section works in a file of either spec version. PromptCompute does not read it yet, so `validate --for-push` reports it as an error, the way it does for `roles`.

```yaml
work:
  schema: work/v1
  workers: 3
  repos: [app, site]
  risky_words: [invoice]
  pr_cap: 4
  budget_minutes: 40
  batch_size: 3
  working_hours: { start: "09:00", end: "17:00", days: [mon, tue, wed, thu, fri] }
  cost_ceiling_usd_per_day: 25
  load: { cpu_high: 85, cpu_low: 65, min_free_mb: 4096 }
```

| Field | Holds | Default |
|---|---|---|
| `schema` | Required: `work/v1`. | |
| `workers` | Workers at once, 1 to 12. | 3 |
| `repos` | Repos a worker may take a task in. Empty or absent means any. | any |
| `risky_words` | Words added to the package's risky words. A task that names one is not safe to take alone. A word is never taken away. | none |
| `pr_cap` | Open pull requests per author in a repo, 1 to 6. A worker is not started within one of it. | 6 |
| `budget_minutes` | Minutes one worker gets, 5 to 240. | 40 |
| `batch_size` | Most workers one run starts, 1 to 12. A run starts the lesser of `workers` and `batch_size`. | `workers` |
| `working_hours` | `start` and `end` (24 hour times on the machine's clock, start before end) and `days` (`mon` to `sun`, default every day). A run outside them starts nothing. | always |
| `cost_ceiling_usd_per_day` | Dollars above zero. When the reported cost of today's runs in `openspec/factory/runs.jsonl` reaches it, a run starts nothing. | none |
| `load` | The marks of [machine load](cli.md#machine-load), each optional: `cpu_high` (30 to 95, default 85), `cpu_low` (10 to 90, default 65, below `cpu_high`), `min_free_mb` (512 to 65536, default 2048), `start_ms_high` (200 to 10000, default 3000), `start_ms_low` (100 to 9000, default 1500, below `start_ms_high`), `pause_after_seconds` and `resume_after_seconds` (30 to 900, default 120). A flag does not change them and the tuner cannot. | the defaults |

A command line flag may lower a value and never raise one: `--workers 9` against `workers: 2` runs two and says so. An unknown field is an error, so there is no field that raises a package limit or turns one off.

**What the package holds above the file.** The ceilings (6 open pull requests, 12 workers, 240 minutes), the risky words, the rule that a task needs a done-when, and the bans on publishing, deploying, switching, secrets and force pushes are written into the package. A file can add a risky word and can lower a ceiling. It cannot raise a ceiling, remove a word or lift a ban, and the tuner cannot change any of them.

**The guardrails.** A worker never edits `POLICY.md`, a hook file (`.claude/hooks/`, `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.githooks/`, `.husky/`) or the lease folder. Three things hold it. The worker prompt says so. The assistant starts with an `Edit` deny rule for each path. After the run, the worker's worktree is compared with its base: a protected file it changed or added is put back, a changed lease file is written back, and the run ends `failed` with the files named in `guardrailViolations` on its line in the factory record. The check cannot unpush: a pull request the worker already opened is stopped by review, and by the CODEOWNERS entry on `POLICY.md` ([roles protect](cli.md#roles-protect)).

### The factory section

`factory` bounds the tuner, the loop that adjusts the settings of `work` from the factory record. The tuner is `policyascode work tune` ([the dispatcher, the ways to raise output and the tuner](cli.md#the-dispatcher-the-ways-to-raise-output-and-the-tuner)); the section bounds it and the gate below decides each change. A repo with no `factory` section gets the defaults. The section works in a file of either spec version, and `validate --for-push` reports it as an error for now.

```yaml
factory:
  schema: factory/v1
  workers: { min: 1, max: 4 }
  budget_minutes: { min: 20, max: 60 }
  batch_size: { min: 1, max: 4 }
  sources: [ci, costs]
  tuner: suggest
  window_days: 14
```

| Field | Holds | Default |
|---|---|---|
| `schema` | Required: `factory/v1`. | |
| `workers`, `budget_minutes`, `batch_size` | The range the tuner may move that setting of `work` inside: `min` and `max`, inside the package's limits. When the file also sets the value in `work`, it must sit inside its range. | workers 1 to 3, budget 20 to 60, batch 1 to 3 |
| `sources` | Telemetry sources turned on: `ci`, `deploys`, `errors`, `costs`, `sessions`, `repoops`. Each is off until it is listed, and read only: `policyascode plan build` reads a listed source and no other, and no network call is made for one that is not listed. | none |
| `tuner` | `off`, `suggest` or `apply`. `off` does nothing. `suggest` records what it would change and changes nothing. `apply` changes a setting only inside its range. | `suggest` |
| `window_days` | Days of the factory record the tuner reads before it keeps or reverts a change, 1 to 90. | 7 |

A figure on the master plan page is sample data when the file it comes from says so: a run line in `runs.jsonl` with `"sample": true`, or a top level `"sample": true` in `measures.json`, `intake.json` or `costs.json`. A page that holds one carries the sample data marker, and a layout cannot hide it.

A tuner change goes through one gate. It may change only `work.workers`, `work.budget_minutes` and `work.batch_size`, and only to a whole number inside the range above. A tuner step that changes a setting is one of `work.workers`, `work.budget_minutes` or `work.batch_size` and moves to a whole number inside its range; `work.workers` and `work.batch_size` move together when more workers need a larger batch to start. A change to anything else is refused and becomes a proposal for a person: the pull request cap, the safe-task rules and risky words, the bans, the value weights, the launch flags, the needed-by dates, the working hours, the cost ceiling, the repos, and the `factory` section itself.
### The orchestration section

`orchestration` records the choice made on the first run of `npx policyascode` ([setup](cli.md#setup), step `level`), so a person can read and change it. `policyascode work up` reads it. The section works in a file of either spec version. PromptCompute does not read it yet, so `validate --for-push` reports it as an error, the way it does for `work`.

```yaml
orchestration:
  schema: orchestration/v1
  level: orchestration
  scope: organization
  coordination_repo: acme/coordination
  max_workers: 4
```

| Field | Holds | Default |
|---|---|---|
| `schema` | Required: `orchestration/v1`. | |
| `level` | Required: `rules` (the rules only), `plan` (rules and the plan) or `orchestration` (rules, plan and workers). | |
| `scope` | For `orchestration`: `machine` or `organization`. Required there, and refused with any other level. | |
| `coordination_repo` | For scope `organization`: the repo that holds claims as git refs, as `owner/name` on GitHub or a git URL (https, ssh or `git@`). Required there, and refused with any other scope. | |
| `max_workers` | A ceiling a person sets for `work up`, 1 to 12. It lowers the count the machine would carry and never raises the limits of the `work` section or the package. | none |

The package's limits stay above the section: no value raises the worker limit of 12, the pull request cap or a ban.

### The version pin

```yaml
policyascode: ">=0.9 <1"
```

A range of `policyascode` versions that may read this file. It takes comparisons (`>=0.9`, `<1`, `>1.2.3`, `<=2`) joined by spaces, `^1.2.0`, `~1.2`, a bare `0.9` (any `0.9.x`) and alternatives joined by `||`. `build`, `test`, `validate`, `diff` and the Claude Code hook read it, and a machine on a version outside the range stops with an error that names the pin, the version in use and the command that fixes it (`npm install --save-dev "policyascode@>=0.9 <1"`). A value that is not a range is also an error. The hub does not read the key, so `validate --for-push` refuses it. The pin is for you and your team; the file is still valid for any other tool that ignores it.

### Section versions

A settings section that has a `schema` field, today `roles` (`roles/v1`), `gtm` (`gtm/v1`), `models` (`models/v1`), `work` (`work/v1`) and `factory` (`factory/v1`), names its version there. A minor release of the package never changes what a section means, so a file written for an older minor release keeps working. A major release that changes a section ships a migration, and `policyascode migrate` applies it after showing its diff. `doctor` and the hook say when a section is behind what the package reads.

### Reading these sections from a program

The package exports one reader for POLICY.md and the plan folder, `readFolder(folder)`, so a program that is not this CLI reads the file as this CLI does. It returns the roles section, the value weights (`openspec/value.json`, or the file POLICY.md names), the `work`, `factory`, `orchestration` and `models` settings with every default filled in, a count of the plan's changes and tasks, and the plan's JSON files (`roles.json`, `value.json`, `costs.json`, `routing.json`) as parsed. A section that has a problem is read as if it were absent, and the problem is listed. `canonicalReading` turns the result into one text with the keys in order, and `readingHash` is its sha256, so two programs can compare what they read. The CLI tests keep a golden reading of a fixture folder, and the `promptreports` package must produce the same text for the same folder. Reading only: it writes nothing and makes no network call.

### The models section

`models` tells `policyascode work` which assistant to run, which model each kind of task gets, and what it may cost. Nothing is built in but Claude Code as the assistant: no model name, no provider and no price comes with the package. A price is a dated entry you write. The section works in a file of either spec version. PromptCompute does not read it yet, so `validate --for-push` reports it as an error, the way it does for `roles`, `gtm` and `packs`. The commands that read it are [work](cli.md#work) and its `quality` and `probe` words.

```yaml
models:
  schema: models/v1
  assistant: acme
  providers: [acme]
  adapters:
    - id: acme
      vendor: acme
      command: acme-cli
      args: [run, --json]
      model_flag: --use-model
      budget_flag: --max-spend
      format: json
      output: { model: info.model, turns: info.turns, cost: bill.usd, tokens_new: tok.in, tokens_cached: tok.hit, tokens_cache_written: tok.write, tokens_output: tok.out }
  prices:
    - { model: small-1, date: "2026-12-01", per_million: { new: 1, cached: 0.1, cache_written: 1.25, output: 5 } }
  routes:
    - { size: small, risk: low, model: small-1, effort: low }
    - { size: large, model: big-1, effort: high }
  default: { model: mid-1 }
  floor: { model: floor-1, effort: high }
  ceilings: { task_usd: 5, day_usd: 20 }
  thin_below: 5
  phases:
    plan: { model: big-1, effort: high }
    execute: { model: mid-1 }
    verify: { model: small-1 }
  learner: { tolerance_points: 3, explore_share: 0.1, ladder: [{ model: big-1 }, { model: mid-1 }, { model: small-1 }] }
  context: { window_tokens: 200000, max_share: 0.6, cost_per_turn_multiple: 3, max_restarts: 2 }
  lean: { enabled: true }
```

| Field | Holds |
|---|---|
| `schema` | Required: `models/v1`. |
| `assistant` | The adapter `work` uses. Left out, `claude`, the built in adapter for Claude Code. |
| `providers` | The providers the organization allows. A route to any other provider is refused and its worker does not start. Left out, only the selected adapter's `vendor` is allowed. |
| `adapters` | Optional list of assistants other than Claude Code. Each has an `id` (not `claude`), a `vendor`, a `command`, fixed `args` (the prompt always goes to standard input), the `model_flag` that sets the model, optionally an `effort_flag` and a `budget_flag` that caps one run in dollars, and a `format`. `claude-json` reads the result of `claude -p --output-format json`. `json` reads the last JSON object the assistant prints, at the dotted paths in `output`: `model`, `turns`, `cost`, `tokens_new`, `tokens_cached`, `tokens_cache_written` and `tokens_output`. A figure the output lacks is unknown, never zero. |
| `prices` | Optional list of dated prices you set, each `model`, `date` and `per_million` dollars for `new`, `cached`, `cache_written` and `output` tokens. A run uses the newest entry for its model on or before the day it started. When the assistant reports a cost, that cost is used. When it reports none and a price exists, the cost is worked out from the tokens and marked `estimated`. With no price, the cost stays unknown and is marked `estimated`. |
| `routes` | Optional list. Each names a `model`, an optional `effort` and `provider`, and any of `kind`, `size`, `risk` and `repo` to match. The first route that matches a task's class wins. |
| `default` | The model for a class no route matches. With none, the assistant uses its own model. |
| `floor` | The model every high risk class uses, whatever a route says. |
| `ceilings` | `task_usd`, passed to the adapter's `budget_flag` when it has one and noted when a run passes it, and `day_usd`, after which `work run --go` starts no worker that day. |
| `thin_below` | A class and model with fewer runs than this is marked thin in `work quality`. Default 5. |
| `phases` | Optional. `plan`, `execute` and `verify`, each `{ model, effort, provider }`, and `skip_plan_up_to` (`small`, `medium` or `large`, default `small`). With it, `work` runs a task as a plan session, an execute session that reads only the plan and the files it names, and a fresh verify session. A high risk class uses `floor` in every phase. A phase on a provider that is not allowed refuses the run. |
| `learner` | Optional. `tolerance_points` (default 3): how far a cheaper model's merge unchanged rate may fall below the best. `explore_share` (default 0.1, at most 0.5): the share of low risk tasks sent to the next cheaper model. `ladder`: models from strongest to cheapest, each `{ model, provider }`. `work learn` picks among the models the ladder, the routes and the default name. It is a setting of the tuner: it never changes `floor`, `ceilings`, `providers`, `phases`, `context`, `lean`, `adapters` or `prices`. |
| `context` | Optional. `window_tokens` (default 200000), `max_share` (default 0.6), `cost_per_turn_multiple` (default 3) and `max_restarts` (default 2, at most 5, a limit of the package). A worker past a limit hands off to a fresh session. The UserPromptSubmit advice hook (see [hook](cli.md#advice-for-your-own-sessions)) reads window_tokens, max_share and cost_per_turn_multiple too, to tell a person when to compact or start fresh; it never changes a session. |
| `lean` | Optional. `enabled`, `mcp_config` (a path inside the repo to the MCP servers the task needs) and `keep_skills`. A lean worker starts with `--strict-mcp-config`, `--disable-slash-commands` and `--setting-sources project,local`. |

A task's class is its kind (`agent`), its size, its repo and its risk. Size comes from the length of the task text before any dated note: 300 characters or fewer is `small`, up to 700 is `medium`, longer is `large`. Risk is `high` when the text names authentication, permissions, security, enforcement, hooks, a release, a schema, a policy file, CI, workflows, billing, payments, a migration, a deletion, a secret or a credential; `low` when it names only docs, a README, a typo, wording, the changelog, comments, tests or fixtures; otherwise `medium`. The choice and the class are written to the factory record with the run.

An unknown field, a repeated adapter id, a price with no date and a model with no name are errors.

## Prose

Prose is guidance for agents and people. No tool enforces it.

The heading and prose of a section travel with the `rules` blocks in that section. When a
compiler writes a rules summary, it keeps each rule next to the prose that explains it.

## Rules blocks

A `rules` block holds a YAML list of rules. A file may have any number of `rules` blocks.

Evaluation within one file:

1. Collect the rules from every `rules` block, in file order.
2. For an action, check each rule in order. A rule matches when its `match.action` matches
   the action key and its `match.when`, if present, is true.
3. The first matching rule gives the file's answer. Later rules in the file are not
   checked.
4. If no rule in the org file matches, its answer is its `default`, or `require_approval` with
   the rule name `(no rule)` when it has no `default`. If no rule in a folder file matches, that
   file gives no answer.

For a chain of files joined by `extends`, the final result is the strictest answer from any file
in the chain (see [Merging](#merging-and-tighten-only)).

### Rule fields

The fields follow the PromptCompute approval YAML grammar.

| Field | Type | Notes |
|---|---|---|
| `id` | string | Must be unique in the merged policy. |
| `match.action` | string | Action key, such as `code.branch.push`. Each `*` segment matches one or more segments: `code.deploy.*` matches `code.deploy.production` and `code.deploy.production.eu`, but not `code.deploy`, and `code.*.production` matches `code.deploy.production`. |
| `match.when` | string | Optional expression over `args`, `env` and `context`. See [When expressions](#when-expressions). |
| `effect` | enum | `auto_approve`, `require_approval` or `deny`. |
| `approvers` | list | Each item is `group:<name>`, `role:<name>`, `member:<id>` or `user:<email>`. Required when `effect` is `require_approval`. See [Approvers](#approvers). |
| `required_approvals` | integer, 1 to 10 | How many approvers must say yes. |
| `timeout` | duration | How long to wait for approvers, such as `30m`, `4h` or `1d`. |
| `escalate` | list of `{ after, to }` | `after` is a duration; `to` is one approver or a list of them. |
| `on_expire` | enum | `reject` or `deny`: what happens when `timeout` runs out. |
| `risk` | enum | `low`, `medium`, `high` or `critical`. |
| `note` | string | Why the rule is there, in up to 200 characters. Agents read it with the rule. |

A full rule:

```rules
- id: migrations
  match:
    action: database.migration.*
  effect: require_approval
  approvers: [group:dba, group:compliance]
  required_approvals: 2
  timeout: 1d
  escalate:
    - after: 4h
      to: [group:cto, group:compliance]
  on_expire: deny
  risk: critical
  note: A bad migration cost us a day of orders in March.
```

### Approvers

`role:` names a role in the hub: `owner`, `admin`, `policy_editor`, `approver`, `auditor` or
`developer`. A tool should warn on any other role, because the hub refuses it at push; use a
`group:` for other people. `member:` and `user:` name one person. Without the hub, an approver is
a name only: a hook asks the person at the keyboard, whoever is listed.

### The default rule

`default` in front matter is a rule without `id` and `match`. It has `effect` and, when
the effect is `require_approval`, `approvers`. It may also carry `required_approvals`,
`timeout`, `escalate`, `on_expire` and `risk`.

```yaml
default:
  effect: require_approval
  approvers: [group:platform]
  timeout: 1d
  on_expire: reject
```

### Action keys

An action key is a dot-separated name, such as `shell.command.run` or `payment.refund`. Each
segment is lower case letters, digits and `_`, and starts with a letter. In
`mcp.<server>.<tool>`, the server and the tool keep the names the MCP server uses, so
`mcp.GitHub.create-issue` is valid: the server is letters, digits, `_` and `-`, and the tool may
also hold `.`. Matching is case sensitive.

The spec does not fix a list of keys. These keys have a meaning for the Claude Code compiler, whose hook
sends them for Claude Code's tool calls:

| Action key | Arguments it reads |
|---|---|
| `shell.command.run` | `args.command` |
| `file.read` | `args.path` |
| `file.write` | `args.path` |
| `code.branch.push` | `args.force`, `args.branch`, `args.remote` |
| `web.fetch` | `args.url`, `args.host` |
| `web.search` | `args.query` |
| `session.claim` | `args.task`, `args.holder`, `args.branch`, `args.repo`, `args.minutes` |
| `mcp.<server>.<tool>` | `args.server`, `args.tool`, `args.input` |

`args.path` is relative to the folder of the org file, with forward slashes. A path outside
that folder is absolute, also with forward slashes.

`session.claim` is sent by the Claude Code hook on `UserPromptSubmit`, not at a tool call: it asks
whether a session may take a plan task another live session holds. `args.task` is the task ref such
as `wp-201 25.3`, `args.holder` the holder's lease name, `args.branch` and `args.repo` where the
holder works, and `args.minutes` the minutes since the holder's last heartbeat. A `deny` rule
refuses the prompt naming the holder; any other effect only warns. With no `session.claim` rule a
claim never blocks. See [claims for your own sessions](cli.md#claims-for-your-own-sessions).

#### Old action keys

Two keys were renamed to match the PromptReports action catalog. The new names are the
preferred ones. The old names still work everywhere a key is matched (rules, `tests`
blocks, the hooks, `policy_explain` and the `json` target): an old key counts as its new
key on both sides, so a rule with `git.push` matches a `code.branch.push` call, and a
pattern such as `git.*` that reaches the new key only through the old name matches it
too. `validate` and `build` print a warning for each old key and name the new one.

| Old key | New key | Since |
|---|---|---|
| `git.push` | `code.branch.push` | 0.4.0 |
| `shell.exec` | `shell.command.run` | 0.4.0 |

A pattern written for the new names, such as `code.*` or `code.branch.*`, also covers a
push named with the old key.

The hub has no old names. A rule with an old key never matches there, so use the new keys in a
file you push. `policyascode validate --for-push` makes an old key an error.

Other keys are free for you and for tools to define. Keep them short and stable, and put
the most general part first (`payment.refund`, not `refund.payment`), so `*` patterns work.

## When expressions

`match.when` is a string holding an expression in a small subset of CEL (the Common
Expression Language). It reads three inputs:

- `args`, the arguments of the action.
- `env`, a word that names the environment, such as `production` or `test`. The hub takes it
  from the API key, and the CLI takes it from `--env`. Without one it is null.
- `context`, a map of facts about where the action runs, such as `context.ci`.

On the hub, `env` is only ever `production` or `test`, and `context` is always empty. So a rule that
reads `context`, or compares `env` with another word, decides only where the file is read locally.

| Part | Form |
|---|---|
| Comparison | `==` `!=` `<` `<=` `>` `>=` |
| Logic | `&&` `\|\|` `!` |
| Membership | `x in ['a', 'b']`, with a list literal or a path that holds a list |
| Functions | `size(x)`, `x.startsWith(s)`, `x.endsWith(s)`, `x.contains(s)`, `glob(x, pattern)` |
| Literals | strings in single or double quotes, numbers, `true`, `false`, lists in `[ ]` |
| Paths | `env`, or dotted names starting at `args` or `context`, such as `args.branch` |

`glob(x, pattern)` matches a path against a pattern. `*` matches any characters within one
path segment, and `**` matches across segments: `glob(args.path, 'data/**')` matches
`data/customers.csv` and `data/exports/2026/q4.csv`; `glob(args.path, 'src/*.ts')` matches
`src/index.ts` but not `src/lib/util.ts`.

Both sides are read as plain paths: `./a`, `a//b` and `x/../a` mean `a`, `a/b` and `a`. A `..` with
nothing before it stays on a relative path, and is dropped at the start of an absolute one. A
pattern that starts with `/` matches only an absolute path. For a pattern that does not, an
absolute path such as `/etc/passwd` is read two ways, with its leading `/` and without it, and
the whole condition is checked each way. A `deny` or `require_approval` rule matches when either
reading makes the condition true. An `auto_approve` rule matches only when both do. So a rule
on `etc/**` also holds `/etc/passwd`, and an approval for `etc/**` does not reach it.

Examples:

```text
args.force && args.branch == 'main'
args.amount > 100
args.template in ['order_status', 'shipping_update']
args.command.startsWith('terraform apply')
glob(args.path, 'secrets/**')
size(args.files) > 50
env == 'production'
context.ci == 'true'
```

A function not in this list is a validation error, and so is `env.<name>`, because `env` is a
word.

`agent`, `requester`, `provenance`, `cost`, `now`, `on_behalf_of` and `action` are reserved: only
the hub fills them in. Anywhere else each one is null. The functions `business_hours()` and
`matches()` are reserved the same way, and anywhere else each call is false. A tool should warn
that such a rule decides fully only on the hub. Do not put `!` before a reserved call in an
`auto_approve` rule: away from the hub it is always true. The same goes for `!` before a
comparison with `env`, `context` or a reserved name, which is true when the value is missing, so a
tool should warn about it.

A path the action did not send is `null`, and any comparison with `null` is false. So
`args.amount > 100` is false when the action sends no `amount`, and so is
`args.amount <= 100`. Write a test for each field your rules read, and send that field in
the test.

## Tests blocks

A `tests` block holds a YAML list of cases:

| Field | Required | Notes |
|---|---|---|
| `action` | yes | The action key to check. |
| `args` | no | A map passed as `args`. |
| `env` | no | A word passed as `env`. |
| `context` | no | A map passed as `context`. |
| `expect` | yes | The effect you expect: `auto_approve`, `require_approval` or `deny`. |

```tests
- action: payment.refund
  args: { amount: 250 }
  expect: require_approval
- action: account.delete
  expect: deny
```

Tests run against the whole `extends` chain, so a folder file's tests see the parent's
rules too. A run fails if any case gets a different effect.

## Merging and tighten-only

A file with `extends` is a child of the file it names. A chain runs from the org file (the
one with no `extends`) down through each folder file to the one nearest the work.

1. Evaluate each file in the chain on its own, as in [Rules blocks](#rules-blocks): the
   first matching rule in a file gives that file's answer. With no matching rule, the org
   file answers with its `default` (or `require_approval`), and a folder file gives no answer.
2. The strictest answer wins. Strictness order: `deny` is stricter than
   `require_approval`, which is stricter than `auto_approve`.
3. When two or more files give the same effect, the result names the rule from the deepest
   file, and its own approvers, approval count and times apply.
4. The org file's `default` counts like a rule of the org file: a folder rule can be stricter
   than it and never looser.

Rules for the files themselves:

- Only the org file may set `default`.
- Every file in the chain must use the same `spec` version.
- Every `id` must be unique across the chain.
- A child `require_approval` rule must ask no less than the rules above it for the same actions.
  In each file above, these are the rules whose `match.action` overlaps the child's, up to the
  first one with no `when` that covers it, and then the org `default`. Against each of them that
  is `require_approval`, the child rule must name only approvers that rule names, need at least
  as many approvals, escalate only to people that rule reaches, wait no longer, and keep
  `on_expire: deny`. Anything less is a validation error that names the rule above. A rule with
  no `timeout` waits 24 hours, and one with no `on_expire` rejects. A `when` is not compared.
- A child rule must have the effect `deny` or `require_approval`. A child rule with
  `auto_approve` is a validation error that names the parent file, because it could only
  ever loosen the policy.

Because the strictest answer wins, a child can tighten any action, including one the
parent already decides. Example: the org file auto-approves `infra.scale.update`, and a folder file
says:

```rules
- id: scale-production
  match:
    action: infra.scale.update
    when: "args.environment == 'production'"
  effect: require_approval
  approvers: [group:payments]
```

In that folder, a change of size in production needs approval from `group:payments`, and one
anywhere else is still auto-approved by the org file.

## Critical classes

Some actions always wait for a person on the hub, whatever a policy says. They are in six
classes: `code`, `access`, `credentials`, `money`, `members` and `publishing`. Each class is a
list of exact action keys, kept in one file:
[policyascode.com/critical-classes/v1.json](https://policyascode.com/critical-classes/v1.json).
Its `version` rises when the keys change. The CLI ships a copy and never fetches it.

- A rule that can auto-approve a listed key is a validation error. A rule can decide a key when
  it matches the key and no earlier rule without a `when` does. Conditions and `*` count:
  `code.*` reaches `code.deploy.production`.
- A key under `class_from_arg` in the file names its class in an argument, and counts as listed.
- A `default` of `auto_approve` that reaches a listed key is a warning, and the hub refuses it at
  push. `policyascode validate --for-push` makes it an error. Most files for coding agents allow
  what no rule covers, so a local check does not fail on it.

A key the list does not name still gets a warning when a rule auto-approves it and it starts
with one of these prefixes: `code.deploy.`, `database.migration.`, `access.`, `credentials.`,
`bank.`, `payment.`, `payout.`, `members.` or `comms.public_statement.`.

## What changed in 0.2

The CLI reads 0.2 from version 0.4.0 and still reads a 0.1 file by the 0.1 rules.
[RFC 0001](../rfcs/0001-spec-0.2.md) gives the reasons.

| Part | 0.1 | 0.2 |
|---|---|---|
| `env` in `when` and tests | A map: `env.stage` | A word: `env == 'production'`. The map is `context` |
| Approvers | `group:` and `role:` with any name | Also `member:` and `user:`, with a warning for a role the hub does not know |
| `*` in an action key | The last segment only | Any segment |
| Action key letters | Letters of either case, digits, `_` and `-` | Lower case letters, digits and `_`, except in MCP server and tool names |
| `risk` | `high`, `critical` | `low`, `medium`, `high`, `critical` |
| Critical actions | Nine prefixes, a warning | A list of keys, an error for a rule. The prefixes stay a warning |
| Org `default` in a chain | Used only when no file has a matching rule | Always an answer, so a folder rule cannot loosen it |
| `note` on a rule | Not allowed | Up to 200 characters |
| `required_approvals` | No upper limit | At most 10 |
| Hub names in `when` (`agent`, `cost` and others) and `business_hours()`, `matches()` | An error | Null or false, with a warning |
| `glob()` paths | Compared as written | Read as plain paths, and a hold on `etc/**` also covers `/etc` |
| Approvers when two files ask | Both lists, and each must approve | The folder rule's, which may name only people the org rule names |
| Settings sections in front matter | Ignored, with a warning | Checked for shape |
| `gtm` section | Ignored, with a warning | Routing rules for a sales tool's router ([RFC 0002](../rfcs/0002-gtm-section.md)) |
| `spec` in a chain | Not checked | The same in every file |
| `packs` in front matter | Ignored, with a warning | Rule packs the CLI ships ([RFC 0003](../rfcs/0003-onboarding-and-packs.md), section 1) |

To move a file to 0.2, set `spec: "0.2"` in every file of its chain, change `env.<name>` to
`context.<name>` in rules and tests, and run `policyascode validate`. Where a `deny` on an absolute
path such as `/etc/**` comes after a `require_approval` or another rule on `etc/**`, put the `deny`
first: in 0.2 a rule that asks on `etc/**` also matches `/etc/x`, and the first match decides.

## Versioning

This is version 0.2. A file says so with `spec: "0.2"` in front matter. A file without `spec` is
read as 0.1.

Changes to the format go through an RFC in [`rfcs/`](../rfcs/). A tool that finds a `spec`
value it does not know must stop with an error rather than guess. A new version never changes how
a file that names an older one is read.

This spec is licensed under CC BY 4.0.
