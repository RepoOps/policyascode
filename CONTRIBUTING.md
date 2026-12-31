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

## The example page

`packages/cli/example/complete-setup.html` is the source of what `policyascode example` writes. It is a byte for byte copy of a mockup in the PromptReports repo, and `packages/cli/example/source.json` records the file and the commit it came from. Do not edit it here.

### The marks: built, released, planned

The marks on the page do not come from its text. `packages/cli/example/features.json` has one entry for each marked part, and the command draws the marks from it: `status` is `released`, `next release`, `planned` or `needs an account` (with `needsAccount` for a part that has a second mark), `shippedIn` is the version of a released part, `markedAfter` is the version that was current when a part was marked `next release`, `tasks` are the plan tasks it depends on, and `after` is the text that finds its place on the page.

- **A pull request that builds a part updates its entry** in the same pull request: `"status": "next release"` with `"markedAfter"` set to the version in `package.json`.
- **A release** runs `node scripts/example-page.mjs --release <new version>`, which marks every `next release` entry released in that version. `packages/cli/test/example.test.ts` fails a version bump while an entry is left behind, so the release workflow stops.
- The same test fails when a mark on the page has no entry, or an entry has no mark.

### Refreshing the page

Before a release, fetch in a PromptReports clone and compare:

```sh
git -C <PromptReports clone> fetch origin main
node scripts/example-page.mjs <PromptReports clone> --check
```

If it differs, run the script without `--check`. It copies the page, records the new commit and refuses a page with a dash or a curly quote. When a part moved on the new page, fix its `after` in `features.json`; the test names it.
