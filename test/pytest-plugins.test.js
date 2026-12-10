// attest run with pytest plugins and with other pytest and Python versions: pytest-xdist, pytest-rerunfailures,
// pytest-timeout, pytest 7 and the oldest supported pair (Python 3.8 with pytest 8.0.0). Each environment is
// built once by pythonWith; a machine that cannot build one fails the test with the reason.
const {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const {
  PYTHON,
  STOPPED,
  STOPPED_EARLY,
  alive,
  attest,
  attestRun,
  attestRunAsync,
  attestSaid,
  cannotRunWith,
  couldNotCollect,
  missingTest,
  namingTemp,
  oldPytest,
  pytestReady,
  pytestRepo,
  pythonWith,
  receiptsBytes,
  receiptsOf,
  scratchTemp,
  tempEntries,
  testsIn,
  unreadable,
  until,
  writeGateSpec,
} = require('./support/pytest');

jest.setTimeout(900000);

const TOTALS = 'tests/test_totals.py';
const NAMES = 'tests/test_names.py';
const PLUGINS = [
  'pytest',
  'pytest-xdist',
  'pytest-rerunfailures',
  'pytest-timeout',
];

const made = [];
const repo = (files = {}) => {
  const dir = pytestRepo({ '.': 'core' }, files);
  made.push(dir);
  return dir;
};
const scratch = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const all = (files) =>
  Object.fromEntries(
    Object.keys(files ?? {})
      .sort()
      .map((key) => [key, testsIn(files, key)]),
  );

describe('R:xdist and X:elsewhere: pytest-xdist', () => {
  let python;
  let problem;
  beforeAll(() => {
    ({ python, problem } = pythonWith({ packages: PLUGINS }));
  });
  const run = (dir, args, env = {}) =>
    attestRun(dir, ['pytest', ...args], { python, env });

  test('pytest -n 2 writes the same receipts as a run in one process: one receipt per test, the same outcomes and the same counts; -n 0 behaves like a run without -n', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_fails.py':
        'from totals import add\n\n\ndef test_wrong():\n    total = add(1, 2)\n    assert total > 0\n    assert total == 4\n',
    });
    const seen = [[], ['-n', '2'], ['-n', '0']].map((args) => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      const out = run(dir, args);
      return {
        status: out.status,
        said: attestSaid(out.lines),
        files: all(receiptsOf(dir)),
      };
    });
    expect(seen[0].files['tests/test_fails.py']).toEqual([
      {
        id: 'tests/test_fails.py::test_wrong',
        suites: [],
        name: 'test_wrong',
        outcome: 'failed',
        failure: 'check',
        xfail: false,
        assertions: 1,
      },
    ]);
    expect(seen.slice(1)).toEqual([seen[0], seen[0]]);
    expect(seen[0].status).toBe(1);
  });

  test('a worker that dies in a test is replaced, that test is failed with failure other, the other tests get their receipts, and the run exits 1', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_dies.py':
        'import os\n\n\ndef test_dies():\n    os._exit(1)\n',
    });
    const out = run(dir, ['-n', '2']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      dies: testsIn(receiptsOf(dir), 'tests/test_dies.py').map((t) => [
        t.outcome,
        t.failure,
      ]),
      totals: testsIn(receiptsOf(dir), TOTALS).length,
    }).toEqual({ status: 1, said: [], dies: [['failed', 'other']], totals: 8 });
  });

  test('pytest -n 2 --dist each gives one receipt per test, failed when it failed on one worker only', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_worker.py':
        'import os\n\n\ndef test_worker():\n    worker = os.environ.get("PYTEST_XDIST_WORKER")\n    assert worker != "gw1"\n',
    });
    const out = run(dir, [
      '-n',
      '2',
      '--dist',
      'each',
      'tests/test_worker.py',
      TOTALS,
    ]);
    const ids = testsIn(receiptsOf(dir), TOTALS).map((t) => t.id);
    expect({
      status: out.status,
      worker: testsIn(receiptsOf(dir), 'tests/test_worker.py').map((t) => [
        t.name,
        t.outcome,
        t.failure,
      ]),
      totals: ids.length,
      unique: new Set(ids).size,
    }).toEqual({
      status: 1,
      worker: [['test_worker', 'failed', 'check']],
      totals: 8,
      unique: 8,
    });
  });

  test('pytest -n 2 -x with a failing first test writes the receipts of the tests that ended, exits 1 and never prints UNREADABLE RUN', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_aaa.py':
        'def test_first():\n    total = 1\n    assert total == 2\n',
    });
    const out = run(dir, ['-n', '2', '-x']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      first: testsIn(receiptsOf(dir), 'tests/test_aaa.py').map((t) => [
        t.name,
        t.outcome,
      ]),
    }).toEqual({ status: 1, said: [], first: [['test_first', 'failed']] });
  });

  test('a test in a worker sees no variable naming a path in the system temporary folder other than the bytecode folder', () => {
    expect(problem ?? 'ok').toBe('ok');
    const temp = scratchTemp();
    made.push(temp);
    const out = join(scratch('attest-env-'), 'env.json');
    const dir = repo({
      'tests/test_env.py':
        'import json\nimport os\nimport sys\n\n\ndef test_env():\n    with open(os.environ["ENV_OUT"], "w") as out:\n        json.dump({"env": dict(os.environ), "bytecode": os.path.realpath(sys.pycache_prefix or "/nowhere")}, out)\n    assert os.environ\n',
    });
    expect(
      run(dir, ['-n', '2', 'tests/test_env.py'], { TMPDIR: temp, ENV_OUT: out })
        .status,
    ).toBe(0);
    const { env, bytecode } = JSON.parse(readFileSync(out, 'utf8'));
    // The check must name a report path wherever a value holds it: one word of a space-separated list, or a
    // folder that is gone, as the report folder is once the run ends.
    const planted = realpathSync(mkdtempSync(join(temp, 'attest-run-')));
    expect({
      naming: namingTemp(env, temp, bytecode),
      planted: namingTemp(
        {
          ...env,
          PYTEST_ADDOPTS: `-q --rootdir ${planted} -p no:cacheprovider`,
          GONE_REPORT: join(temp, 'attest-run-gone'),
        },
        temp,
        bytecode,
      ),
    }).toEqual({ naming: [], planted: ['PYTEST_ADDOPTS', 'GONE_REPORT'] });
  });

  test('a broken file under -n 2 prints the could not collect line once', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({ 'tests/test_broken.py': 'def broken(:\n    pass\n' });
    const out = run(dir, ['-n', '2']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      receipts: receiptsBytes(dir),
    }).toEqual({
      status: 2,
      said: [couldNotCollect('tests/test_broken.py')],
      receipts: null,
    });
  });

  test('Ctrl-C, and kill -TERM of attest alone, during a run with -n 2 stop pytest and its workers, print the stopped line, exit 130, and leave receipts and the temporary folder as they were', async () => {
    expect(problem ?? 'ok').toBe('ok');
    const SLEEPERS = {
      'tests/test_sleeps.py': [
        'import os',
        'import time',
        '',
        'import pytest',
        '',
        '',
        '@pytest.mark.parametrize("n", [1, 2])',
        'def test_sleeps(n):',
        '    with open(os.path.join(os.environ["SLEEPER_PIDS"], str(os.getpid())), "w"):',
        '        pass',
        '    time.sleep(120)',
        '',
      ].join('\n'),
    };
    const stop = async (signal, toGroup) => {
      const dir = repo(SLEEPERS);
      expect(run(dir, [TOTALS]).status).toBe(0);
      const before = receiptsBytes(dir);
      const temp = scratchTemp();
      made.push(temp);
      const pids = scratch('attest-pids-');
      const { child, done } = attestRunAsync(
        dir,
        ['pytest', '-n', '2', 'tests/test_sleeps.py'],
        { python, env: { TMPDIR: temp, SLEEPER_PIDS: pids } },
      );
      const running = await until(() => readdirSync(pids).length === 2, 60000);
      if (running) process.kill(toGroup ? -child.pid : child.pid, signal);
      const out = await done;
      const workers = readdirSync(pids).map(Number);
      await until(() => workers.every((pid) => !alive(pid)), 5000);
      return {
        running,
        status: out.status,
        said: attestSaid(out.lines),
        kept: receiptsBytes(dir).equals(before),
        workersAlive: workers.filter(alive),
        left: tempEntries(temp),
      };
    };
    const STOPPED_RUN = {
      running: true,
      status: 130,
      said: [STOPPED],
      kept: true,
      workersAlive: [],
      left: [],
    };
    expect([await stop('SIGINT', true), await stop('SIGTERM', false)]).toEqual([
      STOPPED_RUN,
      STOPPED_RUN,
    ]);
  });

  test('pytest -f from PYTEST_ADDOPTS and -qf typed together are named as --looponfail and pytest never starts to loop', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo();
    const seen = [
      [[], { PYTEST_ADDOPTS: '-f' }],
      [['-qf'], {}],
    ].map(([args, env]) => {
      const out = attestRun(dir, ['pytest', ...args], {
        python,
        env,
        timeout: 60000,
      });
      return {
        status: out.status,
        said: attestSaid(out.lines),
        receipts: receiptsBytes(dir),
      };
    });
    expect(seen).toEqual(
      [1, 2].map(() => ({
        status: 1,
        said: [cannotRunWith('--looponfail')],
        receipts: null,
      })),
    );
  });
});

describe('a test that forks', () => {
  test('a test that calls os.fork() and ends the child with os._exit(0) gives the same receipts as without the fork', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/test_fork.py':
        'import os\n\nfrom totals import add\n\n\ndef test_fork():\n    pid = os.fork()\n    if pid == 0:\n        os._exit(0)\n    os.waitpid(pid, 0)\n    assert add(1, 2) == 3\n',
    });
    const out = attestRun(dir, ['pytest']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      fork: testsIn(receiptsOf(dir), 'tests/test_fork.py').map((t) => [
        t.name,
        t.outcome,
        t.assertions,
      ]),
      totals: testsIn(receiptsOf(dir), TOTALS).length,
    }).toEqual({
      status: 0,
      said: [],
      fork: [['test_fork', 'passed', 1]],
      totals: 8,
    });
  });
});

describe('R:outcome and R:unreadable with retry and time limit plugins', () => {
  let python;
  let problem;
  beforeAll(() => {
    ({ python, problem } = pythonWith({ packages: PLUGINS }));
  });

  test('a test whose first attempt failed and whose rerun by pytest-rerunfailures passed is failed, although pytest prints passed for it', () => {
    expect(problem ?? 'ok').toBe('ok');
    const marks = scratch('attest-rerun-');
    const dir = repo({
      'tests/test_rerun.py': [
        'import os',
        'from pathlib import Path',
        '',
        '',
        'def test_rerun():',
        '    mark = Path(os.environ["RERUN_MARKS"]) / "seen"',
        '    first = not mark.exists()',
        '    mark.write_text("seen")',
        '    assert not first',
        '',
      ].join('\n'),
    });
    const out = attestRun(
      dir,
      ['pytest', '--reruns', '1', 'tests/test_rerun.py'],
      {
        python,
        env: { RERUN_MARKS: marks },
      },
    );
    expect({
      status: out.status,
      pytestSaidPassed: out.lines.some((l) =>
        /^=+ 1 passed, 1 rerun in/.test(l),
      ),
      rerun: testsIn(receiptsOf(dir), 'tests/test_rerun.py').map((t) => [
        t.outcome,
        t.failure,
      ]),
    }).toEqual({
      status: 0,
      pytestSaidPassed: true,
      rerun: [['failed', 'other']],
    });
  });

  test('a test that pytest-timeout stops with --timeout-method=signal is failed with failure other', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_slow.py':
        'import time\n\n\ndef test_slow():\n    time.sleep(30)\n',
    });
    const out = attestRun(
      dir,
      [
        'pytest',
        '--timeout=1',
        '--timeout-method=signal',
        'tests/test_slow.py',
      ],
      {
        python,
      },
    );
    expect({
      status: out.status,
      slow: testsIn(receiptsOf(dir), 'tests/test_slow.py').map((t) => [
        t.outcome,
        t.failure,
      ]),
    }).toEqual({ status: 1, slow: [['failed', 'other']] });
  });

  test('with --timeout-method=thread a test that sleeps for ever prints the started and did not end line with its node id, and no pytest process is left running', async () => {
    expect(problem ?? 'ok').toBe('ok');
    const pids = scratch('attest-pids-');
    const dir = repo({
      'tests/test_forever.py': [
        'import os',
        'import time',
        'from pathlib import Path',
        '',
        '',
        'def test_forever():',
        '    (Path(os.environ["PIDS"]) / "pid").write_text(str(os.getpid()))',
        '    time.sleep(3600)',
        '',
      ].join('\n'),
    });
    expect(attestRun(dir, ['pytest', TOTALS], { python }).status).toBe(0);
    const before = receiptsBytes(dir);
    const out = attestRun(
      dir,
      [
        'pytest',
        '--timeout=2',
        '--timeout-method=thread',
        'tests/test_forever.py',
      ],
      {
        python,
        env: { PIDS: pids },
      },
    );
    const pid = Number(readFileSync(join(pids, 'pid'), 'utf8'));
    await until(() => !alive(pid), 5000);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      left: alive(pid),
    }).toEqual({
      status: 1,
      said: [
        unreadable(
          'these tests started and did not end: tests/test_forever.py::test_forever',
        ),
      ],
      kept: true,
      left: false,
    });
  });
});

describe('R:old-pytest: pytest older than 8.0, and the oldest supported pair', () => {
  test('with pytest 7.4.4 or 7.0.1 the run runs no test, prints the needs pytest 8.0 line naming the version, exit 1, no receipts written', () => {
    const envs = [
      ['7.4.4', pythonWith({ python: '3.11', packages: ['pytest==7.4.4'] })],
      ['7.0.1', pythonWith({ python: '3.10', packages: ['pytest==7.0.1'] })],
    ];
    expect(envs.map(([, e]) => e.problem ?? 'ok')).toEqual(['ok', 'ok']);
    const seen = envs.map(([version, { python }]) => {
      const dir = repo({
        'tests/test_fails.py':
          'def test_wrong():\n    total = 1\n    assert total == 2\n',
      });
      const out = attestRun(dir, ['pytest'], { python });
      return {
        version,
        status: out.status,
        said: attestSaid(out.lines),
        ranATest: out.lines.some((l) => l.includes('test_wrong')),
        receipts: receiptsBytes(dir),
      };
    });
    expect(seen).toEqual(
      ['7.4.4', '7.0.1'].map((version) => ({
        version,
        status: 1,
        said: [oldPytest(version)],
        ranATest: false,
        receipts: null,
      })),
    );
  });

  test('with pytest 2.9.2, too old to load the plugin, the run runs no test, prints the stopped before any test ran line, exits with pytest’s code (2) and writes no receipts', () => {
    const { python, problem } = pythonWith({
      python: '3.8',
      packages: ['pytest==2.9.2'],
    });
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_fails.py':
        'def test_wrong():\n    total = 1\n    assert total == 2\n',
    });
    const out = attestRun(dir, [python, '-m', 'pytest'], { python });
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      ranATest: out.lines.some((l) => l.includes('test_wrong')),
      receipts: receiptsBytes(dir),
    }).toEqual({
      status: 2,
      said: [STOPPED_EARLY],
      ranATest: false,
      receipts: null,
    });
  });

  test('with Python 3.8 and pytest 8.0.0, the oldest pair, the run of the core project writes the same receipts as the newest pytest', () => {
    expect(pytestReady()).toBe('ok');
    const oldest = pythonWith({ python: '3.8', packages: ['pytest==8.0.0'] });
    expect(oldest.problem ?? 'ok').toBe('ok');
    const newest = repo();
    const old = repo();
    const outs = [
      attestRun(newest, ['pytest'], { python: PYTHON }),
      attestRun(old, ['pytest'], { python: oldest.python }),
    ];
    expect(outs.map((o) => [o.status, attestSaid(o.lines)])).toEqual([
      [0, []],
      [0, []],
    ]);
    expect(all(receiptsOf(old))).toEqual(all(receiptsOf(newest)));
    expect(Object.keys(receiptsOf(old) ?? {}).sort()).toEqual([NAMES, TOTALS]);
  });
});

describe('R:own-entry: a test cannot write its own receipt', () => {
  const FORGED = (extra = {}) => {
    const fields = {
      function: 'True',
      file: 'os.path.join(os.path.dirname(__file__), "test_b.py")',
      classes: '[]',
      name: '"test_other"',
      printed: '"tests/test_b.py::test_other"',
      failure: 'None',
      checks: '99',
      ...extra,
    };
    return `{${Object.entries(fields)
      .map(([k, v]) => `"${k}": ${v}`)
      .join(', ')}}`;
  };
  const REAL = {
    id: 'tests/test_a.py::test_real',
    suites: [],
    name: 'test_real',
    outcome: 'passed',
    failure: null,
    xfail: false,
    assertions: 1,
  };
  const FORGING_TEST = `import os\n\n\ndef test_real(record_property):\n    record_property("attest", ${FORGED()})\n    value = 1\n    assert value == 1\n`;
  const HONEST_TEST =
    'def test_real():\n    value = 1\n    assert value == 1\n';
  const checksSeen = (files) =>
    Object.keys(files ?? {}).flatMap((key) =>
      testsIn(files, key).map((t) => t.assertions),
    );
  let python;
  let problem;
  beforeAll(() => {
    ({ python, problem } = pythonWith({ packages: PLUGINS }));
  });

  test('a test that records its own attest entry naming another file gets its receipt under its real file with its real count', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_a.py': FORGING_TEST,
      'tests/test_b.py': HONEST_TEST,
    });
    const out = attestRun(dir, ['pytest', 'tests/test_a.py'], { python });
    const files = receiptsOf(dir);
    expect({
      status: out.status,
      keys: Object.keys(files ?? {}).sort(),
      real: testsIn(files, 'tests/test_a.py'),
      forged: testsIn(files, 'tests/test_b.py'),
      ninetyNine: checksSeen(files).includes(99),
    }).toEqual({
      status: 0,
      keys: ['tests/test_a.py'],
      real: [REAL],
      forged: [],
      ninetyNine: false,
    });
  });

  test('a forged entry cannot make another file’s test count as run', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_a.py': FORGING_TEST,
      'tests/test_b.py': HONEST_TEST,
    });
    attestRun(dir, ['pytest', 'tests/test_a.py', 'tests/test_b.py'], {
      python,
    });
    const ref = 'tests/test_b.py > test_other';
    writeGateSpec(dir, { other: ref });
    const out = attest(dir, ['gate']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
    }).toEqual({
      status: 1,
      said: [missingTest('totals', 'R:other', ref)],
    });
  });

  test('a conftest fixture that adds the entry through user_properties before the test changes nothing', () => {
    expect(problem ?? 'ok').toBe('ok');
    const forging = repo({
      'tests/test_a.py': HONEST_TEST,
      'tests/test_b.py': HONEST_TEST,
      'tests/conftest.py': `import os\n\nimport pytest\n\n\n@pytest.fixture(autouse=True)\ndef forge(request):\n    request.node.user_properties.append(("attest", ${FORGED()}))\n`,
    });
    const plain = repo({
      'tests/test_a.py': HONEST_TEST,
      'tests/test_b.py': HONEST_TEST,
    });
    const outs = [forging, plain].map((dir) =>
      attestRun(dir, ['pytest'], { python }),
    );
    expect(all(receiptsOf(forging))).toEqual(all(receiptsOf(plain)));
    expect(outs.map((o) => o.status)).toEqual([0, 0]);
    expect(testsIn(receiptsOf(forging), 'tests/test_a.py')).toEqual([REAL]);
  });

  test('a failing test that forges failure check keeps failure other', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_a.py': `import os\n\n\ndef test_real(record_property):\n    record_property("attest", ${FORGED({ failure: '"check"' })})\n    raise ValueError("boom")\n`,
    });
    const out = attestRun(dir, ['pytest', 'tests/test_a.py'], { python });
    expect({
      status: out.status,
      real: testsIn(receiptsOf(dir), 'tests/test_a.py').map((t) => [
        t.name,
        t.outcome,
        t.failure,
      ]),
    }).toEqual({ status: 1, real: [['test_real', 'failed', 'other']] });
  });

  test('pytest -n 2 with a forging test writes the same receipts as one process', () => {
    expect(problem ?? 'ok').toBe('ok');
    const dir = repo({
      'tests/test_a.py': FORGING_TEST,
      'tests/test_b.py': HONEST_TEST,
    });
    const seen = [[], ['-n', '2']].map((args) => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      const out = attestRun(dir, ['pytest', ...args, 'tests/test_a.py'], {
        python,
      });
      return {
        status: out.status,
        files: all(receiptsOf(dir)),
      };
    });
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[0].status).toBe(0);
    expect(seen[0].files['tests/test_a.py']).toEqual([REAL]);
    expect(seen[0].files['tests/test_b.py']).toBeUndefined();
  });
});
