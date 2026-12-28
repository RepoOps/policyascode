#!/usr/bin/env node
// RepoOps production context before the agent writes (LDG-1694). Installed
// into a target repo by `npx repoops adopt --with-pre-edit-context` at
// .claude/hooks/repoops-pre-edit-context.mjs and wired as a Claude Code
// PreToolUse hook for Edit, Write, MultiEdit and NotebookEdit. RepoOps' own
// repo runs the same `handle` inside its one PreToolUse hook
// (scripts/cc-pretooluse-dispatch.mjs, through scripts/cc-pre-edit-context.mjs).
//
// What it does: before an edit, it asks the local RepoOps service
// (GET /api/pre-edit-context) what production knows about the file: the
// recent AI changes to it and the findings and rollbacks they caused, the
// service goals burning on the routes it serves, and the past cases the edit
// repeats. The service answers with a short note, and this hook hands it to
// Claude Code as `additionalContext`, so the agent reads it before it writes.
// With nothing to say the service sends an empty note and the hook adds
// nothing.
//
// It never blocks. It always exits 0 and never returns a permission decision.
// With the service down, slow, or not tracking this repository, it adds
// nothing and the edit goes ahead as if the hook were absent. One deadline
// (DEFAULT_DEADLINE_MS) bounds the whole lookup; the service keeps its history
// read cached, so a warm answer takes a few milliseconds.
//
// What leaves the hook: the file's path relative to the repository, the
// checkout's path and git common dir (so the service can find the tracked
// repository, including from a worktree), and the edit's line ranges. The
// edit's added lines (at most DIFF_MAX_CHARS, so a lesson guard's pattern can
// match) go only to a service known to be RepoOps: a running lean service, a
// running server's recorded port (the desktop app's, LDG-2837), or
// REPOOPS_RUN_ENDPOINT from the user's own environment. The bare
// localhost:4000 fallback gets no edit text, since any dev server can hold
// that port, and no endpoint gets it for an environment, key or credentials
// file. Nothing is stored.
//
// The note is the service's text: case titles and burn messages from
// production sit inside its fenced UNTRUSTED DATA block, and the hook clips
// the note to NOTE_MAX_CHARS.
//
// Contract (same as repoops-prompt-retrieval.mjs beside it):
//   - node builtins ONLY: this file must run standalone in ANY repo.
//   - MUST exit 0 always. A failure here can never block an edit.
//
// Off for one shell with REPOOPS_PRE_EDIT_CONTEXT_OFF=1. Remove the PreToolUse
// entry from .claude/settings.json to disable it for good.
//
// CODEX CLI (LDG-2122). The same file is a Codex PreToolUse hook. Codex sends
// its file edits as one `apply_patch` tool call whose `tool_input.command`
// holds the patch, and reads `hookSpecificOutput.additionalContext` from a
// PreToolUse hook as context for the model without blocking, the answer this
// hook already gives Claude Code. A patch may touch several files: every file
// it adds or updates is asked about at once (at most FILES_MAX), each with its
// own added lines under the same rules. Register it in <repo>/.codex/hooks.json
// or ~/.codex/hooks.json as CODEX_HOOKS_JSON below shows; Codex asks you to
// trust a project hook before it runs. Cursor was not chosen: its preToolUse
// hook can only feed the agent a message when it denies the call
// (openspec/changes/archive/2026-11-09-add-incident-lookalike-warning/design.md).

import { readFile, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";

export const FAILURE_POSTURE = "open";
export const DEFAULT_ENDPOINT = "http://localhost:4000";
export const DEFAULT_DEADLINE_MS = 1500;
export const SERVICE_DEADLINE_MS = 1000;
export const DIFF_MAX_CHARS = 4000;
export const NOTE_MAX_CHARS = 4000;
const CURRENT_MAX_BYTES = 512 * 1024;
export const EDIT_TOOLS = Object.freeze(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// LDG-2122: the tool name Codex reports for every file edit.
export const CODEX_PATCH_TOOL = "apply_patch";
// Files one patch asks about at most (the service reads at most 10).
export const FILES_MAX = 10;
// What to put in .codex/hooks.json to run this hook before a Codex edit.
export const CODEX_HOOKS_JSON = Object.freeze({
  hooks: {
    PreToolUse: [{ matcher: CODEX_PATCH_TOOL, hooks: [{ type: "command", command: "node .claude/hooks/repoops-pre-edit-context.mjs", timeout: 5 }] }],
  },
});
// lib/launch-token.mjs LAUNCH_HEADER, which this file cannot import.
const LAUNCH_HEADER = ["x", "repoops", "launch", "token"].join("-");

// The RepoOps data folder, as lib/data-dir.mjs dataDir works it out.
function dataDir(env) {
  if (env.REPO_DASHBOARD_DATA_DIR) return env.REPO_DASHBOARD_DATA_DIR;
  if (process.platform === "win32" && env.APPDATA) return path.join(env.APPDATA, "repo-dashboard");
  return path.join(os.homedir(), ".repo-dashboard");
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// PURE: where to call and what to send. The same order as
// repoops-prompt-retrieval.mjs resolveEndpoint (a test holds the two equal):
// the explicit URL, then a running lean service, then localhost:4000. The
// per-launch value goes only to the lean service's own loopback port.
export function resolveEndpoint({ override = null, state = null, alive = pidAlive } = {}) {
  let lean = null;
  if (state && typeof state === "object") {
    const port = Number(state.port);
    if (Number.isInteger(port) && port > 0 && port <= 65535 && alive(Number(state.pid))) {
      const v = typeof state.launchToken === "string" ? state.launchToken.trim() : "";
      lean = { port, value: v.length >= 32 ? v : null };
    }
  }
  const auth = lean && lean.value ? { [LAUNCH_HEADER]: lean.value } : {};
  if (typeof override === "string" && override.trim()) {
    const base = override.trim().replace(/\/+$/, "");
    let loopback = false;
    try {
      const u = new URL(base);
      const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      loopback = u.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(host)
        && lean != null && Number(u.port || 80) === lean.port;
    } catch { /* not a URL: no header */ }
    return { base, headers: loopback ? auth : {} };
  }
  if (lean) return { base: `http://127.0.0.1:${lean.port}`, headers: auth };
  return { base: DEFAULT_ENDPOINT, headers: {} };
}

/** PURE: the file a tool call is about to change, or null. */
export function targetFile(toolName, input) {
  if (!EDIT_TOOLS.includes(toolName) || !input || typeof input !== "object") return null;
  const p = toolName === "NotebookEdit" ? input.notebook_path : input.file_path;
  return typeof p === "string" && p.trim() ? p.trim() : null;
}

/**
 * PURE (LDG-2122): the files a Codex `apply_patch` command changes, in order:
 * { path, op: "add" | "update" | "delete", hunks: [{ old: [], add: [] }] }.
 * Context lines belong to both sides of a hunk, as the patch format reads
 * them. Empty when the text holds no "*** Begin Patch" block.
 */
export function parseCodexPatch(command) {
  const text = Array.isArray(command) ? command.join("\n") : String(command ?? "");
  const lines = text.split(/\r?\n/);
  const begin = lines.findIndex((l) => l.trim() === "*** Begin Patch");
  if (begin < 0) return [];
  const out = [];
  let cur = null;
  let hunk = null;
  for (const l of lines.slice(begin + 1)) {
    if (l.trim() === "*** End Patch") break;
    const head = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(l);
    if (head) {
      cur = { path: head[2].trim(), op: head[1].toLowerCase(), hunks: [] };
      hunk = null;
      out.push(cur);
      continue;
    }
    if (!cur || l.startsWith("*** ")) continue; // *** Move to:, *** End of File
    if (l.startsWith("@@")) { hunk = null; continue; }
    if (cur.op === "delete") continue;
    if (!hunk) { hunk = { old: [], add: [] }; cur.hunks.push(hunk); }
    if (l.startsWith("+")) hunk.add.push(l.slice(1));
    else if (l.startsWith("-")) hunk.old.push(l.slice(1));
    else if (cur.op === "update") { const c = l.startsWith(" ") ? l.slice(1) : l; hunk.old.push(c); hunk.add.push(c); }
  }
  return out;
}

/**
 * PURE: what one tool call is about to change, as [{ file, tool, input }] in
 * the shape editDiff reads. A Claude Code edit tool names one file; a Codex
 * patch names each file it adds or updates (an added file reads as a Write,
 * an updated one as a MultiEdit of its hunks) and each it deletes (no diff).
 */
export function editTargets(toolName, input) {
  const one = targetFile(toolName, input);
  if (one) return [{ file: one, tool: toolName, input }];
  if (toolName !== CODEX_PATCH_TOOL || !input || typeof input !== "object") return [];
  const out = [];
  for (const p of parseCodexPatch(input.command)) {
    if (!p.path || out.some((t) => t.file === p.path)) continue;
    if (p.op === "add") out.push({ file: p.path, tool: "Write", input: { content: p.hunks.flatMap((h) => h.add).join("\n") } });
    else if (p.op === "update") out.push({ file: p.path, tool: "MultiEdit", input: { edits: p.hunks.map((h) => ({ old_string: h.old.join("\n"), new_string: h.add.join("\n") })) } });
    else out.push({ file: p.path, tool: "Delete", input: {} });
    if (out.length >= FILES_MAX) break;
  }
  return out;
}

// Files whose added lines never leave the hook (only the hunk ranges do):
// environment files, package-manager and network credentials, keys and
// keystores, and SSH identities. Names, not a pattern, so this file stays
// readable and the write-time secret gate does not read it as a secret.
const SECRET_EXTENSIONS = ["pem", "key", "p12", "pfx", "jks", "keystore"];
const SECRET_NAMES = [".npmrc", ".netrc", ".pgpass", "credentials", "credentials.json"];

/** PURE: true when the edit's added text may go to the service for this file. */
export function contentMayLeave(rel) {
  const base = String(rel || "").split("/").pop().toLowerCase();
  if (!base) return false;
  if (base === ".env" || base.startsWith(".env.")) return false;
  if (SECRET_NAMES.includes(base) || base.startsWith("id_")) return false;
  const dot = base.lastIndexOf(".");
  return !(dot > 0 && SECRET_EXTENSIONS.includes(base.slice(dot + 1)));
}

/**
 * PURE: the edit as a unified diff of hunk headers and added lines, so the
 * service's matcher can read which lines it replaces and what it adds. The
 * removed lines are left out: the header carries their range, and no matcher
 * reads their text. With `withText` false only the headers go (the line
 * ranges, no text). Null when there is nothing to diff. Cut at whole lines to
 * DIFF_MAX_CHARS.
 */
export function editDiff(rel, toolName, input, current = null, { withText = true } = {}) {
  const lines = (s) => String(s ?? "").split(/\r?\n/);
  const hunks = [];
  const pair = (oldText, newText) => {
    const at = current == null || !oldText ? -1 : current.indexOf(oldText);
    const start = at >= 0 ? current.slice(0, at).split(/\r?\n/).length : 1;
    const oldCount = at >= 0 ? lines(oldText).length : 0;
    const added = lines(newText);
    hunks.push(`@@ -${start},${oldCount} +${start},${added.length} @@`, ...(withText ? added.map((l) => `+${l}`) : []));
  };
  if (toolName === "Write" && typeof input.content === "string") {
    const before = current == null ? 0 : lines(current).length;
    const added = lines(input.content);
    hunks.push(`@@ -${before ? 1 : 0},${before} +1,${added.length} @@`, ...(withText ? added.map((l) => `+${l}`) : []));
  } else if (toolName === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string") {
    pair(input.old_string, input.new_string);
  } else if (toolName === "MultiEdit" && Array.isArray(input.edits)) {
    for (const e of input.edits) if (e && typeof e.old_string === "string" && typeof e.new_string === "string") pair(e.old_string, e.new_string);
  }
  if (!hunks.length) return null;
  const head = [`diff --git a/${rel} b/${rel}`, `--- ${current == null ? "/dev/null" : `a/${rel}`}`, `+++ b/${rel}`];
  const out = [];
  let n = 0;
  for (const l of [...head, ...hunks]) {
    if (n + l.length + 1 > DIFF_MAX_CHARS) break;
    out.push(l);
    n += l.length + 1;
  }
  return out.length > head.length ? out.join("\n") + "\n" : null;
}

// Under a git hook, GIT_DIR and friends override both cwd and -C. Scrub them.
function gitEnv() {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
  return env;
}

// { toplevel, commonDir } for the checkout at cwd, or null outside one. One spawn.
async function ownGitFacts(cwd) {
  try {
    // credential-scrub: waived - the child is git, not an agent, and this file runs standalone in a customer repo with no lib/ to import
    // git-isolation: waived - gitEnv() above scrubs GIT_DIR and friends; this standalone file cannot import lib/git-env.mjs
    const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, encoding: "utf8", windowsHide: true, env: gitEnv(), timeout: 1000 });
    if (r.status !== 0) return null;
    const [toplevel, commonDir] = String(r.stdout || "").split(/\r?\n/).map((s) => s.trim());
    return toplevel && commonDir ? { toplevel, commonDir } : null;
  } catch { return null; }
}

/**
 * LDG-2837: where a running RepoOps server listens when no lean service runs.
 * The desktop app's server listens on 4100 and up and keeps its data in
 * "<data dir>-desktop"; each server records its port in server-address.json
 * there (lib/server-address.mjs). The newest record whose process is alive
 * wins, as `{ port, pid }` in the shape resolveEndpoint reads. The desktop sets
 * no per-launch value, so none is sent. Null when no server is running.
 */
export async function desktopAddress(env = process.env, { read = (f) => readFile(f, "utf8"), alive = pidAlive } = {}) {
  const base = dataDir(env).replace(/[\\/]+$/, "");
  let best = null;
  for (const dir of [base, base + "-desktop"]) {
    let rec;
    try { rec = JSON.parse(await read(path.join(dir, "server-address.json"))); } catch { continue; }
    const port = Number(rec?.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !alive(Number(rec.pid))) continue;
    const at = Date.parse(rec.at) || 0;
    if (!best || at > best.at) best = { port, pid: Number(rec.pid), at };
  }
  return best ? { port: best.port, pid: best.pid } : null;
}

/** PURE: the PreToolUse answer that adds `note` to the agent's context, or "" for none. */
export function hookOutput(note) {
  const t = typeof note === "string" ? note.trim() : "";
  if (!t) return "";
  const clipped = t.length > NOTE_MAX_CHARS ? t.slice(0, NOTE_MAX_CHARS) + "\n[note cut to fit]" : t;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: clipped } }) + "\n";
}

/**
 * The note for one tool call, or "" (never throws). `fetchImpl`, `state` and
 * `gitFacts` are seams for the tests and the dispatcher.
 */
export async function noteFor(payload = {}, { env = process.env, fetchImpl = fetch, state, gitFacts = ownGitFacts } = {}) {
  if (env.REPOOPS_PRE_EDIT_CONTEXT_OFF === "1") return "";
  const targets = editTargets(payload.tool_name, payload.tool_input);
  if (!targets.length) return "";
  const cwd = payload.cwd || process.cwd();
  const facts = await gitFacts(cwd).catch(() => null);
  if (!facts || !facts.toplevel || !facts.commonDir) return "";
  const edits = [];
  for (const t of targets) {
    const abs = path.resolve(cwd, t.file);
    const rel = path.relative(path.resolve(facts.toplevel), abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const relPosix = rel.split(path.sep).join("/");
    let current = null;
    try {
      const st = await stat(abs);
      if (st.isFile() && st.size <= CURRENT_MAX_BYTES) current = await readFile(abs, "utf8");
    } catch { /* a new file */ }
    edits.push({ ...t, relPosix, current });
  }
  if (!edits.length) return "";
  if (state === undefined) {
    try { state = JSON.parse(await readFile(path.join(dataDir(env), "lean-service.json"), "utf8")); } catch { state = null; }
    if (!state) state = await desktopAddress(env);
  }
  const { base, headers } = resolveEndpoint({ override: env.REPOOPS_RUN_ENDPOINT || null, state });
  // The edit's text goes only to a service known to be RepoOps (a running lean
  // service, or an endpoint the user set), and never for a secrets file. The
  // bare localhost:4000 fallback gets the line ranges only: any dev server can
  // hold that port and log what it is sent.
  const trusted = base !== DEFAULT_ENDPOINT || Boolean(env.REPOOPS_RUN_ENDPOINT && env.REPOOPS_RUN_ENDPOINT.trim());
  // One diff for every file, each file's text under its own rule, cut at whole files to DIFF_MAX_CHARS.
  let diff = "";
  for (const e of edits) {
    const d = editDiff(e.relPosix, e.tool, e.input || {}, e.current, { withText: trusted && contentMayLeave(e.relPosix) });
    if (d && diff.length + d.length <= DIFF_MAX_CHARS) diff += d;
  }
  const raw = Number(env.REPOOPS_PRE_EDIT_DEADLINE_MS);
  const deadline = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DEADLINE_MS;
  const params = new URLSearchParams({
    root: path.resolve(facts.toplevel),
    common: path.resolve(cwd, facts.commonDir),
    files: edits.map((e) => e.relPosix).join("\n"),
    deadline: String(Math.min(SERVICE_DEADLINE_MS, Math.max(100, deadline - 300))),
  });
  if (diff) params.set("diff", diff);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), deadline);
  try {
    // egress-guard: waived - the base is loopback, a running lean service on 127.0.0.1, or REPOOPS_RUN_ENDPOINT from the user's own environment; nothing in the edit picks the host
    const res = await fetchImpl(`${base}/api/pre-edit-context?${params}`, { headers, signal: ac.signal });
    if (!res.ok) return "";
    const data = await res.json();
    // A RepoOps answer says it is advisory and blocks nothing; anything else
    // listening on the port is not read.
    return data && data.ok === true && data.advisory === true && data.blocks === false && typeof data.note === "string" ? data.note : "";
  } catch {
    // Service down, deadline blown, malformed reply: add nothing.
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The guard entry the PreToolUse dispatcher calls: { code, stdout, stderr }.
 * Always code 0, with additionalContext when there is a note.
 */
export async function handle(payload = {}, ctx = {}) {
  try {
    const note = await noteFor(payload, {
      env: ctx.env || process.env,
      ...(ctx.gitFacts ? { gitFacts: ctx.gitFacts } : {}),
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      ...(ctx.state !== undefined ? { state: ctx.state } : {}),
    });
    return { code: 0, stdout: hookOutput(note), stderr: "" };
  } catch {
    return { code: 0, stdout: "", stderr: "" };
  }
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href; }
  catch { return false; }
})();

if (invokedDirectly) {
  (async () => {
    let input = "";
    try {
      process.stdin.setEncoding("utf8");
      for await (const chunk of process.stdin) input += chunk;
    } catch { /* no stdin */ }
    let payload = {};
    try { payload = JSON.parse(input || "{}") || {}; } catch { payload = {}; }
    const r = await handle(payload);
    if (r.stdout) await new Promise((resolve) => { try { process.stdout.write(r.stdout, resolve); } catch { resolve(); } });
  })().catch(() => { /* never throw */ }).then(() => process.exit(0));
}
