---
title: Claude Code
description: What the claude-code target writes, how its PreToolUse hook checks every tool call against POLICY.md, and which rules stay advice.
order: 1
section: Guides
---

## What gets written

```sh
npx policyascode build --target claude-code
```

The `claude-code` target writes two files:

- **`CLAUDE.md`**: a managed block between `<!-- policyascode:begin -->` and
  `<!-- policyascode:end -->` with your policy's prose and a rules summary. Your own text in
  `CLAUDE.md` stays as it is. `CLAUDE.md` keeps saying how to work in the repo; the block
  adds what the agent may do and who approves. The block ends with an HTML comment that lists
  the settings entries policyascode added, so the next build can find and replace them, even
  in a fresh clone.
- **`.claude/settings.json`**: a `PreToolUse` hook entry that runs `policyascode hook
  claude-code` before every tool call, and `permissions.deny` and `permissions.ask` entries
  for the rules a permission pattern can express exactly. `build` edits only those entries;
  every other key, entry, blank line and indent in the file stays as it was.

## How Claude Code enforces the rules

Before Claude Code runs a tool, it sends the call to the hook as JSON. The hook maps the call
to POLICY.md actions, checks them against your merged policy with the same code as
`policyascode test` and the MCP `policy_explain` tool, and answers:

| The policy says | The hook answers | What Claude Code does |
|---|---|---|
| A `deny` rule matches | `permissionDecision: "deny"`, naming the rule and quoting its section | Blocks the call and shows Claude the reason |
| A `require_approval` rule matches | `permissionDecision: "ask"`, naming the rule and its approvers | Asks the person running the session |
| An `auto_approve` rule matches, or no rule matches | Nothing | Its own permission settings decide, as if there were no hook |

The hook never answers "allow", so it can only make Claude Code stricter. It ignores the
policy's `default`: the hook sees every tool call, most of which the policy never names, and
a default of `require_approval` would otherwise ask about every file read.

Claude Code asks the person at the keyboard. It cannot route the request to the approvers a
rule names; the reason names them so that person knows who should decide.

### Which tool calls map to which actions

| Claude Code tool | POLICY.md action | `args` |
|---|---|---|
| `Bash`, `PowerShell` | `shell.exec`, once for the whole command line and once for each command in it | `command` |
| `Bash`, `PowerShell` running `git push` | `git.push`, once per ref pushed | `force`, `branch`, `remote` |
| `Bash`, `PowerShell` with `>` or `>>` to a file | `file.write` | `path` |
| `Write`, `Edit`, `MultiEdit`, `NotebookEdit` | `file.write` | `path` |
| `Read`, `Grep`, `Glob` | `file.read` | `path` (the folder searched, for `Grep` and `Glob`) |
| `WebFetch` | `web.fetch` | `url`, `host` |
| `WebSearch` | `web.search` | `query` |
| `mcp__<server>__<tool>` | `mcp.<server>.<tool>` | `server`, `tool`, `input` |

Details:

- **Commands.** The hook splits a command line at `&&`, `||`, `;`, `|` and new lines, reads
  the commands inside `$( )`, backticks, `( )` and `sh -c '...'`, drops leading `VAR=value`
  assignments, and strips the wrappers Claude Code strips (`timeout`, `time`, `nice`,
  `nohup`, `stdbuf`, `command`, `builtin`, `noglob`, and `xargs` with no flags). So
  `cd pkg && timeout 60 npm publish` matches a rule on `args.command.startsWith('npm
  publish')`. The strictest answer across all the pieces wins.
- **Force pushes.** `force` is true for `--force`, `-f` (also inside `-uf`),
  `--force-with-lease`, `--mirror` and a `+` refspec such as `+main`. `branch` is the
  destination of each refspec (`HEAD:main` gives `main`). A push that names no refspec, or
  pushes `HEAD`, gets the branch checked out in the working folder.
- **Paths.** `path` is relative to the folder of the org `POLICY.md` (the repo root), with
  forward slashes, so `glob(args.path, '.github/workflows/**')` works on Windows too. A file
  outside that folder keeps its absolute path, such as `/etc/hosts` or `C:/Users/me/.ssh/id`.
  A file under a folder with its own `POLICY.md` is checked against that folder file and its
  `extends` chain.
- **Not seen by the hook:** rules that read `env` (the hook has no environment facts), and
  actions no tool call maps to, such as `code.deploy.prod` or `payment.refund`. Those rules
  stay advice for Claude Code; `build` lists them.

### When POLICY.md is broken or the hook cannot run

If `POLICY.md` has a validation error, or is missing while the hook entry is still in
`.claude/settings.json`, the hook answers "ask" for every tool call and says why. That way a
broken policy never lets a call through unchecked, and you can still approve the edit that
fixes it.

If the hook command itself cannot run (Node is missing, the package cannot be downloaded,
or the call takes longer than the entry's `timeout` of 60 seconds), Claude Code treats that
as a non-blocking error and runs the tool call anyway. The permission entries still apply.
To block the call instead, add `"onFailure": "block"` to the hook entry (Claude Code 2.1.295
or later). `build` keeps fields you add to its entry.

### The hook command

`build` picks how the hook runs:

- If `package.json` lists `policyascode` or `@policyascode/cli`, the hook runs that copy with
  Node, without a shell:
  `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/node_modules/policyascode/dist/cli.js", "hook", "claude-code"]`.
  This is the fast path; install the package as a dev dependency to get it.
- Otherwise it runs the published package:
  `npx -y --prefer-offline policyascode@0.2 hook claude-code`. npx starts a few times slower
  than Node, and the first call downloads the package.
- `--hook-command '<command>'` sets your own command instead.

The hook reads `POLICY.md` and the files in its `extends` chain on each call, and nothing
else: no network, no cache. Loading the CLI and checking one call took about 0.1 seconds on
top of Node's own start time in our tests. npx adds its own start time, often half a second
and several seconds on a busy machine, on every tool call.

### Permission entries

`build` also writes a permission entry when a pattern means exactly what the rule means, as a
second check that works even if the hook does not run. It never writes one that is broader
than the rule.

| Rule in POLICY.md | Entry in settings.json |
|---|---|
| `shell.exec`, `when: "args.command == 'npm publish'"`, effect `deny` | `permissions.deny`: `Bash(npm publish)` |
| `shell.exec`, `when: "args.command.startsWith('terraform apply')"`, effect `require_approval` | `permissions.ask`: `Bash(terraform apply:*)` |
| `file.read`, `when: "glob(args.path, 'secrets/**')"`, effect `deny` | `permissions.deny`: `Read(/secrets/**)` |
| `file.write`, `when: "args.path == 'package-lock.json'"`, effect `require_approval` | `permissions.ask`: `Edit(/package-lock.json)` |
| `git.push`, `when: "args.force"`, effect `deny` | `permissions.deny`: `Bash(git push --force*)` |

Path entries start with `/`, which Claude Code reads as the project folder, so `Edit(/LICENSE)`
does not also match `docs/LICENSE`. These get no entry, and the hook alone checks them:

- `git.push` rules that name a branch. Claude Code cannot see the branch, so an entry would
  block force pushes to every branch.
- Path patterns whose last part has a single `*`, such as `**/.env*`. Claude Code reads paths
  as gitignore patterns, where a pattern that matches a folder also matches everything in it.
- Any rule a pattern cannot express, such as `args.command.contains('sudo')`.

## Getting it to every machine

Commit both files:

```sh
git add POLICY.md CLAUDE.md .claude/settings.json
git commit -m "Update agent policy"
```

Claude Code reads the project's `CLAUDE.md` and `.claude/settings.json` from the repo, so
everyone who pulls gets the policy and the hook. Start Claude Code in the repo root: it reads
`.claude/settings.json` from the folder it starts in. Do not put policy entries in
`.claude/settings.local.json`; that file is for one person.

To check in CI that the committed files match `POLICY.md`, see
[GitHub Actions](github-actions.md).

## Org-wide settings

Claude Code also has settings that an administrator manages for a whole organization. For
where those live and how they rank against project settings, see Anthropic's Claude Code
documentation. policyascode does not write them. `disableAllHooks` in any settings file, or
`allowManagedHooksOnly` in managed settings, turns off the project's hook; the permission
entries still apply.
