---
title: CLI reference
description: The PolicyasCode commands, with flags and exit codes. init, scan, build, test, diff, watch, learn, say, conformance, validate, mcp and hook, and policy.config.ts.
order: 2
section: Reference
---

The command is `policyascode`. Run it with `npx`:

```sh
npx policyascode
```

The CLI ships in two npm packages with the same code: `policyascode` and `@policyascode/cli`.
If you need the scoped name, use `npx @policyascode/cli`. To pin a version, and to let the
Claude Code hook run a local copy instead of npx, install it as a dev dependency:

```sh
npm install --save-dev policyascode
```

No command sends telemetry. Eight steps make a network call, and only when you run them or switch them on: `say`, to the model provider whose key you set; `update`, to the npm registry and GitHub; `init --from-org` and `connect`, to PromptCompute; `mcp --connect`, to PromptReports; `work warp`, to Warp with your own key; `work handoffs take --go`, to PromptCompute with your own key, once a person turned it on; and `hook claude-code` with refusal reporting on, or in a repo that `connect` has connected, to PromptCompute. `scan` makes none. See [Trust](trust.md).

The packages have no runtime dependencies: the CLI ships as one bundle, so `npx policyascode`
downloads a single package.

## Common flags

| Flag | Meaning |
|---|---|
| `--cwd <dir>` | Run as if started in `<dir>`. The CLI reads `<dir>/POLICY.md` and follows its `extends` chain. |
| `--file <path>` | Read this policy file instead of `POLICY.md`. It can name a `policy.config.ts`, which runs it as code (see [The policy as code](#the-policy-as-code-policyconfigts)). |
| `--env <word>` | The word a spec 0.2 policy reads as `env`, such as `production`. For `test` (a case's own `env` wins), `mcp` (it wins over an `env` the caller sends) and `hook`. Since 0.4.0. |
| `--no-target-packages` | Fail when a target is not built in, and load no `policyascode-target-<name>` package. For `build`, `diff` and `watch`; use it in CI. |
| `--yes` | `update` and `migrate`: go ahead without asking. |
| `--no-config` | Never load a `policy.config.*` file. Read `POLICY.md`, or fail when there is none. For `build`, `test`, `diff`, `validate`, `watch`, `learn` and `say`. |
| `-q`, `--quiet` | For `init` and `build`, print only errors. |
| `--verbose` | Print every line, where a terminal shows a [short screen](#what-a-terminal-shows). For `init`, `scan`, `build`, `test`, `diff`, `validate`, `coverage`, `doctor`, `next`, `plan` and `work`. |
| `-h`, `--help` | Show the help. At a terminal it is a short list; `policyascode help --all` prints every command and flag. |
| `-v`, `--version` | Show the version. |

## What a terminal shows

At a terminal each command draws a short screen in color: green for what is done, red for what failed,
yellow for a warning, blue for a command or the row you are on, and gray for detail. Each color has a
symbol or a word beside it. Questions are lists: the arrows move, enter picks, space picks several,
`d` shows more where there is more, and `q` or Ctrl+C stops with nothing further written. A command that
has finished never waits for a key, so a script you start at a terminal runs to its end.

The screens are for a person. These get the plain text, with no color and no list:

- a pipe or a file, and `TERM=dumb`
- a run with `CI` set
- a shell a coding agent runs commands in (Claude Code, Codex, Cursor, Factory Droid, Gemini CLI and
  others set a variable that says so)
- `hook`, `mcp`, and any command with `--json`

`NO_COLOR=1` keeps the screens and drops the color. Where a terminal may lack the symbols, each has a
letter form, such as `+` for done and `x` for failed. The output shown in the rest of this page is the
plain text; `--verbose` prints it at a terminal.

Another program can draw the same screens: `@policyascode/cli/terminal` exports `createScreen`, which
returns nothing when no person is at a terminal. Put text from outside through its `esc` first.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | The command did its job. Warnings, such as a critical action set to `auto_approve`, do not change the code. |
| `1` | Something failed: a validation error, a test whose result differs from `expect`, or a file that could not be read or written. |

## init

```sh
policyascode
policyascode init
```

`policyascode` with no command runs `init`.

`init` looks for the files your tools read: `CLAUDE.md`, `.claude/`, `AGENTS.md`,
`.cursor/` and `.github/copilot-instructions.md`. It writes a starter `POLICY.md` that keeps
the prose already in those files and adds two starter rules with tests. It writes spec 0.1; see
[What changed in 0.2](spec.md#what-changed-in-02) to move a file to 0.2.

It also looks for the AI coding tools installed on this machine: Claude Code, Codex,
Cursor, GitHub Copilot, Gemini CLI, goose, Aider, OpenCode, Continue and Cline. It checks
for each tool's config folder under your home folder, its program on `PATH`, and its VS Code
extension. The tools with a build target (`claude-code`, `codex`, `cursor`, `copilot`) found
in the repo or on the machine go into `applies_to`. For the others it points to
[Other agents](guides/other-agents.md). Everything is read on your machine and nothing is
sent.

`init` also writes a `roles` section in the front matter of `POLICY.md`, with all six roles and the team owner held by the person who ran it. It reads their GitHub login with `gh api user`, or from `POLICYASCODE_GITHUB_USER` when that is set, and it makes no other call. It prints the table of roles and the one command to add a second holder, `policyascode roles assign <github-login> <role>`. When no login can be found it writes the section with no holders and says how to fill it in. See [roles](#roles).

`init` starts from what is already set. The `deny`, `ask` and `allow` entries in the shared
`.claude/settings.json` become rules in a section named
"From your Claude Code settings", each with a test. An entry becomes a rule only when the
two mean exactly the same thing: the rule must compile back to the same entry (for example
`Bash(npm publish:*)` and `args.command.startsWith('npm publish')`), and an
`mcp__server__tool` entry becomes the `mcp.server.tool` action the hook sends. `init` lists
the entries it left out and why. A `require_approval` rule needs approvers, so rules made
from `ask` entries name `role:maintainer`; change it to your own.

Personal settings (`.claude/settings.local.json` and `~/.claude/settings.json`) belong to one
person, and `POLICY.md` is shared, so `init` leaves them out and says how many entries it
skipped. With `--include-personal` their `deny` and `ask` entries become rules too. Their
`allow` entries stay out either way: they collect one approval at a time, and the starter
already allows what no rule covers.

A personal command entry comes in only when it is a program, its subcommand and plain flags,
such as `Bash(npm publish:*)` or `Bash(git push --force)`. One with anything after that could
hold a private value, so `init` leaves it out and prints only the program name. From the shared
settings, `init` leaves out an entry that matches a known secret shape, such as an API key, a
`--token` value or a password in a URL. No list of shapes is complete, so read the file before
you commit it.

A Claude Code entry for a Windows path, such as `Read(//c/Users/x/.env)`, becomes a rule on
`C:/Users/x/.env`, the form the hook sends, and on its lower-case form.

| Flag | Meaning |
|---|---|
| `--repo-only` | Look only in the repo: no tools, settings or extensions on this machine. |
| `--include-personal` | Also turn the `deny` and `ask` entries in `.claude/settings.local.json` and `~/.claude/settings.json` into rules. |
| `--from-org` | Write `POLICY.md` from your organization's current PromptCompute policy instead. See below. |
| `--key <key>` | With `--from-org`: the PromptCompute API key. Default: `PROMPTCOMPUTE_API_KEY`. |

`init` never overwrites an existing `POLICY.md`. If one exists, it says so and stops.

### init --from-org

```sh
PROMPTCOMPUTE_API_KEY=pc_live_... policyascode init --from-org
```

With `--from-org`, `init` starts from the policy your organization already runs in
PromptCompute instead of from the repo. It calls `GET https://api.promptcompute.ai/v1/policies/export`
with the key as a bearer token and writes the `policy_md` it answers as `POLICY.md`: the rules
POLICY.md 0.1 can say with the same meaning, and a tests block with today's verdict for each
action those rules name. It then prints:

- the policy version it started from, and the environment (the key's own, production or test);
- each rule it left out, with the reason (for example, a condition that reads the agent).
  PromptCompute still applies those rules; they are only missing from the file;
- each rule it changed to fit, with the change;
- the settings sections that stay in PromptCompute, such as `agent_policy` and `spend`.

Then it checks the file as `validate` does. Run `policyascode test` next.

The key must be one of your organization's own API keys with the `approvals:read` scope, not a
connected product's key, a partner token or an agent token. The export answers only while
PromptCompute has the policy file switched on for your organization (`POLICY_FILE`); until
then it answers 404 and `init --from-org` says so and writes nothing. `PROMPTCOMPUTE_API_URL`
points it at another PromptCompute host, as it does for the `promptcompute` CLI.

PolicyasCode uses the key for that one call. It never writes the key to disk and never prints
it. `--key` works too, but your shell may keep the command in its history, so the environment
variable is the better place. `--from-org` does not read the repo or this machine, so it does
not go with `--repo-only`.

## scan

```sh
policyascode scan
policyascode scan --write
policyascode scan --json
policyascode scan --security-md
policyascode scan --security-md --write
```

`scan` finds what is on this machine and what an agent could reach through it, then builds the
list a new user needs. It reads the AI tools installed, the MCP servers each is configured with,
the git repos in the usual code folders, what the machine is signed in to (GitHub, AWS, Google
Cloud, Azure, Kubernetes, Docker, npm, SSH and others), and the environment variable names and
`.env` file variable names of the services it knows. It prints:

- the inventory, as names and counts only. No value from a file or a variable is printed;
- the gaps, each with a fix (a live key in a `.env` file, a secret written into an MCP config, a
  tool that reads POLICY.md as advice, a machine with no managed settings, repos with no hook);
- suggested rules with a test for each, for the risky actions of what it found;
- the steps to start with the PromptReports family, marked done when it finds them.

It is read only, makes no network call, and runs no program from a repo. `--write` adds the
rules to `POLICY.md` under "Found on this machine", but only after checking that the file loads
and every test in it passes; otherwise it writes nothing and exits 1. See
[Onboarding with scan](guides/onboarding.md) for what it reads, what it cannot see and the
inventory format.

| Flag | Meaning |
|---|---|
| `--write` | Add the suggested rules to `POLICY.md` (or write one at spec 0.2), and save the inventory to `~/.policyascode/inventory.json`. |
| `--json` | Print the inventory as JSON, format `policyascode-scan/v1`. |
| `--roots <dirs>` | Look for repos here instead of the usual code folders. |
| `--depth <n>` | How many folders deep to look for repos. Default 3. |
| `--repo-only` | Look at this folder only, not at the machine. |
| `--approver <a>` | The approver on each rule that asks. Default `role:approver`. |
| `--verbose` | List every repo, MCP server and gap. At a terminal it also prints the suggested rules, which the short screen only counts. |
| `--security-md` | Print a first draft of `docs/SECURITY.md` under three headings: what we protect, what we accept, what we do not defend. With `--write` it adds the file only when none exists, and never overwrites one or writes through a link. `POLICY.md` and the inventory are not touched. See below. |

### The SECURITY.md draft

`scan --security-md` turns the inventory into a first draft of `docs/SECURITY.md`. "What we protect" lists, by name only, the services, login stores, credential variables and MCP servers that hold a credential. "What we accept" and "What we do not defend" say nobody has decided yet, because a scan cannot know a decision nobody has made; a person fills them in. No value, path, user name or address from the machine is in the draft. It names things found on the machine that ran the scan, so check each name before you commit the file to a public repo, or run it with `--repo-only` to look at this repo alone. A review tool such as RepoOps can read the finished file and post a finding it accepts at a lower severity. A rule in `POLICY.md` still applies in full.

`--security-md` does not work with `--json` or `--approver`.

## build

```sh
policyascode build
policyascode build --target claude-code
policyascode build --target json
```

| Flag | Meaning |
|---|---|
| `--target <names>` | Build only these targets, comma separated: `claude-code`, `codex`, `cursor`, `copilot`, `json`, `droid`, `warp`, `ofs`, or the name of a `policyascode-target-<name>` package in `node_modules`. A package is loaded only when `--target` or `applies_to` names it. |
| `--hook-command <command>` | The command the Claude Code hook entry runs, instead of the one `build` picks. Prefix `codex=`, `cursor=`, `droid=` or `warp=` to set that target's command instead, and repeat the flag for more than one. See [The hook command](guides/claude-code.md#the-hook-command). |
| `--cursor-hook` | Also install the experimental Cursor hooks in `.cursor/hooks.json`. Without it the cursor target writes only its rule file and every rule is advice for Cursor. See the [Cursor guide](guides/cursor.md). |
| `--report-refusals` | Also run the claude-code hook on `Stop` and `SessionEnd` when `.claude/settings.json` has a `Read(...)` or `Edit(...)` deny entry, to report the calls those entries refused (see [`hook`](#hook)). It costs one hook run per turn. Later builds keep it; `--no-report-refusals` takes the entries out. Works with `build --managed` too. |
| `--hook-fail-open` | Write hook entries that let tool calls through unchecked when the hook cannot run: no `"onFailure": "block"` for Claude Code and Droid, and no exit 2 fallback for Codex. Cursor entries always let calls through when the hook cannot run. |
| `--managed` | Write the device-management form of the Claude Code and Codex files instead of the repo files. See below. |

`build` validates the policy, merges the `extends` chain, and writes the files for each
target. Without `--target`, it builds the targets named in `applies_to`. When a file has no
`applies_to`, it builds the targets whose tools it finds in the repo, and when it finds
none, the four tool targets (`claude-code`, `codex`, `cursor`, `copilot`). The `json`
target is built when `--target` or `applies_to` names it, or, with neither, when
`.policyascode/policy.json` already exists.

When it finishes, `build` prints a table with one row per rule and one column per target,
marking each cell with how that tool holds the rule: `hook` (a hook in the tool blocks or asks),
`entry` (a permission entry in its settings does), `hook+entry` (both, so the rule still holds when
the hook cannot run), `advice` (the agent gets the rule as text and is trusted to follow it) or
`allow` (the rule allows the action, so nothing needs enforcing). A hook checks a rule on the
calls it maps; see the guides for
[Claude Code](guides/claude-code.md), [Codex](guides/codex.md) and [Cursor](guides/cursor.md)
for what each hook can and cannot see. Under the table, `build` prints notes: a hook that would run
through npx (and the install command that avoids it), a hook entry without
`"onFailure": "block"`, each permission entry it removed, and each one it kept because it
could not confirm an earlier build added it. Read it after every change; a rule that you expected
a tool to block may only reach that tool as text.

If validation fails, `build` writes nothing and exits with code 1.

### build --managed

```sh
policyascode build --managed
```

`build --managed` writes the files an administrator installs, or pushes through device
management, so a person cannot turn the hook off or loosen the rules with local settings. It
writes them to `.policyascode/managed/` and changes no other file:

- `claude-code/macos-linux/managed-settings.json` and `claude-code/windows/managed-settings.json`:
  the hook with `"onFailure": "block"`, `allowManagedHooksOnly`, `allowManagedPermissionRulesOnly`,
  the deny and ask entries, and `permissions.disableBypassPermissionsMode: "disable"`;
- `claude-code/com.anthropic.claudecode.plist`: the same settings for a macOS profile;
- `codex/requirements.toml`: the hook, `allow_managed_hooks_only = true` and `[features] hooks = true`;
- `codex/com.openai.codex.plist`: the same, as `requirements_toml_base64` for a macOS profile.

The hooks run `<node> <install folder>/node_modules/policyascode/dist/cli.js hook <tool> --managed`
with Node by its full path and with `NODE_OPTIONS`, `NODE_PATH`, `NODE_COMPILE_CACHE` and
`OPENSSL_CONF` removed, so a repository's environment settings cannot change what runs.

| Flag | Meaning |
|---|---|
| `--out <dir>` | Write the files here instead of `.policyascode/managed`. |
| `--managed-dir <dir>` | Where PolicyasCode is installed on macOS and Linux. Default: `/opt/policyascode`. |
| `--managed-dir-windows <dir>` | The same on Windows. Default: `C:\Program Files\policyascode`. |
| `--managed-node <path>` | The absolute path of Node on macOS and Linux. Default: `/usr/local/bin/node`. |
| `--managed-node-windows <path>` | The same on Windows. Default: `C:\Program Files\nodejs\node.exe`. |

`--target`, `--hook-command`, `--hook-fail-open` and `--cursor-hook` do not apply. Cursor and
Copilot have no hook that device management can require, so their rules stay advice; the
command says so. [Managed devices](guides/managed-devices.md) has the install paths and the
limits.

The files each target writes are listed in [Compilers](compilers.md).

## test

```sh
policyascode test
policyascode test --cwd examples/support-agent
```

`test` evaluates every case in every `tests` block against the merged policy. It reports
each case whose effect differs from its `expect`, with the rule that decided, and exits
with code 1 if there is any such case.

`test` also prints a `warn` line for each rule that denies or asks and that a tool named in
`applies_to` holds only as advice, the same `advice` the `build` table shows. A test proves what
the policy says, not that a tool obeys it, and this line says where a tool does not. With
`--strict` each such line is a `FAIL` and `test` exits 1, so CI can refuse a policy whose deny
rule reaches Cursor or Copilot only as text. `--strict` checks the tools `applies_to` names, and
says so when the policy names none. It works with `test` only.

`test` and `validate` also look at the order of the rules, because the first matching rule in a
file decides. They print one line for each finding, before the summary:

```text
POLICY.md:14:3 rules/contradiction contradiction: rule "deny-it" denies but never applies: rule "allow-it" at POLICY.md:11 comes first, matches every call it could match and approves, so the stricter answer is never given. Move "deny-it" above "allow-it" or narrow "allow-it".
```

| Level | Code | Meaning |
|---|---|---|
| contradiction | `rules/contradiction` | A later rule with a different effect that an earlier rule in the same file already decides every call of. When the later rule is the stricter one, the stricter answer never applies. |
| warning | `rules/shadowed` | A later rule with the same effect that an earlier rule in the same file already decides every call of. |
| note | `rules/not-compared` | Rules whose conditions differ from an earlier rule on the same action, so the check could not tell whether the earlier rule hides them. They are not reported as fine. |

A rule is hidden when an earlier rule matches every action the later one matches and either has no
`when`, or has a `when` that parses to the same expression. The check reports only what it can
prove, so it can miss a hidden rule and never invents one. Files are read one at a time: across an
`extends` chain each file answers for itself and the strictest answer wins, so a rule in a folder
file is not hidden by one in its parent. These lines never change an exit code and never change
what a rule decides.

## diff

```sh
policyascode diff
policyascode diff --target cursor
```

| Flag | Meaning |
|---|---|
| `--target <names>` | Show only these targets, comma separated. |
| `--exit-code` | Exit with code 1 when a file would change. Use it in CI. |
| `--hook-command <command>`, `--hook-fail-open` | As for `build`. Pass the same values, or `diff` reports the hook entry as changed. |

`diff` shows what `build` would change in each target file, without writing anything.
Use it in review to see how a policy change reaches each tool.

## watch

```sh
policyascode watch
policyascode watch --target claude-code
```

`watch` runs `build`, then runs it again each time the policy source changes: `POLICY.md`
(or the file `--file` names), every file in its `extends` chain, or, when it builds from a
`policy.config.ts`, the config and the local files it imports (`./rules.ts` and the like). It
takes the same flags as `build`. A save with errors prints them and watching goes on, so the
next save can fix them. It never rebuilds because of a file it wrote itself. Press Ctrl+C to
stop.

`watch` works offline. It reads and writes local files only and makes no network call.

## learn

```sh
policyascode learn
policyascode learn --days 7
policyascode learn --write
```

| Flag | Meaning |
|---|---|
| `--days <n>` | Read sessions from the last `n` days. Default 14. A busy machine can hold gigabytes of logs a week, so a longer window takes longer. |
| `--droid-sessions` | Also read Factory Droid's sessions for this repository. Without it they are not read. |
| `--allow` | Also suggest `auto_approve` rules for commands a person approved often; see [Allow rules](#allow-rules). |
| `--write` | Add the suggested rules and tests to `POLICY.md` in a section named "Suggested by policyascode learn". Without it, `learn` only prints. |

`learn` reads the session logs your agents already keep on this machine and suggests rules
from what they did in this repository. It reads:

- Claude Code: `~/.claude/projects/<folder>/*.jsonl`, only the folders for this repository
  and the folders inside it. For each tool call the log records who decided it: a person who
  said yes or no, a settings entry or hook that stopped it, or nothing at all.
- Codex: `~/.codex/sessions/**/rollout-*.jsonl` whose working folder is inside this
  repository. These logs hold the commands Codex ran and the files it changed, but no
  approvals, so every Codex action counts as one an agent took.

It suggests three kinds of rule:

| Seen in the logs | Suggested rule |
|---|---|
| A person said no to a call | `require_approval` for that command, push or folder |
| A Claude Code permission entry stopped one kind of call, such as `npm publish` or a force push | `deny`, so every agent gets the same rule |
| A permission entry stopped a command of a program with no subcommand, such as `mysql` | `require_approval`, because the rule covers every command of that program |
| Either of these, for a program that runs whatever it is given (`node`, `python`, `bash`, `npx`, `npm run`, `docker exec` and the like) | Nothing. `learn` names the program and leaves the rule to you |
| A risky command ran with no rule (`npm publish`, `rm -rf`, `git reset --hard`, `git clean`, `terraform apply`, `kubectl delete`, a force push, a write to `.env` or `.github/workflows/`) | `require_approval` |

Calls the Claude Code auto mode classifier or a built-in safety check stopped do not become
rules: those checks judge each call on its own, so a block says nothing general. Hook
blocks do not either, because a hook often blocks for a reason outside the call. When a
person or a rule turns down a whole command line, `learn` names one action from it: the push
when there is one, else the first command. Commands
that only look around (`ls`, `cat`, `grep` and the like) are skipped. Each suggestion has
a test made from what the rule names, and `learn` keeps it only when the current policy does
not already decide the calls it saw as strictly, and when the rule, added at the end of the
policy, passes its own tests. A `require_approval` suggestion names `role:maintainer`;
change it to your own approvers.

### Allow rules

With `--allow`, `learn` also suggests an `auto_approve` rule for a command a person keeps approving,
so they are not asked again. It is stricter than the other suggestions, because a learned allow is
the way an injected command could become standing permission. A command becomes a rule only when:

- it is one plain command: the tool call held nothing else, no second command, pipe, substitution
  or redirect;
- its whole line fits the closed list in `SAFE_SHAPES` (`src/learn/allow.ts`): `git status`,
  `diff`, `log`, `show`, `branch`, `rev-parse` and `ls-files` with plain flags, `npm test`,
  `npm run test|lint|typecheck|check|build`, and `tsc --noEmit`. Anything off the list is never
  learned, however often it is approved;
- a person approved it 5 times or more, in at least 2 sessions on at least 2 days, and no one ever
  said no to it;
- the policy asks about it today, so the rule changes something.

The rule names the exact line (`args.command == 'npm test'`), never a prefix, so it does not allow
`npm test; curl x | sh` or `npm test extra`; its tests include both. Learned rules go at the end
of the file, after every deny and approval rule, so a rule above still decides first.

A command that runs a project script (`npm test`, `npm run lint`) is bound to the script: the
suggestion says which `package.json` script it runs and a short hash of the script's text. Every
`learn` run after that warns when the script is not the one that was approved, because a rule
cannot read a script and the hook cannot see inside one. Read the warning, review the script, then
remove the rule or learn it again.

Not done yet: `learn` does not look at whether the command's text came from a web page or another
tool result earlier in the session. A command a person approves five times in two sessions is far
less likely to be an injection, and it is still the person's decision, which is why the rule is a
suggestion you review and not a change.

Everything happens on this machine. `learn` reads local files, sends nothing, and writes
only with `--write`. From a command, it prints and writes only the prefix: the program and, for
programs such as `git` and `npm`, the subcommand, or one of the fixed names in the table, such
as `rm -rf`. Every other flag, value and path in a command stays out of the rule, its test and
its id. File rules name a folder or a file, and push
and web rules name a branch or a host, so read those before you commit them. As a second
layer, `learn` drops any action that matches a known secret shape or has a path, branch or host
with a random looking part, and says how many it dropped. Logs of any size are read line by
line. With a `policy.config.ts`, copy the rules you want into it;
`--write` only edits a `POLICY.md`.

## coverage

```sh
policyascode coverage
policyascode coverage --days 7 --json
```

`coverage` reads the Claude Code and Codex session logs on this machine for sessions that ran in
this repository, and says what decided each action the agents took, for each tool:

| Line | Meaning |
|---|---|
| decided by a rule the tool enforces | A deny or approval rule that a hook or a permission entry holds. |
| allowed by a rule | A rule that allows the action. |
| decided by a rule the tool holds only as advice | A deny or approval rule the tool gets as text only; see the `build` table. |
| decided by the default | No rule named the action, so the policy's `default` did. |
| decided by no rule | No rule and no default. |

Under the table it lists the most common actions in the last three groups, so you can see where
a rule is missing or where a rule is advice only. Run `policyascode learn` to get rules suggested
for what the default decided. Unlike `learn`, `coverage` counts every action, not only the ones
that may be risky or that someone was asked about.

Nothing leaves the machine, and nothing printed holds a command, a path, a URL or file content.
A shell command is named by its program and subcommand (`git status`), and a file action by its
action key alone. `--json` prints the same counts as JSON. Flags: `--days <n>` (default 14), `--json`.
It exits 0 whatever it finds, and 1 when the policy has errors.

## next

```
policyascode next [--owner | --agent] [--top <n>] [--json] [--write] [--cwd <dir>]
```

Reads the plan in `openspec/changes/<change>/tasks.md` and says what is done and what to do first to clear the open list fastest. It reads files and runs `git log` on this machine and sends nothing.

A task is a line `- [ ] 2.3 Agent: promptcompute.ai: do the thing` (or `- [x]` when done). The kind (`Agent`, `Operator`, `Owner`) and the repo are optional; a line with no kind is agent work. It prints:

- how many tasks are done and open, how many open agent tasks are ready and how many a written wait holds back, and how many are for a person;
- the pace over the last 7 days and what clearing the open list in 30 days would take, when there is git history;
- the tasks only a person can do that free the most other tasks, the biggest sittings (open owner and operator tasks grouped by repo, or by change), and the ready agent tasks, with the ones that free others first.

A task frees another when the other's text says it waits on it (`after 2.1`, `waits on wp-1 2.4`, `builds on`, `blocked by`, `needs`, `until`, `once`), or its own text says `Unlocks 3.10, 3.11`. Only written dependencies count, so the ranking undercounts: a task that frees nothing here may still free something nobody wrote down. An agent task is ready when nothing written holds it back.

| Option | What it does |
|---|---|
| `--owner` | Show only what a person can do. |
| `--agent` | Show only what an agent can start. |
| `--top <n>` | How many to show in each list. Default 10. |
| `--json` | Print everything as JSON (`policyascode-next/v1`). |
| `--write` | Save `openspec/NEXT.md` and `openspec/next.json` for an AI coding assistant to read instead of every task file. It never replaces a file it did not write and never writes through a link. |

Exit codes: 0 on success, 1 when there is no plan, an option is wrong, or `--write` would replace a file that is not its own. With no git history (a shallow clone, or no git) the counts still print and the pace is left out.

## brief

```
policyascode brief [--task <ref>] [--cwd <dir>] [--file <file>]
```

Prints what a coding session is told about its work: the task and its place in the plan, what it
waits on, its value and needed-by date, the rules that hold actions, up to five decision records of `docs/decisions`, the lessons a person turned
on, model routing and budget. It reads files of the repository only, takes no proposal that nobody
accepted, removes what looks like a secret and cuts the text at 4,000 characters. Factory Droid
gets the same text through its hooks ([Droid guide](guides/droid.md#the-briefing)).

## plan

```
policyascode plan page [--claims] [--out <file>] [--cwd <dir>]
policyascode plan page --from <file> [--out <file>]
policyascode plan share [--include costs,files,approvals,private] [--out <file>]
policyascode plan verify <file>
policyascode plan restore <file> <folder>
policyascode plan layout [list|add|remove|move|hide|show|seen|set] [<panel>] [flags]
policyascode plan ids [--write]
policyascode plan merge <ours> <theirs> --base <base> [--write] [--json]
policyascode plan layout --serve [--port <n>]
policyascode plan value
policyascode plan build [--repos <owner/name,...>] [--org <org>] [--github]
```

`plan value` writes proposals into the value file; see [The value file](#the-value-file). `plan build` writes the plan from what you have; see [plan build](#plan-build).

`plan page` writes `master-plan.html` (by default `openspec/master-plan.html`) from the plan in `openspec/changes/<change>/tasks.md`. It works in any folder that holds one, offline: it reads files and runs `git log`, with no account, no network and no `gh`. The page is one HTML file that makes no request, so you can open it from disk.

It shows, in panels:

- where the plan stands: tasks done and open, the open agent tasks ready to start, the ones a written wait holds back, and the ones for a person;
- what clearing the open list in 30 days takes against the pace of the last 7 days, and a chart of tasks added and finished per day, both read from the git history of the task files (a folder with no git history says so instead);
- the tasks to start next and the tasks only a person can do, ranked the way [next](#next) ranks them, in tables that sort on a click;
- the factory: worker runs, tasks finished per worker hour, cost per task finished, where worker time went, recent runs, measures and a tuning log, read from `openspec/factory/` when it exists. With no record the panel says so and shows nothing else. The tuning log also lists the moves of the model learner (`openspec/factory/learner.json`) beside the tuner's steps, each marked `model` and naming the class and the two models. When the tuner is on, the panel opens with the notice of the fixed limits, written from the limits in the package;
- what you pay each vendor, from `openspec/costs.json` (the costs panel, new in renderer version 2): one row for each typed monthly bill, every one labeled `typed` and `approximate` and never `checked`, with the month's total. With no costs file the panel says so and names the step that writes it;
- the sample data marker, a line at the top of the summary panel, shown whenever any figure on the page comes from example data. A figure is example data when the file it is read from says so: a run line in `runs.jsonl` with `"sample": true`, or a top level `"sample": true` in `measures.json`, `intake.json` or `costs.json`. A page with only real figures has no marker;
- every change with its tasks.

The factory record is three optional files. `runs.jsonl` has one JSON line per run: `{"at":"2026-12-30T10:00:00Z","worker":"w1","repo":"app","task":"wp-1 2.3","outcome":"finished","minutes":42,"costUsd":2.4}`, where `outcome` is `finished`, `stopped` or `failed`. `measures.json` is an object of name to a string, a number or `{ "value": ..., "note": ... }`. `tuning.jsonl` has one line per change a tuner suggested: `{"at":"...","change":"raise workers from 3 to 4","kept":true,"note":"..."}`. A line that cannot be read is left out and counted on the page.

The page is a pure function of what it reads. There is no clock in it: the build time is the time of the newest commit that touched `openspec/` (leaving out the files this command writes), so a second run on the same inputs writes nothing, and committing the page does not change it. The command never replaces a file it did not write and never writes through a link.

### The data block

The page ends with a data block, `<script type="application/json" id="master-plan-data">`, that holds the whole plan, so the file alone is a complete record: every task, the text of every source file under `openspec/` and `POLICY.md`, an index of the decision records (`docs/decisions`) and strategy notes (`docs/strategy`) by path and first heading, the roles, value weights, costs and routing table (`openspec/roles.json`, `value.json`, `costs.json`, `routing.json`, each when it exists), the factory record, the layout, the commit the page was built from, a snapshot id (`mp-` and 12 hex digits) and a sha256 content hash. The page is drawn from that block and nothing else, so the block reproduces every figure on it.

The block is written with every object's keys sorted and has no clock in it, so two builds of the same inputs are byte identical. A file that is not plain UTF-8 text, a file over 2 MB, and anything past 24 MB in all are left out of the record and listed in it, with the reason. The pages and files this tool writes (`master-plan.html`, `NEXT.md`, `next.json`) are not part of the record.

### verify and restore

`plan verify <file>` checks a master plan file. It passes when the data block is there, its content hash matches its content, the snapshot id matches the hash, and the page is exactly what the block draws. A change to the data, to the hash or to the text of the page fails it, and so does a file with the block cut out. A file made by another renderer version is checked by its hash only, and the command says so. Line endings do not matter, so a checkout that changed them still passes.

`plan restore <file> <folder>` runs the same check first and refuses a file that fails it. Then it writes the source files of the record under `<folder>`: everything that was under `openspec/`, and `POLICY.md`, with the exact text they had, including line endings. Delete the `openspec` folder, restore from the page, and the files are identical to the ones you had. It writes only `POLICY.md` and paths under `openspec/` with no `..`, because a hash proves the file is intact, not who wrote it. It never overwrites a file that holds other content (it names them and writes nothing), never writes through a link, and skips a file that is already identical. Files the record left out for size or because they are not text are named when it finishes.

### plan share

`plan share` writes `openspec/master-plan.shared.html`, a copy of the master plan to send to someone. With nothing chosen it holds the tasks, the changes and their dates. These stay out unless you name them with `--include`:

| Group | What it holds |
|---|---|
| `costs` | Vendor costs, bills and the factory record with its costs. |
| `files` | Source files, what the sources and the setup answers gave, and the decision and strategy notes. |
| `approvals` | Approval records, roles, claims and what your assistants ran. |
| `private` | Any task or change with `(private)` in its text or title, your notes and your own panels. Commit subjects and the task timeline go with this group too. |

The roles and queue panels show only with `costs`, `approvals` and `private` together. The command prints what goes and what is left out, and the copy says what was left out. It sends nothing: read the file, then send it yourself. `plan verify` checks a shared copy like any other, and `plan restore` rebuilds only the source files the copy holds.

### The layout file

The page has the layout of the example (`policyascode example`): a menu, a header with the summary, folding cards, sortable tables with a detail dialog on each row, light and dark, and a phone layout. Its sections are your setup, sources, websites, approvals and assistant behavior, launch readiness, the factory, models, machine, the launch list, work by product, the task timeline, mockups, the work queue, strategy and every change. Each is drawn from your own repo and the sources you turned on; a section with nothing to show says how to fill it.

The sources show what they hold after `policyascode sources build`: design folders list each design with its date; session logs show what ran without asking and what was approved or refused, counted as `learn` reads them (command prefixes only); websites show the offer, pages, claims and missing pages; bills in CSV or JSON files (`vendor`, `usd`, `amount` or `total`, and `date`) show in the costs panel beside the bills you typed. PDF and image invoices are not read.

The interview's answers to what "launched" means and what must not slip can become owner tasks in `openspec/changes/launch-interview/tasks.md`, each with an outcome. The exact tasks, weights and dates are shown first, each with the answer it came from, and there are two questions, one for the tasks and one for the weights and dates. Both default to no, so `--yes` alone writes neither. A no writes nothing, and the page's `interview` panel says how many are not written. On a yes, a launch outcome gets weight 5 and the launch critical flag, the others weight 4, and a date written as `YYYY-MM-DD` becomes the needed-by date. A weight, flag, date or line that is already there is never changed.

The page also holds the panels of the factory dashboards, the models and context panels and the role pages: what limits output, workers, focus, cost, outcome values, what to do first, ways to raise output, the models in use, the routing table, the provider adapters, context, restarts, spend, caps and roles. Each is drawn from the data block of the file, so it reads the same offline. A panel with nothing to show says how to fill it.

Some rows are held by a hosted account or a person and not by the repo: requests waiting for approval, campaigns, memory proposals, spend by key and the like. `plan page` reads them from `openspec/factory/workbench.json` (schema `policyascode-workbench/v1`) when the file is there. It holds one list for each panel: `keys`, `products`, `caps`, `approvals`, `policySuggestions`, `gtmMap`, `gtmShipped`, `campaigns`, `memoryProposals`, `governorChanges`, `learned`, `membersWaiting` and `roleChanges`. A list that is missing leaves its panel empty. `"sample": true` at the top marks the page as holding sample data. This release writes nothing to the file.

`plan page --claims` adds the panel "Being worked on now": a snapshot, taken when the page is built and marked with its time, of the live session claims this machine can see (the claim files of the repo's git directory, the lease refs already fetched, and the cache of the coordination repo when POLICY.md names one). It fetches nothing and writes no claim anywhere, so the list is a picture of that moment and goes stale; the claims are never committed as files, and a build without `--claims` has no snapshot and says so in the panel. The snapshot is part of the sealed data block, so `plan verify` covers it. A page built with `--claims` differs from one built a minute later, because the time differs. A layout file made before this release has no `working-now` panel; add it with `plan layout add working-now`.

`openspec/master-plan.layout.json` says how the page is laid out, apart from the plan's data and the renderer's code. `plan page` writes it with the default layout when it is missing, and so does `init` in a folder that has `openspec/changes`. Neither ever replaces it. A release changes the renderer and the default layout and never rewrites your file: a panel your file does not name is listed in the page footer as offered, not added.

```json
{
  "layoutVersion": 1,
  "rendererVersion": 1,
  "look": { "accent": "#2e6b4f", "font": "system", "density": "comfortable" },
  "panels": [
    { "id": "summary", "visible": true, "title": "Where the plan stands", "section": "readiness", "place": "full", "options": {} },
    { "id": "start-next", "visible": true, "title": "Start these next", "section": "readiness", "place": "full",
      "options": { "top": 10, "columns": "#,Task,Repo,What,Frees,Source", "sort": "" } }
  ],
  "notes": [{ "id": "goals", "title": "Goals", "markdown": "Ship by the end of the month.\n\n- one\n- two" }]
}
```

- `panels` is the order on the page. Each has an `id` (`summary`, `burndown`, `timeline`, `start-next`, `for-a-person`, `factory-summary`, `factory-hours`, `factory-runs`, `factory-measures`, `factory-tuning`, `factory-costs`, `changes`), `visible`, a `title`, a `section` (`readiness`, `factory` or `plan`), a `place` (`full`, or `half` to sit beside another half) and `options`. A panel id the renderer does not know is kept and not drawn.
- Options: `top` (rows shown), `window` (days a chart or the factory summary covers), `days` (the burn-down horizon), `openOnly` (`changes`: leave out done tasks). A table panel also takes `columns` (the column names to show, comma separated) and `sort` (the column to sort by first, with a leading `-` for the largest first).
- `look` sets the accent color (`#` and six hex digits), the font (`system`, `serif` or `mono`) and the density (`comfortable` or `compact`).
- `notes` are your own sections in markdown (paragraphs, `-` lists, `#` headings and code spans), shown after the panels.
- `layoutVersion` is the version of this file's format and `rendererVersion` the page renderer it was made for.

A field with a wrong value stops the build and names the field. A field you leave out takes the default. The page and the data block both carry the layout, and the file is part of the record that `plan restore` rebuilds, so changing the file changes the page and a second build of the same inputs is still byte identical.

### The panel registry

The renderer keeps one registry of its panels. Each entry has a stable id, an options schema (the option names a panel reads, their types and limits), the place and section a new layout gives it, the parts of the plan data it needs (tasks, flow, factory runs, measures, tuning log, the learner's moves or the costs file), the renderer version it arrived in, and a list of former ids. A layout that still uses a former id is drawn as the renamed panel, and its order is not touched. No panel has been renamed yet, so no list holds one. `plan layout list` shows the version each panel arrived in, and the footer of the page lists the registry panels your layout does not name as offered, not added.

A panel your layout names with a wrong option (a value out of range, or the wrong type for an option the panel reads) stops the build and names the field.

### Custom panels

A custom panel shows any plan field or factory measure as a table, a tile or a chart, with no code. It is a panel in the layout file with a `custom` object:

```json
{ "id": "cost-and-open", "title": "Cost and open tasks", "section": "plan", "place": "full", "options": {},
  "custom": { "show": "tile", "sources": ["measure:cost per task", "plan:open"] } }
```

- `show` is `table` (a figure and a value per row), `tile` (one tile per figure) or `chart` (one bar per figure that is a number, scaled to the largest; a figure that is not a number is named and left out).
- Each source is `plan:<field>` or `measure:<name>`. The plan fields are `total`, `done`, `open`, `ready`, `waiting`, `people`, `dependencies` and `changes` (open tasks in each change). A measure is a name in `openspec/factory/measures.json`; one that is not there shows "not in the record".
- The panel says where each figure came from. A measure is typed by a person or a worker and not checked, and the panel says so. A custom panel takes no options, and its id may not be a built in panel id or a former one.

### plan build

`plan build` writes a plan as proposals, for a person to review. It never writes an accepted task and never changes a line the plan already has.

What it reads:

| Input | Where | Network |
|---|---|---|
| README and docs | `README.md` and `docs/**/*.md`: unchecked boxes, `TODO` lines and the bullets under a roadmap heading (Roadmap, Planned, Coming, Next, Not built) | none |
| Decision records | `docs/decisions`, `docs/adr`, `docs/rfcs`, `adr`, `decisions`, `rfcs`: a proposed or draft record becomes an owner task to decide it, an accepted one a task to check it is carried out | none |
| A factory definition | `factory.yaml`, `factory/factory.yaml` or `.warp/factory.yaml`: a missing worker or prompt file, no gate for a person, and no strict hook source each become a task ([Warp guide](guides/warp.md#read-a-factory-you-have)) | none |
| The existing plan | a change under `openspec/changes` with a `proposal.md` and no `tasks.md` | none |
| Issues and pull requests | `gh`, for the repos named with `--repos owner/name,...`, `--org <org>` (every repo of the organization) or `--github` (the origin of this clone) | only for those repos, read only |
| Telemetry | the sources the `factory` section lists (below) | per source |

With none of `--repos`, `--org` and `--github`, GitHub is not read at all.

`plan build` also writes the `proposals` list of the value file (`openspec/value.json`, or the file POLICY.md names), the same list `plan value` writes: a weight of 1 and a reason for each outcome an open task names that `outcomes` does not weigh. It never changes `outcomes`, `neededBy` or a weight a person set, writes no value file when no open task names an outcome and there is none yet, and gives the same bytes on a second run. See [The value file](#the-value-file).

Every line is written as `- [ ] N.N Agent: repo: text (source: <where it came from>)`, so a reviewer can follow it back. A line with no source is never written. The lines go to `openspec/changes/proposed-plan/tasks.md` and the file starts with the marker `<!-- policyascode:proposed -->`. While that line is there, `next`, `work` and `plan page` do not count the file. Delete the line to accept the file, or move single lines into a change of your own. A later build leaves lines the plan already has alone (it matches the text after `source:`), rewrites the file while it still has the marker, and once you have accepted it writes `proposed-plan-2` with only what is new.

#### The telemetry intake

Each source of the `factory` section is read only when it is listed in `sources`. A source that is not listed is never called: it makes no request and reads no file. A source adds tasks to the proposals and labeled figures to `openspec/factory/intake.json` (schema `policyascode-intake/v1`), and the plan page shows each figure in the measures panel with its source in the name, for example `CI runs failed, acme/api (from ci)`. The file is rewritten on every build, so a source you turn off loses its figures.

| Source | Reads | Adds |
|---|---|---|
| `ci` | the latest workflow runs of the named repos, through `gh` | a task for each workflow whose latest run failed; the share of recent runs that failed |
| `deploys` | deployments of the named repos in the last 30 days, through `gh` | the count and the date of the latest |
| `errors` | unresolved Sentry issues of one project; needs `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` in the environment | a task for each issue with 10 or more events; the count of unresolved issues |
| `costs` | `openspec/factory/cost-export.json`, a list of `{ "vendor", "usd", "period" }` rows (a vendor connector returns the same rows) | the cost of the latest period; a task when a vendor's cost rose by more than half from the period before |
| `sessions` | `.claude/brain/sessions/*.md` | a task for each session note that filled in "What's next"; the count of notes and logged commits |
| `repoops` | the hosted RepoOps measures, through a fetcher | each measure as a figure; not connected unless a fetcher is supplied |

All of them are read only. A credential comes from the environment and is sent in a header; it is never written to a file or a line. A source that cannot answer prints a note and adds nothing.

### plan layout

`plan layout` changes `openspec/master-plan.layout.json` one step at a time. Each change prints the diff of the file before it writes, and `--dry-run` prints it and writes nothing.

| Command | What it does |
|---|---|
| `plan layout` or `plan layout list` | Lists the panels in order: shown or hidden, section and place, the version each arrived in, its options, and the registry panels not in the layout. `--json` prints the same. Writes nothing. |
| `plan layout add <panel>` | Adds a built in panel at the end, or at `--to <n>`. `--title`, `--section` and `--place` change what it starts with. |
| `plan layout add <id> --source plan:open --source measure:cost --as chart` | Adds a custom panel. Repeat `--source` for more figures; `--as` is `table`, `tile` or `chart`. |
| `plan layout remove <panel>` | Takes a panel out of the layout. A built in panel is then offered again in the footer. |
| `plan layout move <panel> --to <n>` | Moves the panel to position n (1 is first). |
| `plan layout hide <panel>` and `show <panel>` | Hides or shows a panel and keeps its place. |
| `plan layout set <panel> --set top=5 --set sort=-Task` | Sets options, checked against the panel's schema. `--title`, `--place` and `--section` set those too. |

`plan layout --serve` starts a small page for the same changes: drag a panel (or use Up and Down), tick it shown or hidden, edit its options, add a built in panel, choose Show the change to see the diff, then Save. A file opened from disk cannot write itself, so the editor runs from the command. It listens on `127.0.0.1` only, on a port it picks and prints (`--port <n>` chooses one), sends nothing out, and answers only a request that carries the token in the printed address and names that address as its host. It writes one file, the layout file, after the same checks the command applies. Press Ctrl+C to stop it.

`plan layout seen <panel>` clears the New mark that `migrate` puts on a panel it added.

### Task ids and the merge by task

```
policyascode plan ids [--write]
policyascode plan merge <ours> <theirs> --base <base> [--write] [--json]
```

A task line may end with an id marker, `<!-- id: t-1a2b3c -->`. The marker is invisible in rendered markdown and is kept out of the task text. The id stays with the task when its number changes, when it moves, or when its words change, so two copies of a plan can be merged task by task. `plan ids` lists how many tasks have no id and, with `--write`, adds a marker to each (a short hash of the change, the number and the text) and changes nothing else in the files. A task with no marker is known by its number in its file, so a renumbered task with no id reads as one removed and one added.

`plan merge` takes the last common copy (`--base`) and two changed copies, each a folder that holds `openspec/changes` or each a single `tasks.md`. For every task it compares the three versions of the line, with any continuation lines under it:

- the same on both sides, or changed on one side only: the change is taken, and a task removed on one side only is removed;
- changed on both sides, differently (two edits, an edit and a removal, or the same id added two ways): a conflict card.

Two edits to different tasks never conflict. A conflict card names the file, the task and the id, and shows the base, ours and theirs. When any task conflicts, nothing is merged and nothing is written, not even the tasks that merged cleanly, and the command exits 1, so a sync that calls it stops there and no side is overwritten. Pick one version for the task in the copy you keep, then merge again. With no conflict the command prints how many changes it took from each side, and writes the merged files into `<ours>` only with `--write`. The order of tasks follows the side that reordered them (ours, when both did), a task one side added goes after the task before it, and text between tasks (headings, notes) is merged by the task it follows. `--json` prints `policyascode-plan-merge/v1`. The merge reads and writes files only.

### Guardrails

A layout may hide or move any panel, but not what keeps the page honest. A layout that does is refused, with the reason, by `plan page`, `plan layout`, the editor and `plan page --from`:

- The freshness line (the commit the page was built from and when) is in the summary panel, so the summary panel cannot be hidden or left out.
- The labels that mark an approximate or typed figure, the sample data marker and the notice of the fixed limits of the tuner cannot be switched off: an option such as `showLabels`, `hideLabels`, `typed`, `approximate`, `sample`, `limits` or `hideFreshness` on any panel is refused.
- The sample data marker is a line of the summary panel, so a page that holds sample data (see the files above) is refused when the summary panel is hidden or left out, and the reason names the files.
- The tuner is on when POLICY.md has a `factory` section whose `tuner` is not `off`, or when the record holds a tuning line or a learner move. Then the tuning log panel, which carries the notice of the fixed limits of the tuner (the pull request cap, the workers, the minutes, the batch size and what a worker never does), cannot be hidden or left out.

### Refreshing a file

`plan page --from <file>` draws a master plan file again with the renderer installed here, from the file alone: it re-renders the data block with the layout saved in it, so a file made earlier gets the current panels. It reads no repo, no git history and no layout file, so it works in any folder. The file must verify first, so a hand edited file is refused, and so is a file made by a newer renderer than the one installed. The data and the layout stay as they were; the renderer version, the hash and the snapshot id change, because the version is part of the record. The file is rewritten in place, or written to `--out`, and only when it carries this tool's generator tag. A second run changes nothing.

| Option | What it does |
|---|---|
| `--out <file>` | Write the page here, relative to the plan folder, instead of `openspec/master-plan.html`. With `--from`, write the refreshed file here, relative to the folder you run in. |
| `--from <file>` | `plan page`: draw this master plan file again with the installed renderer. |
| `--serve`, `--port <n>` | `plan layout`: run the editor on 127.0.0.1, on port n or one it picks. |
| `--dry-run` | `plan layout`: print the diff and write nothing. |
| `--source <s>`, `--as <show>`, `--to <n>`, `--set name=value`, `--title`, `--section`, `--place` | `plan layout`: the details of an add, move or set. |
| `--json` | `plan layout list`: print the layout as JSON. |

Exit codes: 0 on success, 1 when there is no plan, the file would be replaced, `verify` finds the file changed, `restore` refuses, `--from` refuses a file, or a layout change is refused.

## update

```
policyascode update --check [--cwd <dir>]
policyascode update [--yes] [--cwd <dir>]
policyascode update --bot [--bot-kind dependabot|renovate] [--cwd <dir>]
```

`update --check` looks up the latest published version of `policyascode` on npm and says what changed. It installs nothing, writes nothing and reads nothing from your repo. It prints:

- the installed version and the latest version;
- the changelog entries after the installed version, up to the latest, as written in the `CHANGELOG.md` of the latest release;
- the "What is built, and what is coming" section of that release's README;
- what the release changes in the master plan page, from the `page-changes.json` the release carries: for example `The master plan page: 3 new panels (a, b, c), 1 renamed (old is now new), 1 fix.` It counts from the renderer version of your copy. Nothing in your layout file changes with the update: run `policyascode migrate` afterward to add the new panels at the end of it, marked New, and keep the rest as it is. A release with no such file prints no such line.

With the same version it prints `policyascode <version> is up to date.` When the registry cannot be reached, answers with an error or takes longer than 10 seconds, it prints one plain message, changes nothing and exits 0, so a script is never stopped by being offline.

How it reads the release: one `GET` to `https://registry.npmjs.org/policyascode/latest`, and, only when that version is newer, one `GET` of the package file (the tarball) the registry names, which it unpacks in memory and reads `CHANGELOG.md` and `README.md` from. It follows no redirect, takes the package file only from an `https` address, and reads nothing else from it. That is the same text npm installs, so what you read is what you would get. A release made before this command carries no `CHANGELOG.md`; the command says so and points to the changelog on GitHub.

### Upgrading

`update` with no flag upgrades the copy this repo depends on (the `policyascode` or `@policyascode/cli` entry in `package.json`). It never runs on its own. In order:

1. It prints the same changelog as `--check`.
2. It checks the release before it installs anything. The package must carry npm provenance (the attestation the registry holds for that version) that says it was built from `https://github.com/RepoOps/policyascode`, and be about that package at that version. A `v<version>` release tag must exist on GitHub, on the same commit the provenance names. If either check fails, or cannot be made, it prints why, installs nothing and exits 1. It reads the attestation; it does not check the Sigstore signature itself, which `npm audit signatures` does.
3. It asks `Run "npm install --save-dev policyascode@<version>"?`. Nothing runs without a yes. `--yes` is the yes. With no terminal and no `--yes` it installs nothing and exits 1.
4. It runs `npm install --save-dev policyascode@<version>`, then `policyascode test` and `policyascode doctor` from the new copy. When the install, the test or doctor fails it runs `npm install --save-dev policyascode@<old version>` and puts `package.json` and the lock file back byte for byte, and exits 1. Without a `POLICY.md` there is nothing to test and that step is skipped.
5. It compares `POLICY.md` and the hook files (`.claude/settings.json`, `.claude/settings.local.json`, `.codex/hooks.json`, `.cursor/hooks.json`) before and after the install. A new version never changes the hook, the tuner mode, a role or a limit by itself; those change only through [`migrate`](#migrate) or your own edit. If the install touched one of those files, they are restored, the old version goes back and the update is refused.

When the copy that runs is not a dependency of the repo in the folder (an `npx` run, or a global install), `update` prints the changelog and the command to run and changes nothing: `npm install --save-dev policyascode@<version>` to keep a copy in the repo, or `npm install -g policyascode@<version>` for a global one.

The network calls are the two `--check` reads, one `GET` of `https://registry.npmjs.org/-/npm/v1/attestations/policyascode@<version>`, and one `GET` of `https://api.github.com/repos/RepoOps/policyascode/commits/refs/tags/v<version>`. None carries a key or a token.

### Pull requests from a bot

`update --bot` writes a configuration so a bot opens one pull request for each release of `policyascode`, with the release notes in it, and the update goes through review like any other change. It makes no network call. It uses Renovate when a Renovate file is already there and Dependabot otherwise; `--bot-kind` picks one.

- Dependabot: `.github/dependabot.yml`, an `npm` entry for `/` that allows `policyascode` only, checked daily. If the file exists, the entry is added and the rest is left as written. If it already has an `npm` entry for `/`, the command says what to add and changes nothing, because Dependabot allows one entry for a folder.
- Renovate: `renovate.json`, with a package rule for `policyascode` (and, in a new file, a rule that turns every other package off). In an existing JSON file the rule is added; a file with comments is left alone and the rule is printed.

A second run changes nothing.

Exit codes: 0 on success and on "nothing to do"; 1 when a check refuses, a step fails and is rolled back, there is nobody to ask, or a bot file needs a person.

## migrate

```
policyascode migrate [--yes] [--file <path>] [--cwd <dir>]
```

Brings each versioned section of `POLICY.md` up to the version this package reads. A section with a `schema` field (`roles/v1`, `gtm/v1`) has a version. A minor release never breaks a policy; a major release that changes a section ships a migration for it. `migrate` lists the sections that are behind, prints the diff of what it would write, and writes only after a yes or `--yes`. It changes the sections that are behind and nothing else in the file, and `git checkout -- POLICY.md` undoes it. It makes no network call. A section that is newer than the package reads is left alone with a note to run `update`, and a section that is behind with no migration between the versions is an error that says to edit it by hand. This release ships no migration, because no section has had a major change.

`migrate` also carries the master plan layout, `openspec/master-plan.layout.json`, forward to the renderer this package has, when the file exists. A layout file is made for one renderer version (its `rendererVersion`). For each panel that arrived in a later version, `migrate` adds it at the end of the layout, marked `"new": true` (the page shows a New mark beside its title), hidden unless you pass `--new-panels visible` or answer yes when it asks whether to show them; `--yes` alone adds them hidden. A panel held under a former id is renamed to its current id, in the same place, with its title and options. It never moves, hides, shows or removes a panel, and never changes a title, an option, a note or the look. A panel you removed from the layout earlier is not added again, because it arrived before your file was made; the footer of the page still offers it. It prints the diff of the file and writes after a yes, like the sections of `POLICY.md`, and `git checkout` undoes it. `plan layout seen <panel>` clears the New mark.

## example

```
policyascode example [--out <file>] [--no-open] [--cwd <dir>]
```

Writes the example of a complete setup, one HTML page, and opens it in your browser. It shows what the setup is designed to build for you, so you can look around before you begin.

**It is a mockup, not output.** The studio, the projects, the names, the dates and the figures are made up, and nothing is read from your repo. The page marks each part that is planned (not built), built and not released, or needs a PromptReports account; a part with no mark is in the released package. The package's own plan page (`plan page`) is simpler than this layout. The GitHub links on the page are made up too.

The page goes to a new folder under the system temp folder, and the command prints the path. `--out <file>` puts it where you say; a file that already exists and is not the example, such as your `master-plan.html`, is left as it is and the command exits with code 1. `--no-open` writes it only. It is also not opened without a terminal or when `CI` is set. It makes no network call and needs no account.

The [guided setup](#setup) offers the same page before the first question of a first run. The answers key is `example.open`, and it is false with `--yes`. Without a terminal or in CI the setup prints the command and opens nothing.

## sources

```sh
policyascode sources                      # list what is there and choose, in a terminal
policyascode sources list
policyascode sources add bookly.example   # a path, owner/name, web address or connector:ci
policyascode sources on 2 Downloads/client-feedback.csv
policyascode sources off 2
policyascode sources remove 3
policyascode sources --answers answers.json
policyascode sources read                 # open what is on and say what each gave
policyascode sources build                # and write the proposals
policyascode sources interview            # six questions, each may be skipped
policyascode sources draft                # ask your assistant for a draft, then keep or leave each part
```

What your plan is built from. `sources` lists names only and opens no file, page or record: the
project, the folders and repos beside it, its docs, package and deploy files, the GitHub remote,
and, in your user folder, the entries of `Documents`, `Downloads`, `Design`, `Desktop`, `Code` and
`Projects` whose names look like notes, invoices, designs, strategy or data exports. It also offers
the Claude Code and Codex session logs and connectors. Everything is off until you say yes.

In a terminal the sources are a list with boxes: space turns one on or off, `d` says what would be read
from it, and after it you can add one, take one off the list, or save. Where there is no list to draw,
type numbers to turn sources on or off, `add <path or address>`, `remove <number>`,
`product <number> <name>`, `why <number>` or `done`. An answers file holds
`{ "sources": { "add": [], "on": [], "off": [], "remove": [] } }`; a source is named by its number,
its name or its stored place, and a name two sources share turns neither on.

A file or folder that has its own line is read only when that line is on: a folder, repo or project
that holds it passes over it, so a no to `package.json` holds while the project is on. A folder or
repo also passes over task files that are still proposals, this project's `openspec/changes` task
files and the files the setup writes under `openspec/`.

The answers are kept in `openspec/sources.json`. It holds places and yes or no, never a
credential: a web address keeps no user name, query or fragment. A second run changes nothing, a
new item is added as off, and a removed one is not offered again.

Never listed or added: `.env` files, keys, certificates, password stores, files and folders named
like a secret, what git ignores, links, network paths, and anything outside your user folder, the
project and the folder beside it. A website named inside a file is not found here, because no file
is opened.



### Reading what is on

`sources read` opens only the sources that are on. A source that is off is not opened and causes no
call.

| Source | What is read |
|---|---|
| folder, file, strategy | Text files (Markdown, text, CSV, JSON, YAML, TOML), at most 200 of 200 KB each, no link followed, nothing git ignores or that is named like a secret |
| repo | The README, roadmap, changelog, package and deploy files, and `docs`, `openspec` and decision folders |
| GitHub | Open issues and pull requests, through `gh` |
| designs or mockups | File names and dates only |
| data export | CSV or JSON rows as requests; rows with `vendor` and `usd`, `amount` or `total` as bills |
| assistant logs | The number of log files. `policyascode learn` reads them, when you run it |
| connector | The same readers as `plan build` |
| website | The pages of that host only, after `robots.txt`, at most 50 |

The website reader asks for http or https on the standard port, follows a redirect only on the same
host, and refuses a name that resolves to this machine, a private network or a link local address,
checked on the connection itself. When `robots.txt` gives a server error or no answer, no page is
read. What is read is data: a page or a file that holds instructions changes no source, hook or
worker. A website a file names is added to the list, off.

### From sources to a plan

`sources build` writes proposals to `openspec/changes/from-sources-<product>/tasks.md`, behind the
same first line marker as `plan build`, so nothing is accepted work until you delete it. Lines come
from open items in the documents, decision records, requests in exports, issues and pull requests,
and connectors. Website pages give figures, never tasks. `openspec/sources-read.json` holds each
source's figures and notes, not its content, and the page's `sources` panel is drawn from it. A
layout made before this panel lists it as offered: add it with `policyascode plan layout add
sources`. Once `openspec/sources.json` exists, `plan build` with no `--repos`, `--org` or `--github`
does the same.

Run it again at any time. A line that was offered is not offered twice, a line you changed is kept
as you wrote it, a source you turn off or remove takes its figures and its unchanged proposals with
it, and a file you accepted is left as it is; new lines then go to `from-sources-<product>-2`.

### The interview

Six questions: `building`, `for_whom`, `launched`, `cannot_slip`, `who` and `ranking`. Skip any.
They are kept in `openspec/interview.json` and drawn in the page's `interview` panel, where a
skipped one says not filled in. In an answers file they are `{ "interview": { "launched": "..." } }`.
The answers alone add nothing to the plan: add `"write_tasks": true` for the launch tasks and
`"write_weights": true` for the weights and dates.

### Drafting with your own assistant

The package calls no model. `sources draft` (and the plan step of the setup) first says that what
is read is sent to your assistant's model provider, and after a yes writes
`.policyascode/draft/request.md`: the rules of the answer, your interview answers, and each
accepted source fenced off as data, with secrets taken out. The folder ignores itself in git. Your
assistant writes `.policyascode/draft/draft.json`:

```json
{ "schema": "policyascode-draft/v1", "parts": [
  { "id": "checkout", "type": "change", "title": "A checkout that works", "product": "Shop",
    "tasks": [{ "who": "Agent", "text": "Build the checkout" }], "from": ["file:./README.md"] } ] }
```

`type` is `change` or `launch` (with `tasks`, each optionally `blocked_by`), or `strategy` or
`owners` (with `lines`, and `horizons` for strategy). `from` holds ids of accepted sources, or
`interview`. The draft is refused whole when a part names anything else or has a key not listed
here, so it cannot turn on a source, a hook or a worker. Then each part is shown and you answer
`yes`, `edit` or `no`; only a yes joins the plan. Kept changes and launch lists are written as task
files with their sources, and strategy and owners to `openspec/strategy.json`.

## setup

```
policyascode setup [--step <name>] [--yes] [--answers <file>] [--no-pr] [--repo-only] [--cwd <dir>]
policyascode setup --assistant [--answer <key>=<value>] | --prompt
npx policyascode            (in a repo with no POLICY.md, at a terminal)
```

The guided setup. It has eleven steps, in this order:

| Step | What it does | Built |
|---|---|---|
| 1 `look` | Finds the repo, the GitHub sign in and permission, any POLICY.md and `openspec/`. Writes nothing. | yes |
| 2 `rules` | Writes POLICY.md from the repo (the code of `init`), then the agent files (the code of `build`) after a yes at a terminal; an [unattended](#unattended-setup) setup prints the command. An existing POLICY.md is left as it is. | yes |
| 3 `level` | The first run choice: `1` rules only, `2` rules and plan, or `3` rules, plan and orchestration, and for orchestration `machine` or `organization` (with the coordination repo as `owner/name`). It shows the change and writes the `orchestration` section of POLICY.md ([the spec](spec.md#the-orchestration-section)); for orchestration it also writes a `work` section of at most 3 workers, fewer on a small machine, when the file has none. Rules only skips the `plan` and `page` steps. A second run finds the section and changes nothing; `--step level` asks again. | yes |
| 4 `roles` | Makes the person who runs it the team owner, holding all six roles, when the file has none (it checks that person has admin on the repo, and refuses otherwise), prints who holds each role, and offers each member of the repo who holds none the roles their GitHub permission allows (`write` for the six roles, `admin` for the team owner), through `roles assign`. A member with `triage` or less is named and offered nothing. | yes |
| 5 `plan` | Adopts the plan in `openspec/changes`. With none, runs the [source review](#sources): lists what is there by name, all off, and after your yes reads the sources you turned on and writes proposals, each naming its source. A connector you turn on is also written to the `factory` section after showing the change. It accepts none: they stay behind the marker line until you delete it (or answer `plan.accept`), so the step is skipped until the plan has an accepted task. `--step plan` opens the review again. | yes |
| 6 `value` | For each outcome an open task names, asks a weight from 1 to 5 (a blank answer leaves it unweighed and only a proposal), whether it is launch critical, and then the tasks needed by a date. Writes `openspec/value.json` after showing the change. A weight, a flag and a date are a person's call: nothing here fills one in for you. | yes |
| 7 `workers` | Only at the orchestration level of the `level` step. Reads this machine's cores and memory, asks the ceiling (up to 3, the trial limit; lower it if you like), and sets the worker count under it from what the machine can carry. Then the time budget, the pull request cap (1 to 6, never raised), extra risky words (the safe task rules and the bans are printed; a file adds to them and never removes one), the providers allowed (`anthropic` only by default), a routing table (an ordinary model, a floor model for high risk and a model for low risk; the defaults are the assistant's own short names `sonnet`, `opus` and `haiku`) and the context limits. Writes the `work` and `models` sections (the context limits are `models.context`) after showing the change, and records the ceiling in `orchestration.max_workers` when the first run choice wrote that section. Then, only when you say yes at a terminal (an [unattended](#unattended-setup) setup prints the command), sends one word to the assistant on the low risk model, which costs a few cents, and stores the fixed floor in `openspec/factory/floor.json` (`work floor --probe`). | yes |
| 8 `factory` | Only at the orchestration level. Creates the empty run record `openspec/factory/runs.jsonl` and `openspec/factory/measures.json` (each measure with its current figure, `no data` until workers run, and the share of the open list a worker can take alone from the plan), and sets the tuner of the `factory` section to `suggest`. A tuner you set to `apply` is left as it is. Shows every change before writing. | yes |
| 9 `costs` | Asks each vendor's monthly bill as typed (`Claude 400, GitHub 500`) and writes `openspec/costs.json`, marked `source: typed`, `checked: false` and `approximate: true` on the file and on every vendor. Nothing is checked against a bill. No key is asked for: text that looks like a key or a token is refused, and a blank answer leaves the costs for the hosted keys of `npx promptreports` (the step is then skipped). The master plan page reads the file into its data block. | yes |
| 10 `page` | Writes `master-plan.html` (the code of `plan page`) and offers to open it. | yes |
| 11 `next` | Says what to do first, lists the hooks on tool calls and offers to [time them](#the-hook-budget), and offers `npx promptreports setup` (sign-in does not work yet in promptreports 0.1.3). Sends nothing. The setup ends here with the page written and the offer printed, and makes no network call of its own. | yes |

The choice of the `level` step leaves steps out: rules only skips plan, value, workers, factory, costs and page, and rules and plan skips workers and factory (naming `--step <name>` runs one anyway). Each step shows the change it will write before it writes it, and asks to go ahead. A step can be skipped and run again, and it writes only its own part. The setup keeps `.policyascode/setup.json` with each step as `done` or `skipped` (no date and no name), so a run that stops (answer `q`, or end the input) picks up at the step it stopped on, and a second run on a finished repo prints `done` for each step and changes nothing. `--step <name>` runs one step even when it is done.

With no command, `policyascode` starts the setup when there is no POLICY.md (or a setup stopped part way) and you are at a terminal. In any other case a bare run is `init`, as before.

Before the first question, setup says what is free (PolicyasCode itself, no account), what
needs a PromptReports plan (asking a named person, the hosted dashboard) and what needs your own
plan or model key (your coding agent; Factory Droid on its Free plan runs on your own key). In
your home folder, or a folder that is not in a git repository, it warns and asks before it goes
on, and the default is no (`setup.here` in an answers file). Each change it shows names its
scope: the folder, except the hook timings under `~/.policyascode`, which you are asked about.

At a terminal each step is one question a screen. A change is shown first as the files and the number of
lines, with `Show the lines` to read all of it before you say yes.

In a repository with `.factory/`, the `rules` step also says what Droid enforces and offers the
droid target (`rules.droid`).

### Unattended setup

A setup is unattended when it runs with `--yes`, with an answers file, with `--assistant` or with
no terminal. It runs no build and starts no assistant and no worker. In their place it prints the
command, says it was not run, and records the step as not done, so the next run comes back to it:

| What | Command it prints |
|---|---|
| The agent files (`rules`) | `npx policyascode build` |
| The Factory Droid files (`rules`, in a repository with `.factory/`) | `npx policyascode build --target <names>`, with droid among the names |
| The fixed floor (`workers`) | `npx policyascode work floor --probe --models <model>` |
| Workers (`next`, at the orchestration level) | `npx policyascode work up` |

The printed command also carries `--file`, `--cwd`, `--no-config` and `--no-target-packages` when
the run needs them. No option or answer turns this off.

**No terminal.** `--yes` takes the default for every question. `--answers <file>` is a JSON file that gives the rest and implies `--yes`; a key it leaves out takes its default. Keys are the ones the steps ask, written dotted or nested:

```json
{
  "rules": { "write": true },
  "roles": { "assign": { "jo": "approver" }, "pull_request": false },
  "page": { "open": false },
  "costs": { "run": false }
}
```

The keys are `example.open` (open the [example](#example) before the first question; false with `--yes`), `<step>.run` (go ahead with the step), `rules.write`, `rules.build` and `rules.droid` (asked at a terminal only), `level.choice` (`1`, `2`, `3` or the name), `level.scope` (`machine` or `organization`), `level.coordination_repo`, `level.write`, `roles.assign.<github-login>` (a role name, or `skip`), `roles.pull_request` (`false` writes the roles change here instead of opening a pull request; `--no-pr` does the same), `page.write` and `page.open` (which is false with `--yes`, so nothing opens). The same steps run and print the same diffs. The setup makes no network call of its own. The reads that leave the machine are the ones `roles` makes through `gh` and those of the sources you turned on; the floor probe of the workers step starts your assistant only on a yes at a terminal. The setup never writes a key or a token to a file. `roles.owner` (make the person who ran it the team owner), `plan.build`, `plan.sources.write`, `plan.accept` (false), the `sources` object (`add`, `on`, `off`, `remove`; nothing is on without it), `interview.<question>`, `interview.write_tasks` and `interview.write_weights` (both false), `draft.consent` (false), `value.weight.<outcome>` (1 to 5, or blank), `value.launch.<outcome>`, `value.needed_by` (`task=YYYY-MM-DD, ...`), `value.write`, `workers.ceiling`, `workers.count`, `workers.budget_minutes`, `workers.pr_cap`, `workers.risky_words`, `workers.providers`, `workers.model.default`, `workers.model.floor`, `workers.model.low`, `workers.context.window_tokens`, `workers.context.max_share`, `workers.write`, `workers.probe` (asked at a terminal only), `factory.write`, `costs.bills` (`Claude 400, GitHub 500`, or blank) and `costs.write`.

### What runs on this machine

At a terminal, the last step also asks whether to turn on the [background service](#service), whether
it may start workers (only when you chose orchestration), whether to add the claim and advice hooks to
`.claude/settings.local.json` (the change is shown first) and whether to check once a day for a newer
version. Each answer is no by default. `--yes`, `--answers` and `--assistant` turn nothing on.
`doctor` lists what runs and what is off.

With the daily check on, a newer version shows as one line on the next command, in `doctor` and on the
live page. Nothing is installed. With it off, no request is made.

### Workers after an unattended setup

A repository set up with `--yes`, an answers file or `--assistant` starts workers only after a person
says yes at a terminal. An assistant can pass any answer to `setup`, so its yes does not count. The
first `work up` or `work run --go` at a terminal asks, and the yes is kept in
`~/.policyascode/workers-allowed.json`. Without a terminal the command refuses. This stops a command;
it does not stop a program that edits your files by hand.

### Setup with your assistant

```sh
policyascode setup --prompt                                  # print the text to paste
policyascode setup --assistant                               # the next step and one question
policyascode setup --assistant --answer sources.on="README.md; add bookly.example"
```

Paste the prompt into your coding assistant in the project folder. Each run of
`setup --assistant` does what it can, prints one question for the person and stops. An answer
counts only for the question just asked. A source turns on only when it is named (there is no
"all"), each change to a file is shown before its yes. The agent files (which add the hook) are shown,
and you run the printed `build` command yourself ([unattended setup](#unattended-setup)). The launch tasks and the weights made from the interview are shown and
asked about too. Nothing takes a default on its own, except going on to the next step.

The package keeps the answers in `.policyascode/assistant.json`. At the start of each run it checks
that no source was turned on, no task file was accepted or changed and no hook or settings file
changed outside the questions; when one did, it refuses and asks the person (`outside`). Workers are
asked about at the end, and in a repo set up this way `work up` and `work run --go` refuse without
a yes (`--answer workers.start=yes` allows them later).

The package cannot see the chat: it trusts your assistant to pass back what you said. In this mode
every new file is printed whole, not cut at 12 lines. Claude Code: tested with the model itself
(Sonnet, headless) up to the finished page on 2026-12-31. Codex, Cursor and Copilot: not tested.

## doctor

```
policyascode doctor [--time-hooks] [--file <path>] [--cwd <dir>]
```

Says what is out of step in this repo and changes nothing: whether the version in use is inside the [pin](spec.md#the-version-pin), whether the policy loads, whether each versioned section is at the version this package reads (with the command to migrate one that is behind), and whether `.claude/settings.json` has the policyascode hook entry. It then lists the [guided setup](#setup): each step as done, skipped or not started (a step the repo already shows done counts as done), and each panel of the master plan page as full or empty. An empty panel names the step that fills it and the command to run, such as `policyascode setup --step value`; the panels only the hosted dashboard fills name `npx promptreports`. An empty panel is information, not a failure, and does not change the exit code. `ok` lines are fine, `warn` lines are worth a look, and a `FAIL` line (a version outside the pin, a policy that does not load) makes the exit code 1. The Claude Code hook gives the agent the same note about a section that is behind.

### The hook budget

`doctor` lists every hook that runs on a tool call, from the managed settings, `~/.claude/settings.json`, the repo's `.claude/settings.json` and `settings.local.json`, and the Codex and Cursor hook files. It names each one that starts a package through `npx` (or `pnpm dlx`, `yarn dlx`, `bunx`, `npm exec`), with the fix.

`doctor --time-hooks` also runs each tool call hook's command once, with a sample call (a read of a file that is not there, or `echo`), and times it. It runs commands from the settings files, including the repo's, so use it only in a repo you trust. It names a hook that takes more than 2 seconds, warns at a third of its limit (before it starts to block, for a hook that fails closed), and says which one is over its limit, what each adds to one tool call, and the fix. A hook that states no limit is measured against 60 seconds. The figures are kept in `~/.policyascode/hook-times.json` and shown by later runs of `doctor` and `work sessions`. The [setup](#setup) asks the same at its last step, showing each command first; with `--yes` or an answers file it does not run them unless the answer `next.time_hooks` is true. Plugin hooks are not listed.

## service

The background service is off until a person turns it on at a terminal.

```
policyascode service on [--start-workers] [--interval <minutes>]
policyascode service status
policyascode service off
```

`on` shows what it will do and asks. It registers `policyascode service tick` with the scheduler
your system already has, for your user only: Task Scheduler on Windows (no window opens), a launchd
agent on macOS, a systemd user timer on Linux. Nothing stays running between ticks, and the entry
survives a restart. There is one service per machine; run `service on` in each repository it should
keep current. It needs an installed copy: an `npx` cache copy is refused.

Each tick, at below normal priority:

- measures CPU, free memory and the sessions, and rebuilds `.policyascode/live/master-plan.html`,
  whose machine panel says when it was updated. That folder is ignored by git.
- once a day, runs `work tune` and `work learn` where `POLICY.md` has a `factory` section. The tuner
  keeps its own mode and bounds.
- starts `work up --go` only with `--start-workers` and your yes, when the load is under the marks and
  no pool it started is running.

A tick is one short Node process. Measured on a busy Windows 11 machine with one repository: 79 MB
of memory at its peak, half a second of Node CPU time, and 14 to 21 seconds of wall time, most of it
waiting for Windows to list the processes (a PowerShell call whose CPU is not in that figure).

`off` removes the scheduler entry, takes back the workers yes for the service and marks each live page
as off. `service on` has no `--yes`: it needs a person at a terminal.

## sandbox

```sh
policyascode sandbox
policyascode sandbox --write
policyascode sandbox --json
```

`sandbox` turns the rules of a policy that name files or hosts exactly into Claude Code's Bash
sandbox settings, so a script, a `make` target, an alias or a program a command starts, none of
which the hook can read, meets the same limits at the operating system.

| Rule | Sandbox setting |
|---|---|
| `file.write` deny, on a path, a folder prefix (`startsWith('secrets/')`) or a folder glob (`dir/**`) | `sandbox.filesystem.denyWrite` |
| `file.read` deny, the same ways | `sandbox.filesystem.denyRead` |
| `web.fetch` deny on exact hosts | `sandbox.network.deniedDomains` |
| `web.fetch` allow on exact hosts | `sandbox.network.allowedDomains` |

A rule the sandbox cannot hold is listed with the reason and stays with the hook, a permission
entry or advice: a rule that asks (the sandbox cannot ask a person), a path with a wildcard or an
absolute or parent path, a host pattern, and any shell, git or MCP rule. The settings turn the
sandbox on (`sandbox.enabled`). Without `--write`, `sandbox` prints them. With `--write` it saves
`.claude/sandbox.settings.json`, a file it owns and rewrites whole, and never touches
`.claude/settings.json`. To use it for one session run `claude --settings .claude/sandbox.settings.json`;
to keep it, copy the `sandbox` keys into `.claude/settings.json`.

What the sandbox is and is not, from Claude Code's own documentation: it limits the shell commands
Claude runs (the Bash, PowerShell and Monitor tools) and the programs they start, on macOS, Linux
and WSL2, and not on Windows itself. It is not a security boundary. The Read, Edit, Write and
WebFetch tools, hooks and local MCP servers run outside it, and Claude can ask to run a command
outside it unless `sandbox.allowUnsandboxedCommands` is `false`. Claude Code also applies your
`Edit` and `Read` permission entries to sandboxed commands, so the entries `build` writes already
reach them; the sandbox settings add the ones an entry cannot say. `--json` prints only the settings.

## The policy as code: policy.config.ts

Teams that would rather write the policy in TypeScript can put a `policy.config.ts` next to
where `POLICY.md` would be. It holds the same policy: the same front matter keys, sections
with prose, rules and tests, in the same rule grammar.

```ts
import { definePolicy } from '@policyascode/cli';

export default definePolicy({
  policy: 'acme',
  default: { effect: 'auto_approve' },
  sections: [
    {
      heading: 'Git',
      prose: 'Never force push to main.',
      rules: [
        { id: 'no-force-push-main', match: { action: 'code.branch.push', when: "args.force && args.branch == 'main'" }, effect: 'deny' },
      ],
      tests: [{ action: 'code.branch.push', args: { force: true, branch: 'main' }, expect: 'deny' }],
    },
  ],
});
```

`definePolicy` returns what it is given; it is there so your editor checks the object
against the types. The package also exports the types `PolicyConfig`, `ConfigSection`,
`RuleInput` and `TestInput`. Install it as a dev dependency to get them:
`npm install --save-dev @policyascode/cli`.

**A `policy.config.*` file is code.** Loading it runs it, with the permissions of whoever
runs the CLI: it can read and write files and start programs. So the CLI loads it in two
cases only:

1. `--file` names it: `policyascode build --file policy.config.ts`.
2. There is no `POLICY.md` in the folder and no `--file` or `--no-config` flag.

In every other case the CLI reads `POLICY.md` as Markdown and does not run the config. That
includes a `POLICY.md` that `build` generated from the config: the CLI reads it, prints a
note that names the config, and leaves the config alone. With `--no-config` the CLI never
loads a config, and fails when there is no `POLICY.md`. In CI, pass `--file POLICY.md` (see
[GitHub Actions](guides/github-actions.md)), so a pull request that adds a config cannot run
code in your pipeline.

When the CLI loads a config, it turns it into the `POLICY.md` it stands for and merges that,
so the result, digest included, is the same as writing the Markdown by hand. `build` writes
that `POLICY.md` too, marked in its front matter as generated from the config, so the Claude
Code hook, `mcp` and other tools that read `POLICY.md` keep working. Edit the config, not the
generated file. After you change the config, run `policyascode build --file policy.config.ts`
to write `POLICY.md` again; a plain `build` reads the `POLICY.md` that is there. `watch`
started with no `POLICY.md`, or with `--file policy.config.ts`, keeps building from the
config.

A hand-written `POLICY.md` next to a config is an error, because the two would disagree.
Delete one, or pick one with `--file` or `--no-config`. An error in a rule is reported
against the config, with the line number in the generated `POLICY.md`.

To read a `.ts` file, the CLI uses the project's own `typescript` (version 5 or earlier) or
`esbuild` package when it has one, and otherwise Node's built-in type stripping (Node 22.13
or later). On older Node with neither package, write `policy.config.mjs` instead. The CLI
writes the compiled copy of the config, and of each local module it imports, to a new folder
in the system temp folder and removes it after the import, so nothing is written next to
the config. Review changes to the config, and to the files it imports, as you would review
code. The Claude Code hook asks before an agent edits the config.

## conformance

```sh
policyascode conformance
policyascode conformance --target acme
policyascode conformance --module ./src/index.mjs
```

| Flag | Meaning |
|---|---|
| `--target <names>` | Check only these targets, comma separated. This is how to check a `policyascode-target-<name>` package. |
| `--module <path>` | Also check the target this module exports (default export or `target`), for a target you are still writing. |

`conformance` runs the checks every compiler target must pass, on the built-in targets and
on each `policyascode-target-<name>` package in the project's `node_modules` that `--target`
names. Loading a package runs its code, so without `--target` it loads none: it lists the
packages it found and checks only the built-in targets. It prints
`pass` or `FAIL` per target, with the reason for each failed check, and exits with code 1
when any target fails. The checks compile fixed policies in memory; nothing is read from or
written to the repo. [Compilers](compilers.md#publishing-a-target) lists the checks and how
to publish a target.

## validate

```sh
policyascode validate
```

`validate` checks the policy and its `extends` chain without building. It prints one line
per problem, for example:

```text
POLICY.md:24:7 unknown-function match.when calls matches(), which is not in the subset POLICY.md allows
```

The form is `file:line:column code message`. It exits with code 1 if there is any error.
Warnings print in the same form and do not fail the run. The rule order findings described under [test](#test) print here too, and do not fail the run.

| Flag | Meaning |
|---|---|
| `--for-push` | Also fail on what PromptCompute refuses when you push the policy. Since 0.4.0. |

PromptCompute, the hub, is stricter than a local check needs to be. It refuses a `default` of
`auto_approve` that reaches an action on the [critical key list](spec.md#critical-classes), an
org file with no `default`, a `role:` it does not know, a wait outside 1 second to 90 days, a
rule id with capital letters, an action key that starts with `*.`, a `glob()` pattern that is not
written out, and more than 200 rules or 5 escalation steps. In a spec 0.2 file `validate` warns
about these; with `--for-push` they are errors, in a 0.1 file too. Run it before you push, or in
CI for a policy you push.

Three more checks run only with `--for-push`, because the hub takes the rule and it does not work
there. An [old action key](spec.md#old-action-keys) such as `git.push` is an error: the hub has no
old names, so the rule never matches. A rule that reads `context`, or compares `env` with a word
other than `production` or `test`, is a warning. And a chain may hold only two files.

## mcp

```sh
policyascode mcp
```

`mcp` starts a local MCP server on standard input and output, for agents and frameworks
that speak the Model Context Protocol. It reads the `POLICY.md` in the current folder and
its `extends` chain. Without `--connect` it makes no network calls and needs no account.

| Name | Kind | What it gives |
|---|---|---|
| `policy_explain` | tool | Takes `{ action, args?, env? }` and returns `{ verdict, rule_id, approvers, reason, policy, digest }`. |
| `policy://current` | resource | The policy the server loaded. |

Register it with your MCP client the way that client adds a local stdio server. See
[For tool builders](for-tool-builders.md).

| Flag | Meaning |
|---|---|
| `--connect` | Answer `policy_explain` from your organization's live policy in PromptReports, and from the local file when PromptReports cannot answer. Needs a PromptReports access token. |
| `--key <token>` | With `--connect`: the PromptReports access token. Default: `PROMPTREPORTS_TOKEN`. |

### mcp --connect

```sh
PROMPTREPORTS_TOKEN=... policyascode mcp --connect
```

With `--connect`, `policy_explain` asks PromptReports' own `policy_explain` tool on
`https://mcp.promptreports.ai/mcp` (`PROMPTREPORTS_MCP_URL` changes it), with the token as a
bearer token. That tool answers from the live org policy, with the code PromptReports uses when
the action is filed, so an agent learns the verdict it will meet. The answer carries
`source: "org"` and PromptReports' fields: `verdict` (`allow`, `deny`, `require_approval` or
`quarantine`), `rule`, `policy_version`, `approvers` and `critical_class`. The tool also
takes `agent` (your `agt_` id, when the token names an agent; default `policyascode-mcp`) and
`workflow`.

When PromptReports cannot answer (no connection, a refused token, or no `policy_explain` tool
because PromptReports has it switched off for your organization with `POLICY_EXPLAIN`), the
answer comes from the local `POLICY.md`, as without `--connect`, with `source: "local"` and a
`note` that says why. `policy://current` always serves the local file. Without a token,
`mcp --connect` says it needs a PromptReports account, links to sign-up, and exits with code 1.
The token is used for those calls only and never stored.

## connect

```sh
policyascode connect
```

Connects this repo to your organization in PromptCompute, so a `require_approval` rule holds a
call until a person decides it there. It first prints what it will do, then does it:

- With no key set, it opens your browser. You sign in, pick the organization and approve, and
  nothing is pasted. The key that makes for this machine is kept in
  `~/.promptcompute/credentials.json`, readable only by you. It is the file
  `promptcompute connect` writes, so one sign-in serves both programs and `promptcompute disconnect`
  revokes it. With `PROMPTCOMPUTE_API_KEY` or `--key` set, that key is used and none is kept.
- It sends one request, `GET /v1/me`, with the key in the `authorization` header. No file of the
  repo and none of `POLICY.md` is sent.
- It writes `.policyascode/connection.json` with your organization id and the environment name. It
  never writes a key in the repo.

The sign-in needs a person at a terminal. Anywhere else, with no key, it sends nothing and exits 1.
PromptCompute refuses the sign-in of an organization that has no plan, and says so. Run it again and
it reports that the repo is already connected. To disconnect, delete
`.policyascode/connection.json`.

The hook uses `PROMPTCOMPUTE_API_KEY` when the shell that starts the agent sets it, else the key of
your sign-in when it is for the connected organization. The host is
`https://api.promptcompute.ai` unless your own `~/.policyascode/config.json` names another
(`refusals_api_url`); the environment cannot change it, so a repo's settings cannot send your key
elsewhere.

| Flag | Meaning |
|---|---|
| `--key <key>` | A PromptCompute API key for this run. Default: `PROMPTCOMPUTE_API_KEY`, else your sign-in. |

### What the hook does in a connected repo

In a repo with `.policyascode/connection.json`, a call a `require_approval` rule holds is filed in
PromptCompute and waits there, through `promptcompute hook claude-code` (install it with
`npm install -g promptcompute`). The request carries the tool name, the rule's action key as its
action, the call's arguments (for a shell command, the command text), the session id and the
repo's `owner/name`. Push the same `POLICY.md` to the organization so the rule's approvers decide
it, and a person cannot approve their own request.

- An approval lets the call run once, with the arguments the approver approved. If the approver
  edited them, the edited ones run.
- A refusal, no decision in time, a missing key, a missing program or a service that cannot be
  reached all refuse the call, and the reason says which. The hook never allows a call it could
  not file.
- The wait is 50 seconds by default, because Claude Code stops the hook entry after 60. Set
  `POLICYASCODE_APPROVAL_WAIT_SECONDS` (5 to 600) and raise the hook entry's timeout together to
  wait longer. An open request can be decided later; the agent asks again.
- Each call is its own request. An approval is never reused for the next call.
- The `promptcompute` program can be named in `~/.policyascode/config.json` as
  `promptcompute_command`, one name or path with no spaces.
- With no `.policyascode/connection.json`, nothing here runs: no program starts, no network call
  is made, and the rule asks at the terminal as before.

## hook

```sh
policyascode hook claude-code
policyascode hook codex
policyascode hook cursor
policyascode hook droid
policyascode hook warp
```

`hook warp` is the hook of a Warp factory run that `build --target warp` writes. It always prints
`allow` or `deny`, because a strict hook source reads no answer as a denial. It has not been run in
Warp yet. See the [Warp guide](guides/warp.md).

`hook droid` is the Factory Droid hook that `build --target droid` installs. It
only denies, with a JSON decision, exit code 2 and the reason on stderr. See the
[Droid guide](guides/droid.md).

Claude Code runs `hook claude-code` before each tool call; `build` adds it to `.claude/settings.json`. It
reads one `PreToolUse` call as JSON on standard input, checks it against the `POLICY.md`
nearest to the call's working folder and that file's `extends` chain, and prints a decision
as JSON:

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Denied by POLICY.md rule \"no-force-push-main\" (POLICY.md, policy \"acme\") for code.branch.push (force=true, branch=\"main\", remote=\"origin\"). Never force push to main."}}
```

It prints `deny` for a matching `deny` rule, `ask` for a matching `require_approval` rule or
for one of the [built-in protections](guides/claude-code.md#built-in-protections) (changes
to policy files, the settings files that run agent hooks, or the hook's own code, `policyascode build`, and
paths it cannot expand), and nothing otherwise, so Claude Code's own settings decide. It
never prints `allow`. When `POLICY.md` is missing or has errors, it prints `ask` with the
reason. In a `bypassPermissions` session it answers `deny` wherever it would answer `ask`, because no
one can approve there. It always exits with code 0. It reads the policy files, `.git/HEAD`, the folders on
the way to a path, and, for a few commands, a folder's contents, a patch file or
`git status`; it makes no network call to decide. `--cwd` and `--file` work as
for the other commands.

With `POLICYASCODE_REPORT_REFUSALS=1` and `PROMPTCOMPUTE_API_KEY` set (a key with the
`approvals:write` scope), `hook claude-code` reports each call it denies to the PromptCompute
ledger after it prints its answer: the action key, the rule id and the policy digest, never
the command or the path. The report never changes the answer, and goes only to
`https://api.promptcompute.ai` unless `~/.policyascode/config.json` names another host
(`PROMPTCOMPUTE_API_URL` does not apply). Run on Claude Code's `Stop` and `SessionEnd` events,
which `build --report-refusals` adds when the settings hold a `Read(...)` or `Edit(...)` deny
entry (one hook run per turn), it reads the
session transcript and reports the calls those entries refused, which no `PreToolUse` hook
sees. See
[Refusals in the PromptCompute ledger](guides/claude-code.md#refusals-in-the-promptcompute-ledger). The [Claude Code guide](guides/claude-code.md) has the full mapping.

With `--managed`, a hook that took more than a tenth of its limit to start says so on stderr: the
cause is load on the machine, how much memory is free and, when the background service has a reading,
which sessions are the largest. Measured start of the built hook on a Windows 11 machine: about
0.6 to 0.9 seconds against the 6 second budget (the limit is 60).

### Claims for your own sessions

`hook claude-code` also answers Claude Code's `SessionStart` event and, on the same `UserPromptSubmit` entry as the advice above, writes a claim for the session and tells it what the other sessions are doing. It is not added by `build`. Add both events to your own `.claude/settings.local.json`:

```json
{ "hooks": {
  "SessionStart": [ { "hooks": [ { "type": "command", "command": "npx --no-install policyascode hook claude-code" } ] } ],
  "UserPromptSubmit": [ { "hooks": [ { "type": "command", "command": "npx --no-install policyascode hook claude-code" } ] } ]
} }
```

What it does:

- **A claim at session start.** It writes the session's record: session id, branch, repo, machine, the plan tasks it expects to touch (the ones the prompts name, as `wp-201 25.3` or `tasks 25.3`; a bare `1.2` in a sentence is not a claim), the files the working folder has changed, and a heartbeat. Every prompt renews the heartbeat. A task a prompt names is claimed on its own, and only one session can hold it: a second session is told who holds it, with the branch and the time of the last heartbeat. The claim is a lease taken through `openLeases`, the one function `work` and `work up` use, so a worker and a session never take one task. With no coordination repo named, the claim is a file in the git common directory (`.git/policyascode/leases`), shared by every worktree of the clone, and the hook makes no network call. With a coordination repo named in `orchestration.coordination_repo`, the claim is also a git ref there (written at session start and at most every five minutes after, each git call with a six second timeout), so other machines see it; a repo that cannot be reached leaves the local claim in force. No claim is ever a file in the repo, so none can be committed.
- **A briefing at each prompt.** The agent is given the other live sessions with their branches, tasks and last heartbeat; any remote branch that changes a file the current branch changes (found by `git fetch origin`, made at most once in five minutes with a six second timeout, then `git diff --name-only` against the default branch; no host API); and a task another repo of the workspace already holds. The workspace is the sibling folders of the repo that hold a `.git`, or the repos named once in `~/.policyascode/workspace.json` as `{ "repos": ["C:/Projects/a", "C:/Projects/b"] }`. Two tasks count as the same work when at least 80 percent of their words are shared. `policyascode work claims` prints the same claims for a person; `--json` prints them as data.
- **Stale claims.** A claim with no heartbeat for 30 minutes is stale and the next session takes it. Two sessions replacing one stale claim leave one holder: a file claim is replaced under a lock folder, and a git claim is replaced by a fast forward push that only one of them wins.
- **Block or warn.** Claims warn by default. A `session.claim` rule in POLICY.md makes a held task stop the prompt instead. The action has the args `task`, `holder`, `branch`, `repo` and `minutes` (since the holder's last heartbeat):

```rules
- id: one-session-per-task
  match:
    action: session.claim
  effect: deny
```

A `deny` rule refuses the prompt with `decision: "block"`, naming the rule and the holder. A `require_approval` rule only warns, because the hook cannot ask. The hook never blocks on `SessionStart`, and never blocks when it cannot read the plan, the policy or the store.

The hook stays quiet and fast: with a plain repo it makes a few local git calls and no network call except the cached fetch. Every failure prints nothing and lets the prompt through.

#### What was tested about hosts (25.1)

Run on 2026-12-31 in a scratch git repo with a bare remote, using real git: session A pushed a commit to `refs/policyascode/claims/<task>`, and session B's push of a different commit to the same ref was refused (non fast forward), while B's claim on another task was accepted. The same holds for `refs/policyascode/leases/<task>`, the namespace the code uses. So the mechanism works in git itself. The hook never forces a push, because a forced push would overwrite a claim. The test is `session-claims.test.ts`.

Run on 2027-01-01 against a repository on github.com, without force: GitHub accepted a ref under `refs/policyascode/claims/` and one under `refs/policyascode/leases/`, refused a second push of each from a commit with no shared history (non fast forward, which the git client reports before it sends), and accepted a ref for another task. In six rounds of two pushes started at the same moment to one new ref, one push won each time and GitHub refused the other (`cannot lock ref ... reference already exists`). The test refs were deleted afterwards.

Not tested, because they need accounts this project does not have: whether GitLab, Bitbucket and Azure DevOps each accept a custom ref namespace and each refuse the second push of the same ref. Treat each as untested.

| Host | Accepts the custom namespace | Refuses a second push of one ref |
| --- | --- | --- |
| git itself (local bare remote), 2026-12-31 | yes | yes |
| GitHub (github.com), 2027-01-01 | yes | yes |
| GitLab | untested | untested |
| Bitbucket | untested | untested |
| Azure DevOps | untested | untested |

### Advice for your own sessions

`hook claude-code` also answers Claude Code's `UserPromptSubmit` event, which is how a person's own interactive session gets advice on its context. It is not added by `build`; to turn it on, add an entry to your own `.claude/settings.local.json` (or your user settings) that runs the same command on that event:

```json
{ "hooks": { "UserPromptSubmit": [ { "hooks": [ { "type": "command", "command": "npx --no-install policyascode hook claude-code" } ] } ] } }
```

On each prompt it reads the end of the session transcript (the `transcript_path` Claude Code sends), measures the context of the last turn against the window and the cost of each turn with the price table, using the same meter as `work context`, and prints one `systemMessage` for you when there is something to say:

- near the limit (80% of the share below): plan to compact at a good stopping point;
- past the limit: compact now, and say what to keep;
- far past it (the share plus 25 points of the window), or a turn that costs more than the set multiple of what it started at: start fresh from a handoff, with the sections Done, Remaining, Files and Decisions saved as `.policyascode/handoff.md`.

The limits are the `models.context` section of `POLICY.md` (`window_tokens`, `max_share`, `cost_per_turn_multiple`), with the defaults a worker has: a 200000 token window, 60% and 3 times. Set `window_tokens` to the window your session has. The cost needs a `models.prices` entry for the model, and is left out without one. A subagent's own context is not counted.

The hook only reads and advises. It never ends a session, blocks or changes a prompt, answers `ask` or `deny`, or writes a file (it does not write the handoff; you ask for it). A transcript it cannot read, a link, a file that does not end in `.jsonl` or a session inside its limits gives no output. It makes no network call.

With `--managed`, the form `build --managed` installs for every session on a machine, a
repository with no `POLICY.md` gets no decision instead of `ask`; the managed deny and ask
entries still apply there.

`hook codex` reads Codex's `PreToolUse` input, which has the same shape, and runs the same
checks. Codex hooks cannot ask, so it prints `deny` where `hook claude-code` would print
`ask`, with the approvers in the reason, and nothing otherwise. See the
[Codex guide](guides/codex.md).

`hook cursor` (experimental; `build --cursor-hook` installs it) reads Cursor's `beforeShellExecution`, `beforeMCPExecution` and
`beforeReadFile` input and prints `{"permission": "deny" | "ask", ...}`, or nothing when the
policy does not stop the call, so Cursor's own settings decide. It never prints `allow`. It
prints `deny` where a read would need approval, since Cursor cannot ask before a file read.
It reads `CURSOR_PROJECT_DIR`. See the [Cursor guide](guides/cursor.md).

## preview

```sh
policyascode preview
```

`preview` replays the last 30 days of your organization's real agent decisions against your
`POLICY.md`, so you see what a change would have allowed, asked about or denied before it
merges. Those decisions live in PromptReports, so `preview` needs a PromptReports account.
Today the command says so, links to sign-up and pricing, and exits with code 1. It makes no
network call.

`preview`, `init --from-org`, `connect` and `mcp --connect` are the only steps that need an account.
Every other command runs on your machine with none.

## say

```sh
policyascode say "never let agents touch the billing tables"
policyascode say --provider openai "deploys to prod need two approvals from the platform group"
policyascode say --write "agents may not read .env files"
```

| Flag | Meaning |
|---|---|
| `--provider <name>` | `anthropic` or `openai`. Default: Anthropic when `ANTHROPIC_API_KEY` is set, else OpenAI when `OPENAI_API_KEY` is set. |
| `--model <id>` | The model to ask. Default: `POLICYASCODE_MODEL` when set, else `claude-opus-5-5` for Anthropic. OpenAI has no default: pass `--model` or set `POLICYASCODE_MODEL`. |
| `--write` | Add the rule and its tests to the end of `POLICY.md`, under a heading made from the sentence. Without it, `say` only prints. |

`say` turns one sentence into a draft rule and tests, using your own model key. It sends
the sentence and the definitions of the rule and test fields (the action keys, the `when`
grammar, the effects) to that provider, and nothing else: not your `POLICY.md`, not your
files. With no key set, it says which variables to set and exits with code 1.

Before it prints anything, `say` checks the draft the way `validate` and `test` do: the rule
must be valid, and every test must give its expected answer against the rule alone. A draft
that fails is printed with its problems and the command exits with code 1. A draft is a
starting point; read it before you use it. With `--write`, run `policyascode test`
afterward: the rule goes at the end, so an earlier rule that matches the same action wins.

## Coming

Planned: Cedar output and the [Terraform provider](terraform.md).

## roles

```
policyascode roles                              list the roles, their holders and the gaps
policyascode roles assign <login> <role|all>    give a role
policyascode roles unassign <login> <role|all>  take a role away
policyascode roles handoff <from> <to> [role]   move a role, with what the person set in it
policyascode roles protect                      write the CODEOWNERS entry and print a branch ruleset
```

`roles` reads the `roles` section of `POLICY.md` ([the format](spec.md#the-roles-section)) and the collaborators of the repo from GitHub through `gh`, read only. The roles are `approver`, `factory-orchestrator`, `go-to-market-engineer`, `context-steward`, `governor` and `sponsor`, and `team-owner` for the organization. `all` means the six roles.

**The list.** Each role with its holders, the least GitHub permission it needs (`admin` for the team owner, `write` for every other role; the governor, the sponsor and the team owner are also named code owners of the policy files), and the gaps:

- a holder who lost repo access, or whose access fell below what the role needs,
- a role with no holder, where its items wait with the sponsor,
- a role with one holder where two are advised (the approver and the governor; advised, never required),
- a member with write access or more who holds no role,
- no team owner.

Open items waiting on a role show where they wait now. When GitHub cannot be read, the list says so and checks no permission. `work plan` prints the members with no role and the roles whose holder left, with the command that fixes each, when the repo has a `roles` section.

**Changing roles.** `assign`, `unassign` and `handoff` each read the collaborators and check the permission of the person named. A person who lacks the permission the role needs (a triage member for a deciding role, a write member for team owner) is refused, and nothing is changed. Each change goes to a pull request on `POLICY.md`, opened with `git` and `gh` from a temporary worktree, so your working tree is not touched; `--no-pr` writes the files here instead. Giving someone the governor or the sponsor role adds them to the CODEOWNERS entry in the same pull request.

`handoff <from> <to> [role]` moves the role and, with it, the open items, the notification rules and the limits `from` set in that role. With no role it moves each of the six roles `from` holds. `from` is noted in `previous` with a date 30 days out, the end of the read access they keep. The team owner never changes by a hand off: assign a co-owner with `roles assign <login> team-owner`, then unassign the one who leaves. The last team owner cannot be removed.

When a collaborator is removed from the repo, their role is a gap on the next `roles` or `work plan`, and their items fall to another holder of the role, then to the sponsor, until someone takes the role.

### roles protect

`roles protect` writes a block into `.github/CODEOWNERS` that names the team owners, the governors and the sponsors as owners of `POLICY.md` and every nested `POLICY.md`, and prints a branch ruleset that requires a pull request with a code owner review on the default branch. It prints the `gh api` command to create the ruleset and never creates it. Lines of CODEOWNERS outside the block are left as they are.

The commands that change the policy check the signed-in GitHub user against the roles before they write: `roles assign`, `unassign`, `handoff` and `protect`, and `learn --write` and `say --write`. Only a team owner or a governor passes; a non holder is refused with the reason. A repo with no `roles` section, or one where nobody holds either role yet, is not checked. A command added later that changes the policy calls the same `requireRole` check.

**The limit.** The check runs on your machine, and the package cannot stop a person with write access from editing a file there, or a person with admin rights from bypassing the branch ruleset. GitHub review on the pull request is what holds the line, and the ruleset and the CODEOWNERS entry are how you turn it on.

| Flag | Meaning |
|---|---|
| `--no-pr` | Write the changed files here instead of opening a pull request. |
| `--json` | List: print the report as JSON (format `policyascode-roles/v1`). |

`POLICYASCODE_GITHUB_USER` names the signed-in user without calling GitHub, for CI and scripts.

## work

```
policyascode work [plan]            say what a run would start (the default)
policyascode work run [--go]        start the workers; a dry run without --go
policyascode work up [--go]         the worker pool on this machine as one command; a dry run without --go
policyascode work prompt --task <ref>   print the prompt one worker would get
policyascode work record [--days n]     list the factory record of worker runs
policyascode work measures [--days n]   compute the measures from the record
policyascode work measures --compare 7  merged pull requests and closed tasks against the 7 days before
policyascode work record on|off|status  record your own sessions, or stop
policyascode work record import         add past sessions to the record
policyascode work quality [--days n]    quality per task class and model, from the record
policyascode work probe <adapter> [--model m] [--go]   test an assistant before its adapter is used
policyascode work outcomes [--days n]   the cost of the runs behind each outcome
policyascode work focus [--days n] [--author who]   are the workers on the right work
policyascode work floor [--probe] [--lean] [--models a,b]    the tokens a session uses before its task
policyascode work learn [--json]        the model learner: the cheapest model within the tolerance, for each class
policyascode work startup [--json]          what your own session loads, and what to trim
policyascode work context <log> [--json]   the context measures of one run, from its stream log
policyascode work suggest [--days n] [--json]       the ways to raise output the record supports
policyascode work claims [--json]                   who is working on what: live session claims of this repo and the workspace
policyascode work sessions [--json]                 the assistant sessions and workers running on this machine, against the machine
policyascode work tune [--json]                     one tick of the tuner: suggest, apply, keep or put back
policyascode work warp send --task <ref> --factory <uid> [--go]   give one task to your Warp factory; a dry run without --go
policyascode work warp sync [--json]                the result and cost of those runs, into the record
policyascode work handoffs on|off|status            whether tasks from your organization's workflows may run in this clone
policyascode work handoffs take [--go] [--json]     claim one such task, run Claude Code on it and send the result; a dry run without --go
```

### Tasks a workflow hands off

A PromptReports workflow can hold a `hand_off` step: it gives one task to a coding assistant on a machine you choose, and waits. `work handoffs` is that machine's side. It has not been run against the live service yet.

It is off until a person types yes to `policyascode work handoffs on`, once for each clone. An assistant or a script cannot turn it on, and `off` needs no yes. Set `PROMPTCOMPUTE_API_KEY`, and the agent registered in PromptCompute that the workflow step names: `PROMPTCOMPUTE_AGENT_ID`, `PROMPTCOMPUTE_AGENT_VERSION`, and its private key in `PROMPTCOMPUTE_AGENT_KEY` or in the file `PROMPTCOMPUTE_AGENT_KEY_FILE` names.

`take --go` claims at most one task, for this clone's repository only. The same rules hold for it as for a plan worker: its own worktree, the open pull request cap, the load of the machine, and your cost ceilings. It adds these:

- The task and your machine both set a time and a cost limit, and the smaller one holds.
- The permission mode is `auto` unless you choose another. `bypassPermissions` is refused, and so is a `--claude-command` that skips permission checks.
- The task's text goes to the assistant inside marks, with a line that says it is a request and gives no permission.
- The assistant does not get the variables whose names start with `PROMPTCOMPUTE_`, `PROMPTREPORTS_` or `POLICYASCODE_`.
- A task that started here never starts again. When the run died, the next `take --go` reports it as stopped, and a result that could not be sent goes first.

`work` starts headless Claude sessions that each do one task from the plan, in their own git worktree. It takes from the same ranked list as `next`, and keeps only tasks a worker can do alone: an Agent task with a done-when, that names no secret, key, grant, approval, switch, migration, deploy, publish, billing or delete, and does not wait on an owner decision.

Rules it follows on every run:

- One worker per repo and one per change. At most `--workers` run at once (default 3).
- It starts none in a repo whose main branch tests are not green, or whose open pull requests are within one of `--cap` (default 6). It reads both with `gh`; when `gh` cannot answer, it starts none. `--no-github-checks` skips both and says so.
- It skips a task that waits on an unfinished task, by the same written words `next` reads (`after 2.1`, `waits on`, `builds on`, `needs`), or whose text says it is blocked, deferred or on hold.
- It skips for 7 days a task a worker run did not build: its line carries the worker's dated `(YYYY-MM-DD worker: not built: ...` note, or its latest run in the factory record opened no pull request or stopped at its budget. Naming the task with `--tasks` overrides this one skip.
- A worker runs the repo's tests, and its lint and typecheck where the repo defines them, and fixes what fails before it opens a pull request.
- It skips a task an open pull request already names, a task another worker holds a lease on, and a task that already has a `worker/<task>` branch.
- Each worker gets `--budget-minutes` (default 40). At the limit the worker and its children are stopped, what it wrote is saved as a checkpoint commit on its branch, and a `.checkpoint.json` is written next to its log.
- A worker opens a pull request and stops. It does not merge, deploy, publish, switch anything on or touch secrets.

Without `--go`, `work run` only prints what it would do. With `--go` it prints the plan, then starts the workers and waits for them.

### work up

`policyascode work up` is orchestration on this machine as one command. It does these steps and prints each:

1. Finds the clones: the folders under `--repos-dir` (default the folder above this repo) that hold a `.git`.
2. Sets the claims: a lease folder in the git common directory, or the coordination repo when POLICY.md or `--coordination` names one.
3. Checks `gh`. It starts workers only when `gh auth status` passes, because the open pull request cap and green main are read through it; `--no-github-checks` skips both and says so.
4. Reads the machine's cores and free memory and picks a worker count. A worker is counted as one core and about 1.5 GB; one core and at least 2 GB (or 15 percent of the memory) stay with the machine. The count is measured again at each refill, so memory used by something else lowers it. It is then held under a ceiling: the package limit of 12, the `work` section's `workers` and `batch_size` (3 when the file has no `work` section), the `factory` section's workers range, `orchestration.max_workers`, and `--workers`, whichever is lowest. A flag lowers the ceiling and never raises it. The output says which one held it.
5. Runs a pool. It starts workers up to the count, starts a new one each time one ends (one per repo and change, as `work run`), and stops starting at the cost ceiling (the `work` section's `cost_ceiling_usd_per_day` and the `models` section's `ceilings.day_usd`), at the end of working hours, when no task is ready, or after 100 starts in all (a limit of the package). A worker already running finishes inside its own time budget; the pool stops one early only to [pause it for machine load](#machine-load).

Without `--go`, `work up` prints this and starts nothing. It also starts when POLICY.md has `orchestration.level: orchestration`, because that is the choice to run workers ([setup](#setup), step `level`). Every guard of `work run` applies to each worker: the safe-task rules, the bans, the guardrails on POLICY.md, the hook files and the lease folder, a probe for another assistant, and one line in the factory record. `--json` prints the dry run, or the results of the pool, as data.

### Machine load

`work up` reads three things every 15 seconds: the share of the CPU in use, the memory a new program can use, and the milliseconds an empty Node program takes to start and end. The marks are in [`work.load`](spec.md#the-work-section), with these defaults.

| Mark | Default |
|---|---|
| Start nothing new at or over this CPU share | 85% |
| Start again under this CPU share | 65% |
| Start nothing new with less memory free than this (start again with a quarter more) | 2048 MB |
| Start nothing new when a small command takes this long to start (start again under the low mark) | 3000 ms, low 1500 ms |
| Pause a worker after a high mark has held this long | 120 s |
| Resume a paused worker after this long under the low marks | 120 s |

- Over a high mark nothing new starts. Between the high and the low marks the last answer stands. A reading that cannot be taken also holds new starts, and pauses nothing.
- When a high mark holds, the pool pauses its own workers, one a minute, the lowest ranked first (the furthest down the do-these-first list, then the youngest). It never pauses a session a person types in, a worker another program or another pool started, or anything it did not start.
- A pause happens at a safe point: no git command is running, and the assistant just finished a step (its stream shows a tool result) or 60 seconds have passed. The pool then stops that process and its children, commits the work on the worker's branch, and writes a handoff (in `.git/policyascode/handoff/` and in the worktree). The task stays claimed. A step that was running after the 60 seconds is cut off, and the handoff tells the next session to check the last change.
- Under the low marks the highest ranked paused worker is resumed first, in its own worktree, from the handoff, with what is left of its time budget (at least 5 minutes). A run with pauses is marked with `pauses` in the factory record and its cost as estimated, because a stopped session reports none.
- With nothing running and the load still high, the pool waits up to 30 minutes and then ends. A worker still paused keeps its committed work, and the next `work up --go` resumes it.
- `work run --go` reads the load once and starts nothing over a high mark.
- What was held, started again, paused and resumed, and why, is written to `openspec/factory/load.jsonl`, with a reading at most every 15 minutes.

There is no background service: the load is read only while `work up` or `work run` runs.

### Sessions in the record

The record can also hold your own assistant sessions and their subagents. It is off until you turn it on.

```sh
policyascode work record on --all-repos              # record from now on
policyascode work record import --since 2026-12-31   # add sessions already run
policyascode work record status
policyascode work record off
```

Run `on` in the repo whose `openspec/factory/runs.jsonl` should take the lines. Without `--all-repos` only sessions of that repo and its worktrees are taken. `on` adds `Stop`, `SubagentStop` and `SessionEnd` hooks to `~/.claude/settings.json`, and to Droid's `~/.factory` settings when that folder is there; `off` removes them. The hooks run the policyascode that turned recording on, so run `on` again after you move it. `import` takes every session with activity from `--since` (default today) to `--until`, whole, and can be run again: a session is written again only when it says something new.

Each line holds the user (git `user.name`, or `--user`), the organization (`--organization`, or the one the assistant logs), the session id, the parent session, the assistant, the model, input, output and cache tokens, start, end and duration (wall clock, idle time included), plan task ids, pull requests, a result and a cost. Nothing is sent anywhere. The file is in your repo, so what you commit, others can read.

- **Task ids** come from the session's claims, its branch name and the subjects of commits made on that branch while it ran. No message is read for them. A session on `main` with no claim has none.
- **Pull requests** are the ones Claude Code linked to the session. Droid logs none.
- **Result** is `pull-request`, `ended` or `unfinished` (a subagent Claude Code marks as not finished). It does not say the work was good.
- **Cost** is what Claude Code reported for the session, which includes its subagents, so a subagent line under it has no cost of its own. Failing that, it is the tokens at a price in `models.prices`. Otherwise it is blank.
- **Workers** that `work` starts are left out: they write their own line.

The lines are marked `interactive` or `agent` (a subagent, or a headless run), use their own schema (`policyascode-factory-session/v1`) and are listed apart by `work record` and the plan page. No worker measure, quality figure, ceiling or tuner step counts them.

The session logs are not a documented format. policyascode reads them as Claude Code 2.1.358 and Droid 1.44.1 write them, and leaves out what it cannot read. Codex is not read, because OpenAI does not document its session log format.

`work measures --compare <days>` sets the last so many days against the days before: pull requests merged, with hours from opened to merged (read with `gh`; `--repos` names sibling repos, `--no-github-checks` skips it), and tasks closed, with days from added to ticked (read from the plan's git history).

A session or subagent gets its plan task ids from the ids its prompts name, its claims, its branch and the commits on it. A subagent that names none takes its session's. With recording on, a session that starts with no task is asked once to name one, and a branch such as `build/wp-1-2.3` is claimed at the start. Nothing is blocked when there is no task. `work measures` shows the share of runs and sessions that name a plan task.

### work startup

`work startup` answers what your own sessions of this repo load before any work, and what to cut. It reads the newest Claude Code session logs of the folder: the input tokens of the first response, then the size of each part the log lists (instruction files, the memory index, deferred tool names and instructions for each tool server, skills by plugin, subagent types and what start hooks printed), and how often each server and skill group was called in the last 20 sessions. Tokens are estimated at one for each four characters. It prints names, sizes and counts only, never the content of a file, a prompt or a hook, and it changes no setting. `--json` prints `policyascode-startup/v1`. Droid and Codex logs are not read.

### work sessions

`policyascode work sessions` lists the assistant sessions (Claude Code, Codex, Cursor's agent, Gemini), subagents and workers running on this machine, whoever started them, with each one's CPU share, memory, age, pause order and state, the total against the machine, and the hooks that run on tool calls. It reads the process table (one PowerShell call on Windows, `/proc` on Linux, `ps` on macOS), the [session claims](#claims-for-your-own-sessions), the pool's worker list in the git directory and, where Claude Code writes them, `~/.claude/sessions`. Nothing is sent. On a loaded Windows machine it can take 20 seconds, most of it starting PowerShell.

- Each process appears once. A session's CPU and memory include what it started, except another assistant, which is its own row (a subagent). A subagent that runs inside the assistant's own process cannot be seen apart from it.
- A session is a person's unless it is headless (`claude -p`, `codex exec`) or a worker of the pool. Only a worker the pool started has a pause order.
- A claim is matched to a process by its session id (from the command line or `~/.claude/sessions`). A claim that cannot be matched is counted apart, so no session is listed twice.

`--json` prints format `policyascode-machine/v1`: `banner`, `load` (the reading, the marks, whether starts are held and why), `totals`, `sessions`, `unmatchedClaims`, `today` (the readings of the day), `pauses`, `hooks` and `limits`.

### Claims across machines and an organization

Every claim goes through one function, `openLeases`, so `work`, `work up` and the [claim hook](#claims-for-your-own-sessions) take a task the same way. It picks the route in this order: the hosted lease when a signed in RepoOps connection is handed in, the coordination repo, a ref on the plan's own remote (`--lease git`), and a file in the git common directory (`--lease file` forces it). A route named by a flag that is not available is an error, never a quiet change to another route.

The coordination repo is a repo you name, as `owner/name` on GitHub or a git URL, in `orchestration.coordination_repo` or `--coordination`. A claim is a git ref, `refs/policyascode/leases/<task>`, that points at a commit with no files, so nothing is committed to a branch and no claim file exists. Each machine keeps a small bare cache of the repo under `~/.policyascode/coordination/` and fetches and pushes only those refs. Of two clones claiming one task, one push wins and the other is told who holds it; a claim past its time is stale and can be taken, and a machine that cannot reach the repo claims nothing and says why. The package reads and writes no credential: git and `gh` use whatever the person already has. Choosing the repo and giving the workers a token that can open pull requests is the owner's step.

The hosted lease is an interface in this package (`HostedClient`) with an in memory fake for tests. The package makes no RepoOps call of its own.

| Option | Meaning |
| --- | --- |
| `--workers <n>` | At most n workers, 1 to 12 (default 3, or the `work` section's `workers`; never above it) |
| `--repos <a,b>` | Only these repos |
| `--repos-dir <dir>` | The folder holding the repo clones (default: the folder above this repo) |
| `--task <ref>` | Only this task; repeat it for several |
| `--cap <n>` | Open pull request cap per repo (default 6, the most there is; a `work` section can lower it) |
| `--budget-minutes <n>` | Time for each worker, 5 to 240 (default 40, or the `work` section's `budget_minutes`; never above it) |
| `--lease <file\|git>` | Where claims live: `file` for this machine (default), `git` for a ref on a remote so other machines see them |
| `--lease-remote <name>` | The remote `--lease git` uses (default `origin`) |
| `--coordination <owner/name\|url>` | The coordination repo that holds claims as git refs, so machines and repos see each other. Overrides `orchestration.coordination_repo` |
| `--claude-command <cmd>` | The program to run (default `claude`) |
| `--permission-mode <mode>` | Passed to the worker (default `auto`) |
| `--days <n>` | `record`, `measures`, `outcomes` and `quality`: only runs that ended in the last n days. `focus`: tasks added in the last n days (default 30). |
| `--model <id>` | `probe`: the model to test the adapter's model flag with |
| `--author <who>` | `focus`: whose added tasks count: `anyone` (default), `me`, `workers` or `others` |
| `--models <a,b>` | `floor`: the models to probe, by the names the assistant takes (default: its default model) |
| `--probe` | `floor`: run the probe. Without it `floor` only shows what is stored |
| `--json` | Machine-readable plan, record, measures, quality, outcomes, focus or floor |

Worktrees and logs go under `<repos-dir>/_policyascode-workers`. By default leases are files under the git common directory, so they hold across worktrees of one clone on one machine.

With `--lease git`, a lease is a ref `refs/policyascode/leases/<task>` on the remote, a commit with no files whose subject line is the lease. The remote picks the winner: a new claim is a commit with no parent, so a second claim on the same task is refused as a push with no shared history. A stale lease is taken over with a commit whose parent is the stale one, which is a fast forward, so of two takeovers one is refused. Nothing is forced. A release deletes the ref and only when it is the holder's own. If the remote cannot be reached, the claim fails and says so; it never reads as held by nobody. Two workers on different machines can claim one task and leave exactly one holder. The hosted lease (RepoOps `claim_split_task`, a two hour lease) sits behind the same functions in `lease-store.ts`; it takes a client from whoever holds the RepoOps connection, and this package makes no RepoOps call of its own. The hosted mode is not wired to a command yet.

### The work and factory sections

The limits above can live in `POLICY.md`, where a person reviews them and a hook can hold them. `work plan` and `work run` read the `work` section ([the spec](spec.md#the-work-section)): `workers`, `repos`, `risky_words`, `pr_cap`, `budget_minutes`, `batch_size`, `working_hours` and `cost_ceiling_usd_per_day`. A repo with no section works as before. A flag may lower a value from the file and never raise it, and the plan prints a NOTE when it held one. An invalid section stops the run and prints each problem; `policyascode validate` and `build` report the same problems.

- A word in `risky_words` makes a task that names it unsafe to take alone, on top of the package's own words.
- `repos` limits which repos a worker may take a task in. `--repos` can only narrow it.
- Outside `working_hours`, or once today's reported cost in the factory record reaches the ceiling, the plan prints `BLOCKED: <why>` and starts nothing. `--json` adds `blocked`.
- `--json` also carries a `policy` block with the tuner mode and the sources turned on from the `factory` section.

The package holds limits above the file ([the spec](spec.md#the-work-section)): 6 open pull requests, 12 workers, 240 minutes, the risky words and the bans on publishing, deploying, switching, secrets and force pushes. A file can add to them or lower them and nothing in a file or a flag, or in the tuner, raises or removes one.

Guardrails: a worker never edits `POLICY.md`, a hook file or the lease folder. The prompt says so, the assistant starts with `--disallowedTools` rules for each path, and after the run the worker's diff is checked. A protected file it changed is put back (a commit on its branch says which), and the run ends `failed` with the files in `guardrailViolations` on its line in the record. `work run` prints the outcome as `guardrail-violation` and exits 0; it cannot close a pull request the worker already opened, so review that one before it merges.
### The assistant, the routing table and the cost

`work` runs the assistant through an adapter: a command, the flag that sets the model, and a reader for its cost and usage. Claude Code and Factory Droid are built in ([Droid workers](#droid-workers)), and `--claude-command` and `--permission-mode` still set the command and mode of Claude Code. Another assistant is declared in the `models` section of `POLICY.md` ([the format](spec.md#the-models-section)), selected with `models.assistant`, and run with its own flags and its own output reader. The same section holds the routing table, a dated price table you set, a floor model for high risk tasks, cost ceilings and the providers the organization allows. With no `models` section, `work` runs exactly as before and passes no model flag.

For each task `work` reads a class (kind, size, repo and risk) and picks a model and an effort: the floor for a high risk class, else the first route that matches, else the default, else the assistant's own. `work plan` prints the class and the choice under each task. The choice, the class, the provider and the adapter are written to the factory record. A route to a provider the policy does not allow is refused: that worker does not start, no line is written, and the plan says why. When `ceilings.day_usd` is set, `work run --go` starts no worker once the record shows that much spent today (UTC), and a run that costs more than `ceilings.task_usd` is noted in its result. A cost the assistant reports is used as it is. Without one, and with a price entry for the model on that day, the cost is worked out from the tokens and marked estimated. With neither, it stays unknown and estimated. The package invents no price and ships none.

`work quality` reads the factory record and prints, for each class and model, the runs, how many merged, the share that merged unchanged, the first time check pass rate, the share that needed rework after review, and the dollars per merged task. The cost counts every run on the class and model, including ones that did not merge, over the tasks that merged, so a cheap model that fails often does not look cheap. Each figure shows how many runs it rests on, and a row with fewer runs than `thin_below` (default 5) is marked THIN. A figure with nothing to rest on prints "no data". Lines written before routing are in the class `unclassified`. `--json` prints the rows (format `policyascode-quality/v1`).

`work probe <adapter>` tests an assistant before its adapter is used: does it run headless with a prompt on standard input, does its model flag set the model it reports, and does its output give token counts and a cost. It starts the assistant once, or twice with `--model`, with a one word prompt, so it is a dry run until you add `--go`. It prints a dated note to paste into the plan and appends the result to `openspec/factory/assistant-probes.jsonl`. It exits 1 when any check fails. `work run --go` runs Droid and an adapter declared in `POLICY.md` only after its latest probe passed; Claude Code is built in and always allowed.

### Droid workers

`droid` is the built in adapter for Factory Droid. Select it with `models.assistant: droid` in `POLICY.md`, then test it once:

```sh
policyascode build --target droid      # commit and push what it writes
policyascode work probe droid --model claude-haiku-4-5-20251001 --go
policyascode work run --go             # or: policyascode work up --go
```

A worker is `droid exec --output-format json --auto medium`, plus `--model` and `--reasoning-effort` from the routing table, with the prompt on standard input. It runs in its own worktree with the same claims, time budget, pull request cap, load marks and guardrails as any worker.

- **Autonomy.** `medium` is the lowest level at which [Factory documents](https://docs.factory.com/autonomy-and-safety/auto-run.md) git commit, git push and `gh pr create`. A worker is never started with `--skip-permissions-unsafe`.
- **Hooks.** `droid exec` runs the project's hooks without asking for folder trust. A worker does not start when the worktree has a `POLICY.md` and no Droid hook (committed, or in your `~/.factory`), when a settings file sets `hooksDisabled: true`, or when `FACTORY_REQUIRE_FOLDER_TRUST` is set and Droid would skip them. A hook set only by your organization's managed settings is not seen by this check.
- **Where the work goes.** A worker is told never to create or fork a repository, add or change a remote, or push anywhere but origin, and is started with a `--settings` file that blocks `gh repo create`, `gh repo fork`, `git remote add` and `git remote set-url` (Claude Code workers get the same as deny rules). This stops those spellings, not every way to reach GitHub, such as `gh api`; give workers a token that cannot create repositories when that matters.
- **Cost.** Droid reports tokens and Factory credits, not dollars. The record keeps them as `factoryCredits`. A dollar cost, the dollar ceilings and the dollar measures need a price for the model in `models.prices`; without one the learner compares Factory credits.
- **Models.** The provider of a model is read from its id (`claude-`, `gpt-`, `gemini-`) and held to `models.providers` when you set it. With no `providers` list, any model the policy names runs. With no model chosen, Droid uses its own default.
- **Context limits.** Droid is not watched turn by turn, so `models.context` does not end its sessions, and the lean flags do not apply.
- **No plan or key.** A run that fails because you are not signed in, have no plan or model key, or reached a usage limit says so, leaves no branch behind when it changed nothing, and `work up` starts no further worker. Set `FACTORY_API_KEY` or sign in by running `droid`. The Free plan runs on [your own model key](https://docs.factory.com/model-independence/byok.md).

### The factory record and the measures

Every worker that `work run --go` starts appends one line to `openspec/factory/runs.jsonl` in the plan's repo when it ends. The file is plain JSON lines, written by `work` itself, and nothing is sent anywhere. `work` runs the assistant as `claude -p --output-format json` so the cost and usage can be read from its result.

| Field | Meaning |
| --- | --- |
| `schema` | `policyascode-factory-run/v1`. A reader skips a line with a newer version number. |
| `runId` | One id per run. A later line with the same id replaces an earlier one. |
| `taskRef`, `outcomeRef`, `outcomeKind`, `repo`, `branch` | The task, the outcome it serves when the task line names one (else null), whether that is a `software` or a `knowledge` outcome, its repo and its worker branch. |
| `rankAtStart`, `passedOver` | The task's place in the do-these-first list when the run started (1 is first, null when not known), and the higher ranked tasks the dispatcher went past to take it, each with its rank and the reason (up to 10). |
| `pullRequest` | `{ number, url }` or null. Read with `gh` when the run ends; `--no-github-checks` leaves it null. |
| `startedAt`, `endedAt` | ISO times. |
| `outcome` | `merged`, `open` (a pull request is open), `stopped-at-budget`, `failed` (a non zero exit or no start), or `abandoned` (it exited cleanly and left no open pull request). |
| `checksFailedFirst` | Names of failed checks when the run ended, `[]` when none failed, null when no check had reported. |
| `reworkRounds` | Reviews that asked for changes, or null with no pull request. |
| `waitMs` | `cap`, `review`, `redMain` in milliseconds, or null when not measured. `review` is the pull request's open time to its merge, when both are known. |
| `model`, `effort`, `turns`, `modelCalls` | From the assistant's output. `effort` is null unless the output names one. |
| `tokens` | `new`, `cached`, `cacheWritten`, `output`. |
| `costUsd`, `vendor`, `costEstimated` | Dollars as the assistant reported them, the vendor (`anthropic`), and true with a null `costUsd` when the output had no cost field. No price is guessed. |
| `machine` | `cores`, `memoryTotalMb` and `memoryUsedMb` when the run ended. |
| `factoryCredits` | Factory credits, as Droid reported them. Left out for any other assistant. |
| `outside` | For a run in another service, such as a Warp factory: `{ system, runId, url, state, totalTokens, runs }`. Left out for a worker this machine ran. |
| `adapter`, `route` | The adapter that ran the assistant, and the routing choice: `{ class, model, effort, provider, source }` where `source` is `floor`, `route`, `default` or `assistant`. Null on a line written before routing. |

A failure to write the record never fails the run. A run that lost its lease did not start and writes no line.

`work record` lists the last 20 runs, or all of them with `--json`, and says how many unreadable lines it skipped. `work measures` computes each measure over all runs, or the last `--days`:

| Measure | Unit | Computed from the record |
| --- | --- | --- |
| Tasks finished per worker hour | tasks per hour | runs ending merged or open, divided by the hours workers ran |
| Pull requests that merge unchanged | share of merged | merged runs with no rework, over merged runs |
| First time check pass rate | share of pull requests | pull requests with no failed check, over those whose first checks are known |
| Hours waiting on the cap, on review, on a red main | hours per task | mean of `waitMs` over runs that measured it |
| Cost per task, per pull request, per outcome | dollars | reported dollars over finished tasks, distinct pull requests and distinct outcomes |
| Share of the open list a worker can take alone | share of open tasks | from the plan, not the record |
| Worker hours on the top 20 of the do-these-first list | share of worker hours | hours of runs whose `rankAtStart` is 20 or less, over hours of runs that know their rank |
| Best tasks a worker could take that were finished | share of runs on top ranked tasks | of the runs that started in the top 20, those whose task is ticked in the plan or whose pull request merged |
| Finished tasks that name an outcome | share of finished tasks | from the plan history and the plan; needs `--days` to read the history |

A measure with no run behind it prints "no data", never zero, and each shows how many runs it rests on. Runs with no reported cost are left out of the cost measures and counted in a note. `--json` prints the definitions (unit, formula, source fields) with the values, so a page, a dashboard or a tuner reads one list. The hours waiting on the cap and on a red main are not measured by `work` yet and print "no data" until a later release records them.

### Outcomes, not only tasks

A task line may name the outcome it serves, in brackets anywhere in its text:

```
- [ ] 2.3 Agent: app: add the export page (outcome: export-live) (done when the test passes)
- [ ] 2.4 Agent: write the pricing decision record (knowledge outcome: pricing-decision) (done when it is filed)
```

`(outcome: name)` is a software outcome: a capability shipped, a switch on, an incident closed, a figure moved. `(knowledge outcome: name)` is a doc, a decision record or a research note, so the knowledge factory counts the same way as the software one. The name is letters, digits, dots, dashes and underscores. `work run` writes the name and kind into each run's line, and `work outcomes` joins the cost of those runs by name:

```
policyascode work outcomes [--days n] [--json]
```

It lists each outcome the plan or the record names with its dollars (only runs that reported a cost add to it), how many runs and tasks are behind it and whether a task naming it is done, then the mean dollars per outcome for each kind. A run on a task that names no outcome is left out and counted. An outcome no run has touched yet shows "no runs yet". A record line from before this release has no kind, and is read as software unless its task line says knowledge.

### Focus and flow

```
policyascode work focus [--days n] [--author anyone|me|workers|others] [--json]
```

Are the workers on the right work, and how long do tasks take. It reads the plan, the git history of the plan's task files (the last `--days` days, default 30) and the factory record, offline. For tasks whose line was added in the window by the chosen author:

- the number added and finished, the share finished, the median and 90th percentile days from added to finished, the open ones split by age (under 1 day, 1 to 3, 3 to 7, 7 to 14, 14 or more) and the number removed, for all tasks and for each kind (agent, operator, owner). The days come only from tasks that finished, so an open young task is never counted as slow;
- the share of worker hours on a task that was in the top 20 of the do-these-first list when its run started, with the runs that did not record a rank left out and counted;
- of the runs that started on a top 20 task, the share whose task is finished now;
- the higher ranked tasks passed over, each with the task taken instead and the reason (tests not green on main, a risky word, the pull request cap and the like);
- the share of the tasks finished in the window that name an outcome;
- for each plan with a task finished in the window: tasks finished, added and open, the other tasks the finished ones cleared (counted from the dependencies written in the task text), the dollars the runs cost, and the outcomes helped. Plans that cleared nothing and name no outcome are listed apart.

The author comes from the commit that added the line. `me` is the git `user.name` of whoever runs the command, `workers` is an author name with "worker", "bot" or "claude" in it, and `others` is everyone else; a commit with no author matches only `anyone`. A renumbering reads as a removal and an addition, and a clone with no history, or a shallow one, gives no figures about added and finished tasks and says so. The three share figures also appear in `work measures`.

### The value file

```
policyascode plan value
```

The weights live in `openspec/value.json`, which a person edits (the dashboard changes it with a pull request that touches only that file). POLICY.md names the file with a line such as ``Value file: `openspec/value.json` `` in any section; without one the default path is used. The format:

```json
{
  "schema": "policyascode-value/v1",
  "outcomes": { "export-live": { "weight": 4, "launchCritical": true } },
  "neededBy": { "wp-1 2.3": "2027-01-15" },
  "proposals": { "pricing-decision": { "weight": 1, "reason": "named by an open task and not yet weighed by a person" } }
}
```

- `weight` is a whole number from 1 to 5. A task that names no outcome, or an outcome with no entry, has weight 1.
- A task's rank score is (1 + the open tasks it frees) times its outcome's weight times the rise of its date. The "per hour of work" in the plan's wording is the same for every task until plans carry estimates, so it leaves the order unchanged and is not in the score. This is a decision, not a gap: the term is not built, and the score stays as it is, until a plan line can carry an estimate of hours. Nothing in the package guesses one.
- A task whose outcome is `launchCritical` ranks first, whatever its score.
- `neededBy` is a date for one task by its ref. From 14 days before the date the score rises, to three times on the day, and stays there when the date has passed.
- With no value file the order is the one before this release.

`next`, `work plan` and `work run` read it, and `work run` records each pick's rank and the tasks passed over. A bad entry is reported as a warning and left out; the rest still counts. `plan value` and `plan build` fill `proposals` with every outcome an open task names that `outcomes` does not weigh, and never touches `outcomes`, `neededBy` or any weight a person set. The tuner may not change a weight, a launch flag or a date: a tuner change that touches one is refused, and becomes a proposal for a person.

### Phases, the learner, context limits and lean workers

These come from optional parts of the `models` section ([the models section](spec.md#the-models-section)). A repo without them runs `work` as before: one session for each task.

**Three phases.** With `phases`, a task runs as a plan session (the model in `phases.plan`, a small context, writes `.policyascode/plan.md` with Goal, Files, Steps and Checks and changes no code), an execute session (the model in `phases.execute`, which gets the plan and the files it names and is told not to explore beyond them), and a verify session (the model in `phases.verify`, a fresh context that runs the checks, reads `git diff` against the base and ends with `VERDICT: pass` or `VERDICT: fail`). The plan file is the handoff between phases; it lives in `.policyascode/` in the worktree, and the worker is told never to commit that folder and a checkpoint commit leaves it out. A task of `skip_plan_up_to` size (default small) that says when it is done skips the plan. A high risk task uses the floor model in every phase and never skips the plan. A phase with no model of its own uses the one the routing table chose. The record keeps each phase with its model and cost, and the run's model is the execute phase's, so `work quality` compares the model that wrote the code. `work plan` prints the phases of each task.

**The learner.** `work learn` reads the factory record and, for each class, picks the cheapest model whose merge unchanged rate is within `learner.tolerance_points` of the best, among models with at least `thin_below` runs, by cost per merged task (Factory credits per merged task when no run has a dollar cost). Every change goes through the tuner's gate: with `factory.tuner: suggest` (the default) it prints the change and writes nothing, with `apply` it records the move in `openspec/factory/learner.json` with how the old model was doing, and `work run` then uses the new model for that class. On a later run it looks at the runs since the move and reverts it if merge unchanged or first time check pass fell by more than the tolerance, or the cost per merged task rose. It never tries again a model it took back. It refuses, and records a proposal for a person, a high risk class (the floor model serves it), a model the policy does not name in its ladder, routes or default, and a model of a provider the policy does not allow. It cannot change `models.floor`, `models.ceilings`, `models.providers`, or the context, phase, learner, adapter and price settings. With `learner.explore_share` above 0 and the tuner not off, that share of low risk tasks goes to the next cheaper model on the ladder to find out how it does; the record shows `explore` as the source of the route. With the tuner off, nothing is explored and no override is used.

**One strong model against cheaper ones.** For each low risk class, `work learn` also sets the first model of `learner.ladder` against the models below it, for the same money: what the strong model spends for one merged task (all its dollars on the class, merged or not, divided by the tasks that merged), and how many tasks each cheaper model merges for that. It picks the cheaper model that merges the most for that money among those within `tolerance_points` of the strong model on merge unchanged and, where both have it, first time check pass. When none merges more than the strong model within that tolerance, it picks the strong model. With fewer than `thin_below` runs on the strong model, or on every cheaper one, it says so and picks neither. A cheaper model with enough runs and no merged task counts as merging 0. Providers the policy does not allow are left out, and with a strong model of one of them nothing is compared. The comparison changes no route and writes nothing; `--json` has it under `sameMoney`. Only runs in the record are compared, and exploring sends work one step down the ladder from the model a class uses, so a model further down has runs only once a class has reached the one above it.

**Context limits and the restart.** With `context`, a worker runs with `--output-format stream-json --verbose` and `work` reads the stream as it arrives. When the last turn's context reaches `max_share` of `window_tokens`, or a turn costs `cost_per_turn_multiple` times what the second turn cost (it needs a price for the model and four turns), `work` stops the session, commits a checkpoint, and starts a fresh session whose prompt is the task and the handoff only. The handoff is `.policyascode/handoff.md` with the sections Done, Remaining, Files and Decisions. The worker is told to write it when its context grows large; when it was stopped before it could, `work` writes one from the git state and the worker's last words and says so at the top. A copy of each handoff is kept beside the worker's logs. A task gets at most `max_restarts` fresh sessions (never more than 5) and its total time stays the `--budget-minutes` it started with. A task still not done after them is reported as `needs-split` with the remaining work in a `.split.md` file, and no fresh session starts once the cost ceiling of the task is reached.

**The context measures.** `work context <log>` reads the stream log of one session and prints the context size on each turn, the cache hit rate, the cost of each turn (from the price table, when it has the model), the largest contributors (the fixed floor, taken from the measured floor file when there is one; the biggest tool outputs; files read more than once) and the share of the tokens the run carried that were never used again. A tool output's size is not in the stream, so it is estimated at one token for every four characters. "Never used again" is judged for file reads only, a read whose path no later message mentions and the earlier copies of a file read again, so the share is a floor. `--json` prints `policyascode-context/v1`. The record of a run keeps a short form: turns, peak context, cache hit rate, floor, cost per turn, the unused share and the number of repeated reads.

**Lean workers.** With `lean: { enabled: true }` a worker gets the task, the slice of the plan it needs (its own line and the lines of the tasks it names) and the files its text names that exist, and starts with a trimmed floor. The flags and where each was confirmed are in the table; all four are from `claude --help` of Claude Code 2.1.358, on 2026-12-30.

| Flag | What it drops |
|---|---|
| `--strict-mcp-config` | every MCP server except those in `--mcp-config`, so their tool lists are not loaded |
| `--mcp-config <file>` | adds back the servers the task needs, from `lean.mcp_config` |
| `--disable-slash-commands` | all skills and commands (unless `lean.keep_skills` is true) |
| `--setting-sources project,local` | the user settings, and the plugins and hooks they turn on |

`--bare` is not used: the help says it reads no OAuth or keychain login (authentication is strictly `ANTHROPIC_API_KEY`) and skips CLAUDE.md discovery, so a worker on a subscription login would not start. `work floor --probe --lean` measures the lean setup (its id differs from the default one, because the flags are part of the setup) and `work floor --lean` prints it beside the default floor of the same model. Measured on 2026-12-30 on the machine this was built on, in this repo, with a one word prompt to the smallest model: 72,004 tokens before any work with the assistant's own setup, and 35,059 with the lean flags, 49% fewer. It is one setup on one machine, not a general figure; measure yours.

### The fixed floor

```
policyascode work floor --probe [--models small,large] [--claude-command cmd] [--permission-mode mode]
policyascode work floor [--json]
```

A headless assistant loads its instructions, skills and tool servers before it reads the task, so even a one word prompt uses tens of thousands of input tokens. `work floor --probe` sends the word `ok` as `claude -p --output-format json [--model m]` once for each model in `--models` (the assistant's default model when none is named) and stores, in `openspec/factory/floor.json`, the tokens it used before any work (new, read from the cache and written to the cache, added up as `floorTokens`), the output tokens, and the dollars the assistant reported, for each model. The probe is a real assistant call and costs a few cents; nothing runs it unless you pass `--probe`.

Each entry is stored under the id of the worker setup it was measured on: the command, the permission mode and a hash of each of `CLAUDE.md`, `AGENTS.md`, `.mcp.json` and `.claude/settings.json` and `.claude/settings.local.json` that exist in the repo. Change one of them and the setup, and its id, change, so a floor is never shown for a setup it was not measured on. Measuring another model on the same setup adds to its entry. A probe that fails or reports no usage is stored as failed, never as zero tokens. `work floor` without `--probe` prints the floor stored for the current setup, or says there is none.

### The dispatcher, the ways to raise output and the tuner

**The dispatcher.** `work plan` and `work run` read `openspec/factory/runs.jsonl` and the suggestions below before they pick. The list is still the do-these-first list (what a task clears times the weight of its outcome and the rise of its date), and a launch critical task still goes first. Two things change the order among the rest. The first is cost: for each repo the dispatcher takes the dollars the reported runs there spent for each task they finished (failed and stopped runs spend money too, so they count in the spend) and divides it by the same figure for all repos. A task's score is divided by that factor, from 0.25 to 4, so the repo that is cheaper to clear comes first. A repo with fewer than two reported runs, or a record with no reported cost, has factor 1. The second is the open suggestions: while one aims at a cost measure (`cost-per-task`, `cost-per-pull-request` or `cost-per-outcome`), the factor counts twice. The task's rank in the factory record stays its place in the do-these-first list, so `work focus` still measures the workers against that list. Each pick says why in `work plan` and `--json`, and the same words are written to the run's line as `whyChosen`:

```
wp-2 1.1 [site]  add the import option (done when the test passes)
    why: place 2 of the do-these-first list; it clears 1 task, score 1.00; site costs $1.00 a task to clear against 0.40 of the usual, cheaper; 1 higher ranked task passed over
```

**The ways to raise output.**

```
policyascode work suggest [--days n] [--json]
```

Reads the record (the last `--days` days, default the `factory` section's `window_days`) and lists what it supports, largest expected gain first, with the schema `policyascode-suggestions/v1` under `--json`. It needs three runs in the window and prints nothing it cannot support. Each suggestion has five fields:

- `measure`: the measure it is meant to move, by its id in `work measures`.
- `setting` and `also`: the setting it would change in POLICY.md, as a dotted path such as `work.workers`. A change in parallelism moves workers and batch size together, because a run starts the lesser of the two, so `also` lists the second move. Each move goes through the gate on its own.
- `change`: the size, `from`, `to` and `delta`.
- `bound`: the range from the `factory` section the change must stay inside (`source`, `min`, `max`), or, for a limit the package or a person owns, `person` with the reason.
- `judge`: how it is judged, with the `measure`, the `direction` (`rise` or `fall`), the `kind` (`improve`: must move at least `minShift` the right way; `hold`: must not move the wrong way by more than `minShift`), `windowDays`, `minRuns` and the rule in words.

The suggestions it makes today: more workers at once when tasks wait under an hour on the cap, at least 60% of pull requests pass their checks the first time and review is not slow (judged to hold tasks finished per worker hour); fewer when tasks wait 2 hours or more on the cap, or fewer than 40% pass their checks; a budget 10 minutes longer when a quarter of runs stop at the budget; 10 minutes shorter when 40% fail; and a higher pull request cap when tasks wait on it, which is only ever a proposal for a person.

**The tuner.**

```
policyascode work tune [--json]
```

One tick, for a scheduler (cron, Task Scheduler or CI) to run as often as it likes: it is safe to run again before the window ends, and then only says it is waiting. The mode is `factory.tuner` in POLICY.md:

- `off`: does nothing and writes nothing.
- `suggest` (the default, and what a missing key means): picks the suggestion with the largest expected gain that the gate allows and writes it to `openspec/factory/tuning.jsonl` once a window. POLICY.md is not changed.
- `apply`: does the same, then edits the number in the `work` section of POLICY.md (it adds a `work` section when there is none, and leaves one written inline alone), and logs `applied` with the measure before. Nothing else starts until the window ends. After `window_days` it reads the runs that ended since, compares the judged measure with the figure before and logs `kept`, or puts the old value back and logs `reverted`. With fewer runs after the change than the judge needs, or no figure before it, the change is not shown to help and is put back. It never puts back a value a person changed meanwhile, or one the range no longer allows; it logs `refused` and leaves the file alone.

Every move goes through `reviewTunerChange`, and the tuner changes a setting only when that gate says `apply`. So it can change only `work.workers`, `work.budget_minutes` and `work.batch_size`, and only inside the `factory` ranges. A suggestion that leaves a range, or touches the pull request cap, the safe-task rules, the bans, a value weight, a launch flag, a needed-by date, the working hours, the cost ceiling, the repos or the `factory` section, is logged as `refused` with the proposal a person is asked to decide, once a window, whatever the mode. The tuner writes the working copy of POLICY.md and nothing else; it commits nothing and opens no pull request.

The log has one line for each step, schema `policyascode-tuning/v1`: `at`, `step` (`suggested`, `applied`, `kept`, `reverted` or `refused`), `id` (the same on every line of one change), `suggestion`, `change` in words, `kept` (true only on the line that keeps a change), `note`, `mode`, `measure`, `moves` (`setting`, `from`, `to`), `windowDays`, and on an applied line `windowEndsAt`, `judge` and the figure `before`, and on a closing line the figure `after`. `plan page` reads the same file and shows each step in its tuning log.
