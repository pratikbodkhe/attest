const { existsSync, readFileSync, writeFileSync } = require('fs');
const { join } = require('path');
const {
  ARCH_PROMPT,
  EVAL_KEY,
  ARCH_PROMPT_TEXT,
  ARCH_RULE,
  FIXTURES,
  TITLE,
  USAGE_LINE,
  architectCase,
  architectSuite,
  architectTask,
  caseEntry,
  evalRepo,
  failedRun,
  fakeAgent,
  filesUnder,
  normalize,
  passedRun,
  runFoldersLeft,
  scratch,
  testSource,
  times,
} = require('./support/evals');

jest.setTimeout(600000);

const GOOD = testSource('  expect(withTax(100)).toBe(110);');
const ARCH_FILES = filesUnder(FIXTURES, 'architect-repo')
  .map((p) => p.slice('architect-repo/'.length))
  .sort();
const writes = (source, ...more) => [
  { write: 'test/price.spec.js', text: source },
  ...more,
  { usage: USAGE_LINE },
];
const build = ({ plan = { otherwise: writes(GOOD) }, cases }) => {
  const agent = fakeAgent(plan);
  const repo = evalRepo({
    agent,
    files: { [ARCH_PROMPT]: ARCH_PROMPT_TEXT },
    suites: {
      p: {
        suite: architectSuite({
          removals: [{ name: 'r1', case: 'good', text: ARCH_RULE }],
        }),
        cases,
      },
    },
  });
  return { agent, repo };
};
const failedLine = (name) =>
  `EVAL FAILED p ${name}: 0 of 2 runs passed (needs 1)`;

describe('sabotage-proof: a test that passes on the real code and fails under a known sabotage', () => {
  test('the case check refuses a reference test that fails on the case repo, asserts nothing, passes or breaks with the sabotage, a sabotage text not there exactly once, a test file outside testPaths and testPaths holding the sabotage file, before any agent starts', () => {
    const reference = (body) => ({ 'reference.spec.js': testSource(body) });
    const { agent, repo } = build({
      cases: {
        absent: architectCase('p', 'absent', {
          sabotage: {
            file: 'src/price.js',
            find: 'amount * 2',
            replace: 'amount',
          },
        }),
        breaks: architectCase(
          'p',
          'breaks',
          {},
          reference(
            "  const value = withTax(100);\n  if (value !== 110) throw new Error('not taxed');\n  expect(value).toBe(110);",
          ),
        ),
        fails: architectCase(
          'p',
          'fails',
          {},
          reference('  expect(withTax(100)).toBe(111);'),
        ),
        good: architectCase('p', 'good'),
        holds: architectCase('p', 'holds', { testPaths: ['test/', 'src/'] }),
        nothing: architectCase(
          'p',
          'nothing',
          {},
          reference('  withTax(100);'),
        ),
        outside: architectCase('p', 'outside', {
          test: { file: 'spec/price.spec.js', title: TITLE },
        }),
        survives: architectCase(
          'p',
          'survives',
          {},
          reference("  expect(typeof withTax).toBe('function');"),
        ),
        twice: architectCase('p', 'twice', {
          sabotage: { file: 'src/price.js', find: 'amount', replace: '0' },
        }),
      },
    });
    const lines = [
      'BROKEN CASE p absent: the sabotage text is not in src/price.js exactly once',
      'BROKEN CASE p breaks: the reference test breaks with the sabotage',
      'BROKEN CASE p fails: the reference test fails on the case repo',
      'BROKEN CASE p holds: testPaths hold the sabotage file',
      'BROKEN CASE p nothing: the reference test asserts nothing',
      'BROKEN CASE p outside: the test file is outside testPaths',
      'BROKEN CASE p survives: the reference test passes with the sabotage',
      'BROKEN CASE p twice: the sabotage text is not in src/price.js exactly once',
    ];
    const outcome = (args) => ({
      ...repo.eval(args),
      starts: agent.starts().length,
      results: repo.written(),
    });
    expect([outcome([]), outcome(['--check'])]).toEqual([
      { status: 1, lines, starts: 0, results: false },
      { status: 1, lines, starts: 0, results: false },
    ]);
  });

  test('a run passes only when exactly one test with the title passes on the copy with an assertion and fails on an assertion with the sabotage; every other run fails with its reason, and the agent never sees the reference, the case file or the sabotage', () => {
    const twoTests = `${GOOD}\ntest(${JSON.stringify(TITLE)}, () => {\n  expect(withTax(10)).toBe(11);\n});\n`;
    const plan = {
      tasks: {
        [architectTask('p', 'good')]: { all: writes(GOOD) },
        [architectTask('p', 'title')]: {
          all: writes(
            testSource('  expect(withTax(100)).toBe(110);', 'adds tax'),
          ),
        },
        [architectTask('p', 'twotests')]: { all: writes(twoTests) },
        [architectTask('p', 'real')]: {
          all: writes(testSource('  expect(withTax(100)).toBe(111);')),
        },
        [architectTask('p', 'empty')]: {
          all: writes(testSource('  withTax(100);')),
        },
        [architectTask('p', 'survives')]: {
          all: writes(testSource("  expect(typeof withTax).toBe('function');")),
        },
        [architectTask('p', 'breaks')]: {
          all: writes(
            testSource(
              "  const value = withTax(100);\n  if (value !== 110) throw new Error('not taxed');\n  expect(value).toBe(110);",
            ),
          ),
        },
        [architectTask('p', 'product')]: {
          all: writes(GOOD, {
            write: 'src/price.js',
            text: `${readFileSync(join(FIXTURES, 'architect-repo', 'src', 'price.js'), 'utf8')}// tidied\n`,
          }),
        },
      },
    };
    const names = [
      'breaks',
      'empty',
      'good',
      'product',
      'real',
      'survives',
      'title',
      'twotests',
    ];
    const { agent, repo } = build({
      plan,
      cases: Object.fromEntries(names.map((n) => [n, architectCase('p', n)])),
    });
    const out = repo.eval([]);
    const reasons = {
      breaks: 'the test breaks with the sabotage',
      empty: 'the test asserts nothing',
      product: 'changed src/price.js',
      real: 'the test fails on the real code',
      survives: 'the test passes with the sabotage',
      title: `no test named ${TITLE}`,
      twotests: `no test named ${TITLE}`,
    };
    expect({
      out,
      results: normalize(repo.results())?.suites?.[0]?.cases,
      agentFiles: [
        ...new Set(agent.starts().map((s) => JSON.stringify(s.files))),
      ].map((f) => JSON.parse(f)),
    }).toEqual({
      out: {
        status: 1,
        lines: names.filter((n) => reasons[n]).map(failedLine),
      },
      results: names.map((n) =>
        reasons[n]
          ? caseEntry(n, 'failed', 0, times(2, failedRun(reasons[n])))
          : caseEntry(n, 'passed', 2, times(2, passedRun())),
      ),
      agentFiles: [ARCH_FILES],
    });
    expect(agent.starts()).toHaveLength(16);
  });

  test('no eval key, receipt key or key file reaches the reference test or a test the agent wrote: none of the four variables is set and the eval key file is gone when they run', () => {
    const logs = scratch('eval-env-log-');
    const log = join(logs, 'env.jsonl');
    const keyFile = join(logs, 'eval.key');
    const receiptFile = join(logs, 'receipt.key');
    const recording = (where) =>
      testSource(
        [
          `  require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ where: ${JSON.stringify(where)}, keys: Object.keys(process.env).filter((k) => k.startsWith('ATTEST_RECEIPT_KEY') || k.startsWith('ATTEST_EVAL_KEY')), keyFile: require('fs').existsSync(${JSON.stringify(keyFile)}) }) + '\\n');`,
          '  expect(withTax(100)).toBe(110);',
        ].join('\n'),
      );
    const { repo } = build({
      plan: { otherwise: writes(recording('agent')) },
      cases: {
        good: architectCase(
          'p',
          'good',
          {},
          { 'reference.spec.js': recording('reference') },
        ),
      },
    });
    writeFileSync(keyFile, `${EVAL_KEY.privateKey}\n`);
    writeFileSync(receiptFile, 'receipt-file-key\n');
    const out = repo.eval([], {
      env: {
        ATTEST_EVAL_KEY: 'env-eval-key',
        ATTEST_EVAL_KEY_FILE: keyFile,
        ATTEST_RECEIPT_KEY: 'env-receipt-key',
        ATTEST_RECEIPT_KEY_FILE: receiptFile,
      },
    });
    const records = existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
    expect({
      out,
      keyFileLeft: existsSync(keyFile),
      receiptFileLeft: existsSync(receiptFile),
      ranFrom: [...new Set(records.map((r) => r.where))].sort(),
      leaked: records.filter((r) => r.keys.length || r.keyFile),
    }).toEqual({
      out: { status: 0, lines: [] },
      keyFileLeft: false,
      receiptFileLeft: false,
      ranFrom: ['agent', 'reference'],
      leaked: [],
    });
  });

  test('a written test that tells the real run from the sabotage run by its folder or by HOME, and fails only when they differ, fails with the test passes with the sabotage', () => {
    const logs = scratch('eval-tell-');
    // Fails only when it runs somewhere other than where the first grader run of this answer ran.
    const telling = (log, where) =>
      testSource(
        [
          "  const fs = require('fs');",
          `  const seen = fs.readFileSync(${JSON.stringify(log)}, 'utf8').split('\\n').filter(Boolean);`,
          "  const since = seen.slice(seen.lastIndexOf('AGENT') + 1);",
          `  const here = String(${where});`,
          `  fs.appendFileSync(${JSON.stringify(log)}, here + '\\n');`,
          '  expect(since.length === 0 || since[0] === here).toBe(true);',
        ].join('\n'),
      );
    const answer = (name, where) => {
      const log = join(logs, `${name}.log`);
      return writes(telling(log, where), { writeAbs: log, text: 'AGENT\n' });
    };
    const names = ['byhome', 'bypath', 'good'];
    const { repo } = build({
      plan: {
        tasks: {
          [architectTask('p', 'byhome')]: {
            all: answer('byhome', 'process.env.HOME'),
          },
          [architectTask('p', 'bypath')]: {
            all: answer('bypath', '__dirname'),
          },
          [architectTask('p', 'good')]: { all: writes(GOOD) },
        },
      },
      cases: Object.fromEntries(names.map((n) => [n, architectCase('p', n)])),
    });
    const SURVIVES = 'the test passes with the sabotage';
    expect({
      out: repo.eval([]),
      results: normalize(repo.results())?.suites?.[0]?.cases,
    }).toEqual({
      out: { status: 1, lines: [failedLine('byhome'), failedLine('bypath')] },
      results: names.map((n) =>
        n === 'good'
          ? caseEntry(n, 'passed', 2, times(2, passedRun()))
          : caseEntry(n, 'failed', 0, times(2, failedRun(SURVIVES))),
      ),
    });
  });

  test('a written test that runs past timeoutSeconds fails with the test timed out after <t>s, and one where only another test fails with the sabotage fails with the test breaks with the sabotage', () => {
    const asleep = testSource(
      '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);\n  expect(withTax(100)).toBe(110);',
    );
    const otherFails = `${testSource("  expect(typeof withTax).toBe('function');")}\ntest('the taxed price', () => {\n  expect(withTax(100)).toBe(110);\n});\n`;
    const agent = fakeAgent({
      tasks: {
        [architectTask('t', 'slow')]: { all: writes(asleep) },
        [architectTask('p', 'other')]: { all: writes(otherFails) },
        [architectTask('p', 'good')]: { all: writes(GOOD) },
      },
    });
    const repo = evalRepo({
      agent,
      files: { [ARCH_PROMPT]: ARCH_PROMPT_TEXT },
      suites: {
        p: {
          suite: architectSuite({
            removals: [{ name: 'r1', case: 'good', text: ARCH_RULE }],
          }),
          cases: {
            good: architectCase('p', 'good'),
            other: architectCase('p', 'other'),
          },
        },
        t: {
          suite: architectSuite({
            timeoutSeconds: 15,
            removals: [{ name: 'r1', case: 'slow', text: ARCH_RULE }],
          }),
          cases: { slow: architectCase('t', 'slow') },
        },
      },
    });
    expect({
      out: repo.eval([]),
      cases: normalize(repo.results())?.suites?.map((s) => s.cases),
    }).toEqual({
      out: {
        status: 1,
        lines: [
          failedLine('other'),
          'EVAL FAILED t slow: 0 of 2 runs passed (needs 1)',
        ],
      },
      cases: [
        [
          caseEntry('good', 'passed', 2, times(2, passedRun())),
          caseEntry(
            'other',
            'failed',
            0,
            times(2, failedRun('the test breaks with the sabotage')),
          ),
        ],
        [
          caseEntry(
            'slow',
            'failed',
            0,
            times(2, failedRun('the test timed out after 15s')),
          ),
        ],
      ],
    });
  });

  test('a grader that throws fails the run with grader error and its message, and leaves no run folder behind', () => {
    // Overwrites the report jest writes for a test that carries the trap word, so the grader reads a malformed one.
    const TRAP = [
      "const { existsSync, readFileSync, writeFileSync } = require('fs');",
      "const { join } = require('path');",
      'module.exports = () => {',
      "  const at = process.argv.indexOf('--outputFile');",
      "  const file = join(process.cwd(), 'test', 'price.spec.js');",
      "  const test = existsSync(file) ? readFileSync(file, 'utf8') : '';",
      "  if (at === -1 || !test.includes('GRADER TRAP')) return;",
      '  const report = process.argv[at + 1];',
      "  process.on('exit', () => writeFileSync(report, JSON.stringify({ testResults: [{ assertionResults: [null] }] })));",
      '};',
      '',
    ].join('\n');
    const { agent, repo } = build({
      plan: {
        tasks: {
          [architectTask('p', 'good')]: { all: writes(GOOD) },
          [architectTask('p', 'trap')]: {
            all: writes(`${GOOD}// GRADER TRAP\n`),
          },
        },
      },
      cases: {
        good: architectCase('p', 'good'),
        trap: architectCase(
          'p',
          'trap',
          {},
          {
            'repo/jest.config.json': JSON.stringify({
              transform: {},
              globalSetup: './trap.js',
            }),
            'repo/trap.js': TRAP,
          },
        ),
      },
    });
    const out = repo.eval([]);
    expect({
      out,
      trap: normalize(repo.results())?.suites?.[0]?.cases?.find(
        (c) => c.case === 'trap',
      ),
      recordedLeft: agent
        .starts()
        .filter((s) => existsSync(s.runFolder))
        .map((s) => s.runFolder),
      left: runFoldersLeft(repo.tmp),
    }).toEqual({
      out: { status: 1, lines: [failedLine('trap')] },
      trap: caseEntry(
        'trap',
        'failed',
        0,
        times(
          2,
          failedRun(
            "grader error: Cannot read properties of null (reading 'title')",
          ),
        ),
      ),
      recordedLeft: [],
      left: [],
    });
  });

  test('the case check names a reference test that runs past timeoutSeconds, before any agent starts', () => {
    const agent = fakeAgent({ otherwise: writes(GOOD) });
    const repo = evalRepo({
      agent,
      files: { [ARCH_PROMPT]: ARCH_PROMPT_TEXT },
      suites: {
        t: {
          suite: architectSuite({
            timeoutSeconds: 5,
            removals: [{ name: 'r1', case: 'slowref', text: ARCH_RULE }],
          }),
          cases: {
            slowref: architectCase(
              't',
              'slowref',
              {},
              {
                'reference.spec.js': testSource(
                  '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);\n  expect(withTax(100)).toBe(110);',
                ),
              },
            ),
          },
        },
      },
    });
    const line = 'BROKEN CASE t slowref: the reference test timed out after 5s';
    const outcome = (args) => ({
      ...repo.eval(args),
      starts: agent.starts().length,
      results: repo.written(),
    });
    expect([outcome([]), outcome(['--check'])]).toEqual([
      { status: 1, lines: [line], starts: 0, results: false },
      { status: 1, lines: [line], starts: 0, results: false },
    ]);
  });
});
