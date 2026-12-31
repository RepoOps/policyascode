import { panelDef } from './registry.js';
import type { FactoryData, Layout, PlanData, PlanSettings } from './types.js';

// What a layout may not do. A user may hide or move any panel, but not what keeps the page honest. Each refusal names the
// reason, so the person knows what to change.

/** Option names that would turn off a label the page must show. No panel reads them; naming one is refused. */
const RESERVED: Readonly<Record<string, string>> = {
  labels: 'the labels that mark an approximate or typed figure',
  showLabels: 'the labels that mark an approximate or typed figure',
  hideLabels: 'the labels that mark an approximate or typed figure',
  approximate: 'the labels that mark an approximate or typed figure',
  typed: 'the labels that mark an approximate or typed figure',
  freshness: 'the freshness line',
  showFreshness: 'the freshness line',
  hideFreshness: 'the freshness line',
  sample: 'the sample data marker',
  showSample: 'the sample data marker',
  hideSample: 'the sample data marker',
  sampleMarker: 'the sample data marker',
  limits: 'the notice of the fixed limits of the tuner',
  showLimits: 'the notice of the fixed limits of the tuner',
  hideLimits: 'the notice of the fixed limits of the tuner',
};

/**
 * The reasons a layout is refused, empty when it is fine. Pure. With the plan data it also checks the rules that depend on it
 * (the tuner notice is required only when the tuner has a record).
 */
export function guardLayout(l: Layout, data?: { factory: PlanData['factory']; settings?: PlanData['settings'] }): string[] {
  const out: string[] = [];
  const panel = (canonical: string) => l.panels.find((p) => panelDef(p.id)?.id === canonical);
  const summary = panel('summary');
  if (!summary) out.push('the layout has no summary panel. It carries the freshness line (the commit the page was built from and when) and the sample data marker, which cannot be left out');
  else if (!summary.visible) out.push('the summary panel is hidden. It carries the freshness line (the commit the page was built from and when) and the sample data marker, which cannot be hidden');
  const samples = data ? sampleSources(data.factory, data.settings) : [];
  if (samples.length && (!summary || !summary.visible)) out.push(`the page holds sample data (${samples.join(', ')}), so the summary panel, which carries the sample data marker, cannot be hidden or left out`);
  for (const p of l.panels) {
    for (const k of Object.keys(p.options)) {
      const what = RESERVED[k];
      if (what) out.push(`panel ${p.id}: the option ${k} is refused. ${what[0]?.toUpperCase()}${what.slice(1)} cannot be switched off, hidden or changed from the layout`);
    }
  }
  if (data && tunerIsOn(data.factory)) {
    const t = panel('factory-tuning');
    if (!t || !t.visible) out.push('the tuner is on (the policy has a factory section with a tuner, or the factory record has a tuning log or a learner move), so the tuning log panel, which carries the notice of the fixed limits of the tuner, cannot be hidden or left out');
  }
  return out;
}

/** True when the tuner is on, which is when the page must carry the notice of its fixed limits. Pure. */
export const tunerIsOn = (f: Pick<FactoryData, 'tuning' | 'learner' | 'tunerOn'>): boolean => f.tunerOn === true || f.tuning.length > 0 || (f.learner ?? []).length > 0;

/**
 * The files whose figures are sample data, so the page must say so. A figure is sample data when the file it is read from says so:
 * a run line with "sample": true in runs.jsonl, or a top level "sample": true in measures.json, intake.json or costs.json. Pure.
 */
export function sampleSources(f: Pick<FactoryData, 'sample'>, settings?: Pick<PlanSettings, 'costs'>): string[] {
  const costs = settings?.costs;
  const costsSample = !!costs && typeof costs === 'object' && !Array.isArray(costs) && (costs as Record<string, unknown>).sample === true;
  return [...new Set([...(f.sample ?? []), ...(costsSample ? ['openspec/costs.json'] : [])])].sort();
}
