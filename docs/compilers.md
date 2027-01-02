---
title: Compilers
description: The targets, the files they write, which rules each one enforces, and how to publish your own target.
order: 3
section: Reference
---

A compiler, also called a target, turns the merged policy into the files one tool reads.
`policyascode build` runs them. There are seven targets for the agent rules, one,
`salesascode`, for the [gtm section](spec.md#the-gtm-section), and one, `ofs`, that starts a
factory definition.

## Targets

| Target | Files it writes | What the tool gets |
|---|---|---|
| `claude-code` | `CLAUDE.md` (managed block), `.claude/settings.json` (a `PreToolUse` hook entry, and `permissions.deny` and `permissions.ask` entries) | Prose and a rules summary in `CLAUDE.md`; a hook that checks the tool calls it maps against POLICY.md; `Bash(...)`, `Read(...)` and `Edit(...)` patterns where a pattern means exactly what the rule means |
| `codex` | `AGENTS.md` (managed block), `.codex/hooks.json` (a `PreToolUse` hook entry) | Prose and a rules summary in `AGENTS.md`; a hook that checks shell commands, `apply_patch` edits and MCP calls against POLICY.md and denies what the policy stops |
| `cursor` | `.cursor/rules/policy.mdc`; with `--cursor-hook` (experimental), also `.cursor/hooks.json` (`beforeShellExecution`, and `beforeReadFile` and `beforeMCPExecution` when a rule needs them) | Prose and a rules summary, with `alwaysApply: true`; with `--cursor-hook`, hooks that check shell commands, MCP calls and file reads against POLICY.md |
| `copilot` | `.github/copilot-instructions.md` (managed block) | Prose and a rules summary |
| `droid` | `AGENTS.md` (managed block, shared with `codex`), `.factory/hooks.json` (a `PreToolUse` hook entry), `.factory/settings.json` (`permissionRules`), `.policyascode/droid-rules.json` | Prose and a rules summary; a hook that denies what the policy stops, what it cannot read and tools it does not know; permission rules for shell prefixes. Not yet run in a live Droid session. See the [Droid guide](guides/droid.md) |
| `json` | `.policyascode/policy.json` | The policy as JSON with a `$schema` link, for agents and frameworks that check actions themselves |
| `warp` | `.policyascode/warp/hooks.json`, `.policyascode/warp/rules.md` | A hook for a Warp factory that checks shell commands, MCP calls, file reads and edits, and denies what the policy stops or what it cannot read; the lines to add to `factory.yaml`. Not yet run in Warp. See the [Warp guide](guides/warp.md) |
| `ofs` | `factory.yaml` and two workers in `.policyascode/ofs/` and `.policyascode/ofs-warp/`, and `.policyascode/warp/hooks.json` | An [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) 0.2.0 definition, and the same one in the form Warp's service takes. Built only when `--target` or `applies_to` names it. Not yet run in Warp |
| `salesascode` | `.policyascode/salesascode-rules.json` | The `gtm` section as the rule set the Sales as Code router reads before any model call, with each rule's id, version and fingerprint, described by [schema/gtm-v1.json](https://policyascode.com/schema/gtm-v1.json). None of the agent rules |

### The salesascode target

`salesascode` builds only when `--target` or `applies_to` names it, or when its file is already
in the repo, and it stops with an error when the policy has no `gtm` section. It carries no agent
rules, so it has no column in the table below and does not take the conformance checks, which are
about agent rules.

Before it writes, it reads the rule set it wrote last time. A rule whose match, action or the
lists it reads changed, and whose `version` did not rise, stops the build with a message naming
the version to set. So a router that shows "decided by `open-opportunity-to-owner` v2" on a draft
always means one exact rule.

The package exports the reference router for tools that want it: `routeItem(ruleSet, item)`
returns the deciding rule, its version and action, or that no rule decided; `routeOrModel` calls
your model only for an item no rule decided; `replayGtm(before, after, items)` lists the past
items two rule sets route differently, which is what a review of a rule change shows.

### Managed blocks

In `CLAUDE.md`, `AGENTS.md` and `.github/copilot-instructions.md`, the compiler writes only
between two markers:

```md
<!-- policyascode:begin -->
...
<!-- policyascode:end -->
```

The block starts with a header that names the policy, gives the sha256 digest of the merged
policy, and says "edit POLICY.md, not this file". Text outside the block is never touched,
so your own instructions in `AGENTS.md` or `CLAUDE.md` stay as you wrote them. The digest
lets a reviewer or a CI job check that the block matches the current `POLICY.md`.

`.cursor/rules/policy.mdc` belongs to PolicyasCode as a whole file. Keep your own Cursor
rules in other files in `.cursor/rules/`.

## Enforced and advice

A rule is enforced for a target only when the tool itself checks it before the agent acts.
Everything else reaches the tool as text in the rules summary.

For `claude-code` and `codex`, and for `cursor` when you build with `--cursor-hook`, `build`
installs hooks that run `policyascode hook <tool>` before a tool call. The Cursor hooks are
experimental: we have not run them in Cursor itself, so `build` installs them only on
request, and without the flag every rule is advice for Cursor. Each hook maps the call to POLICY.md actions and checks them
against the merged policy with the same code. Shell commands are read best effort: a hook
cannot see values only known at run time, scripts in files, or programs that build commands
from their input, and file rules reach shell commands only where the command's words name
the file. A hook stops an agent from breaking a rule by mistake or because injected
instructions told it to; it is not a sandbox against an agent that sets out to get around
it. The guides say exactly what each hook maps and cannot see:
[Claude Code](guides/claude-code.md), [Codex](guides/codex.md), [Cursor](guides/cursor.md).

The cursor column shows a build with `--cursor-hook`; without it, every cell is Advice.

| Rule | claude-code | codex | cursor | copilot | json |
|---|---|---|---|---|---|
| `deny` or `require_approval` on `shell.command.run` or `code.branch.push`, reading only the `args` the hook fills in | Enforced | Enforced | Enforced | Advice | Data |
| The same on `file.read` | Enforced | Enforced (the files a shell command names) | Enforced | Advice | Data |
| The same on `file.write` | Enforced | Enforced | Advice: Cursor's edit tool runs no hook the target can use, so agent edits to `POLICY.md` and `.cursor/hooks.json` through it are not checked. Protect those files another way, for example with code review or branch protection | Advice | Data |
| The same on `mcp.<server>.<tool>` | Enforced | Enforced | Enforced | Advice | Data |
| The same on `web.fetch` or `web.search` | Enforced | Advice (hosted tool, no hook) | Advice | Advice | Data |
| A rule that reads `env` or `context` | Advice | Advice | Advice | Advice | Data |
| A rule on any other action, such as `code.deploy.*` or `payment.refund` | Advice | Advice | Advice | Advice | Data |
| `auto_approve` | The tool's own settings decide | The tool's own settings decide | The tool's own settings decide | Advice | Data |

What a match becomes differs by tool, because the tools' hooks can say different things:

| | claude-code | codex | cursor |
|---|---|---|---|
| `deny` rule | "deny" | "deny" | "deny" |
| `require_approval` rule | "ask" | "deny", naming the approvers (a Codex hook cannot ask) | "ask" for shell and MCP calls; "deny", naming the approvers, for file reads. The Claude Code hook, which Cursor also runs from `.claude/settings.json`, turns an ask into a deny in Cursor |
| No rule, or `auto_approve` | no answer | no answer | no answer |
| Hook cannot run | blocks (`"onFailure": "block"`) | blocks when the command fails (`\|\| exit 2`); runs the call on a timeout | runs the call unchecked (no `failClosed`, which would block every call the hook has no answer for) |

For `claude-code`, where a permission pattern means exactly what a rule means, `build` also
writes it to `permissions.deny` or `permissions.ask` as a second check, and never a pattern
broader than the rule.

`hook claude-code` can report each call it denies to the PromptCompute ledger with the rule id
and the policy digest (off until `POLICYASCODE_REPORT_REFUSALS=1` and `PROMPTCOMPUTE_API_KEY`
are set). A `Read(...)` or `Edit(...)` permission entry refuses a call before any Claude Code
hook runs, so a `PreToolUse` entry scoped with `"if"` to the same pattern would never run.
Instead, with `--report-refusals` and such an entry in the settings, `build` adds the hook
command under `Stop` and `SessionEnd`, and it reports those refusals from the session transcript at the end of each
turn. Codex runs no hook for
its own file reads, so there is nothing to scope there either; the Codex hook sees only the
files a shell command names. See
[Refusals in the PromptCompute ledger](guides/claude-code.md#refusals-in-the-promptcompute-ledger).

"Data" means the `json` target writes the rule in full. Whether it is enforced depends on
the program that reads the file. See [For tool builders](for-tool-builders.md). A rule or
test written with an old action key (`git.push`, `shell.exec`) is written with its new key,
and `action_aliases` maps each old key to its new one for wildcard patterns such as `git.*`.

`build` prints this split for your own policy, rule by rule. It asks each target's
`enforces` and `advises` functions.

## The target interface

A target is a JavaScript module that exports an object with five members. This is the
interface in `packages/cli/src/targets/common.ts`:

```ts
interface Target {
  /** Short name used in applies_to and --target, such as "claude-code". */
  name: string;
  /** True when the repo already uses this tool. */
  detect(ctx: TargetContext): boolean;
  /** The full new contents of every file this target writes. */
  compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[];
  /** Ids of rules this target turns into settings the tool itself enforces. */
  enforces(policy: MergedPolicy): string[];
  /** Ids of rules this target can only pass on as text for the agent to follow. */
  advises(policy: MergedPolicy): string[];
}
```

`TargetContext` gives the repo folder and lets a target read files in it. The exact types of
`MergedPolicy`, `TargetContext` and `OutputFile` live in `packages/cli/src/targets/` and may
change before 1.0; read the built-in targets there before you write your own.

A target should write a managed block when the file is shared with people, and must never
change text outside it. Every rule it does not turn into a tool setting belongs in
`advises`, so `build` can tell the truth about it.

## Publishing a target

A target can ship as its own npm package. Name it `policyascode-target-<name>` (a scope is
fine: `@acme/policyascode-target-<name>`), export the target as the default export or as
`target`, and give it the name `<name>`. The CLI looks for such packages in the project's
`node_modules`. Loading a package runs its code, so the CLI loads only the packages a person
named: `build`, `diff` and `watch` load a package when `--target` or `applies_to` names it,
and `conformance` when `--target` names it. A package nobody named is never loaded, and a
package target is never picked by detection alone.

```js
// policyascode-target-acme/index.mjs
export default {
  name: 'acme',
  detect: () => false,
  compile: (policy) => [{ path: '.acme/policy.txt', content: `${policy.policy} ${policy.digest}\n` }],
  enforces: () => [],
  advises: (policy) => policy.rules.map((r) => r.id),
};
```

Every target, built in or from a package, must pass the shared conformance checks:

```sh
policyascode conformance                     # built-in targets; lists target packages
policyascode conformance --target acme
policyascode conformance --module ./src/index.mjs   # a target you are still writing
```

The checks compile fixed policies in memory (one with rules in several sections, one with
prose only, one that extends another) and require that a target:

- has a lowercase name and the four functions, and `detect` answers true or false;
- writes files with relative paths, each once, and reads only paths inside the repo;
- gives the same files for the same policy, and the same files again when it builds over
  its own output;
- names the policy digest in what it writes, and mentions every rule id;
- changes its output when a rule changes;
- splits the rule ids between `enforces` and `advises`, each id in exactly one.

To run them in your own tests, import them from `@policyascode/cli`:

```js
import { runConformance } from '@policyascode/cli';
import target from './index.mjs';

const report = runConformance(target);
if (!report.pass) throw new Error(JSON.stringify(report.checks.filter((c) => !c.pass)));
```

Return from `enforces` only the rules the tool really checks. If you are not sure a tool
enforces a setting, return the rule from `advises`.
