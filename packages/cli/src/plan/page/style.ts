import type { Look } from './types.js';

// The look of the page: the tokens, the shell (menu, header, folding cards, phone drawer) and the small script that drives it.
// Everything is inline, so the page makes no request.

const FONTS: Record<Look['font'], string> = {
  system: 'system-ui,-apple-system,"Segoe UI",sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
};

/** The accent a new layout gets. In the dark theme it has its own lighter value; another accent is mixed with white. */
export const DEFAULT_ACCENT = '#2f5d50';

const DARK = '--bg:#0d0f12;--bg-2:#12151a;--surface:#15191f;--ink:#eef0f2;--ink-2:#c4c9d0;--muted:#8c939d;--line:#252b33;--line-2:#323943;--accent-soft:#16302a;--ok:#6fd19a;--ok-soft:#163423;--warn:#e3b45a;--warn-soft:#3a2d12;--info:#8fb0f0;--info-soft:#1b2640;--red:#e08a8a;--red-soft:#3c2020;--added:#c9973c';

/** The page's style, with the look of the layout filled in. Every value from the layout is checked before it gets here. */
export function css(look: Look): string {
  const pad = look.density === 'compact' ? 10 : 18;
  const darkAccent = look.accent.toLowerCase() === DEFAULT_ACCENT ? '#6fc1a6' : `color-mix(in srgb,${look.accent} 55%,#fff)`;
  return `:root{--accent:${look.accent};--pad:${pad}px;--bg:#fbfaf7;--bg-2:#f3f1ea;--surface:#fff;--ink:#14161a;--ink-2:#3a3f47;--muted:#676c75;--line:#e6e3da;--line-2:#d9d5c9;--accent-soft:#e3eee9;--ok:#2c734a;--ok-soft:#e2f1e7;--warn:#8a5f10;--warn-soft:#f7ecd5;--info:#3b5b9a;--info-soft:#e4eaf6;--red:#9b3a3a;--red-soft:#f6dcdc;--added:#8a5f10}
@media (prefers-color-scheme:dark){:root{--accent:${darkAccent};${DARK}}}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 ${FONTS[look.font]};overflow-wrap:break-word}
a{color:var(--accent)}
code{font:13px ui-monospace,Consolas,monospace;background:var(--bg-2);padding:1px 5px;border-radius:5px}
.wrap{max-width:1180px;margin:0 auto;padding:0 20px}
header.top{padding:44px 0 28px;border-bottom:1px solid var(--line)}
h1{margin:0;font-size:34px;line-height:1.15;letter-spacing:-.02em}
h2{margin:0 0 6px;font-size:24px;letter-spacing:-.01em;line-height:1.25}
h3{margin:22px 0 8px;font-size:18px}
h4{margin:16px 0 6px;font-size:14px;color:var(--muted);font-weight:600}
.lede{margin:12px 0 0;color:var(--ink-2);max-width:78ch}
.fam-h{margin:26px 0 0;font-size:18px}
.meta{color:var(--muted);font-size:14.5px;margin:6px 0}
.shell{display:grid;grid-template-columns:272px minmax(0,1fr);min-height:100vh}
body.menu-collapsed .shell{grid-template-columns:0 minmax(0,1fr)}
.page{min-width:0}
#menu{position:sticky;top:0;height:100vh;overflow-y:auto;border-right:1px solid var(--line);background:var(--bg-2);padding:14px 10px 28px;font-size:14.5px}
body.menu-collapsed #menu{visibility:hidden}
.sr,.skip{position:absolute;left:-9999px}
.skip:focus{left:8px;top:8px;background:var(--surface);padding:8px 12px;border-radius:8px;z-index:40}
.menu-head{display:flex;align-items:center;gap:8px;padding:2px 6px 10px}
.menu-head b{font-size:15px;letter-spacing:-.01em}
.menu-head button{margin-left:auto}
button,input,select{font:inherit}
.icon{min-height:32px;min-width:32px;padding:0 10px;border:1px solid var(--line-2);border-radius:8px;background:var(--surface);color:var(--ink);cursor:pointer}
#menu-find{width:100%;min-height:38px;padding:0 10px;border:1px solid var(--line-2);border-radius:9px;background:var(--surface);color:var(--ink);margin:0 0 10px}
#menu details{margin:2px 0}
#menu summary{display:flex;align-items:center;gap:8px;list-style:none;cursor:pointer;padding:7px 8px;border-radius:8px;font-weight:650;font-size:12.5px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
#menu summary::before{content:"";width:7px;height:7px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(-45deg);transition:transform .12s}
#menu details[open]>summary::before{transform:rotate(45deg)}
#menu summary:hover{background:var(--accent-soft);color:var(--ink)}
#menu summary .n{margin-left:auto;font-weight:500;letter-spacing:0;text-transform:none}
#menu ul{list-style:none;margin:0 0 6px;padding:0}
#menu li a{display:flex;align-items:baseline;gap:8px;padding:6px 8px 6px 22px;border-radius:8px;color:var(--ink-2);text-decoration:none;border-left:3px solid transparent;line-height:1.3}
#menu li a span.t{flex:1;min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#menu li a .n{color:var(--muted);font-size:12.5px;font-variant-numeric:tabular-nums}
#menu li a:hover{background:var(--surface)}
#menu li a[aria-current=true]{background:var(--surface);color:var(--ink);font-weight:600;border-left-color:var(--accent)}
#menu li.hide{display:none}
.topbar{display:none;position:sticky;top:0;z-index:6;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 14px;align-items:center;gap:10px}
.reopen{position:fixed;left:10px;top:10px;z-index:7;display:none}
body.menu-collapsed .reopen{display:inline-block}
main>section{padding:var(--pad) 0 0}
main>section:last-child{padding-bottom:var(--pad)}
details.doc,details.chg{background:var(--surface);border:1px solid var(--line);border-radius:12px;margin:8px 0}
details>summary{cursor:pointer;padding:12px 16px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;list-style:none}
summary::-webkit-details-marker{display:none}
summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:12px}
details.fold>summary h2{margin:0;flex:1 1 320px}
.count{margin-left:auto;color:var(--muted);font-size:13.5px}
.docbody,.cbody{padding:4px 18px 16px;border-top:1px solid var(--line)}
.box-card{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:8px 0}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 var(--pad)}
.grid2>*{grid-column:span 2;min-width:0}.grid2>.half{grid-column:span 1}
.stats,.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:14px 0}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.box-card .tile,.docbody .tile{background:var(--bg)}
.tile b{display:block;font-size:28px;line-height:1.2;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.tile span{color:var(--muted);font-size:14px}
.tablewrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14.5px;margin:10px 0}
th{text-align:left;color:var(--muted);font-weight:600;font-size:13px;padding:8px 10px;border-bottom:1px solid var(--line-2);cursor:pointer;white-space:nowrap}
th[aria-sort=ascending]::after{content:" \\2191"}th[aria-sort=descending]::after{content:" \\2193"}
td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
tbody tr{cursor:pointer}tbody tr:hover td{background:var(--bg-2)}
tbody tr:focus-visible{outline:2px solid var(--accent)}
.bar{display:flex;height:10px;border-radius:99px;overflow:hidden;background:var(--bg-2);margin:8px 0}.bar span{display:block;height:100%}
.legend,.key{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13px;color:var(--muted);align-items:center}
.legend i,.key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px}
.chart{width:100%;height:auto}.chart .gridline{stroke:var(--line)}.chart .axis{font-size:11px;fill:var(--muted)}.chart .added{fill:var(--added)}.chart .finished{fill:var(--ok)}
.chart .avg-finished{fill:none;stroke:var(--info);stroke-width:2.2}.chart .avg-added{fill:none;stroke:var(--accent);stroke-width:1.8;stroke-dasharray:5 4}
.empty{color:var(--muted);border:1px dashed var(--line-2);border-radius:10px;padding:14px;margin:10px 0}
.chip{display:inline-block;font:11.5px ui-monospace,Consolas,monospace;padding:2px 9px;border-radius:99px;background:var(--bg-2);color:var(--muted)}
.chip.done{background:var(--ok-soft);color:var(--ok)}.chip.part{background:var(--warn-soft);color:var(--warn)}
.chip.k-agent{background:var(--info-soft);color:var(--info)}.chip.k-operator{background:var(--accent-soft);color:var(--accent)}.chip.k-owner{background:var(--warn-soft);color:var(--warn)}
.new-badge{font-size:.55em;font-weight:600;border:1px solid currentColor;border-radius:4px;padding:0 .4em;vertical-align:middle}
.tools{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin:14px 0}
.tools input[type=search]{flex:1 1 260px;min-height:40px;padding:0 12px;border:1px solid var(--line-2);border-radius:10px;background:var(--surface);color:var(--ink)}
.tools button,.tools select,.proj button,.btn{min-height:40px;padding:0 14px;border:1px solid var(--line-2);border-radius:10px;background:var(--surface);color:var(--ink);cursor:pointer}
.tools label{display:inline-flex;gap:8px;align-items:center;font-size:14.5px}
.proj{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
.proj button{border-radius:99px}.proj button[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.proj .edit{margin-left:auto}
.cid{font:13px ui-monospace,Consolas,monospace;color:var(--muted)}
.ctitle{font-weight:600;flex:1 1 320px}
ul.tasks{list-style:none;margin:6px 0;padding:0}
ul.tasks li{display:flex;gap:10px;padding:5px 6px;font-size:14.5px;border-top:1px solid var(--line)}
.box{flex:none;width:14px;height:14px;margin-top:4px;border:1.5px solid var(--line-2);border-radius:4px}
.tasks li.done{color:var(--muted)}.tasks li.done .box{background:var(--ok);border-color:var(--ok)}
.tasks li.owner:not(.done){background:var(--warn-soft)}
body.open-only .tasks li.done,body.open-only details.chg[data-state=done]{display:none}
.hide,.other{display:none!important}
.note p{margin:6px 0}.note ul{margin:6px 0;padding-left:20px}
footer{padding:28px 0 60px;color:var(--muted);font-size:14px}
.overlay{position:fixed;inset:0;background:rgba(10,12,14,.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:50}
.overlay[hidden]{display:none}
.dialog{background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:14px;width:min(640px,100%);max-height:90vh;overflow:auto;padding:18px 20px}
.dialog .head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
.dialog dl{display:grid;grid-template-columns:150px minmax(0,1fr);gap:6px 14px;margin:12px 0 0;font-size:14.5px}
.dialog dt{color:var(--muted)}.dialog dd{margin:0}
@media (max-width:1000px){
.shell{display:block}
#menu{position:fixed;left:0;top:0;bottom:0;width:min(86vw,320px);height:auto;z-index:30;transform:translateX(-100%);visibility:hidden;transition:transform .16s}
body.menu-open #menu{transform:none;visibility:visible;box-shadow:0 0 0 100vmax rgba(0,0,0,.35)}
.topbar{display:flex}
.reopen{display:none!important}
}
@media (max-width:760px){
.grid2>.half{grid-column:span 2}
.stats,.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
h1{font-size:27px}
.docbody,.cbody,.box-card{padding-left:12px;padding-right:12px}
table.stack,table.stack tbody,table.stack tr,table.stack td{display:block;width:100%}
table.stack thead tr{display:flex;flex-wrap:wrap;gap:6px}
table.stack thead th{border:1px solid var(--line);border-radius:99px;padding:3px 10px}
table.stack tbody tr{border:1px solid var(--line);border-radius:10px;margin:8px 0;padding:4px 0}
table.stack td{display:flex;justify-content:space-between;gap:12px;border:0;text-align:right;padding:4px 10px}
table.stack td::before{content:attr(data-label);color:var(--muted);text-align:left}
.dialog dl{grid-template-columns:1fr}
}
@media print{#menu,.topbar,.tools,.proj{display:none}.shell{display:block}}`;
}

/**
 * Sorting, the row dialogs, the menu (find, mark, hide, phone drawer), the task filters and the age of the build. Plain script,
 * no library. Text from the page is only ever read and written as text.
 */
export const PAGE_SCRIPT = `(function(){
var $=function(s,r){return (r||document).querySelector(s)},$$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))},body=document.body;
var on=function(n,e,f){if(n)n.addEventListener(e,f)};
$$('table').forEach(function(t){
var heads=$$('thead th',t);t.classList.add('stack');
heads.forEach(function(h,i){h.title='Click to sort';h.tabIndex=0;var go=function(){var d=h.getAttribute('aria-sort')==='ascending'?-1:1;heads.forEach(function(x){x.removeAttribute('aria-sort')});h.setAttribute('aria-sort',d===1?'ascending':'descending');var b=t.tBodies[0];$$('tr',b).sort(function(a,c){var x=a.cells[i],y=c.cells[i],p=x.getAttribute('data-v'),q=y.getAttribute('data-v');if(p!==null&&q!==null&&!isNaN(p)&&!isNaN(q))return d*(p-q);return d*x.textContent.localeCompare(y.textContent,'en',{numeric:true})}).forEach(function(r){b.appendChild(r)})};on(h,'click',go);on(h,'keydown',function(e){if(e.key==='Enter'){e.preventDefault();go()}})});
$$('tbody tr',t).forEach(function(r){r.tabIndex=0;if(!r.title)r.title='Open the details';$$('td',r).forEach(function(c,i){if(heads[i])c.setAttribute('data-label',heads[i].textContent)})});
});
var back=$('#detail'),list=$('#detail-list'),title=$('#detail-title'),from=null;
var close=function(){back.hidden=true;if(from)from.focus()};
var open=function(r){var heads=$$('thead th',r.closest('table'));list.textContent='';$$('td',r).forEach(function(c,i){var dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=heads[i]?heads[i].textContent:'';dd.textContent=c.textContent;list.append(dt,dd)});var h=r.closest('[data-title]');title.textContent=h?h.getAttribute('data-title'):'Details';from=r;back.hidden=false;$('#detail-close').focus()};
on(document,'click',function(e){var t=e.target;if(t===back||t.id==='detail-close'){close();return}var r=t.closest&&t.closest('tbody tr');if(r&&!t.closest('a,button,input,select'))open(r)});
on(document,'keydown',function(e){if(e.key==='Escape'){body.classList.remove('menu-open');if(!back.hidden)close()}else if(e.key==='Enter'&&e.target.matches&&e.target.matches('tbody tr'))open(e.target)});
var find=$('#menu-find'),links=$$('#menu-groups li a'),groups=$$('#menu-groups details'),saved=null;
on(find,'input',function(){var s=find.value.trim().toLowerCase();if(s&&!saved)saved=groups.map(function(g){return g.open});var any=false;groups.forEach(function(g){var hit=0;$$('li a',g).forEach(function(a){var ok=!s||a.textContent.toLowerCase().indexOf(s)>=0;a.parentElement.classList.toggle('hide',!ok);if(ok)hit++});g.hidden=!!s&&!hit;if(s&&hit){g.open=true;any=true}});if(!s&&saved){groups.forEach(function(g,i){g.open=saved[i]});saved=null}$('#menu-none').hidden=any||!s});
var reveal=function(id){var t=id&&document.getElementById(decodeURIComponent(id));if(!t)return;if(t.tagName==='DETAILS')t.open=true;var f=t.querySelector(':scope > details.fold');if(f)f.open=true;for(var d=t.parentElement&&t.parentElement.closest('details');d;d=d.parentElement&&d.parentElement.closest('details'))d.open=true};
if(location.hash)reveal(location.hash.slice(1));
on(window,'hashchange',function(){reveal(location.hash.slice(1))});
on(document,'click',function(e){var a=e.target.closest&&e.target.closest('a[href^="#"]');if(a)reveal(a.getAttribute('href').slice(1))});
var mark=function(id){var a=links.filter(function(x){return x.getAttribute('href')==='#'+id})[0];if(!a)return;links.forEach(function(x){x.removeAttribute('aria-current')});a.setAttribute('aria-current','true');var w=$('#menu-where');if(w)w.textContent=a.firstElementChild.textContent;var g=a.closest('details');if(g&&!find.value)g.open=true};
if(window.IntersectionObserver){var seen=new Map(),io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting)seen.set(e.target.id,e.boundingClientRect.top);else seen.delete(e.target.id)});var first=Array.from(seen.entries()).sort(function(a,b){return a[1]-b[1]})[0];if(first)mark(first[0])},{rootMargin:'-8% 0px -72% 0px'});links.forEach(function(a){var t=document.getElementById(a.getAttribute('href').slice(1));if(t)io.observe(t)})}
var narrow=function(){return matchMedia('(max-width:1000px)').matches},KEY='master-plan-menu-hidden';
try{if(localStorage.getItem(KEY)==='1'&&!narrow())body.classList.add('menu-collapsed')}catch(e){}
var keep=function(v){try{localStorage.setItem(KEY,v)}catch(e){}};
on($('#menu-hide'),'click',function(){if(narrow())body.classList.remove('menu-open');else{body.classList.add('menu-collapsed');keep('1')}});
on($('#menu-show'),'click',function(){body.classList.remove('menu-collapsed');keep('0')});
on($('#menu-open'),'click',function(){body.classList.add('menu-open')});
links.forEach(function(a){on(a,'click',function(){body.classList.remove('menu-open')})});
var q=$('#q'),changes=$$('details.chg');
on(q,'input',function(){var s=q.value.trim().toLowerCase();changes.forEach(function(c){c.classList.toggle('hide',!!s&&c.textContent.toLowerCase().indexOf(s)<0)})});
on($('#openOnly'),'change',function(e){body.classList.toggle('open-only',e.target.checked)});
on($('#expand'),'click',function(){changes.forEach(function(c){if(!c.classList.contains('hide'))c.open=true})});
on($('#collapse'),'click',function(){changes.forEach(function(c){c.open=false})});
$$('.proj button[data-proj]').forEach(function(btn){on(btn,'click',function(){var p=btn.getAttribute('data-proj');$$('.proj button[data-proj]').forEach(function(x){x.setAttribute('aria-pressed',x===btn?'true':'false')});$$('[data-product-only]').forEach(function(x){x.hidden=x.getAttribute('data-product-only')!==p});$$('details.chg').forEach(function(c){var v=c.getAttribute('data-product');c.classList.toggle('other',!!p&&v!==p)});$$('table').forEach(function(t){var i=$$('thead th',t).map(function(h){return h.textContent}).indexOf('Product');if(i<0)return;$$('tbody tr',t).forEach(function(r){var v=r.cells[i].textContent;r.classList.toggle('other',!!p&&v!==p&&v!=='All products')})})})});
var age=$('[data-built]');
if(age){var h=Math.floor((Date.now()-Date.parse(age.getAttribute('data-built')))/3600000);if(h>=0)age.textContent=', '+(h<1?'less than an hour':h<48?h+(h===1?' hour':' hours'):Math.floor(h/24)+' days')+' ago'}
})();`;
