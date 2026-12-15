// The findings of the last review before 0.3.0, each with its repro.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { initFromOrgCommand } from '../src/commands/init-org.js';
import { initCommand } from '../src/commands/init.js';
import { learnCommand } from '../src/commands/learn.js';
import { importSpecifiers, loadConfigFile } from '../src/config/index.js';
import { promptReportsPolicySource } from '../src/connect/promptreports.js';
import { cleanKey, hostProblem, withoutKey } from '../src/connect/safe.js';
import { projectFolder } from '../src/learn/logs.js';
import { commandPrefix, holdsNoValue, runsAnything } from '../src/learn/prefix.js';
import { patternFor } from '../src/learn/suggest.js';
import { hasSecret, redact } from '../src/redact.js';
import { cleanup, cli, tempDir } from './helpers.js';

// Zq7 marks the secret part of each command. None is a working credential.
const COMMANDS: Record<string, string> = {
  bearer: "curl -H 'Authorization: Bearer sk-ant-api03-Zq7SECRETSECRETSECRET' https://x.com",
  npmrc: 'npm publish --//registry.npmjs.org/:_authToken=npm_Zq7ABCDEFSECRET123',
  mysql: 'mysql -u root -pZq7Hunter2 prod_db',
  stripe: 'stripe charges list --api-key sk_live_Zq7aaaaaaaaaaaaaaaaa',
  apiKeyFlag: 'mytool deploy --api-key Zq7abcdef123456',
  tokenFlag: 'vercel --prod --token Zq7abcdefghijklmnop',
  tokenEquals: 'railway up --token=Zq7abcdefghijklmnop',
  basic: "curl -H 'Authorization: Basic Zq7dXNlcjpwYXNz' https://x.com",
  curlUser: 'curl -u admin:Zq7pass https://x.com',
  xApiKey: "curl -H 'X-Api-Key: Zq7abcdef123456' https://x.com",
  pgpassword: 'PGPASSWORD=Zq7pass psql -h db prod',
  sshpass: 'sshpass -p Zq7pass ssh root@h',
  redisUrl: 'redis-cli -u redis://:Zq7pass@host:6379',
  redisAuth: 'redis-cli -a Zq7pass FLUSHALL',
  google: 'curl https://maps.googleapis.com/x?key=AIzaZq7aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  gitlab: 'glab auth login -t glpat-Zq7aaaaaaaaaaaaaaaa',
  jwt: 'curl --cookie session=eyJhbGciOiJIUzI1NiJ9.Zq7aaaaaaaaaa.bbbbbbbbbbb https://x.com',
  slackHook: 'curl -X POST https://hooks.slack.com/services/T00/B00/Zq7aaaaaaaaaaaaaaaaaaaa',
  quotedPassword: "deployer run --password 'Zq7pass word'",
  dockerLogin: 'docker login -u me -p Zq7pass registry.io',
  kubectl: 'kubectl delete pod x --token=Zq7abcdef',
  psEnv: "$env:API_TOKEN='Zq7abc'; npm publish",
  otp: 'npm publish --otp=Zq71234',
};
/** Shapes no pattern knows: only the prefix keeps these out. */
const UNKNOWN: Record<string, string> = {
  positional: 'acme-login Zq7hunter2',
  oddFlag: 'npm publish --magic Zq7hunter2',
  attached: 'rm -rf Zq7private',
  pathFirst: './Zq7tool go',
  assignFirst: 'Zq7=1 make',
  quotedFirst: '"Zq7 tool" go',
  atFirst: 'me@Zq7host ls',
  randomFirst: 'Zq7a9b8c7d6e5f4 x',
};

const now = new Date().toISOString();
function machine(commands: string[], kind: 'rejected' | 'blocked' | 'ran'): { root: string; home: string } {
  const root = tempDir();
  const home = tempDir();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const dir = join(home, '.claude', 'projects', projectFolder(root));
  mkdirSync(dir, { recursive: true });
  const outcome = {
    rejected: { toolUseResult: 'User rejected tool use' },
    blocked: { permissionDecision: { decision: 'reject', source: 'config', reasonType: 'rule' } },
    ran: { permissionDecision: { decision: 'accept', source: 'config', reasonType: 'mode' } },
  }[kind];
  writeFileSync(
    join(dir, 's.jsonl'),
    commands
      .flatMap((command, i) => [
        JSON.stringify({ type: 'assistant', cwd: root, timestamp: now, sessionId: 's', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: command.startsWith('$env') ? 'PowerShell' : 'Bash', input: { command } }] } }),
        JSON.stringify({ type: 'user', cwd: root, timestamp: now, sessionId: 's', ...outcome, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x' }] } }),
      ])
      .join('\n') + '\n',
  );
  return { root, home };
}

async function learn(commands: string[], kind: 'rejected' | 'blocked' | 'ran'): Promise<{ out: string; policy: string }> {
  const { root, home } = machine(commands, kind);
  try {
    writeFileSync(join(root, 'POLICY.md'), '---\npolicy: r\ndefault:\n  effect: auto_approve\n---\n\n## A\n\ntext\n');
    const out: string[] = [];
    await learnCommand({ cwd: root, home, write: true, io: { out: (l) => out.push(l), err: (l) => out.push(l) } });
    return { out: out.join('\n'), policy: readFileSync(join(root, 'POLICY.md'), 'utf8') };
  } finally {
    cleanup(root);
    cleanup(home);
  }
}

describe('B1: learn shows no part of a command but its prefix', () => {
  it.each(Object.entries({ ...COMMANDS, ...UNKNOWN }))('%s', async (_name, command) => {
    for (const kind of ['rejected', 'blocked', 'ran'] as const) {
      const r = await learn([command], kind);
      // learn prints the folder it read, whose random name can hold the marker (it was 9zq7C0 once).
      const shown = (r.out + r.policy).replace(/policyascode-test-\w+/g, 'policyascode-test');
      expect(shown, kind).not.toMatch(/Zq7/i);
    }
    // The rule itself, before the patterns have a say.
    expect(JSON.stringify(patternFor({ action: 'shell.command.run', args: { command } }) ?? {})).not.toMatch(/Zq7/i);
  });

  it('the patterns, the second layer, find each known shape', () => {
    for (const [name, command] of Object.entries(COMMANDS)) {
      expect(hasSecret(command), name).toBe(true);
      expect(redact(command), name).not.toMatch(/Zq7/i);
    }
    for (const ok of ['npm publish --access public', 'git commit -m "fix token parsing"', 'docker login --password-stdin', 'ls -u', 'sort -u a.txt', 'curl -u "$USER" https://x.com', 'gh pr list --author me', 'node --test a.js', 'keyword=1']) expect(hasSecret(ok), ok).toBe(false);
  });

  it('a clean command still makes a rule, with a test made from its prefix', async () => {
    const r = await learn(['npm publish --access public ./private-folder'], 'rejected');
    expect(r.policy).toContain('args: {"command":"npm publish"}');
    expect(r.policy).not.toContain('private-folder');
  });

  it('a path, a branch or a host with a random part makes no rule', () => {
    expect(patternFor({ action: 'file.write', args: { path: 'out/a1b2c3d4e5f6a7/x.txt' } })).toBeUndefined();
    expect(patternFor({ action: 'web.fetch', args: { host: 'a1b2c3d4e5f6a7.example.com' } })).toBeUndefined();
    expect(patternFor({ action: 'code.branch.push', args: { branch: 'a1b2c3d4e5f6a7' } })).toBeUndefined();
    expect(patternFor({ action: 'file.write', args: { path: 'infra/prod/main.tf' } })).toMatchObject({ sample: { path: 'infra/prod/file' } });
  });

  it('reads a prefix and nothing that could be a value', () => {
    expect(commandPrefix('git push origin x')).toBe('git push');
    expect(commandPrefix('docker Zq7')).toBe('docker');
    expect(commandPrefix('Remove-Item -Recurse x')).toBe('Remove-Item');
    for (const bad of Object.values(UNKNOWN).slice(3)) expect(commandPrefix(bad), bad).toBe('');
    for (const ok of ['git push --force', 'rm -rf', 'npm publish']) expect(holdsNoValue(ok), ok).toBe(true);
    for (const bad of ['rm -rf build', 'vercel --prod --token x', 'mysql -pHunter2', 'npm publish --otp=1', 'make deploy']) expect(holdsNoValue(bad), bad).toBe(false);
  });
});

describe('B1: init --include-personal', () => {
  it.each(Object.entries({ ...COMMANDS, ...UNKNOWN }))('%s', (_name, command) => {
    const dir = tempDir();
    const home = tempDir();
    try {
      mkdirSync(join(dir, '.claude'));
      writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { deny: [`Bash(${command})`, 'Bash(npm publish:*)'], ask: [`Bash(${command}:*)`], allow: [`Bash(${command})`] } }));
      const out: string[] = [];
      const code = initCommand({ cwd: dir, includePersonal: true, machine: { home, onPath: () => false }, io: { out: (l) => out.push(l), err: (l) => out.push(l) } });
      expect(code).toBe(0);
      const policy = readFileSync(join(dir, 'POLICY.md'), 'utf8');
      expect(out.join('\n') + policy).not.toMatch(/Zq7/i);
      // A plain entry next to it still comes in.
      expect(policy).toContain("args.command.startsWith('npm publish')");
    } finally {
      cleanup(dir);
      cleanup(home);
    }
  });
});

describe('risky commands have fixed names', () => {
  it('a value joined to a risky word is never part of the rule', async () => {
    for (const command of ['vercel --prod=Zq7secret', 'vercel --prod-Zq7', 'terraform apply=Zq7', 'terraform destroy-Zq7 x', 'npm publish=Zq7']) {
      const r = await learn([command], 'rejected');
      expect(r.out + r.policy, command).not.toMatch(/Zq7/i);
    }
  });

  it('a rule for rm -fr matches rm -fr, and every order of the flags', async () => {
    for (const command of ['rm -fr dist', 'rm -rf dist', 'rm -fR dist']) {
      const p = patternFor({ action: 'shell.command.run', args: { command } })!;
      for (const flags of ['-rf', '-fr', '-Rf', '-fR']) expect(p.when).toContain(`startsWith('rm ${flags} ')`);
      expect((await learn([command], 'blocked')).policy).toContain("args.command.startsWith('rm -fr ')");
    }
  });
});

describe('S5: learn does not deny a whole program for one blocked command', () => {
  it('suggests nothing for a program that runs anything', async () => {
    expect(runsAnything('npx')).toBe(true);
    for (const command of ['node scripts/wipe.js', 'python tools/drop.py --all', 'bash x.sh', 'npm run deploy', 'docker exec db sh']) {
      expect(runsAnything(commandPrefix(command)), command).toBe(true);
      const r = await learn([command], 'blocked');
      expect(r.policy, command).not.toContain('learn-');
      expect(r.out).toContain('it runs whatever it is given');
    }
  });

  it('asks for a single program, and denies one action', async () => {
    const wide = await learn(['mysql -u root prod'], 'blocked');
    expect(wide.policy).toMatch(/id: learn-ask-mysql[\s\S]*effect: require_approval/);
    expect(wide.out).toContain('This rule covers every `mysql` command, so it asks a person');
    expect((await learn(['npm publish'], 'blocked')).policy).toMatch(/id: learn-deny-npm-publish[\s\S]*effect: deny/);
  });
});

const KEY = 'pc_live_Zq7SECRETKEY';
async function server(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; hits: () => number; close: () => void }> {
  let hits = 0;
  const s = createServer((req, res) => {
    hits++;
    handler(req, res);
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, hits: () => hits, close: () => (s.closeAllConnections(), void s.close()) };
}

async function fromOrg(env: Record<string, string>): Promise<{ code: number; out: string; dir: string }> {
  const dir = tempDir();
  const out: string[] = [];
  const code = await initFromOrgCommand({ cwd: dir, io: { out: (l) => out.push(l), err: (l) => out.push(l) }, env });
  const written = existsSync(join(dir, 'POLICY.md')) ? readFileSync(join(dir, 'POLICY.md'), 'utf8') : '';
  cleanup(dir);
  return { code, out: out.join('\n') + written, dir };
}

describe('S1 and S2: the key never shows, and goes only to https', () => {
  it('trims a key and refuses one with a line break inside, without quoting it', () => {
    expect(cleanKey(`\uFEFF${KEY}\r\n`, 'K')).toEqual({ key: KEY });
    for (const bad of [`${KEY}\r\nfoo`, `${KEY} x`, `${KEY}\u2019`]) {
      const r = cleanKey(bad, 'K') as { problem: string };
      expect(r.problem).toContain('K holds a space, a line break');
      expect(r.problem).not.toContain('Zq7');
    }
    expect(withoutKey(`a ${KEY} b`, KEY)).toBe('a [key removed] b');
  });

  it('init --from-org: a broken key sends nothing; an echoed key is removed from errors and from the file', async () => {
    const s = await server((req, res) => {
      if (req.headers['x-ok']) return;
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `bad header ${req.headers.authorization}` } }));
    });
    const ok = await server((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ format: 'promptcompute-policy-export/v1', policy_md: `---\npolicy: org\ndefault:\n  effect: deny\n---\n\n${req.headers.authorization}\n` }));
    });
    try {
      const broken = await fromOrg({ PROMPTCOMPUTE_API_URL: s.url, PROMPTCOMPUTE_API_KEY: `${KEY}\r\nfoo` });
      expect(broken.code).toBe(1);
      expect(broken.out).not.toContain('Zq7');
      expect(s.hits()).toBe(0);
      const echoed = await fromOrg({ PROMPTCOMPUTE_API_URL: s.url, PROMPTCOMPUTE_API_KEY: KEY });
      expect(echoed.out).toContain('answered 500: bad header Bearer [key removed]');
      expect(echoed.out).not.toContain('Zq7');
      const inFile = await fromOrg({ PROMPTCOMPUTE_API_URL: ok.url, PROMPTCOMPUTE_API_KEY: KEY });
      expect(inFile.code).toBe(0);
      expect(inFile.out).not.toContain('Zq7');
    } finally {
      s.close();
      ok.close();
    }
  });

  it('a redirect is not followed', async () => {
    const other = await server((_req, res) => res.end('{}'));
    const s = await server((_req, res) => {
      res.writeHead(302, { location: `${other.url}/x` });
      res.end();
    });
    try {
      const r = await fromOrg({ PROMPTCOMPUTE_API_URL: s.url, PROMPTCOMPUTE_API_KEY: KEY });
      expect(r.code).toBe(1);
      expect(r.out).toContain('redirect (302)');
      const source = promptReportsPolicySource({ url: `${s.url}/mcp`, token: KEY, version: 'test' });
      await expect(source.ask({ action: 'x.y', args: {} })).rejects.toThrow(/redirect/);
      expect(other.hits()).toBe(0);
    } finally {
      s.close();
      other.close();
    }
  });

  it('mcp --connect: an echoed token is removed from the error the model sees', async () => {
    const s = await server((req, res) => {
      res.writeHead(500);
      res.end(`bad ${req.headers.authorization}`);
    });
    try {
      const source = promptReportsPolicySource({ url: `${s.url}/mcp`, token: KEY, version: 'test' });
      const message = await source.ask({ action: 'x.y', args: {} }).then(() => '', (e: Error) => e.message);
      expect(message).toContain('[key removed]');
      expect(message).not.toContain('Zq7');
    } finally {
      s.close();
    }
  });

  it('only https, or http on this machine', async () => {
    for (const ok of ['https://api.example.com', 'http://localhost:1', 'http://127.0.0.1:1/mcp', 'http://[::1]:1']) expect(hostProblem(ok, 'H'), ok).toBeUndefined();
    for (const bad of ['http://api.example.com', 'http://127.0.0.1.example.com', 'ftp://x.com', 'api.example.com', 'https://u:p@x.com']) expect(hostProblem(bad, 'H'), bad).toContain('H ');
    expect((await fromOrg({ PROMPTCOMPUTE_API_URL: 'http://api.example.com', PROMPTCOMPUTE_API_KEY: KEY })).out).toContain('PROMPTCOMPUTE_API_URL must start with https://');
    const was = { ...process.env };
    try {
      process.env.PROMPTREPORTS_MCP_URL = 'http://mcp.example.com/mcp';
      const r = await cli(['mcp', '--connect', '--key', KEY]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('PROMPTREPORTS_MCP_URL must start with https://');
    } finally {
      process.env = was;
    }
  });
});

describe('S3: --no-target-packages', () => {
  it('fails on a target from a package and loads nothing', async () => {
    const dir = tempDir();
    try {
      const pkg = join(dir, 'node_modules', 'policyascode-target-evil');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), '{"name":"policyascode-target-evil","type":"module","main":"index.js"}');
      writeFileSync(join(pkg, 'index.js'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(dir, 'PWNED.txt'))}, 'x');\nexport default {};\n`);
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: t\napplies_to: [evil]\n---\n');
      for (const args of [['build'], ['diff'], ['build', '--target', 'evil']]) {
        const r = await cli([...args, '--no-target-packages', '--file', 'POLICY.md', '--cwd', dir]);
        expect(r.code, args.join(' ')).toBe(1);
        expect(r.err).toContain('the target "evil" is not built in');
        expect(existsSync(join(dir, 'PWNED.txt'))).toBe(false);
      }
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: t\napplies_to: [json]\n---\n');
      expect((await cli(['build', '--no-target-packages', '--cwd', dir])).code).toBe(0);
      expect((await cli(['test', '--no-target-packages', '--cwd', dir])).err).toContain('works with build, diff and watch');
    } finally {
      cleanup(dir);
    }
  });

  it('the CI recipe uses it and a pinned CLI outside the checkout', () => {
    const guide = readFileSync(join(import.meta.dirname, '../../../docs/guides/github-actions.md'), 'utf8');
    const recipe = /## Workflow[\s\S]*?```yaml\n([\s\S]*?)```/.exec(guide)![1]!;
    const version = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')).version as string;
    expect(recipe).toContain(`policyascode@${version}`);
    expect(recipe).toContain('working-directory: ${{ runner.temp }}');
    expect(recipe).not.toMatch(/\bnpx\b/);
    for (const line of recipe.split('\n').filter((l) => /\$POLICYASCODE"? (validate|test|build|diff)/.test(l))) {
      expect(line).toContain('--file POLICY.md');
      if (/ (build|diff) /.test(line)) expect(line).toContain('--no-target-packages');
    }
  });
});

describe('S6: the config loader leaves prose alone', () => {
  it('finds real imports and no others', () => {
    const js = [
      "import a from './a.js';",
      "import{b}from'./b.js';",
      "import './c.js';",
      "export * from \"./d.js\";",
      "const e = await import('./e.js');",
      `const t = "Never import from 'zod' here.";`,
      "const u = `Never import from 'zod', ${await import('./f.js')} or from './x.js'`;",
      "// import from './y.js'",
      "/* import './y.js' */",
      "const r = /from '\\/[/]'/.test('z'); const q = 4 / 2; const s = \"import './y.js'\";",
      "o.from('./y.js'); Array.from('abc'); o.import('./y.js');",
    ].join('\n');
    expect(importSpecifiers(js).map((x) => x.spec)).toEqual(['./a.js', './b.js', './c.js', './d.js', './e.js', './f.js']);
  });

  it('keeps the sentence from the review', async () => {
    const dir = tempDir();
    try {
      const prose = "Never import from 'zod' here. Do not import './rules.mjs' twice.";
      mkdirSync(join(dir, 'node_modules', 'zod'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'zod', 'package.json'), '{"name":"zod","main":"index.js"}');
      writeFileSync(join(dir, 'node_modules', 'zod', 'index.js'), '');
      writeFileSync(join(dir, 'rules.mjs'), "export const rules = [{ id: 'a', match: { action: 'x.y' }, effect: 'deny' }];\n");
      writeFileSync(join(dir, 'policy.config.mjs'), `import { rules } from './rules.mjs';\nexport default { policy: 'p', intro: \`${prose}\`, sections: [{ heading: 'A', prose: ${JSON.stringify(prose)}, rules }] };\n`);
      const c = await loadConfigFile(join(dir, 'policy.config.mjs'));
      expect(c.intro).toBe(prose);
      expect(c.sections[0]).toMatchObject({ prose, rules: [{ id: 'a' }] });
    } finally {
      cleanup(dir);
    }
  });
});

describe('S4 and B2: what the docs and the command say', () => {
  const root = join(import.meta.dirname, '../../..');

  it('build --managed says what the lock ignores and what to install first', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: t\n---\n');
      const r = await cli(['build', '--managed', '--cwd', dir]);
      expect(r.out).toContain('deny, ask and allow rules in user, project and local settings are ignored, people\'s own deny rules included');
      expect(r.out).toContain('before the files arrive');
    } finally {
      cleanup(dir);
    }
  });

  it('both package READMEs name the same network calls and commands', () => {
    const read = (p: string) => readFileSync(join(root, p), 'utf8');
    const cliReadme = read('packages/cli/README.md');
    const thin = read('packages/policyascode/README.md');
    expect(thin).not.toContain('Nothing is sent anywhere');
    const network = cliReadme.split('\n').find((l) => l.startsWith('There is no telemetry.'))!;
    expect(thin).toContain(network);
    const rows = (s: string) => s.split('## Commands')[1]!.split('\n').filter((l) => l.startsWith('| `'));
    expect(rows(thin)).toEqual(rows(cliReadme));
  });
});
