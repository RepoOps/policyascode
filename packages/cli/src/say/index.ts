import { noRedirects, withoutKey } from '../connect/safe.js';
import { HOOK_ACTIONS } from '../hook/actions.js';
import { evaluate } from '../eval/index.js';
import { hasErrors, loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import type { Spec } from '../types.js';

export type Provider = 'anthropic' | 'openai';

// Only Anthropic has a default. OpenAI model names change often, so `--provider openai`
// needs --model or POLICYASCODE_MODEL rather than a default that may not exist.
export const DEFAULT_MODELS: Partial<Record<Provider, string>> = {
  anthropic: 'claude-opus-5-5',
};

export const KEY_VARS: Record<Provider, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
};

/**
 * Everything say sends besides the sentence: the rule and test fields of POLICY.md and the
 * action keys. It holds nothing from the repository or the policy.
 */
export const RULE_FIELDS = `You write one rule for POLICY.md, a policy file for AI coding agents, and tests for it.

A rule has these fields:
- id: lowercase words joined by "-", unique, for example no-force-push-main.
- match.action: an action key. Segments of letters, digits, "_" and "-" joined by dots. A last segment "*" matches every key below it (code.deploy.* matches code.deploy.prod). Keys the tools send: ${Object.entries(HOOK_ACTIONS).map(([k, f]) => `${k} (args: ${f.join(', ')})`).join('; ')}; mcp.<server>.<tool> (args: server, tool, input). Other keys in use: code.deploy.<env>, database.migration.<env>, credentials.<verb>, payment.<verb>, access.<verb>, members.<verb>.
- match.when (optional): a boolean expression over args.<field> and env.<field>. Operators: == != < <= > >= && || ! in, list literals [..], strings in single quotes. Functions: size(x), glob(x, 'pattern') with * and **, x.startsWith(s), x.endsWith(s), x.contains(s). Nothing else. File paths are relative to the repository root, with forward slashes.
- effect: deny, require_approval or auto_approve.
- approvers: required for require_approval, a list such as [role:maintainer] or [group:platform]. Each entry is group:<name> or role:<name>.
- required_approvals (optional): a number above 1.
- timeout (optional): a duration such as 30m, 4h or 2d.
- risk (optional): high or critical.

A test has: name (optional, a short sentence), action (a concrete key, no "*"), args (an object), env (optional object), expect (deny, require_approval or auto_approve).
Tests run against the rule alone, with auto_approve for anything it does not match.

Answer with JSON only, no prose and no code fence, in this shape:
{"rule": {...}, "tests": [{...}, ...], "note": "one sentence on anything the rule cannot express, or an empty string"}
Write 2 to 4 tests: at least one the rule matches and one it does not.`;

const SWAPS_V02: Array<[string, string]> = [
  ['Segments of letters, digits, "_" and "-" joined by dots. A last segment "*" matches every key below it (code.deploy.* matches code.deploy.prod).', 'Segments of lower case letters, digits and "_" joined by dots. A segment "*" matches one or more segments (code.deploy.* matches code.deploy.prod, code.*.production matches code.deploy.production).'],
  ['a boolean expression over args.<field> and env.<field>.', 'a boolean expression over args.<field>, context.<field> and env, a word such as production or test.'],
  ['a list such as [role:maintainer] or [group:platform]. Each entry is group:<name> or role:<name>.', 'a list such as [group:maintainers] or [role:admin]. Each entry is group:<name>, member:<id>, user:<email>, or role: with owner, admin, policy_editor, approver, auditor or developer.'],
  ['a number above 1.', 'a number from 2 to 10.'],
  ['- risk (optional): high or critical.', '- risk (optional): low, medium, high or critical.\n- note (optional): one sentence on why the rule is there.'],
  ['env (optional object),', 'env (optional word), context (optional object),'],
];

/** RULE_FIELDS for the spec version of the file the rule is for. */
export function ruleFields(spec: Spec = '0.1'): string {
  if (spec === '0.1') return RULE_FIELDS;
  return SWAPS_V02.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`say: the rule field text no longer holds "${from.slice(0, 40)}"`);
    return text.replace(from, () => to);
  }, RULE_FIELDS);
}

export interface Draft {
  rule: Record<string, unknown>;
  tests: Array<Record<string, unknown>>;
  note?: string;
}

export class SayError extends Error {}

export interface AskOptions {
  provider: Provider;
  model: string;
  key: string;
  sentence: string;
  /** Spec version of the POLICY.md the rule is for. Default 0.1. */
  spec?: Spec;
  fetch?: typeof fetch;
}

/** Send the sentence and the field definitions to the provider; return the text it answers. */
export async function askModel(o: AskOptions): Promise<string> {
  const f = noRedirects(o.fetch);
  const safe = (text: string) => withoutKey(text, o.key);
  let res: Response;
  try {
    if (o.provider === 'anthropic') {
      res = await f('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': o.key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: o.model,
          max_tokens: 16000,
          output_config: { effort: 'low' },
          system: ruleFields(o.spec),
          messages: [{ role: 'user', content: o.sentence }],
        }),
      });
    } else {
      res = await f('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.key}` },
        body: JSON.stringify({
          model: o.model,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: ruleFields(o.spec) },
            { role: 'user', content: o.sentence },
          ],
        }),
      });
    }
  } catch (e) {
    throw new SayError(safe(`could not reach ${o.provider === 'anthropic' ? 'api.anthropic.com' : 'api.openai.com'}: ${(e as Error).message}`));
  }
  const body = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (!res.ok) {
    const err = body?.error as { message?: string } | undefined;
    throw new SayError(safe(`${o.provider} answered ${res.status}${err?.message ? `: ${err.message}` : ''}`));
  }
  if (o.provider === 'anthropic') {
    if (body?.stop_reason === 'refusal') throw new SayError('the model declined to draft this rule; try other words');
    const blocks = Array.isArray(body?.content) ? (body!.content as Array<{ type?: string; text?: string }>) : [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
    if (!text) throw new SayError('the model sent no text');
    return text;
  }
  const choice = (body?.choices as Array<{ message?: { content?: string; refusal?: string } }> | undefined)?.[0]?.message;
  if (choice?.refusal) throw new SayError('the model declined to draft this rule; try other words');
  if (!choice?.content) throw new SayError('the model sent no text');
  return choice.content;
}

/** Read the model's answer as a draft. */
export function parseDraft(text: string): Draft {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  let v: unknown;
  try {
    v = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    throw new SayError('the model did not answer with JSON');
  }
  const d = v as Partial<Draft>;
  if (!d || typeof d !== 'object' || !d.rule || typeof d.rule !== 'object' || !Array.isArray(d.tests)) {
    throw new SayError('the answer has no rule and tests');
  }
  return { rule: d.rule as Record<string, unknown>, tests: d.tests as Array<Record<string, unknown>>, ...(typeof d.note === 'string' && d.note.trim() ? { note: d.note.trim() } : {}) };
}

/** The rules and tests blocks for a draft. Values are written as JSON, which YAML reads as is. */
export function renderDraft(d: Draft): string {
  const r = d.rule;
  const lines = ['```rules', `- id: ${JSON.stringify(r.id)}`];
  const match = (r.match ?? {}) as Record<string, unknown>;
  lines.push('  match:', `    action: ${JSON.stringify(match.action)}`);
  if (match.when !== undefined) lines.push(`    when: ${JSON.stringify(match.when)}`);
  for (const [k, v] of Object.entries(match)) if (k !== 'action' && k !== 'when') lines.push(`    ${k}: ${JSON.stringify(v)}`);
  for (const [k, v] of Object.entries(r)) if (k !== 'id' && k !== 'match') lines.push(`  ${k}: ${JSON.stringify(v)}`);
  lines.push('```', '', '```tests');
  for (const t of d.tests) {
    const keys = Object.keys(t);
    keys.forEach((k, i) => lines.push(`${i === 0 ? '- ' : '  '}${k}: ${JSON.stringify(t[k])}`));
  }
  lines.push('```');
  return lines.join('\n');
}

/**
 * Check a draft the way POLICY.md is checked: the rule and tests must pass validation, and every
 * test must give its expected answer against the rule alone. Returns the problems, empty when
 * the draft is good.
 */
export function checkDraft(d: Draft, spec: Spec = '0.1'): string[] {
  const text = `---\npolicy: say\nspec: "${spec}"\ndefault:\n  effect: auto_approve\n---\n\n## Draft\n\n${renderDraft(d)}\n`;
  const policy = loadPolicy('DRAFT.md', { cwd: process.cwd(), readFile: (abs) => (abs.replace(/\\/g, '/').endsWith('/DRAFT.md') ? text : undefined) });
  const problems = policy.diagnostics.filter((x) => x.severity === 'error').map((x) => formatDiagnostic(x).replace(/^DRAFT\.md:\d+:\d+ /, ''));
  if (hasErrors(policy)) return problems;
  if (policy.tests.length === 0) return ['the draft has no tests'];
  for (const t of policy.tests) {
    const got = evaluate(policy, t);
    if (got.effect !== t.expect) problems.push(`test ${t.name ? `"${t.name}" ` : ''}(${t.action} ${JSON.stringify(t.args)}) expects ${t.expect} but the rule gives ${got.effect}`);
  }
  return problems;
}
