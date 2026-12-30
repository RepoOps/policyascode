import type { Look } from './types.js';

const FONTS: Record<Look['font'], string> = {
  system: '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
};

/** The page's style, with the look of the layout filled in. Every value from the layout is checked before it gets here. */
export function css(look: Look): string {
  const pad = look.density === 'compact' ? 10 : 18;
  return `:root{--accent:${look.accent};--pad:${pad}px}
*{box-sizing:border-box}
body{margin:0;background:#f7f7f3;color:#1d1d1a;font:15px/1.55 ${FONTS[look.font]}}
main{max-width:1080px;margin:0 auto;padding:36px 20px 80px}
h1{font-size:28px;line-height:1.2;margin:0 0 8px}h2{font-size:20px;margin:36px 0 10px}h3{font-size:14px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.05em;color:#5f5d55}
.meta{color:#5f5d55;font-size:13px}.lede{color:#3d3c37}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--pad)}
.panel{background:#fff;border:1px solid #e4e4de;border-radius:6px;padding:var(--pad);grid-column:span 2;min-width:0}.panel.half{grid-column:span 1}
@media(max-width:760px){.panel.half{grid-column:span 2}}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.tile{border:1px solid #e4e4de;border-radius:6px;padding:10px 12px}.tile b{display:block;font-size:24px;line-height:1.2}.tile span{font-size:12px;color:#5f5d55}
.bar{display:flex;height:10px;border-radius:5px;overflow:hidden;background:#e4e4de;margin:8px 0}.bar span{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:#3d3c37}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:5px 8px;border-top:1px solid #efefe9;vertical-align:top}
th{font-weight:600;color:#5f5d55;cursor:pointer;white-space:nowrap}th[aria-sort]::after{content:" \\25B4"}th[aria-sort=descending]::after{content:" \\25BE"}
.tablewrap{overflow-x:auto}
.empty{color:#5f5d55;font-style:normal;border:1px dashed #c9c9c0;border-radius:6px;padding:12px}
.chart{width:100%;height:auto}.chart .grid{stroke:#e4e4de}.chart .axis{font-size:10px;fill:#5f5d55}.chart .added{fill:#2a5d9f}.chart .finished{fill:var(--accent)}
.key{font-size:12px;color:#3d3c37;margin-top:4px}.key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 5px 0 12px}
code{font-size:12px;background:#eef2f5;padding:1px 4px;border-radius:3px}
.chip{display:inline-block;border:1px solid #d6d6cf;border-radius:10px;padding:0 7px;font-size:11px}
details{border-top:1px solid #efefe9;padding:6px 0}summary{cursor:pointer;font-weight:600}
.tasks{list-style:none;padding:0;margin:6px 0}.tasks li{display:flex;gap:8px;padding:3px 0}.tasks li.done{color:#5f5d55}
.box{flex:0 0 16px;height:16px;border:1.5px solid #8b8a82;border-radius:3px;text-align:center;line-height:13px;font-size:11px}.tasks li.done .box{background:var(--accent);border-color:var(--accent);color:#fff}
.note p{margin:6px 0}.note ul{margin:6px 0;padding-left:20px}
footer{margin-top:40px;color:#5f5d55;font-size:12px}`;
}

/** Sorts a table by the column clicked. Plain script, no library; numbers sort by data-v when a cell has one. */
export const SORT_SCRIPT = `document.querySelectorAll('table.sortable').forEach(function(t){t.querySelectorAll('th').forEach(function(h,i){h.addEventListener('click',function(){var d=h.getAttribute('aria-sort')==='ascending'?-1:1;t.querySelectorAll('th').forEach(function(x){x.removeAttribute('aria-sort')});h.setAttribute('aria-sort',d===1?'ascending':'descending');var b=t.tBodies[0];Array.prototype.slice.call(b.rows).sort(function(a,c){var x=a.cells[i],y=c.cells[i],p=x.getAttribute('data-v'),q=y.getAttribute('data-v');if(p!==null&&q!==null&&!isNaN(p)&&!isNaN(q))return d*(p-q);return d*x.textContent.localeCompare(y.textContent)}).forEach(function(r){b.appendChild(r)})})})});`;
