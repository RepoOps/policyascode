import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/eval/index.js';
import { decide, type HookInput } from '../src/hook/claude-code.js';
import { loadPolicy } from '../src/merge/index.js';
import { DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW, PACKS, packDigest, packProblem, parsePackRef } from '../src/packs/index.js';
import { policyJson } from '../src/targets/json/index.js';
import { cleanup, errors, policyFrom, tempDir } from './helpers.js';

const PACK = `${DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW}@1`;

const file = (opts: { packs?: string[]; spec?: string; defaultEffect?: string; rules?: string } = {}) => `---
policy: acme
spec: "${opts.spec ?? '0.2'}"
${opts.packs ? `packs:\n${opts.packs.map((p) => `  - ${p}`).join('\n')}\n` : ''}default:
  effect: ${opts.defaultEffect ?? 'auto_approve'}
${opts.defaultEffect === 'require_approval' ? '  approvers: [role:owner]\n' : ''}---

## Everyday work

Run the tests freely.

\`\`\`rules
${opts.rules ?? `- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny`}
\`\`\`
`;

const shell = (command: string) => ({ action: 'shell.command.run', args: { command } });
const effectOf = (text: string, command: string) => evaluate(policyFrom({ 'POLICY.md': text }), shell(command)).effect;

/** Every direct deploy form the task names, plus the other vendor CLIs the pack covers. */
const REFUSED = [
  'vercel --prod',
  'vercel deploy --prod',
  'vercel deploy --prod --yes',
  'vercel --prod --force',
  'vercel deploy --production',
  'npx vercel --prod',
  'npx vercel deploy --prod',
  'pnpm dlx vercel --prod',
  'netlify deploy --prod',
  'netlify deploy --dir dist -p',
  'netlify deploy -p --dir dist',
  'npx netlify deploy --prod',
  'railway up',
  'railway up --service web',
  'kubectl apply -f deploy.yaml',
  'kubectl rollout restart deployment/web',
  'helm upgrade web ./chart',
  'fly deploy',
  'flyctl deploy --remote-only',
  'firebase deploy --only hosting',
  'wrangler deploy',
];

describe('rule packs: deploys-only-through-the-deploy-workflow (wp-201 15.2, 15.3)', () => {
  it('refuses each direct deploy form when the file names the pack', () => {
    const text = file({ packs: [PACK] });
    for (const command of REFUSED) {
      const d = evaluate(policyFrom({ 'POLICY.md': text }), shell(command));
      expect(d.effect, command).toBe('deny');
      expect(d.rule, command).toMatch(/^deploy-pack-/);
    }
  });

  it("allows the repo's own deploy command, and ordinary vendor commands that do not deploy", () => {
    const text = file({ packs: [PACK] });
    for (const command of ['npm run deploy', 'npm run deploy -- --message hi', 'vercel', 'vercel ls', 'vercel deploy', 'vercel env ls', 'netlify status', 'netlify dev -p 8888', 'kubectl get pods', 'railway logs', 'helm list', 'npm test']) {
      expect(effectOf(text, command), command).toBe('auto_approve');
    }
  });

  it("keeps the repo's own deploy command allowed when the default asks, if the file allows it first", () => {
    const own = `- id: own-deploy
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm run deploy')"
  effect: auto_approve`;
    const text = file({ packs: [PACK], defaultEffect: 'require_approval', rules: own });
    expect(effectOf(text, 'npm run deploy')).toBe('auto_approve');
    expect(effectOf(text, 'vercel --prod')).toBe('deny');
    expect(effectOf(text, 'railway up')).toBe('deny');
  });

  it("puts the pack after the file's own rules, so a rule of the file that comes first wins", () => {
    const own = `- id: ask-for-vercel
  match:
    action: shell.command.run
    when: "args.command.startsWith('vercel')"
  effect: require_approval
  approvers: [role:owner]`;
    const p = policyFrom({ 'POLICY.md': file({ packs: [PACK], rules: own }) });
    expect(errors(p)).toEqual([]);
    const ids = p.rules.map((r) => r.id);
    expect(ids[0]).toBe('ask-for-vercel');
    expect(ids.slice(1).every((id) => id.startsWith('deploy-pack-'))).toBe(true);
    expect(evaluate(p, shell('vercel --prod')).rule).toBe('ask-for-vercel');
    expect(evaluate(p, shell('railway up')).effect).toBe('deny');
  });

  it('marks each pack rule with its origin and records the pack and its digest', () => {
    const p = policyFrom({ 'POLICY.md': file({ packs: [PACK] }) });
    expect(errors(p)).toEqual([]);
    expect(p.rules.filter((r) => r.pack === PACK)).toHaveLength(PACKS[0]!.rules.length);
    expect(p.packs).toEqual([{ name: DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW, major: 1, digest: packDigest(PACKS[0]!), file: 'POLICY.md' }]);
    const json = policyJson(p) as { packs: unknown[]; rules: Array<{ id: string; pack?: string }> };
    expect(json.packs).toHaveLength(1);
    expect(json.rules.find((r) => r.id === 'deploy-pack-railway-up')?.pack).toBe(PACK);
  });

  it('changes nothing for a file that does not name the pack', () => {
    const plain = policyFrom({ 'POLICY.md': file() });
    expect(errors(plain)).toEqual([]);
    expect(plain.packs).toBeUndefined();
    expect(plain.rules.map((r) => r.id)).toEqual(['no-force-push-main']);
    expect(plain.rules.some((r) => r.pack !== undefined)).toBe(false);
    expect(policyJson(plain)).not.toHaveProperty('packs');
    for (const command of REFUSED) expect(evaluate(plain, shell(command)).effect, command).toBe('auto_approve');
  });

  it('changes the digest only for the file that names a pack', () => {
    const plain = policyFrom({ 'POLICY.md': file() });
    const again = policyFrom({ 'POLICY.md': file() });
    const withPack = policyFrom({ 'POLICY.md': file({ packs: [PACK] }) });
    expect(again.digest).toBe(plain.digest);
    expect(withPack.digest).not.toBe(plain.digest);
  });

  it('refuses a file that names a pack the CLI does not ship, or a version it does not ship', () => {
    expect(errors(policyFrom({ 'POLICY.md': file({ packs: ['no-such-pack@1'] }) }))).toEqual(['POLICY.md:4:1 packs/unknown']);
    expect(errors(policyFrom({ 'POLICY.md': file({ packs: [`${DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW}@2`] }) }))).toEqual(['POLICY.md:4:1 packs/unknown']);
    expect(errors(policyFrom({ 'POLICY.md': file({ packs: [DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW] }) }))).toEqual(['POLICY.md:4:1 packs/unknown']);
    expect(packProblem(`${DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW}@2`)).toContain('ships @1');
    expect(packProblem(PACK)).toBeUndefined();
    expect(parsePackRef('a-b@12')).toEqual({ name: 'a-b', major: 12 });
  });

  it('refuses the same pack listed twice, and ignores a pack in a 0.1 file with a warning', () => {
    expect(errors(policyFrom({ 'POLICY.md': file({ packs: [PACK, PACK] }) }))).toEqual(['POLICY.md:4:1 packs/duplicate']);
    const old = policyFrom({ 'POLICY.md': file({ packs: [PACK], spec: '0.1' }) });
    expect(errors(old)).toEqual([]);
    expect(old.diagnostics.some((d) => d.code === 'front-matter/unknown-key' && d.message.includes('packs'))).toBe(true);
    expect(old.rules.map((r) => r.id)).toEqual(['no-force-push-main']);
  });

  it('works in a child file, where the pack can only deny', () => {
    const child = `---
policy: acme-web
spec: "0.2"
extends: ../POLICY.md
packs:
  - ${PACK}
---

## Web

Nothing else here.
`;
    const p = policyFrom({ 'POLICY.md': file({ defaultEffect: 'require_approval' }), 'web/POLICY.md': child }, 'web/POLICY.md');
    expect(errors(p)).toEqual([]);
    expect(evaluate(p, shell('railway up')).effect).toBe('deny');
  });

  it('is refused at push, because the hub does not read packs yet', () => {
    const root = join(tmpdir(), 'policyascode-virtual');
    const push = loadPolicy('POLICY.md', { cwd: root, forPush: true, readFile: () => file({ packs: [PACK] }) });
    expect(errors(push)).toContain('POLICY.md:4:1 push/packs');
    expect(policyFrom({ 'POLICY.md': file({ packs: [PACK] }) }).diagnostics.some((d) => d.code === 'push/packs')).toBe(false);
  });

  it('carries a test for each rule, and the pack passes its own tests', () => {
    const pack = PACKS[0]!;
    const p = policyFrom({ 'POLICY.md': file({ packs: [PACK] }) });
    for (const t of pack.tests) expect(evaluate(p, { action: t.action, args: t.args }).effect, t.name).toBe(t.expect);
    for (const rule of pack.rules) {
      expect(pack.tests.some((t) => evaluate(p, { action: t.action, args: t.args }).rule === rule.id), rule.id).toBe(true);
    }
  });
});

describe('rule packs through the Claude Code hook', () => {
  const bash = (command: string, cwd: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd });
  const repo = (text: string): string => {
    const dir = tempDir();
    writeFileSync(join(dir, 'POLICY.md'), text);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    return dir;
  };

  it("refuses the direct forms inside a longer command line and lets the repo's deploy command through", () => {
    const dir = repo(file({ packs: [PACK] }));
    try {
      for (const cmd of [
        'cd app && vercel --prod',
        'npx -y vercel --prod',
        'VERCEL_TOKEN=x vercel deploy --prod',
        '/usr/local/bin/vercel deploy --prod',
        'sudo railway up',
        'kubectl -n prod apply -f deploy.yaml',
        'bash -c "netlify deploy --prod"',
        'echo ok; railway up',
      ]) {
        expect(decide(bash(cmd, dir))?.hookSpecificOutput.permissionDecision, cmd).toBe('deny');
      }
      expect(decide(bash('npm run deploy', dir))).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  it('leaves the same commands alone in a repo that does not name the pack', () => {
    const dir = repo(file());
    try {
      for (const cmd of ['vercel --prod', 'railway up', 'kubectl apply -f x.yaml']) expect(decide(bash(cmd, dir)), cmd).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });
});

describe('rule packs: brain (wp-201 21.14)', () => {
  const BRAIN_PACK = 'brain@1';
  const write = (path: string) => ({ action: 'file.write', args: { path } });
  const decideWrite = (text: string, path: string) => evaluate(policyFrom({ 'POLICY.md': text }), write(path));

  it('asks a maintainer before a change to a session hook', () => {
    const d = decideWrite(file({ packs: [BRAIN_PACK] }), '.claude/hooks/repoops-briefing.mjs');
    expect(d.effect).toBe('require_approval');
    expect(d.rule).toBe('brain-pack-hooks-need-approval');
    expect(d.approvers).toEqual(['role:maintainer']);
  });

  it('leaves the brain pages and everything else to the file and its default', () => {
    const text = file({ packs: [BRAIN_PACK] });
    for (const path of ['.claude/brain/errors.md', '.claude/brain/lessons/lessons.jsonl', 'src/index.ts', '.claude/settings.json']) {
      expect(decideWrite(text, path).effect, path).toBe('auto_approve');
    }
  });

  it('changes nothing for a file that does not name the pack', () => {
    expect(decideWrite(file(), '.claude/hooks/repoops-briefing.mjs').effect).toBe('auto_approve');
  });

  it('loads with the deploy pack, with no rule id in common', () => {
    const p = policyFrom({ 'POLICY.md': file({ packs: [BRAIN_PACK, PACK] }) });
    expect(errors(p)).toEqual([]);
    expect(p.rules.map((r) => r.id)).toContain('brain-pack-hooks-need-approval');
    expect(p.rules.map((r) => r.id)).toContain('deploy-pack-vercel-production');
  });

  it('lets a rule of the file that comes first decide for the hooks', () => {
    const own = `- id: owner-edits-hooks
  match:
    action: file.write
    when: "glob(args.path, '.claude/hooks/**')"
  effect: auto_approve`;
    expect(decideWrite(file({ packs: [BRAIN_PACK], rules: own }), '.claude/hooks/repoops-briefing.mjs').effect).toBe('auto_approve');
  });

  it("passes the pack's own tests and puts the rule and its approvers in the digest", () => {
    const pack = PACKS.find((k) => k.name === 'brain')!;
    const text = file({ packs: [BRAIN_PACK] });
    for (const t of pack.tests) expect(evaluate(policyFrom({ 'POLICY.md': text }), { action: t.action, args: t.args }).effect, t.name).toBe(t.expect);
    const changed = { ...pack, rules: pack.rules.map((r) => ({ ...r, approvers: ['role:owner'] })) };
    expect(packDigest(changed)).not.toBe(packDigest(pack));
  });
});
