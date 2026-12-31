import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Connector, CostRow, Proposal } from '../types.js';

// Cost connector. The default reads a cost export the user keeps in the repo, `openspec/factory/cost-export.json`, a list of
// { "vendor": "...", "usd": 12.5, "period": "2026-12" }. A connector for a vendor's own billing API is one more file that returns the
// same rows through `fetchers.costs`. A vendor whose cost went up more than half month over month becomes a task to look at it.
// The connector holds no credential; a vendor connector reads its key from the environment.

export const COST_EXPORT = 'openspec/factory/cost-export.json';

export async function readCostExport(root: string): Promise<CostRow[] | null> {
  const path = join(root, COST_EXPORT);
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!Array.isArray(v)) return null;
    return (v as Record<string, unknown>[]).filter((r) => typeof r.vendor === 'string' && typeof r.usd === 'number' && Number.isFinite(r.usd) && typeof r.period === 'string').map((r) => ({ vendor: String(r.vendor).slice(0, 60), usd: Number(r.usd), period: String(r.period) }));
  } catch {
    return null;
  }
}

export const costs: Connector = {
  id: 'costs',
  async read(ctx) {
    const rows = await (ctx.fetchers.costs ?? readCostExport)(ctx.root);
    if (!rows) return { proposals: [], lines: [], note: `costs: no cost rows (expected ${COST_EXPORT} or a cost connector)` };
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    const last = periods.pop();
    const prev = periods.pop();
    if (!last) return { proposals: [], lines: [] };
    const sum = (p: string | undefined, vendor?: string) => rows.filter((r) => r.period === p && (vendor === undefined || r.vendor === vendor)).reduce((a, r) => a + r.usd, 0);
    const lines = [{ source: 'costs' as const, name: `Cost in ${last}`, value: `$${sum(last).toFixed(2)}`, note: 'all vendors, from the cost export' }];
    const proposals: Proposal[] = [];
    if (prev) {
      for (const vendor of [...new Set(rows.filter((r) => r.period === last).map((r) => r.vendor))].sort()) {
        const a = sum(prev, vendor);
        const b = sum(last, vendor);
        if (a > 0 && b > a * 1.5) proposals.push({ key: `cost ${vendor} ${last}`, source: `cost export ${last}`, group: 'telemetry', kind: 'Operator', repo: '', text: `Look at why the ${vendor} cost went from $${a.toFixed(2)} in ${prev} to $${b.toFixed(2)} in ${last}` });
      }
    }
    return { proposals, lines };
  },
};
