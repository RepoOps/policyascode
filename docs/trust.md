---
title: Trust
description: What each command reads and sends, what is enforced and what is advice, how releases are built, licenses, and how to report a security problem.
order: 1
section: Trust
---

## What each command reads and sends

The CLI and the hook have no telemetry. Ten steps make a network call, and only when you run them or switch them on:

- `sources read` (and the setup, when it reads your sources) requests `robots.txt` and at most 50 pages of each website you turned on, with the user agent `policyascode` and no key, and follows no redirect off that host. It refuses an address on this machine or a private network. For a GitHub source or connector you turned on it asks `gh`.

- `update` makes the same two `GET` requests as `update --check`, then, before it installs anything, one `GET` of the version's npm attestation (`/-/npm/v1/attestations/policyascode@<version>`) and one `GET` of its release tag on `api.github.com`. Neither sends a key or a token. It then runs `npm install --save-dev policyascode@<version>` on this machine after a yes, and `policyascode test` and `doctor`; it changes `package.json` and the lock file only, and puts them back when a step fails. `update --bot` and `migrate` make no network call.
- `update --check` makes two `GET` requests to the npm registry (the latest version, then the package file when it is newer) and sends nothing but the package name and a user agent that names the installed version.
- `say` sends your sentence and the rule field definitions to the model provider whose key you set, never to us.
- `init --from-org` makes one `GET` to PromptCompute's `/v1/policies/export` with the API key you give it, and sends nothing else.
- `connect` makes one `GET` to PromptCompute's `/v1/me` with the API key you give it, and sends nothing else. It writes `.policyascode/connection.json` (organization id and environment name, never the key).
- `work warp send --go` sends one task's prompt, its title and its reference to the Warp factory you name, and `work warp sync` reads the runs it started. Both go only to `https://app.warp.dev` with your own `WARP_API_KEY`, and never to us. Without `--go`, `send` makes no call and prints the text.
- `work handoffs take --go` asks PromptCompute for one task a workflow of your organization handed to this machine's agent, and sends one result: the status, the assistant's last message, the pull request's address, the commit, the names of failed checks, and the tokens, cost and time of the run. Both calls go only to the PromptCompute host, with your own key and signed by your agent's key, and never carry either. It needs a yes a person typed at a terminal for this clone. Without `--go` it makes no call. The task then runs on your machine under your account: the deny rules we add match how a command is written and are not a sandbox, so use a machine and a GitHub sign-in that hold only what the task may reach.
- `mcp --connect` sends each `policy_explain` question (the action, its arguments, and the agent and workflow you name) to PromptReports' `policy_explain` with the token you give it.
- `hook claude-code`, when you set `POLICYASCODE_REPORT_REFUSALS=1` and `PROMPTCOMPUTE_API_KEY`, sends one `POST` to PromptCompute's `/v1/policy/refusals` for each call it denies, and, after `build --report-refusals`, at the end of each turn for the calls Claude Code's `Read` and `Edit` deny entries refused (read from the session transcript): the action key, the rule id, the policy digest, and Claude Code's call and session ids. Never the command, the path or the file's content. It sends only to `https://api.promptcompute.ai`, or to a host named in `~/.policyascode/config.json`.
- `hook claude-code`, in a repo with `.policyascode/connection.json` (made by `connect`), runs `promptcompute hook claude-code` for a call a `require_approval` rule holds. That program files one approval request in PromptCompute with the tool name, the rule's action key, the call's arguments (for a shell command, the command text), the session id and the repo's `owner/name`, then waits for a person to decide. The key is passed to that program only, and the host is the same fixed one. With no connection file nothing runs.

The key and the token come from an environment variable or a flag for that run. The CLI never writes them to disk, and takes them out of any error or answer before it prints one. It sends them only over https, or to this machine, and follows no redirect. Every other command, the hook without refusal reporting, and `mcp` without `--connect` keep everything on your machine.

| Command | Reads | Writes | Sends |
|---|---|---|---|
| `init` | `CLAUDE.md`, `.claude/` (with the permission entries in its settings files), `AGENTS.md`, `.cursor/`, `.github/copilot-instructions.md`. On this machine: whether AI tools' config folders exist under your home folder, the program names on `PATH`, and the VS Code extension folder names. Personal settings (`.claude/settings.local.json`, `~/.claude/settings.json`) are read for a count only, unless you pass `--include-personal`; then a command entry comes in only when it is a program, a subcommand and plain flags. Entries that match a known secret shape are left out and not printed. `--repo-only` skips the machine. | `POLICY.md`, only if none exists | Nothing |
| `init --from-org` | `PROMPTCOMPUTE_API_KEY` or `--key`, and the answer from PromptCompute. Nothing in the repo or on this machine. | `POLICY.md`, only if none exists | One `GET https://api.promptcompute.ai/v1/policies/export`, with the key as a bearer token |
| `scan` | Config folders and login files under your home folder (names inside them, never a token or key), programs on `PATH`, MCP config files, the names of environment variables in your shell and in `.env` files, and in each repo under the usual code folders its agent files, stack files, `.github/workflows`, `.gitignore`, the git index and `.git/config`. A value is read in memory for one check, whether it starts with a live-key prefix such as `sk_live_`, and is never printed, stored or sent. See [Onboarding with scan](guides/onboarding.md). | `POLICY.md` and `~/.policyascode/inventory.json`, only with `--write`, and only after the new file loads and passes its tests | Nothing |
| `build` | `POLICY.md` and its `extends` chain; the target files it updates; for `warp` and `ofs`, the owner and name in the address of the git remote `origin` | Target files (see [Compilers](compilers.md)) | Nothing |
| `build --managed` | `POLICY.md` and its `extends` chain | `.policyascode/managed/`, or `--out` | Nothing |
| `test` | `POLICY.md` and its `extends` chain | Nothing | Nothing |
| `diff` | `POLICY.md`, its `extends` chain, and the target files | Nothing | Nothing |
| `validate` | `POLICY.md` and its `extends` chain | Nothing | Nothing |
| `update --check` | Nothing in the repo or on this machine. The registry's answer and the latest package file. | Nothing | Two `GET` requests to `https://registry.npmjs.org`, with no key |
| `update` | `package.json`, the lock file, `POLICY.md` and the hook files (to prove they did not change), and the registry's and GitHub's answers. | `package.json` and the lock file (through npm), and the new version in `node_modules`. Never `POLICY.md` or a hook file. | The same two `GET` requests as `--check`, then one `GET` of the attestation on the registry and one of the release tag on `api.github.com`, with no key |
| `update --bot` | Existing Dependabot or Renovate files | `.github/dependabot.yml` or `renovate.json` | Nothing |
| `migrate` | `POLICY.md` | `POLICY.md`, only after a yes or `--yes` | Nothing |
| `doctor` | `POLICY.md`, `.claude/settings.json` | Nothing | Nothing |
| `sources` | Names of files and folders in the project, beside it and in the usual folders of your user folder, `git remote` and `git check-ignore`, and `openspec/sources.json`. It opens no other file. | `openspec/sources.json` | Nothing |
| `sources read` | Only the sources that are on | `openspec/sources.json`, when a file names a website (added off) | The page requests above, to the websites you turned on; `gh` for GitHub |
| `sources draft`, and the setup's draft step | The sources that are on and your interview answers | `.policyascode/draft/` and, for parts you keep, task files and `openspec/strategy.json` | Nothing itself. Your own assistant, which you hand the request to, sends it to its model provider; you are told before the request is written |
| `setup --assistant` | What the setup reads, plus the task and hook files, to check nothing changed outside its questions | What the setup writes, and `.policyascode/assistant.json` | What the setup sends |
| `say` | Your sentence, and `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` | `POLICY.md`, only with `--write` | The sentence and the rule field definitions, to the provider whose key you set |
| `hook claude-code`, `hook codex`, `hook cursor` | One tool call from Claude Code, Codex or Cursor on standard input, `POLICY.md` and its `extends` chain, `.git/HEAD`, the folders on the way to a path, a folder's contents when a command deletes it, and a patch file named to `git apply`. It runs git to check commands that could change a protected file. With refusal reporting on, at the end of a turn: the last 20 MB of the session transcript and `~/.policyascode/config.json`. | Nothing | Nothing; its answer goes back to the tool. With `POLICYASCODE_REPORT_REFUSALS=1`, `hook claude-code` also sends each refusal's action key, rule id and policy digest to PromptCompute |
| `hook droid` | One tool call from Factory Droid on standard input, and the same files as the other hooks. | Nothing | Nothing; its answer goes back to the tool. It sends no refusal reports |
| `watch` | The same files as `build`, again on each save | The same files as `build` | Nothing |
| `learn` | `POLICY.md`, and the Claude Code and Codex session logs under your home folder for sessions that ran in this repository. From a command it prints and writes only what runs, such as `npm publish` or `rm -rf`. A suggested rule can also name a branch, a host, a folder or a file from the logs. | `POLICY.md`, only with `--write` | Nothing |
| `work handoffs` | The claimed task, the repository, the factory record, and the agent's id and key from the environment or the file you name | A worktree and a branch for the task, a log beside it, notes in the git folder under `policyascode/handoffs`, and your yes in `~/.policyascode/handoffs-allowed.json` | With `take --go` only: one claim and one result, to the PromptCompute host |
| `mcp` | `POLICY.md` and its `extends` chain | Nothing | Answers only to the MCP client that started it, over standard input and output |
| `mcp --connect` | The same, and `PROMPTREPORTS_TOKEN` or `--key` | Nothing | Each `policy_explain` question (action, arguments, agent, workflow) to `https://mcp.promptreports.ai/mcp`, with the token as a bearer token. The answers go back to the MCP client. |

`npx policyascode` downloads the package from the npm registry the first time you run it.
That is npm's network call, not ours. Install the package as a dev dependency if you want
to pin the version.

## policy.config files run as code

A `policy.config.ts` (or `.mts`, `.js`, `.mjs`) is JavaScript or TypeScript, and loading it
runs it with your permissions, or with your CI job's: it can read files, write files and
start programs. `build`, `test`, `diff`, `validate`, `watch`, `learn` and `say` load it only
when `--file` names it, or when the folder has no `POLICY.md` and you passed no `--file`. A
`POLICY.md`, including one `build` generated from a config, is read as Markdown and the config
is not run. `--no-config` never loads a config. The hook and `mcp` never load one. In CI,
pass `--file POLICY.md` to each command so a pull request that adds a config cannot run code
there (see [GitHub Actions](guides/github-actions.md)). Add `--no-target-packages` to `build`,
`diff` and `watch` there too: a compiler target package, `policyascode-target-<name>` in
`node_modules`, is code that runs when the policy's `applies_to` or `--target` names it. When the CLI does load a config, it
writes the compiled copy to the system temp folder and removes it after the import.

## Enforced and advice

`POLICY.md` prose is guidance. A rule is enforced only where a tool or a service checks it.

The hook stops an agent from doing what the policy forbids by mistake, or because
instructions injected into its context told it to. It is not a sandbox against an agent that
sets out to work around it: a shell is too expressive to read completely, and a determined
agent can always find a form the hook does not see. To contain that, run agents in a
sandbox, a container or a separate OS account that has no access to the resources you need
to protect.

Today:

- Claude Code runs the `PreToolUse` hook that `build` adds to `.claude/settings.json` before
  each tool call. The hook checks the calls it maps: shell commands (read best effort; it
  cannot see values only known at run time, scripts in files, or programs that build
  commands from their input), git pushes, the file tools and files a command names, web
  fetches and searches, and MCP tool calls. If the hook cannot run (Node or the package is
  missing), Claude Code blocks the call when the entry has `"onFailure": "block"`, which
  `build` writes by default, and runs it unchecked otherwise. The hook reads the policy
  files, `.git/HEAD` and the folders on the way to a path, and makes no network call unless you switch on refusal reporting. If the
  hook entry runs `npx`, npm may download the package; that is npm's network call.
- Codex runs the `PreToolUse` hook that `build` adds to `.codex/hooks.json`, for shell
  commands, `apply_patch` edits and MCP tool calls, once someone trusts the project and
  reviews the hook in Codex. It can only deny, so a `require_approval` rule denies there.
- Cursor gets every rule as text by default. With `build --cursor-hook`, Cursor also runs
  experimental hooks in `.cursor/hooks.json` for shell commands, MCP tool calls and file
  reads; they have not been run in Cursor itself yet, and edits by Cursor's file edit tool are
  not checked.
- Factory Droid runs the `PreToolUse`
  hook that `build --target droid` adds to `.factory/hooks.json`. It only denies. Tested in a live Droid on Windows on 2026-12-31. With `droid exec` (1.44.1) the permission rule and the hook both refused a force push, a Task subagent was refused too, a `require_approval` `rm -rf` was denied, and an allowed file write worked. In an interactive session the permission rule blocked a force push, the hook denied `rm -rf` with no approval prompt first, and an allowed file write worked. MCP tools and other platforms are still untested. A person can
  turn project hooks off with `hooksDisabled`. See the [Droid guide](guides/droid.md).
- Copilot gets every rule as text. They are advice there.
- `build --managed` writes the Claude Code managed settings and the Codex `requirements.toml`
  that an administrator installs or pushes through device management. With them, only managed
  hooks run, local permission rules cannot loosen the managed deny and ask entries, and hooks
  cannot be turned off from user settings. Cursor and Copilot have no such form, so their rules
  stay advice. See [Managed devices](guides/managed-devices.md).
- The `json` target and the MCP server give the full rules to any program that checks them.
- Coming: PromptReports will enforce these rules for actions routed through it, and will hold
  critical actions for a person even when a rule says `auto_approve`.

`policyascode build` prints the split for your own policy. See [Concepts](concepts.md) and
[Compilers](compilers.md).

## How releases are built

- The source is public at [github.com/RepoOps/policyascode](https://github.com/RepoOps/policyascode).
- Since 0.1.1, the public GitHub Actions workflow `.github/workflows/release.yml` builds and
  publishes the packages when a version bump merges to main. Only main publishes.
- That workflow publishes with `npm publish --provenance`, so npm shows which commit and
  workflow built each package. Check it on the package page on npmjs.com, or with
  `npm audit signatures`.
- Each GitHub release it makes carries the tarballs, a CycloneDX SBOM of the packages inside
  the bundle, and Sigstore attestations for both. Check a tarball with
  `gh attestation verify <file>.tgz --repo RepoOps/policyascode`.
- Both packages are one bundle with no runtime dependencies.
- Version 0.1.0 was published before that workflow was in place, so it has no provenance
  attestation and no GitHub release or SBOM.

## Licenses

- Code: [Apache License 2.0](../LICENSE).
- Docs, including the POLICY.md spec: [CC BY 4.0](LICENSE).

## Reporting a security problem

Report it privately through a GitHub security advisory:
[github.com/RepoOps/policyascode/security/advisories/new](https://github.com/RepoOps/policyascode/security/advisories/new).
Please do not open a public issue. [SECURITY.md](../SECURITY.md) says what to include and
what happens next.
