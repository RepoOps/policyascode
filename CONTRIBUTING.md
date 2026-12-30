---
title: Contributing
description: How to propose a change to the POLICY.md format, add a compiler target, or send a fix.
order: 1
section: Contributing
---

Thank you for helping. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Repo layout

```text
packages/cli/    the @policyascode/cli npm package (command: policyascode)
docs/            the docs, rendered on policyascode.com
examples/        example POLICY.md files; each must pass `policyascode test`
rfcs/            proposals to change the format
site/            the website
```

## Setup

You need Node.js 20 or 22.

```sh
npm ci
npm test
npm run build
```

## Small fixes

For a bug fix, a doc fix or a new test, open a pull request. Describe what changed and
why. CI runs the tests and `policyascode test` on every example.

## Changing the format: RFCs

Any change to what a `POLICY.md` can say, or to how it is read, goes through an RFC. That
covers new front matter keys, rule fields, `when` functions, merge behavior and critical
classes.

1. Copy [`rfcs/0000-template.md`](rfcs/0000-template.md) to
   `rfcs/0000-short-name.md`.
2. Fill it in. Say what problem it solves, show a `POLICY.md` before and after, and say what
   happens to files written for the old version.
3. Open a pull request. A maintainer gives it a number when it is accepted.

Tool builders who read `POLICY.md` themselves are welcome in every RFC. If your tool would
read a field differently from the spec, say so there.

## Adding a compiler target

A target turns the merged policy into the files one tool reads. See
[Compilers](docs/compilers.md) for the interface: `{ name, detect, compile, enforces,
advises }`.

1. Add a folder under `packages/cli/src/targets/<name>/`, copying the layout of a built-in
   target.
2. In `enforces`, list only the rule shapes the tool itself blocks or asks about. Put
   everything else in `advises`. If you cannot point to the tool's docs for a setting, it
   goes in `advises`.
3. Write into a managed block (`<!-- policyascode:begin -->` to
   `<!-- policyascode:end -->`) when the file also holds text people write. Never change text
   outside the block.
4. Add tests that build each policy in `examples/` and check the output.
5. Add a guide in `docs/guides/<name>.md` that says which file is written, how to get it to
   every machine, and which rules the tool enforces.

You can also publish a target on your own as `policyascode-target-<name>` on npm.

## Security

Do not report security problems in issues or pull requests. See [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your work is licensed under the licenses in
[Licenses](docs/trust.md#licenses).

## The README at every release

The README is what the npm page shows, and npm fixes a version's page when it is published. So a version bump also rewrites the "What is built, and what is coming" section of `packages/policyascode/README.md` and `packages/cli/README.md` (the same text in both): move what shipped into Built, keep Coming to what is planned and not built, and set the "Written for version" line to the new version. `packages/cli/test/readme-current.test.ts` fails the bump if the line is behind. Never word a plan as a date.
