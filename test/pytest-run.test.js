// attest run against real pytest on the tiny project in test/fixtures/pytest/core: what the person sees in
// the terminal and keeps in the receipts file, and what the gate then says about pytest refs.
// A stand-in pytest (test/support/pytest.js) only records how attest called pytest.
const { spawnSync } = require('child_process');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { dirname, join } = require('path');
const { write } = require('./support/repo');
const { fakeSwift, stream, toText } = require('./support/swift');
const {
  COUNTING_OFF,
  NOTHING_RAN,
  PYTEST_ONLY,
  PYTHON,
  RECEIPTS_PATH,
  attest,
  attestOptionsBefore,
  attestRun,
  attestSaid,
  cannotRunWith,
  failedTest,
  launcherFirst,
  missingTest,
  needsRewrite,
  neverEnds,
  noRun,
  notFound,
  notRun,
  outcomesIn,
  ownOption,
  put,
  pyEnv,
  pytestReady,
  pytestRepo,
  receiptsBytes,
  receiptsOf,
  skippedFile,
  skippedTest,
  skippedXfail,
  standInLaunchers,
  standInPytest,
  STOPPED_EARLY,
  testsIn,
  typedPart,
  unverified,
  writeGateSpec,
} = require('./support/pytest');

jest.setTimeout(300000);

const TOTALS = 'tests/test_totals.py';
const NAMES = 'tests/test_names.py';
const SOURCE = 'src/totals.py';
const pass = (id, suites, name, assertions) => ({
  id,
  suites,
  name,
  outcome: 'passed',
  failure: null,
  xfail: false,
  assertions,
});
const CORE_TOTALS = [
  pass(
    'tests/test_totals.py::TestTotals::TestInner::test_deep',
    ['TestTotals', 'TestInner'],
    'test_deep',
    1,
  ),
  pass(
    'tests/test_totals.py::TestTotals::test_adds',
    ['TestTotals'],
    'test_adds',
    2,
  ),
  pass(
    'tests/test_totals.py::TestTotals::test_raises',
    ['TestTotals'],
    'test_raises',
    0,
  ),
  pass('tests/test_totals.py::test_doubles[1]', [], 'test_doubles[1]', 1),
  pass('tests/test_totals.py::test_doubles[2]', [], 'test_doubles[2]', 1),
  pass('tests/test_totals.py::test_free', [], 'test_free', 1),
  pass('tests/test_totals.py::test_labels', [], 'test_labels', 1),
  {
    id: 'tests/test_totals.py::test_later',
    suites: [],
    name: 'test_later',
    outcome: 'skipped',
    failure: null,
    xfail: false,
    assertions: null,
  },
];
const CORE_NAMES = [
  pass('tests/test_names.py::test_name[\\xe9]', [], 'test_name[\\xe9]', 1),
  pass('tests/test_names.py::test_name[a::b]', [], 'test_name[a::b]', 1),
  pass('tests/test_names.py::test_name[c/d]', [], 'test_name[c/d]', 1),
  pass('tests/test_names.py::test_name[e f]', [], 'test_name[e f]', 1),
  pass('tests/test_names.py::test_name[g > h]', [], 'test_name[g > h]', 1),
];
const ADDS_REF = `${TOTALS} > TestTotals > test_adds`;

const made = [];
const repo = (files = {}, projects) => {
  const dir = pytestRepo(projects, files);
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const fresh = (dir) =>
  rmSync(join(dir, '.receipts'), { recursive: true, force: true });
const pytest = (dir, args = [], options) =>
  attestRun(dir, ['pytest', ...args], options);
const gate = (dir, ...args) => attest(dir, ['gate', ...args]);
const pythonInfo = () =>
  JSON.parse(
    spawnSync(
      PYTHON,
      [
        '-c',
        'import json, sys; print(json.dumps([sys.executable, sys.version_info[1]]))',
      ],
      { encoding: 'utf8' },
    ).stdout,
  );
// The exit code plain pytest gives on the same project, the oracle for "exits the way pytest exits".
const plainPytest = (dir, args = [], env = {}) =>
  spawnSync(PYTHON, ['-m', 'pytest', '-p', 'no:cacheprovider', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: pyEnv({ PYTHONDONTWRITEBYTECODE: '1', ...env }),
  }).status;

describe('R:records: one receipt per pytest test function', () => {
  test('a full run exits 0, shows pytest output, and writes one receipt per test function and parameter set with its node id, classes, name, outcome, xfail mark and count of checks', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const out = pytest(dir);
    expect(out.status).toBe(0);
    expect(
      out.lines.filter((l) =>
        /^=+ 12 passed, 1 skipped in \d+\.\d+s =+$/.test(l),
      ),
    ).toHaveLength(1);
    expect(attestSaid(out.lines)).toEqual([]);
    const files = receiptsOf(dir);
    expect(Object.keys(files ?? {}).sort()).toEqual([NAMES, TOTALS]);
    expect(testsIn(files, TOTALS)).toEqual(CORE_TOTALS);
    expect(testsIn(files, NAMES)).toEqual(CORE_NAMES);
  });

  test('python3 -m pytest and a path to python with -m pytest write the same receipts as pytest', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const [exe] = pythonInfo();
    const seen = [
      ['python3', '-m', 'pytest'],
      [exe, '-m', 'pytest'],
    ].map((command) => {
      fresh(dir);
      const out = attestRun(dir, command);
      const files = receiptsOf(dir);
      return {
        command,
        status: out.status,
        totals: testsIn(files, TOTALS),
        names: testsIn(files, NAMES),
      };
    });
    expect(seen).toEqual(
      [
        ['python3', '-m', 'pytest'],
        [exe, '-m', 'pytest'],
      ].map((command) => ({
        command,
        status: 0,
        totals: CORE_TOTALS,
        names: CORE_NAMES,
      })),
    );
  });

  test('a nested class gives its classes from the outermost in, and a parameter id holding ::, / or a space is kept as pytest prints it', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const files = receiptsOf(dir);
    expect(
      testsIn(files, TOTALS).find((t) => t.name === 'test_deep')?.suites,
    ).toEqual(['TestTotals', 'TestInner']);
    expect(testsIn(files, NAMES).map((t) => t.name)).toEqual([
      'test_name[\\xe9]',
      'test_name[a::b]',
      'test_name[c/d]',
      'test_name[e f]',
      'test_name[g > h]',
    ]);
  });

  test('a unittest.TestCase method gets a receipt like any test, while a doctest, a .txt doctest and items a conftest.py collector makes run and show but get no receipt and count as no test', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'pytest.ini':
        '[pytest]\npythonpath = src\naddopts = --doctest-modules --doctest-glob=*.txt\n',
      'src/doubler.py':
        'def double(a):\n    """\n    >>> double(2)\n    4\n    """\n    return a * 2\n',
      'tests/README.txt': '>>> 1 + 1\n2\n',
      'tests/test_unit.py':
        'import unittest\n\nfrom totals import add\n\n\nclass Adds(unittest.TestCase):\n    def test_unit(self):\n        self.assertEqual(add(1, 2), 3)\n',
      'tests/conftest.py': [
        'import pytest',
        '',
        '',
        'class Check(pytest.Item):',
        '    def runtest(self):',
        '        pass',
        '',
        '',
        'class CheckFile(pytest.File):',
        '    def collect(self):',
        '        yield Check.from_parent(self, name="check")',
        '',
        '',
        'def pytest_collect_file(parent, file_path):',
        '    if file_path.name.startswith("check_") or file_path.suffix == ".yaml":',
        '        return CheckFile.from_parent(parent, path=file_path)',
        '',
      ].join('\n'),
      'tests/check_style.py': 'VALUE = 1\n',
      'tests/spec.yaml': 'value: 1\n',
    });
    const out = pytest(dir, ['-rA']);
    expect(out.status).toBe(0);
    expect(
      [
        'PASSED src/doubler.py::doubler.double',
        'PASSED tests/README.txt::README.txt',
        'PASSED tests/check_style.py::check',
        'PASSED tests/spec.yaml::check',
      ].map((l) => out.lines.includes(l)),
    ).toEqual([true, true, true, true]);
    const files = receiptsOf(dir);
    expect(Object.keys(files ?? {}).sort()).toEqual([
      NAMES,
      TOTALS,
      'tests/test_unit.py',
    ]);
    expect(testsIn(files, 'tests/test_unit.py')).toEqual([
      pass('tests/test_unit.py::Adds::test_unit', ['Adds'], 'test_unit', 0),
    ]);
    writeGateSpec(dir, { doc: 'src/doubler.py > doubler' });
    const said = gate(dir, '--merge');
    expect({ status: said.status, said: attestSaid(said.lines) }).toEqual({
      status: 1,
      said: [notRun('totals', 'R:doc', 'src/doubler.py > doubler')],
    });
  });

  test('a run with --keep-duplicates that names a file twice gives one receipt per node id, failed when either of its two runs failed, with the lowest count of its call phases', () => {
    expect(pytestReady()).toBe('ok');
    const marks = join(tmpdir(), `attest-dup-${process.pid}-${Date.now()}`);
    mkdirSync(marks);
    const dir = repo({
      'tests/test_dup.py': [
        'import os',
        'from pathlib import Path',
        '',
        '',
        'def first(name):',
        '    mark = Path(os.environ["DUP_MARKS"]) / name',
        '    seen = mark.exists()',
        '    mark.write_text("seen")',
        '    return not seen',
        '',
        '',
        'def test_varies():',
        '    once = first("varies")',
        '    total = 3',
        '    assert total == 3',
        '    if once:',
        '        assert total > 0',
        '',
        '',
        'def test_fails_once():',
        '    once = first("fails")',
        '    assert not once',
        '',
      ].join('\n'),
    });
    try {
      const out = pytest(
        dir,
        ['--keep-duplicates', 'tests/test_dup.py', 'tests/test_dup.py'],
        { env: { DUP_MARKS: marks } },
      );
      expect(out.status).toBe(1);
      expect(testsIn(receiptsOf(dir), 'tests/test_dup.py')).toEqual([
        {
          id: 'tests/test_dup.py::test_fails_once',
          suites: [],
          name: 'test_fails_once',
          outcome: 'failed',
          failure: 'check',
          xfail: false,
          assertions: 0,
        },
        pass('tests/test_dup.py::test_varies', [], 'test_varies', 1),
      ]);
    } finally {
      rmSync(marks, { recursive: true, force: true });
    }
  });

  test('on a disk that ignores letter case, a test file typed with other case gets the key git lists', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const ignoresCase = existsSync(join(dir, 'tests', 'Test_Totals.py'));
    const typed = ignoresCase ? 'tests/Test_Totals.py' : TOTALS;
    const out = pytest(dir, [typed]);
    expect(out.status).toBe(0);
    expect(Object.keys(receiptsOf(dir) ?? {})).toEqual([TOTALS]);
    expect(testsIn(receiptsOf(dir), TOTALS).map((t) => t.name)).toEqual(
      CORE_TOTALS.map((t) => t.name),
    );
  });
});

describe('R:command-forms: pytest, python -m pytest and swift test only', () => {
  let stand;
  beforeAll(() => {
    stand = standInPytest();
  });
  afterAll(() => stand.cleanup());

  test('commands other than pytest, python -m pytest and swift test run nothing and print the supports line, exit 1', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const commands = [
      ['py.test'],
      ['tox'],
      ['python3', '-c', 'import pytest'],
      ['python3', '-O', '-m', 'pytest'],
      ['env', 'FOO=1', 'pytest'],
      ['python3', '-m', 'unittest'],
      ['pytestx'],
    ];
    const seen = commands.map((command) => {
      const out = attestRun(dir, command, { env: stand.env });
      return { command, status: out.status, lines: out.lines };
    });
    expect(seen).toEqual(
      commands.map((command) => ({
        command,
        status: 1,
        lines: [PYTEST_ONLY],
      })),
    );
    expect(stand.started()).toEqual([]);
    expect(receiptsBytes(dir)).toBe(null);
  });

  const LAUNCHER_NAMES = ['uv', 'poetry', 'pipenv', 'pdm', 'hatch'];
  const TYPED = ['-q', TOTALS];
  // attest names a new run folder in --basetemp each run; every other word must match.
  const sameRun = (argv = []) =>
    argv.map((a) =>
      a.startsWith('--basetemp=') ? '--basetemp=<run folder>' : a,
    );
  const kept = (dir, out) => ({
    status: out.status,
    said: attestSaid(out.lines),
    files: Object.keys(receiptsOf(dir) ?? {}),
    totals: testsIn(receiptsOf(dir), TOTALS),
  });
  // How attest run -- pytest calls pytest, the oracle for the words a launcher must get after pytest.
  const barePytestWords = (dir, pytestStand) => {
    fresh(dir);
    const out = attestRun(dir, ['pytest', ...TYPED], { env: pytestStand.env });
    const argv = pytestStand.started().at(-1)?.argv ?? [];
    expect({
      ...kept(dir, out),
      attestFirst: attestOptionsBefore(argv, TYPED),
      typed: typedPart(argv, TYPED),
    }).toEqual({
      status: 0,
      said: [],
      files: [TOTALS],
      totals: CORE_TOTALS,
      attestFirst: true,
      typed: TYPED,
    });
    return sameRun(argv);
  };
  // Each command run once through stand-in launchers: what the person keeps and the words each launcher and the
  // stand-in pytest got.
  const throughLaunchers = (dir, commands, launchers, pytestStand) =>
    commands.map((command) => {
      fresh(dir);
      const from = {
        launcher: launchers.calls().length,
        pytest: pytestStand.started().length,
      };
      const out = attestRun(dir, command, {
        env: launchers.env(pytestStand.env),
      });
      return {
        command,
        ...kept(dir, out),
        launcherGot: launchers
          .calls()
          .slice(from.launcher)
          .map((c) => [c.launcher, sameRun(c.argv), c.cwd]),
        pytestGot: pytestStand
          .started()
          .slice(from.pytest)
          .map((c) => sameRun(c.argv)),
      };
    });

  test("a launcher typed before pytest after -- runs pytest through it, with attest's options right after pytest and before the person's, and writes the same receipts as attest run -- pytest", () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const pytestStand = standInPytest();
    const launchers = standInLaunchers(['poetry', 'pipenv', 'pdm', 'hatch']);
    try {
      const words = barePytestWords(dir, pytestStand);
      const commands = ['poetry', 'pipenv', 'pdm', 'hatch'].map((launcher) => [
        launcher,
        'run',
        'pytest',
        ...TYPED,
      ]);
      expect(throughLaunchers(dir, commands, launchers, pytestStand)).toEqual(
        commands.map((command) => ({
          command,
          status: 0,
          said: [],
          files: [TOTALS],
          totals: CORE_TOTALS,
          launcherGot: [[command[0], ['run', 'pytest', ...words], dir]],
          pytestGot: [words],
        })),
      );
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test("python3 -m pytest typed after a launcher runs through it, with attest's options right after -m pytest, and writes the same receipts as attest run -- pytest", () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const [exe, minor] = pythonInfo();
    const versioned = join(dirname(exe), `python3.${minor}`);
    const pytestStand = standInPytest();
    const launchers = standInLaunchers(['poetry', 'pdm', 'hatch']);
    try {
      const words = barePytestWords(dir, pytestStand);
      const pythons = [
        ['pdm', 'python3'],
        ['poetry', 'python3'],
        ['hatch', existsSync(versioned) ? versioned : exe],
      ];
      const commands = pythons.map(([launcher, python]) => [
        launcher,
        'run',
        python,
        '-m',
        'pytest',
        ...TYPED,
      ]);
      expect(throughLaunchers(dir, commands, launchers, pytestStand)).toEqual(
        pythons.map(([launcher, python], i) => ({
          command: commands[i],
          status: 0,
          said: [],
          files: [TOTALS],
          totals: CORE_TOTALS,
          launcherGot: [
            [launcher, ['run', python, '-m', 'pytest', ...words], dir],
          ],
          pytestGot: [],
        })),
      );
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test('uv run pytest and uv run python3 -m pytest after -- run the tests through uv and write the same receipts as attest run -- pytest, and uv run pytest -k that matches nothing exits 5 with the no pytest test ran line', () => {
    expect(pytestReady()).toBe('ok');
    expect(spawnSync('uv', ['--version']).status).toBe(0);
    const dir = repo();
    const [exe] = pythonInfo();
    // uv runs the test python, never downloads one, and reads no uv config from outside the test.
    const env = {
      UV_PYTHON: exe,
      UV_PYTHON_DOWNLOADS: 'never',
      UV_OFFLINE: '1',
      UV_NO_CONFIG: '1',
    };
    fresh(dir);
    const bare = kept(dir, attestRun(dir, ['pytest', ...TYPED], { env }));
    expect(bare).toEqual({
      status: 0,
      said: [],
      files: [TOTALS],
      totals: CORE_TOTALS,
    });
    const commands = [
      ['uv', 'run', 'pytest', ...TYPED],
      ['uv', 'run', 'python3', '-m', 'pytest', ...TYPED],
    ];
    const seen = commands.map((command) => {
      fresh(dir);
      return { command, ...kept(dir, attestRun(dir, command, { env })) };
    });
    expect(seen).toEqual(commands.map((command) => ({ command, ...bare })));
    const before = receiptsBytes(dir);
    const none = attestRun(
      dir,
      ['uv', 'run', 'pytest', '-k', 'no_such_test', TOTALS],
      { env },
    );
    expect({
      status: none.status,
      said: attestSaid(none.lines),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({ status: 5, said: [NOTHING_RAN], kept: true });
  });

  test('anything typed between run and pytest keeps the put-it-before-attest line, exit 1, and runs nothing', () => {
    const dir = repo();
    const pytestStand = standInPytest();
    const launchers = standInLaunchers(LAUNCHER_NAMES);
    try {
      const commands = [
        [['uv', 'run', '--python', '3.12', 'pytest'], 'uv'],
        [['uv', 'run', '--with', 'x', 'pytest'], 'uv'],
        [['hatch', 'run', 'test:pytest'], 'hatch'],
        [['poetry', 'run', '-q', 'pytest'], 'poetry'],
        [['pipenv', 'run', 'env', 'pytest'], 'pipenv'],
        [['pdm', 'run', 'python3', '-O', '-m', 'pytest'], 'pdm'],
        [['uv', 'run', 'poetry', 'run', 'pytest'], 'uv'],
        [['uv', 'run', 'uv', 'run', 'pytest'], 'uv'],
        [['uv', 'run', 'tox'], 'uv'],
        [['hatch', 'run'], 'hatch'],
      ];
      const seen = commands.map(([command]) => {
        const out = attestRun(dir, command, {
          env: launchers.env(pytestStand.env),
        });
        return { command, status: out.status, lines: out.lines };
      });
      expect(seen).toEqual(
        commands.map(([command, launcher]) => ({
          command,
          status: 1,
          lines: [launcherFirst(launcher)],
        })),
      );
      expect({
        launchers: launchers.calls(),
        pytest: pytestStand.started(),
        receipts: receiptsBytes(dir),
      }).toEqual({ launchers: [], pytest: [], receipts: null });
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test('a launcher counts only when the next word is exactly run: uv RUN pytest, poetry exec pytest, uv tool run pytest, uvx pytest and nox run pytest print the supports line, exit 1, and run nothing', () => {
    const dir = repo();
    const pytestStand = standInPytest();
    const launchers = standInLaunchers([...LAUNCHER_NAMES, 'uvx', 'nox']);
    try {
      const commands = [
        ['uv', 'RUN', 'pytest'],
        ['poetry', 'exec', 'pytest'],
        ['uv', 'tool', 'run', 'pytest'],
        ['uvx', 'pytest'],
        ['nox', 'run', 'pytest'],
      ];
      const seen = commands.map((command) => {
        const out = attestRun(dir, command, {
          env: launchers.env(pytestStand.env),
        });
        return { command, status: out.status, lines: out.lines };
      });
      expect(seen).toEqual(
        commands.map((command) => ({
          command,
          status: 1,
          lines: [PYTEST_ONLY],
        })),
      );
      expect({
        launchers: launchers.calls(),
        pytest: pytestStand.started(),
        receipts: receiptsBytes(dir),
      }).toEqual({ launchers: [], pytest: [], receipts: null });
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test('a launcher that is not on the PATH prints the not found line naming it as the only output, exit 127, receipts byte for byte as before', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const before = receiptsBytes(dir);
    // A PATH with node and the system tools only: no launcher anywhere on it.
    const bin = realpathSync(mkdtempSync(join(tmpdir(), 'attest-node-only-')));
    made.push(bin);
    symlinkSync(process.execPath, join(bin, 'node'));
    const env = { PATH: `${bin}:/usr/bin:/bin` };
    expect(
      LAUNCHER_NAMES.filter(
        (l) => existsSync(`/usr/bin/${l}`) || existsSync(`/bin/${l}`),
      ),
    ).toEqual([]);
    const commands = [
      ['uv', 'run', 'pytest'],
      ['poetry', 'run', 'pytest', '-q'],
      ['pipenv', 'run', 'pytest'],
      ['pdm', 'run', 'python3', '-m', 'pytest'],
      ['hatch', 'run', 'pytest'],
    ];
    const seen = commands.map((command) => {
      const out = attestRun(dir, command, { env });
      return {
        command,
        status: out.status,
        lines: out.lines,
        kept: before !== null && receiptsBytes(dir).equals(before),
      };
    });
    expect(seen).toEqual(
      commands.map((command) => ({
        command,
        status: 127,
        lines: [notFound(command[0])],
        kept: true,
      })),
    );
  });

  test('a launcher that starts but cannot start pytest shows its own error, then the stopped before any test ran line, exit 1, receipts byte for byte as before', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const before = receiptsBytes(dir);
    const pytestStand = standInPytest();
    const launchers = standInLaunchers(['poetry']);
    try {
      const out = attestRun(dir, ['poetry', 'run', 'pytest', TOTALS], {
        env: { ...launchers.env(pytestStand.env), LAUNCHER_FAIL: 'poetry' },
      });
      expect({
        status: out.status,
        said: attestSaid(out.lines),
        launcherSaid: out.lines.filter((l) => !attestSaid([l]).length),
        kept: before !== null && receiptsBytes(dir).equals(before),
        launchers: launchers.calls().map((c) => [c.launcher, c.argv[0]]),
        pytest: pytestStand.started(),
      }).toEqual({
        status: 1,
        said: [STOPPED_EARLY],
        launcherSaid: ['Command not found: pytest'],
        kept: true,
        launchers: [['poetry', 'run']],
        pytest: [],
      });
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test('a pytest option attest refuses, typed after a launcher and pytest or python3 -m pytest, prints the same refusal as after bare pytest, exit 1, and runs nothing', () => {
    const dir = repo();
    const pytestStand = standInPytest();
    const launchers = standInLaunchers(LAUNCHER_NAMES);
    try {
      const rows = [
        [['uv', 'run'], ['pytest', '--collect-only'], noRun('--collect-only')],
        [
          ['poetry', 'run'],
          ['python3', '-m', 'pytest', '-p', 'no:attest_pytest_plugin'],
          ownOption('-p no:attest_pytest_plugin'),
        ],
        [
          ['hatch', 'run'],
          ['pytest', '--assert=plain'],
          needsRewrite('--assert=plain'),
        ],
        [['pipenv', 'run'], ['pytest', '-f'], neverEnds('-f')],
        [
          ['pdm', 'run'],
          ['pytest', '-o', 'enable_assertion_pass_hook=false'],
          ownOption('-o enable_assertion_pass_hook=false'),
        ],
      ];
      const env = launchers.env(pytestStand.env);
      const seen = rows.map(([launcher, typed]) => {
        const bare = attestRun(dir, typed, { env });
        const out = attestRun(dir, [...launcher, ...typed], { env });
        return {
          typed,
          bare: [bare.status, bare.lines],
          launched: [out.status, out.lines],
        };
      });
      expect(seen).toEqual(
        rows.map(([, typed, line]) => ({
          typed,
          bare: [1, [line]],
          launched: [1, [line]],
        })),
      );
      expect({
        launchers: launchers.calls(),
        pytest: pytestStand.started(),
        receipts: receiptsBytes(dir),
      }).toEqual({ launchers: [], pytest: [], receipts: null });
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test('with PYTEST_ADDOPTS=--setup-only, hatch run pytest prints the same cannot run with line as bare pytest, exit 1, no receipts written', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const pytestStand = standInPytest();
    const launchers = standInLaunchers(['hatch']);
    try {
      const env = {
        ...launchers.env(pytestStand.env),
        PYTEST_ADDOPTS: '--setup-only',
      };
      const seen = [['pytest'], ['hatch', 'run', 'pytest']].map((command) => {
        const out = attestRun(dir, command, { env });
        return [command, out.status, attestSaid(out.lines)];
      });
      expect({
        seen,
        launchers: launchers.calls().map((c) => [c.launcher, c.argv[1]]),
        pytestRuns: pytestStand.started().length,
        receipts: receiptsBytes(dir),
      }).toEqual({
        seen: [
          [['pytest'], 1, [cannotRunWith('--setup-only')]],
          [['hatch', 'run', 'pytest'], 1, [cannotRunWith('--setup-only')]],
        ],
        launchers: [['hatch', 'pytest']],
        pytestRuns: 2,
        receipts: null,
      });
    } finally {
      pytestStand.cleanup();
      launchers.cleanup();
    }
  });

  test('pytest by a path, python3 -m pytest and python3.N by a path run pytest and write receipts', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const [exe, minor] = pythonInfo();
    const which = spawnSync('sh', ['-c', 'command -v pytest'], {
      encoding: 'utf8',
      env: pyEnv(),
    }).stdout.trim();
    mkdirSync(join(dir, '.venv', 'bin'), { recursive: true });
    symlinkSync(which, join(dir, '.venv', 'bin', 'pytest'));
    const versioned = join(dirname(exe), `python3.${minor}`);
    const commands = [
      ['.venv/bin/pytest'],
      ['python3', '-m', 'pytest'],
      [existsSync(versioned) ? versioned : exe, '-m', 'pytest'],
    ];
    const seen = commands.map((command) => {
      fresh(dir);
      const out = attestRun(dir, command);
      return {
        command,
        status: out.status,
        adds: testsIn(receiptsOf(dir), TOTALS).find(
          (t) => t.name === 'test_adds',
        ),
      };
    });
    expect(seen).toEqual(
      commands.map((command) => ({
        command,
        status: 0,
        adds: CORE_TOTALS[1],
      })),
    );
  });

  test('attest run pytest without -- prints UNEXPECTED ARGUMENT and the usage, exit 1', () => {
    const dir = repo();
    const bare = attestRun(dir, ['pytest'], {
      env: stand.env,
      cliArgs: ['run'],
    });
    expect(bare.status).toBe(1);
    expect(bare.lines[0]).toBe('UNEXPECTED ARGUMENT pytest');
    expect(bare.lines[1].startsWith('usage: attest ')).toBe(true);
    expect(bare.lines).toHaveLength(2);
    expect(stand.started()).toEqual([]);
  });

  test('attest run -- swift test still runs swift test', () => {
    const dir = repo({}, { '.': 'core', swift: '../swift/core' });
    const fake = fakeSwift({ stream: toText(stream('full')) });
    try {
      const out = attestRun(join(dir, 'swift'), ['swift', 'test'], {
        env: fake.env,
      });
      expect({
        status: out.status,
        calls: fake.testCalls().length,
        swiftKeys: Object.keys(receiptsOf(dir) ?? {}).filter((k) =>
          k.endsWith('.swift'),
        ).length,
      }).toEqual({ status: 0, calls: 1, swiftKeys: 4 });
    } finally {
      fake.cleanup();
    }
  });
});

describe('R:exit-code: pytest options pass through and the run exits the way pytest exits', () => {
  test('a failing test exits 1 with its failed receipt written', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/test_fails.py':
        'from totals import add\n\n\ndef test_wrong():\n    assert add(1, 2) == 4\n',
    });
    const out = pytest(dir);
    expect(out.status).toBe(1);
    expect(attestSaid(out.lines)).toEqual([]);
    expect(testsIn(receiptsOf(dir), 'tests/test_fails.py')).toEqual([
      {
        id: 'tests/test_fails.py::test_wrong',
        suites: [],
        name: 'test_wrong',
        outcome: 'failed',
        failure: 'check',
        xfail: false,
        assertions: 0,
      },
    ]);
    expect(testsIn(receiptsOf(dir), TOTALS)).toEqual(CORE_TOTALS);
  });

  test('options reach pytest unchanged and in the order typed, after the plugin and assert counting options attest sets', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const stand = standInPytest();
    try {
      const typed = [
        '-k',
        'adds or doubles',
        '-m',
        'not slow',
        '-q',
        '-v',
        '-rA',
        '--tb=short',
        '--setup-show',
        '--assert=rewrite',
        '-o',
        'cache_dir=.other_cache',
        '-p',
        'no:cacheprovider',
        'tests/test_totals.py::TestTotals::test_adds',
        'tests',
      ];
      const out = pytest(dir, typed, { env: stand.env });
      const calls = stand.started();
      const argv = calls[0]?.argv ?? [];
      expect({
        status: out.status,
        pytestRuns: calls.length,
        typed: typedPart(argv, typed),
        attestFirst: attestOptionsBefore(argv, typed),
        cwd: calls[0]?.cwd,
      }).toEqual({
        status: 0,
        pytestRuns: 1,
        typed,
        attestFirst: true,
        cwd: dir,
      });
    } finally {
      stand.cleanup();
    }
  });

  test('a PYTHONPATH the person set still works for imports', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'vendor/extra.py': 'def three():\n    return 3\n',
      'tests/test_extra.py':
        'import extra\n\n\ndef test_three():\n    assert extra.three() == 3\n',
    });
    const out = pytest(dir, ['tests/test_extra.py'], {
      env: { PYTHONPATH: join(dir, 'vendor') },
    });
    expect(out.status).toBe(0);
    expect(testsIn(receiptsOf(dir), 'tests/test_extra.py')).toEqual([
      pass('tests/test_extra.py::test_three', [], 'test_three', 1),
    ]);
  });
});

describe('R:own-options, R:needs-rewrite, R:no-run-options, R:never-ends and R:refusal-order: options attest refuses before pytest starts', () => {
  let stand;
  let dir;
  let before;
  beforeAll(() => {
    stand = standInPytest();
    dir = repo();
    expect(pytest(dir).status).toBe(0);
    before = receiptsBytes(dir);
  });
  afterAll(() => stand.cleanup());

  const refused = (rows) =>
    rows.map(([typed]) => {
      const out = pytest(dir, typed, { env: stand.env });
      return {
        typed,
        status: out.status,
        lines: out.lines,
        kept: receiptsBytes(dir).equals(before),
      };
    });
  const expected = (rows) =>
    rows.map(([typed, line]) => ({
      typed,
      status: 1,
      lines: [line],
      kept: true,
    }));

  test('each spelling of the plugin and assert counting options is refused before pytest starts, naming it as typed', () => {
    const rows = [
      [
        ['-o', 'enable_assertion_pass_hook=false'],
        ownOption('-o enable_assertion_pass_hook=false'),
      ],
      [
        ['--override-ini=enable_assertion_pass_hook=false'],
        ownOption('--override-ini=enable_assertion_pass_hook=false'),
      ],
      [
        ['--override-ini', 'enable_assertion_pass_hook=false'],
        ownOption('--override-ini enable_assertion_pass_hook=false'),
      ],
      [
        ['-oenable_assertion_pass_hook=false'],
        ownOption('-oenable_assertion_pass_hook=false'),
      ],
      [
        ['-p', 'no:attest_pytest_plugin'],
        ownOption('-p no:attest_pytest_plugin'),
      ],
      [['-pno:attest_pytest_plugin'], ownOption('-pno:attest_pytest_plugin')],
      [['-p', 'attest_pytest_plugin'], ownOption('-p attest_pytest_plugin')],
    ];
    expect(refused(rows)).toEqual(expected(rows));
    expect(stand.started()).toEqual([]);
  });

  test('turning assertion rewriting off on the command line is refused before pytest starts, naming the option as typed', () => {
    const rows = [
      [['--assert=plain'], needsRewrite('--assert=plain')],
      [['--assert', 'plain'], needsRewrite('--assert plain')],
      [['-p', 'no:assertion'], needsRewrite('-p no:assertion')],
      [['-pno:assertion'], needsRewrite('-pno:assertion')],
    ];
    expect(refused(rows)).toEqual(expected(rows));
    expect(stand.started()).toEqual([]);
  });

  test('options that list instead of running tests are refused before pytest starts, naming the first as typed', () => {
    const rows = [
      '--co',
      '--collect-only',
      '--fixtures',
      '--funcargs',
      '--fixtures-per-test',
      '--markers',
      '--setup-plan',
      '--setup-only',
      '-h',
      '--help',
      '-V',
      '--version',
    ].map((option) => [['-q', option], noRun(option)]);
    rows.push([['--version', '--co'], noRun('--version')]);
    expect(refused(rows)).toEqual(expected(rows));
    expect(stand.started()).toEqual([]);
  });

  test('pytest -f and --looponfail are refused before pytest starts, because pytest would never end', () => {
    const rows = [
      [['-f'], neverEnds('-f')],
      [['--looponfail'], neverEnds('--looponfail')],
    ];
    expect(refused(rows)).toEqual(expected(rows));
    expect(stand.started()).toEqual([]);
  });

  test('with several refused arguments only the line of the first one prints, and pytest does not start', () => {
    const rows = [
      [['--co', '-p', 'no:attest_pytest_plugin'], noRun('--co')],
      [['--assert=plain', '-f'], needsRewrite('--assert=plain')],
      [['-f', '--co'], neverEnds('-f')],
      [
        ['-p', 'no:attest_pytest_plugin', '--assert=plain'],
        ownOption('-p no:attest_pytest_plugin'),
      ],
    ];
    expect(refused(rows)).toEqual(expected(rows));
    expect(stand.started()).toEqual([]);
  });

  test('switching the plugin or assert counting off in pytest.ini, PYTEST_ADDOPTS or -o addopts changes nothing: the same receipts, the same counts, no attest line', () => {
    expect(pytestReady()).toBe('ok');
    const off =
      '-p no:attest_pytest_plugin -o enable_assertion_pass_hook=false';
    const ini = repo({
      'pytest.ini': `[pytest]\npythonpath = src\naddopts = ${off}\n`,
    });
    const runs = [
      [ini, [], {}],
      [repo(), [], { PYTEST_ADDOPTS: off }],
      [repo(), ['-o', `addopts=${off}`], {}],
    ].map(([at, args, env]) => {
      const out = pytest(at, args, { env });
      return {
        status: out.status,
        said: attestSaid(out.lines),
        totals: testsIn(receiptsOf(at), TOTALS),
      };
    });
    expect(runs).toEqual(
      [1, 2, 3].map(() => ({ status: 0, said: [], totals: CORE_TOTALS })),
    );
  });
});

describe('R:effective-options: options pytest merged from elsewhere', () => {
  const FAILING = {
    'tests/test_fails.py':
      'from totals import add\n\n\ndef test_wrong():\n    assert add(1, 2) == 4\n',
  };

  test('pytest --setup-only from PYTEST_ADDOPTS runs no test, writes no receipts, names the option, exit 1', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(FAILING);
    expect(pytest(dir, ['tests/test_totals.py']).status).toBe(0);
    const before = receiptsBytes(dir);
    const out = pytest(dir, [], { env: { PYTEST_ADDOPTS: '--setup-only' } });
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      ranTheFailingTest: out.lines.some((l) => l.includes('test_wrong')),
    }).toEqual({
      status: 1,
      said: [cannotRunWith('--setup-only')],
      kept: true,
      ranTheFailingTest: false,
    });
  });

  test('pytest --setup-plan and --collect-only in addopts of pytest.ini are named, and with two the first in rule order wins', () => {
    expect(pytestReady()).toBe('ok');
    const seen = [
      ['--setup-plan', '--setup-plan'],
      ['--collect-only', '--collect-only'],
      ['--fixtures', '--fixtures'],
      ['--markers --collect-only', '--collect-only'],
    ].map(([addopts, named]) => {
      const dir = repo({
        ...FAILING,
        'pytest.ini': `[pytest]\npythonpath = src\naddopts = ${addopts}\n`,
      });
      const out = pytest(dir);
      return {
        addopts,
        status: out.status,
        said: attestSaid(out.lines),
        receipts: receiptsBytes(dir),
        expected: named,
      };
    });
    expect(seen).toEqual(
      seen.map((s) => ({
        addopts: s.addopts,
        status: 1,
        said: [cannotRunWith(s.expected)],
        receipts: null,
        expected: s.expected,
      })),
    );
  });

  test('pytest -xq is not refused and is a partial run; a shortened option pytest refuses gives its usage error, then the stopped before any test ran line, exit 4', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const short = pytest(dir, ['-xq']);
    expect({
      status: short.status,
      said: attestSaid(short.lines),
      adds: testsIn(receiptsOf(dir), TOTALS).find(
        (t) => t.name === 'test_adds',
      ),
    }).toEqual({ status: 0, said: [], adds: CORE_TOTALS[1] });
    const before = receiptsBytes(dir);
    const seen = ['--collect', '--exitf'].map((typed) => {
      const out = pytest(dir, [typed]);
      return {
        typed,
        status: out.status,
        usage: out.lines.includes(
          `pytest: error: unrecognized arguments: ${typed}`,
        ),
        said: attestSaid(out.lines),
        kept: receiptsBytes(dir).equals(before),
      };
    });
    expect(seen).toEqual(
      ['--collect', '--exitf'].map((typed) => ({
        typed,
        status: 4,
        usage: true,
        said: [STOPPED_EARLY],
        kept: true,
      })),
    );
  });
});

describe('R:one-receipts-file and X:elsewhere: one receipts file at the git top level', () => {
  const PY = {
    'py/pyproject.toml': '[tool.pytest.ini_options]\npythonpath = ["src"]\n',
    'price.test.js': "test('kept', () => expect(1).toBe(1));\n",
  };
  const pyRepo = () => {
    const dir = repo(PY, { py: 'core' });
    put(dir, { 'py/pytest.ini': null });
    return dir;
  };

  test('a run started in py/ writes the receipts file at the git top level with keys from the top level, keeps the node id pytest prints, and makes no receipts folder in py/', () => {
    expect(pytestReady()).toBe('ok');
    const dir = pyRepo();
    const out = attestRun(join(dir, 'py'), ['pytest']);
    expect(out.status).toBe(0);
    const files = receiptsOf(dir);
    expect(Object.keys(files ?? {}).sort()).toEqual([
      'py/tests/test_names.py',
      'py/tests/test_totals.py',
    ]);
    expect(
      testsIn(files, 'py/tests/test_totals.py').find(
        (t) => t.name === 'test_adds',
      ),
    ).toEqual(CORE_TOTALS[1]);
    expect(existsSync(join(dir, 'py', '.receipts'))).toBe(false);
  });

  test('from the git top level, pytest py and --rootdir py with -c write the same file with the same keys', () => {
    expect(pytestReady()).toBe('ok');
    const dir = pyRepo();
    const seen = [
      ['py'],
      ['--rootdir', 'py', '-c', 'py/pyproject.toml', 'py'],
    ].map((args) => {
      fresh(dir);
      const out = pytest(dir, args);
      const files = receiptsOf(dir);
      return {
        args,
        status: out.status,
        keys: Object.keys(files ?? {}).sort(),
        adds: testsIn(files, 'py/tests/test_totals.py').find(
          (t) => t.name === 'test_adds',
        ),
        nested: existsSync(join(dir, 'py', '.receipts')),
      };
    });
    expect(seen).toEqual(
      [['py'], ['--rootdir', 'py', '-c', 'py/pyproject.toml', 'py']].map(
        (args) => ({
          args,
          status: 0,
          keys: ['py/tests/test_names.py', 'py/tests/test_totals.py'],
          adds: CORE_TOTALS[1],
          nested: false,
        }),
      ),
    );
  });
});

describe('R:outcome: one outcome from every report pytest sent', () => {
  const OUTCOMES = 'tests/test_outcomes.py';
  const FILES = {
    'src/badcode.py': 'def check():\n    assert False, "product broke"\n',
    'tests/conftest.py': [
      'import pytest',
      'from _pytest.reports import TestReport',
      'from _pytest.runner import runtestprotocol',
      '',
      '',
      '@pytest.hookimpl(tryfirst=True)',
      'def pytest_runtest_protocol(item, nextitem):',
      '    if item.name != "test_retried":',
      '        return None',
      '    item.ihook.pytest_runtest_logstart(nodeid=item.nodeid, location=item.location)',
      '    retried = TestReport(item.nodeid, item.location, {}, "retried", None, "call")',
      '    item.ihook.pytest_runtest_logreport(report=retried)',
      '    runtestprotocol(item, nextitem=nextitem, log=True)',
      '    item.ihook.pytest_runtest_logfinish(nodeid=item.nodeid, location=item.location)',
      '    return True',
      '',
    ].join('\n'),
    [OUTCOMES]: [
      'import sys',
      'import unittest',
      'from unittest import mock',
      '',
      'import pytest',
      '',
      'import badcode',
      'from totals import add',
      '',
      '',
      '@pytest.fixture',
      'def broken_setup():',
      '    raise RuntimeError("setup broke")',
      '',
      '',
      '@pytest.fixture',
      'def broken_teardown():',
      '    yield',
      '    raise RuntimeError("teardown broke")',
      '',
      '',
      'def test_check():',
      '    assert add(1, 2) == 4',
      '',
      '',
      'class UnitChecks(unittest.TestCase):',
      '    def test_unittest_check(self):',
      '        self.assertEqual(add(1, 2), 4)',
      '',
      '',
      'def test_mock_check():',
      '    called = mock.Mock()',
      '    called(1)',
      '    called.assert_called_once_with(2)',
      '',
      '',
      'def test_group_check():',
      '    raise ExceptionGroup("g", [AssertionError("a"), AssertionError("b")])',
      '',
      '',
      'def test_did_not_raise():',
      '    with pytest.raises(ValueError):',
      '        add(1, 2)',
      '',
      '',
      'def test_did_not_warn():',
      '    with pytest.warns(UserWarning):',
      '        add(1, 2)',
      '',
      '',
      'def test_subtest_fails(subtests):',
      '    for i in range(3):',
      '        with subtests.test(i=i):',
      '            assert add(i, 0) != 1',
      '',
      '',
      'def test_raises_error():',
      '    raise ValueError("x")',
      '',
      '',
      'def test_fail():',
      '    pytest.fail("no")',
      '',
      '',
      'def test_setup_error(broken_setup):',
      '    assert add(1, 2) == 3',
      '',
      '',
      'def test_teardown_error(broken_teardown):',
      '    assert add(1, 2) == 3',
      '',
      '',
      'def test_product_assert():',
      '    badcode.check()',
      '',
      '',
      'def test_from_assertion():',
      '    try:',
      '        assert add(1, 2) == 4',
      '    except AssertionError as error:',
      '        raise ValueError("x") from error',
      '',
      '',
      'def test_group_other():',
      '    raise ExceptionGroup("g", [AssertionError("a"), ValueError("b")])',
      '',
      '',
      'def test_system_exit():',
      '    raise SystemExit(0)',
      '',
      '',
      'def test_check_and_teardown(broken_teardown):',
      '    assert add(1, 2) == 4',
      '',
      '',
      'def test_retried():',
      '    assert add(1, 2) == 3',
      '',
      '',
      '@pytest.mark.skip(reason="later")',
      'def test_skip_mark():',
      '    assert add(1, 2) == 3',
      '',
      '',
      '@pytest.mark.skipif(sys.platform != "nowhere", reason="holds")',
      'def test_skipif_holds():',
      '    assert add(1, 2) == 3',
      '',
      '',
      'def test_skip_call():',
      '    pytest.skip("not today")',
      '',
      '',
      'def test_importorskip_body():',
      '    pytest.importorskip("no_such_module_anywhere")',
      '',
      '',
      'def test_passes():',
      '    assert add(1, 2) == 3',
      '',
    ].join('\n'),
  };

  test('each way a pytest test can end gives the outcome and failure the person reads in the receipt, and the run exits 1 with its receipts written', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(FILES);
    const out = pytest(dir, [OUTCOMES]);
    expect(out.status).toBe(1);
    expect(attestSaid(out.lines)).toEqual([]);
    const seen = Object.fromEntries(
      testsIn(receiptsOf(dir), OUTCOMES).map((t) => [
        t.name,
        [t.outcome, t.failure, t.xfail],
      ]),
    );
    const failed = (failure) => ['failed', failure, false];
    expect(seen).toEqual({
      test_check: failed('check'),
      test_unittest_check: failed('check'),
      test_mock_check: failed('check'),
      test_group_check: failed('check'),
      test_did_not_raise: failed('check'),
      test_did_not_warn: failed('check'),
      test_subtest_fails: failed('check'),
      test_raises_error: failed('other'),
      test_fail: failed('other'),
      test_setup_error: failed('other'),
      test_teardown_error: failed('other'),
      test_product_assert: failed('other'),
      test_from_assertion: failed('other'),
      test_group_other: failed('other'),
      test_system_exit: failed('other'),
      test_check_and_teardown: failed('other'),
      test_retried: failed('other'),
      test_skip_mark: ['skipped', null, false],
      test_skipif_holds: ['skipped', null, false],
      test_skip_call: ['skipped', null, false],
      test_importorskip_body: ['skipped', null, false],
      test_passes: ['passed', null, false],
    });
  });

  test('a subtest gets no receipt of its own: the test that holds it is one receipt with its node id', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(FILES);
    pytest(dir, [`${OUTCOMES}::test_subtest_fails`]);
    expect(testsIn(receiptsOf(dir), OUTCOMES)).toEqual([
      {
        id: 'tests/test_outcomes.py::test_subtest_fails',
        suites: [],
        name: 'test_subtest_fails',
        outcome: 'failed',
        failure: 'check',
        xfail: false,
        assertions: 2,
      },
    ]);
  });
});

describe('R:xfail: the receipt follows the reports pytest sent, never the marker', () => {
  const XFAIL = 'tests/test_xfail.py';
  const FILE = [
    'import pytest',
    '',
    'from totals import add',
    '',
    '',
    '@pytest.mark.xfail(reason="bug")',
    'def test_xfail_fails():',
    '    assert add(1, 2) == 4',
    '',
    '',
    '@pytest.mark.xfail(reason="bug")',
    'def test_xfail_passes():',
    '    assert add(1, 2) == 3',
    '',
    '',
    '@pytest.mark.xfail(strict=True, reason="bug")',
    'def test_xfail_strict_passes():',
    '    assert add(1, 2) == 3',
    '',
    '',
    'def test_xfail_call():',
    '    pytest.xfail("later")',
    '',
    '',
    '@pytest.mark.xfail(run=False, reason="hangs")',
    'def test_xfail_not_run():',
    '    assert add(1, 2) == 4',
    '',
    '',
    '@pytest.mark.xfail(raises=ValueError, reason="bug")',
    'def test_xfail_wrong_error():',
    '    raise KeyError("k")',
    '',
    '',
    '@pytest.mark.skip(reason="later")',
    'def test_plain_skip():',
    '    assert add(1, 2) == 3',
    '',
  ].join('\n');

  test('xfail tests that fail, pass, call pytest.xfail or do not run are skipped with xfail true, strict and wrong-error ones fail with failure other, and the gate says which', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({ [XFAIL]: FILE });
    const out = pytest(dir, [XFAIL]);
    expect(out.status).toBe(1);
    expect(outcomesIn(receiptsOf(dir), XFAIL)).toEqual({
      test_xfail_fails: ['skipped', null, true, null],
      test_xfail_passes: ['skipped', null, true, null],
      test_xfail_strict_passes: ['failed', 'other', false, 1],
      test_xfail_call: ['skipped', null, true, null],
      test_xfail_not_run: ['skipped', null, true, null],
      test_xfail_wrong_error: ['failed', 'other', false, 0],
      test_plain_skip: ['skipped', null, false, null],
    });
    const refs = {
      fails: `${XFAIL} > test_xfail_fails`,
      passes: `${XFAIL} > test_xfail_passes`,
      strict: `${XFAIL} > test_xfail_strict_passes`,
      call: `${XFAIL} > test_xfail_call`,
      skip: `${XFAIL} > test_plain_skip`,
    };
    writeGateSpec(dir, refs);
    expect(attestSaid(gate(dir).lines).sort()).toEqual(
      [
        skippedXfail('totals', 'R:fails', refs.fails),
        skippedXfail('totals', 'R:passes', refs.passes),
        failedTest('totals', 'R:strict', refs.strict),
        skippedXfail('totals', 'R:call', refs.call),
        skippedTest('totals', 'R:skip', refs.skip),
      ].sort(),
    );
  });

  test('with xfail_strict = true in pytest.ini a plain xfail test that passes is failed with failure other, and the gate prints FAILED TEST', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      [XFAIL]: FILE,
      'pytest.ini': '[pytest]\npythonpath = src\nxfail_strict = true\n',
    });
    pytest(dir, [XFAIL]);
    expect(outcomesIn(receiptsOf(dir), XFAIL).test_xfail_passes).toEqual([
      'failed',
      'other',
      false,
      1,
    ]);
    const ref = `${XFAIL} > test_xfail_passes`;
    writeGateSpec(dir, { passes: ref });
    expect(attestSaid(gate(dir).lines)).toEqual([
      failedTest('totals', 'R:passes', ref),
    ]);
  });

  test('with --runxfail an xfail test whose assert fails is failed with failure check', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({ [XFAIL]: FILE });
    pytest(dir, ['--runxfail', `${XFAIL}::test_xfail_fails`]);
    expect(outcomesIn(receiptsOf(dir), XFAIL)).toEqual({
      test_xfail_fails: ['failed', 'check', false, 0],
    });
  });
});

describe('R:counting: the count of checks is the number of asserts that passed in the call phase', () => {
  const COUNTING = 'tests/test_counting.py';
  const FILES = {
    'src/plainhelp.py': 'def check(value):\n    assert value == 1\n',
    'src/reghelp.py': 'def check(value):\n    assert value == 1\n',
    'tests/conftest.py': [
      'import pytest',
      '',
      'pytest.register_assert_rewrite("reghelp")',
      '',
      '',
      '@pytest.fixture(scope="session", autouse=True)',
      'def session_check():',
      '    value = 1',
      '    assert value == 1',
      '    yield',
      '',
      '',
      '@pytest.fixture',
      'def checked():',
      '    value = 1',
      '    assert value == 1',
      '    yield value',
      '    assert value == 1',
      '',
    ].join('\n'),
    [COUNTING]: [
      'import threading',
      'import time',
      'import unittest',
      'import warnings',
      '',
      'import pytest',
      '',
      'import plainhelp',
      'import reghelp',
      'from totals import add',
      '',
      '',
      'def ok():',
      '    return True',
      '',
      '',
      'def test_loop():',
      '    for x in [1, 2, 3]:',
      '        assert x > 0',
      '',
      '',
      'def test_approx():',
      '    assert pytest.approx(0.3) == 0.1 + 0.2',
      '',
      '',
      'def test_fixture_only(checked):',
      '    add(checked, 1)',
      '',
      '',
      'def test_helper_plain():',
      '    plainhelp.check(1)',
      '',
      '',
      'def test_helper_registered():',
      '    reghelp.check(1)',
      '',
      '',
      'class UnitOnly(unittest.TestCase):',
      '    def test_unittest_only(self):',
      '        self.assertEqual(add(1, 2), 3)',
      '',
      '',
      'def test_raises_only():',
      '    with pytest.raises(TypeError):',
      '        add(1, None)',
      '',
      '',
      'def test_warns_only():',
      '    with pytest.warns(UserWarning):',
      '        warnings.warn("careful", UserWarning)',
      '',
      '',
      'def test_constants():',
      '    assert True',
      '    assert 1 == 1',
      '',
      '',
      'def test_named():',
      '    total = add(1, 2)',
      '    assert total == 3',
      '    assert ok()',
      '',
      '',
      'def test_subtests(subtests):',
      '    for i in [1, 2]:',
      '        with subtests.test(i=i):',
      '            assert add(i, 0) == i',
      '',
      '',
      'def test_tuple_and_or():',
      '    total = add(1, 2)',
      '    assert (total, "message")',
      '    assert total == 3 or True',
      '',
      '',
      'def test_thread_a():',
      '    def later():',
      '        time.sleep(0.5)',
      '        x = 1',
      '        assert x > 0',
      '',
      '    threading.Thread(target=later).start()',
      '',
      '',
      'def test_thread_b():',
      '    time.sleep(1.5)',
      '',
      '',
      'class TestSetup:',
      '    def setup_method(self, method):',
      '        value = 1',
      '        assert value == 1',
      '',
      '    def teardown_method(self, method):',
      '        value = 1',
      '        assert value == 1',
      '',
      '    def test_body(self):',
      '        assert add(1, 1) == 2',
      '',
      '',
      'def test_third_fails():',
      '    total = add(1, 2)',
      '    assert total == 3',
      '    assert total > 0',
      '    assert total == 4',
      '',
      '',
      'def test_swallowed():',
      '    total = add(1, 2)',
      '    assert total == 3',
      '    try:',
      '        assert total == 4',
      '    except AssertionError:',
      '        pass',
      '',
    ].join('\n'),
  };

  test('each assert that passes in the test body counts once per pass; fixtures, setup and teardown, other threads, modules pytest did not rewrite, unittest asserts, pytest.raises, pytest.warns and constant asserts count nothing', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(FILES);
    const out = pytest(dir, [COUNTING]);
    expect(out.status).toBe(1);
    const seen = Object.fromEntries(
      testsIn(receiptsOf(dir), COUNTING).map((t) => [
        t.name,
        [t.outcome, t.assertions],
      ]),
    );
    expect(seen).toEqual({
      test_loop: ['passed', 3],
      test_approx: ['passed', 1],
      test_fixture_only: ['passed', 0],
      test_helper_plain: ['passed', 0],
      test_helper_registered: ['passed', 1],
      test_unittest_only: ['passed', 0],
      test_raises_only: ['passed', 0],
      test_warns_only: ['passed', 0],
      test_constants: ['passed', 0],
      test_named: ['passed', 2],
      test_subtests: ['passed', 2],
      test_tuple_and_or: ['passed', 0],
      test_thread_a: ['passed', 0],
      test_thread_b: ['passed', 0],
      test_body: ['passed', 1],
      test_third_fails: ['failed', 2],
      test_swallowed: ['passed', 1],
    });
  });

  test('a test whose only asserts are a tuple and an or with a true constant counts 0 and prints UNVERIFIED at the gate', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(FILES);
    pytest(dir, [`${COUNTING}::test_tuple_and_or`]);
    const ref = `${COUNTING} > test_tuple_and_or`;
    writeGateSpec(dir, { tuple: ref });
    expect(attestSaid(gate(dir).lines)).toEqual([
      unverified('totals', 'R:tuple', ref),
    ]);
  });

  test('after plain pytest has run and cached its rewritten modules, attest run still counts test_adds 2 and writes no __pycache__ into the project', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const plain = spawnSync(PYTHON, ['-m', 'pytest', '-q', TOTALS], {
      cwd: dir,
      encoding: 'utf8',
      env: pyEnv(),
    });
    expect(plain.status).toBe(0);
    const cached = readFileSync(
      join(dir, 'tests', '__pycache__', ...listOne(dir, 'tests/__pycache__')),
    );
    const out = pytest(dir, [TOTALS]);
    expect(out.status).toBe(0);
    expect(
      testsIn(receiptsOf(dir), TOTALS).find((t) => t.name === 'test_adds')
        ?.assertions,
    ).toBe(2);
    expect(
      readFileSync(
        join(dir, 'tests', '__pycache__', ...listOne(dir, 'tests/__pycache__')),
      ).equals(cached),
    ).toBe(true);
  });

  test('with --keep-duplicates, a test whose two call phases pass 2 and 1 asserts counts 1', () => {
    expect(pytestReady()).toBe('ok');
    const marks = join(tmpdir(), `attest-dup2-${process.pid}-${Date.now()}`);
    mkdirSync(marks);
    const dir = repo({
      'tests/test_dup.py': [
        'import os',
        'from pathlib import Path',
        '',
        '',
        'def test_varies():',
        '    mark = Path(os.environ["DUP_MARKS"]) / "varies"',
        '    first = not mark.exists()',
        '    mark.write_text("seen")',
        '    total = 3',
        '    assert total == 3',
        '    if first:',
        '        assert total > 0',
        '',
      ].join('\n'),
    });
    try {
      pytest(
        dir,
        ['--keep-duplicates', 'tests/test_dup.py', 'tests/test_dup.py'],
        { env: { DUP_MARKS: marks } },
      );
      expect(testsIn(receiptsOf(dir), 'tests/test_dup.py')).toEqual([
        pass('tests/test_dup.py::test_varies', [], 'test_varies', 1),
      ]);
    } finally {
      rmSync(marks, { recursive: true, force: true });
    }
  });
});

const listOne = (dir, folder) => {
  const names = require('fs').readdirSync(join(dir, folder));
  return names.filter((n) => n.startsWith('test_totals'));
};

describe('R:counting-off: pytest that does not rewrite asserts', () => {
  test('with assertion rewriting off in PYTEST_ADDOPTS, -p no:assertion or addopts, every receipt has no count, the could not count line prints, and the exit code is pytest’s', () => {
    expect(pytestReady()).toBe('ok');
    const seen = [
      [{}, { PYTEST_ADDOPTS: '--assert=plain' }],
      [{}, { PYTEST_ADDOPTS: '-p no:assertion' }],
      [
        {
          'pytest.ini':
            '[pytest]\npythonpath = src\naddopts = --assert=plain\n',
        },
        {},
      ],
    ].map(([files, env]) => {
      const dir = repo(files);
      const out = pytest(dir, [], { env });
      return {
        status: out.status,
        said: attestSaid(out.lines),
        counts: [
          ...testsIn(receiptsOf(dir), TOTALS),
          ...testsIn(receiptsOf(dir), NAMES),
        ].map((t) => t.assertions),
      };
    });
    expect(seen).toEqual(
      [1, 2, 3].map(() => ({
        status: 0,
        said: [COUNTING_OFF],
        counts: Array(13).fill(null),
      })),
    );
  });

  test('a test with no count prints UNVERIFIED at the gate until a case is caught', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    pytest(dir, [], { env: { PYTEST_ADDOPTS: '--assert=plain' } });
    writeGateSpec(dir, { adds: ADDS_REF });
    expect(attestSaid(gate(dir).lines)).toEqual([
      unverified('totals', 'R:adds', ADDS_REF),
    ]);
  });

  test('Python run with optimization still counts: test_adds has 2, a failed assert is failure check, and no could not count line prints', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/test_fails.py':
        'from totals import add\n\n\ndef test_wrong():\n    assert add(1, 2) == 4\n',
    });
    const seen = ['1', '2', '0', ''].map((level) => {
      fresh(dir);
      const out = pytest(dir, [], { env: { PYTHONOPTIMIZE: level } });
      return {
        level,
        status: out.status,
        said: attestSaid(out.lines),
        adds: testsIn(receiptsOf(dir), TOTALS).find(
          (t) => t.name === 'test_adds',
        )?.assertions,
        wrong: testsIn(receiptsOf(dir), 'tests/test_fails.py').map((t) => [
          t.outcome,
          t.failure,
        ]),
      };
    });
    expect(seen).toEqual(
      ['1', '2', '0', ''].map((level) => ({
        level,
        status: 1,
        said: [],
        adds: 2,
        wrong: [['failed', 'check']],
      })),
    );
  });
});

describe('R:names and R:count-proof at the gate: pytest refs', () => {
  let dir;
  beforeAll(() => {
    dir = repo({
      'tests/test_halves.py': [
        'import pytest',
        '',
        '',
        '@pytest.mark.parametrize("n", [1, 2])',
        'def test_halves(n):',
        '    if n == 1:',
        '        assert n * 2 == 2',
        '',
      ].join('\n'),
    });
    expect(pytest(dir).status).toBe(0);
  });

  test('refs by file, every class from the outermost in and the test as pytest prints it find the test; a test part without brackets finds every parameter set', () => {
    const refs = {
      adds: ADDS_REF,
      deep: `${TOTALS} > TestTotals > TestInner > test_deep`,
      one: `${TOTALS} > test_doubles[1]`,
      both: `${TOTALS} > test_doubles`,
      free: `${TOTALS} > test_free`,
      arrow: `${NAMES} > test_name[g > h]`,
      colons: `${NAMES} > test_name[a::b]`,
      escaped: `${NAMES} > test_name[\\xe9]`,
    };
    writeGateSpec(dir, refs);
    const out = gate(dir, '--merge');
    expect({ status: out.status, said: attestSaid(out.lines) }).toEqual({
      status: 0,
      said: [],
    });
  });

  test('a ref that leaves out a class, a nested class without its outer class, the file without its folder, the node id form and a letter pytest prints escaped each print MISSING TEST', () => {
    const refs = {
      noClass: `${TOTALS} > test_adds`,
      noOuter: `${TOTALS} > TestInner > test_deep`,
      noFolder: 'test_totals.py > TestTotals > test_adds',
      nodeId: 'tests/test_totals.py::TestTotals::test_adds',
      letter: `${NAMES} > test_name[é]`,
    };
    writeGateSpec(dir, refs);
    expect(attestSaid(gate(dir).lines).sort()).toEqual(
      Object.entries(refs)
        .map(([id, ref]) => missingTest('totals', `R:${id}`, ref))
        .sort(),
    );
  });

  test('parameter ids holding a newline, brackets and a backslash give receipts named as pytest prints the node id; refs typed that way are found, refs typed unescaped print MISSING TEST', () => {
    expect(pytestReady()).toBe('ok');
    const HOSTILE = 'tests/test_hostile.py';
    const at = repo({
      [HOSTILE]: [
        'import pytest',
        '',
        '',
        '@pytest.mark.parametrize("v", ["x\\ny", "a[b]", "C:\\\\tmp"])',
        'def test_hostile(v):',
        '    assert v',
        '',
      ].join('\n'),
    });
    // The node ids as plain pytest prints them, the oracle for the receipt names.
    const printed = spawnSync(
      PYTHON,
      [
        '-m',
        'pytest',
        '-p',
        'no:cacheprovider',
        '--collect-only',
        '-q',
        HOSTILE,
      ],
      {
        cwd: at,
        encoding: 'utf8',
        env: pyEnv({ PYTHONDONTWRITEBYTECODE: '1' }),
      },
    )
      .stdout.split('\n')
      .filter((l) => l.startsWith(`${HOSTILE}::`));
    expect(pytest(at).status).toBe(0);
    const names = [
      'test_hostile[C:\\\\tmp]',
      'test_hostile[a[b]]',
      'test_hostile[x\\ny]',
    ];
    expect({
      printed: printed.sort(),
      receipts: testsIn(receiptsOf(at), HOSTILE).map((t) => [t.id, t.name]),
    }).toEqual({
      printed: names.map((n) => `${HOSTILE}::${n}`),
      receipts: names.map((n) => [`${HOSTILE}::${n}`, n]),
    });
    writeGateSpec(at, {
      newline: `${HOSTILE} > test_hostile[x\\ny]`,
      brackets: `${HOSTILE} > test_hostile[a[b]]`,
      backslash: `${HOSTILE} > test_hostile[C:\\\\tmp]`,
    });
    const found = gate(at, '--merge');
    const unescaped = {
      newline: `${HOSTILE} > test_hostile[x\ny]`,
      backslash: `${HOSTILE} > test_hostile[C:\\tmp]`,
    };
    writeGateSpec(at, unescaped);
    const missing = gate(at);
    expect({
      found: [found.status, found.stdout],
      missing: [missing.status, missing.stdout],
    }).toEqual({
      found: [0, 'totals: 3 cases covered, 0 waived\n'],
      missing: [
        1,
        Object.entries(unescaped)
          .map(([id, ref]) => `${missingTest('totals', `R:${id}`, ref)}\n`)
          .join(''),
      ],
    });
  });

  test('a passing test with checks needs no sabotage case, while one with 0 checks, or a function one of whose parameter sets has 0, prints UNVERIFIED: a note without --merge, a gate failure with it', () => {
    const refs = {
      adds: ADDS_REF,
      raises: `${TOTALS} > TestTotals > test_raises`,
      halves: 'tests/test_halves.py > test_halves',
      halfOne: 'tests/test_halves.py > test_halves[1]',
      halfTwo: 'tests/test_halves.py > test_halves[2]',
    };
    writeGateSpec(dir, refs);
    const plain = gate(dir);
    const merge = gate(dir, '--merge');
    const lines = ['raises', 'halves', 'halfTwo']
      .map((id) => unverified('totals', `R:${id}`, refs[id]))
      .sort();
    expect({
      status: plain.status,
      said: attestSaid(plain.lines).sort(),
      mergeStatus: merge.status,
      mergeSaid: attestSaid(merge.lines).sort(),
    }).toEqual({ status: 0, said: lines, mergeStatus: 1, mergeSaid: lines });
  });

  test('attest report shows a passing pytest test that is UNVERIFIED as not proven, with the UNVERIFIED line', () => {
    const ref = `${TOTALS} > TestTotals > test_raises`;
    writeGateSpec(dir, { raises: ref }, { status: 'building' });
    const json = attest(dir, ['report', 'spec/features/totals.json', '--json']);
    const [shown] = JSON.parse(json.stdout).cases;
    const line = unverified('totals', 'R:raises', ref);
    expect({
      id: shown.id,
      proven: shown.tests.map((t) => t.ok),
      lineInReport: [
        ...shown.problems,
        ...shown.tests.map((t) => t.status),
      ].includes(line),
    }).toEqual({ id: 'R:raises', proven: [false], lineInReport: true });
  });

  test('a parametrize whose ids change from run to run: the second whole run replaces the first, a ref to one of its ids prints MISSING TEST, and the ref without brackets is found', () => {
    expect(pytestReady()).toBe('ok');
    const at = repo({
      'tests/test_random.py': [
        'import uuid',
        '',
        'import pytest',
        '',
        '',
        '@pytest.mark.parametrize("v", [1, 2], ids=lambda v: str(uuid.uuid4()))',
        'def test_random(v):',
        '    assert v > 0',
        '',
      ].join('\n'),
    });
    expect(pytest(at).status).toBe(0);
    const first = testsIn(receiptsOf(at), 'tests/test_random.py');
    expect(pytest(at).status).toBe(0);
    const second = testsIn(receiptsOf(at), 'tests/test_random.py');
    expect({
      firstCount: first.length,
      secondCount: second.length,
      shared: second.filter((t) => first.some((f) => f.name === t.name)),
    }).toEqual({ firstCount: 2, secondCount: 2, shared: [] });
    const refs = {
      old: `tests/test_random.py > ${first[0].name}`,
      all: 'tests/test_random.py > test_random',
    };
    writeGateSpec(at, refs);
    expect(attestSaid(gate(at).lines)).toEqual([
      missingTest('totals', 'R:old', refs.old),
    ]);
  });
});

describe('R:not-run-hint and R:stamped: refs with no receipt on the current code', () => {
  test('in a repository with no receipts file at all a pytest ref prints NOT RUN with the attest run -- pytest hint, never NO RECEIPTS', () => {
    const dir = repo();
    writeGateSpec(dir, { adds: ADDS_REF });
    const out = gate(dir);
    expect({ status: out.status, said: attestSaid(out.lines) }).toEqual({
      status: 1,
      said: [notRun('totals', 'R:adds', ADDS_REF)],
    });
  });

  test('editing the test file or the code after a run prints NOT RUN for the tests of that run until attest run runs again', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const refs = { adds: ADDS_REF, name: `${NAMES} > test_name[c/d]` };
    writeGateSpec(dir, refs);
    const original = {
      [TOTALS]: readFileSync(join(dir, TOTALS), 'utf8'),
      [SOURCE]: readFileSync(join(dir, SOURCE), 'utf8'),
    };
    const seen = [TOTALS, SOURCE].map((file) => {
      put(dir, { [file]: `${original[file]}\n# edited\n` });
      const stale = gate(dir);
      const rerun = pytest(dir);
      const after = gate(dir);
      put(dir, { [file]: original[file] });
      pytest(dir);
      return {
        file,
        staleStatus: stale.status,
        stale: attestSaid(stale.lines).sort(),
        rerun: rerun.status,
        after: attestSaid(after.lines),
      };
    });
    expect(seen).toEqual([
      {
        file: TOTALS,
        staleStatus: 1,
        stale: [
          notRun('totals', 'R:adds', ADDS_REF),
          notRun('totals', 'R:name', refs.name),
        ].sort(),
        rerun: 0,
        after: [],
      },
      {
        file: SOURCE,
        staleStatus: 1,
        stale: [
          notRun('totals', 'R:adds', ADDS_REF),
          notRun('totals', 'R:name', refs.name),
        ].sort(),
        rerun: 0,
        after: [],
      },
    ]);
  });

  // pytest imports every test module before any test runs, so one test module can change the code
  // the tests of another file see. Plain pytest is the oracle that the edit really breaks test_adds.
  const BREAKS_ADD = '\nimport totals\n\ntotals.add = lambda a, b: 0\n';

  test('editing another test module, one that replaces shared code when pytest imports it, prints NOT RUN for the tests of every test file until attest run runs again', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    writeGateSpec(dir, { adds: ADDS_REF });
    const before = gate(dir, '--merge');
    put(dir, {
      [NAMES]: `${readFileSync(join(dir, NAMES), 'utf8')}${BREAKS_ADD}`,
    });
    const plain = plainPytest(dir, ['-q']);
    const stale = gate(dir, '--merge');
    const rerun = pytest(dir, ['-q']);
    const after = gate(dir, '--merge');
    expect({
      before: { status: before.status, said: attestSaid(before.lines) },
      plain,
      stale: { status: stale.status, said: attestSaid(stale.lines) },
      rerun: rerun.status,
      after: { status: after.status, said: attestSaid(after.lines) },
    }).toEqual({
      before: { status: 0, said: [] },
      plain: 1,
      stale: { status: 1, said: [notRun('totals', 'R:adds', ADDS_REF)] },
      rerun: 1,
      after: { status: 1, said: [failedTest('totals', 'R:adds', ADDS_REF)] },
    });
  });

  test('after a whole run, editing another test module and running only that file leaves the receipts of the other files NOT RUN, never proven', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    writeGateSpec(dir, { adds: ADDS_REF });
    put(dir, {
      [NAMES]: `${readFileSync(join(dir, NAMES), 'utf8')}${BREAKS_ADD}`,
    });
    const partial = pytest(dir, ['-q', NAMES]);
    const out = gate(dir, '--merge');
    expect({
      partial: partial.status,
      status: out.status,
      said: attestSaid(out.lines),
    }).toEqual({
      partial: 0,
      status: 1,
      said: [notRun('totals', 'R:adds', ADDS_REF)],
    });
  });
});

describe('R:partial-merge and X:partial-run: a run replaces the receipts of the tests it ran', () => {
  const JEST_REF = 'price.test.js > kept';
  const SWIFT_REF = 'swift/Tests/CoreTests/TotalsTests.swift > Totals > adds()';
  const jestReceipt = (dir) => {
    write(
      dir,
      join('.receipts', 'events', 'jest.jsonl'),
      `${JSON.stringify({
        file: 'price.test.js',
        names: ['kept'],
        sha1: require('./support/swift').sha1Of(dir, 'price.test.js'),
        status: 'passed',
        failing: false,
        assertions: 1,
        layers: [],
      })}\n`,
    );
    return attest(dir, ['collect']).status;
  };

  test('after a whole run, a node id run on the same code rewrites only test_adds, and the other pytest, Swift and Jest receipts stay proven', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(
      { 'price.test.js': "test('kept', () => expect(1).toBe(1));\n" },
      { '.': 'core', swift: '../swift/core' },
    );
    const fake = fakeSwift({ stream: toText(stream('full')) });
    try {
      expect(jestReceipt(dir)).toBe(0);
      expect(
        attestRun(join(dir, 'swift'), ['swift', 'test'], { env: fake.env })
          .status,
      ).toBe(0);
      expect(pytest(dir).status).toBe(0);
      const before = receiptsOf(dir);
      expect(
        pytest(dir, ['tests/test_totals.py::TestTotals::test_adds']).status,
      ).toBe(0);
      const after = receiptsOf(dir);
      const { [TOTALS]: totalsAfter, ...othersAfter } = after;
      const { [TOTALS]: totalsBefore, ...othersBefore } = before;
      expect(othersAfter).toEqual(othersBefore);
      expect(testsIn(after, TOTALS)).toEqual(CORE_TOTALS);
      expect(totalsAfter).not.toEqual(totalsBefore);
      const refs = {
        adds: ADDS_REF,
        free: `${TOTALS} > test_free`,
        name: `${NAMES} > test_name[c/d]`,
        jest: JEST_REF,
        swift: SWIFT_REF,
      };
      writeGateSpec(dir, refs);
      expect(attestSaid(gate(dir).lines)).toEqual([
        unverified('totals', 'R:swift', SWIFT_REF),
      ]);
      put(dir, {
        [SOURCE]: `${readFileSync(join(dir, SOURCE), 'utf8')}\n# edited\n`,
      });
      expect(attestSaid(gate(dir).lines).sort()).toEqual(
        [
          notRun('totals', 'R:adds', refs.adds),
          notRun('totals', 'R:free', refs.free),
          notRun('totals', 'R:name', refs.name),
          `NOT RUN totals R:jest ${JEST_REF}: run npm test`,
          `NOT RUN totals R:swift ${SWIFT_REF}: run attest run -- swift test`,
        ].sort(),
      );
    } finally {
      fake.cleanup();
    }
  });

  test('after a whole run, a renamed test, a deleted test and a deleted test file leave no receipt behind once a whole run runs again', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/test_gone.py':
        'def test_gone():\n    total = 1\n    assert total == 1\n',
    });
    expect(pytest(dir).status).toBe(0);
    const source = readFileSync(join(dir, TOTALS), 'utf8');
    put(dir, {
      [TOTALS]: source
        .replace('def test_free(', 'def test_freed(')
        .replace(
          /\ndef test_labels\(\):\n {4}assert label\(3\) == "total 3"\n/,
          '\n',
        ),
      'tests/test_gone.py': null,
    });
    expect(pytest(dir).status).toBe(0);
    const files = receiptsOf(dir);
    expect({
      keys: Object.keys(files).sort(),
      names: testsIn(files, TOTALS).map((t) => t.name),
    }).toEqual({
      keys: [NAMES, TOTALS],
      names: [
        'test_deep',
        'test_adds',
        'test_raises',
        'test_doubles[1]',
        'test_doubles[2]',
        'test_freed',
        'test_later',
      ],
    });
    const refs = {
      free: `${TOTALS} > test_free`,
      labels: `${TOTALS} > test_labels`,
    };
    writeGateSpec(dir, refs);
    expect(attestSaid(gate(dir).lines).sort()).toEqual(
      [
        missingTest('totals', 'R:free', refs.free),
        missingTest('totals', 'R:labels', refs.labels),
      ].sort(),
    );
  });

  // After a whole run test_free is renamed: a whole run then drops its receipt (MISSING TEST), a partial run
  // keeps it on the changed file (NOT RUN). Each row narrows the run in another way.
  const NARROWED = [
    ['-k', 'not test_names'],
    ['-knot test_names'],
    ['-k', 'not nosuchtest'],
    ['-m', 'not slow'],
    ['-m', 'not nosuchmark'],
    ['--deselect', 'tests/test_names.py::test_name[c/d]'],
    ['--deselect=tests/test_names.py::test_name[c/d]'],
    ['--ignore', 'tests/test_names.py'],
    ['--ignore-glob', '*names*'],
    ['--lf'],
    ['--last-failed'],
    ['--sw'],
    ['--stepwise'],
    ['--sw-skip'],
    ['--stepwise-skip'],
    ['-x'],
    ['--exitfirst'],
    ['-xq'],
    ['--maxfail', '1'],
    ['--maxfail=1'],
    ['--pyargs', 'tests'],
    ['tests'],
    ['tests/test_totals.py'],
    ['tests/test_totals.py::test_freed'],
  ];
  const MARKS = {
    'pytest.ini': '[pytest]\npythonpath = src\nmarkers =\n    slow: slow\n',
    'tests/test_marks.py':
      'import pytest\n\n\n@pytest.mark.slow\ndef test_slow():\n    total = 1\n    assert total == 1\n',
  };
  const renamedThenRun = (files, args, env = {}) => {
    const dir = repo({ ...MARKS, ...files });
    expect(pytest(dir, [], { env }).status).toBe(0);
    put(dir, {
      [TOTALS]: readFileSync(join(dir, TOTALS), 'utf8').replace(
        'def test_free(',
        'def test_freed(',
      ),
    });
    const out = pytest(dir, args, { env });
    const ref = `${TOTALS} > test_free`;
    writeGateSpec(dir, { free: ref });
    return { status: out.status, said: attestSaid(gate(dir).lines) };
  };

  test('a run with no narrowing is whole: the renamed test leaves no receipt and its ref prints MISSING TEST', () => {
    expect(pytestReady()).toBe('ok');
    expect(renamedThenRun({}, [])).toEqual({
      status: 0,
      said: [missingTest('totals', 'R:free', `${TOTALS} > test_free`)],
    });
  });

  test('pytest -k, -m, --deselect, --ignore, --lf, --sw, -x, --maxfail, --pyargs, a path or a node id in any spelling make the run partial: the renamed test keeps its receipt and prints NOT RUN', () => {
    expect(pytestReady()).toBe('ok');
    const seen = NARROWED.map((args) => ({
      args,
      ...renamedThenRun({}, args),
    }));
    expect(seen).toEqual(
      NARROWED.map((args) => ({
        args,
        status: 0,
        said: [notRun('totals', 'R:free', `${TOTALS} > test_free`)],
      })),
    );
  });

  test('narrowing that reaches pytest through PYTEST_ADDOPTS, addopts of pytest.ini or -o addopts makes the run partial too', () => {
    expect(pytestReady()).toBe('ok');
    const seen = [
      [{}, [], { PYTEST_ADDOPTS: '-k "not test_names"' }],
      [{}, [], { PYTEST_ADDOPTS: '-x' }],
      [
        {
          'pytest.ini':
            '[pytest]\npythonpath = src\nmarkers =\n    slow: slow\naddopts = -m "not slow"\n',
        },
        [],
        {},
      ],
      [{}, ['-o', 'addopts=--maxfail=1'], {}],
    ].map(([files, args, env]) => renamedThenRun(files, args, env));
    expect(seen).toEqual(
      [1, 2, 3, 4].map(() => ({
        status: 0,
        said: [notRun('totals', 'R:free', `${TOTALS} > test_free`)],
      })),
    );
  });

  test('with addopts = -m "not slow" in pytest.ini, an earlier whole run’s receipt of test_slow is kept and the gate prints no MISSING TEST for it', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(MARKS);
    expect(pytest(dir).status).toBe(0);
    put(dir, {
      'pytest.ini':
        '[pytest]\npythonpath = src\nmarkers =\n    slow: slow\naddopts = -m "not slow"\n',
    });
    expect(pytest(dir).status).toBe(0);
    expect(testsIn(receiptsOf(dir), 'tests/test_marks.py')).toEqual([
      pass('tests/test_marks.py::test_slow', [], 'test_slow', 1),
    ]);
    const ref = 'tests/test_marks.py > test_slow';
    writeGateSpec(dir, { slow: ref });
    expect(attestSaid(gate(dir).lines)).toEqual([
      notRun('totals', 'R:slow', ref),
    ]);
  });

  test('a conftest.py that takes test_b out of the list, telling pytest or not, makes the run partial and test_b keeps its receipt', () => {
    expect(pytestReady()).toBe('ok');
    const AB = {
      'tests/test_ab.py':
        'def test_a():\n    total = 1\n    assert total == 1\n\n\ndef test_b():\n    total = 2\n    assert total == 2\n',
    };
    const hook = (tell) =>
      [
        'def pytest_collection_modifyitems(config, items):',
        '    out = [i for i in items if i.name == "test_b"]',
        '    items[:] = [i for i in items if i.name != "test_b"]',
        ...(tell ? ['    config.hook.pytest_deselected(items=out)'] : []),
        '',
      ].join('\n');
    const seen = [true, false].map((tell) => {
      const dir = repo(AB);
      expect(pytest(dir).status).toBe(0);
      put(dir, { 'tests/conftest.py': hook(tell) });
      const out = pytest(dir);
      return {
        tell,
        status: out.status,
        ab: testsIn(receiptsOf(dir), 'tests/test_ab.py').map((t) => t.name),
      };
    });
    expect(seen).toEqual([
      { tell: true, status: 0, ab: ['test_a', 'test_b'] },
      { tell: false, status: 0, ab: ['test_a', 'test_b'] },
    ]);
  });

  test('collect_ignore in a conftest.py leaves the receipts of the ignored file as they were', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const before = receiptsOf(dir)[NAMES];
    put(dir, { 'tests/conftest.py': 'collect_ignore = ["test_names.py"]\n' });
    expect(pytest(dir).status).toBe(0);
    expect(receiptsOf(dir)[NAMES]).toEqual(before);
  });

  test('a test is the same test across runs by file, classes and name, never its line: after a line is added above test_adds, a node id run leaves exactly one test_adds receipt', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    put(dir, {
      [TOTALS]: readFileSync(join(dir, TOTALS), 'utf8').replace(
        'class TestTotals:\n',
        'class TestTotals:\n    """Totals."""\n\n',
      ),
    });
    expect(
      pytest(dir, ['tests/test_totals.py::TestTotals::test_adds']).status,
    ).toBe(0);
    expect(
      testsIn(receiptsOf(dir), TOTALS).filter((t) => t.name === 'test_adds'),
    ).toEqual([CORE_TOTALS[1]]);
    writeGateSpec(dir, { adds: ADDS_REF });
    expect(attestSaid(gate(dir).lines)).toEqual([]);
  });

  test('pytest -x with a failing first test writes the receipts of the tests that ran and keeps the others as a partial run', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const names = receiptsOf(dir)[NAMES];
    put(dir, {
      [TOTALS]: readFileSync(join(dir, TOTALS), 'utf8').replace(
        'assert add(1, 2) == 3',
        'assert add(1, 2) == 30',
      ),
    });
    const out = pytest(dir, ['-x', TOTALS, NAMES]);
    expect(out.status).toBe(1);
    const files = receiptsOf(dir);
    expect({
      adds: testsIn(files, TOTALS).find((t) => t.name === 'test_adds'),
      kept: testsIn(files, TOTALS).length,
      names: files[NAMES].tests,
    }).toEqual({
      adds: {
        ...CORE_TOTALS[1],
        outcome: 'failed',
        failure: 'check',
        assertions: 0,
      },
      kept: 8,
      names: names.tests,
    });
  });
});

describe('R:nothing-ran: a run where no pytest test ran or was skipped', () => {
  test('pytest -k that matches nothing and --deselect of every test print the no pytest test ran line, exit 5, receipts as they were', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    const before = receiptsBytes(dir);
    const seen = [
      ['-k', 'nosuchtest'],
      ['--deselect', TOTALS, '--deselect', NAMES],
    ].map((args) => {
      const out = pytest(dir, args);
      return {
        args,
        status: out.status,
        said: attestSaid(out.lines),
        kept: receiptsBytes(dir).equals(before),
      };
    });
    expect(seen).toEqual(
      [
        ['-k', 'nosuchtest'],
        ['--deselect', TOTALS, '--deselect', NAMES],
      ].map((args) => ({ args, status: 5, said: [NOTHING_RAN], kept: true })),
    );
  });

  test('a run whose every test is skipped writes skipped receipts and exits 0', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const out = pytest(dir, [`${TOTALS}::test_later`]);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      tests: testsIn(receiptsOf(dir), TOTALS),
    }).toEqual({ status: 0, said: [], tests: [CORE_TOTALS[7]] });
  });

  test('a repository whose only tests are doctests shows them passing, prints the no pytest test ran line and exits 1', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'src/doubler.py':
        'def double(a):\n    """\n    >>> double(2)\n    4\n    """\n    return a * 2\n',
      'README.txt': '>>> 1 + 1\n2\n',
    });
    put(dir, { [TOTALS]: null, [NAMES]: null });
    const out = pytest(dir, [
      '--doctest-modules',
      '--doctest-glob=*.txt',
      '-rA',
    ]);
    expect({
      status: out.status,
      plain: plainPytest(dir, ['--doctest-modules', '--doctest-glob=*.txt']),
      shown: [
        'PASSED src/doubler.py::doubler.double',
        'PASSED README.txt::README.txt',
      ].map((l) => out.lines.includes(l)),
      said: attestSaid(out.lines),
      receipts: receiptsBytes(dir),
    }).toEqual({
      status: 1,
      plain: 0,
      shown: [true, true],
      said: [NOTHING_RAN],
      receipts: null,
    });
  });

  test('after every test file was deleted the run prints the no pytest test ran line, exit 5, the old receipts stay, and their refs are not proven', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    expect(pytest(dir).status).toBe(0);
    put(dir, { [TOTALS]: null, [NAMES]: null });
    const before = receiptsBytes(dir);
    const out = pytest(dir);
    writeGateSpec(dir, { adds: ADDS_REF });
    const said = gate(dir, '--merge');
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      gate: said.status,
      gateSaid: said.lines,
    }).toEqual({
      status: 5,
      said: [NOTHING_RAN],
      kept: true,
      gate: 1,
      gateSaid: [missingTest('totals', 'R:adds', ADDS_REF)],
    });
  });
});

describe('R:file-skipped: a test file pytest skips as a whole', () => {
  const GPU = 'tests/test_gpu.py';
  const KERNEL_REF = `${GPU} > test_kernel`;

  test('a file that importorskips a missing module: the other files get receipts, exit 0, and the gate prints the whole file skipped line, never NOT RUN or MISSING TEST, until the module is there', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      [GPU]:
        'import pytest\n\ncupy = pytest.importorskip("cupy")\n\n\ndef test_kernel():\n    assert cupy.ready()\n',
    });
    const out = pytest(dir);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      totals: testsIn(receiptsOf(dir), TOTALS),
    }).toEqual({ status: 0, said: [], totals: CORE_TOTALS });
    writeGateSpec(dir, { kernel: KERNEL_REF });
    expect(attestSaid(gate(dir).lines)).toEqual([
      skippedFile('totals', 'R:kernel', KERNEL_REF),
    ]);
    put(dir, { 'src/cupy.py': 'def ready():\n    return True\n' });
    expect(pytest(dir).status).toBe(0);
    expect(attestSaid(gate(dir).lines)).toEqual([]);
  });

  test('a file that calls pytest.skip with allow_module_level gives the same line', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      [GPU]:
        'import pytest\n\npytest.skip("no gpu", allow_module_level=True)\n\n\ndef test_kernel():\n    total = 1\n    assert total == 1\n',
    });
    expect(pytest(dir).status).toBe(0);
    writeGateSpec(dir, { kernel: KERNEL_REF });
    expect(attestSaid(gate(dir).lines)).toEqual([
      skippedFile('totals', 'R:kernel', KERNEL_REF),
    ]);
  });

  test('when every collected file is skipped as a whole the run prints the no pytest test ran line, exits with pytest’s code, and writes only the skipped stamp of that file', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      [GPU]:
        'import pytest\n\ncupy = pytest.importorskip("cupy")\n\n\ndef test_kernel():\n    assert cupy.ready()\n',
    });
    const out = pytest(dir, [GPU]);
    const files = receiptsOf(dir);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      keys: Object.keys(files ?? {}),
      gpu: files?.[GPU] && {
        tests: files[GPU].tests,
        skipped: files[GPU].skipped,
      },
    }).toEqual({
      status: plainPytest(dir, [GPU]) || 1,
      said: [NOTHING_RAN],
      keys: [GPU],
      gpu: { tests: [], skipped: true },
    });
  });

  test('a file that passed before and now skips as a whole, run alone, prints the no pytest test ran line, its skipped stamp replaces the passing receipt, and the gate prints the whole file skipped line', () => {
    expect(pytestReady()).toBe('ok');
    const DB = 'tests/test_db.py';
    const DB_REF = `${DB} > test_connects`;
    const dir = repo({
      'src/db_driver.py': 'def ready():\n    return True\n',
      [DB]: 'import pytest\n\ndb_driver = pytest.importorskip("db_driver")\n\n\ndef test_connects():\n    assert db_driver.ready()\n',
    });
    expect(pytest(dir).status).toBe(0);
    writeGateSpec(dir, { db: DB_REF });
    const before = {
      db: testsIn(receiptsOf(dir), DB),
      gate: attestSaid(gate(dir).lines),
    };
    put(dir, { 'src/db_driver.py': null });
    const out = pytest(dir, [DB]);
    const files = receiptsOf(dir);
    expect({
      before,
      status: out.status,
      said: attestSaid(out.lines),
      db: files?.[DB] && { tests: files[DB].tests, skipped: files[DB].skipped },
      totals: testsIn(files, TOTALS),
      gate: attestSaid(gate(dir).lines),
    }).toEqual({
      before: {
        db: [pass(`${DB}::test_connects`, [], 'test_connects', 1)],
        gate: [],
      },
      status: plainPytest(dir, [DB]) || 1,
      said: [NOTHING_RAN],
      db: { tests: [], skipped: true },
      totals: CORE_TOTALS,
      gate: [skippedFile('totals', 'R:db', DB_REF)],
    });
  });
});

describe('R:signed: receipts signed with the key only CI holds', () => {
  const KEY = 'a-secret-only-ci-holds';
  const UNSIGNED = `UNSIGNED RECEIPTS ${RECEIPTS_PATH}: not signed with the receipt key, so a test run did not write it`;
  const NO_KEY =
    'NO RECEIPT KEY: attest.json asks for signed receipts; set ATTEST_RECEIPT_KEY';

  test('with ATTEST_RECEIPT_KEY_FILE set, attest run -- pytest exits 0, deletes the key file, and gate --merge with that key accepts the test; receipts written without the key fail gate --merge with the unsigned line, and gate --merge without a key fails with the no key line', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({ 'attest.json': '{ "signedReceipts": true }\n' });
    writeGateSpec(dir, { adds: ADDS_REF });
    put(dir, {});
    const keyFile = join(
      realpathSync(mkdtempSync(join(tmpdir(), 'attest-key-'))),
      'key',
    );
    made.push(dirname(keyFile));
    writeFileSync(keyFile, `${KEY}\n`);
    const signedRun = pytest(dir, [], {
      env: { ATTEST_RECEIPT_KEY_FILE: keyFile },
    });
    const keyLeft = existsSync(keyFile);
    const accepted = attest(dir, ['gate', '--merge'], {
      env: { ATTEST_RECEIPT_KEY: KEY },
    });
    const unsignedRun = pytest(dir);
    const refused = attest(dir, ['gate', '--merge'], {
      env: { ATTEST_RECEIPT_KEY: KEY },
    });
    const noKey = gate(dir, '--merge');
    expect({
      signedRun: [signedRun.status, attestSaid(signedRun.lines)],
      keyLeft,
      accepted: [accepted.status, accepted.lines],
      unsignedRun: [unsignedRun.status, attestSaid(unsignedRun.lines)],
      refused: [refused.status, refused.lines],
      noKey: [noKey.status, noKey.lines],
    }).toEqual({
      signedRun: [0, []],
      keyLeft: false,
      accepted: [0, ['totals: 1 cases covered, 0 waived']],
      unsignedRun: [0, []],
      refused: [1, [UNSIGNED]],
      noKey: [1, [NO_KEY]],
    });
  });
});
