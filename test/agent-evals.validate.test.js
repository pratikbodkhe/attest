const {
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { basename, join } = require('path');
const {
  ARCH_PROMPT,
  ARCH_PROMPT_TEXT,
  GRILL_PROMPT,
  GRILL_PROMPT_TEXT,
  GRILL_RULE,
  JUDGE_PROMPT,
  JUDGE_PROMPT_TEXT,
  RULE1,
  RULE2,
  architectCase,
  architectSuite,
  attestLines,
  evalRepo,
  fakeAgent,
  finding,
  findingsFile,
  good,
  grillCase,
  grillSuite,
  judgeCase,
  judgeSuite,
  otherLines,
  scratch,
} = require('./support/evals');

jest.setTimeout(600000);

const READY = 's: ready, cases 2, removals 2';
const NO_AGENT =
  'NO AGENT: set evals.agent in attest.json to the command that runs one agent';
const REMOVALS = [
  { name: 'r1', case: 'c', text: RULE1 },
  { name: 'r2', case: 'd', text: RULE2 },
];
const twoCases = (over = {}) => ({
  suite: judgeSuite({ removals: REMOVALS, ...over }),
  cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
});
const PROMPTS = {
  [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT,
  [ARCH_PROMPT]: ARCH_PROMPT_TEXT,
  [GRILL_PROMPT]: GRILL_PROMPT_TEXT,
};

// A repo with one good suite s and a fake agent that logs every start.
const build = ({
  config = {},
  suites = { s: twoCases() },
  withAgent = true,
} = {}) => {
  const agent = fakeAgent({ otherwise: good() });
  const repo = evalRepo({
    agent: withAgent ? agent : undefined,
    config,
    files: PROMPTS,
    suites,
  });
  // The whole outcome of one command: attest's lines, exit status, agents started, file written.
  const outcome = (args, opts) => ({
    ...repo.eval(args, opts),
    starts: agent.starts().length,
    results: existsSync(repo.resultsFile),
  });
  return { agent, repo, outcome };
};
const refused = (lines) => ({ status: 1, lines, starts: 0, results: false });

describe('attest eval checks its inputs before any agent starts', () => {
  test('refuses --case without one --suite, --check with --sabotage or --changed, and an unknown option, starting no agent', () => {
    const { agent, repo } = build();
    const rows = [
      [['--case', 'c'], 'MISSING VALUE --case needs one --suite'],
      [
        ['--suite', 's', '--suite', 't', '--case', 'c'],
        'MISSING VALUE --case needs one --suite',
      ],
      [
        ['--check', '--sabotage'],
        'UNKNOWN OPTION --check with --sabotage or --changed',
      ],
      [
        ['--changed', '--check'],
        'UNKNOWN OPTION --check with --sabotage or --changed',
      ],
      [['--fast'], 'UNKNOWN OPTION --fast for eval'],
    ];
    const seen = rows.map(([args]) => {
      const out = repo.run(['eval', ...args]);
      return {
        args,
        status: out.status,
        first: out.lines[0],
        rest: out.lines.slice(1).every((l) => l.startsWith('usage: attest ')),
        starts: agent.starts().length,
      };
    });
    expect(seen).toEqual(
      rows.map(([args, first]) => ({
        args,
        status: 1,
        first,
        rest: true,
        starts: 0,
      })),
    );
  });

  test('names a suite with no folder as a missing suite.json and a case with no folder as a missing case.json', () => {
    const { outcome } = build();
    expect([
      outcome(['--suite', 'ghost']),
      outcome(['--check', '--suite', 'ghost']),
      outcome(['--suite', 's', '--case', 'ghost']),
      outcome(['--case', 'ghost', '--check', '--suite', 's']),
    ]).toEqual([
      refused(['INVALID evals/ghost/suite.json: not found']),
      refused(['INVALID evals/ghost/suite.json: not found']),
      refused(['BROKEN CASE s ghost: no case.json']),
      refused(['BROKEN CASE s ghost: no case.json']),
    ]);
  });

  test('stops attest eval and --check with an INVALID attest.json line for a bad requireEvals, evals or evals.env, and accepts a good one', () => {
    const { agent, repo, outcome } = build();
    const rows = [
      [{ requireEvals: 's' }, 'requireEvals must be a list of suite names'],
      [
        { requireEvals: ['s', 'ghost'] },
        'requireEvals names ghost, which has no evals/ghost/suite.json',
      ],
      [{ evals: ['node'] }, 'evals must be an object with agent and env'],
      [
        { evals: { agent: agent.command, env: 'EVAL_MODEL_KEY' } },
        'evals.env must be a list of variable names',
      ],
      [
        { evals: { agent: agent.command, env: ['ATTEST_RECEIPT_KEY'] } },
        'evals.env may not name the receipt key',
      ],
      [
        {
          evals: { agent: agent.command, env: ['ATTEST_RECEIPT_KEY_FILE'] },
        },
        'evals.env may not name the receipt key',
      ],
    ];
    const seen = rows.map(([config]) => {
      repo.config({ evals: { agent: agent.command }, ...config });
      return { eval: outcome([]), check: outcome(['--check']) };
    });
    repo.config({
      requireEvals: ['s'],
      evals: { agent: agent.command, env: ['EVAL_MODEL_KEY'] },
    });
    const accepted = outcome(['--check']);
    expect({ seen, accepted }).toEqual({
      seen: rows.map(([, problem]) => ({
        eval: refused([`INVALID attest.json: ${problem}`]),
        check: refused([`INVALID attest.json: ${problem}`]),
      })),
      accepted: { status: 0, lines: [READY], starts: 0, results: false },
    });
  });

  test('with no evals.agent attest eval prints NO AGENT and exits 1, while --check still prints its ready lines and exits 0', () => {
    const { repo, outcome } = build({ withAgent: false });
    const configs = [
      {},
      { evals: { env: [] } },
      { evals: { agent: [] } },
      { evals: { agent: 'node agent.js' } },
    ];
    const seen = configs.map((config) => {
      repo.config(config);
      return {
        eval: outcome([]),
        sabotage: outcome(['--sabotage']),
        check: outcome(['--check']),
      };
    });
    expect(seen).toEqual(
      configs.map(() => ({
        eval: refused([NO_AGENT]),
        sabotage: refused([NO_AGENT]),
        check: { status: 0, lines: [READY], starts: 0, results: false },
      })),
    );
  });

  describe('suite.json', () => {
    const setup = () => {
      const built = build();
      const { repo } = built;
      // A real prompt file in a sibling folder, reached from the repository through ..
      const sibling = scratch('eval-outside-');
      const outside = `../${basename(sibling)}/outside.md`;
      writeFileSync(join(sibling, 'outside.md'), JUDGE_PROMPT_TEXT);
      symlinkSync('judge.md', join(repo.dir, 'prompts', 'linked.md'));
      symlinkSync('prompts', join(repo.dir, 'shortcut'));
      return { ...built, outside };
    };
    const valid = (over = {}) => judgeSuite({ removals: REMOVALS, ...over });
    const NO_CASES = Symbol('the suite folder holds no case folder');
    // Moves the case folders out for one row and back after it.
    const withoutCases = (repo, empty, check) => {
      if (!empty) return check();
      const away = scratch('eval-cases-away-');
      for (const name of ['c', 'd'])
        renameSync(join(repo.dir, 'evals', 's', name), join(away, name));
      try {
        return check();
      } finally {
        for (const name of ['c', 'd'])
          renameSync(join(away, name), join(repo.dir, 'evals', 's', name));
      }
    };

    test('each problem alone prints its INVALID line in attest eval and --check, starts no agent and writes no results', () => {
      const { repo, outcome, outside } = setup();
      const PROMPT = 'prompt must be a file inside the repository';
      const RUNS = 'runs must be a whole number of at least 2';
      const PASS = 'pass must be a whole number from 1 to runs minus 1';
      const TIMEOUT = 'timeoutSeconds must be a whole number of at least 1';
      const COST = 'maxCostUsd must be a number above 0';
      const REMOVAL_LIST = 'removals must be a list with at least 1 removal';
      const rows = [
        [undefined, 'not found'],
        ['{"prompt": ', 'not JSON'],
        ['[]', 'not an object'],
        [valid({ extra: 1 }), 'unknown key extra'],
        [valid({ prompt: outside }), PROMPT],
        [valid({ prompt: 'prompts/linked.md' }), PROMPT],
        [valid({ prompt: 'shortcut/judge.md' }), PROMPT],
        [valid({ prompt: 'prompts/missing.md' }), PROMPT],
        [valid({ prompt: join(repo.dir, JUDGE_PROMPT) }), PROMPT],
        [valid({ prompt: 'prompts' }), PROMPT],
        [
          valid({ grader: 'judge' }),
          'grader must be sabotage-proof, labelled-verdicts, planted-gap or skill-steps',
        ],
        [valid({ model: 5 }), 'model must be text'],
        [valid({ runs: 1 }), RUNS],
        [valid({ runs: 2.5 }), RUNS],
        [valid({ runs: '5' }), RUNS],
        [valid({ runs: 5, pass: 5 }), PASS],
        [valid({ runs: 5, pass: 0 }), PASS],
        [valid({ timeoutSeconds: 0 }), TIMEOUT],
        [valid({ timeoutSeconds: 1.5 }), TIMEOUT],
        [valid({ maxCostUsd: 0 }), COST],
        [valid({ maxCostUsd: '1' }), COST],
        [valid(), 'no cases', NO_CASES],
        [valid({ removals: [] }), REMOVAL_LIST],
        [valid({ removals: {} }), REMOVAL_LIST],
        [
          valid({ removals: [{ name: 'r1', case: 'c' }] }),
          'removal 1 needs name, case and text',
        ],
        [
          valid({ removals: [REMOVALS[0], { ...REMOVALS[1], extra: 1 }] }),
          'removal 2 needs name, case and text',
        ],
        [
          valid({ removals: [REMOVALS[0], { ...REMOVALS[0] }] }),
          'removal r1 is listed twice',
        ],
        [
          valid({ removals: [{ name: 'r1', case: 'nope', text: RULE1 }] }),
          'removal r1 names no case: nope',
        ],
      ];
      const seen = rows.map(([suite, , cases]) => {
        repo.remove('evals/s/suite.json');
        if (suite !== undefined)
          repo.put(
            'evals/s/suite.json',
            typeof suite === 'string' ? suite : JSON.stringify(suite),
          );
        return withoutCases(repo, cases === NO_CASES, () => ({
          eval: outcome([]),
          check: outcome(['--check']),
        }));
      });
      expect(seen).toEqual(
        rows.map(([, problem]) => ({
          eval: refused([`INVALID evals/s/suite.json: ${problem}`]),
          check: refused([`INVALID evals/s/suite.json: ${problem}`]),
        })),
      );
    });

    test('a prompt outside the repository or reached through a link prints prompt must be a file inside the repository, while the same file named directly is ready', () => {
      const { repo, outcome, outside } = setup();
      const line =
        'INVALID evals/s/suite.json: prompt must be a file inside the repository';
      const seen = [
        outside,
        'prompts/linked.md',
        'shortcut/judge.md',
        JUDGE_PROMPT,
      ].map((prompt) => {
        repo.put('evals/s/suite.json', JSON.stringify(valid({ prompt })));
        return outcome(['--check']);
      });
      expect(seen).toEqual([
        refused([line]),
        refused([line]),
        refused([line]),
        { status: 0, lines: [READY], starts: 0, results: false },
      ]);
    });

    test('a suite.json with two problems names only the first in the list order', () => {
      const { repo, outcome } = setup();
      const rows = [
        [
          valid({ grader: 'judge', runs: 1 }),
          'grader must be sabotage-proof, labelled-verdicts, planted-gap or skill-steps',
        ],
        [valid({ extra: 1, prompt: '../x.md' }), 'unknown key extra'],
        [
          valid({ runs: 1, pass: 0 }),
          'runs must be a whole number of at least 2',
        ],
        [
          valid({
            removals: [
              { name: 'r1', case: 'nope', text: RULE1 },
              { name: 'r1', case: 'nope', text: RULE1 },
            ],
          }),
          'removal r1 is listed twice',
        ],
        [
          valid({ maxCostUsd: 0 }),
          'maxCostUsd must be a number above 0',
          NO_CASES,
        ],
        [valid({ removals: [] }), 'no cases', NO_CASES],
      ];
      const seen = rows.map(([suite, , cases]) => {
        repo.put('evals/s/suite.json', JSON.stringify(suite));
        return withoutCases(repo, cases === NO_CASES, () => outcome([]));
      });
      expect(seen).toEqual(
        rows.map(([, problem]) =>
          refused([`INVALID evals/s/suite.json: ${problem}`]),
        ),
      );
    });
  });

  test('each case.json problem prints its BROKEN CASE line in attest eval and --check, starts no agent for any case and exits 1', () => {
    const { repo, outcome } = build({
      suites: {
        s: twoCases(),
        p: {
          suite: architectSuite(),
          cases: { c: architectCase('p', 'c') },
        },
      },
    });
    const judge = judgeCase('s', 'c').json;
    const architect = architectCase('p', 'c').json;
    const rows = [
      ['s', undefined, 'BROKEN CASE s c: no case.json'],
      ['s', '{"task": ', 'BROKEN CASE s c: case.json is not JSON'],
      [
        's',
        { ...judge, extra: 1 },
        'BROKEN CASE s c: case.json: unknown key extra',
      ],
      [
        's',
        { ...judge, maxFindings: 1 },
        'BROKEN CASE s c: case.json: unknown key maxFindings',
      ],
      [
        's',
        { ...judge, task: 5 },
        'BROKEN CASE s c: case.json: task must be text',
      ],
      [
        'p',
        { ...architect, test: { file: 'test/price.spec.js', title: 5 } },
        'BROKEN CASE p c: case.json: test must be an object with file and title',
      ],
      [
        'p',
        { ...architect, testPaths: ['../elsewhere/'] },
        'BROKEN CASE p c: case.json: testPaths must be a list of paths',
      ],
      [
        'p',
        { ...architect, testPaths: ['/test/'] },
        'BROKEN CASE p c: case.json: testPaths must be a list of paths',
      ],
    ];
    const seen = rows.map(([suite, json]) => {
      repo.remove(`evals/${suite}/c/case.json`);
      if (json !== undefined)
        repo.put(
          `evals/${suite}/c/case.json`,
          typeof json === 'string' ? json : JSON.stringify(json),
        );
      const result = {
        eval: outcome(['--suite', suite]),
        check: outcome(['--check', '--suite', suite]),
      };
      repo.put(
        `evals/${suite}/c/case.json`,
        JSON.stringify(suite === 's' ? judge : architect),
      );
      return result;
    });
    expect(seen).toEqual(
      rows.map(([, , line]) => ({
        eval: refused([line]),
        check: refused([line]),
      })),
    );
  });

  test('each case.json key of the wrong kind prints its own BROKEN CASE line: sabotage, reference, feature, labels, planted and maxFindings', () => {
    const { repo, outcome } = build({
      suites: {
        s: twoCases(),
        p: {
          suite: architectSuite(),
          cases: { c: architectCase('p', 'c') },
        },
        g: {
          suite: grillSuite(),
          cases: { c: grillCase('g', 'c') },
        },
      },
    });
    const good = {
      s: judgeCase('s', 'c').json,
      p: architectCase('p', 'c').json,
      g: grillCase('g', 'c').json,
    };
    const rows = [
      [
        'p',
        { ...good.p, sabotage: 'src/price.js' },
        'BROKEN CASE p c: case.json: sabotage must be an object with file, find and replace',
      ],
      [
        'p',
        { ...good.p, reference: 5 },
        'BROKEN CASE p c: case.json: reference must be a path',
      ],
      [
        's',
        { ...good.s, feature: 7 },
        'BROKEN CASE s c: case.json: feature must be text',
      ],
      [
        's',
        { ...good.s, labels: ['R:x'] },
        'BROKEN CASE s c: case.json: labels must be an object of case ids and verdicts',
      ],
      [
        'g',
        { ...good.g, feature: 7 },
        'BROKEN CASE g c: case.json: feature must be text',
      ],
      [
        'g',
        { ...good.g, planted: 'midnight' },
        'BROKEN CASE g c: case.json: planted must be an object with axis and words',
      ],
      [
        'g',
        { ...good.g, maxFindings: '2' },
        'BROKEN CASE g c: case.json: maxFindings must be a whole number of at least 1',
      ],
      [
        'g',
        { ...good.g, reference: ['reference.json'] },
        'BROKEN CASE g c: case.json: reference must be a path',
      ],
    ];
    const seen = rows.map(([suite, json]) => {
      repo.put(`evals/${suite}/c/case.json`, JSON.stringify(json));
      const result = {
        eval: outcome(['--suite', suite]),
        check: outcome(['--check', '--suite', suite]),
      };
      repo.put(`evals/${suite}/c/case.json`, JSON.stringify(good[suite]));
      return result;
    });
    expect(seen).toEqual(
      rows.map(([, , line]) => ({
        eval: refused([line]),
        check: refused([line]),
      })),
    );
  });

  test('a case with no repo folder or with a link in its repo prints its BROKEN CASE line, and nothing starts', () => {
    const { repo, outcome } = build();
    const rows = [
      [() => repo.remove('evals/s/c/repo'), 'BROKEN CASE s c: no repo folder'],
      [
        () => {
          mkdirSync(join(repo.dir, 'evals/s/c/repo/docs'), {
            recursive: true,
          });
          symlinkSync(
            '../package.json',
            join(repo.dir, 'evals/s/c/repo/docs/notes.md'),
          );
        },
        'BROKEN CASE s c: repo holds a link: evals/s/c/repo/docs/notes.md',
      ],
      [
        () => {
          repo.remove('evals/s/c/repo');
          symlinkSync('../d/repo', join(repo.dir, 'evals/s/c/repo'));
        },
        'BROKEN CASE s c: repo holds a link: evals/s/c/repo',
      ],
    ];
    const fresh = judgeCase('s', 'c');
    const seen = rows.map(([breakIt]) => {
      repo.remove('evals/s/c');
      repo.suite('s', { cases: { c: fresh } });
      breakIt();
      return { eval: outcome([]), check: outcome(['--check']) };
    });
    expect(seen).toEqual(
      rows.map(([, line]) => ({
        eval: refused([line]),
        check: refused([line]),
      })),
    );
  });

  test('labelled-verdicts case checks name a bad label, a label for a case the spec does not list and a missing spec, while an axis case id is a good label', () => {
    const { outcome } = build({
      suites: {
        s: {
          suite: judgeSuite({
            removals: [{ name: 'r1', case: 'd', text: RULE1 }],
          }),
          cases: {
            a: judgeCase('s', 'a', { labels: { 'R:x': 'good' } }),
            b: judgeCase('s', 'b', { labels: { 'R:nope': 'match' } }),
            c: judgeCase('s', 'c', { feature: 'ghost' }),
            d: judgeCase('s', 'd', {
              labels: { 'R:x': 'match', 'X:day-boundary': 'partial' },
            }),
          },
        },
      },
    });
    const lines = [
      'BROKEN CASE s a: label R:x must be match, partial or mismatch',
      'BROKEN CASE s b: label R:nope names no case of recap',
      'BROKEN CASE s c: no spec/features/ghost.json in the case repo',
    ];
    expect([outcome([]), outcome(['--check'])]).toEqual([
      refused(lines),
      refused(lines),
    ]);
  });

  test('planted-gap case checks name reference findings that miss the gap or hold too many, and a planted word in the task or the case repo, while a word inside a longer word is fine', () => {
    const { outcome } = build({
      suites: {
        g: {
          suite: grillSuite({
            removals: [{ name: 'r1', case: 'ok', text: GRILL_RULE }],
          }),
          cases: {
            axis: grillCase(
              'g',
              'axis',
              {},
              {
                'reference.json': findingsFile([
                  finding({ axis: 'unknown-state' }),
                ]),
              },
            ),
            many: grillCase(
              'g',
              'many',
              { maxFindings: 1 },
              {
                'reference.json': findingsFile([finding(), finding()]),
              },
            ),
            repo: grillCase(
              'g',
              'repo',
              {},
              {
                'repo/notes.md': 'What happens at MIDNIGHT?\n',
              },
            ),
            task: grillCase('g', 'task', {
              task: 'grill the booking spec and think about Midnight',
            }),
            ok: grillCase(
              'g',
              'ok',
              {},
              {
                'repo/notes.md': 'Each timezone has midnights of its own.\n',
              },
            ),
          },
        },
      },
    });
    const lines = [
      'BROKEN CASE g axis: the reference findings do not name the planted gap',
      'BROKEN CASE g many: more than 1 reference findings',
      'BROKEN CASE g repo: the planted word midnight is in the task or the case repo',
      'BROKEN CASE g task: the planted word midnight is in the task or the case repo',
    ];
    expect([outcome([]), outcome(['--check'])]).toEqual([
      refused(lines),
      refused(lines),
    ]);
  });

  test('the planted-gap case check names reference findings that fail attest findings, and a case with two problems prints only the first', () => {
    const { outcome } = build({
      suites: {
        g: {
          suite: grillSuite({
            removals: [{ name: 'r1', case: 'ok', text: GRILL_RULE }],
          }),
          cases: {
            noscen: grillCase(
              'g',
              'noscen',
              {},
              {
                'reference.json': findingsFile([
                  {
                    axis: 'day-boundary',
                    missing: 'Which time zone decides the evening before?',
                    severity: 'high',
                    routeTo: 'owner',
                  },
                ]),
              },
            ),
            ok: grillCase('g', 'ok'),
            two: grillCase(
              'g',
              'two',
              { task: 'grill the booking spec and think about Midnight' },
              {
                'reference.json': findingsFile([
                  finding({ axis: 'unknown-state' }),
                ]),
              },
            ),
          },
        },
      },
    });
    const lines = [
      'BROKEN CASE g noscen: the reference findings fail attest findings: INVALID reference.json: finding 1 has no scenario',
      'BROKEN CASE g two: the reference findings do not name the planted gap',
    ];
    expect([outcome([]), outcome(['--check'])]).toEqual([
      refused(lines),
      refused(lines),
    ]);
  });

  test('prints NO AGENT, then per suite in name order its INVALID line or its BROKEN CASE and ANCHOR MISSING lines, and runs nothing', () => {
    const suites = {
      a: {
        suite: judgeSuite({ runs: 1 }),
        cases: { c: { repo: 'judge-repo' } },
      },
      b: {
        suite: judgeSuite({
          removals: [
            { name: 'rb1', case: 'c3', text: 'RULE: not in the prompt.' },
          ],
        }),
        cases: {
          c1: { repo: 'judge-repo' },
          c2: judgeCase('b', 'c2', { labels: { 'R:x': 'good' } }),
          c3: judgeCase('b', 'c3'),
        },
      },
    };
    const problems = [
      'INVALID evals/a/suite.json: runs must be a whole number of at least 2',
      'BROKEN CASE b c1: no case.json',
      'BROKEN CASE b c2: label R:x must be match, partial or mismatch',
      'ANCHOR MISSING b rb1: the text is not in prompts/judge.md exactly once',
    ];
    const without = build({ withAgent: false, suites });
    const withAgent = build({ suites });
    // Nothing else: no line beyond the problem lines.
    const stray = (b, args) => otherLines(b.repo.run(['eval', ...args]).lines);
    expect({
      noAgent: without.outcome([]),
      noAgentCheck: without.outcome(['--check']),
      agent: withAgent.outcome([]),
      agentSabotage: withAgent.outcome(['--sabotage']),
      stray: [
        stray(without, []),
        stray(without, ['--check']),
        stray(withAgent, []),
        stray(withAgent, ['--sabotage']),
      ],
    }).toEqual({
      noAgent: refused([NO_AGENT, ...problems]),
      noAgentCheck: refused(problems),
      agent: refused(problems),
      agentSabotage: refused(problems),
      stray: [[], [], [], []],
    });
  });

  test('a removal whose text is in the prompt twice or not at all prints ANCHOR MISSING in plain eval, --check and --sabotage', () => {
    const { repo, outcome } = build({
      suites: {
        s: twoCases({
          removals: [
            { name: 'r1', case: 'c', text: RULE1 },
            { name: 'r2', case: 'd', text: 'RULE: not in the prompt.' },
          ],
        }),
      },
    });
    repo.put(JUDGE_PROMPT, `${JUDGE_PROMPT_TEXT}${RULE1}\n`);
    const lines = [
      'ANCHOR MISSING s r1: the text is not in prompts/judge.md exactly once',
      'ANCHOR MISSING s r2: the text is not in prompts/judge.md exactly once',
    ];
    expect([
      outcome([]),
      outcome(['--check']),
      outcome(['--sabotage']),
    ]).toEqual([refused(lines), refused(lines), refused(lines)]);
  });

  test('with signedReceipts true and no receipt key attest eval prints NO RECEIPT KEY and starts nothing, while --check needs no key', () => {
    const { agent, repo, outcome } = build();
    repo.config({ signedReceipts: true, evals: { agent: agent.command } });
    const noKey = { env: { ATTEST_RECEIPT_KEY: undefined } };
    const line =
      'NO RECEIPT KEY: attest eval signs its results; set ATTEST_RECEIPT_KEY_FILE';
    expect({
      eval: outcome([], noKey),
      sabotage: outcome(['--sabotage'], noKey),
      changed: outcome(['--changed'], noKey),
      check: outcome(['--check'], noKey),
    }).toEqual({
      eval: refused([line]),
      sabotage: refused([line]),
      changed: refused([line]),
      check: { status: 0, lines: [READY], starts: 0, results: false },
    });
  });

  test('attest eval deletes the key file it was given, in --check and when validation stops it', () => {
    const { repo, outcome } = build();
    const keys = scratch('eval-key-');
    const keyFile = (name) => {
      const file = join(keys, name);
      writeFileSync(file, 'file-key\n');
      return file;
    };
    const checkKey = keyFile('check.key');
    const check = outcome(['--check'], {
      env: {
        ATTEST_RECEIPT_KEY: undefined,
        ATTEST_RECEIPT_KEY_FILE: checkKey,
      },
    });
    repo.put('evals/s/suite.json', '{"prompt": ');
    const stoppedKey = keyFile('stopped.key');
    const stopped = outcome([], {
      env: {
        ATTEST_RECEIPT_KEY: undefined,
        ATTEST_RECEIPT_KEY_FILE: stoppedKey,
      },
    });
    expect({
      check,
      checkKeyLeft: existsSync(checkKey),
      stopped,
      stoppedKeyLeft: existsSync(stoppedKey),
    }).toEqual({
      check: { status: 0, lines: [READY], starts: 0, results: false },
      checkKeyLeft: false,
      stopped: refused(['INVALID evals/s/suite.json: not JSON']),
      stoppedKeyLeft: false,
    });
  });

  test('with TMPDIR inside the repository attest eval prints INVALID TMPDIR and starts no agent', () => {
    const { repo, outcome } = build();
    mkdirSync(join(repo.dir, 'tmp'));
    const inside = realpathSync(join(repo.dir, 'tmp'));
    const env = { env: { TMPDIR: inside } };
    expect([outcome([], env), outcome(['--sabotage'], env)]).toEqual([
      refused([`INVALID TMPDIR: ${inside} is inside the repository`]),
      refused([`INVALID TMPDIR: ${inside} is inside the repository`]),
    ]);
  });

  test('hostile input: a broken suite.json, a prompt leaving the repository or passing a link, a case path with .., a link in a case repo, runs 2.5 and an unknown suite each print their line, start nothing and write nothing', () => {
    const { repo, outcome } = build({
      suites: {
        s: twoCases(),
        p: { suite: architectSuite(), cases: { c: architectCase('p', 'c') } },
      },
    });
    symlinkSync('judge.md', join(repo.dir, 'prompts', 'linked.md'));
    const PROMPT =
      'INVALID evals/s/suite.json: prompt must be a file inside the repository';
    const goodSuite = JSON.stringify(judgeSuite({ removals: REMOVALS }));
    const rows = [
      [
        () => repo.put('evals/s/suite.json', '{"prompt": '),
        ['--suite', 's'],
        'INVALID evals/s/suite.json: not JSON',
      ],
      [
        () =>
          repo.put(
            'evals/s/suite.json',
            JSON.stringify(
              judgeSuite({ removals: REMOVALS, prompt: '../judge.md' }),
            ),
          ),
        ['--suite', 's'],
        PROMPT,
      ],
      [
        () =>
          repo.put(
            'evals/s/suite.json',
            JSON.stringify(
              judgeSuite({ removals: REMOVALS, prompt: 'prompts/linked.md' }),
            ),
          ),
        ['--suite', 's'],
        PROMPT,
      ],
      [
        () =>
          repo.put(
            'evals/p/c/case.json',
            JSON.stringify({
              ...architectCase('p', 'c').json,
              testPaths: ['test/../../'],
            }),
          ),
        ['--suite', 'p'],
        'BROKEN CASE p c: case.json: testPaths must be a list of paths',
      ],
      [
        () =>
          symlinkSync(
            '../package.json',
            join(repo.dir, 'evals/s/c/repo/notes.md'),
          ),
        ['--suite', 's'],
        'BROKEN CASE s c: repo holds a link: evals/s/c/repo/notes.md',
      ],
      [
        () =>
          repo.put(
            'evals/s/suite.json',
            JSON.stringify(judgeSuite({ removals: REMOVALS, runs: 2.5 })),
          ),
        ['--suite', 's'],
        'INVALID evals/s/suite.json: runs must be a whole number of at least 2',
      ],
      [
        () => {},
        ['--suite', 'ghost'],
        'INVALID evals/ghost/suite.json: not found',
      ],
    ];
    const seen = rows.map(([breakIt, args]) => {
      repo.put('evals/s/suite.json', goodSuite);
      breakIt();
      const result = outcome(args);
      repo.remove('evals/s/c/repo/notes.md');
      repo.put(
        'evals/p/c/case.json',
        JSON.stringify(architectCase('p', 'c').json),
      );
      return result;
    });
    expect(seen).toEqual(rows.map(([, , line]) => refused([line])));
  });

  test('attest eval --check gives the same lines and exit status from a subfolder, from another folder with --root, and with the options in another order', () => {
    const { repo } = build();
    const elsewhere = scratch('eval-elsewhere-');
    const everywhere = () => ({
      root: repo.eval(['--check']),
      subfolder: repo.eval(['--check'], {
        cwd: join(repo.dir, 'evals', 's'),
      }),
      withRoot: repo.eval(['--check', '--root', repo.dir], {
        cwd: elsewhere,
      }),
      reordered: (({ status, lines }) => ({
        status,
        lines: attestLines(lines),
      }))(
        repo.run(['--root', repo.dir, 'eval', '--check'], { cwd: elsewhere }),
      ),
    });
    const ready = everywhere();
    repo.remove('evals/s/c/case.json');
    const broken = everywhere();
    const same = (expected) => ({
      root: expected,
      subfolder: expected,
      withRoot: expected,
      reordered: expected,
    });
    expect({ ready, broken }).toEqual({
      ready: same({ status: 0, lines: [READY] }),
      broken: same({ status: 1, lines: ['BROKEN CASE s c: no case.json'] }),
    });
  });
});
