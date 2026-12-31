import { renderCustom } from './custom.js';
import { SECTION_TITLES } from './layout.js';
import { panelDef, REGISTRY } from './registry.js';
import { esc, markdown } from './html.js';
import { PANELS } from './panels.js';
import { css, SORT_SCRIPT } from './style.js';
import type { PanelSetting, PlanData } from './types.js';

/** A panel the page can draw: a custom one, or a built in one by its id or a former id. */
const drawn = (p: PanelSetting): boolean => Boolean(p.custom) || Boolean(PANELS[panelDef(p.id)?.id ?? p.id]);
/** The panels about a person's sources, interview and draft are left off a page without them, so a plan built by hand looks as it did. */
const hasData = (d: PlanData, p: PanelSetting): boolean => {
  const needs = p.custom ? [] : (panelDef(p.id)?.needs ?? []);
  return (['sources', 'interview', 'strategy'] as const).every((k) => !needs.includes(k) || d[k] !== undefined);
};

const SECTION_ORDER = ['readiness', 'factory', 'plan'];

/** The mark on a panel an update added and the person has not looked at yet. Inline, so the page's style does not change. */
const NEW_BADGE = ' <span style="font-size:.7em;font-weight:600;border:1px solid currentColor;border-radius:4px;padding:0 .4em;vertical-align:middle">New</span>';

/**
 * The master plan page, as one HTML file with no outside request. A pure function of the data: the same data gives the same
 * bytes, so a second build changes nothing. `embed` is placed before the closing body tag (the data block of a build).
 */
export function renderPage(d: PlanData, embed = ''): string {
  const L = d.layout;
  const sections = [...new Set([...SECTION_ORDER, ...L.panels.map((p) => p.section)])];
  const body = sections.map((sec) => {
    const panels = L.panels.filter((p) => p.section === sec && p.visible && drawn(p) && hasData(d, p));
    if (!panels.length) return '';
    return `<section id="${esc(sec)}"><h2>${esc(SECTION_TITLES[sec] ?? sec)}</h2><div class="grid">${panels.map((p) => `<div class="panel ${p.place}" id="panel-${esc(p.id)}"><h3>${esc(p.title)}${p.new ? NEW_BADGE : ''}</h3>${p.custom ? renderCustom(d, p.custom, p.id) : (PANELS[panelDef(p.id)?.id ?? p.id] as (typeof PANELS)[string])(d, p)}</div>`).join('')}</div></section>`;
  }).join('\n');
  const notes = L.notes.length ? `<section id="notes"><h2>${SECTION_TITLES.notes}</h2><div class="grid">${L.notes.map((n) => `<div class="panel note" id="note-${esc(n.id)}"><h3>${esc(n.title)}</h3>${markdown(n.markdown)}</div>`).join('')}</div></section>` : '';
  const known = new Set(L.panels.map((p) => panelDef(p.id)?.id ?? p.id));
  const offered = REGISTRY.filter((p) => !known.has(p.id));
  const hidden = L.panels.filter((p) => !p.visible).length;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="generator" content="policyascode plan page">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Master plan</title>
<style>
${css(L.look)}
</style>
</head>
<body>
<main>
<p class="meta">Written by <code>policyascode plan page</code> from <code>openspec/changes/</code>. It makes no request and needs no account.</p>
<h1>Master plan</h1>
${body}
${notes}
<footer>${d.snapshot && d.hash ? `Snapshot <code>${esc(d.snapshot)}</code>, content hash <code>${esc(d.hash)}</code>. The data block at the end of this file holds the whole plan: <code>policyascode plan verify</code> checks it and <code>plan restore</code> rebuilds the source files from it.<br>` : ''}Layout version ${L.layoutVersion}, renderer version ${d.rendererVersion}.${hidden ? ` ${hidden} panel(s) hidden by <code>openspec/master-plan.layout.json</code>.` : ''}${offered.length ? ` New panels offered, not added: ${offered.map((p) => esc(p.id)).join(', ')}.` : ''}</footer>
</main>
<script>${SORT_SCRIPT}</script>
${embed}</body>
</html>
`;
}
