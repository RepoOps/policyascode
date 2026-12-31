import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { idOfLine, withoutId } from './merge.js';

// The plan as `policyascode next` reads it: openspec/changes/<change>/tasks.md, one `- [ ] N.N text` line per task.
// A line may start with a kind (Agent, Operator, Owner) and a repo ("Agent: promptcompute.ai: ..."). With no kind it is agent
// work. Nothing here runs a program or reads anything outside the plan folder.

export type Kind = 'agent' | 'operator' | 'owner';

export interface PlanTask {
  /** The change's short id plus the task number, for example "wp-184 3.52". */
  ref: string;
  change: string;
  num: string;
  kind: Kind;
  done: boolean;
  /** The text after the number, the kind and the repo. */
  text: string;
  repo: string;
  /** Path from the plan root, with forward slashes. */
  file: string;
  line: number;
  /** The change is a launch list. */
  launch: boolean;
  /** The outcome the task line names, for example "(outcome: switch-on-x)", or null. See parseOutcome. */
  outcome?: string | null;
  /** software for an outcome, knowledge for "(knowledge outcome: ...)". null when the task names none. */
  outcomeKind?: 'software' | 'knowledge' | null;
  /** The task's id marker, <!-- id: t-1a2b3c --> at the end of its line. Present only when the line has one. See merge.ts. */
  id?: string;
}

export type OutcomeKind = 'software' | 'knowledge';

// A task line may name the outcome it serves: a capability shipped, a switch on, an incident closed, a figure moved
// "(outcome: name)"; or a doc, a decision record or a research note "(knowledge outcome: name)". The name is one word of letters,
// digits, dots, dashes and underscores, so the factory record can join on it. The first mention in the text wins.
const OUTCOME = /\((knowledge )?outcome:\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*\)/i;

/** The outcome a task line names and whether it is a software or a knowledge outcome, or null. Pure. */
export function parseOutcome(text: string): { outcome: string; kind: OutcomeKind } | null {
  const m = OUTCOME.exec(text);
  return m?.[2] ? { outcome: m[2], kind: m[1] ? 'knowledge' : 'software' } : null;
}

/** The first line of a tasks.md that `plan build` wrote and no person has accepted. */
export const PROPOSAL_MARK = '<!-- policyascode:proposed -->';

const KIND = /^(Agent|Operator|Owner only|Owner review|Owner):\s*/;

/** "wp-184-switch-on" is "wp-184"; a folder with no number in front keeps its whole name. */
export function shortChange(folder: string): string {
  const m = /^([a-z][a-z0-9]*-\d+)(?:-|$)/.exec(folder);
  return m?.[1] ?? folder;
}

/** One task line, or null when it has no number. Pure. */
export function parseTaskLine(rest: string): { num: string; kind: Kind; repo: string; text: string; id?: string } | null {
  const n = /^(\d+(?:\.\d+)*[a-z]?)\s+(.*)$/.exec(rest);
  if (!n?.[1]) return null;
  const id = idOfLine(n[2] ?? '');
  let body = withoutId(n[2] ?? '');
  const k = KIND.exec(body);
  let kind: Kind = 'agent';
  if (k?.[1]) {
    kind = k[1].startsWith('Owner') ? 'owner' : k[1] === 'Operator' ? 'operator' : 'agent';
    body = body.slice(k[0].length);
  }
  // "repo: text", where the repo is one word with no space
  const r = /^([A-Za-z0-9][A-Za-z0-9._-]*):\s+(\S.*)$/.exec(body);
  const repo = r?.[1] && !/^\d/.test(r[1]) ? r[1] : '';
  return { num: n[1], kind, repo, text: repo && r?.[2] ? r[2] : body, ...(id ? { id } : {}) };
}

/** Every task of the plan under `root`, in change and line order. Returns [] when there is no plan folder. */
export function readPlan(root: string): PlanTask[] {
  const dir = join(root, 'openspec', 'changes');
  if (!existsSync(dir)) return [];
  const out: PlanTask[] = [];
  for (const change of readdirSync(dir).sort()) {
    const file = join(dir, change, 'tasks.md');
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const body = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    // `plan build` writes proposals behind this marker. They are not accepted work until a person deletes the line, so no command ranks or starts them.
    if (body.startsWith(PROPOSAL_MARK)) continue;
    const lines = body.split('\n');
    lines.forEach((raw, i) => {
      const m = /^- \[( |x|X)\] (.*)$/.exec(raw);
      if (!m?.[2]) return;
      const t = parseTaskLine(m[2]);
      if (!t) return;
      const oc = parseOutcome(t.text);
      out.push({
        ref: `${shortChange(change)} ${t.num}`,
        change,
        num: t.num,
        kind: t.kind,
        done: m[1] !== ' ',
        text: t.text,
        repo: t.repo,
        file: `openspec/changes/${change}/tasks.md`,
        line: i + 1,
        launch: /(^|-)launch(-|$)/.test(change),
        outcome: oc?.outcome ?? null,
        outcomeKind: oc?.kind ?? null,
        ...(t.id ? { id: t.id } : {}),
      });
    });
  }
  return out;
}
