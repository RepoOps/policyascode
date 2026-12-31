import type { PlanData } from './types.js';
import type { PlanTask } from '../tasks.js';

// Which product a task belongs to: the repo its line names, else the product of the proposal file it came from, else none.

export const NO_PRODUCT = 'No product named';

const slugOf = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

/** The name a person reads for each product key: the name of an accepted source when the key matches one. */
export function productName(d: PlanData, key: string): string {
  if (!key) return NO_PRODUCT;
  return (d.sources ?? []).map((s) => s.product).find((p) => p !== 'all' && slugOf(p) === key) ?? key;
}

export function productKey(t: Pick<PlanTask, 'repo' | 'change'>): string {
  const from = /^from-sources-(.+?)(?:-\d+)?$/.exec(t.change)?.[1];
  return slugOf(t.repo || (from && from !== 'all' ? from : ''));
}

/** Every product with at least one task, named ones first in name order. */
export function products(d: PlanData): { key: string; name: string; tasks: PlanTask[] }[] {
  const by = new Map<string, PlanTask[]>();
  for (const t of d.tasks) {
    const k = productKey(t);
    const list = by.get(k);
    if (list) list.push(t);
    else by.set(k, [t]);
  }
  return [...by].map(([key, tasks]) => ({ key, name: productName(d, key), tasks })).sort((a, b) => Number(!a.key) - Number(!b.key) || a.name.localeCompare(b.name, 'en'));
}

/** The product of a change: the one all its tasks share, else none. */
export function changeProduct(d: PlanData, change: string): string {
  const keys = [...new Set(d.tasks.filter((t) => t.change === change).map(productKey))];
  return keys.length === 1 ? productName(d, keys[0] as string) : '';
}
