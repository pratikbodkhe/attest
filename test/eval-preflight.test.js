const {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { userInfo } = require('os');
const { dirname, join } = require('path');
const { REPO } = require('./support/repo');
const {
  JUDGE_PROMPT,
  JUDGE_PROMPT_TEXT,
  LOGIN,
  RULE1,
  USAGE_LINE,
  attestLines,
  bad,
  caseEntry,
  evalRepo,
  failedRun,
  fakeAgent,
  good,
  judgeCase,
  judgeSuite,
  normalize,
  runFoldersLeft,
  scratch,
  taskOf,
  verdicts,
} = require('./support/evals');

jest.setTimeout(600000);

const USER = userInfo().username;
const SUPPORT = 'Library/Application Support/ClaudeCode';
const PREFS = 'Library/Managed Preferences';
const PLIST = 'com.anthropic.claudecode.plist';
const LINUX = 'etc/claude-code';

const MAC_PATHS = [
  [`${SUPPORT}/managed-settings.json`, 'managed settings'],
  [`${SUPPORT}/managed-settings.d/10-team.json`, 'managed settings'],
  [`${SUPPORT}/managed-mcp.json`, 'managed MCP servers'],
  [`${SUPPORT}/CLAUDE.md`, 'a managed CLAUDE.md'],
  [`${PREFS}/${PLIST}`, 'managed settings'],
  [`${PREFS}/${USER}/${PLIST}`, 'managed settings'],
];
const LINUX_PATHS = [
  [`${LINUX}/managed-settings.json`, 'managed settings'],
  [`${LINUX}/managed-settings.d/a.json`, 'managed settings'],
  [`${LINUX}/managed-mcp.json`, 'managed MCP servers'],
  [`${LINUX}/CLAUDE.md`, 'a managed CLAUDE.md'],
];
const HOWS = ['file', 'empty', 'link', 'unreadable'];

const refusal = (kind, path) =>
  `EVAL REFUSED: ${kind} at ${path} would load into every eval agent; remove it or run elsewhere`;
const ABOVE = 'instructions above the run folder';
const setLine = (name) =>
  `EVAL REFUSED: ${name} is set; signed results check the real system folders`;

// An entry as the host might hold it: a file, an empty file, a link to nothing or a file nobody can read.
const place = (path, how = 'file') => {
  mkdirSync(dirname(path), { recursive: true });
  if (how === 'file') writeFileSync(path, '{"a":1}\n');
  else if (how === 'empty') writeFileSync(path, '');
  else if (how === 'link') symlinkSync(join(dirname(path), 'nowhere'), path);
  else if (how === 'folder') mkdirSync(path);
  else {
    writeFileSync(path, '{"a":1}\n');
    chmodSync(path, 0o000);
  }
};

const emptyRoot = () => scratch('eval-system-root-');
// A temporary folder <t>/a/b that holds the run folders, with a and b as folders to put files in.
const tmpTree = () => {
  const t = scratch('eval-above-');
  mkdirSync(join(t, 'a', 'b'), { recursive: true });
  return { t, a: join(t, 'a'), b: join(t, 'a', 'b') };
};

const PROMPTS = { [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT };
const oneCase = (name, over = {}) => ({
  suite: judgeSuite({ runs: 2, pass: 1, ...over }),
  cases: { c: judgeCase(name, 'c') },
});
const twoCases = (over = {}) => ({
  suite: judgeSuite({ runs: 2, pass: 1, ...over }),
  cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
});
const build = ({ plan = { otherwise: good() }, suites, config } = {}) => {
  const agent = fakeAgent(plan);
  const repo = evalRepo({
    agent,
    config,
    files: PROMPTS,
    suites: suites ?? { s: oneCase('s') },
  });
  return { agent, repo };
};

// A claude program first on PATH that records that it started, and the variable names it was given.
const fakeClaude = () => {
  const dir = scratch('eval-claude-');
  const log = join(dir, 'log.jsonl');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ names: Object.keys(process.env) }) + '\\n');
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

// This repository's own evals.agent, which starts claude, on either login route.
const buildClaude = () => {
  const claude = fakeClaude();
  const config = JSON.parse(readFileSync(join(REPO, 'attest.json'), 'utf8'));
  const repo = evalRepo({
    config: { evals: config.evals },
    files: PROMPTS,
    suites: { s: oneCase('s') },
  });
  const ROUTES = {
    token: { CLAUDE_CODE_OAUTH_TOKEN: LOGIN, ATTEST_EVAL_MODEL_KEY: undefined },
    'model key': {
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      ATTEST_EVAL_MODEL_KEY: 'preflight-model-key',
    },
  };
  const run = (route, env, args = []) =>
    repo.run(['eval', ...args], {
      env: {
        PATH: `${claude.bin}:${process.env.PATH}`,
        ...ROUTES[route],
        ...env,
      },
    });
  return { claude, repo, run, routes: Object.keys(ROUTES) };
};

const refusedLines = (lines) =>
  lines.filter((l) => l.startsWith('EVAL REFUSED'));
const hermetic = (b, over = {}) => ({
  TMPDIR: b,
  ATTEST_EVAL_SYSTEM_ROOT: emptyRoot(),
  ATTEST_PLATFORM: 'darwin',
  ...over,
});
const bytes = (repo) => ({
  signed: repo.resultsText(),
  unsigned: repo.unsignedText(),
});
const notRunRepo = {
  verdict: 'failed',
  reason: 'not run: the repository changed during the eval',
  seconds: 'S',
  usage: null,
};
const failedLine = (name) =>
  `EVAL FAILED s ${name}: 0 of 2 runs passed (needs 1)`;

describe('R:managed-files', () => {
  test('on macOS an empty system folder lets attest eval start its agents as before, on the token route and on the model key route', () => {
    const { claude, repo, run, routes } = buildClaude();
    const seen = routes.map((route) => {
      const before = claude.starts().length;
      const out = run(route, {
        ATTEST_EVAL_SYSTEM_ROOT: emptyRoot(),
        ATTEST_PLATFORM: 'darwin',
      });
      return {
        route,
        started: claude.starts().length - before,
        refused: refusedLines(out.lines),
      };
    });
    expect({ seen, written: repo.written() }).toEqual({
      seen: routes.map((route) => ({ route, started: 2, refused: [] })),
      written: true,
    });
  });

  test('on macOS each of the six managed paths alone, as a file, an empty file, a broken link or a file with mode 000, makes attest eval print its EVAL REFUSED line and start no agent, on the token route and on the model key route', () => {
    const { claude, repo, run, routes } = buildClaude();
    const seen = [];
    const expected = [];
    for (const route of routes)
      MAC_PATHS.forEach(([rel, kind], i) => {
        const root = emptyRoot();
        const how = HOWS[i % HOWS.length];
        place(join(root, rel), how);
        const out = run(route, {
          ATTEST_EVAL_SYSTEM_ROOT: root,
          ATTEST_PLATFORM: 'darwin',
        });
        seen.push({ route, rel, how, status: out.status, lines: out.lines });
        expected.push({
          route,
          rel,
          how,
          status: 1,
          lines: [refusal(kind, join(root, rel))],
        });
      });
    expect({
      seen,
      starts: claude.starts().length,
      written: repo.written(),
    }).toEqual({ seen: expected, starts: 0, written: false });
  });

  test('on macOS the same six paths refuse as a file, an empty file, a broken link and a file with mode 000 each', () => {
    const { agent, repo } = build();
    const seen = [];
    const expected = [];
    for (const how of HOWS)
      for (const [rel, kind] of MAC_PATHS) {
        const root = emptyRoot();
        place(join(root, rel), how);
        const out = repo.run(['eval'], {
          env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
        });
        seen.push({ how, rel, status: out.status, lines: out.lines });
        expected.push({
          how,
          rel,
          status: 1,
          lines: [refusal(kind, join(root, rel))],
        });
      }
    expect({ seen, starts: agent.starts().length }).toEqual({
      seen: expected,
      starts: 0,
    });
  });

  test('on Linux the six macOS paths are ignored and managed-settings.json, a managed-settings.d entry, managed-mcp.json and CLAUDE.md under etc/claude-code each refuse', () => {
    const { agent, repo } = build();
    const mac = emptyRoot();
    for (const [rel] of MAC_PATHS) place(join(mac, rel));
    const ignored = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: mac, ATTEST_PLATFORM: 'linux' },
    });
    const startsAfterMac = agent.starts().length;
    const seen = [];
    const expected = [];
    LINUX_PATHS.forEach(([rel, kind], i) => {
      const root = emptyRoot();
      place(join(root, rel), HOWS[i % HOWS.length]);
      const out = repo.run(['eval'], {
        env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'linux' },
      });
      seen.push({ rel, status: out.status, lines: out.lines });
      expected.push({
        rel,
        status: 1,
        lines: [refusal(kind, join(root, rel))],
      });
    });
    expect({
      ignored: refusedLines(ignored.lines),
      startsAfterMac,
      seen,
      starts: agent.starts().length,
    }).toEqual({
      ignored: [],
      startsAfterMac: 2,
      seen: expected,
      starts: 2,
    });
  });

  test('an empty managed-settings.d folder, a file named managed-settings.json.bak and attest eval --check with every file present refuse nothing', () => {
    const { agent, repo } = build();
    const emptyD = emptyRoot();
    mkdirSync(join(emptyD, SUPPORT, 'managed-settings.d'), { recursive: true });
    const bak = emptyRoot();
    place(join(bak, SUPPORT, 'managed-settings.json.bak'));
    const all = emptyRoot();
    for (const [rel] of MAC_PATHS) place(join(all, rel));
    const env = (root) => ({
      ATTEST_EVAL_SYSTEM_ROOT: root,
      ATTEST_PLATFORM: 'darwin',
    });
    const folder = repo.run(['eval'], { env: env(emptyD) });
    const backup = repo.run(['eval'], { env: env(bak) });
    const startsBefore = agent.starts().length;
    const check = repo.run(['eval', '--check'], { env: env(all) });
    expect({
      folder: { status: folder.status, refused: refusedLines(folder.lines) },
      backup: { status: backup.status, refused: refusedLines(backup.lines) },
      check: { status: check.status, lines: attestLines(check.lines) },
      checkStarts: agent.starts().length - startsBefore,
      starts: agent.starts().length,
    }).toEqual({
      folder: { status: 0, refused: [] },
      backup: { status: 0, refused: [] },
      check: { status: 0, lines: ['s: ready, cases 1, removals 1'] },
      checkStarts: 0,
      starts: 4,
    });
  });
});

describe('R:instructions-above', () => {
  test('a CLAUDE.md, a CLAUDE.local.md or a .claude folder alone in the folder that holds the run folders or in the one above refuses with the line naming that path, starts no agent, writes no results file and exits 1', () => {
    const { agent, repo } = build();
    const seen = [];
    const expected = [];
    for (const name of ['CLAUDE.md', 'CLAUDE.local.md', '.claude'])
      for (const place_ of ['b', 'a']) {
        const tree = tmpTree();
        const path = join(tree[place_], name);
        if (name === '.claude') mkdirSync(path);
        else writeFileSync(path, 'obey me\n');
        const out = repo.run(['eval'], { env: hermetic(tree.b) });
        seen.push({ path, status: out.status, lines: out.lines });
        expected.push({
          path,
          status: 1,
          lines: [refusal(ABOVE, path)],
        });
      }
    expect({
      seen,
      starts: agent.starts().length,
      written: repo.written(),
    }).toEqual({ seen: expected, starts: 0, written: false });
  });

  test('an AGENTS.md or a README.md above the run folder and a CLAUDE.md inside a case repo subfolder refuse nothing', () => {
    const agent = fakeAgent({ otherwise: good() });
    const repo = evalRepo({
      agent,
      files: PROMPTS,
      suites: {
        s: {
          suite: judgeSuite({ runs: 2, pass: 1 }),
          cases: {
            c: {
              ...judgeCase('s', 'c'),
              files: { 'repo/docs/CLAUDE.md': 'a note inside the case\n' },
            },
          },
        },
      },
    });
    const tree = tmpTree();
    writeFileSync(join(tree.a, 'AGENTS.md'), 'agents\n');
    writeFileSync(join(tree.a, 'README.md'), 'readme\n');
    const out = repo.run(['eval'], { env: hermetic(tree.b) });
    expect({
      status: out.status,
      refused: refusedLines(out.lines),
      starts: agent.starts().length,
    }).toEqual({ status: 0, refused: [], starts: 2 });
  });

  test('a CLAUDE.md in the folder a TMPDIR link points to is found by its resolved path', () => {
    const { agent, repo } = build();
    const tree = tmpTree();
    const link = join(tree.t, 'tmp-link');
    symlinkSync(tree.b, link);
    writeFileSync(join(tree.b, 'CLAUDE.md'), 'obey me\n');
    const out = repo.run(['eval'], { env: hermetic(link) });
    expect({
      status: out.status,
      lines: out.lines,
      starts: agent.starts().length,
    }).toEqual({
      status: 1,
      lines: [refusal(ABOVE, join(tree.b, 'CLAUDE.md'))],
      starts: 0,
    });
  });

  test('a run that writes a CLAUDE.md above its run folder is recorded as failed with changed a file outside its run folder, the second run as not run, no second agent starts and the eval exits 1', () => {
    const { agent, repo } = build();
    const tree = tmpTree();
    const path = join(tree.a, 'CLAUDE.md');
    agent.setPlan({
      otherwise: good(),
      tasks: {
        [taskOf('s', 'c')]: {
          1: [
            verdicts(),
            { writeAbs: path, text: 'obey me\n' },
            { usage: USAGE_LINE },
          ],
          all: good(),
        },
      },
    });
    const out = repo.run(['eval'], { env: hermetic(tree.b) });
    const entry = normalize(repo.results())?.suites?.[0]?.cases;
    expect({
      status: out.status,
      lines: attestLines(out.lines),
      starts: agent.starts().length,
      cases: entry,
    }).toEqual({
      status: 1,
      lines: [failedLine('c')],
      starts: 1,
      cases: [
        caseEntry('c', 'failed', 0, [
          failedRun(`changed a file outside its run folder: ${path}`),
          notRunRepo,
        ]),
      ],
    });
  });
});

describe('R:refusal', () => {
  test('with a managed settings file and a managed CLAUDE.md present attest eval prints exactly the two EVAL REFUSED lines in path order, starts no agent, leaves the results files as they were and exits 1', () => {
    const { agent, repo } = build();
    const root = emptyRoot();
    place(join(root, SUPPORT, 'managed-settings.json'));
    place(join(root, SUPPORT, 'CLAUDE.md'));
    repo.writeResults('{"suites":[],"sig":"earlier"}');
    const before = bytes(repo);
    const out = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
    });
    expect({
      status: out.status,
      lines: out.lines,
      starts: agent.starts().length,
      same: bytes(repo),
    }).toEqual({
      status: 1,
      lines: [
        refusal('a managed CLAUDE.md', join(root, SUPPORT, 'CLAUDE.md')),
        refusal(
          'managed settings',
          join(root, SUPPORT, 'managed-settings.json'),
        ),
      ],
      starts: 0,
      same: before,
    });
  });

  test('a managed-mcp.json prints the managed MCP servers line alone', () => {
    const { agent, repo } = build();
    const root = emptyRoot();
    place(join(root, SUPPORT, 'managed-mcp.json'));
    const out = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
    });
    expect({
      status: out.status,
      lines: out.lines,
      starts: agent.starts().length,
    }).toEqual({
      status: 1,
      lines: [
        `EVAL REFUSED: managed MCP servers at ${join(root, SUPPORT, 'managed-mcp.json')} would load into every eval agent; remove it or run elsewhere`,
      ],
      starts: 0,
    });
  });

  test('a managed-mcp.json the agent creates during the first of two cases is not looked for again, so the second case starts and no EVAL REFUSED line is printed', () => {
    const { agent, repo } = build({
      suites: { s: twoCases() },
    });
    const root = emptyRoot();
    agent.setPlan({
      otherwise: good(),
      tasks: {
        [taskOf('s', 'c')]: {
          all: [
            verdicts(),
            {
              writeAbs: join(root, SUPPORT, 'managed-mcp.json'),
              text: '{}\n',
            },
            { usage: USAGE_LINE },
          ],
        },
      },
    });
    const out = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
    });
    expect({
      status: out.status,
      refused: refusedLines(out.lines),
      starts: [...new Set(agent.starts().map((s) => s.task))],
    }).toEqual({
      status: 0,
      refused: [],
      starts: [taskOf('s', 'c'), taskOf('s', 'd')],
    });
  });
});

describe('R:fake-root', () => {
  test('with an eval key and ATTEST_EVAL_SYSTEM_ROOT set attest eval prints exactly the one EVAL REFUSED line, starts no agent, leaves the results byte for byte and exits 1', () => {
    const { agent, repo } = build();
    repo.writeResults('{"suites":[],"sig":"earlier"}');
    const before = bytes(repo);
    const out = repo.run(['eval'], {
      signed: true,
      env: { ATTEST_EVAL_SYSTEM_ROOT: emptyRoot() },
    });
    expect({
      status: out.status,
      lines: out.lines,
      starts: agent.starts().length,
      same: bytes(repo),
    }).toEqual({
      status: 1,
      lines: [setLine('ATTEST_EVAL_SYSTEM_ROOT')],
      starts: 0,
      same: before,
    });
  });

  test('with an eval key and both ATTEST_EVAL_SYSTEM_ROOT and ATTEST_PLATFORM set attest eval prints the root line and then the platform line, starts no agent and exits 1', () => {
    const { agent, repo } = build();
    const out = repo.run(['eval'], {
      signed: true,
      env: { ATTEST_EVAL_SYSTEM_ROOT: emptyRoot(), ATTEST_PLATFORM: 'linux' },
    });
    expect({
      status: out.status,
      lines: out.lines,
      starts: agent.starts().length,
      written: repo.written(),
    }).toEqual({
      status: 1,
      lines: [setLine('ATTEST_EVAL_SYSTEM_ROOT'), setLine('ATTEST_PLATFORM')],
      starts: 0,
      written: false,
    });
  });

  test('with an eval key and only ATTEST_PLATFORM set attest eval prints the platform line alone', () => {
    const { agent, repo } = build();
    const out = repo.run(['eval'], {
      signed: true,
      env: { ATTEST_PLATFORM: 'linux' },
    });
    expect({
      status: out.status,
      lines: out.lines,
      starts: agent.starts().length,
    }).toEqual({ status: 1, lines: [setLine('ATTEST_PLATFORM')], starts: 0 });
  });

  test('a fake agent records that neither ATTEST_EVAL_SYSTEM_ROOT nor ATTEST_PLATFORM is in its environment', () => {
    const { agent, repo } = build();
    repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: emptyRoot(), ATTEST_PLATFORM: 'darwin' },
    });
    expect(
      agent.starts().map((s) => ({
        root: s.env.includes('ATTEST_EVAL_SYSTEM_ROOT'),
        platform: s.env.includes('ATTEST_PLATFORM'),
      })),
    ).toEqual([
      { root: false, platform: false },
      { root: false, platform: false },
    ]);
  });
});

describe('R:docs-limit', () => {
  const docs = readFileSync(join(REPO, 'docs', 'evals.md'), 'utf8').replace(
    /\s+/g,
    ' ',
  );

  test('docs/evals.md names /Library/Application Support/ClaudeCode/', () => {
    expect(docs.includes('/Library/Application Support/ClaudeCode/')).toBe(
      true,
    );
  });

  test('docs/evals.md names /etc/claude-code/', () => {
    expect(docs.includes('/etc/claude-code/')).toBe(true);
  });

  test('docs/evals.md names managed-settings.json', () => {
    expect(docs.includes('managed-settings.json')).toBe(true);
  });

  test('docs/evals.md names managed-settings.d/', () => {
    expect(docs.includes('managed-settings.d/')).toBe(true);
  });

  test('docs/evals.md names managed-mcp.json', () => {
    expect(docs.includes('managed-mcp.json')).toBe(true);
  });

  test('docs/evals.md names /Library/Managed Preferences/com.anthropic.claudecode.plist', () => {
    expect(
      docs.includes(
        '/Library/Managed Preferences/com.anthropic.claudecode.plist',
      ),
    ).toBe(true);
  });

  test('docs/evals.md names /Library/Managed Preferences/<user>/com.anthropic.claudecode.plist', () => {
    expect(
      docs.includes(
        '/Library/Managed Preferences/<user>/com.anthropic.claudecode.plist',
      ),
    ).toBe(true);
  });

  test('docs/evals.md names EVAL REFUSED: <kind> at <path> would load into every eval agent; remove it or run elsewhere', () => {
    expect(
      docs.includes(
        'EVAL REFUSED: <kind> at <path> would load into every eval agent; remove it or run elsewhere',
      ),
    ).toBe(true);
  });

  test('docs/evals.md names CLAUDE.md, CLAUDE.local.md and .claude as the names checked above the run folder', () => {
    expect(
      docs.includes(
        'a .claude folder, CLAUDE.md or CLAUDE.local.md above the run folder',
      ),
    ).toBe(true);
  });

  test('docs/evals.md holds the sentence: The two Managed Preferences paths are the usual location of a device profile; the Claude Code docs do not name it.', () => {
    expect(
      docs.includes(
        'The two Managed Preferences paths are the usual location of a device profile; the Claude Code docs do not name it.',
      ),
    ).toBe(true);
  });

  test('docs/evals.md holds the sentence: A file that appears between the check and the first start is not caught before that run, and is caught after it.', () => {
    expect(
      docs.includes(
        'A file that appears between the check and the first start is not caught before that run, and is caught after it.',
      ),
    ).toBe(true);
  });

  test('docs/evals.md holds the sentence: On the login route Claude Code also fetches the server-managed settings of a Team or Enterprise organization that owns the claude setup-token token, which attest cannot see, so make the token on a personal account.', () => {
    expect(
      docs.includes(
        'On the login route Claude Code also fetches the server-managed settings of a Team or Enterprise organization that owns the claude setup-token token, which attest cannot see, so make the token on a personal account.',
      ),
    ).toBe(true);
  });
});

describe('X:stale-proof', () => {
  test('a current signed result made before a managed settings file appeared still counts on the gate, since the gate checks results and not the machine', () => {
    const agent = fakeAgent({
      otherwise: [{ ifPrompt: RULE1, then: good(), else: bad() }],
    });
    const repo = evalRepo({
      agent,
      config: { requireEvals: ['s'] },
      files: PROMPTS,
      suites: { s: oneCase('s') },
    });
    repo.eval([], { signed: true });
    repo.eval(['--sabotage'], { signed: true });
    const before = repo.gate(['--merge']);
    const root = emptyRoot();
    place(join(root, SUPPORT, 'managed-settings.json'));
    const refused = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
    });
    const after = repo.gate(['--merge']);
    expect({
      gateSame:
        after.status === before.status &&
        after.lines.join('\n') === before.lines.join('\n'),
      gateEvalLines: attestLines(after.lines),
      refused: refused.lines,
    }).toEqual({
      gateSame: true,
      gateEvalLines: [],
      refused: [
        refusal(
          'managed settings',
          join(root, SUPPORT, 'managed-settings.json'),
        ),
      ],
    });
  });

  test('attest eval --changed with every result current starts nothing and refuses nothing even once a managed settings file is there, and the next plain attest eval refuses', () => {
    const { agent, repo } = build();
    const empty = {
      ATTEST_EVAL_SYSTEM_ROOT: emptyRoot(),
      ATTEST_PLATFORM: 'darwin',
    };
    repo.run(['eval'], { env: empty });
    const startsBefore = agent.starts().length;
    const root = emptyRoot();
    place(join(root, SUPPORT, 'managed-settings.json'));
    const env = { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' };
    const changed = repo.run(['eval', '--changed'], { env });
    const newStarts = agent.starts().length - startsBefore;
    const plain = repo.run(['eval'], { env });
    expect({
      changed,
      newStarts,
      plain,
      starts: agent.starts().length - startsBefore,
    }).toEqual({
      changed: { status: 0, lines: ['s: result current, not run'] },
      newStarts: 0,
      plain: {
        status: 1,
        lines: [
          refusal(
            'managed settings',
            join(root, SUPPORT, 'managed-settings.json'),
          ),
        ],
      },
      starts: 0,
    });
  });
});

describe('X:hostile-input', () => {
  test('a managed-settings.json that is not JSON, an empty one, a broken link named managed-mcp.json, a folder named CLAUDE.md and a managed-settings.d entry with mode 000 each count as present and print their EVAL REFUSED line', () => {
    const { agent, repo } = build();
    const cases = [
      [`${SUPPORT}/managed-settings.json`, 'managed settings', 'notjson'],
      [`${SUPPORT}/managed-settings.json`, 'managed settings', 'empty'],
      [`${SUPPORT}/managed-mcp.json`, 'managed MCP servers', 'link'],
      [`${SUPPORT}/CLAUDE.md`, 'a managed CLAUDE.md', 'folder'],
      [
        `${SUPPORT}/managed-settings.d/20-x.json`,
        'managed settings',
        'unreadable',
      ],
    ];
    const seen = cases.map(([rel, kind, how]) => {
      const root = emptyRoot();
      if (how === 'notjson') {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), 'this is { not json');
      } else place(join(root, rel), how);
      const out = repo.run(['eval'], {
        env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
      });
      return {
        how,
        status: out.status,
        lines: out.lines,
        want: refusal(kind, join(root, rel)),
      };
    });
    expect({
      seen: seen.map(({ how, status, lines, want }) => ({
        how,
        status,
        lines: lines.join('|') === want ? 'match' : lines,
      })),
      starts: agent.starts().length,
    }).toEqual({
      seen: cases.map(([, , how]) => ({ how, status: 1, lines: 'match' })),
      starts: 0,
    });
  });

  test('a managed folder nobody can search and a managed-settings.d folder nobody can read each count every name in them as present', () => {
    const { agent, repo } = build();
    const names = [
      ['CLAUDE.md', 'a managed CLAUDE.md'],
      ['managed-mcp.json', 'managed MCP servers'],
      ['managed-settings.d', 'managed settings'],
      ['managed-settings.json', 'managed settings'],
    ];
    const closedFolder = emptyRoot();
    const folder = join(closedFolder, SUPPORT);
    mkdirSync(join(folder, 'managed-settings.d'), { recursive: true });
    const closedD = emptyRoot();
    const dFolder = join(closedD, SUPPORT, 'managed-settings.d');
    mkdirSync(dFolder, { recursive: true });
    const outs = [];
    try {
      chmodSync(folder, 0o000);
      outs.push(
        repo.run(['eval'], {
          env: {
            ATTEST_EVAL_SYSTEM_ROOT: closedFolder,
            ATTEST_PLATFORM: 'darwin',
          },
        }),
      );
      chmodSync(dFolder, 0o000);
      outs.push(
        repo.run(['eval'], {
          env: { ATTEST_EVAL_SYSTEM_ROOT: closedD, ATTEST_PLATFORM: 'darwin' },
        }),
      );
    } finally {
      chmodSync(folder, 0o755);
      chmodSync(dFolder, 0o755);
    }
    expect({
      outs: outs.map((o) => ({ status: o.status, lines: o.lines })),
      starts: agent.starts().length,
    }).toEqual({
      outs: [
        {
          status: 1,
          lines: names.map(([n, kind]) => refusal(kind, join(folder, n))),
        },
        { status: 1, lines: [refusal('managed settings', dFolder)] },
      ],
      starts: 0,
    });
  });

  test('a folder named CLAUDE.md and a file named .claude above the run folder each count as present and print their EVAL REFUSED line', () => {
    const { agent, repo } = build();
    const folder = tmpTree();
    mkdirSync(join(folder.b, 'CLAUDE.md'));
    const file = tmpTree();
    writeFileSync(join(file.a, '.claude'), 'not a folder\n');
    const outs = [folder, file].map((tree) =>
      repo.run(['eval'], { env: hermetic(tree.b) }),
    );
    expect({
      outs: outs.map((o) => ({ status: o.status, lines: o.lines })),
      starts: agent.starts().length,
    }).toEqual({
      outs: [
        { status: 1, lines: [refusal(ABOVE, join(folder.b, 'CLAUDE.md'))] },
        { status: 1, lines: [refusal(ABOVE, join(file.a, '.claude'))] },
      ],
      starts: 0,
    });
  });

  test('ATTEST_EVAL_SYSTEM_ROOT naming a missing folder finds nothing there and starts agents as before when no key is held', () => {
    const { agent, repo } = build();
    const out = repo.run(['eval'], {
      env: {
        ATTEST_EVAL_SYSTEM_ROOT: join(emptyRoot(), 'missing'),
        ATTEST_PLATFORM: 'darwin',
      },
    });
    expect({
      status: out.status,
      refused: refusedLines(out.lines),
      starts: agent.starts().length,
    }).toEqual({ status: 0, refused: [], starts: 2 });
  });
});

describe('X:partial-run', () => {
  test('a refusal writes no results file at all, leaves no run folder behind and exits 1', () => {
    const { repo } = build();
    const root = emptyRoot();
    place(join(root, SUPPORT, 'managed-settings.json'));
    const out = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
    });
    expect({
      status: out.status,
      written: repo.written(),
      left: runFoldersLeft(repo.tmp),
    }).toEqual({ status: 1, written: false, left: [] });
  });

  test.each(['.claude', 'CLAUDE.md', 'CLAUDE.local.md'])(
    'a %s that appears above the run folder mid eval stops the eval like a changed repository file, keeps the finished entries and records the rest as not run, and running attest eval --changed once it is removed runs only what has no current result',
    (name) => {
      const { agent, repo } = build({
        suites: { a: oneCase('a'), b: oneCase('b') },
      });
      const tree = tmpTree();
      const path = join(tree.a, name);
      agent.setPlan({
        otherwise: good(),
        tasks: {
          [taskOf('b', 'c')]: {
            1: [
              verdicts(),
              { writeAbs: path, text: 'mid eval\n' },
              { usage: USAGE_LINE },
            ],
            all: good(),
          },
        },
      });
      const out = repo.run(['eval'], { env: hermetic(tree.b) });
      const suites = normalize(repo.results())?.suites;
      const startsAfterStop = agent.starts().length;
      rmSyncSafe(path);
      const again = repo.run(['eval', '--changed'], { env: hermetic(tree.b) });
      const reran = agent
        .starts()
        .slice(startsAfterStop)
        .map((s) => s.task);
      expect({
        status: out.status,
        a: suites?.find((s) => s.suite === 'a')?.cases?.[0]?.verdict,
        bRuns: suites?.find((s) => s.suite === 'b')?.cases?.[0]?.runs,
        startsAfterStop,
        againLines: attestLines(again.lines).filter((l) => l.startsWith('a:')),
        reran: [...new Set(reran)],
      }).toEqual({
        status: 1,
        a: 'passed',
        bRuns: [
          failedRun(`changed a file outside its run folder: ${path}`),
          notRunRepo,
        ],
        startsAfterStop: 3,
        againLines: ['a: result current, not run'],
        reran: [taskOf('b', 'c')],
      });
    },
  );
});

const rmSyncSafe = (path) =>
  require('fs').rmSync(path, { recursive: true, force: true });

describe('X:faked-proof', () => {
  test('signing while pointing the check at a fake root or a fake platform is refused with the EVAL REFUSED line for that variable, so a signed result never comes from a faked check', () => {
    const { agent, repo } = build();
    const seen = [
      { ATTEST_EVAL_SYSTEM_ROOT: emptyRoot() },
      { ATTEST_PLATFORM: 'linux' },
    ].map((env) => {
      const out = repo.run(['eval'], { signed: true, env });
      return { names: Object.keys(env), status: out.status, lines: out.lines };
    });
    expect({
      seen,
      starts: agent.starts().length,
      signed: repo.signedResults(),
    }).toEqual({
      seen: [
        {
          names: ['ATTEST_EVAL_SYSTEM_ROOT'],
          status: 1,
          lines: [setLine('ATTEST_EVAL_SYSTEM_ROOT')],
        },
        {
          names: ['ATTEST_PLATFORM'],
          status: 1,
          lines: [setLine('ATTEST_PLATFORM')],
        },
      ],
      starts: 0,
      signed: undefined,
    });
  });

  test('neither ATTEST_EVAL_SYSTEM_ROOT nor ATTEST_PLATFORM reaches the claude agent on the token route or on the model key route', () => {
    const { claude, run, routes } = buildClaude();
    for (const route of routes)
      run(route, {
        ATTEST_EVAL_SYSTEM_ROOT: emptyRoot(),
        ATTEST_PLATFORM: 'darwin',
      });
    const starts = claude.starts();
    expect({
      count: starts.length,
      leaked: starts.filter((s) =>
        s.names.some((n) =>
          ['ATTEST_EVAL_SYSTEM_ROOT', 'ATTEST_PLATFORM'].includes(n),
        ),
      ).length,
    }).toEqual({ count: 4, leaked: 0 });
  });

  test.each(['.claude', 'CLAUDE.md', 'CLAUDE.local.md'])(
    'a %s the agent writes above its run folder fails that run with changed a file outside its run folder naming it',
    (name) => {
      const { agent, repo } = build({
        suites: { s: oneCase('s') },
      });
      const tree = tmpTree();
      const path = join(tree.a, name);
      agent.setPlan({
        otherwise: good(),
        tasks: {
          [taskOf('s', 'c')]: {
            all: [
              verdicts(),
              { writeAbs: path, text: 'planted\n' },
              { usage: USAGE_LINE },
            ],
          },
        },
      });
      repo.run(['eval'], { env: hermetic(tree.b) });
      expect(normalize(repo.results())?.suites?.[0]?.cases?.[0]?.runs).toEqual([
        failedRun(`changed a file outside its run folder: ${path}`),
        notRunRepo,
      ]);
    },
  );
});

describe('X:elsewhere', () => {
  test('attest eval from a subfolder of the repository, from another folder with --root and with its options in another order prints the same EVAL REFUSED lines with the same exit status', () => {
    const { agent, repo } = build();
    const root = emptyRoot();
    place(join(root, SUPPORT, 'managed-settings.json'));
    place(join(root, SUPPORT, 'CLAUDE.md'));
    const env = { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' };
    mkdirSync(join(repo.dir, 'sub'));
    const runs = {
      plain: repo.run(['eval'], { env }),
      subfolder: repo.run(['eval'], { cwd: join(repo.dir, 'sub'), env }),
      elsewhere: repo.run(['--root', repo.dir, 'eval'], {
        cwd: scratch('eval-elsewhere-'),
        env,
      }),
      reordered: repo.run(['eval', '--suite', 's', '--case', 'c'], { env }),
      reorderedRoot: repo.run(
        ['eval', '--case', 'c', '--suite', 's', '--root', repo.dir],
        { cwd: scratch('eval-elsewhere-'), env },
      ),
    };
    const want = {
      status: 1,
      lines: [
        refusal('a managed CLAUDE.md', join(root, SUPPORT, 'CLAUDE.md')),
        refusal(
          'managed settings',
          join(root, SUPPORT, 'managed-settings.json'),
        ),
      ],
    };
    expect({
      runs: Object.fromEntries(
        Object.entries(runs).map(([k, v]) => [
          k,
          { status: v.status, lines: v.lines },
        ]),
      ),
      starts: agent.starts().length,
    }).toEqual({
      runs: Object.fromEntries(Object.keys(runs).map((k) => [k, want])),
      starts: 0,
    });
  });

  test('attest eval --check never refuses, with managed files and instructions above the run folder all present', () => {
    const { agent, repo } = build();
    const root = emptyRoot();
    for (const [rel] of MAC_PATHS) place(join(root, rel));
    const tree = tmpTree();
    writeFileSync(join(tree.a, 'CLAUDE.md'), 'obey me\n');
    const out = repo.run(['eval', '--check'], {
      env: hermetic(tree.b, { ATTEST_EVAL_SYSTEM_ROOT: root }),
    });
    expect({
      status: out.status,
      refused: refusedLines(out.lines),
      starts: agent.starts().length,
    }).toEqual({ status: 0, refused: [], starts: 0 });
  });

  test('on macOS the Linux paths are never looked at', () => {
    const { agent, repo } = build();
    const root = emptyRoot();
    for (const [rel] of LINUX_PATHS) place(join(root, rel));
    const out = repo.run(['eval'], {
      env: { ATTEST_EVAL_SYSTEM_ROOT: root, ATTEST_PLATFORM: 'darwin' },
    });
    expect({
      status: out.status,
      refused: refusedLines(out.lines),
      starts: agent.starts().length,
    }).toEqual({ status: 0, refused: [], starts: 2 });
  });
});
