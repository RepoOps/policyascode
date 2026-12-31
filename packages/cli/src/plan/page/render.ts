import { renderCustom } from './custom.js';
import { SECTION_TITLES } from './layout.js';
import { panelDef, REGISTRY } from './registry.js';
import { PANELS } from './panels.js';
import { card, dialog, factoryCard, header, menu, noteCard, type Drawn } from './shell.js';
import { css, PAGE_SCRIPT } from './style.js';
import type { PanelSetting, PlanData } from './types.js';

/** A panel the page can draw: a custom one, or a built in one by its id or a former id. */
const drawn = (p: PanelSetting): boolean => Boolean(p.custom) || Boolean(PANELS[panelDef(p.id)?.id ?? p.id]);
/** The panels about a person's sources, interview and draft are left off a page without them, so a plan built by hand looks as it did. */
const hasData = (d: PlanData, p: PanelSetting): boolean => {
  const needs = p.custom ? [] : (panelDef(p.id)?.needs ?? []);
  return (['sources', 'interview', 'strategy'] as const).every((k) => !needs.includes(k) || d[k] !== undefined);
};

/** The order of the sections of the page; a section a person adds in the layout follows these. */
export const SECTION_ORDER = ['setup', 'readiness', 'factory', 'added', 'queue', 'plan'];

/**
 * The master plan page, as one HTML file with no outside request. A pure function of the data: the same data gives the same
 * bytes, so a second build changes nothing. `embed` is placed before the closing body tag (the data block of a build).
 */
export function renderPage(d: PlanData, embed = ''): string {
  const L = d.layout;
  const shown: Drawn[] = L.panels.filter((p) => p.visible && drawn(p) && hasData(d, p)).map((p) => {
    const id = panelDef(p.id)?.id ?? p.id;
    return { id, setting: p, body: p.custom ? renderCustom(d, p.custom, p.id) : (PANELS[id] as (typeof PANELS)[string])(d, p) };
  });
  const summary = shown.find((x) => x.id === 'summary');
  const rest = shown.filter((x) => x !== summary);
  const sections = [...new Set([...SECTION_ORDER, ...rest.map((x) => x.setting.section)])]
    .map((id) => ({ id, panels: rest.filter((x) => x.setting.section === id) }))
    .filter((s) => s.panels.length);
  const body = sections.map((s) => (s.id === 'factory' ? factoryCard(s.panels) : `<section id="${s.id}">${s.panels.length > 1 ? '<div class="grid2">' : ''}${s.panels.map(card).join('')}${s.panels.length > 1 ? '</div>' : ''}</section>`)).join('\n');
  const notes = L.notes.length ? `<section id="notes"><h2>${SECTION_TITLES.notes}</h2><div class="grid2">${L.notes.map(noteCard).join('')}</div></section>` : '';
  const known = new Set(L.panels.map((p) => panelDef(p.id)?.id ?? p.id));
  const offered = REGISTRY.filter((p) => !known.has(p.id));
  const hidden = L.panels.filter((p) => !p.visible).length;
  const { title, html: top } = header(d, summary);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="generator" content="policyascode plan page">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${css(L.look)}
</style>
</head>
<body>
<a class="skip" href="#content">Skip to the page</a>
<button type="button" class="icon reopen" id="menu-show" aria-label="Show the menu">Menu</button>
<div class="shell">
${menu(d, sections, L.notes)}
<div class="page" id="content">
<div class="topbar"><button type="button" class="icon" id="menu-open" aria-label="Open the menu">Menu</button><b id="menu-where">Master plan</b></div>
${top}
<main class="wrap">
${body}
${notes}
</main>
<footer><div class="wrap">Written by <code>policyascode plan page</code> from <code>openspec/changes/</code>. It makes no request and needs no account. ${d.snapshot && d.hash ? `Snapshot <code>${d.snapshot}</code>, content hash <code>${d.hash}</code>. The data block at the end of this file holds the whole plan: <code>policyascode plan verify</code> checks it and <code>plan restore</code> rebuilds the source files from it.<br>` : ''}Layout version ${L.layoutVersion}, renderer version ${d.rendererVersion}.${hidden ? ` ${hidden} panel(s) hidden by <code>openspec/master-plan.layout.json</code>.` : ''}${offered.length ? ` New panels offered, not added: ${offered.map((p) => p.id).join(', ')}.` : ''}</div></footer>
</div>
</div>
${dialog}
<script>${PAGE_SCRIPT}</script>
${embed}</body>
</html>
`;
}
