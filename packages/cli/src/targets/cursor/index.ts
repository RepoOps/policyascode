import { CURSOR_ACTIONS, CURSOR_EVENTS, hookChecks } from '../../hook/actions.js';
import { matchAction } from '../../eval/index.js';
import type { MergedPolicy, MergedRule } from '../../types.js';
import { VERSION } from '../../version.js';
import { GENERATED_LINE, renderBody, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';
import { JsonDoc, NPX_VERSION, createdHooksBefore, handlerLine, parseObject, pickInstall, recordedHooks, updateFlatHooks, type HookHandler, type HookState } from '../hook-files.js';

export const CURSOR_RULE = '.cursor/rules/policy.mdc';
export const CURSOR_HOOKS = '.cursor/hooks.json';
export const CURSOR_STATE = '.policyascode/cursor.json';
/** Seconds Cursor waits for the hook. */
export const CURSOR_HOOK_TIMEOUT = 60;

/** Where the rule file records the hook entries build wrote. */
const RECORD_RE = /<!-- policyascode:cursor-hooks (\{.*?\}) -->/;

const FORMS: RegExp[] = [
  new RegExp(`^npx -y --prefer-offline policyascode@${NPX_VERSION} hook cursor$`),
  /^policyascode hook cursor$/,
  /^node \.\/node_modules\/(policyascode|@policyascode\/cli)\/dist\/cli\.js hook cursor$/,
];

/**
 * True when a hook command is one build writes for Cursor, any version, or a custom command
 * (from --hook-command cursor=..., or recorded by an earlier build) that runs `hook cursor`.
 */
export function isOurCursorHook(line: string, custom: Array<string | undefined> = []): boolean {
  if (FORMS.some((re) => re.test(line))) return true;
  return /\bhook\s+cursor$/.test(line) && custom.some((x) => x !== undefined && x === line);
}

/** Rule ids the Cursor hook decides. */
export function cursorHookRules(policy: MergedPolicy): string[] {
  return policy.rules.filter((r) => hookChecks(r, CURSOR_ACTIONS)).map((r) => r.id);
}

function frontMatter(policyName: string): string {
  const description = `Policy "${policyName}" from POLICY.md`.replace(/"/g, "'");
  return `---\ndescription: ${description}\nglobs:\nalwaysApply: true\n---\n\n`;
}

/**
 * The handler build writes under each event. Cursor runs project hooks from the project root,
 * so a local copy is found by a relative path.
 */
export function cursorHandler(ctx: TargetContext, existing: string | undefined): { handler: HookHandler; notes: string[] } {
  const ex = existing === undefined ? undefined : existing === 'policyascode hook cursor';
  const override = ctx.hookCommands?.cursor?.trim();
  const install = override ? { kind: 'override' as const, notes: [] } : pickInstall(ctx, 'Cursor', ex);
  const command = override
    ? override
    : install.kind === 'local'
      ? `node ./node_modules/${install.pkg}/dist/cli.js hook cursor`
      : install.kind === 'global'
        ? 'policyascode hook cursor'
        : `npx -y --prefer-offline policyascode@${VERSION} hook cursor`;
  const notes = [...install.notes];
  // No "failClosed": with it, Cursor blocks a call when the hook prints nothing, and the hook
  // prints nothing for every call the policy does not stop, so as not to override Cursor's own
  // approvals with an "allow".
  notes.push('The hook entries have no "failClosed": if the hook cannot run, Cursor runs the call unchecked.');
  return { handler: { command, timeout: CURSOR_HOOK_TIMEOUT }, notes };
}

function existingLine(text: string | undefined, custom: Array<string | undefined>): string | undefined {
  if (!text) return undefined;
  try {
    const hooks = (JSON.parse(text) as { hooks?: Record<string, unknown> }).hooks ?? {};
    for (const e of CURSOR_EVENTS) {
      const list = hooks[e];
      for (const h of Array.isArray(list) ? list : []) {
        const line = h && typeof h === 'object' ? handlerLine(h as HookHandler) : undefined;
        if (line && isOurCursorHook(line, custom)) return line;
      }
    }
  } catch {
    // compile reports broken JSON
  }
  return undefined;
}

/**
 * The events worth a hook for this policy: shell commands always (the built-in protections
 * work there), file reads only when a file.read rule is enforced, and MCP calls only when an
 * MCP rule is.
 */
export function cursorEvents(policy: MergedPolicy): string[] {
  const rules = policy.rules.filter((r) => hookChecks(r, CURSOR_ACTIONS));
  if (!rules.length) return [];
  const mcp = (a: string) => a === '*' || a === 'mcp.*' || a.startsWith('mcp.');
  return CURSOR_EVENTS.filter(
    (e) =>
      e === 'beforeShellExecution' ||
      (e === 'beforeReadFile' && rules.some((r) => matchAction(r.match.action, 'file.read'))) ||
      (e === 'beforeMCPExecution' && rules.some((r) => mcp(r.match.action))),
  );
}

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const hooksText = ctx.read(CURSOR_HOOKS);
  const existingRule = ctx.read(CURSOR_RULE);
  if (!ctx.cursorHook) return ruleOnly(policy, ctx, existingRule, hooksText);
  const hooked = new Set(cursorHookRules(policy));
  const events = cursorEvents(policy);
  const enforcedBy = (r: MergedRule) => {
    if (!hooked.has(r.id)) return undefined;
    const readOnly = r.effect === 'require_approval' && r.match.action === 'file.read';
    return `the policyascode hooks in ${CURSOR_HOOKS}${readOnly ? ' (Cursor cannot ask before a file read, so the hook denies it and names the approvers)' : ''}`;
  };
  const body = renderBody(policy, { skipImportedFrom: (f) => f.startsWith('.cursor/') || f === '.cursorrules', enforcedBy, adviceNote: true });

  let hooksOut: string | undefined;
  let createdHooks = false;
  let hookLine: string | undefined;
  const notes: string[] = [];
  if (hooksText !== undefined || hooked.size > 0) {
    const recordText = existingRule ? RECORD_RE.exec(existingRule)?.[1] : undefined;
    const stateText = ctx.read(CURSOR_STATE);
    const custom = [ctx.hookCommands?.cursor?.trim(), ...recordedHooks(recordText, stateText)];
    const want = hooked.size > 0 ? cursorHandler(ctx, existingLine(hooksText, custom)) : undefined;
    if (want) notes.push(...want.notes);
    hookLine = want ? handlerLine(want.handler) : undefined;
    const prior = createdHooksBefore(recordText, stateText);
    if (hooksText === undefined || hooksText.trim() === '') {
      if (want) {
        hooksOut = JSON.stringify({ version: 1, hooks: Object.fromEntries(events.map((e) => [e, [want.handler]])) }, null, 2) + '\n';
        createdHooks = true;
      }
    } else {
      parseObject(hooksText, CURSOR_HOOKS);
      const doc = new JsonDoc(hooksText, CURSOR_HOOKS);
      const common = {
        file: CURSOR_HOOKS,
        managed: ['command', 'failClosed', 'matcher'],
        isOurs: (h: HookHandler) => {
          const line = handlerLine(h);
          return line !== undefined && isOurCursorHook(line, custom);
        },
      };
      // Add or update the entries this policy needs, then take ours out of the other events.
      const added = updateFlatHooks(doc, { ...common, events, handler: want?.handler, createdHooks: prior });
      createdHooks = updateFlatHooks(doc, { ...common, events: CURSOR_EVENTS.filter((e) => !events.includes(e)), handler: undefined, createdHooks: added });
      hooksOut = doc.text;
    }
  }
  const owned: HookState = { ...(hookLine ? { hook: hookLine } : {}), ...(createdHooks ? { createdHooks: true } : {}) };
  const record = hooksOut !== undefined ? `\n\n<!-- policyascode:cursor-hooks ${JSON.stringify(owned)} -->` : '';
  const content = existingRule === undefined ? frontMatter(policy.policy) + upsertBlock(undefined, body + record) : upsertBlock(existingRule, body + record);
  const files: OutputFile[] = [{ path: CURSOR_RULE, content }];
  if (hooksOut !== undefined) {
    files.push({ path: CURSOR_HOOKS, content: hooksOut, ...(notes.length ? { notes } : {}) });
    const state: HookState = { note: `${GENERATED_LINE} The hook entries policyascode added to ${CURSOR_HOOKS}, so the next build can replace them. Do not edit.`, ...owned };
    files.push({ path: CURSOR_STATE, content: JSON.stringify(state, null, 2) + '\n', internal: true });
  }
  return files;
}

/**
 * Without --cursor-hook: the rule file only, every rule as advice. An existing .cursor/hooks.json
 * is left exactly as it is; build says so when it holds entries an earlier build wrote.
 */
function ruleOnly(policy: MergedPolicy, ctx: TargetContext, existingRule: string | undefined, hooksText: string | undefined): OutputFile[] {
  const body = renderBody(policy, { skipImportedFrom: (f) => f.startsWith('.cursor/') || f === '.cursorrules', adviceNote: true });
  const content = existingRule === undefined ? frontMatter(policy.policy) + upsertBlock(undefined, body) : upsertBlock(existingRule, body);
  const notes: string[] = [];
  const recordText = existingRule ? RECORD_RE.exec(existingRule)?.[1] : undefined;
  const custom = [ctx.hookCommands?.cursor?.trim(), ...recordedHooks(recordText, ctx.read(CURSOR_STATE))];
  if (existingLine(hooksText, custom) !== undefined) {
    notes.push(`${CURSOR_HOOKS} holds policyascode hook entries from an earlier build. Without --cursor-hook, build leaves that file as it is and lists every rule as advice for Cursor; build with --cursor-hook to update the entries, or delete them.`);
  } else if (cursorHookRules(policy).length) {
    notes.push(`Every rule reaches Cursor as text. Experimental: "build --cursor-hook" also installs hooks in ${CURSOR_HOOKS} that check shell commands, MCP calls and file reads. They have not been run in Cursor itself yet; see the Cursor guide.`);
  }
  return [{ path: CURSOR_RULE, content, ...(notes.length ? { notes } : {}) }];
}

export const cursor: Target = {
  name: 'cursor',
  detect: (ctx) => ctx.exists('.cursor') || ctx.exists('.cursorrules'),
  compile,
  enforces: (policy, ctx) => (ctx?.cursorHook ? cursorHookRules(policy) : []),
  advises: (policy, ctx) => {
    const hooked = new Set(ctx?.cursorHook ? cursorHookRules(policy) : []);
    return policy.rules.filter((r) => !hooked.has(r.id)).map((r) => r.id);
  },
};
