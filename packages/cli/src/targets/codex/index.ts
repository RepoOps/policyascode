import { CODEX_ACTIONS, hookChecks } from '../../hook/actions.js';
import type { MergedPolicy, MergedRule } from '../../types.js';
import { VERSION } from '../../version.js';
import { GENERATED_LINE, renderBody, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';
import { JsonDoc, NPX_VERSION, createdHooksBefore, handlerLine, parseObject, pickInstall, recordedHooks, updateNestedHook, type HookHandler, type HookState } from '../hook-files.js';

export const AGENTS_MD = 'AGENTS.md';
export const CODEX_HOOKS = '.codex/hooks.json';
export const CODEX_STATE = '.policyascode/codex.json';
/** Seconds Codex waits for the hook. */
export const CODEX_HOOK_TIMEOUT = 60;

/** Where the AGENTS.md block records the hook entry build wrote. */
const RECORD_RE = /<!-- policyascode:codex-hooks (\{.*?\}) -->/;

/** On POSIX shells: a hook that cannot run exits 2, which Codex treats as a deny. */
const SH_BLOCK = ' || exit 2';
/** On Windows Codex runs hook commands with PowerShell, where `||` is not available in 5.1. */
const PS_BLOCK = '; if ($LASTEXITCODE -ne 0) { exit 2 }';

const LOCAL_RE = /^node "\$\(git rev-parse --show-toplevel\)\/node_modules\/(policyascode|@policyascode\/cli)\/dist\/cli\.js" hook codex$/;
const FORMS: RegExp[] = [new RegExp(`^npx -y --prefer-offline policyascode@${NPX_VERSION} hook codex$`), /^policyascode hook codex$/, LOCAL_RE];

/** The hook command without the "exit 2 on failure" part. */
function core(line: string): string {
  if (line.endsWith(SH_BLOCK)) return line.slice(0, -SH_BLOCK.length);
  if (line.endsWith(PS_BLOCK)) return line.slice(0, -PS_BLOCK.length);
  return line;
}

/**
 * True when a hook command is one build writes for Codex, any version, or a custom command
 * (from --hook-command codex=..., or recorded by an earlier build) that runs `hook codex`.
 */
export function isOurCodexHook(line: string, custom: Array<string | undefined> = []): boolean {
  const c = core(line);
  if (FORMS.some((re) => re.test(c))) return true;
  return /\bhook\s+codex$/.test(c) && custom.some((x) => x !== undefined && core(x) === c);
}

/** Rule ids the Codex hook decides. */
export function codexHookRules(policy: MergedPolicy): string[] {
  return policy.rules.filter((r) => hookChecks(r, CODEX_ACTIONS)).map((r) => r.id);
}

/**
 * The handler build writes. The command resolves the repo root with git, because Codex runs
 * hook commands in the session's working folder, which may be a subfolder.
 */
export function codexHandler(ctx: TargetContext, existing: string | undefined): { handler: HookHandler; notes: string[] } {
  const ex = existing === undefined ? undefined : core(existing) === 'policyascode hook codex';
  const override = ctx.hookCommands?.codex?.trim();
  const install = override ? { kind: 'override' as const, notes: [] } : pickInstall(ctx, 'Codex', ex);
  const cmd = override
    ? override
    : install.kind === 'local'
      ? `node "$(git rev-parse --show-toplevel)/node_modules/${install.pkg}/dist/cli.js" hook codex`
      : install.kind === 'global'
        ? 'policyascode hook codex'
        : `npx -y --prefer-offline policyascode@${VERSION} hook codex`;
  const notes = [...install.notes];
  const failOpen = ctx.hookFailOpen === true;
  if (failOpen) notes.push(`The hook entry does not exit 2 when the hook cannot run (--hook-fail-open): if it cannot run, Codex runs the tool call unchecked.`);
  notes.push('Codex runs a project hook only in a trusted project, and only after someone reviews it with /hooks. Until then nothing is checked. A changed entry needs a new review.');
  const handler: HookHandler = {
    type: 'command',
    command: failOpen ? cmd : cmd + SH_BLOCK,
    ...(failOpen ? {} : { commandWindows: cmd + PS_BLOCK }),
    timeout: CODEX_HOOK_TIMEOUT,
    statusMessage: 'Checking POLICY.md',
  };
  return { handler, notes };
}

function existingLine(text: string | undefined, custom: Array<string | undefined>): string | undefined {
  if (!text) return undefined;
  try {
    const groups = (JSON.parse(text) as { hooks?: { PreToolUse?: Array<{ hooks?: HookHandler[] }> } }).hooks?.PreToolUse;
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const line = h && typeof h === 'object' ? handlerLine(h) : undefined;
        if (line && isOurCodexHook(line, custom)) return line;
      }
    }
  } catch {
    // compile reports broken JSON
  }
  return undefined;
}

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const hooked = new Set(codexHookRules(policy));
  const hooksText = ctx.read(CODEX_HOOKS);
  const agentsMd = ctx.read(AGENTS_MD);
  const enforcedBy = (r: MergedRule) =>
    hooked.has(r.id) ? `the policyascode PreToolUse hook in ${CODEX_HOOKS}${r.effect === 'require_approval' ? ' (Codex hooks cannot ask, so it denies the call and names the approvers)' : ''}` : undefined;
  const body = renderBody(policy, { skipImportedFrom: (f) => f === AGENTS_MD, enforcedBy, adviceNote: true });
  const files: OutputFile[] = [];
  let hooksOut: string | undefined;
  let createdHooks = false;
  let hookLine: string | undefined;
  const notes: string[] = [];
  if (hooksText !== undefined || hooked.size > 0) {
    const recordText = agentsMd ? RECORD_RE.exec(agentsMd)?.[1] : undefined;
    const stateText = ctx.read(CODEX_STATE);
    const custom = [ctx.hookCommands?.codex?.trim(), ...recordedHooks(recordText, stateText)];
    const want = hooked.size > 0 ? codexHandler(ctx, existingLine(hooksText, custom)) : undefined;
    if (want) notes.push(...want.notes);
    hookLine = want ? handlerLine(want.handler) : undefined;
    const prior = createdHooksBefore(recordText, stateText);
    if (hooksText === undefined || hooksText.trim() === '') {
      if (want) {
        hooksOut = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [want.handler] }] } }, null, 2) + '\n';
        createdHooks = true;
      }
    } else {
      parseObject(hooksText, CODEX_HOOKS);
      const doc = new JsonDoc(hooksText, CODEX_HOOKS);
      createdHooks = updateNestedHook(doc, {
        file: CODEX_HOOKS,
        event: 'PreToolUse',
        handler: want?.handler,
        managed: ['command', 'commandWindows'],
        isOurs: (h) => {
          const line = handlerLine(h);
          return line !== undefined && isOurCodexHook(line, custom);
        },
        createdHooks: prior,
      });
      hooksOut = doc.text;
    }
  }
  const owned: HookState = { ...(hookLine ? { hook: hookLine } : {}), ...(createdHooks ? { createdHooks: true } : {}) };
  const record = hooksOut !== undefined ? `\n\n<!-- policyascode:codex-hooks ${JSON.stringify(owned)} -->` : '';
  files.push({ path: AGENTS_MD, content: upsertBlock(agentsMd, body + record) });
  if (hooksOut !== undefined) {
    files.push({ path: CODEX_HOOKS, content: hooksOut, ...(notes.length ? { notes } : {}) });
    const state: HookState = { note: `${GENERATED_LINE} The hook entry policyascode added to ${CODEX_HOOKS}, so the next build can replace it. Do not edit.`, ...owned };
    files.push({ path: CODEX_STATE, content: JSON.stringify(state, null, 2) + '\n', internal: true });
  }
  return files;
}

export const codex: Target = {
  name: 'codex',
  detect: (ctx) => ctx.exists(AGENTS_MD) || ctx.exists('.codex'),
  compile,
  enforces: (policy) => codexHookRules(policy),
  advises: (policy) => {
    const hooked = new Set(codexHookRules(policy));
    return policy.rules.filter((r) => !hooked.has(r.id)).map((r) => r.id);
  },
};
