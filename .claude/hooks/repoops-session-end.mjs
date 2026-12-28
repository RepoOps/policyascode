#!/usr/bin/env node
// RepoOps end-of-session record. Installed into a target repo by
// `npx repoops adopt` at .claude/hooks/repoops-session-end.mjs and wired as a
// Claude Code Stop and SessionEnd hook in .claude/settings.json (LDG-1197).
//
// What it does: makes sure today's session record for the current branch
// exists at .claude/brain/sessions/YYYY-MM-DD-<branch-slug>.md, scaffolding one
// from git facts when it does not. The SessionStart briefing looks the record
// up by branch, so without this file a customer repo's briefing read "none":
// adopt installed the reader and nothing that wrote what it reads.
//
// Why both events: SessionEnd does not fire when a session is killed, and Stop
// fires after every turn. The record is keyed on date plus branch, so the
// second and later calls find it and return without writing; only the first
// call of the day on a branch writes anything.
//
// Contract (same as repoops-briefing.mjs beside it):
//   - node builtins ONLY: this file must run standalone in ANY repo.
//   - MUST exit 0 always. A failure here can never block a session.
//   - Never overwrites a record. A hand-written entry for the branch today,
//     named <date>-<slug>.md, <date>-<slug>-<topic>.md or <date>-<topic>-<slug>.md,
//     counts as the record, and the hook leaves it alone.
//
// Re-running `npx repoops adopt` refreshes this file to the version the
// installed repoops package ships. Remove the Stop and SessionEnd entries from
// .claude/settings.json to disable it.

import { readdir, writeFile, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";

// The marker the full RepoOps hook (scripts/cc-hook.mjs) also writes, so a
// record either hook scaffolded reads the same to every consumer.
export const SCAFFOLD_MARKER = "Auto-scaffolded by the SessionEnd hook";

// Under a git hook, GIT_DIR and friends override both cwd and -C, so a read
// aimed at this repo would answer about another. Scrub them before every call.
function gitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  // The rest of lib/git-env.mjs GIT_LOCATION_VARS, which this file cannot import.
  for (const k of ["GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_QUARANTINE_PATH"]) delete env[k];
  return env;
}

function git(cwd, args) {
  try {
    // credential-scrub: waived - the child is git, not an agent, and this file runs standalone in a customer repo with no lib/ to import
    const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: gitEnv() });
    if (r.status !== 0) return "";
    return (r.stdout || "").trim();
  } catch { return ""; }
}

// PURE: the filename slug of a branch's record. Same rule as
// scripts/cc-hook.mjs sessionRecordSlug and lib/session-briefing.mjs
// slugifyForFilename: every run of non-alphanumerics becomes one "-",
// lowercased, and an empty result falls back to "session".
export function sessionRecordSlug(branch) {
  return (String(branch || "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    || "session").toLowerCase();
}

// PURE: the name of today's record for this branch among `names`, or null.
// Matching follows findLatestCanonicalSession in lib/session-briefing.mjs, and
// an exact <date>-<slug>.md wins over a longer match.
export function findTodaySessionRecord(names, today, slug) {
  const prefix = `${today}-`;
  const want = String(slug || "").toLowerCase();
  if (!want) return null;
  const candidates = (Array.isArray(names) ? names : [])
    .filter((n) => typeof n === "string" && n.startsWith(prefix) && n.endsWith(".md"))
    .sort();
  const rest = (n) => n.slice(prefix.length, -3).toLowerCase();
  return candidates.find((n) => rest(n) === want)
    || candidates.find((n) => rest(n).startsWith(`${want}-`) || rest(n).endsWith(`-${want}`))
    || null;
}

// PURE: the scaffolded record's text. The three narrative sections are left
// for a person or an agent to fill; the facts at the bottom come from git.
export function renderSessionScaffold({ today, branch, commits = [], files = [], dirtyCount = 0 }) {
  const lines = [
    `# ${today} - ${branch}`,
    "",
    `> ${SCAFFOLD_MARKER} (\`.claude/hooks/repoops-session-end.mjs\`, installed by`,
    "> `repoops adopt`) so the session is never lost. Fill in the narrative",
    "> sections; the facts at the bottom are captured automatically.",
    "",
    "## What got built",
    "",
    "_(fill in: what shipped this session)_",
    "",
    "## What's next",
    "",
    "_(fill in: the immediate next action for the next session)_",
    "",
    "## What slowed us down / do differently",
    "",
    "_(fill in)_",
    "",
    "## Auto-logged facts",
    "",
    `- **Branch:** \`${branch}\``,
    "- **Commits today:**",
    commits.length ? commits.map((l) => `  ${l}`).join("\n") : "  - _(none)_",
    "- **Files touched in today's commits:**",
    files.length ? files.map((f) => `  - \`${f}\``).join("\n") : "  - _(none)_",
    `- **Uncommitted at session end:** ${dirtyCount ? `${dirtyCount} file(s)` : "none"}`,
    "",
  ];
  return lines.join("\n");
}

// I/O: is `branch` the shared branch of a repo that has an `origin` remote?
// The remote's default branch when git knows it, else main or master. A repo
// with no remote has no shared branch, so a local-only repo keeps its record.
export function onSharedBranch(root, branch) {
  if (!git(root, ["remote", "get-url", "origin"])) return false;
  const head = git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).replace(/^origin\//, "");
  return head ? branch === head : branch === "main" || branch === "master";
}

// I/O: ensure today's record for the current branch exists. Returns
// { path, created }, { path: null, created: false, skipped } on the shared
// branch, or null outside a git repo or on any error.
export async function ensureSessionRecord(cwd = process.cwd(), now = new Date()) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) return null;
  // --show-current also resolves on a fresh repo with no commits yet.
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
    || git(root, ["branch", "--show-current"]) || "unknown";
  // LDG-2092: no record on the shared branch of a repo with a remote. A record
  // there can only reach the repo as a commit straight to that branch, which
  // these repos refuse, so it sat untracked in the operator's checkout
  // (`sessions/<date>-main.md` in aisourceoftruth, trading-cowork and Sales
  // Intelligence). A feature branch's record ships with its PR as before.
  if (onSharedBranch(root, branch)) return { path: null, created: false, skipped: "shared-branch" };
  const today = now.toISOString().slice(0, 10);
  const slug = sessionRecordSlug(branch);
  const dir = path.join(root, ".claude", "brain", "sessions");
  try { await mkdir(dir, { recursive: true }); } catch { return null; }

  let names = [];
  try { names = await readdir(dir); } catch { return null; }
  const existing = findTodaySessionRecord(names, today, slug);
  if (existing) return { path: path.join(dir, existing), created: false };

  const commits = git(root, ["log", "--since=midnight", "--pretty=format:- %h %s"])
    .split("\n").map((s) => s.trim()).filter(Boolean);
  const files = [...new Set(git(root, ["log", "--since=midnight", "--name-only", "--pretty=format:"])
    .split("\n").map((s) => s.trim()).filter(Boolean))].sort();
  const dirtyCount = git(root, ["status", "--porcelain"]).split("\n").filter((s) => s.trim()).length;

  const file = path.join(dir, `${today}-${slug}.md`);
  try {
    // "wx": a concurrent Stop that won the race keeps its file; this one stands down.
    await writeFile(file, renderSessionScaffold({ today, branch, commits, files, dirtyCount }), { encoding: "utf8", flag: "wx" });
    return { path: file, created: true };
  } catch (e) {
    if (e && e.code === "EEXIST") return { path: file, created: false };
    return null;
  }
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href; }
  catch { return false; }
})();

if (invokedDirectly) {
  ensureSessionRecord().catch((e) => {
    try { process.stderr.write(`[repoops-session-end] ${e && e.message ? e.message : e}\n`); } catch { /* never throw */ }
  }).then(() => process.exit(0));
}
