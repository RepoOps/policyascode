#!/usr/bin/env node
// The mechanical half of docs/WRITING_GUIDE.md. A script cannot tell whether a
// post reads like a person wrote it, but it can catch the tells that never
// belong in one, so a reviewer spends their read on the parts that need a
// person.
//
// Two levels:
//   error - fails the run. Dash characters and their disguises, curly quotes
//           (everywhere in scope), plus banned words and slop phrases in a
//           blog post.
//   warn  - printed, does not fail. Banned words and slop phrases outside the
//           blog, and the conditional filler words inside it.
//
// A post can keep a word the lists would cut by naming it in its front
// matter, for example `prose_allow: ["reliable"]`. That is rule 6 of the
// guide: break a rule sooner than write something barbarous.
//
// Usage:
//   node scripts/check-prose.mjs            scan every file in scope
//   node scripts/check-prose.mjs a.md b.md  scan only these (out-of-scope files are skipped)
//
// Node built-ins only, so CI runs it without an install step.

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A product repo that vendors this file from https://promptreports.ai/family-ui/v1/
// sets PROSE_ROOT to its repo root and FAMILY_JSON to its pulled copy of /family.json.
const ROOT = process.env.PROSE_ROOT ? resolve(process.env.PROSE_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const BLOG_DIR = "src/content/blog/";

// The guide and the humanize skill teach the rules, so they quote every form
// the rules ban. Scanning them would report the lesson as the offence.
const EXEMPT = [/^docs\/WRITING_GUIDE\.md$/, /^\.claude\/skills\/humanize\//];

// Prose a reader sees, plus the agent instructions that tell a model how to write it.
export function inScope(rel) {
  const p = rel.split("\\").join("/");
  if (EXEMPT.some((re) => re.test(p))) return false;
  if (p.startsWith(BLOG_DIR)) return /\.mdx?$/.test(p);
  if (p.startsWith("src/")) return /\.(astro|ts|md|mdx)$/.test(p);
  if (p.startsWith("docs/") || p.startsWith(".claude/")) return p.endsWith(".md");
  // MCP listing copy and manifests (wp-30). The vendored registry schema is not ours to edit.
  if (p.startsWith("registry/")) return !p.startsWith("registry/schema/") && /.(md|json)$/.test(p);
  return ["README.md", "CLAUDE.md", "AGENTS.md"].includes(p);
}

export function isBlogPost(rel) {
  return rel.split("\\").join("/").startsWith(BLOG_DIR);
}

// Characters the hard rule bans, with the plain form to use instead. Written as
// escapes so this file never carries the characters it bans.
const TYPOGRAPHY = [
  { re: /\u2014/g, name: "em dash", fix: "a comma, a period, or parentheses" },
  { re: /\u2013/g, name: "en dash", fix: "a comma, or \"to\" for a range" },
  { re: /\u2012/g, name: "figure dash", fix: "a hyphen or \"to\"" },
  { re: /\u2015/g, name: "horizontal bar", fix: "a comma or a period" },
  { re: /&(mdash|ndash|#8212|#8211|#x2014|#x2013);/gi, name: "dash entity", fix: "a comma, a period, or parentheses" },
  { re: /[\u201C\u201D]/g, name: "curly double quote", fix: "a straight \"" },
  { re: /[\u2018\u2019]/g, name: "curly single quote", fix: "a straight '" },
  // A double hyphen between words stands in for a dash. CLI flags (--watch)
  // and Markdown rules (---) do not match: both need a space on each side.
  { re: /(?<=\S) -- (?=\S)/g, name: "double hyphen used as a dash", fix: "a comma, a period, or parentheses" },
];

// The guide's "Banned by default" list. Verbs carry their common inflections.
// Bare "harness" stays out: "test harness" is a noun and a technical term.
export const BANNED = [
  "comprehensive", "robust", "reliable", "seamless", "seamlessly", "powerful",
  "cutting-edge", "world-class", "next-generation", "revolutionary", "transformative",
  "leverage", "leverages", "leveraged", "leveraging",
  "utilize", "utilizes", "utilized", "utilizing",
  "facilitate", "facilitates", "facilitated", "facilitating",
  "ensure", "ensures", "ensured", "ensuring",
  "streamline", "streamlines", "streamlined", "streamlining",
  "empower", "empowers", "empowered", "empowering",
  "elevate", "elevates", "elevated", "elevating",
  "embark", "embarks", "embarked", "embarking",
  "harnessing", "harnessed",
  "supercharge", "supercharges", "supercharged",
  "delve", "delves", "delving",
  "foster", "fosters", "fostered", "fostering",
  "tapestry", "realm", "beacon", "multifaceted", "meticulous", "meticulously",
  "intricate", "paramount", "ever-evolving", "paradigm shift", "game changer",
  "game-changer", "this is huge", "this changes everything", "in order to",
  "a number of", "it should be noted that", "successfully",
];

// Phrases from the guide's slop catalog that a script can match on sight.
export const SLOP = [
  "it's worth noting", "it is worth noting", "it's important to note",
  "it is important to note", "what nobody tells you", "nobody tells you",
  "the part everyone misses", "here's the thing", "let's dive in", "let's break it down",
  "in today's world", "in the age of", "the reality is", "the truth is",
  "in conclusion", "ultimately,", "experts agree", "studies show",
  "widely regarded", "marks a pivotal", "pivotal moment", "stands as a testament",
  "serves as a", "plays a vital role", "plays a crucial role", "plot twist",
  "what if i told you", "i hope this helps", "great question",
  "as of my last update", "as an ai",
];

// The guide's conditional list: often filler, sometimes real emphasis. Warn only.
export const CONDITIONAL = [
  "just", "literally", "honestly", "simply", "actually", "truly", "fundamentally",
  "importantly", "crucially", "inherently", "inevitably", "at the end of the day",
  "when it comes to", "at its core", "in terms of", "with regard to", "going forward",
];

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phraseRe(list) {
  // Word boundaries on whichever ends are letters, so "ultimately," still matches.
  const parts = list.map((w) => {
    const head = /^\w/.test(w) ? "\\b" : "";
    const tail = /\w$/.test(w) ? "\\b" : "";
    return head + escapeRe(w).replace(/'/g, "['\u2019]") + tail;
  });
  return new RegExp(`(${parts.join("|")})`, "gi");
}

const BANNED_RE = phraseRe(BANNED);
const SLOP_RE = phraseRe(SLOP);
const CONDITIONAL_RE = phraseRe(CONDITIONAL);

// PURE: the front matter's prose_allow list, lowercased. Accepts the inline
// form `prose_allow: ["a", "b"]` and the block form with `- a` lines.
export function proseAllow(text) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return new Set();
  const lines = fm[1].split(/\r?\n/);
  const out = new Set();
  for (let i = 0; i < lines.length; i++) {
    const m = /^prose_allow:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const unquote = (s) => s.trim().replace(/^["']|["']$/g, "").toLowerCase();
    if (m[1].trim().startsWith("[")) {
      for (const v of m[1].trim().replace(/^\[|\]$/g, "").split(",")) if (unquote(v)) out.add(unquote(v));
    } else {
      for (let j = i + 1; j < lines.length && /^\s+-\s/.test(lines[j]); j++) out.add(unquote(lines[j].replace(/^\s+-\s/, "")));
    }
  }
  return out;
}

// PURE: blank out text a reader does not see as prose (code fences, inline
// code, HTML comments) while keeping line and column positions intact.
export function maskCode(text) {
  const keepNewlines = (s) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, keepNewlines)
    .replace(/<!--[\s\S]*?-->/g, keepNewlines)
    .replace(/`[^`\n]+`/g, keepNewlines);
}

// ---------- Family claims rules (wp-63-unified-messaging task 4.1) ----------
//
// docs/messaging/copy-rules.md, as a script. Every family repo runs the same rules
// on its own pages; the prices come from the claims file (here) or from
// /family.json (in the other repos, through scripts/family-ui-sync.mjs).
//
//   error - "eight products"; a "first" or "only" claim on a page a buyer reads;
//           15 Minute Markets or StockGaines on the home page or in a blog post;
//           a family plan price that differs from the claims file; while
//           family.json's `id-agent-tokens-everywhere` line is not live, the
//           present-tense sentence that every product takes the ID agent token
//           (wp-80-id-docs-for-agents task 4.2, RepoOps LDG-2531; the rule
//           promptcompute.ai runs in its scripts/check-family-copy.mjs).
//   warn  - a state word typed by hand into a page instead of read from
//           family.json; a glossary synonym in docs/ (fails after the owner's
//           review, wp-63 task 5.3); another count of the family's products
//           ("our six products").

// The pages that teach the rules quote what they ban.
const FAMILY_EXEMPT = [/^docs\/messaging\//, /^docs\/agent-front-door\.md$/, /^docs\/strategy\//, /^docs\/architecture\//, /^docs\/plans\//, /^docs\/mockups\//];

// The home page and its preview: the financial products never appear there.
export const HOME_PAGES = [/^src\/pages\/index\.astro$/, /^src\/pages\/preview\/home\//];

const FINANCE_RE = /\b(15 Minute Markets|StockGaines)\b/g;
const EIGHT_RE = /\beight products\b/gi;
const COUNT_RE = /\b(?:our|its|all|the family's) (?:two|three|four|five|six|seven|nine|ten|\d+) (?:family )?products\b/gi;
// Claims of being first or only, in the shapes a page uses. "The first step" is not one.
const FIRST_ONLY_RE = /\b(?:the (?:first|only) (?:platform|product|registry|company|tool|system|marketplace|workflow platform)|world'?s first|industry'?s first|first-ever|first of its kind|the first and only|the only (?:\w+ )?(?:platform|registry|marketplace) (?:that|to|for|where))\b/gi;
// A price next to a request count: "$25 for 100", "$50 per user a month for 500 workflow requests".
const PRICE_RE = /\$(\d+(?:\.\d+)?)(?:\s*(?:per user|a user|\/user)?(?:\s*(?:per|a) month)?)?\s*(?:for|:)\s*(\d+)(?![\d,]*\d)/gi;
// "An agent signs in to every product with a PromptReports ID agent token", "every
// product accepts the ID agent token". The future tense ("will sign in") passes.
// Copied unchanged from promptcompute.ai scripts/check-family-copy.mjs.
const AGENT_TOKEN_RE = /\b(?:agents? signs? in (?:to (?:every|each|all|any)\b|everywhere\b)[^.]*?\bID agent tokens?\b|(?:every|each|all(?: the)?) (?:family )?(?:products?|sites?) (?:accepts?|takes?) (?:an? |the |one )?(?:PromptReports )?ID(?:'s)? agent tokens?\b)/gi;
export const AGENT_TOKEN_LINE = "id-agent-tokens-everywhere";
const STATE_TYPED_RE = /\bstate(?:=|:\s*)["'](live|built|switching on|planned|partly built)["']/gi;

let familyContextCache;
/** The plans and the glossary the rules check against, read once from this repo. */
export function familyContext(root = ROOT) {
  if (familyContextCache && root === ROOT) return familyContextCache;
  const read = (rel) => {
    try {
      return JSON.parse(readFileSync(resolve(root, rel), "utf8"));
    } catch {
      return null;
    }
  };
  const claims = read("src/data/family.claims.json") || (process.env.FAMILY_JSON ? read(process.env.FAMILY_JSON) : null) || read("family.json");
  const glossary = read("src/data/glossary.json") || claims?.glossary || null;
  const plans = (claims?.message?.plans || []).filter((p) => p.price_usd !== null).map((p) => [p.price_usd, p.requests]);
  // A glossary synonym with a note in parentheses is only wrong in that sense, so a script cannot match it.
  const synonyms = (glossary?.terms || []).flatMap((t) => t.avoid.filter((a) => !a.includes("(")).map((a) => [a, t.term]));
  // A missing file or line reads as "planned", so the family-wide sentence fails rather than passes by accident.
  const tokenState = (claims?.lines || []).find((l) => l.id === AGENT_TOKEN_LINE)?.state ?? "planned";
  const ctx = { plans, synonyms, tokenState };
  if (root === ROOT) familyContextCache = ctx;
  return ctx;
}

function synonymRe(synonyms) {
  if (!synonyms.length) return null;
  return phraseRe(synonyms.map(([a]) => a));
}

// PURE: the family claims findings in one file's prose lines.
export function familyFindings(rel, lines, ctx) {
  const p = rel.split("\\").join("/");
  if (FAMILY_EXEMPT.some((re) => re.test(p))) return [];
  const out = [];
  const add = (level, line, col, message) => out.push({ level, line, col, message });
  const blog = isBlogPost(p);
  const home = HOME_PAGES.some((re) => re.test(p));
  const prosy = /\.mdx?$/.test(p);
  const synRe = p.startsWith("docs/") && prosy ? synonymRe(ctx.synonyms) : null;
  const planSet = new Set(ctx.plans.map(([price, n]) => `${price}:${n}`));
  const tokenState = ctx.tokenState ?? "planned";
  lines.forEach((line, i) => {
    for (const m of line.matchAll(EIGHT_RE)) add("error", i + 1, m.index + 1, `product count "${m[0]}"; name no count of products (docs/messaging/copy-rules.md)`);
    for (const m of line.matchAll(COUNT_RE)) add("warn", i + 1, m.index + 1, `product count "${m[0]}"; family copy names no count of products`);
    for (const m of line.matchAll(FIRST_ONLY_RE)) add(blog || home ? "error" : "warn", i + 1, m.index + 1, `"first" or "only" claim "${m[0]}"; state the fact instead (value and uniqueness note, section 5)`);
    if (tokenState !== "live") for (const m of line.matchAll(AGENT_TOKEN_RE)) {
      add("error", i + 1, m.index + 1, `"${m[0]}" while ${AGENT_TOKEN_LINE} is ${tokenState}; say an agent will sign in with the ID agent token, or name the products that accept it today`);
    }
    if (home || blog) {
      for (const m of line.matchAll(FINANCE_RE)) {
        add("error", i + 1, m.index + 1, `${m[0]} on ${home ? "the home page" : "a blog post"}; the financial products stay on /products/ only`);
      }
    }
    if (planSet.size && /workflow requests?/i.test(line)) {
      for (const m of line.matchAll(PRICE_RE)) {
        const key = `${Number(m[1])}:${Number(m[2])}`;
        if (!planSet.has(key)) add("error", i + 1, m.index + 1, `price "${m[0].trim()}" differs from the family plans in family.claims.json (${ctx.plans.map(([a, b]) => `$${a} for ${b}`).join(", ")})`);
      }
    }
    if (!prosy) for (const m of line.matchAll(STATE_TYPED_RE)) add("warn", i + 1, m.index + 1, `state "${m[1]}" typed by hand; read it from family.json`);
    if (synRe) for (const m of line.matchAll(synRe)) {
      const term = ctx.synonyms.find(([a]) => a.toLowerCase() === m[0].toLowerCase())?.[1];
      add("warn", i + 1, m.index + 1, `glossary synonym "${m[0]}"; the family word is "${term}" (docs/messaging/glossary.md)`);
    }
  });
  return out;
}

// PURE: every finding in one file's text. `rel` decides which lists apply.
export function scanText(rel, text, ctx = familyContext()) {
  const blog = isBlogPost(rel);
  const allow = blog ? proseAllow(text) : new Set();
  const prose = /\.mdx?$/.test(rel) ? maskCode(text) : text;
  const lines = prose.split("\n");
  const findings = [];
  const add = (level, line, col, message) => findings.push({ level, line, col, message });

  lines.forEach((line, i) => {
    for (const t of TYPOGRAPHY) {
      for (const m of line.matchAll(t.re)) add("error", i + 1, m.index + 1, `${t.name}; use ${t.fix}`);
    }
    // Word lists run on prose only: an .astro or .ts file is mostly markup and code.
    if (!/\.mdx?$/.test(rel)) return;
    const lists = [
      [BANNED_RE, blog ? "error" : "warn", "banned word"],
      [SLOP_RE, blog ? "error" : "warn", "slop phrase"],
    ];
    if (blog) lists.push([CONDITIONAL_RE, "warn", "filler word, keep only if it carries weight"]);
    for (const [re, level, label] of lists) {
      for (const m of line.matchAll(re)) {
        if (allow.has(m[0].toLowerCase())) continue;
        add(level, i + 1, m.index + 1, `${label} "${m[0]}"`);
      }
    }
  });
  findings.push(...familyFindings(rel, lines, ctx));
  return findings;
}

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name === "dist" || name === ".vercel") continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(relative(ROOT, abs).split("\\").join("/"));
  }
  return out;
}

export function filesInScope(args) {
  const rels = args.length
    ? args.map((a) => relative(ROOT, resolve(a)).split("\\").join("/"))
    : walk(ROOT, []);
  return rels.filter((r) => !r.startsWith("..") && inScope(r) && existsSync(join(ROOT, r)));
}

function main() {
  const files = filesInScope(process.argv.slice(2));
  let errors = 0;
  let warns = 0;
  for (const rel of files) {
    for (const f of scanText(rel, readFileSync(join(ROOT, rel), "utf8"))) {
      if (f.level === "error") errors++;
      else warns++;
      console.error(`[prose:${f.level}] ${rel}:${f.line}:${f.col} ${f.message}`);
    }
  }
  const summary = `[prose] ${files.length} file(s), ${errors} error(s), ${warns} warning(s)`;
  if (errors > 0) {
    console.error(`${summary}. Rules and fixes: docs/WRITING_GUIDE.md`);
    process.exit(1);
  }
  console.log(summary);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
