---
title: Managed devices
description: Push the policy hook and the deny and ask rules to every machine through device management, so a person cannot turn them off or loosen them with local settings. Claude Code, Codex and Factory Droid.
order: 8
section: Guides
---

## Why

`policyascode build` writes the hook into files in the repository: `.claude/settings.json` for
Claude Code and `.codex/hooks.json` for Codex. Anyone who can edit those files, or their own
user settings, can add a hook of their own, add an allow rule, or turn hooks off. That is fine
for a team that trusts its own machines. When the rules must hold on every machine, install
them as managed settings instead: both tools read a file only an administrator can write, or a
policy pushed by your MDM, and neither lets user or project settings override it.

## Build the managed files

Run this in the repository that holds your organization's POLICY.md:

```sh
policyascode build --managed
```

It writes these files to `.policyascode/managed/` and changes nothing else:

| File | For |
|---|---|
| `claude-code/macos-linux/managed-settings.json` | Claude Code on macOS, Linux and WSL |
| `claude-code/windows/managed-settings.json` | Claude Code on Windows |
| `claude-code/com.anthropic.claudecode.plist` | The same settings as a macOS managed preferences payload |
| `codex/requirements.toml` | Codex on every platform |
| `codex/com.openai.codex.plist` | The same requirements as a macOS managed preferences payload |

`--out <dir>` writes them somewhere else. Run it again after each change to POLICY.md, and push
the new files.

## What the files set

Claude Code's `managed-settings.json` holds:

- the PolicyasCode `PreToolUse` hook, with `"onFailure": "block"`, so a hook that cannot run
  blocks the call instead of letting it through. This needs Claude Code 2.1.295 or later; in
  older versions a hook that cannot run lets the call through. The entry also uses the exec
  form (`args`), which came in Claude Code 2.1.139: a version before that ignores `args`, runs
  `/usr/bin/env` or PowerShell with nothing to do, and so lets every call through. The hook
  runs Node by its full
  path with `NODE_OPTIONS`, `NODE_PATH`, `NODE_COMPILE_CACHE` and `OPENSSL_CONF` removed
  (see [below](#the-hook-command));
- `allowManagedHooksOnly: true`, so only managed hooks run: no user, project or plugin hook;
- `allowManagedPermissionRulesOnly: true`, so Claude Code ignores allow, ask and deny rules in
  user and project settings and on the command line. The deny and ask entries `build` makes
  from POLICY.md are in the managed file instead, so a local allow entry cannot loosen them.
  Project allow entries stop working too, so people see more prompts until you add the allow
  entries your teams need to the managed file. A repository path such as `docs/spec.md` is
  matched under the folder the session runs in;
- `permissions.disableBypassPermissionsMode: "disable"`, so no one can start a session that
  skips permission checks.

Codex's `requirements.toml` holds:

- `allow_managed_hooks_only = true`, so Codex skips user, project, session and plugin hooks;
- `[features] hooks = true`, pinned, so a person cannot turn hooks off in `config.toml`;
- the PolicyasCode `PreToolUse` hook under `[[hooks.PreToolUse]]`, with `command` for macOS
  and Linux and `command_windows` for Windows. A hook that cannot run exits 2, which Codex
  treats as a deny. Codex hooks can only deny, so a `require_approval` rule denies and names
  the approvers, as in the [Codex guide](codex.md).

The setting names are the ones Anthropic's
[managed settings](https://code.claude.com/docs/en/managed-settings) and OpenAI's
[managed configuration](https://learn.chatgpt.com/docs/enterprise/managed-configuration) pages
document. We checked them on 2026-12-11.

`allowManagedPermissionRulesOnly` also ignores the deny and ask rules people and projects wrote
themselves. If some of those must hold, add them to the managed file.

## Factory Droid

`build --managed` also writes `droid/macos-linux/settings.json` and
`droid/windows/settings.json`, in Factory's
[org managed settings shape](https://docs.factory.com/enterprise/hierarchical-settings-and-org-control),
and prints each one before it writes it. Each holds the `PreToolUse` hook with
`"onFailure": "block"`, the `permissionRules` for your shell rules and, only when you ask:

| Flag | Setting |
|---|---|
| `--droid-managed-hooks-only` | `allowManagedHooksOnly: true`: user, project and plugin hooks do not run |
| `--droid-max-autonomy <level>` | `maxAutonomyLevel` |
| `--droid-mcp-allow <host>` | `mcpPolicy` with its allowlist, repeatable. It matches host names or commands, not POLICY.md rules |

Install the file for the platform as `C:\Program Files\Factory\settings.json`,
`/Library/Application Support/Factory/settings.json` or `/etc/factory/settings.json`. Two
things to know first, both from Factory's documentation:

- While the file is there, it is the only source of org settings on that machine. Droid asks
  the Factory console for none, so add the console settings you use to the file.
- A file that does not load is not replaced by the console's, so Droid has no org policy then.
  Try one machine and look at `/hooks` before the rest.

A member's `hooksDisabled: true` does not stop an org hook. The files have not been installed
on a machine or checked in Enterprise Controls by us yet. The permission rules of the same
build pass `droid rules check --file` (Droid 1.44.1), and the Windows hook command was run
under `cmd.exe`, where it denied a force push and passed `git status`.

## Merge with what you have

If a machine already has a `managed-settings.json` or a `requirements.toml`, do not replace it.
For Claude Code, put ours in its own file in the `managed-settings.d/` folder next to
`managed-settings.json`; Claude Code merges them, and lists such as `permissions.deny` combine.
Claude Code uses only the highest ranked source by default (the admin console, then MDM, then
files), so if you use more than one, either put the settings in the top one or set
`managedSourcesBehavior` to `"merge"` there. For Codex, copy the keys and the
`[[hooks.PreToolUse]]` block into your `requirements.toml`.

## Install PolicyasCode on each machine

Do this before the files arrive. A managed hook that cannot find Node or PolicyasCode blocks
every tool call. Try the whole setup on one machine first.

The managed hook runs the copy of PolicyasCode in an install folder, not npx and not the
repository's `node_modules`, because a person can change those. Both vendors ask for hook code
in a folder only an administrator can write, parent folders included. Each machine needs Node
in such a folder too, at the path the files name (see [below](#the-hook-command)).

```sh
# macOS and Linux
sudo npm install --prefix /opt/policyascode policyascode
```

```powershell
# Windows, in an administrator shell
npm install --prefix "C:\Program Files\policyascode" policyascode
```

To use other folders, build with `--managed-dir <dir>` and `--managed-dir-windows <dir>`. Pin
the version and update it with the files.

## The hook command

A repository's `.claude/settings.json` can set environment variables for every hook through
its `env` block, `PATH` included. So the managed hook looks nothing up on `PATH`, and it
removes the variables that make Node run code before the hook's own:

- `NODE_OPTIONS` with `--require` or `--import` loads a module of the repository's choosing,
  which could make the hook allow anything. Node 20 to 22 have no flag that ignores it.
- `NODE_PATH` adds folders `require()` searches, and `NODE_COMPILE_CACHE` names a folder of
  compiled code Node 22 reads back.
- `OPENSSL_CONF` names a file Node reads at startup, which can load native code.

Claude Code runs the hook in exec form, with `command` and `args` and no shell. Claude Code
looks a `command` up on `PATH` only when it is a bare name, so every program here has its full
path. On macOS and Linux:

```json
{ "command": "/usr/bin/env", "args": ["-u", "NODE_OPTIONS", "-u", "NODE_PATH", "-u", "NODE_COMPILE_CACHE", "-u", "OPENSSL_CONF", "/usr/local/bin/node", "/opt/policyascode/node_modules/policyascode/dist/cli.js", "hook", "claude-code", "--managed"] }
```

On Windows, Windows PowerShell clears the variables, calls Node by its path with `&`, and
exits 0 only when Node ran and exited 0. Anything else exits 2, a block in any Claude Code
version, including a Node that is missing, cannot start, or is not a program: there PowerShell
runs nothing and `$LASTEXITCODE` stays empty, which a plain `exit $LASTEXITCODE` would turn
into 0, an answer of no decision:

```json
{ "command": "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "args": ["-NoProfile", "-NonInteractive", "-Command", "$env:NODE_OPTIONS=$null; $env:NODE_PATH=$null; $env:NODE_COMPILE_CACHE=$null; $env:OPENSSL_CONF=$null; & 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Program Files\\policyascode\\node_modules\\policyascode\\dist\\cli.js' hook claude-code --managed; if ($LASTEXITCODE -eq 0) { exit 0 } else { exit 2 }"] }
```

With `--report-refusals`, the Windows `Stop` and `SessionEnd` entries run the same script but end
with `exit 1` instead of `exit 2`. On `Stop`, exit 2 keeps Claude working, and
`"onFailure"` does nothing there, so a Node that cannot run would make every turn go on. On
macOS and Linux nothing in the command exits 2: `env` exits 127 when it cannot find Node.

Codex takes one command string and runs it in a shell it picks, so `requirements.toml` has
the same programs by full path in shell form, with `|| exit 2` on macOS and Linux and
the same ending as above on Windows.

Node's path defaults to `/usr/local/bin/node`, where the nodejs.org installer and tarball put
it, and `C:\Program Files\nodejs\node.exe`, where the nodejs.org Windows installer puts it.
Linux packages often use `/usr/bin/node`. Check with `command -v node` or `where.exe node` on a
managed machine, and build with `--managed-node <path>` and `--managed-node-windows <path>` if
it is elsewhere. Pick a Node in a folder only an administrator can write: a Homebrew Node under
`/opt/homebrew` or a version manager's Node under the home folder can be changed by the person.
`build` refuses a path that is not absolute. With a wrong path the hook cannot run, and every
call is blocked: on Windows the script exits 2, and on macOS and Linux `env` exits 127, which
`"onFailure": "block"` turns into a block (Claude Code 2.1.295 or later). The Codex commands
exit 2. Try one machine first.

If a machine needs one of the cleared variables for Node, such as an `OPENSSL_CONF` for FIPS,
add it to the command in the managed file.

What this closes and what it does not:

- Closed: a repository's `env` block can no longer pick the `node`, the `env` or, for Claude
  Code, the PowerShell the hook runs, and cannot preload code into Node through the four
  variables above. We checked both by running the commands with a fake `node` (and on macOS
  and Linux a fake `env`) first on `PATH` and a `NODE_OPTIONS` preload that answers allow.
- Not closed: Codex picks its own shell, and its docs do not say how it finds it. Variables
  that change where a refusal report goes on the network (`NODE_USE_ENV_PROXY`, `HTTPS_PROXY`,
  `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED`) stay, because a machine may need
  them; they do not change the hook's answer. Any other variable a later Node reads at startup
  is not cleared until we add it.

## Push the files

Claude Code reads the managed settings from:

| Platform | File | MDM |
|---|---|---|
| macOS | `/Library/Application Support/ClaudeCode/managed-settings.json` | The `com.anthropic.claudecode` managed preferences domain: deploy `com.anthropic.claudecode.plist` as a configuration profile payload from your MDM |
| Linux and WSL | `/etc/claude-code/managed-settings.json` | None; use your configuration management tool |
| Windows | `C:\Program Files\ClaudeCode\managed-settings.json` | The JSON as a `REG_SZ` value named `Settings` under `HKLM\SOFTWARE\Policies\ClaudeCode`, for example through Group Policy or Intune |

Claude Code no longer reads `C:\ProgramData\ClaudeCode\managed-settings.json`. Use the Windows
file from `claude-code/windows/`, whose hook runs in PowerShell. An MDM source wins over the
file when both are present.

Codex reads `requirements.toml` from:

| Platform | File | MDM |
|---|---|---|
| macOS and Linux | `/etc/codex/requirements.toml` | macOS: the `requirements_toml_base64` key in the `com.openai.codex` domain, which `com.openai.codex.plist` holds |
| Windows | `%ProgramData%\OpenAI\Codex\requirements.toml` | None documented; push the file |

Server-managed settings from the Claude admin console can carry the same keys, but Anthropic
documents them as a control on the client, not a security boundary, so prefer the file or MDM
on enrolled devices.

## What still gets through

- An administrator of the machine can edit or remove the managed files. Give people standard
  accounts on machines where the rules must hold.
- The managed hook checks each repository's own POLICY.md, nearest the session's folder. In a
  repository with no POLICY.md it makes no decision, and the managed deny and ask entries from
  your organization's policy still apply. Protect each POLICY.md with branch protection and
  code owners, so a change is a pull request a person merges.
- Cowork sessions in the Claude Desktop app run on Claude Code. With
  `allowManagedPermissionRulesOnly`, Claude Code drops the allow rules Cowork adds for its
  working folders. Cowork cannot show the prompt that would follow, so Claude's writes there are
  blocked. To restore them, add allow rules such as `Edit(~/CoworkProjects/**)` for those folders
  to the managed file. Cowork sessions in a full VM or on Anthropic's machines do not
  read the device's managed settings at all. Anthropic's
  [managed settings](https://code.claude.com/docs/en/managed-settings) page has the details.
- The hook runs with the rest of the session's environment, minus the variables in
  [The hook command](#the-hook-command). An administrator who changes the Node at the path
  the files name, or a person who can write to its folder, can stop the hook from checking
  anything.
- A hook that runs past its timeout does not block in Codex.
- The hook reads shell commands best effort, as the [Trust](../trust.md) page says. It stops
  mistakes and injected instructions, not an agent set on getting around it. Run agents in a
  sandbox for that.

## Tools with no managed hook

Cursor and GitHub Copilot have no hook that device management can require, so their rules
stay advice: the model reads them and nothing checks them. For a rule that must hold, route
their tool calls through a gateway that checks the policy, or give them credentials that can
only do low-risk things. `build --managed` prints this split, and `build` prints which rules
each tool enforces.
