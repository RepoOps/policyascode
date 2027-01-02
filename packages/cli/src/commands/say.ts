import { guardPolicyWrite } from '../roles/guard.js';
import type { RolesGithub } from '../roles/github.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanKey } from '../connect/safe.js';
import { DEFAULT_MODELS, KEY_VARS, SayError, askModel, checkDraft, parseDraft, renderDraft, type Provider } from '../say/index.js';
import { parsePolicy } from '../parse/index.js';
import { specOf } from '../schema/index.js';
import type { Spec } from '../types.js';
import { POLICY_FILE, loadSource, resolveSource, type CommandOptions } from './shared.js';
import { TerminalCancelled } from '../ui/terminal.js';

/** The spec version of a POLICY.md, or 0.1 when there is none to read. A config is not loaded. */
function specOfFile(abs: string): Spec {
  if (!/\.md$/i.test(abs) || !existsSync(abs)) return '0.1';
  return specOf(parsePolicy(readFileSync(abs, 'utf8'))) ?? '0.1';
}

export interface SayOptions extends CommandOptions {
  sentence: string;
  provider?: string;
  model?: string;
  write?: boolean;
  /** Who signed in to GitHub, for the roles check before a write. Default: gh. */
  github?: RolesGithub;
  /** Environment to read keys from. Default: process.env. */
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

/**
 * Turn one sentence into a draft rule and tests with the person's own model key. Sends the
 * sentence and the rule field definitions to that provider, nothing else. The draft is checked
 * like any POLICY.md before it is printed.
 */
export async function sayCommand(opts: SayOptions): Promise<number> {
  const io = opts.io;
  const env = opts.env ?? process.env;
  const sentence = opts.sentence.trim();
  if (!sentence) {
    io.err('error: say needs a sentence, for example: policyascode say "never let agents touch the billing tables"');
    return 1;
  }
  let provider: Provider;
  if (opts.provider !== undefined) {
    if (opts.provider !== 'anthropic' && opts.provider !== 'openai') {
      io.err('error: --provider is anthropic or openai');
      return 1;
    }
    provider = opts.provider;
  } else if (env.ANTHROPIC_API_KEY) provider = 'anthropic';
  else if (env.OPENAI_API_KEY) provider = 'openai';
  else {
    io.err('say drafts a rule with your own model key, and none is set.');
    io.err('Set ANTHROPIC_API_KEY (Anthropic) or OPENAI_API_KEY (OpenAI) in this shell, then run say again.');
    io.err('It sends your sentence and the rule field definitions to that provider, and nothing else.');
    io.err('Without a key, write the rule by hand: https://policyascode.com/docs/spec');
    return 1;
  }
  const given = env[KEY_VARS[provider]];
  if (!given) {
    io.err(`error: --provider ${provider} needs ${KEY_VARS[provider]} set in this shell.`);
    return 1;
  }
  const clean = cleanKey(given, KEY_VARS[provider]);
  if ('problem' in clean) {
    io.err(`error: ${clean.problem}`);
    return 1;
  }
  const key = clean.key;
  const model = opts.model ?? env.POLICYASCODE_MODEL ?? DEFAULT_MODELS[provider];
  if (!model) {
    io.err(`error: --provider ${provider} has no default model; pass --model <id> or set POLICYASCODE_MODEL.`);
    return 1;
  }

  io.out(`asking ${provider} (${model}); sending your sentence and the rule field definitions, nothing else`);
  const spec = specOfFile(resolve(opts.cwd, opts.file ?? POLICY_FILE));
  let draft;
  try {
    const text = await askModel({ provider, model, key, sentence, spec, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    draft = parseDraft(text);
  } catch (e) {
    if (e instanceof SayError) {
      io.err(`error: ${e.message}`);
      return 1;
    }
    throw e;
  }
  const problems = checkDraft(draft, spec);
  const block = renderDraft(draft);
  if (problems.length) {
    io.err('The draft did not pass the checks, so it is not ready to use:');
    for (const p of problems) io.err(`  ${p}`);
    io.err('');
    io.err(block);
    io.err('');
    io.err('Run say again with clearer words, or fix the draft by hand.');
    return 1;
  }
  io.out('');
  io.out(block);
  io.out('');
  if (draft.note) io.out(`note from the model: ${draft.note}`);
  io.out(`The draft is valid and its ${draft.tests.length} tests pass against the rule alone. Read it before you use it.`);

  let add = Boolean(opts.write);
  if (!add && io.screen) {
    try {
      const what = await io.screen.select('What now?', [{ value: 'add', label: `Add to ${opts.file ?? POLICY_FILE}` }, { value: 'edit', label: 'Edit the sentence', hint: '{d|asks your model again}' }, { value: 'leave', label: 'Leave it' }]);
      if (what === 'edit') return await sayCommand({ ...opts, sentence: await io.screen.text('The rule in one sentence', { start: sentence }) });
      if (what === 'leave') return 0;
      add = true;
    } catch (e) {
      if (e instanceof TerminalCancelled) return 0;
      throw e;
    }
  }
  if (!add) {
    io.out('Paste it into POLICY.md, or run say again with --write to add it at the end.');
    return 0;
  }
  let src;
  try {
    src = resolveSource(opts.cwd, opts.file, opts.noConfig);
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    return 1;
  }
  if (src.config || src.generatedFrom) {
    io.err(`error: the policy is written in ${src.config ?? src.generatedFrom}; copy the rule into it. say --write only edits a POLICY.md.`);
    return 1;
  }
  const abs = resolve(opts.cwd, src.entry);
  if (!existsSync(abs)) {
    io.err(`error: ${src.entry} does not exist; run "policyascode init" first, then say --write.`);
    return 1;
  }
  const text = readFileSync(abs, 'utf8');
  const may = guardPolicyWrite(opts.cwd, text, `add a rule to ${src.entry}`, opts.github);
  if (!may.ok) {
    io.err(`error: ${may.reason}`);
    return 1;
  }
  const next = `${text.replace(/\s*$/, '')}\n\n## ${sentence.replace(/\s+/g, ' ').replace(/^#+\s*/, '')}\n\nDrafted by policyascode say from the sentence above. Review it.\n\n${block}\n`;
  writeFileSync(abs, next, 'utf8');
  const after = await loadSource(opts.cwd, opts.file, opts.noConfig);
  const errors = after.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length) {
    writeFileSync(abs, text, 'utf8');
    io.err(`error: adding the rule would break ${src.entry} (${errors[0]!.code}: ${errors[0]!.message}), so it was left as it was.`);
    return 1;
  }
  io.out(`added the rule and its tests to ${src.entry}. Run "policyascode test": an earlier rule that matches first wins, and test shows it.`);
  return 0;
}
