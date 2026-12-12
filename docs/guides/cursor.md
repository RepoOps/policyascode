---
title: Cursor
description: What the cursor target writes, the experimental hooks that check shell, MCP and file read calls against POLICY.md when you build with --cursor-hook, what stays advice, and what the hooks cannot see.
order: 3
section: Guides
---

## What the hook is for

The hook stops an agent from doing what the policy forbids by mistake, or because
instructions injected into its context told it to. It is not a sandbox against an agent that
sets out to work around it: a shell is too expressive to read completely, and a determined
agent can always find a form the hook does not see. To contain that, run agents in a
sandbox, a container or a separate OS account that has no access to the resources you need
to protect.

## The hooks are experimental

**We have not run these hooks in Cursor itself** (see [Tested with](#tested-with)), so
`build` installs them only when you ask:

```sh
npx policyascode build --target cursor                 # rules only: every rule is advice
npx policyascode build --target cursor --cursor-hook   # rules, and the experimental hooks
```

Without `--cursor-hook`, every rule reaches Cursor as text and `build` lists each one as
advice for Cursor, with a line that says how to opt in. An existing `.cursor/hooks.json` is
left exactly as it is; if it holds entries an earlier build wrote, `build` says so. The rest
of this page describes what the hooks do once you opt in. Until you have seen one block a
call in your own Cursor, treat them as unverified.

## What gets written

The `cursor` target writes:

- **`.cursor/rules/policy.mdc`**, always: a project rule with `alwaysApply: true` in its
  front matter, holding your policy's prose and a summary of its rules. policyascode owns
  this whole file and rewrites it on every build; keep your own Cursor rules in other files
  in `.cursor/rules/`. With `--cursor-hook`, the block ends with an HTML comment that records
  the hook entries this build wrote.
- **`.cursor/hooks.json`**, only with `--cursor-hook`: an entry that runs
  `policyascode hook cursor`, with `"timeout": 60` and no `failClosed` (see
  [Why the hook never prints allow](#why-the-hook-never-prints-allow)), under
  `beforeShellExecution` always, `beforeReadFile` only when a `file.read` rule needs it, and
  `beforeMCPExecution` only when an MCP rule needs it. `build` adds `"version": 1` when the
  file has no version, edits only its own entries, and keeps every other hook, key, blank
  line and indent as it was. It writes the file only when a rule needs the hooks.

`build` changes only entries it recognizes: the three commands it writes itself (see
[The hook command](#the-hook-command)) and a `--hook-command cursor=...` value, which it
records so later builds find it. When no rule needs the hooks any more, it removes its
entries.

Cursor's hooks documentation lives at `cursor.com/docs/agent/hooks`, which now redirects to
`docs.grok.com/build/agents-window/hooks`. That page covers the desktop app's agent (the
Agents Window). The Terminal UI has its own hooks setup in `.grok/hooks/`, which `build`
does not write.

## What the hooks check

Cursor sends each call to the hook as JSON, with a different input for each event. The hook
maps the call to POLICY.md actions and checks them against your merged policy with the same
code as the Claude Code hook, `policyascode test` and the MCP `policy_explain` tool.

| The policy says | `beforeShellExecution`, `beforeMCPExecution` | `beforeReadFile` |
|---|---|---|
| A `deny` rule matches | `permission: "deny"`, naming the rule and quoting its section | `permission: "deny"` |
| A `require_approval` rule matches | `permission: "ask"`, naming the rule and its approvers: Cursor asks the person running the agent | `permission: "deny"`, naming the approvers: Cursor cannot ask before a file read |
| The call changes a protected file (see [Built-in protections](#built-in-protections)) | `permission: "ask"` | (a read changes nothing) |
| An `auto_approve` rule matches, or no rule matches | Nothing: Cursor's own settings decide | Nothing: Cursor's own settings decide |

The hook puts the reason in `user_message` (shown in Cursor) and, for shell and MCP calls,
in `agent_message` (sent to the agent). A `beforeReadFile` reply has no `agent_message`,
because Cursor's schema for that event has none and Cursor blocks a reply that does not fit
its schema.

Cursor asks the person at the keyboard. It cannot route the request to the approvers a rule
names; the reason names them so that person knows who should decide.

### Why the hook never prints allow

For a call the policy does not stop, the hook prints nothing and exits 0. Cursor documents no
separate "no decision" answer; it lists a hook with no output among the cases that let the
action proceed when the entry has no `failClosed`. We expect Cursor's own approval settings
then to decide the call as if no hook had run, but we have not checked that in Cursor. The
hook never prints `allow`: Cursor's documentation does not say whether a hook's allow skips an
approval Cursor would ask for on its own, and the hook must only ever make Cursor stricter.

That choice has a cost. Cursor's `"failClosed": true` blocks a call when a hook prints
nothing, so it cannot be used with a hook that prints nothing to mean "no objection". The
entries `build` writes have no `failClosed`, and a hook that cannot run lets the call through
(see [When POLICY.md is broken or the hook cannot run](#when-policymd-is-broken-or-the-hook-cannot-run)).

### Which policy applies

The hook reads the `POLICY.md` in the folder Cursor names in `CURSOR_PROJECT_DIR` (the
workspace root), or the nearest one above it, up to the folder that holds `.git`. Without
it, it starts from the first workspace root in the input. A folder `POLICY.md` nearer to the
work counts only when its `extends` chain reaches that file.

### Which calls it maps

| Cursor event | Input it reads | POLICY.md action | `args` |
|---|---|---|---|
| `beforeShellExecution` | `command`, `cwd` | `shell.command.run`, `code.branch.push`, and `file.write` or `file.read` for files a command names, exactly as for Claude Code's `Bash` | see the [Claude Code guide](claude-code.md#which-tool-calls-it-maps) |
| `beforeMCPExecution` | `mcp_server_name`, `tool_name`, `tool_input` (a JSON string) | `mcp.<server>.<tool>` | `server`, `tool`, `input` |
| `beforeReadFile` | `file_path` | `file.read` | `path` |

`mcp_server_name` is the server's key in `mcp.json`. When Cursor sends no server name or
tool name, the hook asks, since it cannot tell what the call is.

On Windows, Cursor runs hook commands and the agent's shell commands through PowerShell. The
hook reads each command as both a POSIX shell line and a PowerShell line, and keeps every
action it finds in either.

### What stays advice in Cursor

- **`file.write` rules.** Cursor documents a `preToolUse` input only for its shell tool, and
  no hook that runs before its file edit tool with the path. `afterFileEdit` runs after the
  edit. So `build` lists `file.write` rules as advice for Cursor. Shell commands that write a
  file (`echo x > f`, `rm f`, `sed -i`) are still checked through `beforeShellExecution`.
- **`web.fetch` and `web.search` rules.** Cursor documents no hook input for its web tools.
- Rules that read `env`, rules on other actions such as `code.deploy.*`, and `auto_approve`,
  as for every target.

### Built-in protections

These shell commands ask even when no rule names them, because they can change what agents
may do: the same list as for Claude Code (see
[Built-in protections](claude-code.md#built-in-protections)), covering any `POLICY.md` in the
repo, `.cursor/hooks.json` and `~/.cursor/hooks.json`, `.claude/settings.json` and
`.claude/settings.local.json` (Cursor runs Claude Code hooks too, see below), Codex's
`.codex/hooks.json` and `.codex/config.toml` in any folder, the hook's own code, and
`policyascode build`.

**Agent edits to `POLICY.md` and `.cursor/hooks.json` through Cursor's file edit tool are
not checked.** An agent in Cursor can change the policy, or take the hooks out, with that tool
and no prompt. Protect those files another way: require review of changes to them (a code
owner rule on `POLICY.md`, `.cursor/` and `.claude/`) and branch protection on the branches
that matter, so a change an agent makes still needs a person before it lands.

### Cursor also runs Claude Code hooks

Cursor loads hooks from `.claude/settings.json` too, when its setting to include third-party
configs is on (the default), and runs them for `preToolUse`. So in a repo built for Claude
Code, Cursor also runs `policyascode hook claude-code`, with or without `--cursor-hook`.

That hook recognizes Cursor's input (the `cursor_version` field, the `preToolUse` event name,
or a Cursor tool name such as `Shell` or `MCP:<tool>`) and answers in Cursor's format. It
checks the shell tool, and any other tool whose input has the fields a Claude Code tool would
send, such as a `Write` or `Read` with `file_path`. It prints nothing for MCP calls, whose
`MCP:<tool>` name does not say which server they use.

**In Cursor, the Claude Code hook turns an ask into a deny.** Cursor does not ask a person
for a `preToolUse` answer of "ask", so where Claude Code would ask, the hook denies and names
the approvers. The exception is shell commands when `.cursor/hooks.json` runs
`policyascode hook cursor` before shell commands: then the Claude Code hook prints nothing
for them and leaves them to the Cursor hook, which can ask.

### When POLICY.md is broken or the hook cannot run

If `POLICY.md` has a validation error, or is missing while the hook entries are still in
`.cursor/hooks.json`, the hook asks before every shell command and MCP call and denies every
file read, and says why. Fix the file, or approve the edit that fixes it.

**If the hook command cannot run, Cursor runs the call unchecked.** That covers Node
missing, the package not installed or failing to download, a crash, and a run longer than the
entry's `timeout` of 60 seconds. The entries have no `failClosed` (see
[Why the hook never prints allow](#why-the-hook-never-prints-allow)), and `build` prints
this as a note each time it writes the file. A reply that is not valid JSON still blocks the
call; Cursor blocks that whatever the entry says. `--hook-fail-open` changes nothing for
Cursor. Keep the hook installed and fast: a local install (see
[The hook command](#the-hook-command)) avoids most of these failures.

### The hook command

| Repo | Hook command |
|---|---|
| `package.json` lists `policyascode` or `@policyascode/cli` | `node ./node_modules/policyascode/dist/cli.js hook cursor` |
| No such entry, and `policyascode` is installed on PATH when you first build | `policyascode hook cursor` |
| Neither | `npx -y --prefer-offline policyascode@<version> hook cursor`, pinned to the version that ran `build` |
| `--hook-command 'cursor=<command>'` | your command |

Cursor runs project hooks from the project root, so the local form uses a path relative to
it. The npx form starts npx on every call, which is slow (see
[The hook command](claude-code.md#the-hook-command) in the Claude Code guide for what we
measured).

### What the hooks cannot see

Everything listed under
[What the hook cannot see](claude-code.md#what-the-hook-cannot-see) for Claude Code, and:

- Any call while the hook cannot run or times out: Cursor runs it unchecked.
- Edits by Cursor's file edit tool, including edits to `POLICY.md` and `.cursor/hooks.json`
  (unless the Claude Code hook catches a `Write` with `file_path`, see
  [Cursor also runs Claude Code hooks](#cursor-also-runs-claude-code-hooks)), and its web
  tools (see
  [What stays advice](#what-stays-advice-in-cursor)).
- Files read by Cursor's search tools: Cursor's documentation does not say whether they
  trigger `beforeReadFile`.
- Anything in a workspace Cursor does not trust: project hooks run only in a trusted
  workspace.
- Cloud agents' early read-only turns, where Cursor runs no hooks.

### Tested with

We have not run these hooks in Cursor itself. The Cursor CLI on our test machine was not
signed in, and we did not drive the desktop app. The hook is tested with the input shapes
Cursor's documentation gives for each event, through the built `policyascode` binary, and
the Codex hook, which shares the same checks, was tested end to end in Codex. Treat the
Cursor hooks as unverified in Cursor until you have seen one block a call.

## Getting it to every machine

Commit the files (`.cursor/hooks.json` only if you built with `--cursor-hook`):

```sh
git add POLICY.md .cursor/rules/policy.mdc .cursor/hooks.json
git commit -m "Update agent policy"
```

Cursor reads project rules and project hooks from the repo, so everyone who pulls gets them.
Cursor watches `hooks.json` and reloads it on save; the Hooks tab in Cursor's settings shows
the hooks it loaded.

## Org-wide settings

Cursor also reads hooks from an enterprise `hooks.json` (for example
`C:\ProgramData\Cursor\hooks.json` on Windows or `/etc/cursor/hooks.json` on Linux), from
team hooks set in its dashboard, and from `~/.cursor/hooks.json`. See Cursor's
documentation. policyascode does not write them.
