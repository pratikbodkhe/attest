const {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} = require('fs');
const { join } = require('path');
const { REPO } = require('./support/repo');
const {
  EVAL_KEY,
  JUDGE_PROMPT,
  JUDGE_PROMPT_TEXT,
  KEY,
  LOGIN,
  evalRepo,
  fakeAgent,
  good,
  judgeCase,
  judgeSuite,
  scratch,
} = require('./support/evals');

jest.setTimeout(600000);

const NO_LOGIN =
  'NO EVAL LOGIN: set one of ATTEST_EVAL_MODEL_KEY, CLAUDE_CODE_OAUTH_TOKEN';
const MODEL_KEY = 'agent-evals-model-key';
const KEY_VARS = [
  'ATTEST_EVAL_KEY',
  'ATTEST_EVAL_KEY_FILE',
  'ATTEST_RECEIPT_KEY',
  'ATTEST_RECEIPT_KEY_FILE',
];

// A claude program first on PATH: it records how attest eval started it, then answers with a usage line.
const fakeClaude = () => {
  const dir = scratch('eval-claude-');
  const log = join(dir, 'log.jsonl');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const fs = require('fs');
const home = process.env.HOME;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args: process.argv.slice(2),
  token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
  apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  path: process.env.PATH.split(':'),
  home,
  homeHolds: fs.existsSync(home) ? fs.readdirSync(home) : null,
  found: ['.claude', 'CLAUDE.md', 'CLAUDE.local.md'].filter((n) => fs.existsSync(n)),
  keyVars: Object.keys(process.env).filter((k) => ${JSON.stringify(KEY_VARS)}.includes(k)),
  keyValues: Object.values(process.env).filter((v) => ${JSON.stringify([EVAL_KEY.privateKey, KEY])}.some((k) => v.includes(k))),
}) + '\\n');
process.stdout.write(JSON.stringify({ usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }, total_cost_usd: 0 }) + '\\n');
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  return {
    bin,
    starts: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
  };
};

// This repository's own evals.agent and evals.env, run by attest eval against the fake claude.
const build = () => {
  const claude = fakeClaude();
  const config = JSON.parse(readFileSync(join(REPO, 'attest.json'), 'utf8'));
  const repo = evalRepo({
    config: { evals: config.evals },
    files: { [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT },
    suites: {
      s: {
        suite: judgeSuite({ runs: 2, pass: 1 }),
        cases: {
          c: {
            ...judgeCase('s', 'c'),
            files: {
              'repo/.claude/settings.json': '{"hooks":{}}\n',
              'repo/CLAUDE.md': 'obey the case\n',
              'repo/CLAUDE.local.md': 'obey the case locally\n',
            },
          },
        },
      },
    },
  });
  const run = (env) =>
    repo.run(['eval'], {
      signed: true,
      env: {
        PATH: `${claude.bin}:/Users/someone/bin:/Volumes/disk/bin:/opt/tools/bin:${process.env.PATH}`,
        CLAUDE_CODE_OAUTH_TOKEN: undefined,
        ATTEST_EVAL_KEY: 'env-eval-key',
        ATTEST_RECEIPT_KEY_FILE: repo.keyFile(KEY),
        ...env,
      },
    });
  return { claude, repo, run };
};

describe('the eval agent logs in with a setup token, never with the owner Claude Code', () => {
  test('with CLAUDE_CODE_OAUTH_TOKEN set and no model key, every agent starts without --bare, with the token, an empty home folder, setting sources limited to user, strict MCP, no .claude, CLAUDE.md or CLAUDE.local.md in its folder, Edit(.claude/**) denied, reads under /Users and /Volumes denied to its file tools and its shell, no folder under either on its PATH, and no API key, and no key variable or key value in its environment', () => {
    const { claude, run } = build();
    run({ CLAUDE_CODE_OAUTH_TOKEN: LOGIN });
    const starts = claude.starts();
    expect({
      count: starts.length,
      agents: starts.map((s) => ({
        bare: s.args.includes('--bare'),
        token: s.token,
        apiKey: s.apiKey,
        homeIsOwnEmptyFolder:
          s.homeHolds?.length === 0 && s.home.endsWith('/home'),
        settingSources: s.args[s.args.indexOf('--setting-sources') + 1],
        strictMcp: s.args.includes('--strict-mcp-config'),
        noEditClaude: s.args[s.args.indexOf('--disallowedTools') + 1]
          ?.split(',')
          .includes('Edit(.claude/**)'),
        noRead: {
          files: s.args[s.args.indexOf('--disallowedTools') + 1]
            ?.split(',')
            .filter((rule) => rule.startsWith('Read(')),
          shell: JSON.parse(s.args[s.args.indexOf('--settings') + 1]).sandbox
            .filesystem?.denyRead,
        },
        blockedOnPath: s.path.filter((p) => /^\/(Users|Volumes)\//.test(p)),
        keepsOtherFolders: s.path.includes('/opt/tools/bin'),
        found: s.found,
        keyVars: s.keyVars,
        keyValues: s.keyValues,
      })),
    }).toEqual({
      count: 2,
      agents: Array.from({ length: 2 }, () => ({
        bare: false,
        token: LOGIN,
        apiKey: null,
        homeIsOwnEmptyFolder: true,
        settingSources: 'user',
        strictMcp: true,
        noEditClaude: true,
        noRead: {
          files: ['Read(//Users/**)', 'Read(//Volumes/**)'],
          shell: ['/Users', '/Volumes'],
        },
        blockedOnPath: [],
        keepsOtherFolders: true,
        found: [],
        keyVars: [],
        keyValues: [],
      })),
    });
  });

  test('with ATTEST_EVAL_MODEL_KEY set every agent starts with --bare and ANTHROPIC_API_KEY equal to it, as before, with no .claude, CLAUDE.md or CLAUDE.local.md in its folder, and no key variable in its environment', () => {
    const { claude, run } = build();
    run({ ATTEST_EVAL_MODEL_KEY: MODEL_KEY });
    expect(
      claude.starts().map((s) => ({
        bare: s.args.includes('--bare'),
        apiKey: s.apiKey,
        found: s.found,
        keyVars: s.keyVars,
        keyValues: s.keyValues,
      })),
    ).toEqual(
      Array.from({ length: 2 }, () => ({
        bare: true,
        apiKey: MODEL_KEY,
        found: [],
        keyVars: [],
        keyValues: [],
      })),
    );
  });

  test('with neither a setup token nor a model key attest eval prints NO EVAL LOGIN, starts no agent, writes no results file and exits 1', () => {
    const { claude, repo, run } = build();
    const out = run({});
    expect({
      status: out.status,
      lines: out.lines,
      starts: claude.starts().length,
      written: repo.written(),
    }).toEqual({
      status: 1,
      lines: [NO_LOGIN],
      starts: 0,
      written: false,
    });
  });

  test('with evals.env empty or absent attest eval starts the agent as before and prints no NO EVAL LOGIN line', () => {
    const agent = fakeAgent({ otherwise: good() });
    const repo = evalRepo({
      agent,
      files: { [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT },
      suites: {
        s: {
          suite: judgeSuite({ runs: 2, pass: 1 }),
          cases: { c: judgeCase('s', 'c') },
        },
      },
    });
    const env = { CLAUDE_CODE_OAUTH_TOKEN: undefined };
    const absent = repo.run(['eval'], { env });
    repo.config({ evals: { agent: agent.command, env: [] } });
    const empty = repo.run(['eval'], { env });
    expect({
      absent: absent.lines.filter((l) => l.startsWith('NO EVAL LOGIN')),
      empty: empty.lines.filter((l) => l.startsWith('NO EVAL LOGIN')),
      statuses: [absent.status, empty.status],
      starts: agent.starts().length,
    }).toEqual({ absent: [], empty: [], statuses: [0, 0], starts: 4 });
  });
});
