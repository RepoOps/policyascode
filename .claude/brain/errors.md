# Errors

What broke, the fix, and the check that keeps it fixed. One entry per problem, newest first.

## review.test.ts times out on the maintainer's Windows laptop

- What broke: `packages/cli/test/review.test.ts` ("final review: cost and ordinary git commands")
  fails with a `HookTimeoutError` after 10000 ms in `beforeAll`.
- Cause: git init cost on that machine. It fails the same way on a clean main (checked 2026-12-18),
  so it is not a regression. The other 856 tests pass.
- Fix: none needed. When `npm test` shows only this failure, run `npx vitest run <your test file>`
  for the change under test and say the review file times out on that laptop. Do not fix it as part of unrelated work.
- Check: CI on Linux runs the file and must pass.

## A policy rule on "npm publish" matches plan text written through a script

- What broke: on 2026-12-28 two Bash calls that wrote text containing the words `npm publish`
  inside a here-document were denied by `no-local-publish`. The hook reads text inside code another
  program runs, by design (`docs/guides/claude-code.md`, "Shell commands are read best effort").
- Fix: write "publish to npm" in prose, or write the file with the Write tool.
- Check: none. It is a false match, and the rule is right to stay broad.
