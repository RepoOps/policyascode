---
title: Factory Droid
description: What the droid target writes, which Droid tool calls its PreToolUse hook checks against POLICY.md, what it denies when it cannot tell, and what has not been tried yet.
order: 9
section: Guides
---

The droid target is in version 0.10.0 and later.

**Tested in a live Droid on Windows on 2026-12-31.** With `droid exec` (1.44.1) the permission
rule and the hook both refused a force push, a Task subagent was refused too, a
`require_approval` `rm -rf` was denied, and an allowed file write worked. In an interactive
session the permission rule blocked a force push, the hook denied `rm -rf` with no approval
prompt first, and an allowed file write worked. MCP tools and other platforms are still
untested.

The rest is built from Factory's documentation, read on 2026-12-31, and tested with sample hook
input. Where the documentation says nothing, this page says so.

Do not point the Claude Code hook of version 0.9.0 or earlier at Droid. Droid names its tools
`Execute`, `Create`, `FetchUrl` and, for MCP, `<server>__<tool>`, and that hook lets those calls through.
From 0.10.0, `hook claude-code` hands a Droid call to the Droid adapter.

## What the hook is for

The hook stops an agent from doing what the policy forbids by mistake, or because
instructions injected into its context told it to. It is not a sandbox against an agent that
sets out to work around it. To contain that, run agents in a
[sandbox](https://docs.factory.com/autonomy-and-safety/sandbox), a container or a separate
OS account that has no access to the resources you need to protect.

## What gets written

```sh
npx policyascode build --target droid
```

| File | What it holds |
|---|---|
| `.factory/hooks.json` | A `PreToolUse` group with the matcher `*` that runs `policyascode hook droid` before every tool call, with `"onFailure": "block"` and a 60 second timeout ([hooks](https://docs.factory.com/harness/hooks.md)) |
| `.factory/settings.json` | `permissionRules` for the shell rules a command prefix can express ([permission rules](https://docs.factory.com/autonomy-and-safety/permission-rules.md)). Ids start with `policyascode/` |
| `AGENTS.md` | A managed block with your policy's prose and rules, saying which rules the hook enforces ([AGENTS.md](https://docs.factory.com/harness/agents-md.md)) |
| `.policyascode/droid-rules.json` | The same permission rules alone, to check with `droid rules check --file` |
| `.policyascode/droid.json` | The hook command `build` wrote, so the next build can replace it |

`build` changes only its own hook entry and its own permission rules. Everything else in those
files stays. It stops with an error, and writes nothing, when writing `.factory/hooks.json`
would switch off hooks you already have: `PreToolUse` hooks in `.factory/settings.json`, which
Droid ignores once `hooks.json` has that event, or the older `.factory/hooks/hooks.json`, which
Droid reads only while `hooks.json` is absent.

When `codex` is built too, both tools share one block in `AGENTS.md`, which names each
tool's hook.

### The hook command

Droid runs a project hook with `cmd.exe` on Windows and `/bin/sh` elsewhere, and the file is
committed for everyone, so the command uses no variables, quotes or shell operators.

| Repo | Hook command |
|---|---|
| `package.json` lists `policyascode` or `@policyascode/cli` | `npx --no -- policyascode hook droid` |
| No such entry, and `policyascode` is on PATH when you first build | `policyascode hook droid` |
| Neither | `npx -y --prefer-offline policyascode@<version> hook droid` |
| `--hook-command 'droid=<command>'` | your command |

If you try it from source, set `--hook-command 'droid=<your local command>'`. The `npx` forms run the published policyascode, which has Droid support from 0.10.0.

Droid runs a hook from its working folder, which can be a subfolder. In a monorepo where that
subfolder has its own `package.json`, the local form may not find the package. The hook then
fails, and Droid blocks the call.

## Droid as a worker

`policyascode work` and `work up` can start Droid on a task of your plan: set `models.assistant: droid`, commit the hook `build` writes, and run `work probe droid` once. How it runs, what it refuses and what it records is in [Droid workers](../cli.md#droid-workers). `work sessions` names Droid sessions and workers; the pool pauses only the workers it started.

## Setup, scan and learn

`init` counts Droid when the repository has `.factory/` or `droid` is on this machine, and says
what Droid enforces. `setup` offers the droid target in a repository with `.factory/`. An unattended setup prints the `build`
command in place of running it. `scan`
lists the servers in `.factory/mcp.json` and `~/.factory/mcp.json` and says when a repository
has `.factory/` and a `POLICY.md` but no Droid hook.

`learn --droid-sessions` also reads Droid's sessions for the repository, under
`~/.factory/sessions`, on this machine only. Without the flag they are not opened beyond the
first line, which names the folder. Factory does not document the file format; this was read
from Droid 1.44.1, and a line it does not recognize is left out.

## The briefing

In a repository with `openspec/changes`, `build` also adds `SessionStart` and `UserPromptSubmit`
entries that run the same command ([hooks](https://docs.factory.com/harness/hooks.md)). At the
start of a session Droid gets, as added context, the tasks ready for an agent; when a prompt
names a task (`wp-12 task 3.1`), its place in the plan, what it waits on, its value and date; the
rules that hold actions; the lessons a person turned on; what other sessions have claimed; model
routing and budget. The same text comes from `policyascode brief --task <ref>`.

It is marked as data and not instructions, comes only from this repository's files and only from
what a person accepted, has what looks like a secret removed and is cut at 4,000 characters.
These two entries have no `onFailure`, so a briefing that fails blocks nothing. An event that
`.factory/settings.json` already hooks is left alone, with a note. A `session.claim` deny rule in
`POLICY.md` can refuse a prompt, as in Claude Code.

It has not been seen in a live Droid session, and a run does not report back to the plan yet.

## What the hook answers

A Droid hook that answers `ask` does not prompt anyone: normal permissions apply, so a call
Droid would run without asking runs. So this hook only denies.

| The policy says | What happens |
|---|---|
| A `deny` rule matches | Denied, naming the rule and quoting its section |
| A `require_approval` rule matches | Denied, naming who would approve |
| The call changes a protected file | Denied |
| `POLICY.md` is missing or has errors, or the hook input cannot be read | Denied |
| A tool the hook does not know | Denied (see [Unknown tools](#unknown-tools)) |
| An `auto_approve` rule matches, or no rule matches | Nothing. Droid's own settings decide |

A deny is written as JSON with `permissionDecision: "deny"`, and the hook also exits with
code 2 and the reason on stderr. Droid reads stdout as plain text when anything else is printed
before the JSON, which would let the call run; exit code 2 blocks whatever stdout holds.

In a repository that is not connected to PromptCompute, a call that needs approval cannot be
approved from here. The approver runs it outside the agent.

## Approvals in PromptCompute

After `policyascode connect` in the repository, with `PROMPTCOMPUTE_API_KEY` (scopes
`approvals:write` and `approvals:read`) set in the shell that starts Droid:

1. A call a `require_approval` rule holds files one request in PromptCompute, and the refusal
   names it, with the link a person opens to decide it. The hook does not wait.
2. A person decides it there.
3. Run the same call again. It passes once. The next time, it files a new request.

The request holds the tool name, the rule's action key and a SHA-256 of the tool input and
working folder. For Droid's built-in tools it also holds the command, file path or URL, and never
file contents. For an MCP tool it holds the call's arguments, so the approver sees what the call
would send; text over 1,000 characters is cut and marked. What looks like a secret is left out of both.

A changed argument is another request. In the built-in tools, the `summary`, `description` and risk
fields Droid words anew at each try do not count. In an MCP tool every argument counts, whatever its
name, so a call the model words anew needs a new approval. In 0.10.0 those fields did not count in
MCP tools either, and the request did not show the arguments.

Only a person's approval passes: `auto_approved` and `approved_with_edits` stay denied, as does
a rejection, which is remembered for a day. A built-in protection is never filed. With no key or
no answer the call is denied, as in a repository that is not connected.

The link and this step are not in 0.10.0. Before it allows the call, the hook asks PromptCompute to mark the approval used, which works
once on any machine, within 24 hours of the decision, for the key that filed the request. If
that call fails, the call stays denied. This is off in PromptCompute until its
`SINGLE_USE_APPROVALS` switch is on. While it is off, "once" is kept by a file under
`~/.policyascode/held` on the machine that filed the request, which the hook protects from the
agent. This has been tested against a stand-in for the API, not against PromptCompute itself or
in a live Droid.

## Which tool calls it maps

Factory documents the tool names, and the input of only a few tools. Where it does not, the
hook reads more than one field, and denies when it finds none.

| Droid tool | POLICY.md action |
|---|---|
| `Execute` | `shell.command.run`, `code.branch.push`, and `file.write` or `file.read` for files the command names. The line is read as POSIX, as PowerShell and as `cmd.exe` |
| `Create`, `Edit` | `file.write` for `file_path` |
| `ApplyPatch` | `file.write` for each file the patch adds, changes, deletes or moves |
| `Read` | `file.read` |
| `LS`, `Grep`, `Glob` | `file.read` for the folders and file filters named |
| `FetchUrl` | `web.fetch` |
| `WebSearch` | `web.search` |
| `<server>__<tool>` or `<server>___<tool>` | `mcp.<server>.<tool>` |
| `Task`, `TaskOutput`, `TaskStop`, `TodoWrite`, `AskUser`, `ExitSpecMode`, `Skill`, `ToolSearch`, `Script`, `WaitForScript`, `ReadTask`, `ListTasks` | None. They pass |

Factory documents `<server>___<tool>`; Droid 1.44.1 sends `<server>__<tool>`, seen live on
2026-12-31. The hook reads both. A name that can be read more than one way is checked every way,
and the strictest rule decides.

`Script` runs a program that calls tools. Factory documents that each of those calls reaches
`PreToolUse`. It does not say what else the program can do, so that is untested. `Task` starts
a subagent in its own session on the same machine; in the live test above, a Task subagent was
refused too.

### Unknown tools

Any other tool, such as `GenerateDroid`, `SpawnAgent` or an automation tool, is denied. To
allow one, name it in a rule. The action is `droid.tool.` and the tool's name in lower case:

```rules
- id: allow-automations-list
  match:
    action: droid.tool.listautomations
  effect: auto_approve
```

Only an `auto_approve` rule whose action starts with `droid.tool.` opens a tool. A catch-all
rule and the policy's `default` do not.

## Built-in protections

The hook denies an agent's write, delete or move of:

- any `POLICY.md` in the repo;
- `.factory/settings.json`, `.factory/settings.local.json`, `.factory/hooks.json` and anything
  in `.factory/hooks/`, in any folder of the repo and in your home folder, because they run
  hooks or turn them off;
- the other tools' hook settings, and the code of the hook itself;
- a file named `npx`, `npm`, `node` or `policyascode` with a Windows program ending inside
  the repo, and `node_modules/.bin/policyascode`, because `cmd.exe` would run it in place of
  the real one.

As for the other hooks, a shell is too expressive to read completely.

## Permission rules

Droid matches a permission rule by an exact prefix of a command's words, `deny` becomes
`block` and `require_approval` becomes `ask`. `build` writes a rule only when a prefix says no
more than your rule does: a condition made of `args.command.startsWith` tests, or a force push
condition. It lists every other deny and approval rule under its notes, and also leaves out a
rule whose prefix would hold a command an earlier rule allows. The examples each rule carries
come from your `tests` blocks and from the prefix.

The rules are narrower than the hook. `git -C repo push --force origin main` has another word
order and matches no prefix; the hook reads it. In the live interactive test a held `ask`
rule did not make Droid prompt first: the hook denied `rm -rf` outright. Permission rules
need to be available to your Factory organization and your Droid version.

`droid rules check --file` has not been run on the generated files yet.

## What can switch this off

- `hooksDisabled: true` in a project or user settings file turns project hooks off. The hook
  refuses an agent's edit, and `build` warns when a file holds it. A person can still set it.
  Only an organization's managed hooks resist that.
- An administrator can put the hook in Factory's org settings, which a member cannot turn off:
  `policyascode build --managed` writes the file (see [managed devices](managed-devices.md#factory-droid)).
- `droid exec` runs project hooks without asking for folder trust. The interactive `droid`
  runs none until you trust the folder.
- A hook that takes longer than 60 seconds is blocked, because of `"onFailure": "block"`.
  `--hook-fail-open` removes that, and `build` says so.
