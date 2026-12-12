const { spawnSync } = require('child_process');
const {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { ALL_IDS, gateRepo } = require('./support/gateRepo');
const { attestRun, pytestReady, pytestRepo } = require('./support/pytest');
const {
  ADAPTER,
  REPO,
  RECORDER,
  runCli,
  sha1,
  write,
} = require('./support/repo');
const { leaks, unlockAll, withLocked } = require('./support/unreadable');

jest.setTimeout(300000);

const TEST_FILE = 'test/sum.test.js';
const TEST_REF = `${TEST_FILE} > sum > R:adds > 2 and 3 make 5`;
const PASSING = 'sum: 8 cases covered, 0 waived';
const NOTHING_TO_DO = 'nothing to do: every spec is done and proven';
const NOTHING_TO_JUDGE =
  'nothing to judge: every judged case has a current verdict';
const invalid = (path) => `INVALID ${path}: cannot be read`;

const sumSpec = (feature = 'sum') => ({
  feature,
  tier: 'T1',
  status: 'done',
  rules: [
    {
      id: 'adds',
      ears: 'WHEN two numbers are given THE sum SHALL show their total',
    },
  ],
  cases: Object.fromEntries(
    ['R:adds', ...ALL_IDS.filter((id) => id.startsWith('X:'))]
      .concat(
        [
          'unknown-state',
          'many-screens',
          'day-boundary',
          'two-writers',
          'not-stored',
          'offline-interrupted',
          'release-config',
        ].map((axis) => `X:${axis}`),
      )
      .filter((id, i, all) => all.indexOf(id) === i)
      .map((id) => [
        id,
        { sees: id === 'R:adds' ? '5 for 2 and 3' : '5', tests: [TEST_REF] },
      ]),
  ),
});

const SUM_TEST = `const sum = require('../src/sum');
const id = require('./helpers/id');
describe('sum', () => {
  describe('R:adds', () => {
    test('2 and 3 make 5', () => {
      expect(sum(2, id(3))).toBe(5);
    });
  });
});
`;

const made = [];
afterEach(unlockAll);
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// A project whose tracked src/sum.js is tested by test/sum.test.js, proven by a passing run, with a
// readable spec and one event the next collect can fold in.
const sumRepo = ({ config = {}, total = false } = {}) => {
  const repo = gateRepo({ config, axes: null });
  made.push(repo.dir);
  repo.put('.gitignore', 'node_modules/\n');
  repo.put('src/sum.js', 'module.exports = (a, b) => a + b;\n');
  repo.put('test/helpers/id.js', 'module.exports = (n) => n;\n');
  repo.put('test/my helpers/note.js', 'module.exports = 1;\n');
  repo.put(TEST_FILE, SUM_TEST, [
    { title: '2 and 3 make 5', ancestors: ['sum', 'R:adds'] },
  ]);
  repo.writeSpec(sumSpec(), 'sum.json');
  if (total) repo.writeSpec(sumSpec('total'), 'total.json');
  write(
    repo.dir,
    '.receipts/events/one.jsonl',
    `${JSON.stringify({
      file: TEST_FILE,
      names: ['sum', 'R:adds', '2 and 3 make 5'],
      sha1: sha1(readFileSync(join(repo.dir, TEST_FILE))),
      status: 'passed',
      failing: false,
      assertions: 1,
      layers: [],
    })}\n`,
  );
  return repo;
};

const receiptsOf = (repo) => readFileSync(repo.receiptsFile);
const read = (repo, file) => readFileSync(join(repo.dir, file), 'utf8');

const COMMANDS = {
  gate: ['gate'],
  'gate --merge': ['gate', '--merge'],
  next: ['next'],
  judge: ['judge'],
  report: ['report', 'spec/features/sum.json'],
  collect: ['collect'],
};
const everyOf = (repo, names) =>
  Object.fromEntries(names.map((name) => [name, repo.run(...COMMANDS[name])]));
const sameFor = (names, line) =>
  Object.fromEntries(names.map((name) => [name, { status: 1, lines: [line] }]));
const noLeaks = (repo, results) =>
  expect(
    Object.fromEntries(
      Object.entries(results).map(([name, out]) => [
        name,
        leaks(out.lines, repo.dir),
      ]),
    ),
  ).toEqual(Object.fromEntries(Object.keys(results).map((name) => [name, []])));

const approve = (repo) => {
  write(repo.dir, 'intent/sum/request.md', 'Show the total of two numbers.\n');
  const spec = sumSpec();
  spec.intent = {
    sources: ['intent/sum/request.md'],
    quotes: [
      {
        id: 'Q1',
        source: 'intent/sum/request.md',
        text: 'Show the total of two numbers.',
      },
    ],
  };
  spec.rules[0].from = ['Q1'];
  repo.writeSpec(spec, 'sum.json');
  expect(
    repo.run('approve', 'spec/features/sum.json', '--by', 'Sam').status,
  ).toBe(0);
};

const judgeAll = (repo) => {
  for (const id of Object.keys(sumSpec().cases))
    expect(
      repo.run(
        'judge',
        'sum',
        id,
        '--verdict',
        'match',
        '--reason',
        'checks the total',
      ).status,
    ).toBe(0);
};

const FIVE = ['gate', 'gate --merge', 'next', 'report', 'collect'];

describe('R:named: a folder or file that cannot be read is named instead of failing', () => {
  let repo;
  beforeEach(() => {
    repo = sumRepo();
  });

  test('with src unreadable, gate, gate --merge, next, collect and report each print INVALID src: cannot be read as the only line and exit 1', () => {
    const before = receiptsOf(repo);
    const out = withLocked(repo.dir, 'src', () => everyOf(repo, FIVE));
    expect(out).toEqual(sameFor(FIVE, invalid('src')));
    noLeaks(repo, out);
    expect(receiptsOf(repo)).toEqual(before);
  });

  test('with src unreadable, gate --json prints ok false with one INVALID problem for src', () => {
    const before = receiptsOf(repo);
    const out = withLocked(repo.dir, 'src', () => repo.json('gate'));
    expect(out).toEqual({
      status: 1,
      body: {
        ok: false,
        problems: [
          {
            code: 'INVALID',
            feature: null,
            id: null,
            ref: null,
            line: invalid('src'),
          },
        ],
        specs: expect.anything(),
      },
    });
    expect(receiptsOf(repo)).toEqual(before);
  });

  test('with only src/sum.js unreadable, each command names INVALID src/sum.js: cannot be read', () => {
    const before = receiptsOf(repo);
    const out = withLocked(repo.dir, 'src/sum.js', () => everyOf(repo, FIVE));
    expect(out).toEqual(sameFor(FIVE, invalid('src/sum.js')));
    noLeaks(repo, out);
    expect(receiptsOf(repo)).toEqual(before);
  });

  test('with the tracked test/helpers unreadable, each command names INVALID test/helpers: cannot be read', () => {
    const before = receiptsOf(repo);
    const out = withLocked(repo.dir, 'test/helpers', () => everyOf(repo, FIVE));
    expect(out).toEqual(sameFor(FIVE, invalid('test/helpers')));
    noLeaks(repo, out);
    expect(receiptsOf(repo)).toEqual(before);
  });

  test('with spec/features unreadable, gate, next and judge print INVALID spec/features: cannot be read', () => {
    const before = receiptsOf(repo);
    const names = ['gate', 'next', 'judge'];
    const out = withLocked(repo.dir, 'spec/features', () =>
      everyOf(repo, names),
    );
    expect(out).toEqual(sameFor(names, invalid('spec/features')));
    noLeaks(repo, out);
    expect(receiptsOf(repo)).toEqual(before);
  });
});

describe('R:named: attest run and the Jest reporter name the folder they cannot read', () => {
  const dirs = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const jest = (dir) => {
    const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' };
    for (const name of ['ATTEST_ROOT', 'JEST_WORKER_ID']) delete env[name];
    const out = spawnSync(
      'sh',
      [
        '-c',
        `exec node ${JSON.stringify(join(REPO, 'node_modules', 'jest', 'bin', 'jest.js'))} --ci 2>&1`,
      ],
      { cwd: dir, encoding: 'utf8', env, timeout: 120000 },
    );
    return {
      status: out.status,
      lines: out.stdout.split('\n').filter(Boolean),
    };
  };

  test('attest run -- pytest with the tracked lib unreadable prints INVALID lib: cannot be read once and exits 1', () => {
    expect(pytestReady()).toBe('ok');
    const dir = pytestRepo(
      {},
      {
        'attest.json': '{}',
        'pytest.ini': '[pytest]\n',
        'tests/test_a.py': 'def test_adds():\n    assert 1 + 1 == 2\n',
        'lib/a.py': 'X = 1\n',
      },
    );
    dirs.push(dir);
    const first = attestRun(dir, ['pytest', '-q', 'tests']);
    expect(first.status).toBe(0);
    expect(leaks(first.lines, dir)).toEqual([]);
    const before = readFileSync(join(dir, '.receipts', 'receipts.json'));
    const out = withLocked(dir, 'lib', () =>
      attestRun(dir, ['pytest', '-q', 'tests']),
    );
    expect({
      status: out.status,
      named: out.lines.filter((line) => line.startsWith('INVALID')),
      leaks: leaks(out.lines, dir),
    }).toEqual({ status: 1, named: [invalid('lib')], leaks: [] });
    expect(readFileSync(join(dir, '.receipts', 'receipts.json'))).toEqual(
      before,
    );
  });

  test('npx jest with the tracked src/extra unreadable shows the Jest test lines, then INVALID src/extra: cannot be read once before the Jest summary, and exits 1', () => {
    const repo = gateRepo({ config: {}, axes: null });
    made.push(repo.dir);
    const dir = repo.dir;
    repo.put('.gitignore', 'node_modules/\n');
    repo.put(
      'jest.config.js',
      `module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.test.js'],
  setupFilesAfterEnv: [${JSON.stringify(join(ADAPTER, 'setup.js'))}],
  reporters: ['default', ${JSON.stringify(join(ADAPTER, 'reporter.cjs'))}],
};
`,
    );
    repo.put('src/sum.js', 'module.exports = (a, b) => a + b;\n');
    repo.put('src/extra/a.js', 'module.exports = 1;\n');
    repo.put('test/helpers/id.js', 'module.exports = (n) => n;\n');
    repo.put(TEST_FILE, SUM_TEST);
    const clean = jest(dir);
    expect({ status: clean.status, leaks: leaks(clean.lines, dir) }).toEqual({
      status: 0,
      leaks: [],
    });
    const before = readFileSync(join(dir, '.receipts', 'receipts.json'));
    const out = withLocked(dir, 'src/extra', () => jest(dir));
    const named = out.lines.flatMap((line, at) =>
      line === invalid('src/extra') ? [at] : [],
    );
    const at = (pattern) => out.lines.findIndex((line) => pattern.test(line));
    expect({
      status: out.status,
      testLine: out.lines.some((line) =>
        /^\s+✓ 2 and 3 make 5( \(\d+ ms\))?$/.test(line),
      ),
      namedOnce: named.length,
      afterTestLine: named[0] > at(/✓ 2 and 3 make 5/),
      beforeSummary: named[0] < at(/^Test Suites:/),
      leaks: leaks(out.lines, dir),
    }).toEqual({
      status: 1,
      testLine: true,
      namedOnce: 1,
      afterTestLine: true,
      beforeSummary: true,
      leaks: [],
    });
    expect(readFileSync(join(dir, '.receipts', 'receipts.json'))).toEqual(
      before,
    );
  });
});

describe('R:not-missing: a path that cannot be opened is never called missing or broken', () => {
  let repo;
  beforeEach(() => {
    repo = sumRepo();
  });

  test('with .receipts unreadable the gate and next both print INVALID .receipts: cannot be read, never NO RECEIPTS or a step to run the tests again', () => {
    const names = ['gate', 'next'];
    const out = withLocked(repo.dir, '.receipts', () => everyOf(repo, names));
    expect(out).toEqual(sameFor(names, invalid('.receipts')));
    noLeaks(repo, out);
  });

  test('with .receipts/receipts.json unreadable the gate prints INVALID .receipts/receipts.json: cannot be read, never malformed', () => {
    const out = withLocked(repo.dir, '.receipts/receipts.json', () =>
      everyOf(repo, ['gate']),
    );
    expect(out).toEqual(sameFor(['gate'], invalid('.receipts/receipts.json')));
    noLeaks(repo, out);
  });

  test('with spec/approvals unreadable, for a spec with intent and an approval, the gate prints INVALID spec/approvals: cannot be read, never NOT APPROVED', () => {
    approve(repo);
    expect(repo.run('gate').status).toBe(0);
    const out = withLocked(repo.dir, 'spec/approvals', () =>
      everyOf(repo, ['gate']),
    );
    expect(out).toEqual(sameFor(['gate'], invalid('spec/approvals')));
    noLeaks(repo, out);
  });

  test('with spec/judgements unreadable attest judge prints INVALID spec/judgements: cannot be read, exits 1 and lists no case as missing', () => {
    const judged = sumRepo({ config: { requireJudge: ['sum'] } });
    judgeAll(judged);
    expect(judged.run('judge')).toEqual({
      status: 0,
      lines: [NOTHING_TO_JUDGE],
    });
    const out = withLocked(judged.dir, 'spec/judgements', () =>
      everyOf(judged, ['judge']),
    );
    expect(out).toEqual(sameFor(['judge'], invalid('spec/judgements')));
    noLeaks(judged, out);
  });

  test('with the intent folder, the intent file or the approval file of an approved spec unreadable the gate names that path, never malformed or NOT APPROVED', () => {
    const both = sumRepo({ total: true });
    approve(both);
    expect(both.run('gate').lines).toEqual([
      PASSING,
      'total: 8 cases covered, 0 waived',
      'verified against 1 human-approved spec',
    ]);
    const paths = [
      'intent/sum',
      'intent/sum/request.md',
      'spec/approvals/sum.json',
    ];
    const out = Object.fromEntries(
      paths.map((path) => [
        path,
        withLocked(both.dir, path, () => both.run('gate')),
      ]),
    );
    expect(out).toEqual(
      Object.fromEntries(
        paths.map((path) => [path, { status: 1, lines: [invalid(path)] }]),
      ),
    );
    noLeaks(both, out);
  });

  test('with spec/judgements/sum.json unreadable attest judge names that file and lists no case as missing', () => {
    const judged = sumRepo({ config: { requireJudge: ['sum'] } });
    judgeAll(judged);
    const out = withLocked(judged.dir, 'spec/judgements/sum.json', () =>
      everyOf(judged, ['judge']),
    );
    expect(out).toEqual(
      sameFor(['judge'], invalid('spec/judgements/sum.json')),
    );
    noLeaks(judged, out);
  });

  test('with attest.json unreadable gate, next, judge, report and collect print INVALID attest.json: cannot be read, never not JSON', () => {
    const names = ['gate', 'next', 'judge', 'report', 'collect'];
    const out = withLocked(repo.dir, 'attest.json', () => everyOf(repo, names));
    expect(out).toEqual(sameFor(names, invalid('attest.json')));
    noLeaks(repo, out);
  });

  test('with src unreadable attest report spec/features/sum.json names src and never calls the spec it was given malformed', () => {
    const out = withLocked(repo.dir, 'src', () => repo.run(...COMMANDS.report));
    expect(out).toEqual({ status: 1, lines: [invalid('src')] });
  });

  test('with spec/features/sum.json unreadable beside a readable total.json the gate names sum.json then prints the total line as usual, next shows sum: fix spec/features/sum.json: cannot be read, and approve and trace print the same INVALID line', () => {
    const both = sumRepo({ total: true });
    expect(both.run('gate')).toEqual({
      status: 0,
      lines: [PASSING, 'total: 8 cases covered, 0 waived'],
    });
    const named = {
      status: 1,
      lines: [invalid('spec/features/sum.json')],
    };
    const out = withLocked(both.dir, 'spec/features/sum.json', () => ({
      gate: both.run('gate'),
      next: both.run('next'),
      approve: both.run('approve', 'spec/features/sum.json', '--by', 'Sam'),
      trace: both.run('trace', 'spec/features/sum.json'),
    }));
    expect(out).toEqual({
      gate: {
        status: 1,
        lines: [
          invalid('spec/features/sum.json'),
          'total: 8 cases covered, 0 waived',
        ],
      },
      next: {
        status: 0,
        lines: ['sum: fix spec/features/sum.json: cannot be read'],
      },
      approve: named,
      trace: named,
    });
    noLeaks(both, out);
  });
});

describe('R:ignored: a path attest does not read changes nothing', () => {
  const SAME = ['gate', 'gate --merge', 'next', 'judge', 'report', 'collect'];
  let repo;
  beforeEach(() => {
    repo = sumRepo();
    write(repo.dir, 'build/cache/data.bin', 'x');
    write(repo.dir, 'node_modules/dep/index.js', 'module.exports = 1;\n');
    write(repo.dir, '.git/attest-unreadable/keep', 'x');
  });

  const sameWhenLocked = (path) => {
    const readable = everyOf(repo, SAME);
    expect(readable.gate).toEqual({ status: 0, lines: [PASSING] });
    expect(readable.next).toEqual({ status: 0, lines: [NOTHING_TO_DO] });
    const locked = withLocked(repo.dir, path, () => everyOf(repo, SAME));
    expect(locked).toEqual(readable);
  };

  test('with build/cache that git does not track unreadable, every command prints what it prints readable and the gate says sum: 8 cases covered, 0 waived', () => {
    sameWhenLocked('build/cache');
  });

  test('with node_modules/dep unreadable, every command prints what it prints readable and the gate says sum: 8 cases covered, 0 waived', () => {
    sameWhenLocked('node_modules/dep');
  });

  test('with a folder inside .git unreadable, every command prints what it prints readable and the gate says sum: 8 cases covered, 0 waived', () => {
    sameWhenLocked('.git/attest-unreadable');
  });
});

describe('X: what a person meets around a path that cannot be read', () => {
  let repo;
  beforeEach(() => {
    repo = sumRepo();
  });

  test('X:stale-proof: the gate counts nothing while src is unreadable and, once it is readable again with no test run between, prints sum: 8 cases covered, 0 waived and exits 0', () => {
    const states = [];
    withLocked(repo.dir, 'src', () => states.push(repo.run('gate')));
    states.push(repo.run('gate'));
    expect(states).toEqual([
      { status: 1, lines: [invalid('src')] },
      { status: 0, lines: [PASSING] },
    ]);
  });

  test('X:hostile-input: a folder with a space in its name is printed from the project root as INVALID test/my helpers: cannot be read', () => {
    const out = withLocked(repo.dir, 'test/my helpers', () =>
      everyOf(repo, ['gate', 'next']),
    );
    expect(out).toEqual(sameFor(['gate', 'next'], invalid('test/my helpers')));
    noLeaks(repo, out);
  });

  test('X:partial-run: collect with .receipts/events unreadable prints INVALID .receipts/events: cannot be read and exits 1, then once readable leaves receipts.json as before and a second collect writes receipts as usual', () => {
    const before = receiptsOf(repo);
    const failed = withLocked(repo.dir, '.receipts/events', () =>
      repo.run('collect'),
    );
    const untouched = receiptsOf(repo);
    const second = repo.run('collect');
    expect({
      failed,
      untouched: untouched.equals(before),
      second,
      written: JSON.parse(read(repo, '.receipts/receipts.json')).files[
        TEST_FILE
      ].tests.map((t) => t.title),
    }).toEqual({
      failed: { status: 1, lines: [invalid('.receipts/events')] },
      untouched: true,
      second: { status: 0, lines: ['collected 1 tests from 1 files'] },
      written: ['2 and 3 make 5'],
    });
  });

  test('X:faked-proof: a forged recorder in the untracked folder test/later is never passed over, the gate prints INVALID test/later: cannot be read, counts nothing and exits 1', () => {
    write(
      repo.dir,
      'test/later/forged.js',
      `${RECORDER}({ title: '2 and 3 make 5' });\n`,
    );
    const out = withLocked(repo.dir, 'test/later', () =>
      everyOf(repo, ['gate']),
    );
    expect(out).toEqual(sameFor(['gate'], invalid('test/later')));
    noLeaks(repo, out);
  });

  test('X:elsewhere: the same lines with the same paths when the command runs from another folder with --root', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'attest-elsewhere-'));
    made.push(elsewhere);
    const from = (cwd, root = ['--root', repo.dir]) => ({
      gate: runCli(['gate', ...root], { cwd }),
      next: runCli(['next', ...root], { cwd }),
    });
    const out = withLocked(repo.dir, 'src', () => ({
      elsewhere: from(elsewhere),
      inside: from(repo.dir, []),
    }));
    const expected = sameFor(['gate', 'next'], invalid('src'));
    expect(out).toEqual({ elsewhere: expected, inside: expected });
    noLeaks(repo, out.elsewhere);
  });
});
