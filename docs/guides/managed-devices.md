---
title: Managed devices
description: Push the policy hook and the deny and ask rules to every machine through device management, so a person cannot turn them off or loosen them with local settings. Claude Code and Codex.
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

- the policyascode `PreToolUse` hook, with `"onFailure": "block"`, so a hook that cannot run
  blocks the call instead of letting it through. This needs Claude Code 2.1.295 or later; in
  older versions a hook that cannot run lets the call through. The command starts Node with
  `NODE_OPTIONS`, `NODE_PATH`, `NODE_COMPILE_CACHE` and `OPENSSL_CONF` removed (see
  [below](#the-hook-command));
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
- the policyascode `PreToolUse` hook under `[[hooks.PreToolUse]]`, with `command` for macOS
  and Linux and `command_windows` for Windows. A hook that cannot run exits 2, which Codex
  treats as a deny. Codex hooks can only deny, so a `require_approval` rule denies and names
  the approvers, as in the [Codex guide](codex.md).

The setting names are the ones Anthropic's
[managed settings](https://code.claude.com/docs/en/managed-settings) and OpenAI's
[managed configuration](https://learn.chatgpt.com/docs/enterprise/managed-configuration) pages
document. We checked them on 2026-12-11.

`allowManagedPermissionRulesOnly` also ignores the deny and ask rules people and projects wrote
themselves. If some of those must hold, add them to the managed file.

## Merge with what you have

If a machine already has a `managed-settings.json` or a `requirements.toml`, do not replace it.
For Claude Code, put ours in its own file in the `managed-settings.d/` folder next to
`managed-settings.json`; Claude Code merges them, and lists such as `permissions.deny` combine.
Claude Code uses only the highest ranked source by default (the admin console, then MDM, then
files), so if you use more than one, either put the settings in the top one or set
`managedSourcesBehavior` to `"merge"` there. For Codex, copy the keys and the
`[[hooks.PreToolUse]]` block into your `requirements.toml`.

## Install policyascode on each machine

Do this before the files arrive. A managed hook that cannot find Node or policyascode blocks
every tool call. Try the whole setup on one machine first.

The managed hook runs the copy of policyascode in an install folder, not npx and not the
repository's `node_modules`, because a person can change those. Both vendors ask for hook code
in a folder only an administrator can write, parent folders included. Each machine needs Node.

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
its `env` block. Some of them make Node run code before the hook's own: `NODE_OPTIONS` with
`--require` or `--import` loads a module of the repository's choosing, which could make the hook
allow anything, and the OpenSSL config file `OPENSSL_CONF` names can load native code. Node 20
to 22 have no flag that ignores `NODE_OPTIONS`, so the managed command removes these variables
before it starts Node:

```sh
# macOS and Linux (Claude Code; Codex adds "|| exit 2")
env -u NODE_OPTIONS -u NODE_PATH -u NODE_COMPILE_CACHE -u OPENSSL_CONF node "/opt/policyascode/node_modules/policyascode/dist/cli.js" hook claude-code --managed
```

```powershell
# Windows, in PowerShell (Codex adds "; if ($LASTEXITCODE -ne 0) { exit 2 }")
$env:NODE_OPTIONS=$null; $env:NODE_PATH=$null; $env:NODE_COMPILE_CACHE=$null; $env:OPENSSL_CONF=$null; node "C:\Program Files\policyascode\node_modules\policyascode\dist\cli.js" hook claude-code --managed
```

The Codex `requirements.toml` commands do the same. If a machine needs one of these variables
for Node, such as an `OPENSSL_CONF` for FIPS, set it in the command in the managed file.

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
- The hook starts `node` from `PATH`, with the rest of the session's environment. Someone who
  puts another `node` first on the path, by hand or through a repository's `env` block, can stop
  it from checking anything. Variables such as `NODE_USE_ENV_PROXY`, `HTTPS_PROXY` and
  `NODE_EXTRA_CA_CERTS` stay, because a machine may need them; they change where a refusal
  report goes on the network, not the hook's answer.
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
