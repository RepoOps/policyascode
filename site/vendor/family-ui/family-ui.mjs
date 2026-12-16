// The four shared family components as plain HTML strings (wp-63-unified-messaging
// tasks 3.2 to 3.5): the family switcher, the works-with-the-family band, the run
// record badge and the agent path box, plus the family block of the five stages
// (version 4, wp-137-family-block), which shows a roster product's `also` entries
// as small links under it (version 5). The Astro components in
// src/components/family/ call these; the other family sites (Next.js, a plain HTML
// generator, a server-rendered registry) vendor this file and family-ui.css from
// https://promptreports.ai/family-ui/v1/ with scripts/family-ui-sync.mjs.
//
// Every state word and every link comes from /family.json: the sites and their
// jobs from `message.sites`, a state from a line, a join or a shared layer row
// named by a ref. A ref that is not in family.json throws, so a page never shows a
// state with no fact behind it. Specs: docs/messaging/family-components.md.
//
// No imports and no DOM, so it runs in Node, in a build step and in a browser.

export const FAMILY_UI_VERSION = "8";

const STATE_WORDS = {
  live: "Live",
  "switching on": "Switching on",
  built: "Built",
  merged: "Built",
  "partly built": "Partly built",
  "in the catalog": "Planned",
  planned: "Planned",
  proposed: "Proposed",
  sample: "Sample",
  "cannot tell": "Cannot tell",
};

const STATE_CLASS = { Live: "live", "Switching on": "on", Built: "built", "Partly built": "partly", Planned: "planned", Proposed: "proposed", Sample: "sample", "Cannot tell": "no" };

export function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The CSS name of a site: "AI Source of Truth" becomes "ai-source-of-truth". */
export function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** The display word for a family.json state. */
export function stateWord(state) {
  const w = STATE_WORDS[String(state || "").toLowerCase()];
  if (!w) throw new Error(`[family-ui] unknown state ${state}`);
  return w;
}

/**
 * The family.json state a ref names: "line:<id>", "shared:<row name>" or
 * "join:<from>><to>". Throws on a ref family.json does not hold.
 */
export function stateOf(family, ref) {
  const [kind, ...rest] = String(ref).split(":");
  const key = rest.join(":");
  let found;
  if (kind === "line") found = (family.lines || []).find((l) => l.id === key);
  else if (kind === "shared") found = (family.shared_layer || []).find((r) => r.name === key);
  else if (kind === "join") {
    const [from, to] = key.split(">");
    found = (family.joins || []).find((j) => j.from === from && j.to === to);
  }
  if (!found) throw new Error(`[family-ui] ${ref} is not in family.json`);
  return found.state;
}

/** A state chip. `word` is a display word (Live, Switching on, Built, Partly built, Planned, Proposed, Sample). */
export function chip(word) {
  const cls = STATE_CLASS[word];
  if (!cls) throw new Error(`[family-ui] unknown state word ${word}`);
  return `<span class="fui-st fui-st-${cls}">${esc(word)}</span>`;
}

function sites(family) {
  const list = family.message && family.message.sites;
  if (!Array.isArray(list) || !list.length) throw new Error("[family-ui] family.json has no message.sites");
  return list;
}

function site(family, name) {
  const s = sites(family).find((x) => x.name === name);
  if (!s) throw new Error(`[family-ui] ${name} is not in message.sites`);
  return s;
}

function dot(name) {
  return `<i class="fui-dot" style="background:var(--fui-c-${slug(name)})" aria-hidden="true"></i>`;
}

/**
 * The sites the family bar shows that are not stages (message.bar_also, wp-202 7.1:
 * policyascode, the free way in), each right after the site it names. Empty for a
 * family.json from before the list, so an older copy renders as it did.
 */
function barAlso(family) {
  const list = family.message && family.message.bar_also;
  return Array.isArray(list) ? list.filter((x) => x && x.name && /^https:\/\//.test(x.site || "")) : [];
}

/**
 * The family switcher: a thin bar above the site's own header that links every
 * family site and marks this one. `here` is this site's name in message.sites.
 */
export function familySwitcher(family, here) {
  site(family, here);
  const also = barAlso(family);
  const bar = sites(family).flatMap((s) => [s, ...also.filter((x) => x.after === s.name)]);
  const links = bar.map((s) => {
    const cur = s.name === here;
    return `<a href="${esc(s.site)}"${cur ? ' class="here" aria-current="page"' : ""}>${dot(s.name)}${esc(s.name)}</a>`;
  }).join("");
  return `<nav class="fui fui-switcher" aria-label="PromptReports family"><b>PromptReports family</b><span class="fui-sites">${links}</span><span class="fui-acct">One sign-in: PromptReports ID</span></nav>`;
}

/**
 * The sign-in line under the band (wp-92-id-front-door task 3.2): one sentence on
 * PromptReports ID from message.signin_line, a link to the ID page, and one chip for
 * people and one for agents, each read from its ref. Empty when family.json has no
 * signin_line, so a site that pulled an older family.json still renders.
 */
export function signinLine(family) {
  const s = family.message && family.message.signin_line;
  if (!s) return "";
  const part = (who, ref) => `<span class="fui-who">${esc(who)} ${chip(stateWord(stateOf(family, ref)))}</span>`;
  return `<p class="fui-signin">${esc(s.text)} <a href="${esc(s.href)}">${esc(s.link_text)}</a>${part("People", s.people)}${part("Agents", s.agents)}</p>`;
}

/**
 * The works-with-the-family band: what this site takes in and what it hands on,
 * then the sign-in line. Each item is { from or to: a site name, what: one
 * sentence, ref: a family.json ref, note? }.
 */
export function familyBand(family, { here, takesIn = [], handsOn = [] }) {
  const me = site(family, here);
  const item = (name, x) => {
    if (!sites(family).some((s) => s.name === name)) throw new Error(`[family-ui] band item ${name} is not in message.sites`);
    const word = stateWord(stateOf(family, x.ref));
    return `<li><span class="fui-who">${dot(name)}${esc(name)} ${chip(word)}</span>${esc(x.what)}${x.note ? ` <span class="fui-fine">${esc(x.note)}</span>` : ""}</li>`;
  };
  return `<section class="fui fui-band" aria-label="Works with the family"><div class="fui-bh"><span class="fui-lbl">Works with the family</span>${esc(me.name)}<span class="fui-fine fui-from">States from family.json, checked ${esc(family.checked_at)}</span></div>` +
    `<div class="fui-bb"><div class="fui-col"><h3>What it takes in</h3><ul>${takesIn.map((x) => item(x.from, x)).join("")}</ul></div>` +
    `<div class="fui-mid"><b>${esc(me.name)}</b><small>${esc(me.beat)}</small></div>` +
    `<div class="fui-col"><h3>What it hands on</h3><ul>${handsOn.map((x) => item(x.to, x)).join("")}</ul></div></div>${signinLine(family)}</section>`;
}

/**
 * The family block (wp-137-family-block, RepoOps ledger LDG-2170): the five stages in
 * the same words on every site's footer and pricing page. The stages are the beats in
 * message.sites ("Work: code" is the stage Work, part code), in the order the sites
 * are listed. It marks this site's stage, and links a site only while its
 * products[].status is live (the hub, the roster's company, always links). `here` may
 * be a roster product with no beat (15 Minute Markets, StockGaines): then no stage is
 * marked and one line says the site sits outside them. `signin: false` drops the
 * sign-in line, for a site with no PromptReports ID client. A roster product's `also`
 * entries (Evidence Rooms under AI Source of Truth) show as small links under that
 * site, linked while the site is; they add no stage and no site.
 *
 * Version 8 (owner, 2026-12-16): with message.start_box in family.json, an unnumbered box
 * comes before the five stages and holds what comes before any of them (policyascode and
 * PromptReports ID), and every entry shows its `says`, one or two words, under its name.
 * `here` may then be an entry of that box. With no start_box it renders as version 7 did.
 */
export function familyStages(family, { here, signin = true }) {
  const list = sites(family);
  const roster = family.roster || {};
  const company = roster.company && roster.company.name;
  const start = startBox(family);
  const starts = start ? start.sites.map((s) => s.name) : [];
  const known = new Set([...list.map((s) => s.name), ...starts, ...(start ? list.flatMap((s) => alsoOf(family, s).map((a) => a.name)) : []), ...(roster.products || []).map((p) => p.name), company].filter(Boolean));
  if (!known.has(here)) throw new Error(`[family-ui] ${here} is not in message.sites or the roster`);
  const stages = [];
  for (const s of list) {
    if (!s.beat) throw new Error(`[family-ui] ${s.name} has no beat`);
    const [stage, part = ""] = s.beat.split(":").map((x) => x.trim());
    let row = stages.find((r) => r.stage === stage);
    if (!row) stages.push((row = { stage, sites: [] }));
    row.sites.push({ s, part });
  }
  const product = (name) => (family.products || []).find((p) => p.name === name);
  // Version 8: one row per name, its words under it, and an also entry as a row of its own.
  const line8 = (x, linked, state) => `<span class="fui-site">${dot(x.name)}${linked ? `<a href="${esc(x.site)}">${esc(x.name)}</a>` : `<span>${esc(x.name)}${state ? ` ${chip(stateWord(state))}` : ""}</span>`}${x.says ? `<small>${esc(x.says)}</small>` : ""}${x.name === here ? '<span class="fui-here">This site</span>' : ""}</span>`;
  const row = (s) => {
    const p = product(s.name);
    const linked = s.name === company || Boolean(p && p.status === "live");
    return line8(s, linked, p && p.status) + alsoOf(family, s).map((a) => line8(a, linked)).join("");
  };
  const entry = ({ s, part }) => {
    if (start) return row(s);
    const p = product(s.name);
    const linked = s.name === company || (p && p.status === "live");
    const name = linked ? `<a href="${esc(s.site)}">${esc(s.name)}</a>` : `<span>${esc(s.name)}</span>${p ? ` ${chip(stateWord(p.status))}` : ""}`;
    const extra = alsoOf(family, s).map((a) => ` <small class="fui-also">${linked ? `<a href="${esc(a.site)}">${esc(a.name)}</a>` : esc(a.name)}</small>`).join("");
    return `<span class="fui-site">${dot(s.name)}${name}${part ? ` <small>${esc(part)}</small>` : ""}${s.name === here ? ' <span class="fui-here">This site</span>' : ""}${extra}</span>`;
  };
  const items = stages.map((r) => {
    const cur = r.sites.some((x) => x.s.name === here || (start && alsoOf(family, x.s).some((a) => a.name === here)));
    return `<li${cur ? ' class="here" aria-current="step"' : ""}><b>${esc(r.stage)}</b>${r.sites.map(entry).join("")}</li>`;
  }).join("");
  const fl = family.message.family_line;
  const line = fl && fl.status === "approved" ? `<span>${esc(fl.text)}</span>` : "";
  const first = start ? `<li class="fui-start${starts.includes(here) ? ' here" aria-current="step' : ""}"><b>${esc(start.name)}</b><p class="fui-why">${esc(start.text)}</p>${start.sites.map((s) => line8(s, true)).join("")}</li>` : "";
  const also = start ? list.flatMap((s) => alsoOf(family, s).map((a) => a.name)) : [];
  const outside = list.some((s) => s.name === here) || starts.includes(here) || also.includes(here) ? "" : `<p class="fui-fine fui-outside">${esc(here)} is part of the PromptReports family and sits outside these five stages.</p>`;
  return `<section class="fui fui-stages${start ? " fui-six" : ""}" aria-label="PromptReports family stages"><div class="fui-sh"><span class="fui-lbl">PromptReports family</span>${line}</div><ol>${first}${items}</ol>${outside}${signin ? signinLine(family) : ""}</section>`;
}

/**
 * The box before the five stages (message.start_box): { name, text, sites: [{ name, site,
 * says }] }. Null when family.json has none, or when an entry lacks a name or an https site.
 */
function startBox(family) {
  const b = family.message && family.message.start_box;
  if (!b || !b.name || !Array.isArray(b.sites) || !b.sites.length) return null;
  return b.sites.every((x) => x && x.name && /^https:\/\//.test(x.site || "")) ? b : null;
}

/**
 * The `also` entries ({ name, site }) of the roster product that matches a
 * message.sites entry by site or by name. Empty when the roster has none, so a
 * family.json from before the roster carried `also` renders as it did.
 */
function alsoOf(family, s) {
  const p = ((family.roster && family.roster.products) || []).find((r) => r.site === s.site || r.name === s.name);
  return p && Array.isArray(p.also) ? p.also.filter((a) => a && a.name && /^https:\/\//.test(a.site || "")) : [];
}

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * The run record badge. With a record ({ digest, workflow, run }) it shows the
 * digest and links its verify page on AI Source of Truth; with none it shows the
 * word "sample" and links an example record.
 */
export function recordBadge({ record = null, workflow = "", sampleHref, registry = "https://aisourceoftruth.com" } = {}) {
  if (record) {
    if (!HEX64.test(record.digest || "")) throw new Error("[family-ui] a record badge needs a 64 hex digest");
    const href = `${registry}/r/${record.digest}`;
    return `<a class="fui fui-badge" href="${esc(href)}" rel="noopener"><span class="fui-a">Run record</span><span class="fui-b">${esc(record.workflow || workflow)}${record.run ? ` <span>run ${esc(record.run)}</span>` : ""} <span>sha256:${esc(record.digest.slice(0, 12))}</span></span><span class="fui-c">Verify</span></a>`;
  }
  if (!sampleHref) throw new Error("[family-ui] a sample badge needs sampleHref, an example record");
  return `<a class="fui fui-badge fui-sample" href="${esc(sampleHref)}"><span class="fui-a">Run record</span><span class="fui-b">${esc(workflow)} <span>sample</span></span><span class="fui-c">See an example</span></a>`;
}

/**
 * The agent path box: this site's MCP URL and llms.txt, the family endpoint and a
 * first call, from message.sites and message.family_mcp.
 */
export function agentPathBox(family, { here, title = "For agents and coding assistants" }) {
  const me = site(family, here);
  const fm = family.message.family_mcp;
  if (!fm || !/^https:\/\//.test(fm.url || "")) throw new Error("[family-ui] family.json has no message.family_mcp");
  const fmState = stateWord(stateOf(family, `line:${fm.line}`));
  const row = (label, value, state, note) => `<tr><th scope="row">${esc(label)}</th><td>${value}${note ? `<div class="fui-fine">${esc(note)}</div>` : ""}</td><td>${state ? chip(state) : ""}</td></tr>`;
  const link = (u) => `<a href="${esc(u)}"><code>${esc(u)}</code></a>`;
  const rows = [];
  if (me.mcp && me.mcp !== fm.url) rows.push(row("MCP", link(me.mcp), null, `${me.name}'s own server`));
  rows.push(row("llms.txt", link(me.llms), null));
  rows.push(row(me.mcp === fm.url ? "MCP" : "Family MCP", link(fm.url), fmState, "Every family workflow through one server; sign in with PromptReports ID"));
  rows.push(row("Install", `<code>${esc(fm.install)}</code>`, null));
  rows.push(row("First call", `<code>${esc(fm.first_call)}</code>`, null));
  return `<section class="fui fui-agent" aria-label="Agent path"><div class="fui-xh"><span class="fui-lbl">Agent path</span><b>${esc(title)}</b></div><table>${rows.join("")}</table></section>`;
}

/** Every URL a component can link, for a link check: the sites, their llms.txt and MCP URLs, and the family endpoint. */
export function familyLinks(family) {
  const out = new Set();
  for (const s of sites(family)) {
    out.add(s.site);
    out.add(s.llms);
    if (s.mcp) out.add(s.mcp);
    for (const a of alsoOf(family, s)) out.add(a.site);
  }
  for (const x of barAlso(family)) out.add(x.site);
  for (const x of (startBox(family) || { sites: [] }).sites) out.add(x.site);
  if (family.message.family_mcp) out.add(family.message.family_mcp.url);
  if (family.message.signin_line) out.add(family.message.signin_line.href);
  return [...out];
}

// ---------- The org menu (wp-82-family-org-pivot task 2.5) ----------
//
// One menu in a family site's signed-in header that lists the person's orgs and
// switches at PromptReports ID. The site passes the `orgs` claim it got at sign-in
// (scope `orgs`: every org the person belongs to, as { id, name, role }) and the
// org its session holds. Each other org links to the ID's switch page with that
// org selected; the person confirms the switch there, and the ID tells every
// family site the session signed into. Opening the link changes nothing. A site
// shows the menu only while its own org switch receiver is on. Contract:
// promptcompute.ai docs/promptreports-id.md, "Switching org".

export const ID_ORIGIN = "https://accounts.promptreports.ai";
const ORG_ID = /^org_[0-9a-z]{26}$/;
const isOrgId = (x) => typeof x === "string" && ORG_ID.test(x);

/**
 * The ID's switch page: /switch-org?return_to=<returnTo>[&org=<org id>]. `returnTo`
 * must be an absolute https URL on the calling site; the ID ignores any other.
 * `auto` (wp-91, a page that only shows data): the ID switches a member without
 * asking and returns to returnTo with switched_org=<org id>; it needs an org.
 */
export function switchOrgUrl({ returnTo, org = null, idOrigin = ID_ORIGIN, auto = false } = {}) {
  if (auto && org === null) throw new Error("[family-ui] an automatic switch needs an org");
  let back;
  try {
    back = new URL(String(returnTo));
  } catch {
    throw new Error("[family-ui] the org menu needs returnTo, an absolute https URL");
  }
  if (back.protocol !== "https:") throw new Error("[family-ui] returnTo must be https");
  if (org !== null && !isOrgId(org)) throw new Error(`[family-ui] ${org} is not an org id`);
  const u = new URL("/switch-org", idOriginOf(idOrigin));
  u.searchParams.set("return_to", back.href);
  if (org !== null) u.searchParams.set("org", org);
  if (auto) u.searchParams.set("auto", "1");
  return u.href;
}

/** The ID origin a link goes to: https, or http only on localhost for local runs. */
function idOriginOf(value) {
  let u;
  try {
    u = new URL(String(value));
  } catch {
    throw new Error("[family-ui] idOrigin must be an absolute URL");
  }
  const local = u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  if (u.protocol !== "https:" && !local) throw new Error("[family-ui] idOrigin must be https");
  return u.origin;
}

const ROLE_WORDS = Object.assign(Object.create(null), { owner: "Owner", admin: "Admin", billing_admin: "Billing admin", member: "Member", approver: "Approver", auditor: "Auditor", developer: "Developer", policy_editor: "Policy editor" });

/** The display word for a role; an unknown role shows as itself only when it looks like a role name. */
function roleWord(role) {
  if (!role) return "";
  if (ROLE_WORDS[role]) return ROLE_WORDS[role];
  return typeof role === "string" && /^[a-z][a-z_]{0,31}$/.test(role) ? role : "";
}

/**
 * What the org menu shows, for both forms: the active org's name, one item per org
 * (the active one has no link), and the link to the ID's switch page.
 */
export function orgMenuModel({ orgs = [], activeOrgId = null, returnTo, idOrigin = ID_ORIGIN } = {}) {
  if (!Array.isArray(orgs)) throw new Error("[family-ui] orgs must be the orgs claim, a list");
  const seen = new Set();
  const items = orgs.map((o) => {
    if (!o || !isOrgId(o.id) || typeof o.name !== "string" || !o.name.trim()) throw new Error("[family-ui] each org needs an org id and a name");
    if (seen.has(o.id)) throw new Error(`[family-ui] ${o.id} is listed twice`);
    seen.add(o.id);
    const current = o.id === activeOrgId;
    const role = roleWord(o.role);
    return { id: o.id, name: o.name.trim(), role, current, href: current ? null : switchOrgUrl({ returnTo, org: o.id, idOrigin }) };
  });
  const active = items.find((i) => i.current);
  return {
    label: active ? active.name : items.length ? "Choose an org" : "No org",
    items,
    allHref: switchOrgUrl({ returnTo, idOrigin }),
    allText: "All orgs at PromptReports ID",
  };
}

/** The org menu as HTML. A <details> element, so it opens and every link works with no script. */
export function orgMenu(opts) {
  const m = orgMenuModel(opts);
  // React's server render escapes ' as &#x27;; doing the same keeps the two forms byte for byte equal.
  const e = (x) => esc(x).replace(/'/g, "&#x27;");
  const item = (i) => {
    const role = i.role ? `<span class="fui-fine">${e(i.role)}</span>` : "";
    return i.current
      ? `<li><span class="fui-org" aria-current="true">${e(i.name)}${role}</span></li>`
      : `<li><a class="fui-org" href="${e(i.href)}">${e(i.name)}${role}</a></li>`;
  };
  return `<details class="fui fui-orgmenu"><summary><span class="fui-lbl">Org</span><b>${e(m.label)}</b></summary>` +
    `<div class="fui-orgpop"><ul aria-label="Your orgs">${m.items.map(item).join("")}</ul><a class="fui-orgall" href="${e(m.allHref)}">${e(m.allText)}</a></div></details>`;
}

// ---------- The account and org control (wp-91-org-context task 3.1) ----------
//
// One control at the top left of every family site and of the ID itself. Closed it
// shows the active org's logo or initial, its name, and the signed-in email, so a
// person always knows which account and which org a page acts for. Open it lists
// the account's orgs with slug and role, any other signed-in accounts by email, and
// two separate actions: "Switch org" (the ID's switch page) and "Use another
// account" (the ID's account page). It takes the place of orgMenu() in a header;
// orgMenu() stays for sites that already render it.
//
// Inputs come from the ID session: `email` (scope email), `orgs` (scope orgs, each
// { id, name, role, slug?, logo? }) and the org the site's session holds. A logo is
// used only when it is an absolute https URL; otherwise the org's initial shows.
// The ID pages it links: promptcompute.ai docs/promptreports-id.md, "Account and org
// context".

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

function httpsUrl(value, what) {
  let u;
  try {
    u = new URL(String(value));
  } catch {
    throw new Error(`[family-ui] ${what} must be an absolute https URL`);
  }
  if (u.protocol !== "https:") throw new Error(`[family-ui] ${what} must be https`);
  return u;
}

function checkEmail(email) {
  if (typeof email !== "string" || !EMAIL.test(email.trim())) throw new Error("[family-ui] the account control needs the signed-in email");
  return email.trim();
}

/** The first letter or digit of a name, upper case, for an org with no logo. */
export function orgInitial(name) {
  const m = String(name || "").match(/[\p{L}\p{N}]/u);
  return m ? m[0].toUpperCase() : "?";
}

/**
 * The ID's account page: /use-another-account?return_to=<returnTo>[&login_hint=<email>].
 * With a hint it offers that account first. The person signs in there and comes back.
 */
export function useAnotherAccountUrl({ returnTo, loginHint = null, idOrigin = ID_ORIGIN } = {}) {
  const back = httpsUrl(returnTo, "returnTo");
  const u = new URL("/use-another-account", idOriginOf(idOrigin));
  u.searchParams.set("return_to", back.href);
  if (loginHint !== null) u.searchParams.set("login_hint", checkEmail(loginHint));
  return u.href;
}

/**
 * The ID's access request page: /request-access?org=<org id>&return_to=<returnTo>.
 * It answers the same whether or not the org exists.
 */
export function requestAccessUrl({ org, returnTo, idOrigin = ID_ORIGIN } = {}) {
  if (!isOrgId(org)) throw new Error(`[family-ui] ${org} is not an org id`);
  const back = httpsUrl(returnTo, "returnTo");
  const u = new URL("/request-access", idOriginOf(idOrigin));
  u.searchParams.set("org", org);
  u.searchParams.set("return_to", back.href);
  return u.href;
}

function safeLogo(value) {
  if (!value) return null;
  try {
    return httpsUrl(value, "a logo").href;
  } catch {
    return null;
  }
}

/**
 * What the account and org control shows, for both forms. `accounts` lists the other
 * accounts signed in on this browser ({ email }); the ID keeps one today, so most
 * sites pass none.
 */
export function accountMenuModel({ email, orgs = [], activeOrgId = null, accounts = [], returnTo, idOrigin = ID_ORIGIN } = {}) {
  const me = checkEmail(email);
  if (!Array.isArray(orgs)) throw new Error("[family-ui] orgs must be the orgs claim, a list");
  if (!Array.isArray(accounts)) throw new Error("[family-ui] accounts must be a list");
  const seen = new Set();
  const items = orgs.map((o) => {
    if (!o || !isOrgId(o.id) || typeof o.name !== "string" || !o.name.trim()) throw new Error("[family-ui] each org needs an org id and a name");
    if (seen.has(o.id)) throw new Error(`[family-ui] ${o.id} is listed twice`);
    seen.add(o.id);
    if (o.slug !== undefined && o.slug !== null && (typeof o.slug !== "string" || !SLUG.test(o.slug))) throw new Error(`[family-ui] ${o.slug} is not an org slug`);
    const name = o.name.trim();
    const logo = safeLogo(o.logo);
    const current = o.id === activeOrgId;
    const role = roleWord(o.role);
    return {
      id: o.id,
      name,
      slug: o.slug || "",
      role,
      current,
      mark: logo ? { logo } : { initial: orgInitial(name) },
      href: current ? null : switchOrgUrl({ returnTo, org: o.id, idOrigin }),
    };
  });
  const others = [];
  for (const a of accounts) {
    const addr = checkEmail(a && a.email);
    const key = addr.toLowerCase();
    if (key === me.toLowerCase() || others.some((x) => x.email.toLowerCase() === key)) continue;
    others.push({ email: addr, href: useAnotherAccountUrl({ returnTo, loginHint: addr, idOrigin }) });
  }
  const active = items.find((i) => i.current) || null;
  return {
    email: me,
    label: active ? active.name : items.length ? "Choose an org" : "No org",
    mark: active ? active.mark : { initial: "?" },
    line: active && active.role ? `${me} · ${active.role}` : me,
    orgs: items,
    accounts: others,
    switchHref: switchOrgUrl({ returnTo, idOrigin }),
    switchText: "Switch org",
    anotherHref: useAnotherAccountUrl({ returnTo, idOrigin }),
    anotherText: "Use another account",
  };
}

// React's server render escapes ' as &#x27; and closes a void element with "/>";
// doing the same keeps the two forms byte for byte equal.
const ea = (x) => esc(x).replace(/'/g, "&#x27;");

function markHtml(mark) {
  return mark.logo
    ? `<img class="fui-mark" src="${ea(mark.logo)}" alt=""/>`
    : `<span class="fui-mark" aria-hidden="true">${ea(mark.initial)}</span>`;
}

/** The second line of an org in the open control: slug and role. */
export function orgSubline(i) {
  return [i.slug, i.role].filter(Boolean).join(" · ");
}

/** The account and org control as HTML. A <details> element, so it opens and every link works with no script. */
export function accountMenu(opts) {
  const m = accountMenuModel(opts);
  const org = (i) => {
    const sub = orgSubline(i);
    const inner = `${markHtml(i.mark)}<span class="fui-who"><b>${ea(i.name)}</b>${sub ? `<span>${ea(sub)}</span>` : ""}</span>`;
    return i.current
      ? `<li><span class="fui-org" aria-current="true">${inner}</span></li>`
      : `<li><a class="fui-org" href="${ea(i.href)}">${inner}</a></li>`;
  };
  const others = m.accounts.length
    ? `<p class="fui-lbl">Other accounts</p><ul aria-label="Other accounts">${m.accounts.map((a) => `<li><a class="fui-acct" href="${ea(a.href)}">${ea(a.email)}</a></li>`).join("")}</ul>`
    : "";
  return `<details class="fui fui-acctmenu"><summary>${markHtml(m.mark)}<span class="fui-who"><b>${ea(m.label)}</b><span>${ea(m.line)}</span></span></summary>` +
    `<div class="fui-acctpop"><p class="fui-lbl">Orgs for ${ea(m.email)}</p><ul aria-label="Your orgs">${m.orgs.map(org).join("")}</ul>` +
    `<a class="fui-acctact" href="${ea(m.switchHref)}">${ea(m.switchText)}</a>${others}` +
    `<a class="fui-acctact" href="${ea(m.anotherHref)}">${ea(m.anotherText)}</a></div></details>`;
}

// ---------- When the URL's org is not the active org (wp-91 tasks 2.2 and 4.2) ----------
//
// One answer for every family site and the ID when an org page's URL names an org
// that is not the session's active org. The site says what it knows; the model picks
// the row of the table in openspec/changes/wp-91-org-context/design.md:
//
//   member of the URL's org, page only shows data    "switch": redirect to `href`; the ID
//                                                    switches and comes back with
//                                                    switched_org=<org id>
//   member of the URL's org, page changes something  "ask": a page that asks first
//   another signed-in account is a member            "other_account": "Open as <email>"
//   none of these                                    "not_member": names the account, offers
//                                                    another account and a request for
//                                                    access; reads the same whether or not
//                                                    the org exists
//
// `urlOrg` is { id, name? }: the name shows only to a member. `otherAccounts` lists the
// other signed-in accounts that are members of the URL's org. `status` is the HTTP
// status to answer with: one value per row, so a non-member learns nothing from it.

export function orgMismatchModel({ email, urlOrg, activeOrg = null, member = false, otherAccounts = [], changes = false, returnTo, idOrigin = ID_ORIGIN } = {}) {
  const me = checkEmail(email);
  if (!urlOrg || !isOrgId(urlOrg.id)) throw new Error("[family-ui] the mismatch page needs the URL's org id");
  httpsUrl(returnTo, "returnTo");
  if (member) {
    if (!changes) return { kind: "switch", status: 302, href: switchOrgUrl({ returnTo, org: urlOrg.id, idOrigin, auto: true }) };
    const name = typeof urlOrg.name === "string" && urlOrg.name.trim() ? urlOrg.name.trim() : "this org";
    const here = activeOrg && typeof activeOrg.name === "string" && activeOrg.name.trim() ? activeOrg.name.trim() : null;
    return {
      kind: "ask",
      status: 200,
      title: `This page is for ${name}`,
      body: here ? `You are in ${here} as ${me}. Switch to ${name} to use this page?` : `You are signed in as ${me}. Switch to ${name} to use this page?`,
      actions: [{ text: `Switch to ${name}`, href: switchOrgUrl({ returnTo, org: urlOrg.id, idOrigin }), primary: true }],
    };
  }
  const list = Array.isArray(otherAccounts) ? otherAccounts : [];
  const other = list
    .map((a) => (a && typeof a.email === "string" ? a.email.trim() : ""))
    .find((x) => EMAIL.test(x) && x.toLowerCase() !== me.toLowerCase());
  if (other) {
    return {
      kind: "other_account",
      status: 403,
      title: "Your other account can open this page",
      body: `You are signed in as ${me}, which cannot open this page. ${other} is also signed in here and can.`,
      actions: [{ text: `Open as ${other}`, href: useAnotherAccountUrl({ returnTo, loginHint: other, idOrigin }), primary: true }],
    };
  }
  return {
    kind: "not_member",
    status: 403,
    title: "This account cannot open this page",
    body: `You are signed in as ${me}. If you use another account for this work, sign in with it. Otherwise ask an owner of the org for access.`,
    actions: [
      { text: "Use another account", href: useAnotherAccountUrl({ returnTo, idOrigin }), primary: true },
      { text: "Request access", href: requestAccessUrl({ org: urlOrg.id, returnTo, idOrigin }), primary: false },
    ],
  };
}

/** The mismatch page body as HTML, for the "ask", "other_account" and "not_member" answers. */
export function orgMismatch(opts) {
  const m = orgMismatchModel(opts);
  if (m.kind === "switch") throw new Error("[family-ui] a read page switches: redirect to the model's href instead of rendering");
  const acts = m.actions.map((a) => `<a class="fui-mmact${a.primary ? " fui-primary" : ""}" href="${ea(a.href)}">${ea(a.text)}</a>`).join("");
  return `<section class="fui fui-mismatch"><h1>${ea(m.title)}</h1><p>${ea(m.body)}</p><div class="fui-mmacts">${acts}</div></section>`;
}

/**
 * The org the ID switched to on the way back from a read page: the return URL's
 * switched_org parameter, or null. A site shows switchedNotice() only when it equals
 * the org its session now holds.
 */
export function switchedOrgFrom(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  const v = u.searchParams.get("switched_org");
  return isOrgId(v) ? v : null;
}

/** "Switched to <org>." after an automatic switch on a read page. */
export function switchedNotice({ orgName }) {
  if (typeof orgName !== "string" || !orgName.trim()) throw new Error("[family-ui] the notice needs the org name");
  return `<p class="fui fui-notice" role="status">Switched to <b>${ea(orgName.trim())}</b>.</p>`;
}
