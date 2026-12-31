import { empty, esc, table, type Col } from './html.js';
import type { PlanData } from './types.js';

// The panel that says what the plan is built from: each accepted source, what it gave and what could not be read.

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
