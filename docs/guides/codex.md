---
title: Codex
description: What the codex target writes, which tool calls its PreToolUse hook checks against POLICY.md, why it denies where Claude Code would ask, and what it cannot see.
order: 2
section: Guides
---

## What the hook is for

The hook stops an agent from doing what the policy forbids by mistake, or because
instructions injected into its context told it to. It is not a sandbox against an agent that
sets out to work around it: a shell is too expressive to read completely, and a determined
agent can always find a form the hook does not see. To contain that, run agents in a
sandbox, a container or a separate OS account that has no access to the resources you need
to protect.

OpenAI's Codex documentation says the same of its own hooks: they are "a useful guardrail,
not a complete enforcement boundary".

## What gets written

```sh
npx policyascode build --target codex
```

The `codex` target writes two files:

- **`AGENTS.md`**: a managed block between `<!-- policyascode:begin -->` and
  `<!-- policyascode:end -->` with your policy's prose and a rules summary. Text outside the
  block is never touched. Other agents that read `AGENTS.md` see the same block. The block
  ends with an HTML comment that records the hook entry this build wrote.
- **`.codex/hooks.json`**: a `PreToolUse` entry that runs `policyascode hook codex` before
  each tool call. `build` edits only its own entry; every other hook, key, blank line and
  indent in the file stays as it was. It writes the file only when a rule needs the hook.

`build` changes only entries it recognizes: the three commands it writes itself (see
[The hook command](#the-hook-command)) and a `--hook-command codex=...` value, which it
records so later builds find it. When no rule needs the hook any more, it removes its entry,
and the `hooks` key too when an earlier build created it and both the `AGENTS.md` comment and
`.policyascode/codex.json` say so.

Codex can also read hooks from `[hooks]` in `.codex/config.toml`. `build` does not write or
read that file; if you declare hooks there as well, Codex loads both and warns at startup.

## Turning it on: trust and review

Codex runs a hook from a project's `.codex/hooks.json` only when two things hold:

1. The project is trusted.
2. Someone has reviewed and trusted that exact hook in Codex with `/hooks`. Codex records the
   trust against a hash of the entry, so a changed entry (for example after `build` pins a
   new version) is skipped until someone reviews it again. Codex prints a warning at startup
   when hooks need review.

Until both hold, Codex skips the hook and nothing is checked. `build` prints this as a note
each time it writes the file. For automation that vets hook sources some other way, Codex has
`--dangerously-bypass-hook-trust`, which runs enabled hooks without the stored trust for one
run.

## What the hook checks

Before Codex runs a tool, it sends the call to the hook as JSON. The hook maps the call to
POLICY.md actions and checks them against your merged policy with the same code as the
Claude Code hook, `policyascode test` and the MCP `policy_explain` tool.

Codex hooks can deny a call but cannot ask a person: Codex's documentation says a
`PreToolUse` hook that answers "ask" fails, and the tool call then runs. So where the Claude
Code hook would ask, the Codex hook denies and says who would approve:

| The policy says | The hook answers | What Codex does |
|---|---|---|
| A `deny` rule matches | `permissionDecision: "deny"`, naming the rule and quoting its section | Blocks the call and shows the reason |
| A `require_approval` rule matches | `permissionDecision: "deny"`, saying the call needs approval, from whom, and that a Codex hook cannot ask for it | Blocks the call and shows the reason |
| The call changes a protected file (see [Built-in protections](#built-in-protections)) | `permissionDecision: "deny"` | Blocks the call |
| An `auto_approve` rule matches, or no rule matches | Nothing | Its own approval and sandbox settings decide, as if there were no hook |

The hook never answers "allow", so it can only make Codex stricter. It ignores the policy's
`default`, for the same reason as the Claude Code hook: most tool calls are ones the policy
never names.

To run a call that needs approval, the approver runs it outside the agent, or changes
`POLICY.md` (which itself needs a person, since the hook denies an agent's edit to it).

### Which policy applies

Codex sends the session's working folder but no project folder. The hook reads the
`POLICY.md` in the git root of that folder, or the nearest one above the working folder when
it is not in a git repo. A folder `POLICY.md` nearer to the work counts only when its
`extends` chain reaches that file.

### Which tool calls it maps

| Codex tool | POLICY.md action | `args` |
|---|---|---|
| `Bash` (shell commands and unified exec) | `shell.command.run`, `code.branch.push`, and `file.write` or `file.read` for files a command names, exactly as for Claude Code's `Bash` | see the [Claude Code guide](claude-code.md#which-tool-calls-it-maps) |
| `apply_patch` | `file.write` for each file the patch adds (`*** Add File:`), changes (`*** Update File:`), deletes (`*** Delete File:`) or moves (`*** Move to:`, and the source as a delete) | `path` |
| `Bash` running `apply_patch` (the patch after it, often as a here-document) | the same `file.write` checks as the `apply_patch` tool, as well as the shell checks | `path` |
| `mcp__<server>__<tool>` | `mcp.<server>.<tool>` | `server`, `tool`, `input` |

Other tools, such as `update_plan`, map to nothing. Codex's web search is a hosted tool that
runs no hook, and Codex has no fetch tool, so `web.fetch` and `web.search` rules stay advice
for Codex. Codex documents no separate file read tool, so `file.read` rules reach the shell
commands whose words name the file (see
[Shell commands are read best effort](claude-code.md#shell-commands-are-read-best-effort)).

On Windows, Codex runs shell commands with PowerShell while still calling the tool `Bash`.
The hook reads each command as both a POSIX shell line and a PowerShell line, and keeps every
action it finds in either.

### Built-in protections

The same calls as for Claude Code (see
[Built-in protections](claude-code.md#built-in-protections)), answered with a deny:

- A write, delete or move of any file named `POLICY.md` inside the repo.
- A write, delete or move of the files that run agent hooks: `.codex/hooks.json` and
  `.codex/config.toml` in any folder of the repo (Codex reads `.codex` folders from the
  project root down to the working folder, and `config.toml` can turn hooks off), the same
  files in `$CODEX_HOME` (or `~/.codex`), and, in the project, `.cursor/hooks.json`,
  `.claude/settings.json` and `.claude/settings.local.json`.
- A write inside the code of the running hook, folders that hold any of these, copies and
  syncs onto them, shell globs that match them, git commands that would change them, and
  `policyascode build`.

### When POLICY.md is broken or the hook cannot run

If `POLICY.md` has a validation error, or is missing while the hook entry is still in
`.codex/hooks.json`, the hook denies every tool call it maps (shell commands, `apply_patch`
and MCP calls) and says why. Fix the file yourself,
outside the session.

Codex has no setting that blocks a call when a hook fails. Its documentation says a
`PreToolUse` error, timeout or malformed response can let the tool run. So `build` writes
the command to exit with code 2 when the hook cannot run, and Codex treats exit code 2 as a
deny:

- `command` (macOS and Linux, run by a POSIX shell): the hook command followed by
  `|| exit 2`.
- `commandWindows` (Windows, run by PowerShell, where `||` is not available in Windows
  PowerShell 5.1): the hook command followed by `; if ($LASTEXITCODE -ne 0) { exit 2 }`.

That covers Node missing, the package missing or failing to download, and a crash. It does
not cover a timeout: if the hook takes longer than the entry's `timeout` of 60 seconds,
Codex runs the call. `build --hook-fail-open` writes the plain command with no
`commandWindows`, so a hook that cannot run lets calls through, and `build` says so.

### The hook command

| Repo | Hook command |
|---|---|
| `package.json` lists `policyascode` or `@policyascode/cli` | `node "$(git rev-parse --show-toplevel)/node_modules/policyascode/dist/cli.js" hook codex` |
| No such entry, and `policyascode` is installed on PATH when you first build | `policyascode hook codex` |
| Neither | `npx -y --prefer-offline policyascode@<version> hook codex`, pinned to the version that ran `build` |
| `--hook-command 'codex=<command>'` | your command |

Codex runs hook commands in the session's working folder, which can be a subfolder, so the
local form finds the repo root with git. `$(...)` works the same way in a POSIX shell and in
PowerShell. The npx form starts npx on every tool call, which is slow (see
[The hook command](claude-code.md#the-hook-command) in the Claude Code guide for what we
measured).

### What the hook cannot see

Everything listed under
[What the hook cannot see](claude-code.md#what-the-hook-cannot-see) for Claude Code, and:

- Commands typed into a shell that is already running. Codex's `write_stdin` sends input to
  an existing shell session and does not run `PreToolUse` again. If an agent starts an
  interactive shell (`bash`, `pwsh`), which the hook allows unless a rule names it, every
  command it then types into that shell, a force push included, goes unchecked. A
  `shell.command.run` rule that denies or asks before starting a bare interactive shell closes the
  most direct form of this.
- Tool paths that opt out of the hook. Codex's documentation says some specialized tool
  paths can, and hosted tools such as web search never run it.
- Anything until the hook has been reviewed. Codex skips a project hook in an untrusted
  project, and skips a trusted project's hook until someone reviews it with `/hooks`. Trust
  is tied to a hash of the entry, so after any build that changes the entry (a new pinned
  npx version, a new `--hook-command`) Codex skips the hook again until it is reviewed
  again. Codex prints a warning at startup when hooks need review; nothing else tells you
  the policy is not being checked (see [Turning it on](#turning-it-on-trust-and-review)).
- A call that times out the hook.

### Tested with

We ran Codex CLI 0.174.0 on Windows against a repo built with this target, with a local copy
of the CLI, in a trusted project, with `--dangerously-bypass-hook-trust` and with Codex's own
approvals and sandbox turned off so the hook was the only check:

- Asked to run `git push --force origin main`, Codex reported "Command blocked by PreToolUse
  hook: Denied by POLICY.md rule "no-force-push-main"", and the remote branch did not change.
- `npm publish --dry-run`, under a `require_approval` rule, was blocked with the deny that
  names the approver.
- An `apply_patch` that edited `POLICY.md` was blocked.
- With the package removed from `node_modules`, a plain `git status` was blocked by the
  exit 2 fallback, with Node's error as the reason.
- With the package in place, `git log` ran.

## Getting it to every machine

Commit the files:

```sh
git add POLICY.md AGENTS.md .codex/hooks.json
git commit -m "Update agent policy"
```

Each person then trusts the project and reviews the hook once in Codex with `/hooks`, and
again after a build changes the entry.

## Org-wide settings

Codex also reads hooks from a system `hooks.json` and from `requirements.toml`, which an
administrator manages, and those are trusted by policy without a review.
`policyascode build --managed` writes a `requirements.toml` with the hook, `[features] hooks =
true` pinned and `allow_managed_hooks_only = true`, so a person cannot turn the hook off. See
[Managed devices](managed-devices.md).

Without it, `[features] hooks = false` in a config file turns hooks off, and
`allow_managed_hooks_only = true` in a `requirements.toml` someone else wrote ignores project
hooks, including this one.
