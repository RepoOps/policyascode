# Security policy

## Reporting a problem

Report security problems privately through a GitHub security advisory:

https://github.com/RepoOps/policyascode/security/advisories/new

Please do not open a public issue or pull request for a security problem.

Include:

- the version of `policyascode` (`npm ls @policyascode/cli` shows it) and of Node.js;
- what you did, what happened, and what you expected;
- a `POLICY.md` or the smallest set of files that shows the problem, if you can share it.

We reply in the advisory, work on a fix there, and credit you in the release notes unless
you ask us not to.

## What counts

Examples of problems we want to hear about:

- The CLI makes a network call or writes a file that the docs say it does not.
- `build` changes text outside a managed block.
- The CLI evaluates a policy differently from the [spec](docs/spec.md), so an action gets a
  weaker effect than the policy gives it.
- A crafted `POLICY.md` makes the CLI run code or read files outside the repo.

A rule that a tool treats as advice is not a security problem in policyascode. The docs and
the `build` output say which rules each tool enforces.

## Supported versions

Security fixes go into the latest release.
