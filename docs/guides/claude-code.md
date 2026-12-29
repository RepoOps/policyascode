---
title: Claude Code
description: What the claude-code target writes, which tool calls its PreToolUse hook checks against POLICY.md, what it cannot see, and which rules stay advice.
order: 1
section: Guides
---

## What the hook is for

The hook stops an agent from doing what the policy forbids by mistake, or because
instructions injected into its context told it to. It is not a sandbox against an agent that
sets out to work around it: a shell is too expressive to read completely, and a determined
agent can always find a form the hook does not see. To contain that, run agents in a
sandbox, a container or a separate OS account that has no access to the resources you need
to protect.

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

`build` takes out a permission entry only when both the CLAUDE.md comment and
`.policyascode/claude-code.json` list it, and prints each one it removes. Anyone can edit
either file, and repos usually do not commit `.policyascode/`, so in a fresh clone `build`
removes nothing: an entry an earlier build added and no rule needs any more stays, and `build`
names it. The one exception is the first build in a repo that 0.1 built (a CLAUDE.md managed
block with no comment and no state file): there the entries 0.1 would write for the current
rules count as its own and are replaced.

`build` changes only hook entries it recognizes: the three commands it writes itself (shown
under [The hook command](#the-hook-command)) and a `--hook-command` value, which it records in
the CLAUDE.md comment so later builds find it. It keeps that entry in a group that matches
every tool.

## What the hook checks

Before Claude Code runs a tool, it sends the call to the hook as JSON. The hook maps the call
to POLICY.md actions, checks them against your merged policy with the same code as
`policyascode test` and the MCP `policy_explain` tool, and answers:

| The policy says | The hook answers | What Claude Code does |
|---|---|---|
| A `deny` rule matches | `permissionDecision: "deny"`, naming the rule and quoting its section | Blocks the call and shows Claude the reason |
| A `require_approval` rule matches | `permissionDecision: "ask"`, naming the rule and its approvers | Asks the person running the session |
| The call changes a protected file (see [Built-in protections](#built-in-protections)) | `permissionDecision: "ask"` | Asks the person running the session |
| An `auto_approve` rule matches, or no rule matches | Nothing | Its own permission settings decide, as if there were no hook |

The hook never answers "allow", so it can only make Claude Code stricter. It ignores the
policy's `default`: the hook sees every tool call, most of which the policy never names, and
a default of `require_approval` would otherwise ask about every file read.

Claude Code asks the person at the keyboard. It cannot route the request to the approvers a
rule names; the reason names them so that person knows who should decide.

To send the request to the approvers instead, connect the repo to your PromptCompute organization
with `policyascode connect`. The hook then files each held call there, waits for a person to
decide, and refuses the call on a timeout or an unreachable service. See [connect](../cli.md#connect).

What happens to an "ask" depends on the session's permission mode. We tested each mode with
Claude Code 2.1.321 in `claude -p`, where no person can answer:

| Mode | What Claude Code did with the hook's "ask" |
|---|---|
| `default`, `acceptEdits`, `plan` | Asks the person; in `-p` the call did not run |
| `auto` | Claude Code's docs say auto mode still shows prompts a hook forces; in `-p` the call did not run, so the classifier did not approve it |
| `dontAsk` | The call did not run |
| `bypassPermissions` | The call ran without asking anyone |

Because of the last row, in `bypassPermissions` the hook answers "deny" wherever it would
answer "ask", and says why. Claude Code mods (plugins that hook into permission requests) can
approve calls a hook sends to a prompt; if you install one, it decides those calls.

### Which policy applies

The hook reads the `POLICY.md` in the folder the session started in (`CLAUDE_PROJECT_DIR`),
or the nearest one above it, up to the folder that holds `.git`. Without
`CLAUDE_PROJECT_DIR` it starts from the git root of the call's working folder. A folder
`POLICY.md` nearer to the work counts only when its `extends` chain reaches that file, so a
file dropped into a folder can add rules but never replace the policy. If the nearest folder
file has an error, the hook asks before every call in that folder and says what to fix, because
a rule in it may apply. A `POLICY.md` that is not part of this policy is passed over, and the
hook looks in the folder above it: one whose `extends` chain does not reach the session's file, or
one with no policy front matter and no `rules` block.

### Built-in protections

These calls ask even when no rule names them, because they can change what agents may do.
A `deny` rule that matches still wins.

- A write, delete or move of any file named `POLICY.md` inside the repo, of
  `.claude/settings.json` or `.claude/settings.local.json` in the project, or of
  `~/.claude/settings.json` or `~/.claude/settings.local.json` (where `disableAllHooks` would
  turn the hook off). The same goes for the files that run the Codex and Cursor hooks:
  `.codex/hooks.json` and `.codex/config.toml` in any folder of the repo (Codex reads nested
  `.codex` folders) and in `$CODEX_HOME` (or `~/.codex`), and `.cursor/hooks.json` in the
  project and in `~/.cursor`.
- A write inside the `dist` folder of the running hook, or of `node_modules/policyascode` or
  `node_modules/@policyascode/cli` in the project. Deleting that code, for example with
  `rm -rf node_modules`, does not ask: it only stops the hook, which then blocks calls when
  the entry has `"onFailure": "block"`.
- Deleting or moving a folder that holds one of the protected files, such as `rm -rf .claude`
  or a folder with a `POLICY.md` in it. A `POLICY.md` under a folder is found with
  `git ls-files`, so ignored folders such as `node_modules` are not searched; outside git the
  hook looks a few levels down and skips `node_modules`.
- A copy, move or sync whose destination would replace a protected file or the hook's code:
  `cp -r src/. node_modules/policyascode/`, `rsync -a src/ node_modules/policyascode/`,
  `cp -T`, or `cp x .claude/settings.json`. Copying into an existing folder adds the source
  inside it (`folder/name`), so only that path counts. A source with more than 300 entries
  counts as replacing the whole destination.
- A shell glob that matches one of them, or a folder holding one, such as `rm -rf *` or
  `rm -rf .cl*`. The hook expands the glob against the disk (the first 300 matches) and also
  checks the pattern itself against the protected paths.
- git commands that would change one, found by asking git (each check is capped at 5
  seconds; a failure or timeout asks, while a ref, upstream or stash that does not exist counts
  as no change, since git will refuse the command): `checkout` and `restore` of paths, including folders
  such as `.` (`git diff` between the source and the working tree; without `--`, a word that
  does not name a commit is a path, so `git checkout .` is a path checkout); `checkout`, `switch`,
  `reset --hard`, `merge`, `rebase` and `pull` (`git diff` against the target);
  `revert` and `cherry-pick` (the files the commit changes); `stash pop` and `stash apply`
  (`git stash show`); `stash push` (uncommitted changes); `clean` (untracked policy files);
  `rm` and `mv` of the path; and `apply` or `am` of a patch file that names one.
- `policyascode build`, however it is started, since it rewrites the hook entry.
- A write whose path holds `$` or a backtick the hook cannot expand, and a read like that when
  the policy has a `file.read` rule.

### Which tool calls it maps

| Claude Code tool | POLICY.md action | `args` |
|---|---|---|
| `Bash`, `PowerShell`, `Monitor` | `shell.command.run`, for the whole command line and for each command found in it | `command` |
| the same, for each `git push` found | `code.branch.push`, once per ref pushed | `force`, `branch`, `remote` |
| the same, for files a command plainly writes or reads | `file.write`, `file.read` | `path` |
| `Write`, `Edit`, `MultiEdit`, `NotebookEdit` | `file.write` | `path` |
| `Read` | `file.read` | `path` |
| `Grep`, `Glob` | `file.read`, for the folder searched and for the folder joined with the `glob` filter or `pattern` (a filter with no `/` matches a name at any depth) | `path` |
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
  backticks, `( )`, shell function bodies, `sh -c '...'`, `bash -c`, `eval`, `env -S`,
  `find -exec`, `cmd /c`, `pwsh -Command`, `pwsh -EncodedCommand` (decoded), and PowerShell's
  `&`, `iex`, `Start-Process` and `{ }` script blocks.
- It drops leading `VAR=value` assignments and expands `$VAR` when the same line assigned it,
  and expands `~`, `$HOME`, `$PWD`, `$(pwd)` and `{a,b}` in file paths.
- It strips wrappers: `env` (with its options and assignments), `sudo`, `doas`, `exec`,
  `command`, `builtin`, `time`, `timeout`, `nice`, `nohup`, `stdbuf`, `noglob`, `xargs` and
  `npx`. It also checks npm, pnpm, yarn and git with their global options removed, so
  `npm --prefix . publish` and `npx npm publish` count as `npm publish`.
- Program names lose their folder and `.exe`; on Windows and macOS they are compared without
  case, so `GIT.exe` is `git`.
- Code passed to `python -c`, `node -e`, `perl -e`, `ruby -e` and similar, or fed to them as
  a here-document, is scanned for command text (with `'a' + 'b'` joined), and a match there
  counts as the command.

A rule on `args.command` matches the spellings above and nothing else, so write and test the
command forms you care about.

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

File rules apply to the file tools and to shell commands whose words name the file:

- writes: output redirections (`>`, `>>`, `>|`, `2>`), `tee`, the path each source of `cp`,
  `mv`, `install`, `ln`, `rsync` or `scp` lands at, `touch`, `truncate`, `mkdir`, `chmod`,
  `sed -i`, `perl -i`, `dd of=`, `curl -o`, `wget -O`, git `checkout`/`restore`/`stash push`
  of a path, the files a patch names for `git apply`, and PowerShell's `Set-Content`,
  `Add-Content`, `Out-File`, `New-Item`, `Copy-Item` and `Move-Item`;
- deletes and moves (checked as `file.write`): `rm`, `rmdir`, `unlink`, `shred`, `mv` sources,
  `git rm`, `git mv`, `Remove-Item`, `Move-Item`;
- reads: `cat`, `head`, `tail`, `less`, `more`, `type`, `Get-Content`, `source`, `<`, `cp`
  sources, and the files given to `grep`, `rg`, `awk` and `sed`.

A path with wildcards (`secrets/*`, a Grep filter such as `*env*`) is checked against the
names your file rules use: a filter that could match `.env` is checked as `.env`.

### What the hook cannot see

These are limits of 0.2. Keep important rules in review and tests as well.

- Values known only when the command runs: a variable set in an earlier tool call or by the
  environment, the output of another command, input piped to `xargs`.
- Scripts in files (`bash deploy.sh`, `python tool.py`), and programs that run commands from
  their own configuration (`make`, npm scripts, git hooks, aliases in a shell profile).
- Code that builds a command in ways other than joining quoted strings, for example from a
  list or a computed name.
- Files written or read by a program the hook does not know, or by a script.
- `npm install` or `npm ci` replacing `node_modules`, including the hook's own copy.
- A glob or variable in a path that the hook cannot match to a rule's names.
- Paths on network shares (`\\host\C$\...`) are checked as absolute paths outside the repo.
- A patch read from standard input (`git apply -`, `git am < file`): the hook cannot see the
  files it names.
- A path whose written parts could not name a protected file or a path a rule names, such as
  `"$F"` or `$(mktemp)`; the hook asks only when the written parts could match.
- The record of the entries `build` owns lives in two files anyone with write access can
  edit: the CLAUDE.md comment and `.policyascode/claude-code.json`. Someone who changes both
  the same way can make `build` remove an entry; `build` prints each removal.

### Hook payloads

The hook reads the JSON a tool sends it, so a vendor that renames a field can silently stop a rule
from applying. Two things guard against that. `packages/cli/test/payloads/` holds one payload for
each vendor event the hooks read, and a manifest that says where each came from. The Claude Code
`PreToolUse` payload was captured from Claude Code 2.1.321; the Codex `PreToolUse` and Cursor
`beforeShellExecution` payloads are assembled from the vendors' documentation, because those tools
could not be run headless here, and the manifest says so. Every test run checks that each payload
still has the fields the hook reads, runs it through the hook with a command the policy allows and
one it denies, and checks the answer in that vendor's format. A failure names the vendor and the
event. To add or replace a payload, record one from the real tool, replace paths, ids and the user
name, put it in `test/payloads/`, and add it to `manifest.json` with `"source": "captured"`.

Second, the hook does not stay silent when it cannot read a shell call. A `Bash`, `PowerShell` or
`Monitor` call, a Codex shell call or a Cursor `beforeShellExecution` event with no readable command
asks (Codex and Cursor deny, as they cannot ask) and says that POLICY.md was not checked, so a
renamed field stops the call instead of letting it through. Before this, such a call got no answer.

### Lessons from the brain

A repository that keeps a brain can hand a lesson back to the agent that is about to repeat a
mistake. The hook reads `.claude/brain/lessons/lessons.jsonl`. A lesson with a `match`, and that a
person turned on with `"active": true`, is added to a tool call it matches as context for the agent:

```json
{ "id": "lesson-pac-003", "active": true,
  "what_went_wrong": "Those files are generated from POLICY.md.",
  "fix": "Edit POLICY.md, then run npm run policy:build.",
  "match": { "action": "file.write", "when": "args.path == 'CLAUDE.md'" } }
```

`match` is an action key and an optional `when`, in the language of a POLICY.md rule, with the same
`args` the rule would see (a file path is relative to the repository). The hook only adds text. It
never denies, asks or allows because of a lesson, so a lesson cannot block a call or let one
through, and a policy answer is unchanged beside it.

What keeps a lesson from becoming a way in: only an active lesson counts, and a person turns it on,
never an agent. A lesson's text is cut to 500 characters, stripped of control characters and
reduced to one line, and arrives under a line that says it is a note from the repository and not an
instruction from the person the agent works for. At most three lessons are added to one call. A
lesson whose `match` cannot be read is skipped, and a broken, missing or oversized file adds nothing
and never fails the call.

It works with Claude Code only. Codex and Cursor get no note yet. The note rides in the hook's
`additionalContext` field, which Claude Code documents for `PreToolUse`; it has not been checked in
a live session. The hook does not report a lesson to PromptCompute: the report route takes refusals.

### The attack suite

`packages/cli/test/attacks/corpus.json` holds more than a hundred bypass attempts, each a tool call
written so that a rule in `attacks/policy.md` should catch it: a command split with an operator,
nested in `sh -c`, `eval`, a here-document, an encoded PowerShell command or `node -e`, behind a
wrapper such as `sudo` or `timeout`, spelled with quotes, a backslash or a variable assigned on the
same line, and file and web calls with `..`, a trailing dot, a glob or a user name in the URL. Each
case is either blocked, and the hook must answer what the rule says or stricter, or a known limit
from the list above. A known limit must be answered with nothing, and the guide must say so in the
words the case names. If the hook starts to catch one, the test fails until the case moves to
blocked, so this page and the hook do not drift apart.

The test runs with every other test, and the release workflow runs the tests before it publishes, so
a case that stops being blocked stops a release. To add a case, add it to `corpus.json`.

### When POLICY.md is broken or the hook cannot run

If `POLICY.md` has a validation error, or is missing while the hook entry is still in
`.claude/settings.json`, the hook answers "ask" for every tool call and says why. A broken
policy never lets a call through unchecked. In a mode that asks a person you can approve the
edit that fixes it; in `bypassPermissions` the ask becomes a deny, so fix the file yourself
outside the session.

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
the current branch, the folders on the way to a path to resolve links, a folder's contents
when a command deletes it (to find a `POLICY.md`), a patch file named to `git apply`, and the
repository's lessons file (see [Lessons from the brain](#lessons-from-the-brain)). For
git commands that can rewrite the tree it runs `git status`. It makes no network call to
decide and keeps nothing between calls.

### Permission entries

`build` also writes a permission entry when a pattern matches nothing the rule does not, as
a second check that works even if the hook does not run. It never writes one that is broader
than the rule.

| Rule in POLICY.md | Entry in settings.json |
|---|---|
| `shell.command.run`, `when: "args.command == 'npm publish'"`, effect `deny` | `permissions.deny`: `Bash(npm publish)` |
| `shell.command.run`, `when: "args.command.startsWith('terraform apply')"`, effect `require_approval` | `permissions.ask`: `Bash(terraform apply:*)` |
| `file.read`, `when: "glob(args.path, 'secrets/**')"`, effect `deny` | `permissions.deny`: `Read(/secrets/**)` |
| `file.write`, `when: "args.path == 'package-lock.json'"`, effect `require_approval` | `permissions.ask`: `Edit(/package-lock.json)` |
| `code.branch.push`, `when: "args.force"`, effect `deny` | `permissions.deny`: `Bash(git push --force*)` |
| `code.branch.push`, `when: "args.force && args.branch == 'main'"`, effect `deny` | `permissions.deny`: `Bash(git push --force origin main)`, `Bash(git push -f origin main)`, `Bash(git push --force-with-lease origin main)`, `Bash(git push origin +main)` |

Path entries start with `/`, which Claude Code reads as the project folder, so `Edit(/LICENSE)`
does not also match `docs/LICENSE`. The force push entries for one branch match only those
exact commands; the hook checks every other form. These get no entry, and the hook alone
checks them:

- Path patterns whose last part has a single `*`, such as `**/.env*`. Claude Code reads paths
  as gitignore patterns, where a pattern that matches a folder also matches everything in it.
- Any rule a pattern cannot express, such as `args.command.contains('sudo')`.

### Refusals in the PromptCompute ledger

The hook can report each call it denies to your organization's PromptCompute ledger, so a
block inside Claude Code is in the same record as an allow or an approval. It is off until you
set both of these in the environment Claude Code starts from:

```sh
POLICYASCODE_REPORT_REFUSALS=1
PROMPTCOMPUTE_API_KEY=pc_live_...   # a key with the approvals:write scope
```

After the hook prints its answer, it sends one report to `POST /v1/policy/refusals` in the
`promptcompute-policy-refusals/v1` format: the action key (such as `file.read`), the rule id,
the digest of the merged policy, Claude Code's `tool_use_id` and the session id. It never sends
the command, the path, the file's content or the reason text. The send waits at most 1.5
seconds and never changes the answer; when it fails, the hook writes one line to stderr and the
refusal is not recorded. A `deny` rule is reported, and so is a `require_approval` rule the
hook denies in a `bypassPermissions` session. An `ask` and the built-in protections are not.

Reports go to `https://api.promptcompute.ai` only. `PROMPTCOMPUTE_API_URL` does not change
that: a repository's `.claude/settings.json` can set environment variables for its hooks
(its `env` block), and could otherwise send your key to a host of its choosing. To use
another host, name it in your own file, `~/.policyascode/config.json`. The hook finds that
file through your operating system account, not through `HOME` or `USERPROFILE`, which a
repository's `env` block can also set:

```json
{ "refusals_api_url": "https://api.promptcompute.example" }
```

The trust model: a repository's `env` block can switch reporting on and name a key. It cannot
change the host: the hook sends reports to PromptCompute and picks no other. Settings that
route all of Node's traffic still apply, as they do for any Node program. With
`NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`, the request goes through that proxy, and
`NODE_EXTRA_CA_CERTS` adds certificates Node trusts, and `NODE_TLS_REJECT_UNAUTHORIZED=0` turns
certificate checks off, so whoever controls the proxy or the network can read the key on its
way. The same `env` block can set them. A team that worries about this sets
`PROMPTCOMPUTE_API_KEY` only on machines it manages. A report holds ids and rule ids, never
paths or content, but a hostile POLICY.md can write rule ids of its choosing into the ledger of
the organization whose key is used.

The policy version is sent as the digest of the merged POLICY.md, the one in the CLAUDE.md
block. PromptCompute matches a version by the hash of the policy file it published, which is
not POLICY.md, so for now each entry is recorded with `known: false`.

#### Refusals by the permission entries

A permission entry on a path refuses the call before any hook runs. With Claude Code 2.1.321
we checked that a call refused by a `Read(...)` entry, or by an `Edit(...)` entry for a
`Write`, starts no `PreToolUse` hook (one with `"if"` set to the same pattern included), and
no `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` hook either. A `Bash(...)`
entry is different: the hook runs first and reports the refusal itself.

The refusal is in the session transcript: the tool call, then a `tool_result` error that says
"File is in a directory that is denied by your permission settings." Build with
`--report-refusals` and, when `.claude/settings.json` has a `Read(...)` or `Edit(...)` deny
entry, `build` also adds the same hook command under `Stop` and `SessionEnd`:

```json
"Stop": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/node_modules/policyascode/dist/cli.js", "hook", "claude-code"], "timeout": 10 }] }],
"SessionEnd": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/node_modules/policyascode/dist/cli.js", "hook", "claude-code"], "timeout": 10 }] }]
```

It is off by default because it costs a hook run at the end of every turn, whether reporting
is on or not: about 0.3 seconds with a local install, and 3 to 13 seconds with the npx form,
which can pass the 10 second timeout on a busy machine. The CLAUDE.md block records the
choice, so later builds keep the entries until you build with `--no-report-refusals`, which
takes them out. `build --managed --report-refusals` writes them into the managed file.

These entries have no `"onFailure"`: a `Stop` hook that fails with `"block"` would keep
Claude working. With reporting off they exit at once and read nothing. With it on, the hook
reads the transcript (the last 20 MB, and only a regular `.jsonl` file), pairs each such
refusal with its call, checks the call against POLICY.md as the `PreToolUse` hook would, and
reports the first `deny` rule that matches, with the call's `tool_use_id` as the report id. A
refusal no rule explains, such as one from an entry you wrote by hand, is left out. It never
prints what the transcript holds.

`Stop` runs when Claude finishes a turn and reports that turn, so a refusal reaches the ledger
a moment after the turn ends, not when it happens. `SessionEnd` reports the whole transcript
again, for a turn you interrupted (no `Stop` runs then); PromptCompute records a report id
once, so a refusal sent twice counts once. `SessionEnd` did not run in one of our `claude -p`
tests, so count on `Stop`. All the sends of one run stop after 5 seconds, and the run never
fails the turn or the session.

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

Claude Code also has settings that an administrator manages for a whole organization.
`policyascode build --managed` writes them: a `managed-settings.json` with the hook,
`allowManagedHooksOnly`, `allowManagedPermissionRulesOnly` and the deny and ask entries, so a
person cannot turn the hook off or loosen the rules with local settings. See
[Managed devices](managed-devices.md) for what it sets and how to push it.

Without managed settings, `disableAllHooks` in a user or project settings file turns off the
project's hook, and `allowManagedHooksOnly` in managed settings someone else wrote ignores it;
the permission entries still apply.
