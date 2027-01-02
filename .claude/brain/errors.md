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

## The plan page did not show the runs `work` wrote, and `plan page --out` failed with an absolute path

- What broke: found on 2026-12-31. The page's factory reader took only a short `{at, worker, outcome, minutes}` line, so every
  line `work` appended to `openspec/factory/runs.jsonl` was counted as unreadable and no run panel showed it. Apart from that,
  `savePage` used `join(root, rel)`, which turns an absolute `--out` into `C:\repo\C:\...` on Windows.
- Fix: the reader takes the lines `work` writes as well (`plan/page/factory.ts`), and `savePage` uses `resolve`.
- Check: `npx vitest run test/session-record.test.ts` (the `plan page --out` case) and the page cases in it.

## A Droid approval of an MCP call did not cover every argument

- What broke: found in a review on 2027-01-01. `approvalArgs` left `summary`, `description` and the risk fields out of the
  hash for every tool. In an MCP call they can be what is sent, so an approval passed a call with another text, and the
  request did not show the arguments.
- Fix: those fields are left out only for Droid's built-in tools, and an MCP request shows its arguments.
- Check: the MCP cases in `packages/cli/test/droid-approval.test.ts`.
