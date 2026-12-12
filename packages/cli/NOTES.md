# Build notes for v0.1

Where the CLI differs from SPEC-CONTRACT.md, or decides something the contract leaves open.
Contract version followed: main at 616a653.

## Differences from the contract

- `enforces` and `advises` are functions that take the merged policy and return rule ids.
  A fixed list cannot name the rules of a policy the target has not seen yet.
- `x.size()` works as well as `size(x)`, since both are CEL. Every other function outside the
  contract list is a validation error, including `x.glob(...)` and `matches`.
- `policyascode test` runs the tests of the file it is pointed at, not the tests of its
  parents. A child can tighten a parent rule, so a parent test may no longer hold in the child.
- Exit codes are 0 and 1 only. Usage errors also exit 1.

## Choices the contract leaves open

- Evaluation: a type error inside `when` (for example `size(5)`) makes the expression false,
  so the rule does not match. `!` is true for anything that is not `true`, so `!args.force` is
  true when `force` is missing.
- Claude Code mapping: only `deny` and `require_approval` rules become `permissions.deny` and
  `permissions.ask`. An `auto_approve` rule never becomes `permissions.allow`, because Claude
  Code has no first-match order and an allow entry could loosen a later rule.
  - `shell.command.run` also maps `args.command in ['a', 'b']` and `||` chains of mapped forms, and a
    rule with no `when` maps to `Bash`.
  - `file.read` and `file.write` map `args.path == 'x'`, `glob(args.path, 'g')` and
    `args.path.startsWith('p')` (as `p**`).
  - `code.branch.push` with `args.force && args.branch == '<name>'` maps to `Bash(git push --force*)`.
    Claude Code cannot see the branch, so this blocks force pushes to every branch, which is
    stricter than the rule.
  - Any other `when` (for example one that also reads `env`) stays advice.
- `.policyascode/claude-code.json` records which permission entries the CLI added to
  `.claude/settings.json`, so the next build can remove entries whose rule is gone. Entries a
  person added are never removed. If the record is lost, old entries stay until removed by hand.
- If `.claude/settings.json` is not valid JSON, build stops with an error and leaves the file
  alone.
- Managed blocks keep the line endings of the file they are in (CRLF stays CRLF).
- `init` marks copied prose with `<!-- policyascode:imported-from CLAUDE.md -->` and pushes its
  headings down to level 3 or deeper. On build, a target skips prose copied from its own file,
  so CLAUDE.md does not get its own prose twice. The cursor target skips prose from
  `.cursor/rules/*.mdc` and `.cursorrules`.
- `build` with no `--target` uses `applies_to`, else the tools it finds, else all four tool
  targets. The `json` target is built only when named.
- The critical-action warning also fires for wildcards that cover a critical class (`code.*`,
  `*`) and for `default: { effect: auto_approve }`.
- Unknown front matter keys are warnings, so newer files still load. Unknown rule and test
  fields are errors, since a typo there changes what a rule does.
- Warnings print as `file:line:column code message (warning)` and do not change the exit code.
- On a tie across files, `approvers` lists the deepest file's approvers first, then the
  parent's.
- `.policyascode/policy.json` has the fields the docs list (`$schema`, `spec`, `policy`,
  `digest`, `files`, `rules` with `source` and `line`, `tests`, `sections` with `rule_ids`) and
  also `generated_by`, `note`, `applies_to`, `evaluation`, `default`, and per section `level`
  and `source`. Each entry of `files` is `{ path, policy }`. It validates against
  `policy.schema.json`.
- The `policy_explain` reason is the heading and prose of the matched rule's section. For a
  default or no-rule result it is one sentence saying so.
- Extra flags: `--file <path>`, `--exit-code` for diff, and `--quiet` for init and build.

## Open questions for the owner

- With no `default`, the managed block says "If no rule matches: require approval (this policy
  sets no default)." A coding agent that takes that literally may ask before every action. The
  starter POLICY.md sets no default, to match the contract. A starter default of
  `auto_approve` would read better in coding repos but would cover critical classes too.
- The npm names: `npm view policyascode` and `npm view @policyascode/cli` both returned 404 on
  2026-12-11, so neither is published. npm was not logged in here, so the CLI could not
  confirm that the `@policyascode` org exists or who owns it.

## Fixtures

`test/fixtures/examples/` is a copy of `examples/` from the build/docs branch at ed9ed05.
When the examples change, copy them again; the tests check that all of them pass and that
they hold 50 test cases.
