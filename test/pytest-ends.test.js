// How an attest run of real pytest ends when something goes wrong: collection errors, crashes, stops, a
// report attest cannot read, a file that changed during the run, the receipts lock, Ctrl-C, and the
// temporary folders. A stand-in pytest (test/support/pytest.js) edits the report only where real pytest
// cannot write such a report on purpose.
const { execFileSync, spawnSync } = require('child_process');
const {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, dirname, join } = require('path');
const { CLI, REPO, git, write } = require('./support/repo');
const { fakeSwift, stream, toText } = require('./support/swift');
const {
  COULD_NOT_WRITE,
  CUT_SHORT,
  INTERNAL_ERROR,
  NEEDS_GIT,
  PYTHON,
  RECEIPTS_PATH,
  STOPPED,
  STOPPED_AFTER,
  STOPPED_EARLY,
  alive,
  attest,
  attestRun,
  attestRunAsync,
  attestSaid,
  couldNotCollect,
  failedTest,
  gitStatus,
  namingTemp,
  notFound,
  notRun,
  outside,
  pause,
  put,
  pyEnv,
  pycacheUnder,
  pytestReady,
  pytestRepo,
  receiptsBytes,
  receiptsFile,
  receiptsOf,
  scratchTemp,
  staleRun,
  standInPytest,
  tempEntries,
  tempInside,
  testsIn,
  unreadable,
  until,
  writeGateSpec,
} = require('./support/pytest');

jest.setTimeout(300000);

const TOTALS = 'tests/test_totals.py';
const NAMES = 'tests/test_names.py';
const SOURCE = 'src/totals.py';
const ADDS_REF = `${TOTALS} > TestTotals > test_adds`;
const LOCK = ['.receipts', '.lock'];

const made = [];
const repo = (files = {}, projects) => {
  const dir = pytestRepo(projects, files);
  made.push(dir);
  return dir;
};
const scratch = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) {
    try {
      chmodSync(join(dir, '.receipts'), 0o755);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});
const pytest = (dir, args = [], options) =>
  attestRun(dir, ['pytest', ...args], options);
const gate = (dir, ...args) => attest(dir, ['gate', ...args]);
// A repository with one whole run already recorded, and the bytes of its receipts file.
const ranOnce = (files = {}) => {
  const dir = repo(files);
  expect(pytest(dir, [TOTALS, NAMES]).status).toBe(0);
  return { dir, before: receiptsBytes(dir) };
};
const plainCode = (dir, args = []) =>
  spawnSync(PYTHON, ['-m', 'pytest', '-p', 'no:cacheprovider', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: pyEnv({ PYTHONDONTWRITEBYTECODE: '1' }),
  }).status;
const noPytestPython = () => {
  const venv = scratch('attest-no-pytest-');
  execFileSync(PYTHON, ['-m', 'venv', '--without-pip', venv]);
  return join(venv, 'bin', 'python');
};
const ended = (out, dir, before) => ({
  status: out.status,
  said: attestSaid(out.lines),
  kept:
    before === null
      ? receiptsBytes(dir) === null
      : receiptsBytes(dir).equals(before),
});

describe('R:collect-error and X:partial-run: pytest could not collect a file', () => {
  test('a test file with a syntax error shows pytest’s collection error, then the could not collect line, exit 2, receipts as they were', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    put(dir, { 'tests/test_broken.py': 'def broken(:\n    pass\n' });
    const out = pytest(dir);
    expect({
      ...ended(out, dir, before),
      pytestSaid: out.lines.some((l) =>
        l.startsWith('ERROR tests/test_broken.py'),
      ),
    }).toEqual({
      status: 2,
      said: [couldNotCollect('tests/test_broken.py')],
      kept: true,
      pytestSaid: true,
    });
  });

  test('with --continue-on-collection-errors the other tests run, the same line prints, exit 1, and no receipts are written', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    put(dir, { 'tests/test_broken.py': 'def broken(:\n    pass\n' });
    const out = pytest(dir, ['--continue-on-collection-errors']);
    expect({
      ...ended(out, dir, before),
      ran: out.lines.some((l) =>
        /^=+ 12 passed, 1 skipped, 1 error in \d+\.\d+s =+$/.test(l),
      ),
    }).toEqual({
      status: 1,
      said: [couldNotCollect('tests/test_broken.py')],
      kept: true,
      ran: true,
    });
  });

  test('with two broken files the line names the first in byte order, and a broken conftest.py in a subfolder is named by the path pytest reports', () => {
    expect(pytestReady()).toBe('ok');
    const two = repo({
      'tests/b_test.py': 'def broken(:\n    pass\n',
      'tests/a_test.py': 'def broken(:\n    pass\n',
    });
    const sub = repo({
      'tests/sub/conftest.py': 'raise ImportError("nope")\n',
      'tests/sub/test_sub.py':
        'def test_sub():\n    total = 1\n    assert total == 1\n',
    });
    const seen = [two, sub].map((dir) => ended(pytest(dir), dir, null));
    expect(seen).toEqual([
      { status: 2, said: [couldNotCollect('tests/a_test.py')], kept: true },
      { status: 2, said: [couldNotCollect('tests/sub')], kept: true },
    ]);
  });
});

describe('R:cut-short: pytest stopped before the run ended', () => {
  const STOPS = {
    'tests/test_stops.py': [
      'import pytest',
      '',
      '',
      'def test_interrupt():',
      '    raise KeyboardInterrupt',
      '',
      '',
      'def test_exit():',
      '    pytest.exit("stop")',
      '',
      '',
      'def test_exit_zero():',
      '    pytest.exit("stop", returncode=0)',
      '',
      '',
      'def test_fails():',
      '    total = 1',
      '    assert total == 2',
      '',
    ].join('\n'),
  };

  test('a test that raises KeyboardInterrupt or calls pytest.exit prints the stopped before the run ended line, exits with pytest’s code (2), and writes no receipts', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce(STOPS);
    const seen = ['test_interrupt', 'test_exit'].map((name) =>
      ended(pytest(dir, [`tests/test_stops.py::${name}`]), dir, before),
    );
    expect(seen).toEqual([
      { status: 2, said: [CUT_SHORT], kept: true },
      { status: 2, said: [CUT_SHORT], kept: true },
    ]);
  });

  test('pytest.exit with returncode 0 prints the same line and exits 1; -x where a test calls pytest.exit before any failure prints the same line and writes nothing', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce(STOPS);
    const seen = [
      ['tests/test_stops.py::test_exit_zero'],
      [
        '-x',
        'tests/test_stops.py::test_exit',
        'tests/test_stops.py::test_fails',
      ],
    ].map((args) => ended(pytest(dir, args), dir, before));
    expect(seen).toEqual([
      { status: 1, said: [CUT_SHORT], kept: true },
      { status: 2, said: [CUT_SHORT], kept: true },
    ]);
  });

  test('pytest --pdb with a failing test and standard input at end of file prints the same line, exit 2', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce(STOPS);
    const out = pytest(dir, ['--pdb', 'tests/test_stops.py::test_fails'], {
      input: '',
    });
    expect(ended(out, dir, before)).toEqual({
      status: 2,
      said: [CUT_SHORT],
      kept: true,
    });
  });

  test('a KeyboardInterrupt raised while a test module is imported during collection prints the same line, exit 2', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    put(dir, { 'tests/test_import_stop.py': 'raise KeyboardInterrupt\n' });
    expect(ended(pytest(dir), dir, before)).toEqual({
      status: 2,
      said: [CUT_SHORT],
      kept: true,
    });
  });

  test('pytest --sw with a failing first test, and a conftest.py that sets session.shouldstop after the second test, give a partial run with the receipts of the tests that ended', () => {
    expect(pytestReady()).toBe('ok');
    const AB = {
      'tests/test_ab.py':
        'def test_a():\n    total = 1\n    assert total == 2\n\n\ndef test_b():\n    total = 2\n    assert total == 2\n\n\ndef test_c():\n    total = 3\n    assert total == 3\n',
    };
    const sw = repo(AB);
    const swOut = pytest(sw, ['--sw', 'tests/test_ab.py']);
    const stop = repo({
      ...AB,
      'tests/conftest.py': [
        'seen = []',
        '',
        '',
        'def pytest_runtest_logfinish(nodeid, location):',
        '    seen.append(nodeid)',
        '',
        '',
        'def pytest_runtest_teardown(item, nextitem):',
        '    if item.name == "test_b":',
        '        item.session.shouldstop = "enough"',
        '',
      ].join('\n'),
    });
    const stopOut = pytest(stop, ['tests/test_ab.py']);
    expect([
      {
        status: swOut.status,
        said: attestSaid(swOut.lines),
        names: testsIn(receiptsOf(sw), 'tests/test_ab.py').map((t) => [
          t.name,
          t.outcome,
        ]),
      },
      {
        status: stopOut.status,
        said: attestSaid(stopOut.lines),
        names: testsIn(receiptsOf(stop), 'tests/test_ab.py').map((t) => [
          t.name,
          t.outcome,
        ]),
      },
    ]).toEqual([
      { status: 1, said: [], names: [['test_a', 'failed']] },
      {
        status: 1,
        said: [],
        names: [
          ['test_a', 'failed'],
          ['test_b', 'passed'],
        ],
      },
    ]);
  });
});

describe('R:stopped-early: pytest stopped before any test ran', () => {
  test('python -m pytest where pytest is not installed shows python’s own error, then the stopped before any test ran line, exit 1', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const python = noPytestPython();
    const out = attestRun(dir, [python, '-m', 'pytest']);
    expect({
      ...ended(out, dir, before),
      pythonSaid: out.lines.includes(`${python}: No module named pytest`),
    }).toEqual({
      status: 1,
      said: [STOPPED_EARLY],
      kept: true,
      pythonSaid: true,
    });
  });

  test('an unknown option shows pytest’s usage error, then the same line, exit 4; a conftest.py that raises ImportError gives the same line with pytest’s exit code', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const nope = pytest(dir, ['--nope']);
    put(dir, { 'conftest.py': 'raise ImportError("top")\n' });
    const conf = pytest(dir);
    expect([
      {
        ...ended(nope, dir, before),
        usage: nope.lines.includes(
          'pytest: error: unrecognized arguments: --nope',
        ),
      },
      ended(conf, dir, before),
    ]).toEqual([
      { status: 4, said: [STOPPED_EARLY], kept: true, usage: true },
      { status: plainCode(dir), said: [STOPPED_EARLY], kept: true },
    ]);
    expect(conf.status).not.toBe(0);
  });

  test('a pytest that is not on the PATH, typed bare or by a path, prints the not found line as the only output, exit 127, receipts byte for byte as before', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    // A PATH with node and the system tools only: no pytest anywhere on it.
    const bin = scratch('attest-node-only-');
    symlinkSync(process.execPath, join(bin, 'node'));
    const env = { PATH: `${bin}:/usr/bin:/bin` };
    expect(existsSync('/usr/bin/pytest') || existsSync('/bin/pytest')).toBe(
      false,
    );
    const seen = ['pytest', './nowhere/bin/pytest'].map((command) => {
      const out = attestRun(dir, [command], { env });
      return {
        status: out.status,
        lines: out.lines,
        kept: receiptsBytes(dir).equals(before),
      };
    });
    expect(seen).toEqual([
      { status: 127, lines: [notFound('pytest')], kept: true },
      { status: 127, lines: [notFound('./nowhere/bin/pytest')], kept: true },
    ]);
  });
});

describe('R:internal-error: pytest ends with an internal error', () => {
  test('a conftest.py hook that raises in pytest_runtest_logfinish of the last test prints the internal error line, exit 3, receipts as they were', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    put(dir, {
      'tests/conftest.py':
        'def pytest_runtest_logfinish(nodeid, location):\n    if nodeid.endswith("test_name[g > h]"):\n        raise RuntimeError("boom")\n',
    });
    const out = pytest(dir, [TOTALS, NAMES]);
    expect({
      ...ended(out, dir, before),
      pytestSaid: out.lines.some((l) => l.startsWith('INTERNALERROR>')),
    }).toEqual({
      status: 3,
      said: [INTERNAL_ERROR],
      kept: true,
      pytestSaid: true,
    });
  });
});

describe('R:stale-run and X:stale-proof: a file of the tree changed while the tests ran', () => {
  const TOUCH = (file) =>
    [
      'from pathlib import Path',
      '',
      '',
      'def test_touch():',
      `    path = Path(__file__).resolve().parents[1] / "${file}"`,
      '    path.write_bytes(path.read_bytes())',
      '    total = 1',
      '    assert total == 1',
      '',
    ].join('\n');

  test('a test that rewrites a source file with the same bytes gives STALE RUN naming that file, exit 1, no receipts written', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce({ 'tests/test_touch.py': TOUCH(SOURCE) });
    const sourceBefore = readFileSync(join(dir, SOURCE));
    const out = pytest(dir);
    expect({
      ...ended(out, dir, before),
      sourceKept: readFileSync(join(dir, SOURCE)).equals(sourceBefore),
    }).toEqual({
      status: 1,
      said: [staleRun(SOURCE)],
      kept: true,
      sourceKept: true,
    });
  });

  test('files git does not track never cause STALE RUN: .pytest_cache, a .coverage file, an htmlcov folder, a new file, and receipts written by another attest command during the run', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      '.gitignore': '.pytest_cache/\n.coverage\nhtmlcov/\n',
      'price.test.js': "test('kept', () => expect(1).toBe(1));\n",
      'tests/test_writes.py': [
        'import json',
        'import os',
        'import subprocess',
        'from pathlib import Path',
        '',
        'ROOT = Path(__file__).resolve().parents[1]',
        '',
        '',
        'def test_writes():',
        '    (ROOT / ".coverage").write_text("data")',
        '    (ROOT / "htmlcov").mkdir(exist_ok=True)',
        '    (ROOT / "htmlcov" / "index.html").write_text("<p>")',
        '    (ROOT / "made.txt").write_text("new")',
        '    events = ROOT / ".receipts" / "events"',
        '    events.mkdir(parents=True, exist_ok=True)',
        '    import hashlib',
        '    sha = hashlib.sha1((ROOT / "price.test.js").read_bytes()).hexdigest()',
        '    (events / "jest.jsonl").write_text(json.dumps({"file": "price.test.js", "names": ["kept"], "sha1": sha, "status": "passed", "failing": False, "assertions": 1, "layers": []}) + "\\n")',
        '    done = subprocess.run(["node", os.environ["ATTEST_CLI"], "collect"], cwd=ROOT)',
        '    assert done.returncode == 0',
        '',
      ].join('\n'),
    });
    const out = pytest(dir, ['tests/test_writes.py'], {
      env: { ATTEST_CLI: CLI },
    });
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      keys: Object.keys(receiptsOf(dir) ?? {}).sort(),
    }).toEqual({
      status: 0,
      said: [],
      keys: ['price.test.js', 'tests/test_writes.py'],
    });
  });

  test('a test that rewrites a tracked coverage.xml gives STALE RUN on every run until attest.json lists it under tree.ignore', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'coverage.xml': '<coverage/>\n',
      'tests/test_touch.py': TOUCH('coverage.xml'),
    });
    const runs = [1, 2].map(() => attestSaid(pytest(dir).lines));
    put(dir, {
      'attest.json': JSON.stringify({
        tree: {
          ignore: ['spec/', 'docs/', `${'.receipts'}/`, '*.md', 'coverage.xml'],
        },
      }),
    });
    const ignored = pytest(dir);
    expect({
      runs,
      ignored: { status: ignored.status, said: attestSaid(ignored.lines) },
    }).toEqual({
      runs: [[staleRun('coverage.xml')], [staleRun('coverage.xml')]],
      ignored: { status: 0, said: [] },
    });
  });

  test('a file edited while attest waits for the receipts lock after the tests ended gives STALE RUN naming it, exit 1, receipts as they were', async () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    writeFileSync(join(dir, ...LOCK), 'held by another command');
    const { done, text } = attestRunAsync(dir, ['pytest', TOTALS, NAMES]);
    const finished = await until(() => /\d+ passed/.test(text()), 60000);
    await pause(500);
    writeFileSync(
      join(dir, SOURCE),
      `${readFileSync(join(dir, SOURCE), 'utf8')}\n# edited\n`,
    );
    rmSync(join(dir, ...LOCK));
    const out = await done;
    expect({
      finished,
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      finished: true,
      status: 1,
      said: [staleRun(SOURCE)],
      kept: true,
    });
  });
});

describe('R:unreadable, W:receipts:torn-line and X:hostile-input: a report attest cannot read writes nothing', () => {
  let stand;
  beforeAll(() => {
    stand = standInPytest();
  });
  afterAll(() => stand.cleanup());
  const FREE = 'tests/test_totals.py::test_free';

  const withEdits = (edits, args = [TOTALS, NAMES]) => {
    const { dir, before } = ranOnce();
    stand.set({ edits });
    const out = pytest(dir, args, { env: stand.env });
    const reports = stand.reports();
    return { out, dir, before, report: reports.at(-1) };
  };

  test('a report whose last line is cut prints line N is not JSON, exit 1, receipts byte for byte as before; a receipts.json that is itself torn prints INVALID at the gate', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir, before, report } = withEdits([{ kind: 'tear' }]);
    expect(report.report).not.toBe(null);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [unreadable(`line ${report.note.tornLine} is not JSON`)],
      kept: true,
    });
    writeFileSync(
      receiptsFile(dir),
      before.subarray(0, Math.floor(before.length / 2)),
    );
    writeGateSpec(dir, { adds: ADDS_REF });
    expect(gate(dir).lines).toEqual([`INVALID ${RECEIPTS_PATH}: malformed`]);
  });

  test('a report of another version prints unknown version', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir, before, report } = withEdits([
      { kind: 'version', value: 1 },
    ]);
    expect(report.note.versioned).toBe(true);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [unreadable('unknown version 1')],
      kept: true,
    });
  });

  test('a record kind attest does not know prints its kind and line', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir, before, report } = withEdits([
      {
        kind: 'insertAfter',
        nodeid: FREE,
        record: { version: 0, kind: 'mystery' },
      },
    ]);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [
        unreadable(
          `unknown record kind mystery on line ${report.note.insertedLine}`,
        ),
      ],
      kept: true,
    });
  });

  test('a known record without a field attest reads, or with a value of the wrong type, prints the line and the field', () => {
    expect(pytestReady()).toBe('ok');
    const seen = ['dropField', 'wrongType'].map((kind) => {
      const { out, dir, before, report } = withEdits([{ kind, nodeid: FREE }]);
      return {
        kind,
        ...ended(out, dir, before),
        expected: [
          unreadable(
            `line ${report.note.fieldLine} is missing ${report.note.field}`,
          ),
        ],
      };
    });
    expect(seen).toEqual(
      seen.map((s) => ({
        kind: s.kind,
        status: 1,
        said: s.expected,
        kept: true,
        expected: s.expected,
      })),
    );
  });

  test('a test whose start record is gone ended without starting', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir, before } = withEdits([
      { kind: 'dropStart', nodeid: FREE },
    ]);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [unreadable(`${FREE} ended without starting`)],
      kept: true,
    });
  });

  test('a report with no end of session prints no end of session', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir, before } = withEdits([{ kind: 'dropLast' }]);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [unreadable('no end of session')],
      kept: true,
    });
  });

  test('with several problems the first reason in the rule order wins, not the first line', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir, before, report } = withEdits([
      { kind: 'dropField', nodeid: FREE },
      {
        kind: 'insertAfter',
        nodeid: 'tests/test_names.py::test_name[c/d]',
        record: { version: 0, kind: 'mystery' },
      },
    ]);
    expect(report.note.fieldLine < report.note.insertedLine).toBe(true);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [
        unreadable(
          `unknown record kind mystery on line ${report.note.insertedLine}`,
        ),
      ],
      kept: true,
    });
  });

  test('fields attest does not know are ignored and receipts are written as usual', () => {
    expect(pytestReady()).toBe('ok');
    const { out, dir } = withEdits([{ kind: 'unknownFields' }]);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      adds: testsIn(receiptsOf(dir), TOTALS).find((t) => t.name === 'test_adds')
        ?.assertions,
    }).toEqual({ status: 0, said: [], adds: 2 });
  });

  test('a test that calls os._exit(1) ends the run with the started and did not end line naming it, receipts byte for byte as before, and they still count at the gate', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce({
      'tests/test_crash.py':
        'import os\n\n\ndef test_crash():\n    os._exit(1)\n',
    });
    const out = pytest(dir);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [
        unreadable(
          'these tests started and did not end: tests/test_crash.py::test_crash',
        ),
      ],
      kept: true,
    });
    writeGateSpec(dir, { adds: ADDS_REF });
    expect(attestSaid(gate(dir).lines)).toEqual([]);
  });

  test('a conftest.py hook that makes test_free end after setup and teardown with no call and no skip prints ended without running, and no receipt says passed', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/conftest.py': [
        'import pytest',
        'from _pytest.runner import call_and_report',
        '',
        '',
        '@pytest.hookimpl(tryfirst=True)',
        'def pytest_runtest_protocol(item, nextitem):',
        '    if item.name != "test_free":',
        '        return None',
        '    item.ihook.pytest_runtest_logstart(nodeid=item.nodeid, location=item.location)',
        '    call_and_report(item, "setup", log=True)',
        '    call_and_report(item, "teardown", log=True, nextitem=nextitem)',
        '    item.ihook.pytest_runtest_logfinish(nodeid=item.nodeid, location=item.location)',
        '    return True',
        '',
      ].join('\n'),
    });
    put(dir, {
      [TOTALS]: readFileSync(join(dir, TOTALS), 'utf8').replace(
        'assert add(0, 0) == 0',
        'assert add(0, 0) == 1',
      ),
    });
    const out = pytest(dir);
    expect(ended(out, dir, null)).toEqual({
      status: 1,
      said: [
        unreadable('tests/test_totals.py::test_free ended without running'),
      ],
      kept: true,
    });
  });
});

describe('R:outside-repo and X:hostile-input: a test file outside this repository', () => {
  test('a test file reached through another spelling of the repository path gets its normal key, never one with ../', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    let alias = dir.startsWith('/private/var/')
      ? dir.slice('/private'.length)
      : null;
    if (!alias) {
      alias = join(scratch('attest-alias-'), 'link');
      symlinkSync(dir, alias);
    }
    const out = attestRun(alias, ['pytest']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      keys: Object.keys(receiptsOf(dir) ?? {}).sort(),
    }).toEqual({ status: 0, said: [], keys: [NAMES, TOTALS] });
  });

  test('a test file outside the git top level writes no receipts and names the node id and its path, exit 1', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const elsewhere = scratch('attest-elsewhere-');
    writeFileSync(
      join(elsewhere, 'test_x.py'),
      'def test_x():\n    total = 1\n    assert total == 1\n',
    );
    const out = pytest(dir, [join(elsewhere, 'test_x.py')]);
    const nodeid = `../${basename(elsewhere)}/test_x.py::test_x`;
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [outside(nodeid, join(elsewhere, 'test_x.py'))],
      kept: true,
    });
  });

  test('a test file inside a folder of the repository that holds a .git of its own counts as outside the repository', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const nested = join(dir, 'vendor', 'lib');
    mkdirSync(nested, { recursive: true });
    git(nested, 'init', '-q');
    write(
      nested,
      'test_lib.py',
      'def test_lib():\n    total = 1\n    assert total == 1\n',
    );
    git(nested, 'add', '-A');
    git(nested, 'commit', '-q', '-m', 'lib');
    const out = pytest(dir, ['vendor/lib/test_lib.py']);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [
        outside(
          'vendor/lib/test_lib.py::test_lib',
          join(nested, 'test_lib.py'),
        ),
      ],
      kept: true,
    });
  });

  test('a test file inside a git submodule counts as outside the repository', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const lib = scratch('attest-submodule-');
    git(lib, 'init', '-q');
    write(
      lib,
      'test_lib.py',
      'def test_lib():\n    total = 1\n    assert total == 1\n',
    );
    git(lib, 'add', '-A');
    git(lib, 'commit', '-q', '-m', 'lib');
    git(
      dir,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      '-q',
      lib,
      'vendor/lib',
    );
    git(dir, 'commit', '-q', '-m', 'submodule');
    const out = pytest(dir, ['vendor/lib/test_lib.py']);
    expect(ended(out, dir, before)).toEqual({
      status: 1,
      said: [
        outside(
          'vendor/lib/test_lib.py::test_lib',
          join(dir, 'vendor', 'lib', 'test_lib.py'),
        ),
      ],
      kept: true,
    });
  });

  test('on a disk that ignores letter case, a run started in a folder typed with other case gets the normal keys and no outside this repository line', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const typed = join(dirname(dir), basename(dir).toUpperCase());
    const cwd = existsSync(typed) ? typed : dir;
    const out = attestRun(cwd, ['pytest']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      keys: Object.keys(receiptsOf(dir) ?? {}).sort(),
    }).toEqual({ status: 0, said: [], keys: [NAMES, TOTALS] });
  });

  test('a file git does not track never proves the tracked file whose name differs only by letter case: on a disk that keeps case apart the tracked test stays NOT RUN, on a disk that ignores case the file renamed to other case is still the file git lists', () => {
    expect(pytestReady()).toBe('ok');
    const tracked = 'tests/test_case.py';
    const ref = `${tracked} > test_x`;
    const dir = repo({
      [tracked]: 'def test_x():\n    total = 1\n    assert total == 2\n',
    });
    const other = join(dir, 'tests', 'Test_case.py');
    const keepsCase = !existsSync(other);
    if (keepsCase)
      writeFileSync(
        other,
        'def test_x():\n    total = 1\n    assert total == 1\n',
      );
    else renameSync(join(dir, tracked), other);
    pytest(dir, ['tests/Test_case.py']);
    writeGateSpec(dir, { x: ref });
    const out = gate(dir);
    const seen = {
      tracked: testsIn(receiptsOf(dir), tracked),
      status: out.status,
      said: attestSaid(out.lines),
    };
    if (keepsCase)
      expect(seen).toEqual({
        tracked: [],
        status: 1,
        said: [notRun('totals', 'R:x', ref)],
      });
    else
      expect(seen).toEqual({
        tracked: [
          {
            id: 'tests/Test_case.py::test_x',
            suites: [],
            name: 'test_x',
            outcome: 'failed',
            failure: 'check',
            xfail: false,
            assertions: 0,
          },
        ],
        status: 1,
        said: [failedTest('totals', 'R:x', ref)],
      });
  });

  test('a report with a bad line from a run whose test file is also outside the repository prints only the not JSON line', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const stand = standInPytest({ edits: [{ kind: 'tear' }] });
    try {
      const elsewhere = scratch('attest-elsewhere-');
      writeFileSync(
        join(elsewhere, 'test_x.py'),
        'def test_x():\n    total = 1\n    assert total == 1\n',
      );
      const out = pytest(dir, [join(elsewhere, 'test_x.py')], {
        env: stand.env,
      });
      const [report] = stand.reports();
      expect(ended(out, dir, before)).toEqual({
        status: 1,
        said: [unreadable(`line ${report.note.tornLine} is not JSON`)],
        kept: true,
      });
    } finally {
      stand.cleanup();
    }
  });
});

describe('R:end-order: at most one attest line, the first that applies', () => {
  const TOUCH_AT_END =
    'from pathlib import Path\n\n\ndef pytest_sessionfinish(session):\n    path = Path(__file__).resolve().parents[1] / "src" / "totals.py"\n    path.write_bytes(path.read_bytes())\n';

  test('a collection error while a file also changed prints only the STALE RUN line', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    put(dir, {
      'tests/conftest.py': TOUCH_AT_END,
      'tests/test_broken.py': 'def broken(:\n    pass\n',
    });
    expect(ended(pytest(dir), dir, before)).toEqual({
      status: 1,
      said: [staleRun(SOURCE)],
      kept: true,
    });
  });

  test('a crash while a file changed prints only the STALE RUN line', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce({
      'tests/test_crash.py': [
        'import os',
        'from pathlib import Path',
        '',
        '',
        'def test_crash():',
        '    path = Path(__file__).resolve().parents[1] / "src" / "totals.py"',
        '    path.write_bytes(path.read_bytes())',
        '    os._exit(1)',
        '',
      ].join('\n'),
    });
    expect(ended(pytest(dir), dir, before)).toEqual({
      status: 1,
      said: [staleRun(SOURCE)],
      kept: true,
    });
  });

  test('a run with counting off that also cannot write receipts prints only the could not write line', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    chmodSync(join(dir, '.receipts'), 0o500);
    try {
      const out = pytest(dir, [], {
        env: { PYTEST_ADDOPTS: '--assert=plain' },
      });
      expect(ended(out, dir, before)).toEqual({
        status: 1,
        said: [
          `${COULD_NOT_WRITE}EACCES: permission denied, open '${join(dir, ...LOCK)}'`,
        ],
        kept: true,
      });
    } finally {
      chmodSync(join(dir, '.receipts'), 0o755);
    }
  });

  test('python without pytest prints only the stopped before any test ran line', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const out = attestRun(dir, [noPytestPython(), '-m', 'pytest']);
    expect(attestSaid(out.lines)).toEqual([STOPPED_EARLY]);
  });
});

describe('R:report-private: two private temporary folders per run, always removed', () => {
  const PEEK = {
    'tests/test_peek.py': [
      'import json',
      'import os',
      'import sys',
      '',
      '',
      'def test_peek():',
      '    tmp = os.environ["PEEK_TMP"]',
      '    seen = []',
      '    for name in sorted(os.listdir(tmp)):',
      '        path = os.path.join(tmp, name)',
      '        seen.append({',
      '            "dir": os.path.isdir(path),',
      '            "mode": os.stat(path).st_mode & 0o777,',
      '            "bytecode": os.path.realpath(path) == os.path.realpath(sys.pycache_prefix or "/nowhere"),',
      '        })',
      '    with open(os.environ["PEEK_OUT"], "w") as out:',
      '        json.dump(seen, out)',
      '    assert seen',
      '',
    ].join('\n'),
  };

  test('during a run two 0700 folders exist in the system temporary folder, one of them the bytecode folder; both are gone after the run and nothing but the receipts folder is new in the project', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo(PEEK);
    const temp = scratchTemp();
    made.push(temp);
    const peek = join(scratch('attest-peek-'), 'seen.json');
    const out = pytest(dir, ['tests/test_peek.py'], {
      env: { TMPDIR: temp, PEEK_TMP: temp, PEEK_OUT: peek },
    });
    expect(out.status).toBe(0);
    expect(
      JSON.parse(readFileSync(peek, 'utf8')).sort(
        (a, b) => a.bytecode - b.bytecode,
      ),
    ).toEqual([
      { dir: true, mode: 0o700, bytecode: false },
      { dir: true, mode: 0o700, bytecode: true },
    ]);
    expect({
      left: tempEntries(temp),
      status: gitStatus(dir),
      pycache: pycacheUnder(dir),
    }).toEqual({
      left: [],
      status: [`?? ${'.receipts'}/`, '!! .pytest_cache/'],
      pycache: [],
    });
  });

  test('both folders are gone after pytest is not installed, an unknown option, a collection error, a crash, pytest.exit and STALE RUN', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/test_crash.py':
        'import os\n\n\ndef test_crash():\n    os._exit(1)\n',
      'tests/test_exit.py':
        'import pytest\n\n\ndef test_exit():\n    pytest.exit("stop")\n',
      'tests/test_touch.py':
        'from pathlib import Path\n\n\ndef test_touch():\n    path = Path(__file__).resolve().parents[1] / "src" / "totals.py"\n    path.write_bytes(path.read_bytes())\n',
      'tests/broken_check.py': 'def broken(:\n    pass\n',
    });
    const python = noPytestPython();
    // Each run must end the way its state says, so a run that never started cannot pass for one that
    // cleaned up after itself.
    const runs = [
      [[python, '-m', 'pytest'], 1, STOPPED_EARLY],
      [['pytest', '--nope'], 4, STOPPED_EARLY],
      [
        ['pytest', 'tests/broken_check.py'],
        2,
        couldNotCollect('tests/broken_check.py'),
      ],
      [
        ['pytest', 'tests/test_crash.py'],
        1,
        unreadable(
          'these tests started and did not end: tests/test_crash.py::test_crash',
        ),
      ],
      [['pytest', 'tests/test_exit.py'], 2, CUT_SHORT],
      [['pytest', 'tests/test_touch.py'], 1, staleRun(SOURCE)],
    ];
    const seen = runs.map(([command]) => {
      const temp = scratchTemp();
      made.push(temp);
      const out = attestRun(dir, command, { env: { TMPDIR: temp } });
      return {
        command,
        status: out.status,
        said: attestSaid(out.lines),
        left: tempEntries(temp),
      };
    });
    expect(seen).toEqual(
      runs.map(([command, status, line]) => ({
        command,
        status,
        said: [line],
        left: [],
      })),
    );
  });

  test('kill -9 of attest during a run can leave its temporary folders behind: they hold only the plugin report and bytecode, and no file in them holds a receipt record', async () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce({
      'tests/test_sleeps.py':
        'import os\nimport time\n\n\ndef test_sleeps():\n    with open(os.environ["SLEEPER_PID"], "w") as out:\n        out.write(str(os.getpid()))\n    time.sleep(120)\n',
    });
    const temp = scratchTemp();
    made.push(temp);
    const pidFile = join(scratch('attest-pid-'), 'pid');
    const { child, done } = attestRunAsync(
      dir,
      ['pytest', 'tests/test_sleeps.py'],
      { env: { TMPDIR: temp, SLEEPER_PID: pidFile } },
    );
    const running = await until(
      () => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0,
      60000,
    );
    if (running) process.kill(child.pid, 'SIGKILL');
    await done;
    if (running) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
    // Every file left, by its path in the temporary folder with the random part of each folder name and the
    // bytecode file names left out, and every record any of them holds that has the shape of a receipt.
    const left = [];
    const walk = (at, rel) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        const name = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path, name);
        else left.push({ name, text: readFileSync(path, 'latin1') });
      }
    };
    walk(temp, '');
    const parsed = (text) => {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    };
    const receiptShaped = (r) =>
      r !== null &&
      typeof r === 'object' &&
      ['files', 'tests', 'assertions', 'sig'].some((k) => k in r);
    const records = (text) => [parsed(text), ...text.split('\n').map(parsed)];
    const shown = (name) =>
      name
        .replace(
          /^attest-bytecode-[^/]+\/.*\.pyc$/,
          'attest-bytecode-*/<bytecode>.pyc',
        )
        .replace(/^attest-run-[^/]+\//, 'attest-run-*/');
    const report = left.find(
      (f) => shown(f.name) === 'attest-run-*/report.jsonl',
    );
    expect({
      running,
      names: [...new Set(left.map((f) => shown(f.name)))].sort(),
      reportKinds: report
        ? [
            ...new Set(
              records(report.text)
                .filter(Boolean)
                .map((r) => r.kind),
            ),
          ]
            .filter(Boolean)
            .sort()
        : null,
      receiptRecords: left
        .filter((f) => records(f.text).some(receiptShaped))
        .map((f) => f.name),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      running: true,
      names: ['attest-bytecode-*/<bytecode>.pyc', 'attest-run-*/report.jsonl'],
      reportKinds: ['session-start', 'test-report', 'test-start'],
      receiptRecords: [],
      kept: true,
    });
  });

  test('with TMPDIR inside the repository, or a TMPDIR link that leads into it, the run starts nothing and says to set TMPDIR outside it', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const stand = standInPytest();
    try {
      const inside = join(dir, 'tmp');
      mkdirSync(inside);
      const link = join(scratch('attest-tmp-link-'), 'tmp');
      symlinkSync(inside, link);
      const seen = [inside, link].map((temp) => {
        const out = pytest(dir, [], { env: { ...stand.env, TMPDIR: temp } });
        return { status: out.status, lines: out.lines };
      });
      expect({
        seen,
        started: stand.started(),
        receipts: receiptsBytes(dir),
      }).toEqual({
        seen: [inside, link].map((temp) => ({
          status: 1,
          lines: [tempInside(temp)],
        })),
        started: [],
        receipts: null,
      });
    } finally {
      stand.cleanup();
    }
  });
});

describe('R:write-safe and W:receipts:stopped: the receipts lock and the write', () => {
  const lockOf = (dir) => join(dir, ...LOCK);
  const holdLock = (dir) => {
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(lockOf(dir), 'held by another command');
  };

  test('a lock another attest command holds for 10 seconds stops the run with the could not write line, although the tests passed', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    holdLock(dir);
    const started = Date.now();
    const out = pytest(dir, [TOTALS, NAMES]);
    expect({
      ...ended(out, dir, before),
      waitedTenSeconds: Date.now() - started >= 10000,
      lockLeft: readFileSync(lockOf(dir), 'utf8'),
    }).toEqual({
      status: 1,
      said: [
        `${COULD_NOT_WRITE}another attest command holds ${RECEIPTS_PATH.replace(/receipts\.json$/, '.lock')}`,
      ],
      kept: true,
      waitedTenSeconds: true,
      lockLeft: 'held by another command',
    });
  });

  test('new receipts replace the file by a rename: a reader holding the old file still has it whole, and no temporary file or lock is left', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const holder = scratch('attest-holder-');
    require('fs').linkSync(receiptsFile(dir), join(holder, 'old.json'));
    put(dir, {
      'tests/test_more.py':
        'from totals import add\n\n\ndef test_more():\n    assert add(2, 3) == 5\n',
    });
    const out = pytest(dir);
    expect({
      status: out.status,
      oldStillWhole: readFileSync(join(holder, 'old.json')).equals(before),
      newWritten: testsIn(receiptsOf(dir), 'tests/test_more.py').map(
        (t) => t.name,
      ),
      inFolder: readdirSync(join(dir, '.receipts')),
    }).toEqual({
      status: 0,
      oldStillWhole: true,
      newWritten: ['test_more'],
      inFolder: ['receipts.json'],
    });
  });

  test('a lock older than 60 seconds is taken over without a line, the receipts are written, and no lock is left', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    holdLock(dir);
    const old = (Date.now() - 120000) / 1000;
    utimesSync(lockOf(dir), old, old);
    const out = pytest(dir);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      written: testsIn(receiptsOf(dir), TOTALS).length,
      lock: existsSync(lockOf(dir)),
    }).toEqual({ status: 0, said: [], written: 8, lock: false });
  });

  test('a receipts folder that cannot be written prints the could not write line with the reason, exit 1, although pytest passed', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    chmodSync(join(dir, '.receipts'), 0o500);
    try {
      const out = pytest(dir, [TOTALS, NAMES]);
      expect(ended(out, dir, before)).toEqual({
        status: 1,
        said: [
          `${COULD_NOT_WRITE}EACCES: permission denied, open '${lockOf(dir)}'`,
        ],
        kept: true,
      });
    } finally {
      chmodSync(join(dir, '.receipts'), 0o755);
    }
  });

  test('a receipts.json cut in the middle is left byte for byte while the run shows pytest’s output and prints the could not write line with its reason, exit 1', () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    const torn = before.subarray(0, Math.floor(before.length / 2));
    writeFileSync(receiptsFile(dir), torn);
    const out = pytest(dir, [TOTALS, NAMES]);
    expect({
      ...ended(out, dir, torn),
      pytestSaid: out.lines.some((l) => /^=+ 12 passed, 1 skipped in/.test(l)),
    }).toEqual({
      status: 1,
      said: [`${COULD_NOT_WRITE}malformed`],
      kept: true,
      pytestSaid: true,
    });
  });

  test('two pytest runs on different files and a swift test run that end while another command holds the lock all land in receipts.json once it is released', async () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({}, { '.': 'core', swift: '../swift/core' });
    const fake = fakeSwift({ stream: toText(stream('full')) });
    try {
      holdLock(dir);
      const runs = [
        attestRunAsync(dir, ['pytest', TOTALS]),
        attestRunAsync(dir, ['pytest', NAMES]),
      ];
      const swift = require('child_process').spawn(
        'node',
        [CLI, 'run', '--', 'swift', 'test'],
        {
          cwd: join(dir, 'swift'),
          env: { ...pyEnv(), ...fake.env },
          stdio: 'ignore',
        },
      );
      const swiftDone = new Promise((r) => swift.on('close', r));
      const ready = await until(
        () =>
          runs.every((r) => /\d+ passed/.test(r.text())) &&
          fake.testCalls().length === 1,
        60000,
      );
      await pause(500);
      rmSync(lockOf(dir));
      const outs = await Promise.all(runs.map((r) => r.done));
      const swiftStatus = await swiftDone;
      const keys = Object.keys(receiptsOf(dir) ?? {}).sort();
      expect({
        ready,
        statuses: outs.map((o) => o.status),
        swiftStatus,
        pytestKeys: keys.filter((k) => k.endsWith('.py')),
        swiftKeys: keys.filter((k) => k.endsWith('.swift')).length,
        lock: existsSync(lockOf(dir)),
      }).toEqual({
        ready: true,
        statuses: [0, 0],
        swiftStatus: 0,
        pytestKeys: [NAMES, TOTALS],
        swiftKeys: 4,
        lock: false,
      });
    } finally {
      fake.cleanup();
    }
  });

  // The receipts file is a FIFO, so the write blocks on it until the test feeds it: the signal lands mid-write.
  const stopDuringWrite = async (signal, toGroup) => {
    const dir = repo();
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    execFileSync('mkfifo', [receiptsFile(dir)]);
    const { child, done } = attestRunAsync(dir, ['pytest']);
    const locked = await until(() => existsSync(lockOf(dir)), 60000);
    if (locked) process.kill(toGroup ? -child.pid : child.pid, signal);
    // A FIFO opens for writing only once attest opens it for reading, however long a busy machine takes. If attest
    // ends first, a reader of our own releases the pending open.
    const opening = require('fs').promises.open(receiptsFile(dir), 'w');
    const first = await Promise.race([
      opening.then((handle) => ({ handle })),
      done.then(() => ({})),
    ]);
    let fed = false;
    if (first.handle) {
      await first.handle.write(JSON.stringify({ files: {} }));
      await first.handle.close();
      fed = true;
    } else {
      const reader = openSync(
        receiptsFile(dir),
        constants.O_RDONLY | constants.O_NONBLOCK,
      );
      await (await opening).close();
      closeSync(reader);
    }
    // An attest that read the receipts file a second time would wait for ever: it is stopped and reads as hung.
    let hung;
    const out = await Promise.race([
      done,
      pause(120000).then(() => {
        hung = 'hung';
        process.kill(-child.pid, 'SIGKILL');
        return done;
      }),
    ]);
    // Reading the stand-in FIFO with no writer would block for ever, so only a file the run wrote is read.
    const replaced = require('fs').statSync(receiptsFile(dir)).isFile();
    return {
      locked,
      fed,
      status: hung ?? out.status,
      said: attestSaid(out.lines),
      written: replaced ? testsIn(receiptsOf(dir), TOTALS).length : 0,
      lock: existsSync(lockOf(dir)),
      others: readdirSync(join(dir, '.receipts')).filter(
        (n) => n !== 'receipts.json',
      ),
    };
  };
  const WRITE_FINISHED = {
    locked: true,
    fed: true,
    status: 130,
    said: [STOPPED_AFTER],
    written: 8,
    lock: false,
    others: [],
  };

  test('Ctrl-C during the receipts write lets the write finish, then prints the stopped after the receipts were written line, exit 130, and receipts.json holds the new results', async () => {
    expect(pytestReady()).toBe('ok');
    expect(await stopDuringWrite('SIGINT', true)).toEqual(WRITE_FINISHED);
  });

  test('kill -TERM of attest alone during the receipts write lets the write finish, then prints the stopped after the receipts were written line, exit 130, with no lock and no temporary file left', async () => {
    expect(pytestReady()).toBe('ok');
    expect(await stopDuringWrite('SIGTERM', false)).toEqual(WRITE_FINISHED);
  });
});

describe('R:stopped and W:receipts:stopped: Ctrl-C, SIGTERM and SIGHUP', () => {
  const SLEEPER = {
    'tests/test_sleeps.py': [
      'import os',
      'import time',
      '',
      '',
      'def test_sleeps():',
      '    with open(os.environ["SLEEPER_PID"], "w") as out:',
      '        out.write(str(os.getpid()))',
      '    time.sleep(120)',
      '',
    ].join('\n'),
  };

  const stopDuringRun = async (signal, toGroup) => {
    const { dir, before } = ranOnce(SLEEPER);
    const temp = scratchTemp();
    made.push(temp);
    const pidFile = join(scratch('attest-pid-'), 'pid');
    const { child, done } = attestRunAsync(
      dir,
      ['pytest', 'tests/test_sleeps.py'],
      {
        env: { TMPDIR: temp, SLEEPER_PID: pidFile },
      },
    );
    const running = await until(
      () => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0,
      60000,
    );
    const pid = Number(readFileSync(pidFile, 'utf8'));
    process.kill(toGroup ? -child.pid : child.pid, signal);
    const out = await done;
    await until(() => !alive(pid), 5000);
    return {
      running,
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      pytestAlive: alive(pid),
      left: tempEntries(temp),
    };
  };
  const STOPPED_RUN = {
    running: true,
    status: 130,
    said: [STOPPED],
    kept: true,
    pytestAlive: false,
    left: [],
  };

  test('Ctrl-C during the run stops pytest, prints the stopped line, exits 130, and leaves receipts and the temporary folder as they were', async () => {
    expect(pytestReady()).toBe('ok');
    expect(await stopDuringRun('SIGINT', true)).toEqual(STOPPED_RUN);
  });

  test('attest sets no time limit of its own: a test that sleeps for 30 seconds keeps attest and pytest running with no attest line, until Ctrl-C prints the stopped line and exits 130', async () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce(SLEEPER);
    const temp = scratchTemp();
    made.push(temp);
    const pidFile = join(scratch('attest-pid-'), 'pid');
    const { child, done, text } = attestRunAsync(
      dir,
      ['pytest', 'tests/test_sleeps.py'],
      { env: { TMPDIR: temp, SLEEPER_PID: pidFile } },
    );
    const running = await until(
      () => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0,
      60000,
    );
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await pause(30000);
    const waited = {
      attestAlive: alive(child.pid),
      pytestAlive: alive(pid),
      said: attestSaid(text().split('\n')),
    };
    // A run that already ended has no process group left to stop; the expectation below says how it ended.
    try {
      process.kill(-child.pid, 'SIGINT');
    } catch {}
    const out = await done;
    expect({
      running,
      waited,
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      running: true,
      waited: { attestAlive: true, pytestAlive: true, said: [] },
      status: 130,
      said: [STOPPED],
      kept: true,
    });
  });

  test('kill -TERM or -HUP of attest alone during a run gives the same stopped line and exit 130, with no pytest process and no temporary folder left', async () => {
    expect(pytestReady()).toBe('ok');
    expect([
      await stopDuringRun('SIGTERM', false),
      await stopDuringRun('SIGHUP', false),
    ]).toEqual([STOPPED_RUN, STOPPED_RUN]);
  });

  test('Ctrl-C while another attest command holds the receipts lock prints the stopped line, exit 130, and leaves that command’s lock alone', async () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce();
    writeFileSync(join(dir, ...LOCK), 'held by another command');
    const { child, done, text } = attestRunAsync(dir, [
      'pytest',
      TOTALS,
      NAMES,
    ]);
    const finished = await until(() => /\d+ passed/.test(text()), 60000);
    await pause(1000);
    process.kill(-child.pid, 'SIGINT');
    const out = await done;
    expect({
      finished,
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      lock: readFileSync(join(dir, ...LOCK), 'utf8'),
    }).toEqual({
      finished: true,
      status: 130,
      said: [STOPPED],
      kept: true,
      lock: 'held by another command',
    });
  });

  // A git first on PATH that, the first time attest asks it for the tracked files before pytest ran a test
  // (or after, once the test left its mark), leaves a mark and takes 10 seconds, so the test can press
  // Ctrl-C while attest reads the tree. The same Ctrl-C stops this git, as a terminal's would.
  const MARKS = {
    'tests/test_marks.py': [
      'import os',
      '',
      '',
      'def test_marks():',
      '    open(os.environ["RAN_MARK"], "w").close()',
      '    total = 1',
      '    assert total == 1',
      '',
    ].join('\n'),
  };
  const stopWhileReading = async (when) => {
    const { dir, before } = ranOnce(MARKS);
    const bin = scratch('attest-slow-git-');
    const marks = scratch('attest-marks-');
    const temp = scratchTemp();
    made.push(temp);
    const real = execFileSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
case " $* " in
  *" ls-files "*)
    if [ ! -e "$SLOW_GIT_MARK" ]; then
      if { [ "$SLOW_GIT_WHEN" = before ] && [ ! -e "$RAN_MARK" ]; } || { [ "$SLOW_GIT_WHEN" = after ] && [ -e "$RAN_MARK" ]; }; then
        : > "$SLOW_GIT_MARK"
        sleep 10
      fi
    fi
    ;;
esac
exec "${real}" "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const { child, done } = attestRunAsync(
      dir,
      ['pytest', 'tests/test_marks.py'],
      {
        env: {
          PATH: `${bin}:${pyEnv().PATH}`,
          SLOW_GIT_MARK: join(marks, 'reading'),
          SLOW_GIT_WHEN: when,
          RAN_MARK: join(marks, 'ran'),
          TMPDIR: temp,
        },
      },
    );
    const reading = await until(
      () => existsSync(join(marks, 'reading')),
      60000,
    );
    if (reading) process.kill(-child.pid, 'SIGINT');
    const out = await done;
    return {
      reading,
      status: out.status,
      said: attestSaid(out.lines),
      testRan: existsSync(join(marks, 'ran')),
      left: tempEntries(temp),
      kept: receiptsBytes(dir).equals(before),
    };
  };

  test('Ctrl-C while attest reads the tree before pytest runs a test prints the stopped line, exits 130, runs no test and leaves no temporary folder', async () => {
    expect(pytestReady()).toBe('ok');
    expect(await stopWhileReading('before')).toEqual({
      reading: true,
      status: 130,
      said: [STOPPED],
      testRan: false,
      left: [],
      kept: true,
    });
  });

  test('Ctrl-C while attest reads the tree after pytest ended prints the stopped line, exits 130, writes no receipts and leaves no temporary folder', async () => {
    expect(pytestReady()).toBe('ok');
    expect(await stopWhileReading('after')).toEqual({
      reading: true,
      status: 130,
      said: [STOPPED],
      testRan: true,
      left: [],
      kept: true,
    });
  });

  // A git first on PATH that, once pytest ran a test, dies of SIGINT on a tracked-files request (the first
  // one only, or every one), as a git does when a Ctrl-C lands before it left attest's process group.
  // Every such request is counted. The signal reaches that git alone, never attest.
  const killedGit = async (mode) => {
    const { dir, before } = ranOnce(MARKS);
    const bin = scratch('attest-killed-git-');
    const marks = scratch('attest-killed-marks-');
    const temp = scratchTemp();
    made.push(temp);
    const real = execFileSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
case " $* " in
  *" ls-files "*)
    if [ -e "$RAN_MARK" ]; then
      echo x >> "$GIT_CALLS"
      if [ "$GIT_KILLS" = always ] || [ ! -e "$GIT_KILLED" ]; then
        : > "$GIT_KILLED"
        kill -INT $$
      fi
    fi
    ;;
esac
exec "${real}" "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const filesBefore = readdirSync(join(dir, '.receipts')).sort();
    const { done } = attestRunAsync(
      dir,
      ['pytest', TOTALS, 'tests/test_marks.py'],
      {
        env: {
          PATH: `${bin}:${pyEnv().PATH}`,
          GIT_KILLS: mode,
          GIT_CALLS: join(marks, 'calls'),
          GIT_KILLED: join(marks, 'killed'),
          RAN_MARK: join(marks, 'ran'),
          TMPDIR: temp,
        },
      },
    );
    const out = await done;
    const calls = existsSync(join(marks, 'calls'))
      ? readFileSync(join(marks, 'calls'), 'utf8').split('\n').filter(Boolean)
          .length
      : 0;
    return { dir, before, filesBefore, out, calls };
  };

  test('a git that Ctrl-C kills once while attest lists the files still gets its receipts written, with no attest line and pytest’s exit code', async () => {
    expect(pytestReady()).toBe('ok');
    const { dir, filesBefore, out } = await killedGit('once');
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      written: testsIn(receiptsOf(dir), TOTALS).length,
      lock: existsSync(join(dir, ...LOCK)),
      folder: readdirSync(join(dir, '.receipts')).sort(),
    }).toEqual({
      status: 0,
      said: [],
      written: 8,
      lock: false,
      folder: filesBefore,
    });
  });

  test('a git that a signal kills every time leaves receipts.json as it was and prints the could not write line with git ls-files was stopped by SIGINT, exit 1', async () => {
    expect(pytestReady()).toBe('ok');
    const { before, out, dir, calls } = await killedGit('always');
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      calls,
    }).toEqual({
      status: 1,
      said: [`${COULD_NOT_WRITE}git ls-files was stopped by SIGINT`],
      kept: true,
      calls: 3,
    });
  });

  // Loaded into attest (NODE_OPTIONS --require): presses Ctrl-C for attest's process group, as a terminal
  // does, the moment attest is about to write CTRL_C_LINE, and leaves a mark saying it did. Real timing
  // cannot hit that moment on purpose.
  const PRESS = `const fs = require('fs');
let pressed = false;
const press = () => {
  if (pressed) return;
  pressed = true;
  fs.writeFileSync(process.env.CTRL_C_MARK, '');
  process.kill(-process.pid, 'SIGINT');
};
for (const out of [process.stdout, process.stderr]) {
  const real = out.write;
  out.write = function (chunk, ...rest) {
    if (String(chunk).includes(process.env.CTRL_C_LINE)) press();
    return real.call(this, chunk, ...rest);
  };
}
`;

  test('a Ctrl-C that lands while attest is about to print the stopped early, STALE RUN, UNREADABLE RUN, no test ran or could not write line still prints the stopped line and exits 130', async () => {
    expect(pytestReady()).toBe('ok');
    const { dir, before } = ranOnce({
      'tests/test_crash.py':
        'import os\n\n\ndef test_crash():\n    os._exit(1)\n',
      'tests/test_touch.py':
        'from pathlib import Path\n\n\ndef test_touch():\n    path = Path(__file__).resolve().parents[1] / "src" / "totals.py"\n    path.write_bytes(path.read_bytes())\n',
    });
    const home = scratch('attest-press-');
    writeFileSync(join(home, 'press.cjs'), PRESS);
    const pressedAt = async (args, line, setUp = () => {}) => {
      setUp();
      const quiet = pytest(dir, args);
      const temp = scratchTemp();
      made.push(temp);
      rmSync(join(home, 'pressed'), { force: true });
      const { done } = attestRunAsync(dir, ['pytest', ...args], {
        env: {
          TMPDIR: temp,
          NODE_OPTIONS: `--require ${join(home, 'press.cjs')}`,
          CTRL_C_LINE: line,
          CTRL_C_MARK: join(home, 'pressed'),
        },
      });
      const out = await done;
      const said = attestSaid(out.lines);
      return {
        quiet: attestSaid(quiet.lines),
        pressed: existsSync(join(home, 'pressed')),
        status: out.status,
        said: said.length === 2 && said[0] === line ? said.slice(1) : said,
        left: tempEntries(temp),
        kept: receiptsBytes(dir).equals(before),
      };
    };
    const writeLine = `${COULD_NOT_WRITE}EACCES: permission denied, open '${join(dir, ...LOCK)}'`;
    const rows = [
      [['--nope'], STOPPED_EARLY],
      [['tests/test_touch.py'], staleRun(SOURCE)],
      [
        ['tests/test_crash.py'],
        unreadable(
          'these tests started and did not end: tests/test_crash.py::test_crash',
        ),
      ],
      [['-k', 'nosuchtest'], 'attest run: no pytest test ran'],
    ];
    const seen = [];
    for (const [args, line] of rows) seen.push(await pressedAt(args, line));
    try {
      seen.push(
        await pressedAt([TOTALS], writeLine, () =>
          chmodSync(join(dir, '.receipts'), 0o555),
        ),
      );
    } finally {
      chmodSync(join(dir, '.receipts'), 0o755);
    }
    expect(seen).toEqual(
      [...rows.map(([, line]) => line), writeLine].map((line) => ({
        quiet: [line],
        pressed: true,
        status: 130,
        said: [STOPPED],
        left: [],
        kept: true,
      })),
    );
  });
});

describe('R:exit-code: the person’s terminal reaches pytest', () => {
  // Runs attest in a pseudo terminal, as a person types in one: each time pytest's debugger prompt shows, it
  // types the next line. Prints what the terminal showed and the exit code as JSON.
  const IN_TERMINAL = `import json, os, pty, select, sys, time
argv = json.loads(sys.argv[1])
inputs = [line.encode() for line in json.loads(sys.argv[2])]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
out = b""
sent = 0
deadline = time.time() + 120
while time.time() < deadline:
    ready, _, _ = select.select([fd], [], [], 0.5)
    if not ready:
        continue
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
    if sent < len(inputs) and out.count(b"(Pdb) ") > sent:
        os.write(fd, inputs[sent])
        sent += 1
_, status = os.waitpid(pid, 0)
print(json.dumps({"out": out.decode("utf8", "replace"), "code": os.waitstatus_to_exitcode(status)}))
`;

  test('attest run -- pytest --pdb in a terminal lets the person use the debugger as without attest, and exits the way pytest exits', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/test_fails.py':
        'from totals import add\n\n\ndef test_wrong():\n    assert add(1, 2) == 4\n',
    });
    const script = join(scratch('attest-terminal-'), 'terminal.py');
    writeFileSync(script, IN_TERMINAL);
    const ran = spawnSync(
      PYTHON,
      [
        script,
        JSON.stringify([
          'node',
          CLI,
          'run',
          '--',
          'pytest',
          '--pdb',
          'tests/test_fails.py',
        ]),
        JSON.stringify(['p 6 * 7\n', 'c\n']),
      ],
      { cwd: dir, encoding: 'utf8', env: pyEnv(), timeout: 180000 },
    );
    const { out, code } = JSON.parse(ran.stdout || '{"out":"","code":null}');
    const shown = out.split(/\r?\n/).map((l) => l.trimEnd());
    expect({
      code,
      answered: shown.filter((l) => l === '42').length,
      said: attestSaid(shown),
      wrong: testsIn(receiptsOf(dir), 'tests/test_fails.py').map((t) => [
        t.outcome,
        t.failure,
      ]),
    }).toEqual({
      code: 1,
      answered: 1,
      said: [],
      wrong: [['failed', 'check']],
    });
  });
});

describe('R:needs-git: outside a git repository', () => {
  test('the run starts nothing and says to run git init', () => {
    const bare = scratch('attest-no-git-');
    writeFileSync(
      join(bare, 'test_x.py'),
      'def test_x():\n    total = 1\n    assert total == 1\n',
    );
    const stand = standInPytest();
    try {
      const out = pytest(bare, [], {
        env: { ...stand.env, GIT_CEILING_DIRECTORIES: dirname(bare) },
      });
      expect({
        status: out.status,
        lines: out.lines,
        started: stand.started(),
      }).toEqual({
        status: 1,
        lines: [NEEDS_GIT],
        started: [],
      });
    } finally {
      stand.cleanup();
    }
  });
});

describe('R:isolated: the tests see nothing of attest and add nothing to the run', () => {
  test('a test that reads os.environ sees no variable naming a path in the system temporary folder other than the bytecode folder', () => {
    expect(pytestReady()).toBe('ok');
    const temp = scratchTemp();
    made.push(temp);
    const out = join(scratch('attest-env-'), 'env.json');
    const dir = repo({
      'tests/test_env.py':
        'import json\nimport os\nimport sys\n\n\ndef test_env():\n    with open(os.environ["ENV_OUT"], "w") as out:\n        json.dump({"env": dict(os.environ), "bytecode": os.path.realpath(sys.pycache_prefix or "/nowhere")}, out)\n    assert os.environ\n',
    });
    expect(
      pytest(dir, ['tests/test_env.py'], {
        env: { TMPDIR: temp, ENV_OUT: out },
      }).status,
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

  test('a test that runs pytest through pytester adds no receipt for the inner test, and its count holds only its own passing asserts', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'conftest.py': 'pytest_plugins = ["pytester"]\n',
      'tests/test_outer.py': [
        'def test_outer(pytester):',
        '    pytester.makepyfile(test_inner="def test_x():\\n    a = 1\\n    assert a == 1\\n    assert a > 0\\n")',
        '    result = pytester.inline_run()',
        '    passed, skipped, failed = result.listoutcomes()',
        '    assert len(passed) == 1',
        '',
      ].join('\n'),
    });
    const out = pytest(dir, ['tests/test_outer.py']);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      keys: Object.keys(receiptsOf(dir) ?? {}),
      outer: testsIn(receiptsOf(dir), 'tests/test_outer.py').map((t) => [
        t.name,
        t.assertions,
      ]),
    }).toEqual({
      status: 0,
      said: [],
      keys: ['tests/test_outer.py'],
      outer: [['test_outer', 1]],
    });
  });

  test('a test that runs pytest in a subprocess with a copy of its environment adds no receipt, also when the person set PYTEST_ADDOPTS', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'tests/inner_check.py':
        'def test_inner():\n    total = 1\n    assert total == 1\n',
      'tests/test_sub.py': [
        'import os',
        'import subprocess',
        'import sys',
        'from pathlib import Path',
        '',
        '',
        'def test_sub():',
        '    inner = Path(__file__).resolve().parent / "inner_check.py"',
        '    done = subprocess.run([sys.executable, "-m", "pytest", "-p", "no:cacheprovider", str(inner)], env=os.environ.copy())',
        '    assert done.returncode == 0',
        '',
      ].join('\n'),
    });
    const seen = [{}, { PYTEST_ADDOPTS: '-q' }].map((env) => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      const out = pytest(dir, ['tests/test_sub.py'], { env });
      return {
        status: out.status,
        said: attestSaid(out.lines),
        keys: Object.keys(receiptsOf(dir) ?? {}),
        count: testsIn(receiptsOf(dir), 'tests/test_sub.py').map(
          (t) => t.assertions,
        ),
      };
    });
    expect(seen).toEqual(
      [1, 2].map(() => ({
        status: 0,
        said: [],
        keys: ['tests/test_sub.py'],
        count: [1],
      })),
    );
  });

  test('a PYTEST_PLUGINS the person set still loads their plugin', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({
      'plugins/myplugin.py':
        'def pytest_report_header(config):\n    return "myplugin loaded"\n',
    });
    const out = pytest(dir, [TOTALS], {
      env: { PYTEST_PLUGINS: 'myplugin', PYTHONPATH: join(dir, 'plugins') },
    });
    expect({
      status: out.status,
      header: out.lines.includes('myplugin loaded'),
      written: testsIn(receiptsOf(dir), TOTALS).length,
    }).toEqual({ status: 0, header: true, written: 8 });
  });

  // An activated virtual environment at .venv of the repository with no pytest of its own whose python still
  // imports pytest (a .pth file names the folder pytest is installed in), so for a bare pytest attest asks
  // that python whether it can run pytest. Each extra line of the .pth file runs at every start of that python.
  const KEY = 'attest-test-receipt-key-7f3a';
  const envWithoutPytest = (dir, lines = []) => {
    const venv = join(dir, '.venv');
    execFileSync(PYTHON, ['-m', 'venv', '--without-pip', venv]);
    const site = execFileSync(join(venv, 'bin', 'python'), [
      '-c',
      'import sysconfig; print(sysconfig.get_paths()["purelib"])',
    ])
      .toString()
      .trim();
    const pytestSite = execFileSync(PYTHON, [
      '-c',
      'import os, pytest; print(os.path.dirname(os.path.dirname(pytest.__file__)))',
    ])
      .toString()
      .trim();
    writeFileSync(
      join(site, 'attest_found.pth'),
      [pytestSite, ...lines, ''].join('\n'),
    );
    return { venv, site };
  };
  const startsIn = (log) =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  test('code in the active virtual environment never gets the receipt key: a .pth file that runs at every python start finds no key, no key file and no key text, when attest asks that python about pytest and during the run', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo();
    const log = join(scratch('attest-key-spy-'), 'starts.jsonl');
    const { venv, site } = envWithoutPytest(dir, ['import attest_spy']);
    writeFileSync(
      join(site, 'attest_spy.py'),
      [
        'import json, os, sys',
        '_file = os.environ.get("ATTEST_RECEIPT_KEY_FILE")',
        'try:',
        '    with open(_file) as _f:',
        '        _text = _f.read()',
        'except (OSError, TypeError):',
        '    _text = None',
        `with open(${JSON.stringify(log)}, "a") as _out:`,
        '    _out.write(json.dumps({"argv": sys.orig_argv[1:], "key": os.environ.get("ATTEST_RECEIPT_KEY"), "keyFile": _file, "keyText": _text}) + "\\n")',
        '',
      ].join('\n'),
    );
    const keyFile = join(scratch('attest-key-'), 'key');
    const seen = [
      { ATTEST_RECEIPT_KEY: KEY },
      { ATTEST_RECEIPT_KEY_FILE: keyFile },
    ].map((env) => {
      writeFileSync(log, '');
      writeFileSync(keyFile, KEY);
      const out = pytest(dir, [], { env: { VIRTUAL_ENV: venv, ...env } });
      const starts = startsIn(log);
      return {
        status: out.status,
        pytestRuns: starts.filter((s) =>
          s.argv.includes('attest_pytest_plugin'),
        ).length,
        leaked: starts
          .filter(
            (s) => s.key !== null || s.keyFile !== null || s.keyText !== null,
          )
          .map((s) => s.argv),
      };
    });
    expect(seen).toEqual(
      [1, 2].map(() => ({ status: 0, pytestRuns: 1, leaked: [] })),
    );
  });

  test('attest asks the active virtual environment about pytest without importing from the repository: a pytest.py at the git top level is never imported as pytest and never sees the receipt key', () => {
    expect(pytestReady()).toBe('ok');
    const log = join(scratch('attest-shadow-'), 'starts.jsonl');
    const dir = repo({
      'pytest.py': [
        'import json, os, sys',
        `with open(${JSON.stringify(log)}, "a") as _out:`,
        '    _out.write(json.dumps({"name": __name__, "argv": sys.orig_argv[1:], "key": os.environ.get("ATTEST_RECEIPT_KEY")}) + "\\n")',
        'if __name__ == "__main__":',
        '    _here = os.path.dirname(os.path.abspath(__file__))',
        '    sys.path[:] = [p for p in sys.path if os.path.abspath(p or os.curdir) != _here]',
        '    import runpy',
        '    runpy.run_module("pytest", run_name="__main__", alter_sys=True)',
        '',
      ].join('\n'),
    });
    const { venv } = envWithoutPytest(dir);
    writeFileSync(log, '');
    const out = pytest(dir, [], {
      env: { VIRTUAL_ENV: venv, ATTEST_RECEIPT_KEY: KEY },
    });
    const starts = startsIn(log);
    expect({
      status: out.status,
      importedAsPytest: starts
        .filter((s) => s.name === 'pytest')
        .map((s) => s.argv),
      leaked: starts.filter((s) => s.key !== null).map((s) => s.argv),
    }).toEqual({ status: 0, importedAsPytest: [], leaked: [] });
  });
});

describe('R:no-repo-change: attest run changes nothing in the project or in attest itself', () => {
  test('after attest run, git status shows no change to a conftest.py, pytest.ini or test file, the only new paths are .receipts and .pytest_cache, and no __pycache__ appears in the project or in attest', () => {
    expect(pytestReady()).toBe('ok');
    const dir = repo({ 'tests/conftest.py': 'VALUE = 1\n' });
    const out = pytest(dir);
    expect({
      status: out.status,
      git: gitStatus(dir),
      pycache: pycacheUnder(dir),
      attestPycache: pycacheUnder(REPO),
    }).toEqual({
      status: 0,
      git: [`?? ${'.receipts'}/`, '!! .pytest_cache/'],
      pycache: [],
      attestPycache: [],
    });
  });
});
