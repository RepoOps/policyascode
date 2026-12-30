export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Escapes, then turns `code` spans into code elements. */
export const inline = (s: string): string => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
export const n0 = (n: number): string => Math.round(n).toLocaleString('en-US');
export const n1 = (n: number): string => (Math.round(n * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const usd = (n: number): string => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const when = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
export const empty = (msg: string): string => `<p class="empty">${inline(msg)}</p>`;
export const tile = (value: string, label: string, title = ''): string => `<div class="tile"${title ? ` title="${esc(title)}"` : ''}><b>${esc(value)}</b><span>${esc(label)}</span></div>`;

export interface Col {
  head: string;
  /** A number the column sorts by, when the cell is not plain text. */
  v?: number;
  html: string;
}

/** A table whose columns sort on click. Pure. */
export function table(heads: readonly string[], rows: readonly (readonly Col[])[], id: string): string {
  const th = heads.map((h) => `<th>${esc(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c) => `<td${c.v === undefined ? '' : ` data-v="${c.v}"`}>${c.html}</td>`).join('')}</tr>`).join('');
  return `<div class="tablewrap"><table class="sortable" id="${esc(id)}"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** The markdown a note may hold: paragraphs, `- ` lists, `#` headings and `code`. Everything else is shown as text. Pure. */
export function markdown(md: string): string {
  const out: string[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    if (list.length) out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join('')}</ul>`);
    para = [];
    list = [];
  };
  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    const l = raw.trim();
    const h = /^(#{1,3})\s+(.*)$/.exec(l);
    if (!l) flush();
    else if (h?.[2]) { flush(); out.push(`<h3>${inline(h[2])}</h3>`); }
    else if (l.startsWith('- ')) { if (para.length) flush(); list.push(l.slice(2)); }
    else { if (list.length) flush(); para.push(l); }
  }
  flush();
  return out.join('');
}
