---
title: Onboarding with scan
description: Find the AI tools, MCP servers, repos, logins and environment variable names on a machine, get the gaps and a set of rules with tests for each risky action found, and the steps to start with the PromptReports family.
order: 8
section: Guides
---

`policyascode scan` is the first command to run on a new machine. It looks at everything an
agent could reach, tells you what is unguarded, and writes the rules that guard it.

```sh
npx policyascode scan            # read and print
npx policyascode scan --write    # also add the rules to POLICY.md
```

It is read only. Nothing is sent anywhere, and no value from a file or a variable is printed,
stored or kept in memory past the check that needed it. See [What scan reads](#what-scan-reads).

## What you get

1. **An inventory.** The AI tools installed, the MCP servers each one is configured with (and the
   names of the variables and headers each server holds), the repos on the machine, what the
   machine is signed in to, the environment variable names that belong to services scan knows,
   and the services all of that reaches: cloud, deploy, payments, databases, registries, source
   control, secret managers, messaging, CRM, identity and model providers.
2. **A list of gaps**, each with a fix. A live key in a `.env` file. A `.env` file committed to
   git, or missing from `.gitignore`. A private key in the repo. A secret written into an MCP
   config. A tool that reads POLICY.md only as advice. A machine with no managed settings, so a
   person or a repo can switch the policy hook off. Repos with no POLICY.md, or one that is not
   built into a hook.
3. **Suggested rules, each with a test**, for what it found. A baseline for every machine (no
   force push to main, no reading `.env` files or login folders, no piping a download into a
   shell, no `git reset --hard` unasked) plus rules per service: `terraform apply`,
   `kubectl delete`, `vercel deploy --prod`, `npm publish`, a Stripe refund, a database
   migration, `gh repo delete`, and the write-like tools of each sensitive MCP server.
4. **The steps to start with the PromptReports family**, marked done when scan finds the piece
   already in place: the POLICY.md, the PromptReports MCP server, a PromptCompute API key, and
   the products that fit what it found (ContextFile when repos carry agent instructions, RepoOps
   when there are GitHub repos, SalesasCode and CommitOps when a CRM or customer messaging is
   connected). Each open step says what to run.

## Write the rules

`scan --write` adds the suggested rules and their tests to `POLICY.md`, between two comment
markers, under the heading "Found on this machine". It checks the result first:

- The file with the new section must load with no errors.
- Every test in it must pass, the tests already there and the new ones. A rule of yours placed
  before the section can hide one of ours; if it does, scan names the test, writes nothing and
  exits 1.

With no `POLICY.md`, it writes one at spec 0.2 and applies the same checks. With one, it keeps
the file's spec version: a 0.1 file gets the notes as comments, since 0.1 has no `note` field.
A rule whose id is already in the file outside the markers is left as you wrote it. Run
`scan --write` again and the section is replaced, so move a rule above the marker to keep your
edit.

Each rule that asks names `role:approver`. Change it with `--approver`, or edit the file.
Then:

```sh
npx policyascode test
npx policyascode build
```

`build` writes each tool's file and the hook that enforces the rules. On a machine that other
people use, `build --managed` writes the form an administrator installs, so nobody can switch
the hook off. See [Managed devices](managed-devices.md).

`--write` also saves the inventory to `~/.policyascode/inventory.json`, which stays on the
machine. It is not written into a repo, because it names every other repo on the machine. A
`--repo-only` scan does not write it.

## Then the guided setup

This is in the next release, not in 0.9.0.

`npx policyascode` in a repository with no `POLICY.md` starts the guided setup: rules, roles, a plan
built from the sources you turn on, workers if you want them, and one page for the plan. See
[the quickstart](../quickstart.md#the-guided-setup) for the steps and the measured time, and
[setup](../cli.md#setup) for every flag. To have your coding assistant walk it in chat, run
`npx policyascode setup --prompt` and paste what it prints.

## Before you run it

`scan` reads the most sensitive places on a machine, so check you are running the real package. The
names are `policyascode` and `@policyascode/cli`, and nothing else. A name one letter off is not ours.

```sh
npm view policyascode dist.tarball repository.url
npm audit signatures
```

Each release is built in public CI with npm provenance and carries signed attestations and a software
bill of materials; [Trust](../trust.md#how-releases-are-built) has the `gh attestation verify` command. The package
has no install script and no runtime dependency. `scan` makes no network call and starts no program,
and a test fails the build if its code imports a way to do either. See the
[threat model](../scan-threat-model.md).

## Options

| Flag | Meaning |
|---|---|
| `--write` | Add the suggested rules to `POLICY.md`, after checking they pass. |
| `--json` | Print the inventory as JSON, format `policyascode-scan/v1`. With `--write`, the notes go to standard error. |
| `--roots <dirs>` | Look for repos here instead of the usual code folders. Comma separated, or repeat the flag. |
| `--depth <n>` | How many folders deep to look for repos. Default 3. |
| `--repo-only` | Look at this folder only: no tools, logins, MCP servers or environment of the machine. |
| `--approver <a>` | The approver on each rule that asks. Default `role:approver`. |
| `--verbose` | List every repo, MCP server and gap. |

The usual code folders are `Projects`, `code`, `dev`, `src`, `repos`, `work`, `GitHub` and a few
more under your home folder, `C:\Projects` and its kin on Windows, and the folder you ran it in
and its parent. A linked worktree is counted with its main repo, not on its own.

## What scan reads

| It looks at | For |
|---|---|
| Config folders under your home folder, and programs on `PATH` | Which AI tools and which service tools (`aws`, `gh`, `kubectl`, `vercel`, `stripe`, and others) are there. Presence only. |
| MCP config files: `~/.claude.json`, `.mcp.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`, `~/.gemini/settings.json`, VS Code and Claude Desktop | Each server's name, its host or its program and package, and the names (never the values) of the environment variables and headers it holds. Whether a value is a secret written in place of a variable reference. |
| Login files such as `~/.config/gh/hosts.yml`, `~/.aws/credentials`, `~/.kube/config`, `~/.docker/config.json`, `~/.npmrc`, `~/.ssh/config`, `~/.netrc` | Names only: GitHub hosts, AWS profile names, Kubernetes context names, registry hosts, SSH host names. Never a token or a key. |
| The environment of the shell that ran scan | The names of variables that belong to known services, and for a key whose first characters say so (`sk_live_`, `pc_test_`), the word live or test. Other names that look like secrets are counted, not listed. |
| Each repo: agent files, `.claude/settings.json`, `package.json` and other stack files, deploy and infrastructure files, `.github/workflows`, `.gitignore`, the git index, `.git/config` | What the repo touches, whether its `.env` files are ignored or committed, whether a tracked `.pem` or `.key` file is a private key (first lines only), and the remote as `host/owner/repo` with any login removed. |
| `.env` files in a repo and a few folders below it | Variable names, and whether a value starts with a live-key prefix. The value is read in memory for that one check and dropped. |

It never runs a program in a repo, never runs git, and does not descend into a linked folder.
The only files it writes are the ones `--write` names.

## What scan cannot see

- A rule matches the start of a shell command. The hook looks through `cd x && ...`, `sudo`, `env`,
  a variable prefix, `npx`, a program called by its path (`/usr/local/bin/terraform apply`), a
  quoted Windows path, and, for the CLIs scan writes rules for, options before the subcommand
  (`kubectl -n prod delete`, `terraform -chdir=infra apply`). It does not see a binary that was
  copied or linked under another name, or a script kept in a file. A shell is too expressive to read
  completely; see [Trust](../trust.md#enforced-and-advice).
- MCP tool names are matched by their first word (`create`, `delete`, `send`, `merge`). Check each
  against the server's real tool list; the rule is a starting point.
- Scan sees a login, not what the login may do. A GitHub login could be read only or an admin.
  It cannot see branch protection, cloud role scopes or a database role. PromptCompute checks
  those once your policy is pushed.
- It finds credentials where tools usually keep them. A key kept somewhere else, in a password
  manager or a note, is invisible to it, and an agent that cannot read it cannot use it either.

## Start with the family

The last section of the output is the checklist. In order:

1. **POLICY.md.** `scan --write`, `test`, `build`.
2. **PromptReports.** One account, one MCP server for your agents. Sign up at
   [promptcompute.ai/signup?from=policyascode](https://promptcompute.ai/signup?from=policyascode),
   then connect Claude Code with
   `claude mcp add --transport http promptreports https://mcp.promptreports.ai/mcp`. Other agents
   take the same URL in their MCP settings.
3. **PromptCompute.** Create an API key with the `approvals:read` scope and set
   `PROMPTCOMPUTE_API_KEY`. `policyascode init --from-org` then starts from the policy your
   organization already runs, and the `promptcompute policies push` command publishes this one.
   A named person then approves what the rules hold.
4. **The broker**, when scan finds keys in your environment or secrets in MCP configs. An agent
   should hold no long-lived key; the broker holds the credential and the gateway gives the agent
   a token for one call.
5. **ContextFile, RepoOps, SalesasCode, CommitOps**, as they apply.

The PromptReports steps need an account. The scan, the rules and the hook do not.
