# RFC 0003: Onboarding from the machine, rule packs and a derived `target`

- Status: section 1 (`packs`) accepted by the owner on 2026-12-26 and built in the CLI; sections 2 and 3 are still draft
- Author: the policyascode maintainers
- Spec version it changes: 0.2, adding one optional front matter key and two derived arguments. `scan` itself (0.7.0) changes no spec.
- Pull request: the one that adds this file

## Summary

`policyascode scan` reads a machine and writes the rules that guard what it finds. It works
inside spec 0.2 as written: every suggested rule is an ordinary rule with a test. This RFC
records what the work showed the format cannot say yet, and proposes three small additions so
the next step, a POLICY.md that stays right as the machine changes, is possible:

1. `packs`: a front matter list of named, versioned rule packs, so a file says "Stripe, AWS and
   Vercel are in use here" and the CLI supplies the tested rules, instead of `scan` pasting
   dozens of rules into every file.
2. `args.program` and `args.target` on `shell.command.run`: the hook splits a command into the
   program, its subcommand and the environment it names, so a rule can match
   `terraform apply` however it is called and ask more for production than for staging.
3. A standard inventory format, `policyascode-scan/v1`, that PromptReports can read to fill in
   an account (connections, keys to move into the broker, agents to register) in one step.

## Problem

A person installs `policyascode`, runs it, and expects it to know the machine: the repos, the
variables, the services the agents can reach. Then they expect the policy to cover the risky
actions of those services, and expect to be told what is still open. Today:

- `init` reads CLAUDE.md, AGENTS.md and Claude Code permission entries. It does not read the
  MCP servers, logins, environment or repos, so it writes the same two starter rules for a
  hobby project and for a machine signed in to production AWS and live Stripe.
- Every risky action beyond a push, a file and a fetch is a shell command, matched by
  `args.command.startsWith(...)`. The hook already sees through a program's path, `sudo`, `env` and
  quoting, and options before the subcommand for the CLIs `scan` writes rules for. It cannot tell
  `kubectl delete` in staging from production.
- A rule per service, written out by `scan --write`, is correct on the day it is written and
  stale the day after: the catalog improves, a new service appears, a verb is added. The file
  holds 30 rules nobody chose.
- Nothing connects what the CLI finds locally to what PromptReports needs to start (the MCP
  server to add, the API key to create, the keys an agent should not hold).

## What scan found about a real machine

Run on the maintainer's Windows laptop, which is typical of someone who builds with agents, scan
found five agent tools, 54 MCP server entries, 37 repos and 20 services, and these gaps. The
numbers are one machine's, not a survey.

- Live keys sat in `.env` files that an agent can read in five repos, and a live PromptCompute key
  in the shell environment of every agent started from it.
- Two MCP configs held a secret in place of a variable reference.
- Managed settings were installed for Claude Code, not for Codex. Cursor, Copilot and Gemini CLI
  read POLICY.md as advice only.
- 28 of 37 repos had no POLICY.md, and 9 had one with no hook built.
- Two MCP servers, a brokerage and a deploy host, matched nothing in the catalog, so their tools,
  which place orders and deploy, were unguarded until the catalog learned them.

The first four are fixable with what exists. The last is the case for packs: a catalog that
lives in the CLI misses the next server, and a file that carries a copy of it goes stale.

## Proposal

### 1. `packs`

Accepted 2026-12-26 as written below: packs ship with the CLI, are pinned to a major version, are
expanded after the file's own rules, and load only when POLICY.md names them. The first pack is
`deploys-only-through-the-deploy-workflow@1`. The spec text is in [Rule packs](../docs/spec.md#rule-packs).
The pull request that builds it needs the maintainer's review, because it changes the spec.

````md
---
policy: acme
spec: "0.2"
packs:
  - stripe@1
  - aws@1
  - vercel@1
  - baseline@1
---
````

A pack is a versioned list of rules and tests, published with the CLI and as JSON at a stable
URL, like the critical class list. The CLI expands each pack after the file's own rules, in the
order written, so a rule of yours before a pack's rule wins, as it does today. `build` records the
pack names and the digest of each pack's content in `.policyascode/policy.json`, so the digest of
the merged policy changes when a pack does. A major version is pinned; a minor version can add a
rule that only denies or asks.

`scan --write` then writes `packs:` and no rules, and `scan` run again names the packs a new service
needs. The `note` and `risk` of each rule come from the pack and stay out of the file.

### 2. `args.program`, `args.subcommand` and `args.target`

For `shell.command.run` the hook already splits a compound command and sees through `sudo`, an
environment prefix and `npx`. It would add:

| Argument | Value for `cd infra && AWS_PROFILE=prod /usr/local/bin/terraform apply -auto-approve` |
|---|---|
| `args.program` | `terraform` (the file name, with the directory and `.exe` removed) |
| `args.subcommand` | `apply` |
| `args.target` | `prod`, from `AWS_PROFILE`, `--profile`, `--context`, `KUBECONFIG`, `--prod`, `-e` and `--env`, and `''` when the command names none |

A rule can then read `args.program == 'terraform' && args.subcommand in ['apply', 'destroy']`,
and a second rule can `deny` the same when `args.target.contains('prod')`. `target` is a string the
reader derives, so it is advice about intent, as every shell rule is. A hook that cannot derive it
sets it to the empty string.

### 3. The inventory format

`policyascode-scan/v1`, as `scan --json` prints it. Names and counts only. PromptReports reads it
to prefill an account: the connections to expect, the agents to register, the keys to move into
the broker, the repos to attach. It is uploaded only when the person runs
`policyascode scan --upload`, which is not part of this RFC. It sends data off the machine, so it needs its own RFC and a security review first: an explicit flag, a list of the exact fields shown before anything is sent, no value from any file, and a route on the hub that accepts nothing else.

## How tools read it

- The CLI expands `packs`, validates the result as it does a file without packs, and prints each
  rule's origin. `validate --for-push` expands them too, so the hub sees plain rules.
- The hub never sees `packs`. A push sends the expanded file and the pack digests as metadata.
- A tool that reads POLICY.md itself ignores `packs` with a warning, as it does any unknown key,
  and so misses those rules. The `json` target and `policy_explain` carry the expanded rules.
- `args.program`, `args.subcommand` and `args.target` come from the hook. A tool without them
  leaves them unset, which reads as null, so a rule that needs one does not match there.

## Older files

A 0.2 file with no `packs` is unchanged. A reader that does not know `packs` warns and goes on.
The new arguments are additions; a rule that does not read them behaves as before.

## Enforced or advice

Packs expand to rules, so they are enforced where their rules are: by the Claude Code and Codex
hooks, advice in Cursor and Copilot. The new arguments need the hook change; before it ships, a
pack's rules fall back to `startsWith` on `args.command`, which is what `scan` writes now.

## Other options

- **Keep pasting rules into the file.** It works today and is what 0.7.0 does. It does not keep
  up with the catalog and buries the rules a person wrote.
- **A hosted catalog fetched at build time.** A network call in `build` breaks the offline,
  no-account promise. A pack ships with the CLI and has a URL for tools that want it.
- **Detect services at hook time.** A hook that scans the machine on each call is slow and makes
  the policy depend on the machine's state, so the same POLICY.md decides differently on two
  laptops. The file should say what is in use; `scan` keeps it honest.

## Open questions

- Who may publish a pack, and does a team's own pack get a namespace (`acme/deploy@1`)?
- Does a pack's `auto_approve` rule (the readable `.env.example`) need to be marked, so a pack can
  never loosen a rule of the file's own?
- Should `args.target` also read the working directory, for a repo that is always one environment?
- Which `scan --upload` fields does PromptReports need, and which of them are already derivable
  from the MCP connection it holds?
