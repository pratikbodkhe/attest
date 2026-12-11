// pytest sabotage cases and the proof they give at the gate. One real sabotage run on the fixture covers the
// verdict lines; smaller runs cover which python runs a case, an editable install, refused test code, and
// the files a pytest proof depends on.
const { execFileSync, spawnSync } = require('child_process');
const {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, join } = require('path');
const { git, treeOf, write } = require('./support/repo');
const {
  caseInputs: olderCaseInputs,
} = require('./fixtures/attest-0.4.0/case-inputs');
const {
  PYTHON,
  alive,
  attest,
  attestRun,
  attestSaid,
  gitStatus,
  put,
  pycacheUnder,
  pytestReady,
  pytestRepo,
  receiptsBytes,
  scratchTemp,
  tempEntries,
  unverified,
  until,
  writeGateSpec,
} = require('./support/pytest');

jest.setTimeout(900000);

const TOTALS = 'tests/test_totals.py';
const SOURCE = 'src/totals.py';
const ADDS_REF = `${TOTALS} > TestTotals > test_adds`;
const RAISES_REF = `${TOTALS} > TestTotals > test_raises`;
const HALVES_REF = 'tests/test_halves.py > test_halves';

const requirement = {
  id: 'T-1',
  requirement: 'Totals add up',
  tier: 'T1',
  impact: 'The person pays a wrong total',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a wrong total',
  devops: 'none',
  tests: { positive: { pending: 'ATT-024' }, edge: { pending: 'ATT-024' } },
};
const pyCase = (name, extra) => ({
  name,
  requirement: 'T-1',
  file: SOURCE,
  find: 'return a + b',
  replace: 'return a - b',
  test: TOTALS,
  testName: 'TestTotals > test_adds',
  why: 'a wrong total',
  ...extra,
});
const writeMap = (dir, cases) =>
  write(
    dir,
    'sabotage/totals.json',
    JSON.stringify({ feature: 'totals', requirements: [requirement], cases }),
  );

const made = [];
const scratch = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) {
    try {
      chmodSync(join(dir, 'tests', 'data'), 0o755);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});
// A repository with the core project, the extra files, the sabotage map and a gate spec, all committed,
// and a work folder for the copies next to it.
const sabotageRepo = (files, cases, refs = {}) => {
  const dir = pytestRepo({ '.': 'core' }, files);
  made.push(dir);
  const work = join(dir, '..', `${basename(dir)}-work`);
  mkdirSync(work, { recursive: true });
  made.push(work);
  writeMap(dir, cases);
  writeGateSpec(dir, refs);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'map and spec');
  return { dir, work };
};
// Loaded into the sabotage command (NODE_OPTIONS --require) for the too slow case, whose limit is 4000 ms for its
// three runs together. Sabotage's clock stands still and moves on by 2500 ms each time pytest reaches the slow
// test, and a time limit of 1 to 4 seconds starts counting only once pytest has reached it a second time. So the
// baseline always fits, the first broken run always starts with 1500 ms left and is always stopped inside the
// test (which then sleeps 2500 ms), however slowly pytest starts on a busy machine; alone it would fit in 4000.
const SLOW_CLOCK = `const fs = require('fs');
if (process.argv[2] === 'sabotage' && process.env.SLOW_PIDS) {
  const reached = () => fs.readdirSync(process.env.SLOW_PIDS).length;
  const base = Date.now();
  Date.now = () => base + 2500 * reached();
  const set = global.setTimeout;
  const clear = global.clearTimeout;
  global.setTimeout = (fn, ms, ...args) => {
    if (!(ms >= 1000 && ms <= 4000) || reached() >= 2) return set(fn, ms, ...args);
    const held = { held: true, timer: null };
    const wait = () => {
      held.timer = reached() >= 2 ? set(fn, ms, ...args) : set(wait, 20);
    };
    wait();
    return held;
  };
  global.clearTimeout = (timer) => clear(timer && timer.held ? timer.timer : timer);
}
`;
const sabotage = (dir, work, args = [], env = {}) =>
  attest(dir, ['sabotage', '--work', work, ...args], { env, timeout: 900000 });
// The line a case printed, picked by its name: "<verdict>: <name>" or "<verdict>: <name> (<why>)".
const lineOf = (lines, name) =>
  lines.filter((l) => {
    const rest = l.slice(l.indexOf(': ') + 2);
    return rest === name || rest.startsWith(`${name} (`);
  });

const EXTRA = {
  'src/extra.py': [
    'GPU = False',
    'COPY_VALUE = 1',
    'SLOW = 1',
    '',
    '',
    'def ready():',
    '    return True',
    '',
    '',
    'def flaky():',
    '    return True',
    '',
    '',
    'def half(a):',
    '    return a // 2',
    '',
  ].join('\n'),
  'tests/test_extra.py': [
    'import pytest',
    '',
    'import extra',
    'from totals import add',
    '',
    '',
    'def test_flaky():',
    '    assert extra.flaky()',
    '',
    '',
    '@pytest.mark.skipif(extra.GPU, reason="gpu")',
    'def test_gpu_only():',
    '    assert extra.ready()',
    '',
    '',
    'def test_fails_always():',
    '    total = add(1, 1)',
    '    assert total == 3 and extra.ready()',
    '',
  ].join('\n'),
  'tests/test_halves.py': [
    'import pytest',
    '',
    'from extra import half',
    '',
    '',
    '@pytest.mark.parametrize("n", [1, 2])',
    'def test_halves(n):',
    '    if n == 1:',
    '        assert half(n * 2) == n',
    '',
  ].join('\n'),
  'tests/broken_needs.py':
    'import nosuchmodule_anywhere\n\n\ndef test_needs():\n    assert nosuchmodule_anywhere.ok\n',
  'tests/pause_check.py':
    'from totals import add\n\n\ndef test_pause():\n    breakpoint()\n    assert add(1, 2) == 3\n',
  'tests/slow_check.py': [
    'import os',
    'import time',
    'from pathlib import Path',
    '',
    'import extra',
    '',
    '',
    'def test_slow():',
    '    (Path(os.environ["SLOW_PIDS"]) / str(os.getpid())).write_text("")',
    '    if extra.SLOW != 1:',
    '        time.sleep(2.5)',
    '        (Path(os.environ["SLOW_OUTLIVED"]) / str(os.getpid())).write_text("")',
    '    assert extra.SLOW == 1',
    '',
  ].join('\n'),
  'tests/copy_check.py': [
    'import json',
    'import os',
    'import subprocess',
    'from pathlib import Path',
    '',
    'import extra',
    '',
    '',
    'def test_copy():',
    '    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()',
    '    found = sorted(',
    '        str(p.relative_to(top))',
    '        for p in Path(top).rglob("*")',
    '        if p.name.startswith("marker-from-repo") or p.name == "pyvenv.cfg"',
    '    )',
    '    Path(os.environ["COPY_SEEN"]).write_text(json.dumps({"top": top, "cwd": os.getcwd(), "found": found}))',
    '    assert extra.COPY_VALUE == 1',
    '',
  ].join('\n'),
  'py/pytest.ini': '[pytest]\npythonpath = src\n',
  'py/py-root.txt': 'here\n',
  'py/src/calc.py': 'def triple(a):\n    return a * 3\n',
  'py/pkg/pyproject.toml': '[project]\nname = "pkg"\n',
  'py/pkg/tox.ini': '[tox]\nenvlist = py\n',
  'py/pkg/tests/test_calc.py': [
    'from pathlib import Path',
    '',
    'from calc import triple',
    '',
    '',
    'def test_triple():',
    '    assert Path("py-root.txt").read_text() == "here\\n"',
    '    assert triple(2) == 6',
    '',
  ].join('\n'),
};

describe('a real sabotage run on pytest cases', () => {
  const at = {};
  let dir;
  let work;
  const CASES = [
    pyCase('adds is broken'),
    pyCase('raises is broken', {
      replace: 'return a + (b or 0)',
      testName: 'TestTotals > test_raises',
    }),
    pyCase('free is broken', {
      replace: 'return a + b + 1',
      testName: 'test_free',
    }),
    pyCase('doubling one set', {
      find: 'return a * 2',
      replace: 'return a * 2 if a != 2 else 5',
      testName: 'test_doubles[2]',
    }),
    pyCase('doubling all sets', {
      find: 'return a * 2',
      replace: 'return a * 2 if a != 2 else 5',
      testName: 'test_doubles',
    }),
    pyCase('doubling same size', {
      find: 'a * 2',
      replace: 'a * 3',
      testName: 'test_doubles[1]',
    }),
    pyCase('doubling survives', {
      find: 'return a * 2',
      replace: 'return a + a',
      testName: 'test_doubles',
    }),
    pyCase('class left out', { testName: 'test_adds' }),
    pyCase('class only', { testName: 'TestTotals' }),
    pyCase('flaky', {
      file: 'src/extra.py',
      find: 'def flaky():\n    return True',
      replace:
        'def flaky():\n    import os\n    mark = os.environ["FLAKY_MARK"]\n    seen = os.path.exists(mark)\n    open(mark, "w").close()\n    return seen',
      test: 'tests/test_extra.py',
      testName: 'test_flaky',
    }),
    pyCase('later is skipped', { testName: 'test_later' }),
    pyCase('fails before', {
      file: 'src/extra.py',
      find: 'def ready():\n    return True',
      replace: 'def ready():\n    return False',
      test: 'tests/test_extra.py',
      testName: 'test_fails_always',
    }),
    pyCase('break raises', {
      replace: 'raise ValueError("broken")',
      testName: 'test_free',
    }),
    pyCase('break does not parse', {
      replace: 'return a +',
      testName: 'test_free',
    }),
    pyCase('copy cannot collect', {
      test: 'tests/broken_needs.py',
      testName: 'test_needs',
    }),
    pyCase('breakpoint never hangs', {
      test: 'tests/pause_check.py',
      testName: 'test_pause',
    }),
    pyCase('skipif holds with the break', {
      file: 'src/extra.py',
      find: 'GPU = False',
      replace: 'GPU = True',
      test: 'tests/test_extra.py',
      testName: 'test_gpu_only',
    }),
    pyCase('product code asserts', {
      replace: 'assert False\n    return a + b',
      testName: 'test_free',
    }),
    pyCase('one set raises', {
      find: 'return a * 2',
      replace: 'return a * 2 if a != 2 else int("x")',
      testName: 'test_doubles',
    }),
    pyCase('config above', {
      file: 'py/src/calc.py',
      find: 'return a * 3',
      replace: 'return a * 4',
      test: 'py/pkg/tests/test_calc.py',
      testName: 'test_triple',
    }),
    pyCase('copy is clean', {
      file: 'src/extra.py',
      find: 'COPY_VALUE = 1',
      replace: 'COPY_VALUE = 2',
      test: 'tests/copy_check.py',
      testName: 'test_copy',
    }),
    pyCase('halves first set', {
      file: 'src/extra.py',
      find: 'return a // 2',
      replace: 'return a // 3',
      test: 'tests/test_halves.py',
      testName: 'test_halves[1]',
    }),
    pyCase('halves all sets', {
      file: 'src/extra.py',
      find: 'return a // 2',
      replace: 'return a // 3',
      test: 'tests/test_halves.py',
      testName: 'test_halves',
    }),
    pyCase('too slow', {
      file: 'src/extra.py',
      find: 'SLOW = 1',
      replace: 'SLOW = 2',
      test: 'tests/slow_check.py',
      testName: 'test_slow',
      timeoutMs: 4000,
    }),
  ];
  const EVERY_LINE = [
    'caught: adds is broken',
    'caught: raises is broken',
    'caught: free is broken',
    'caught: doubling one set',
    'caught: doubling all sets',
    'caught: doubling same size',
    'SURVIVED: doubling survives',
    'INVALID: class left out (pytest ran no test named test_adds)',
    'INVALID: class only (pytest also ran tests/test_totals.py::TestTotals::TestInner::test_deep)',
    'FLAKY: flaky (failed once, then passed on the same broken code)',
    'BASELINE FAILED: later is skipped (pytest: skipped before any change)',
    'BASELINE FAILED: fails before (pytest: failed before any change)',
    'INVALID: break raises (the test failed on something other than a failed assert, pytest.raises or pytest.warns)',
    'INVALID: break does not parse (pytest gave no result for the test with the break)',
    'INVALID: copy cannot collect (pytest gave no result for the test before the break)',
    'INVALID: breakpoint never hangs (pytest gave no result for the test before the break)',
    'INVALID: skipif holds with the break (pytest skipped the test with the break)',
    'INVALID: product code asserts (the test failed on something other than a failed assert, pytest.raises or pytest.warns)',
    'INVALID: one set raises (the test failed on something other than a failed assert, pytest.raises or pytest.warns)',
    'caught: config above',
    'caught: copy is clean',
    'caught: halves first set',
    'caught: halves all sets',
    'TIMEOUT: too slow (after 4000 ms)',
  ];

  beforeAll(() => {
    ({ dir, work } = sabotageRepo(EXTRA, CASES, {
      adds: ADDS_REF,
      raises: RAISES_REF,
      halves: HALVES_REF,
    }));
    for (const [file, text] of [
      ['.pytest_cache/marker-from-repo', 'x'],
      ['tests/__pycache__/marker-from-repo.pyc', 'x'],
      ['.tox/marker-from-repo', 'x'],
      ['.nox/marker-from-repo', 'x'],
      ['.venv/pyvenv.cfg', 'home = /nowhere\n'],
      ['env2/pyvenv.cfg', 'home = /nowhere\n'],
    ])
      write(dir, file, text);
    write(
      dir,
      '.gitignore',
      '.pytest_cache/\n.venv/\n.tox/\n.nox/\nenv2/\n__pycache__/\n',
    );
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'ignore');
    const gate = (...args) => attest(dir, ['gate', ...args]);
    at.firstRun = attestRun(dir, ['pytest', 'tests']);
    at.gateBefore = gate();
    at.gateBeforeMerge = gate('--merge');
    at.receiptsBefore = receiptsBytes(dir);
    at.halvesOnly = sabotage(dir, work, ['--case', 'halves first set']);
    at.gateHalvesOnly = gate();
    at.temp = scratchTemp();
    made.push(at.temp);
    at.marks = scratch('attest-marks-');
    at.copySeen = join(at.marks, 'copy.json');
    at.slowPids = scratch('attest-slow-pids-');
    at.slowOutlived = scratch('attest-slow-outlived-');
    writeFileSync(join(at.marks, 'slow-clock.js'), SLOW_CLOCK);
    at.sabotage = sabotage(dir, work, [], {
      NODE_OPTIONS: `--require ${join(at.marks, 'slow-clock.js')}`,
      FLAKY_MARK: join(at.marks, 'flaky'),
      COPY_SEEN: at.copySeen,
      SLOW_PIDS: at.slowPids,
      SLOW_OUTLIVED: at.slowOutlived,
      PYTEST_ADDOPTS: '--collect-only',
      TMPDIR: at.temp,
    });
    at.receiptsAfter = receiptsBytes(dir);
    at.gateAfter = gate();
    at.status = gitStatus(dir);
    at.pycache = pycacheUnder(dir);
    at.oneCase = sabotage(dir, work, ['--case', 'adds is broken']);
    const before = readFileSync(join(dir, SOURCE), 'utf8');
    put(dir, { [SOURCE]: `${before}\n# edited\n` });
    at.editedRun = attestRun(dir, ['pytest', 'tests']);
    at.gateEdited = gate();
  }, 900000);

  test('one line per case: caught, SURVIVED, FLAKY, BASELINE FAILED, INVALID and TIMEOUT, and the run exits 1 with the caught count', () => {
    expect(pytestReady()).toBe('ok');
    expect(at.sabotage.lines).toEqual([
      ...EVERY_LINE,
      `10 of ${CASES.length} caught`,
    ]);
    expect(at.sabotage.status).toBe(1);
  });

  test('testName with classes runs that one test, a parameter set runs one set, a function runs every set, and a test named without its class or a class alone never counts', () => {
    expect(pytestReady()).toBe('ok');
    expect(
      [
        'adds is broken',
        'free is broken',
        'doubling one set',
        'doubling all sets',
        'class left out',
        'class only',
      ].map((name) => lineOf(at.sabotage.lines, name)),
    ).toEqual([
      ['caught: adds is broken'],
      ['caught: free is broken'],
      ['caught: doubling one set'],
      ['caught: doubling all sets'],
      ['INVALID: class left out (pytest ran no test named test_adds)'],
      [
        'INVALID: class only (pytest also ran tests/test_totals.py::TestTotals::TestInner::test_deep)',
      ],
    ]);
  });

  test('a break that raises, a break in product code that trips an assert there, and a parameter set that raises are INVALID, never caught', () => {
    expect(pytestReady()).toBe('ok');
    const other =
      '(the test failed on something other than a failed assert, pytest.raises or pytest.warns)';
    expect(
      ['break raises', 'product code asserts', 'one set raises'].map((name) =>
        lineOf(at.sabotage.lines, name),
      ),
    ).toEqual([
      [`INVALID: break raises ${other}`],
      [`INVALID: product code asserts ${other}`],
      [`INVALID: one set raises ${other}`],
    ]);
  });

  test('a test that calls breakpoint() never hangs a case, because standard input is closed', () => {
    expect(pytestReady()).toBe('ok');
    expect(lineOf(at.sabotage.lines, 'breakpoint never hangs')).toEqual([
      'INVALID: breakpoint never hangs (pytest gave no result for the test before the break)',
    ]);
  });

  test('the case runs in the folder of the nearest pytest config above the test file, passing over a pyproject.toml and a tox.ini without a pytest section', () => {
    expect(pytestReady()).toBe('ok');
    expect(lineOf(at.sabotage.lines, 'config above')).toEqual([
      'caught: config above',
    ]);
  });

  test('with PYTEST_ADDOPTS in the environment the cases are caught exactly as without it, and a same-size break in the same second is caught', () => {
    expect(pytestReady()).toBe('ok');
    expect(
      ['adds is broken', 'doubling same size'].map((name) =>
        lineOf(at.sabotage.lines, name),
      ),
    ).toEqual([['caught: adds is broken'], ['caught: doubling same size']]);
  });

  test('a break that makes a module level pytest.importorskip skip the file prints the skipped line, never SURVIVED or caught, and does not count', () => {
    expect(pytestReady()).toBe('ok');
    const name = 'importorskip holds with the break';
    const { dir: at, work: atWork } = sabotageRepo(
      {
        'src/optional_mod.py': 'def ready():\n    return True\n',
        'tests/test_optional.py': [
          'import pytest',
          '',
          'optional_mod = pytest.importorskip("optional_mod")',
          '',
          '',
          'def test_optional():',
          '    assert optional_mod.ready()',
          '',
        ].join('\n'),
      },
      [
        pyCase(name, {
          file: 'src/optional_mod.py',
          find: 'def ready():\n    return True',
          replace: 'raise ModuleNotFoundError("optional_mod is gone")',
          test: 'tests/test_optional.py',
          testName: 'test_optional',
        }),
      ],
    );
    const out = sabotage(at, atWork);
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [
        `INVALID: ${name} (pytest skipped the test with the break)`,
        '0 of 1 caught',
      ],
    });
  });

  test('sabotage exits 0 only when every selected case is caught', () => {
    expect(pytestReady()).toBe('ok');
    expect({
      status: at.oneCase.status,
      lines: at.oneCase.lines,
    }).toEqual({
      status: 0,
      lines: ['caught: adds is broken', '1 of 1 caught'],
    });
  });

  test('the copy holds no __pycache__, .pytest_cache, .tox, .nox or virtual environment from the repository, has a git history of its own, and its receipts never reach the repository', () => {
    expect(pytestReady()).toBe('ok');
    const seen = existsSync(at.copySeen)
      ? JSON.parse(readFileSync(at.copySeen, 'utf8'))
      : { found: null, top: '', cwd: null };
    expect({
      ranInCopy: existsSync(at.copySeen),
      found: seen.found,
      ownTop: seen.top !== dir && !seen.top.startsWith(`${dir}/`),
      cwdInCopy: seen.cwd === seen.top,
      repoReceipts:
        at.receiptsBefore !== null &&
        Boolean(at.receiptsAfter?.equals(at.receiptsBefore)),
      noGitLine: at.sabotage.lines.some((l) =>
        l.includes('needs a git repository'),
      ),
    }).toEqual({
      ranInCopy: true,
      found: [],
      ownTop: true,
      cwdInCopy: true,
      repoReceipts: true,
      noGitLine: false,
    });
  });

  test('a case over its timeoutMs for the baseline and both broken runs together prints TIMEOUT, does not count, and leaves no pytest running and no temporary folder', async () => {
    expect(pytestReady()).toBe('ok');
    const pids = readdirSync(at.slowPids).map(Number);
    await until(() => pids.every((pid) => !alive(pid)), 5000);
    expect({
      line: lineOf(at.sabotage.lines, 'too slow'),
      // The baseline and the first broken run each reached the slow test; a run that slept to its end was not stopped.
      ran: pids.length === 2,
      running: [
        ...pids.filter(alive),
        ...readdirSync(at.slowOutlived).map(Number),
      ],
      left: tempEntries(at.temp),
    }).toEqual({
      line: ['TIMEOUT: too slow (after 4000 ms)'],
      ran: true,
      running: [],
      left: [],
    });
  });

  test('a passing test with 0 checks and no caught case prints UNVERIFIED, which fails gate --merge, while a test with checks needs no case', () => {
    expect(pytestReady()).toBe('ok');
    expect(at.firstRun.status).toBe(1);
    const lines = [
      unverified('totals', 'R:raises', RAISES_REF),
      unverified('totals', 'R:halves', HALVES_REF),
    ].sort();
    expect({
      status: at.gateBefore.status,
      said: attestSaid(at.gateBefore.lines).sort(),
      mergeStatus: at.gateBeforeMerge.status,
      mergeSaid: attestSaid(at.gateBeforeMerge.lines).sort(),
    }).toEqual({ status: 0, said: lines, mergeStatus: 1, mergeSaid: lines });
  });

  test('a case caught for one parameter set never proves the function, a case naming the function does, and a case on TestTotals > test_raises proves its ref', () => {
    expect(pytestReady()).toBe('ok');
    expect({
      halvesOnly: at.halvesOnly.lines,
      gateHalvesOnly: attestSaid(at.gateHalvesOnly.lines).sort(),
      gateAfter: attestSaid(at.gateAfter.lines),
    }).toEqual({
      halvesOnly: ['caught: halves first set', '1 of 1 caught'],
      gateHalvesOnly: [
        unverified('totals', 'R:raises', RAISES_REF),
        unverified('totals', 'R:halves', HALVES_REF),
      ].sort(),
      gateAfter: [],
    });
  });

  test('after an edit of the broken file and a new run, the UNVERIFIED line of the caught test is back', () => {
    expect(pytestReady()).toBe('ok');
    expect(at.editedRun.status).toBe(1);
    expect(attestSaid(at.gateEdited.lines)).toEqual([
      unverified('totals', 'R:raises', RAISES_REF),
    ]);
  });

  test('after attest run and attest sabotage, git status shows no change to the project, only the receipts folder is new, and no __pycache__ appears', () => {
    expect(pytestReady()).toBe('ok');
    expect({
      receiptsWritten: at.receiptsBefore !== null,
      caught: lineOf(at.sabotage.lines, 'adds is broken'),
    }).toEqual({
      receiptsWritten: true,
      caught: ['caught: adds is broken'],
    });
    expect(at.status.filter((l) => !l.startsWith('!! '))).toEqual([
      `?? ${'.receipts'}/`,
    ]);
    expect(at.pycache).toEqual(['tests/__pycache__']);
    expect(readdirSync(join(dir, 'tests', '__pycache__'))).toEqual([
      'marker-from-repo.pyc',
    ]);
  });
});

describe('R:sabotage-python: which python runs a pytest case', () => {
  // A python that writes its name to a log, then runs the python that has pytest.
  const loggingPython = (folder, name, log) => {
    mkdirSync(join(folder, 'bin'), { recursive: true });
    const path = join(folder, 'bin', name);
    writeFileSync(
      path,
      `#!/bin/sh\necho "${folder}" >> "${log}"\nexec "${realPython()}" "$@"\n`,
    );
    chmodSync(path, 0o755);
    return path;
  };
  const realPython = () =>
    spawnSync(PYTHON, ['-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
    }).stdout.trim();
  const CASES = [pyCase('adds is broken')];

  test('with VIRTUAL_ENV set the case runs that environment’s python; without it .venv/bin/python at the git top level; without both python3 on the PATH', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, work } = sabotageRepo({}, CASES);
    const log = join(scratch('attest-py-log-'), 'log');
    const active = scratch('attest-active-venv-');
    loggingPython(active, 'python', log);
    loggingPython(join(dir, '.venv'), 'python', log);
    const onPath = scratch('attest-path-python-');
    loggingPython(onPath, 'python3', log);
    const pathFirst = { PATH: `${join(onPath, 'bin')}:${process.env.PATH}` };
    const runs = [{ ...pathFirst, VIRTUAL_ENV: active }, pathFirst].map(
      (env) => {
        writeFileSync(log, '');
        const out = sabotage(dir, work, [], env);
        return {
          lines: out.lines,
          used: [...new Set(readFileSync(log, 'utf8').trim().split('\n'))],
        };
      },
    );
    rmSync(join(dir, '.venv'), { recursive: true, force: true });
    writeFileSync(log, '');
    const bare = sabotage(dir, work, [], pathFirst);
    runs.push({
      lines: bare.lines,
      used: [...new Set(readFileSync(log, 'utf8').trim().split('\n'))],
    });
    expect(runs).toEqual([
      { lines: ['caught: adds is broken', '1 of 1 caught'], used: [active] },
      {
        lines: ['caught: adds is broken', '1 of 1 caught'],
        used: [join(dir, '.venv')],
      },
      { lines: ['caught: adds is broken', '1 of 1 caught'], used: [onPath] },
    ]);
  });

  test('a python that cannot run pytest prints INVALID with its path for each case, the next case still runs, and the gate does not count it', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, work } = sabotageRepo(
      {},
      [
        pyCase('raises is broken', {
          replace: 'return a + (b or 0)',
          testName: 'TestTotals > test_raises',
        }),
        pyCase('adds is broken'),
      ],
      { raises: RAISES_REF },
    );
    const venv = scratch('attest-bare-venv-');
    execFileSync(PYTHON, ['-m', 'venv', '--without-pip', venv]);
    const python = join(venv, 'bin', 'python');
    expect(attestRun(dir, ['pytest']).status).toBe(0);
    const out = sabotage(dir, work, [], { VIRTUAL_ENV: venv });
    expect({
      lines: out.lines,
      status: out.status,
      gate: attestSaid(attest(dir, ['gate']).lines),
    }).toEqual({
      lines: [
        `INVALID: raises is broken (${python} cannot run pytest)`,
        `INVALID: adds is broken (${python} cannot run pytest)`,
        '0 of 2 caught',
      ],
      status: 1,
      gate: [unverified('totals', 'R:raises', RAISES_REF)],
    });
  });
});

describe('R:sabotage-imported: a break the run imports from the repository instead of the copy', () => {
  test('in a project installed for editing from the repository, a case whose test imports the code from the repository is INVALID and never counts; the same case in a project that imports from its own folder is caught', () => {
    expect(pytestReady()).toBe('ok');
    const cases = [
      pyCase('raises is broken', {
        replace: 'return a + (b or 0)',
        testName: 'TestTotals > test_raises',
      }),
    ];
    const editable = sabotageRepo({ 'pytest.ini': '[pytest]\n' }, cases, {
      raises: RAISES_REF,
    });
    const venv = scratch('attest-editable-venv-');
    execFileSync(PYTHON, ['-m', 'venv', '--without-pip', venv]);
    const [site, pytestSite] = JSON.parse(
      execFileSync(join(venv, 'bin', 'python'), [
        '-c',
        'import json, sysconfig; print(json.dumps([sysconfig.get_paths()["purelib"]]))',
      ]).toString(),
    ).concat(
      execFileSync(PYTHON, [
        '-c',
        'import os, pytest; print(os.path.dirname(os.path.dirname(pytest.__file__)))',
      ])
        .toString()
        .trim(),
    );
    writeFileSync(
      join(site, '__editable__.totals.pth'),
      `${pytestSite}\n${join(editable.dir, 'src')}\n`,
    );
    const env = {
      VIRTUAL_ENV: venv,
      PATH: `${join(venv, 'bin')}:${process.env.PATH}`,
    };
    expect(attestRun(editable.dir, ['pytest'], { env }).status).toBe(0);
    const imported = sabotage(editable.dir, editable.work, [], env);
    const ownFolder = sabotageRepo({}, cases, { raises: RAISES_REF });
    expect(attestRun(ownFolder.dir, ['pytest']).status).toBe(0);
    const own = sabotage(ownFolder.dir, ownFolder.work);
    expect({
      imported: imported.lines,
      importedGate: attestSaid(attest(editable.dir, ['gate']).lines),
      own: own.lines,
      ownGate: attestSaid(attest(ownFolder.dir, ['gate']).lines),
    }).toEqual({
      imported: [
        'INVALID: raises is broken (pytest imported src/totals.py from the repository, not from the copy)',
        '0 of 1 caught',
      ],
      importedGate: [unverified('totals', 'R:raises', RAISES_REF)],
      own: ['caught: raises is broken', '1 of 1 caught'],
      ownGate: [],
    });
  });
});

describe('R:sabotage-test-code: a break in test code is refused', () => {
  test('a case whose file is a test helper, a helper package under tests, a conftest.py, a test file or a *_test.py is REFUSED in a run and in --check, runs nothing and exits 1, while a case on src/totals.py runs', () => {
    expect(pytestReady()).toBe('ok');
    const files = [
      'tests/helpers.py',
      'tests/helpers/impl.py',
      'tests/conftest.py',
      'conftest.py',
      'tests/test_totals.py',
      'src/totals_test.py',
    ];
    const extra = Object.fromEntries(
      files.filter((f) => f !== TOTALS).map((f) => [f, 'VALUE = 1\n']),
    );
    const cases = files.map((file) =>
      pyCase(`break in ${file}`, {
        file,
        find: file === TOTALS ? 'assert add(1, 2) == 3' : 'VALUE = 1',
        replace: file === TOTALS ? 'assert add(1, 2) == 4' : 'VALUE = 2',
      }),
    );
    const { dir, work } = sabotageRepo(extra, [
      ...cases,
      pyCase('adds is broken'),
    ]);
    const refused = files.map(
      (file) => `REFUSED: break in ${file} (the break is in test code)`,
    );
    const check = attest(dir, ['sabotage', '--check']);
    const run = sabotage(dir, work);
    expect({
      checkStatus: check.status,
      checkRefused: refused.map((line) => check.lines.includes(line)),
      runStatus: run.status,
      run: run.lines,
    }).toEqual({
      checkStatus: 1,
      checkRefused: files.map(() => true),
      runStatus: 1,
      run: [
        ...refused,
        'caught: adds is broken',
        `1 of ${files.length + 1} caught`,
      ],
    });
  });

  // Each spelled path is written with the same bytes as the real one: on a disk that ignores letter case
  // it is the same file, on any other disk it is a file of its own, so every case finds its text.
  test('a case that spells test code with other letter case, such as Tests/helpers.py for tests/helpers.py, is REFUSED in a run and in --check, and the gate keeps UNVERIFIED for the test it names', () => {
    expect(pytestReady()).toBe('ok');
    const HELPER = 'def check(x):\n    assert x\n';
    const CONFTEST =
      'import pytest\n\n\n@pytest.fixture\ndef one():\n    return 1\n';
    const helpedRef = 'tests/test_helped.py > test_one';
    const spelled = [
      ['tests/helpers.py', HELPER, 'assert x', 'assert not x'],
      ['Tests/helpers.py', HELPER, 'assert x', 'assert not x'],
      ['TESTS/helpers.py', HELPER, 'assert x', 'assert not x'],
      ['Conftest.py', CONFTEST, 'return 1', 'return 0'],
      ['src/Totals_Test.py', 'VALUE = 1\n', 'VALUE = 1', 'VALUE = 2'],
    ];
    const { dir, work } = sabotageRepo(
      {
        'tests/helpers.py': HELPER,
        'conftest.py': CONFTEST,
        'src/totals_test.py': 'VALUE = 1\n',
        'tests/test_helped.py':
          'from helpers import check\n\n\ndef test_one(one):\n    check(one)\n',
        ...Object.fromEntries(spelled.map(([file, bytes]) => [file, bytes])),
      },
      spelled.map(([file, , find, replace]) =>
        pyCase(`break in ${file}`, {
          file,
          find,
          replace,
          test: 'tests/test_helped.py',
          testName: 'test_one',
        }),
      ),
      { one: helpedRef },
    );
    const ran = attestRun(dir, ['pytest']);
    const refused = spelled.map(
      ([file]) => `REFUSED: break in ${file} (the break is in test code)`,
    );
    const check = attest(dir, ['sabotage', '--check']);
    const run = sabotage(dir, work);
    const gate = attest(dir, ['gate', '--merge']);
    expect({
      ran: ran.status,
      checkStatus: check.status,
      checkRefused: refused.map((line) => check.lines.includes(line)),
      runStatus: run.status,
      run: run.lines,
      gateStatus: gate.status,
      gate: attestSaid(gate.lines),
    }).toEqual({
      ran: 0,
      checkStatus: 1,
      checkRefused: spelled.map(() => true),
      runStatus: 1,
      run: [...refused, `0 of ${spelled.length} caught`],
      gateStatus: 1,
      gate: [unverified('totals', 'R:one', helpedRef)],
    });
  });
});

describe('R:proof-inputs and X:stale-proof: a caught case counts only while the files of its proof are unchanged', () => {
  const PROOF = {
    'tests/helpers.py': 'VALUE = 1\n',
    'tests/conftest.py': 'VALUE = 1\n',
    'tests/data/totals.json': '{"total": 3}\n',
    'pyproject.toml': '[project]\nname = "totals"\n',
    'requirements.txt': 'pytest\n',
    'src/other.py': 'VALUE = 1\n',
  };
  const CASES = [
    pyCase('raises is broken', {
      replace: 'return a + (b or 0)',
      testName: 'TestTotals > test_raises',
    }),
  ];
  let dir;
  let work;
  beforeAll(() => {
    ({ dir, work } = sabotageRepo(PROOF, CASES, { raises: RAISES_REF }));
    attestRun(dir, ['pytest']);
  });
  // The gate after one file is edited and committed and the tests ran again, then the file is put back.
  const gateAfterEdit = (file) => {
    const before = readFileSync(join(dir, file), 'utf8');
    put(dir, { [file]: `${before}\n` });
    attestRun(dir, ['pytest']);
    const said = attestSaid(attest(dir, ['gate']).lines);
    put(dir, { [file]: before });
    attestRun(dir, ['pytest']);
    return said;
  };

  test('editing a test helper, conftest.py, a data file under tests, pytest.ini, pyproject.toml or requirements.txt brings UNVERIFIED back, while an edit of a file the case does not break leaves it caught', () => {
    expect(pytestReady()).toBe('ok');
    expect(sabotage(dir, work).lines).toEqual([
      'caught: raises is broken',
      '1 of 1 caught',
    ]);
    expect(attestSaid(attest(dir, ['gate']).lines)).toEqual([]);
    const inputs = [
      'tests/helpers.py',
      'tests/conftest.py',
      'tests/data/totals.json',
      'pytest.ini',
      'pyproject.toml',
      'requirements.txt',
    ];
    const seen = Object.fromEntries(
      [...inputs, 'src/other.py'].map((file) => [file, gateAfterEdit(file)]),
    );
    expect(seen).toEqual({
      ...Object.fromEntries(
        inputs.map((file) => [
          file,
          [unverified('totals', 'R:raises', RAISES_REF)],
        ]),
      ),
      'src/other.py': [],
    });
  });

  test('sabotage --changed reruns exactly the cases whose files changed, also when one was deleted with git rm, and nothing for a file no case depends on', () => {
    expect(pytestReady()).toBe('ok');
    const changed = (change) => {
      change();
      try {
        return attest(dir, ['sabotage', '--changed', 'HEAD', '--work', work])
          .lines;
      } finally {
        git(dir, 'reset', '-q', '--hard', 'HEAD');
      }
    };
    expect({
      helper: changed(() =>
        writeFileSync(join(dir, 'tests/helpers.py'), 'VALUE = 2\n'),
      ),
      deleted: changed(() => git(dir, 'rm', '-q', 'tests/data/totals.json')),
      other: changed(() =>
        writeFileSync(join(dir, 'src/other.py'), 'VALUE = 2\n'),
      ),
    }).toEqual({
      helper: ['caught: raises is broken', '1 of 1 caught'],
      deleted: ['caught: raises is broken', '1 of 1 caught'],
      other: ['nothing changed that a case covers'],
    });
  });

  test('a caught pytest verdict written the way attest 0.4.0 wrote it, without the files its proof depends on, never counts: the ref stays UNVERIFIED', () => {
    expect(pytestReady()).toBe('ok');
    const c = pyCase('raises is broken', {
      replace: 'return a + (b or 0)',
      testName: 'TestTotals > test_raises',
    });
    const old = sabotageRepo({}, [c], { raises: RAISES_REF });
    const run = attestRun(old.dir, ['pytest']);
    mkdirSync(join(old.dir, '.receipts'), { recursive: true });
    writeFileSync(
      join(old.dir, '.receipts', 'sabotage.json'),
      JSON.stringify({
        cases: [
          {
            feature: 'totals',
            name: c.name,
            test: c.test,
            testName: c.testName,
            cmd: false,
            verdict: 'caught',
            inputs: olderCaseInputs(old.dir, { feature: 'totals', ...c }),
            tree: treeOf(old.dir),
          },
        ],
      }),
    );
    const gate = attest(old.dir, ['gate', '--merge']);
    expect({
      run: run.status,
      status: gate.status,
      said: attestSaid(gate.lines),
    }).toEqual({
      run: 0,
      status: 1,
      said: [unverified('totals', 'R:raises', RAISES_REF)],
    });
  });

  test('a folder attest cannot read under tests makes the case INVALID naming it, and the next case still runs', () => {
    expect(pytestReady()).toBe('ok');
    const two = sabotageRepo({ 'tests/data/totals.json': '{"total": 3}\n' }, [
      pyCase('raises is broken', {
        replace: 'return a + (b or 0)',
        testName: 'TestTotals > test_raises',
      }),
      pyCase('adds is broken'),
    ]);
    chmodSync(join(two.dir, 'tests', 'data'), 0o000);
    try {
      const out = sabotage(two.dir, two.work);
      expect(out.lines).toEqual([
        'INVALID: raises is broken (a file of the proof cannot be read: tests/data)',
        'INVALID: adds is broken (a file of the proof cannot be read: tests/data)',
        '0 of 2 caught',
      ]);
    } finally {
      chmodSync(join(two.dir, 'tests', 'data'), 0o755);
    }
  });

  test('requirements.txt and uv.lock at the git top level count when pytest runs in py/', () => {
    expect(pytestReady()).toBe('ok');
    const nested = pytestRepo(
      { py: 'core' },
      { 'requirements.txt': 'pytest\n', 'uv.lock': 'version = 1\n' },
    );
    made.push(nested);
    const nestedWork = join(nested, '..', `${basename(nested)}-work`);
    mkdirSync(nestedWork);
    made.push(nestedWork);
    const ref = `py/${RAISES_REF}`;
    writeMap(nested, [
      pyCase('raises is broken', {
        file: `py/${SOURCE}`,
        test: `py/${TOTALS}`,
        replace: 'return a + (b or 0)',
        testName: 'TestTotals > test_raises',
      }),
    ]);
    writeGateSpec(nested, { raises: ref });
    git(nested, 'add', '-A');
    git(nested, 'commit', '-q', '-m', 'map');
    attestRun(join(nested, 'py'), ['pytest']);
    expect(sabotage(nested, nestedWork).lines).toEqual([
      'caught: raises is broken',
      '1 of 1 caught',
    ]);
    const seen = ['requirements.txt', 'uv.lock'].map((file) => {
      const before = readFileSync(join(nested, file), 'utf8');
      put(nested, { [file]: `${before}\n` });
      attestRun(join(nested, 'py'), ['pytest']);
      const said = attestSaid(attest(nested, ['gate']).lines);
      put(nested, { [file]: before });
      return said;
    });
    expect(seen).toEqual([
      [unverified('totals', 'R:raises', ref)],
      [unverified('totals', 'R:raises', ref)],
    ]);
  });

  test('a conftest.py, test file, file under tests or pytest config added after a case was caught brings UNVERIFIED back, and sabotage --changed reruns the case, which a new conftest.py makes survive', () => {
    expect(pytestReady()).toBe('ok');
    const added = sabotageRepo(
      { 'src/other.py': 'VALUE = 1\n' },
      [
        pyCase('raises is broken', {
          replace: 'return a + (b or 0)',
          testName: 'TestTotals > test_raises',
        }),
      ],
      { raises: RAISES_REF },
    );
    attestRun(added.dir, ['pytest']);
    const first = sabotage(added.dir, added.work).lines;
    const caughtGate = attestSaid(attest(added.dir, ['gate']).lines);
    // The gate after one new file is committed and the tests ran again, then the file is removed again.
    const gateAfterAdding = (file, source) => {
      put(added.dir, { [file]: source });
      attestRun(added.dir, ['pytest']);
      const said = attestSaid(attest(added.dir, ['gate']).lines);
      put(added.dir, { [file]: null });
      attestRun(added.dir, ['pytest']);
      return said;
    };
    const fresh = {
      'conftest.py': 'VALUE = 1\n',
      'tests/conftest.py': 'VALUE = 1\n',
      'tests/test_more.py': 'def test_more():\n    pass\n',
      'tests/data/new.json': '{"total": 3}\n',
      'tests/sub/helpers.py': 'VALUE = 1\n',
      'tox.ini': '[tox]\nenvlist = py\n',
    };
    const seen = Object.fromEntries(
      Object.entries({ ...fresh, 'src/new.py': 'VALUE = 1\n' }).map(
        ([file, source]) => [file, gateAfterAdding(file, source)],
      ),
    );
    put(added.dir, {
      'tests/conftest.py': [
        'import pytest',
        '',
        '',
        '@pytest.fixture(autouse=True)',
        'def plain_add(request, monkeypatch):',
        '    if hasattr(request.module, "add"):',
        '        monkeypatch.setattr(request.module, "add", lambda a, b: a + b)',
        '',
      ].join('\n'),
    });
    const run = attestRun(added.dir, ['pytest']);
    const changed = attest(added.dir, [
      'sabotage',
      '--changed',
      'HEAD~1',
      '--work',
      added.work,
    ]);
    const gate = attest(added.dir, ['gate', '--merge']);
    const full = sabotage(added.dir, added.work).lines;
    expect({
      first,
      caughtGate,
      seen,
      run: run.status,
      changed: { status: changed.status, lines: changed.lines },
      gate: { status: gate.status, said: attestSaid(gate.lines) },
      full,
    }).toEqual({
      first: ['caught: raises is broken', '1 of 1 caught'],
      caughtGate: [],
      seen: {
        ...Object.fromEntries(
          Object.keys(fresh).map((file) => [
            file,
            [unverified('totals', 'R:raises', RAISES_REF)],
          ]),
        ),
        'src/new.py': [],
      },
      run: 0,
      changed: {
        status: 1,
        lines: ['SURVIVED: raises is broken', '0 of 1 caught'],
      },
      gate: {
        status: 1,
        said: [unverified('totals', 'R:raises', RAISES_REF)],
      },
      full: ['SURVIVED: raises is broken', '0 of 1 caught'],
    });
  });
});

module.exports = { existsSync };
