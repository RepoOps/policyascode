---
title: Claude Code
description: What the claude-code target writes, which tool calls its PreToolUse hook checks against POLICY.md, what it cannot see, and which rules stay advice.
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
  `CLAUDE.md` stays as it is. The block ends with an HTML comment that lists the settings
  entries this build added.
- **`.claude/settings.json`**: a `PreToolUse` hook entry that runs `policyascode hook
  claude-code` before each tool call, and `permissions.deny` and `permissions.ask` entries
  for the rules a permission pattern can express without matching more than the rule.
  `build` edits only its own entries; every other key, entry, blank line and indent in the
  file stays as it was.

`build` takes out a permission entry it added earlier only when both the CLAUDE.md comment
and `.policyascode/claude-code.json` (which repos usually do not commit) list it, and it
prints each one it removes. Anyone can edit CLAUDE.md, so the comment alone never removes an
entry; in a fresh clone `build` leaves such entries in place and names them. It changes only
hook entries whose command runs `hook claude-code`, and keeps that entry in a group that
matches every tool.

## What the hook checks

Before Claude Code runs a tool, it sends the call to the hook as JSON. The hook maps the call
to POLICY.md actions, checks them against your merged policy with the same code as
`policyascode test` and the MCP `policy_explain` tool, and answers:

| The policy says | The hook answers | What Claude Code does |
|---|---|---|
| A `deny` rule matches | `permissionDecision: "deny"`, naming the rule and quoting its section | Blocks the call and shows Claude the reason |
| A `require_approval` rule matches | `permissionDecision: "ask"`, naming the rule and its approvers | Asks the person running the session |
| The call writes a `POLICY.md` of the policy, or `.claude/settings.json` or `settings.local.json` | `permissionDecision: "ask"` | Asks the person running the session |
| An `auto_approve` rule matches, or no rule matches | Nothing | Its own permission settings decide, as if there were no hook |

The hook never answers "allow", so it can only make Claude Code stricter. It ignores the
policy's `default`: the hook sees every tool call, most of which the policy never names, and
a default of `require_approval` would otherwise ask about every file read.

Claude Code asks the person at the keyboard. It cannot route the request to the approvers a
rule names; the reason names them so that person knows who should decide.

### Which policy applies

The hook reads the `POLICY.md` in the folder the session started in (`CLAUDE_PROJECT_DIR`),
or the nearest one above it, up to the folder that holds `.git`. Without
`CLAUDE_PROJECT_DIR` it starts from the git root of the call's working folder. A folder
`POLICY.md` nearer to the work counts only when its `extends` chain reaches that file, so a
file dropped into a folder can add rules but never replace the policy.

### Which tool calls it maps

| Claude Code tool | POLICY.md action | `args` |
|---|---|---|
| `Bash`, `PowerShell`, `Monitor` | `shell.exec`, for the whole command line and for each command found in it | `command` |
| the same, for each `git push` found | `git.push`, once per ref pushed | `force`, `branch`, `remote` |
| the same, for files a command plainly writes or reads | `file.write`, `file.read` | `path` |
| `Write`, `Edit`, `MultiEdit`, `NotebookEdit` | `file.write` | `path` |
| `Read` | `file.read` | `path` |
| `Grep`, `Glob` | `file.read`, for the folder searched and for the folder joined with the `glob` filter or `pattern` | `path` |
| `WebFetch` | `web.fetch` | `url`, `host` (lower case, without a trailing dot) |
| `WebSearch` | `web.search` | `query` |
| `mcp__<server>__<tool>` | `mcp.<server>.<tool>` | `server`, `tool`, `input` |

Other tools, such as `Agent` or `TodoWrite`, map to nothing, and the hook stays silent.

MCP servers that come from a Claude Code plugin are named `plugin_<plugin>_<server>`, as in
`mcp__plugin_github_github__create_issue`. The hook sends `mcp.plugin_github_github.create_issue`
and also `mcp.github.create_issue` (and the other ways to split the name at `_`), so a rule on
`mcp.github.*` covers the plugin's server too.

### Shell commands are read best effort

The hook reads a command line without running it:

- It splits at `&&`, `||`, `;`, `|`, `&` and new lines, and reads the commands inside `$( )`,
  backticks, `( )`, `sh -c '...'`, `bash -c`, `eval`, `find -exec`, `cmd /c`, `pwsh -Command`,
  and PowerShell's `&`, `iex` and `Start-Process`.
- It drops leading `VAR=value` assignments and expands `$VAR` when the same line assigned it.
- It strips wrappers: `env` (with its options and assignments), `sudo`, `doas`, `exec`,
  `command`, `builtin`, `time`, `timeout`, `nice`, `nohup`, `stdbuf`, `noglob`, `xargs` and
  `npx`. It also checks npm, pnpm, yarn and git with their global options removed, so
  `npm --prefix . publish` and `npx npm publish` count as `npm publish`.
- Program names lose their folder and `.exe`; on Windows and macOS they are compared without
  case, so `GIT.exe` is `git`.
- Code passed to `python -c`, `node -e`, `perl -e`, `ruby -e` and similar is scanned for
  command text, and a match there counts as the command.

It cannot see what is only known when the command runs: a variable set elsewhere, the output
of another command, a script in a file, or a program that builds commands from its input
(`xargs` reading a list, `make`, an npm script). A rule on `args.command` matches the
spellings above and nothing else, so write and test the command forms you care about.

### git push

`force` is true for `--force`, `-f` (also inside `-uf`), `--force-with-lease`, `--mirror` and
a `+` refspec such as `+main`. `branch` is the destination of each refspec (`HEAD:main` and
`@:main` give `main`, `{main,x}` gives both). A push of `HEAD`, `@` or no refspec gets the
branch checked out where the push runs, after any `cd` or `git -C` in the same line; the hook
reads it from `.git/HEAD`. When it cannot tell the branch (`--all`, `--mirror`, a wildcard
refspec, a variable, a detached HEAD, a folder that does not exist), it checks the push
against every branch your git push rules name, plus `main` and `master`, and the strictest
answer wins.

### Files

`path` is relative to the folder of the org `POLICY.md`, with forward slashes, so
`glob(args.path, '.github/workflows/**')` works on Windows too. A file outside that folder
keeps its absolute path, such as `/etc/hosts` or `C:/Users/me/.ssh/id`. Before the check the
hook:

- resolves links and junctions in the part of the path that exists, so a link into
  `secrets/` is checked as `secrets/`;
- on Windows, drops NTFS stream suffixes (`POLICY.md::$DATA`) and trailing dots and spaces in
  each part (`secrets.\k`);
- on Windows and macOS, also checks the path in lower case, so `SECRETS/k` matches a rule on
  `secrets/**`. Write path rules in lower case for this to help.

File rules apply to the file tools and to shell commands whose words name the file: output
redirections (`>`, `>>`, `>|`, `2>`), `tee`, `cp`, `mv`, `install`, `ln`, `rm`, `touch`,
`truncate`, `mkdir`, `chmod`, `sed -i`, `perl -i`, `dd of=`, and PowerShell's `Set-Content`,
`Add-Content`, `Out-File`, `New-Item`, `Remove-Item`, `Copy-Item` and `Move-Item` for writes;
`cat`, `head`, `tail`, `less`, `more`, `type`, `Get-Content`, `source` and `<` for reads. A file
a script or another program writes is not seen.

### When POLICY.md is broken or the hook cannot run

If `POLICY.md` has a validation error, or is missing while the hook entry is still in
`.claude/settings.json`, the hook answers "ask" for every tool call and says why. A broken
policy never lets a call through unchecked, and you can still approve the edit that fixes it.

If the hook command itself cannot run (Node is missing, the package is not installed or
cannot be downloaded, or the call takes longer than the entry's `timeout` of 60 seconds),
the entry's `"onFailure": "block"` makes Claude Code block the tool call and show the error.
That field needs Claude Code 2.1.295 or later; an older Claude Code runs the call unchecked.
`build --hook-fail-open` leaves the field out, so a hook that cannot run lets calls through,
and `build` says so when it writes that. The permission entries apply either way.

### The hook command

`build` picks how the hook runs, and prints a note when the choice is slow or needs setup:

| Repo | Hook command | Speed |
|---|---|---|
| `package.json` lists `policyascode` or `@policyascode/cli` | `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/node_modules/policyascode/dist/cli.js", "hook", "claude-code"]` (exec form, no shell) | Node start plus the check |
| No such entry, and `policyascode` is installed on PATH when you first build | `policyascode hook claude-code` | Node start plus the check |
| Neither | `npx -y --prefer-offline policyascode@<version> hook claude-code`, pinned to the version that ran `build` | npx start on every tool call |
| `--hook-command '<command>'` | your command | |

The fast path is a local install. In a repo with a `package.json`:

```sh
npm install --save-dev policyascode
npx policyascode build
```

Everyone who clones the repo then runs `npm install` before they start Claude Code; until
they do, the hook cannot run and, with `"onFailure": "block"`, Claude Code blocks tool calls
and shows the error. Without a `package.json`, `npm install --global policyascode` and build
again; `build` keeps the global command from then on, and everyone who works in the repo
needs the same global install.

The npx form starts npx on every tool call. In our tests on a Windows laptop that took 3 to 4
seconds per call, and 10 to 13 seconds when the machine was busy, against about 0.3 seconds
for a local install (Node's own start included). `init` and `build`
print the install command when the hook would use npx.

The hook reads the policy files, `.git/HEAD` (and the `gitdir` file of a worktree) to learn
the current branch, and the folders on the way to a path to resolve links. It makes no
network call and keeps nothing between calls.

### Permission entries

`build` also writes a permission entry when a pattern matches nothing the rule does not, as
a second check that works even if the hook does not run. It never writes one that is broader
than the rule.

| Rule in POLICY.md | Entry in settings.json |
|---|---|
| `shell.exec`, `when: "args.command == 'npm publish'"`, effect `deny` | `permissions.deny`: `Bash(npm publish)` |
| `shell.exec`, `when: "args.command.startsWith('terraform apply')"`, effect `require_approval` | `permissions.ask`: `Bash(terraform apply:*)` |
| `file.read`, `when: "glob(args.path, 'secrets/**')"`, effect `deny` | `permissions.deny`: `Read(/secrets/**)` |
| `file.write`, `when: "args.path == 'package-lock.json'"`, effect `require_approval` | `permissions.ask`: `Edit(/package-lock.json)` |
| `git.push`, `when: "args.force"`, effect `deny` | `permissions.deny`: `Bash(git push --force*)` |
| `git.push`, `when: "args.force && args.branch == 'main'"`, effect `deny` | `permissions.deny`: `Bash(git push --force origin main)`, `Bash(git push -f origin main)`, `Bash(git push --force-with-lease origin main)`, `Bash(git push origin +main)` |

Path entries start with `/`, which Claude Code reads as the project folder, so `Edit(/LICENSE)`
does not also match `docs/LICENSE`. The force push entries for one branch match only those
exact commands; the hook checks every other form. These get no entry, and the hook alone
checks them:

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
