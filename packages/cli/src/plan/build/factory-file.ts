import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import type { Proposal } from './types.js';

// A factory.yaml the repo already has, read as one of the sources of `plan build` (PromptReports wp-201 44.110). The format is the Open
// Factory Spec (https://github.com/warpdotdev/open-factory-spec, MIT). A factory file says how any task moves, not which tasks exist, so
// what it gives the plan is the work the factory itself is missing. It is read only and nothing in it is run.

export const FACTORY_FILES = ['factory.yaml', 'factory/factory.yaml', '.warp/factory.yaml'];
const MAX_BYTES = 400_000;

type Map_ = Record<string, unknown>;
const isMap = (v: unknown): v is Map_ => v !== null && typeof v === 'object' && !Array.isArray(v);
const clean = (v: unknown): string => String(v).replace(/[\x00-\x1f\x7f\s]+/g, ' ').replace(/[*_`<>]/g, '').trim().slice(0, 80);

interface Stage { name: string; at: string; stage: Map_; worker: string | undefined }

/** Every stage of a blueprint, nested scopes included. */
function stagesOf(scope: Map_, at: string, depth = 0): Stage[] {
  if (!isMap(scope.stages) || depth > 8) return [];
  return Object.entries(scope.stages).flatMap(([name, stage]) => {
    if (!isMap(stage)) return [];
    const here = `${at}.stages.${clean(name)}`;
    return [{ name: clean(name), at: here, stage, worker: typeof stage.worker === 'string' ? stage.worker : undefined }, ...stagesOf(stage, here, depth + 1)];
  });
}

/** What one factory.yaml leaves undone. `has` says whether a file exists under the factory's own folder. Pure. */
export function factoryProposals(file: string, text: string, repo: string, has: (rel: string) => boolean): { proposals: Proposal[]; note: string } {
  const doc = parseDocument(text, { uniqueKeys: true });
  const value = doc.errors.length ? undefined : (doc.toJS({ maxAliasCount: 50 }) as unknown);
  if (!isMap(value) || value.schemaVersion === undefined) return { proposals: [], note: `${file}: not read as a factory definition (${doc.errors.length ? 'it is not valid YAML' : 'it names no schemaVersion'})` };
  const out: Proposal[] = [];
  const add = (at: string, kind: Proposal['kind'], body: string) => {
    const source = `${file}#${at}`;
    if (!out.some((p) => p.key === source)) out.push({ key: source, source, group: 'factory', kind, repo: kind === 'Agent' ? repo : '', text: body });
  };
  const blueprint = isMap(value.blueprint) ? value.blueprint : undefined;
  const stages = blueprint ? stagesOf(blueprint, 'blueprint') : [];

  const workers = new Map<string, string>();
  if (typeof blueprint?.worker === 'string') workers.set(blueprint.worker, 'blueprint.worker');
  for (const s of stages) if (s.worker && !workers.has(s.worker)) workers.set(s.worker, `${s.at}.worker`);
  for (const [name, at] of workers) {
    // A name with a slash is a shared worker that lives in another repository.
    if (name.includes('/') || name.includes('\\') || name.includes('..')) continue;
    if (!has(`workers/${name}/worker.md`) && !has(`agents/${name}/agent.md`)) add(at, 'Agent', `Write workers/${clean(name)}/worker.md, the worker the factory blueprint names and does not have`);
  }
  for (const s of stages) {
    const p = isMap(s.stage.prompt) ? s.stage.prompt.file : undefined;
    if (typeof p === 'string' && !p.includes('..') && !/^([/\\]|[A-Za-z]:)/.test(p) && !has(p)) add(`${s.at}.prompt`, 'Agent', `Write ${clean(p)}, the prompt of the factory stage "${s.name}", which is not there`);
  }
  if (blueprint && blueprint.extends === undefined && stages.length && !stages.some((s) => s.stage.extends !== undefined || isMap(s.stage.gates))) {
    add('blueprint.gates', 'Owner', 'Decide which factory stage waits for a person: the blueprint has no gate');
  }
  const defaults = isMap(value.workerDefaults) ? value.workerDefaults : isMap(value.agentDefaults) ? value.agentDefaults : {};
  const hooks = [value.hooks, defaults.hooks].flatMap((h) => (Array.isArray(h) ? h.filter(isMap) : []));
  if (!hooks.length) add('hooks', 'Agent', 'Add a strict hook source to the factory, so POLICY.md is checked before a tool call ("policyascode build --target warp" writes it)');
  else if (hooks.some((h) => h.strict !== true)) add('hooks.strict', 'Agent', 'Set strict: true on every hook source of the factory: without it, a check that crashes lets the call through');
  const repos = Array.isArray(value.repositories) ? value.repositories.length : 0;
  return { proposals: out, note: `${file}: factory "${clean(value.name ?? 'no name')}", ${repos} ${repos === 1 ? 'repository' : 'repositories'}, ${stages.length ? `stages ${stages.slice(0, 12).map((s) => s.name).join(', ')}` : 'no stages of its own'}` };
}

/** The factory files of a repo. The copy `build --target ofs` writes is left out, because POLICY.md is its source. */
export function readFactoryFiles(root: string, repo: string): { proposals: Proposal[]; notes: string[] } {
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  for (const file of FACTORY_FILES) {
    const path = join(root, file);
    if (!existsSync(path) || !statSync(path).isFile()) continue;
    if (statSync(path).size > MAX_BYTES) { notes.push(`${file}: too large to read`); continue; }
    const dir = join(path, '..');
    try {
      const r = factoryProposals(file, readFileSync(path, 'utf8'), repo, (rel) => existsSync(join(dir, rel)));
      proposals.push(...r.proposals);
      notes.push(r.note);
    } catch {
      notes.push(`${file}: could not be read`);
    }
  }
  return { proposals, notes };
}
