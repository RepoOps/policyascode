# Where things are

Verified against the tree on 2026-12-28. When this page and the code disagree, the code wins.

| Path | What it holds |
|---|---|
| `POLICY.md` | This repository's own policy. Source for CLAUDE.md, AGENTS.md and the deny and ask entries in `.claude/settings.json`. |
| `packages/cli/src/` | The CLI: `cli.ts`, `commands/` (build, test, init, scan, learn, discover, managed, say, watch), `hook/` (claude-code, codex, cursor, shell parser, refusal reports), `parse/`, `merge/`, `eval/`, `targets/`, `learn/`, `scan/`, `mcp/`, `connect/`. |
| `packages/policyascode/` | The `policyascode` npm package, the same code as `@policyascode/cli`. |
| `docs/` | The docs library, including `spec.md`, `trust.md`, `scan-threat-model.md` and `guides/` per tool. |
| `examples/` | Example policies. Every one must pass `policyascode test`. CI runs them. |
| `rfcs/` | Format proposals. |
| `site/` | policyascode.com, built with Astro. |
| `actions/promptcompute-push/` | GitHub Action that pushes POLICY.md to PromptCompute. |
| `SPEC-CONTRACT.md` | The contract other tools build on. Keep in step with `docs/spec.md`. |
