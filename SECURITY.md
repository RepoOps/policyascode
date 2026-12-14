# Security policy

## Supported versions

Security fixes go into the latest release of `@policyascode/cli` and `policyascode` on
npm. Older versions do not get fixes; upgrade to the latest release to get one.

| Version | Supported |
|---|---|
| Latest 0.x release | Yes |
| Earlier releases | No |

## Reporting a problem

Report security problems privately through GitHub private vulnerability reporting:

<https://github.com/RepoOps/policyascode/security/advisories/new>

Only the maintainers can see the report. Please do not open a public issue, pull request or
discussion for a security problem.

Include:

- the version of `policyascode` (`npm ls @policyascode/cli` shows it) and of Node.js;
- what you did, what happened, and what you expected;
- a `POLICY.md` or the smallest set of files that shows the problem, if you can share it.

## What happens next

This project has one maintainer, so these are aims, not guarantees:

- We aim to acknowledge a report within 3 business days.
- We keep you updated in the advisory while we look into it.
- We work on the fix with you in the private advisory, then publish a release and the
  advisory together.
- We credit you in the advisory and the release notes unless you ask us not to.

## What counts

Examples of problems we want to hear about:

- The CLI makes a network call or writes a file that the docs say it does not.
- `build` changes text outside a managed block.
- The CLI evaluates a policy differently from the [spec](docs/spec.md), so an action gets a
  weaker effect than the policy gives it.
- A crafted `POLICY.md` makes the CLI run code or read files outside the repo.
- A weakness in how this repository builds and publishes releases.

A rule that a tool treats as advice is not a security problem in policyascode. The docs and
the `build` output say which rules each tool enforces.

## Checking a release

Releases from 0.1.1 on are built and published by
[`.github/workflows/release.yml`](.github/workflows/release.yml) when a version bump merges to
main. Only main publishes; a `v*` tag push starts nothing. No npm token is stored; npm trusted
publishing signs each publish.

- Check the npm provenance of what you installed with `npm audit signatures`.
- From the first release made by the current workflow on, each GitHub release also carries
  the package tarballs, a CycloneDX SBOM, and signed attestations for both. Check a tarball
  with `gh attestation verify <file>.tgz --repo RepoOps/policyascode`.
