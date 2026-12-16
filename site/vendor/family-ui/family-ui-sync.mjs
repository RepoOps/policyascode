#!/usr/bin/env node
// [family-ui] The pinned family components and the prose and claims check, as one
// versioned file set (wp-63-unified-messaging tasks 3.3, 3.7 and 4.1).
//
// PromptReports publishes the set at https://promptreports.ai/family-ui/v1/ with a
// manifest of SHA-256 digests. Each product repo copies this script, pulls the set
// into a vendored folder, and runs --check in CI, which fails when the vendored copy
// differs from the manifest it was pulled with. A change to a vendored file needs a
// new pinned version from PromptReports, not a local edit.
//
// Usage:
//   node scripts/family-ui-sync.mjs --publish                 PromptReports: copy the sources to public/family-ui/v1/ and write the manifest
//   node scripts/family-ui-sync.mjs --check                   PromptReports: fail when public/family-ui/v1/ differs from the sources
//   node scripts/family-ui-sync.mjs --pull --dir vendor/family-ui [--from https://promptreports.ai/family-ui/v1/]
//   node scripts/family-ui-sync.mjs --check --dir vendor/family-ui   a product repo: fail when the vendored copy drifted
//
// Node built-ins only.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = "8";
export const PUBLISHED = `public/family-ui/v${VERSION}`;
export const ORIGIN = `https://promptreports.ai/family-ui/v${VERSION}/`;

// Each published file and where its source lives in this repo.
export const FILES = {
  "family-ui.mjs": "src/lib/family-ui/family-ui.mjs",
  "family-ui.css": "src/lib/family-ui/family-ui.css",
  "family-ui-react.mjs": "src/lib/family-ui/family-ui-react.mjs",
  "check-prose.mjs": "scripts/check-prose.mjs",
  "family-ui-sync.mjs": "scripts/family-ui-sync.mjs",
};

/** SHA-256 of a file's text, CRLF as LF, so a Windows checkout gives the same digest. */
export function digest(text) {
  return createHash("sha256").update(String(text).replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/** The manifest for a set of { name: text }. */
export function manifest(files) {
  return { version: VERSION, origin: ORIGIN, files: Object.fromEntries(Object.keys(files).sort().map((n) => [n, digest(files[n])])) };
}

/** Problems between a folder's files and its manifest. Empty means no drift. */
export function drift(dir) {
  const out = [];
  const mPath = join(dir, "manifest.json");
  if (!existsSync(mPath)) return [`${mPath} is missing: pull the pinned set first`];
  const m = JSON.parse(readFileSync(mPath, "utf8"));
  for (const [name, want] of Object.entries(m.files || {})) {
    const p = join(dir, name);
    if (!existsSync(p)) out.push(`${name} is missing`);
    else if (digest(readFileSync(p, "utf8")) !== want) out.push(`${name} differs from the pinned version ${m.version}`);
  }
  return out;
}

function readSources(root = ROOT) {
  return Object.fromEntries(Object.entries(FILES).map(([name, src]) => [name, readFileSync(join(root, src), "utf8").replace(/\r\n/g, "\n")]));
}

/** PromptReports: problems between public/family-ui/v1/ and the sources. */
export function publishedDrift(root = ROOT) {
  const dir = join(root, PUBLISHED);
  const out = drift(dir);
  const m = existsSync(join(dir, "manifest.json")) ? JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) : { files: {} };
  const want = manifest(readSources(root)).files;
  for (const [name, d] of Object.entries(want)) if (m.files?.[name] !== d) out.push(`${name} in ${PUBLISHED} is not the current source: run node scripts/family-ui-sync.mjs --publish`);
  return out;
}

function publish(root = ROOT) {
  const files = readSources(root);
  const dir = join(root, PUBLISHED);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest(files), null, 2)}\n`);
  console.log(`[family-ui] published ${Object.keys(files).length} files to ${PUBLISHED}`);
}

async function pull(dir, from) {
  const get = async (name) => {
    const res = await fetch(new URL(name, from), { signal: AbortSignal.timeout(20_000) });
    if (res.status !== 200) throw new Error(`${new URL(name, from)} answered ${res.status}`);
    return res.text();
  };
  const m = JSON.parse(await get("manifest.json"));
  mkdirSync(dir, { recursive: true });
  for (const [name, want] of Object.entries(m.files)) {
    const text = await get(name);
    if (digest(text) !== want) throw new Error(`${name} does not match its digest in the manifest`);
    writeFileSync(join(dir, name), text.replace(/\r\n/g, "\n"));
  }
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(m, null, 2)}\n`);
  // The facts the components and the check read. Not pinned: it changes with each refresh.
  const facts = await fetch(new URL("/family.json", from), { signal: AbortSignal.timeout(20_000) });
  if (facts.status === 200) writeFileSync(join(dir, "family.json"), await facts.text());
  console.log(`[family-ui] pulled version ${m.version} (${Object.keys(m.files).length} files) into ${dir}`);
}

async function main() {
  const args = process.argv.slice(2);
  const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const dir = at("--dir");
  if (args.includes("--publish")) return publish();
  if (args.includes("--pull")) {
    if (!dir) throw new Error("--pull needs --dir");
    return pull(resolve(dir), at("--from") || ORIGIN);
  }
  if (args.includes("--check")) {
    const problems = dir ? drift(resolve(dir)) : publishedDrift();
    for (const p of problems) console.error(`[family-ui] ${p}`);
    if (problems.length) process.exitCode = 1;
    else console.log("[family-ui] no drift from the pinned version");
    return;
  }
  console.error("usage: family-ui-sync.mjs --publish | --check [--dir D] | --pull --dir D [--from URL]");
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(`[family-ui] ${e.message}`);
    process.exitCode = 1;
  });
}
