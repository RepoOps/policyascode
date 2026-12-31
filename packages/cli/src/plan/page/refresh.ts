import { guardLayout } from './guard.js';
import { pageOf } from './model.js';
import { RENDERER_VERSION } from './types.js';
import { verifyHtml } from './verify.js';

export interface Refreshed {
  /** The new file, or null when the old one was refused. */
  html: string | null;
  problems: string[];
  notes: string[];
}

/**
 * Draws a master plan file again with the renderer installed here, from the file alone: the embedded data and the layout
 * saved in it. It reads no repo and no clock. The file must verify first, so a hand edited file is refused. The data and the
 * layout stay as they were; the renderer version, the hash and the snapshot id change, because the version is part of the record.
 * Pure.
 */
export function refreshHtml(html: string): Refreshed {
  const v = verifyHtml(html);
  if (!v.ok || !v.data) return { html: null, problems: v.problems, notes: [] };
  const d = v.data;
  if (d.rendererVersion > RENDERER_VERSION) {
    return { html: null, problems: [`the file was made by renderer version ${d.rendererVersion} and this one is ${RENDERER_VERSION}, so it cannot draw it. Update policyascode`], notes: [] };
  }
  const refused = guardLayout(d.layout, d);
  if (refused.length) return { html: null, problems: refused.map((r) => `the layout saved in the file is refused: ${r}`), notes: [] };
  if (d.rendererVersion === RENDERER_VERSION) return { html, problems: [], notes: [`already drawn by renderer version ${RENDERER_VERSION}`] };
  const out = pageOf({ ...d, rendererVersion: RENDERER_VERSION });
  return { html: out, problems: [], notes: [`drawn again by renderer version ${RENDERER_VERSION}, it was ${d.rendererVersion}. The data and the layout are the same; the renderer version, the hash and the snapshot id changed`] };
}
