import { panelDef } from './registry.js';
import type { Layout, PlanData } from './types.js';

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
export function guardLayout(l: Layout, data?: Pick<PlanData, 'factory'>): string[] {
  const out: string[] = [];
  const panel = (canonical: string) => l.panels.find((p) => panelDef(p.id)?.id === canonical);
  const summary = panel('summary');
  if (!summary) out.push('the layout has no summary panel. It carries the freshness line (the commit the page was built from and when), which cannot be left out');
  else if (!summary.visible) out.push('the summary panel is hidden. It carries the freshness line (the commit the page was built from and when), which cannot be hidden');
  for (const p of l.panels) {
    for (const k of Object.keys(p.options)) {
      const what = RESERVED[k];
      if (what) out.push(`panel ${p.id}: the option ${k} is refused. ${what[0]?.toUpperCase()}${what.slice(1)} cannot be switched off, hidden or changed from the layout`);
    }
  }
  if (data?.factory.tuning.length) {
    const t = panel('factory-tuning');
    if (!t || !t.visible) out.push('the tuner is on (the factory record has a tuning log), so the tuning log panel, which carries the notice of the fixed limits of the tuner, cannot be hidden or left out');
  }
  return out;
}
