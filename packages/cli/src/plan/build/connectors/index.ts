import { FACTORY_SOURCES, type FactorySource } from '../../../work/section.js';
import type { Connector, ConnectorContext, Reading } from '../types.js';
import { ci } from './ci.js';
import { costs } from './costs.js';
import { deploys } from './deploys.js';
import { repoops } from './repoops.js';
import { sessions } from './sessions.js';

/**
 * One connector per source of the factory section. The error tracker is loaded only when its source is on, so the one file that calls
 * fetch sits in a chunk of its own, and a build with that source off never loads it.
 */
export const CONNECTORS: Readonly<Record<FactorySource, () => Promise<Connector>>> = {
  ci: async () => ci, deploys: async () => deploys, costs: async () => costs, sessions: async () => sessions, repoops: async () => repoops,
  errors: async () => (await import('./errors.js')).errors,
};

/**
 * The telemetry intake: reads each connector whose source is turned on in the factory section, in the fixed order of FACTORY_SOURCES,
 * and no other. A source that is off is never called, so it makes no request and reads no file. A connector that throws gives a note and
 * nothing else.
 */
export async function readTelemetry(on: readonly FactorySource[], ctx: ConnectorContext): Promise<{ readings: Reading[]; notes: string[] }> {
  const readings: Reading[] = [];
  const notes: string[] = [];
  for (const id of FACTORY_SOURCES) {
    if (!on.includes(id)) continue;
    try {
      const r = await (await CONNECTORS[id]()).read(ctx);
      readings.push(r);
      if (r.note) notes.push(r.note);
    } catch (e) {
      notes.push(`${id}: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  return { readings, notes };
}
