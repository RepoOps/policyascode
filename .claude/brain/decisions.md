# Decisions

Each entry names its source. Newest approved entry wins. Add new entries at the top.

## 2026-12-28: The brain lives in .claude/brain and is committed

Status: observed, needs review. Source: this change (branch brain-setup), `.gitignore`.

The brain, its hooks and its lessons are committed so every clone and every agent reads the
same memory. Session records and dreams stay local (`.claude/brain/sessions/`, `.claude/brain/dreams/`).
POLICY.md has a "The brain" section and one rule, `brain-hooks-need-a-maintainer`, because the
hooks run code at the start and end of every session.

## Releases ship from CI, never from a laptop

Status: approved. Source: POLICY.md, rule `no-local-publish`; CLAUDE.md "Releases".

A version bump that merges to main releases through CI, so every package has npm provenance.
Agents do not publish to npm. The deny rule matches the text `npm publish` even inside a script or
a here-document, so write "publish to npm" in notes and plans.

## CI and release workflows need a maintainer

Status: approved. Source: POLICY.md, rule `workflows-need-a-maintainer`.

## The format spec changes only through an RFC

Status: approved. Source: POLICY.md, rule `spec-needs-a-maintainer`; `rfcs/`.

A change to how the CLI reads or compiles POLICY.md needs a matching change to `docs/spec.md`
and a test. `SPEC-CONTRACT.md` stays in step.

## CLAUDE.md and AGENTS.md are generated

Status: approved. Source: CLAUDE.md first line, POLICY.md opening section.

Edit POLICY.md, run `npm run policy:test`, then `npm run policy:build`, and commit the
generated files. Text outside the `policyascode:begin` and `policyascode:end` markers and
outside the `repoops:lessons:start` and `repoops:lessons:end` markers is the only part a person edits by hand.

## The hook can only make Claude Code stricter

Status: approved. Source: `docs/guides/claude-code.md`, "What the hook checks".

It never answers allow. Refusal reports to PromptCompute hold ids and rule ids, never a command,
path or content, and go to `https://api.promptcompute.ai` unless the person's own
`~/.policyascode/config.json` names another host (`packages/cli/src/hook/report.ts`).

## Prose rules

Status: approved. Source: CLAUDE.md "Everyday work".

American English, plain words, no em dash or en dash, no curly quotes.
