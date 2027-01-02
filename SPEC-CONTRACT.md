# Build contract for PolicyasCode v0.1

Internal note for the people and agents building v0.1. The public spec is `docs/spec.md`.
Every part (CLI, docs, site) must agree with this file. Change it only by asking the owner.

## Layout

```
packages/cli/        npm package "@policyascode/cli" (bin: policyascode)
packages/policyascode/ thin npm package "policyascode" that runs @policyascode/cli
  src/parse/         POLICY.md -> Policy
  src/schema/        policy.schema.json and validation
  src/eval/          rule matching and `when` expressions
  src/merge/         org file + folder files, tighten only
  src/targets/       one folder per compiler target
  src/commands/      init, build, test, diff
  test/
docs/                Markdown, rendered by the site and readable on GitHub
examples/            four example POLICY.md files, each passing `policyascode test`
site/                Astro static site for policyascode.com
```

## The file

POLICY.md is Markdown with optional YAML front matter.

- Front matter: `policy` (required, text), `applies_to` (optional list of target names),
  `extends` (optional path to a parent POLICY.md), `default` (optional rule without `id`/`match`,
  org file only), `spec` (optional, "0.1").
- Prose: everything outside fenced `rules` and `tests` blocks. It is guidance. The heading and
  prose of a section travel with the rules blocks in that section.
- ` ```rules ` blocks: a YAML list of rules. Rules from every block are checked in file order;
  the first match wins. If nothing matches, `default` applies; with no `default`, the result is
  `require_approval` with `rule: "(no rule)"`.
- ` ```tests ` blocks: a YAML list of `{ action, args?, env?, expect }`.

## Rule fields (PromptCompute approval YAML grammar)

| Field | Type | Notes |
|---|---|---|
| id | string | unique in the merged policy |
| match.action | string | action key; `*` matches one or more dot-separated segments at the end, e.g. `code.deploy.*` |
| match.when | string | expression over `args`, `env`; CEL subset: `== != < <= > >= && || !`, `in` (with list literals like `['a','b']`), functions `size(x)`, `x.startsWith(s)`, `x.endsWith(s)`, `x.contains(s)`, `glob(x, pattern)` (`*` within a path segment, `**` across zero or more segments, so `**/.env` matches `.env` at the root), string/number/bool literals, dotted paths. A path the action did not send is `null`, and any comparison with `null` is false. Unknown functions are a validation error. |
| effect | enum | `auto_approve`, `require_approval`, `deny` |
| approvers | list | `group:<name>` or `role:<name>`; required when effect is require_approval |
| required_approvals | int >= 1 | |
| timeout | duration | e.g. `30m`, `4h`, `1d` |
| escalate | list of `{ after: duration, to: string or list }` | |
| on_expire | enum | `reject` or `deny` |
| risk | enum | `high` or `critical` |

## Merge

Each file is evaluated on its own: within one file, rules are checked in file order and the
first match wins. Across the chain (the `extends` parent, then each folder file down to the
one being changed), the strictest result wins: `deny` > `require_approval` > `auto_approve`.
A file with no matching rule contributes nothing; if no file matches, the org file's `default`
applies, else `require_approval` with `rule: "(no rule)"`. When two files give the same effect,
report the deepest file's rule and keep both approver lists (the child's must also approve).
A child `auto_approve` rule is a validation error naming the parent file, because it could only
ever loosen.

## Critical classes

Action keys starting with `code.deploy.`, `database.migration.`, `access.`, `credentials.`,
`bank.`, `payment.`, `payout.`, `members.`, `comms.public_statement.` are critical in v0.1.
A rule that gives a critical action `auto_approve` is a validation warning in the CLI, with the
note that PromptReports will still hold it for a person.

## Targets in v0.1

| Target | Files | What it gets |
|---|---|---|
| claude-code | `CLAUDE.md` (managed block), `.claude/settings.json` (`permissions.deny` / `permissions.ask` entries for shell and file rules) | prose + rules summary in CLAUDE.md; enforceable `Bash(...)`/`Read(...)` patterns |
| codex | `AGENTS.md` (managed block) | prose + rules summary |
| cursor | `.cursor/rules/policy.mdc` | prose + rules summary, `alwaysApply: true` |
| copilot | `.github/copilot-instructions.md` (managed block) | prose + rules summary |

Added after v0.1: `droid` (Factory Droid) writes the shared `AGENTS.md` block, a `PreToolUse`
hook in `.factory/hooks.json` and `permissionRules` in `.factory/settings.json`. Its hook only
denies, and denies what it cannot read and tools it does not know. `warp` writes a hook for a Warp
factory in `.policyascode/warp/`, which always answers allow or deny. `ofs`, built only by name,
writes an Open Factory Spec definition in `.policyascode/ofs/` and `.policyascode/ofs-warp/`.

A managed block is delimited by `<!-- policyascode:begin -->` / `<!-- policyascode:end -->` and
starts with a header naming the policy, the merged-policy sha256 digest and "edit POLICY.md,
not this file". Text outside the block is never touched.

Action keys that map to tool permissions in v0.1:
- `shell.command.run` with `when: "args.command == '<cmd>'"` or `args.command.startsWith('<prefix>')`
  -> Claude Code `Bash(<cmd>)` / `Bash(<prefix>:*)`
- `file.read` / `file.write` with `args.path` glob -> `Read(<glob>)` / `Edit(<glob>)`
- `code.branch.push` with `args.force && args.branch == 'main'` -> `Bash(git push --force*)` deny
Anything else goes in the rules summary as text only, and `build` prints which rules are
advice-only for each target. Each target exports `enforces` and `advises` lists.

## Commands in v0.1

- `policyascode` / `policyascode init`: detect tools (CLAUDE.md, .claude/, AGENTS.md,
  .cursor/, .github/copilot-instructions.md) and write a starter POLICY.md that keeps their
  existing prose and adds two starter rules with tests. Never overwrite an existing POLICY.md.
- `build [--target x]`: validate, merge, write target files, print a table of enforced vs advice.
- `test`: evaluate every tests block against the merged policy; exit 1 on a miss.
- `diff`: show what each target file would change, without writing.
- `validate`: errors as `file:line:column code message`.
- No network calls. No telemetry.

Also in v0.1 (owner, 2026-12-10): a `json` target writing `.policyascode/policy.json` with `"$schema": "https://policyascode.com/schema/v0.1.json"`, and `policyascode mcp`, a local stdio MCP server with the tool `policy_explain { action, args?, env? }` returning `{ verdict, rule_id, approvers, reason, policy, digest }` and the resource `policy://current`. npm package `@policyascode/cli` with bin `policyascode`, plus a thin `policyascode` package. License Apache 2.0 (code), CC BY 4.0 (docs).

Out of v0.1 (shown as "coming" on the site): learn, say, watch, cedar, preview, Terraform.
