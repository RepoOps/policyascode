import { empty, esc, table, type Col } from './html.js';
import type { PlanData } from './types.js';

// The panels of a plan built from a person's sources: what it is built from, what they said, and the strategy they kept.

export function sourcesPanel(d: PlanData): string {
  const rows = (d.sources ?? []).map((s): Col[] => [
    { head: 'source', html: esc(s.name) },
    { head: 'kind', html: esc(s.kind) },
    { head: 'product', html: esc(s.product) },
    { head: 'figures', html: s.figures.map((f) => `${esc(f.name)}: ${esc(f.value)}`).join('<br>') || 'none' },
    { head: 'notes', html: s.notes.map(esc).join('<br>') },
  ]);
  if (!rows.length) return empty('No source is on. Run `policyascode sources` and turn on what the plan may be built from.');
  return table(['Source', 'Kind', 'Product', 'Figures', 'Notes'], rows, 'sources-table');
}

export function interviewPanel(d: PlanData): string {
  const rows = (d.interview ?? []).map((q): Col[] => [
    { head: 'question', html: esc(q.label) },
    { head: 'answer', html: q.answer === null ? '<span class="empty">not filled in</span>' : esc(q.answer) },
    { head: 'source', html: q.answer === null ? '' : 'your interview' },
  ]);
  if (!rows.length) return empty('The interview is not answered. Run `policyascode sources interview` and answer what you can; a skipped question stays empty.');
  const n = d.interviewPending;
  const note = n ? `<p class="meta">Not written into the plan from these answers: ${n.tasks} launch task${n.tasks === 1 ? '' : 's'}, ${n.weights} weight${n.weights === 1 ? '' : 's'} or date${n.weights === 1 ? '' : 's'}. To see them and say yes: <code>policyascode sources interview</code></p>` : '';
  return table(['Question', 'Answer', 'Source'], rows, 'interview-table') + note;
}

export function strategyPanel(d: PlanData): string {
  if (!d.strategy?.length) return empty('Nothing kept from a draft yet.');
  return d.strategy.map((p) => `<h4>${esc(p.title)}</h4><ul>${p.lines.map((l) => `<li>${esc(l)}</li>`).join('')}${p.horizons.map((h, i) => `<li>Horizon ${i + 1}: ${esc(h)}</li>`).join('')}</ul><p class="meta">Source: ${esc(p.from)}</p>`).join('');
}
