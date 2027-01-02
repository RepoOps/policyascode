import { esc, markdown, when } from './html.js';
import { products } from './product.js';
import { cardNote } from './sections.js';
import { SECTION_TITLES } from './layout.js';
import type { Note, PanelSetting, PlanData } from './types.js';

// The shell of the page: the header, the menu, the folding cards and the detail dialog. Every word here is a heading; what the
// cards hold comes from the panels, and they read only the person's own plan data.

export interface Drawn {
  id: string;
  setting: PanelSetting;
  body: string;
}

/** Cards that start open. The rest open on a click, or when a link points into them. */
const OPEN = new Set(['burndown', 'timeline', 'start-next', 'for-a-person', 'working-now', 'changes', 'strategy', 'launch-list', 'by-product', 'owner-waiting']);

const badge = (p: PanelSetting): string => (p.new ? ' <span class="new-badge">New</span>' : '');

/** One panel as a folding card. */
export function card(x: Drawn, d: PlanData): string {
  const p = x.setting;
  const note = cardNote(x.id, d);
  return `<section class="panel ${p.place}" id="panel-${esc(p.id)}" data-title="${esc(p.title)}"><details class="doc fold"${p.custom || OPEN.has(x.id) || p.new ? ' open' : ''}><summary title="Click to open or close."><h2>${esc(p.title)}${badge(p)}</h2>${note ? `<span class="count">${esc(note)}</span>` : ''}</summary><div class="docbody">${x.body}</div></details></section>`;
}

/** The factory panels stand together in one card, each under its own heading. */
export function factoryCard(panels: readonly Drawn[]): string {
  return `<section id="factory"><div class="box-card"><h2>${SECTION_TITLES.factory}</h2><div class="grid2">${panels.map(({ setting: p, body }) => `<div class="panel ${p.place}" id="panel-${esc(p.id)}" data-title="${esc(p.title)}"><h3>${esc(p.title)}${badge(p)}</h3>${body}</div>`).join('')}</div></div></section>`;
}

export function noteCard(n: Note): string {
  return `<div class="panel note box-card" id="note-${esc(n.id)}"><h3>${esc(n.title)}</h3>${markdown(n.markdown)}</div>`;
}

/** The name the page carries: the one the layout gives, else the one product the accepted sources name. */
function pageTitle(d: PlanData): string {
  if (d.layout.title) return `${d.layout.title} master plan`;
  const products = [...new Set((d.sources ?? []).map((s) => s.product).filter((p) => p && p !== 'all'))];
  return products.length === 1 ? `${products[0]} master plan` : 'Master plan';
}

/** One button for each product, when there are two or more. The script hides the rows and changes of the others. */
function projects(d: PlanData): string {
  const list = products(d).filter((p) => p.key);
  if (list.length < 2) return '';
  const counts = list.map((p) => {
    const done = p.tasks.filter((t) => t.done).length;
    return `<p class="meta" data-product-only="${esc(p.name)}" hidden>${esc(p.name)}: ${done} of ${p.tasks.length} tasks done, ${p.tasks.length - done} open.</p>`;
  }).join('');
  return `<div class="proj" role="group" aria-label="Show one product or all"><button type="button" data-proj="" aria-pressed="true">All products</button>${list.map((p) => `<button type="button" data-proj="${esc(p.name)}" aria-pressed="false">${esc(p.name)}</button>`).join('')}</div>${counts}`;
}

/** The title and the head of the page: what it is, the commit it was built from, and the summary panel. */
export function header(d: PlanData, summary: Drawn | undefined): { title: string; html: string } {
  const title = esc(pageTitle(d));
  const built = d.commit ? `<p class="meta">Built from commit <code>${esc(d.commit.sha)}</code>${d.commit.subject ? ` (${esc(d.commit.subject)})` : ''}, ${when(d.commit.at)}<span data-built="${esc(d.commit.at)}"></span>.</p>` : '<p class="meta">Not built from a git commit: this folder has no history.</p>';
  const shared = d.share ? `<p class="meta">This is a shared copy. ${d.share.leftOut.length ? `Left out of it: ${esc(d.share.leftOut.join('; '))}.` : 'Nothing was left out of it.'}</p>` : '';
  const building = d.interview?.find((q) => q.label === 'What you are building')?.answer;
  const top = summary ? `<div class="panel" id="panel-summary" data-title="${esc(summary.setting.title)}"><h2 class="fam-h">${esc(summary.setting.title)}${badge(summary.setting)}</h2>${summary.body}</div>` : '';
  return { title, html: `<header class="top"><div class="wrap">
<h1>${title}</h1>
${built}${shared}
<p class="lede">Every task of the plan in one place, read from <code>openspec/changes/</code> by <code>policyascode plan page</code>, so it moves when a task is ticked.</p>
${building ? `<p class="lede">${esc(building)}</p>` : ''}
${top}
${projects(d)}
</div></header>` };
}

interface MenuGroup { id: string; name: string; open: boolean; count?: number; items: { href: string; label: string; count?: number }[] }

function groupsOf(d: PlanData, sections: readonly { id: string; panels: readonly Drawn[] }[], notes: readonly Note[]): MenuGroup[] {
  const item = (x: Drawn) => ({ href: `#panel-${x.setting.id}`, label: x.setting.title });
  const groups: MenuGroup[] = [];
  for (const s of sections) {
    if (s.id === 'factory') {
      const factory = { href: '#factory', label: 'Factory' };
      const start = groups.find((g) => g.name === SECTION_TITLES.readiness);
      if (start) start.items.push(factory);
      else groups.push({ id: 'readiness', name: SECTION_TITLES.readiness as string, open: true, items: [factory] });
    } else {
      // sections that carry one title share one group of the menu
      const name = SECTION_TITLES[s.id] ?? s.id;
      const same = groups.find((g) => g.name === name);
      if (same) same.items.push(...s.panels.map(item));
      else groups.push({ id: s.id, name, open: s.id !== 'plan' && s.id !== 'product', items: s.panels.map(item) });
    }
  }
  if (sections.some((s) => s.panels.some((x) => x.id === 'changes')) && d.changes.length) {
    const open = (id: string) => d.tasks.filter((t) => t.change === id && !t.done).length;
    groups.push({ id: 'by-plan', name: 'By plan', open: false, count: d.changes.length, items: d.changes.map((c) => ({ href: `#${c.id}`, label: c.title, count: open(c.id) })) });
  }
  if (notes.length) groups.push({ id: 'notes', name: SECTION_TITLES.notes as string, open: false, items: notes.map((n) => ({ href: `#note-${n.id}`, label: n.title })) });
  return groups;
}

export function menu(d: PlanData, sections: readonly { id: string; panels: readonly Drawn[] }[], notes: readonly Note[]): string {
  return `<nav id="menu" aria-label="Master plan sections">
<div class="menu-head"><b>Master plan</b><button type="button" class="icon" id="menu-hide" aria-label="Hide the menu" title="Hide the menu to read at full width">&#x2039;</button></div>
<label for="menu-find" class="sr">Find a section or a plan</label>
<input id="menu-find" type="search" placeholder="Find a section or a plan" autocomplete="off">
<div id="menu-groups">
${groupsOf(d, sections, notes).map((g) => `<details data-g="${esc(g.id)}"${g.open ? ' open' : ''}><summary>${esc(g.name)}${g.count ? ` <span class="n">${g.count}</span>` : ''}</summary><ul>${g.items.map((i) => `<li><a href="${esc(i.href)}" title="${esc(i.label)}"><span class="t">${esc(i.label)}</span>${i.count !== undefined ? `<span class="n" title="open tasks">${i.count}</span>` : ''}</a></li>`).join('')}</ul></details>`).join('\n')}
</div>
<p class="empty" id="menu-none" hidden>Nothing matches.</p>
</nav>`;
}

/** The dialog a click on a table row opens, filled by the page script from the row itself. */
export const dialog = '<div class="overlay" id="detail" hidden><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="detail-title"><div class="head"><h3 id="detail-title">Details</h3><button type="button" class="icon" id="detail-close" aria-label="Close">&#215;</button></div><dl id="detail-list"></dl></div></div>';
