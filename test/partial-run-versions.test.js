// spec/features/pinned-run.json: a partial rerun never revives the other tests of a file; pytest runs for real, Swift Testing and Gradle use stand-ins.
const { spawn, spawnSync } = require('child_process');
const {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const {
  SPEC_ONLY_TREE,
  git,
  gitRepo,
  sha1,
  treeOf,
  write,
} = require('./support/repo');
const pythonSide = require('./support/pytest');
const swiftSide = require('./support/swift');
const { cleanEnv, pluginCopy, upstream } = require('./support/plugin');

jest.setTimeout(300000);

const PY_TOTALS = 'tests/test_totals.py';
const PY_SOURCE = [
  'from totals import add',
  '',
  '',
  'def test_a():',
  '    assert add(1, 1) == 2',
  '',
  '',
  'def test_b():',
  '    assert add(2, 2) == 4',
  '',
].join('\n');
const PY_A = `${PY_TOTALS} > test_a`;
const PY_B = `${PY_TOTALS} > test_b`;
const PY_A_NOT_RUN = pythonSide.notRun('totals', 'R:a', PY_A);
const PY_B_NOT_RUN = pythonSide.notRun('totals', 'R:b', PY_B);

const SW_TOTALS = 'Tests/CoreTests/TotalsTests.swift';
const SW_ADDS = `${SW_TOTALS} > Totals > adds()`;
const SW_DOUBLES = `${SW_TOTALS} > doubles()`;
const SW_ADDS_ONLY = 'CoreTests\\.Totals/adds\\(\\)/';

const KT =
  'features/settings/src/test/java/com/drivemode/settings/OptionSelectTest.kt';
const KT_RESULTS = 'features/settings/build/test-results/testDebugUnitTest';
const KT_CLASS = 'com.drivemode.settings.OptionSelectTest';
const KT_A = 'first theme';
const KT_B = 'second theme';
const KT_REF_A = `${KT} > OptionSelectTest > ${KT_A}`;
const KT_REF_B = `${KT} > OptionSelectTest > ${KT_B}`;
const KT_B_NOT_RUN = `NOT RUN settings R:b ${KT_REF_B}: run attest run -- ./gradlew test`;

const made = [];
const track = (dir) => (made.push(dir), dir);
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

let up;
let copies;
beforeAll(() => {
  up = upstream(['v0.5.0', 'v0.6.0']);
  track(up.dir);
  copies = {
    '0.5.0': track(pluginCopy('0.5.0')),
    '0.6.0': track(pluginCopy('0.6.0')),
  };
}, 120000);

const runWith = (plugin, cwd, args, env) => {
  const out = spawnSync(process.execPath, [join(plugin, 'cli.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 300000,
    env,
  });
  return {
    status: out.status,
    lines: `${out.stdout ?? ''}${out.stderr ?? ''}`
      .split('\n')
      .filter((line) => line.trim()),
  };
};

const gateWith = (plugin, dir, env) => {
  const out = runWith(plugin, dir, ['gate'], env);
  return { status: out.status, said: swiftSide.attestSaid(out.lines) };
};

const startRun = (plugin, cwd, args, env) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [join(plugin, 'cli.mjs'), ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    child.on('close', (status) => done({ status, text }));
  });

const pytestProject = (files = {}) =>
  track(
    pythonSide.pytestRepo(
      { '.': 'core' },
      { [PY_TOTALS]: PY_SOURCE, ...files },
    ),
  );

const seed060 = (dir, version) => {
  const receipts = join(dir, '.receipts');
  mkdirSync(receipts, { recursive: true });
  const test = (name) => ({
    id: `${PY_TOTALS}::${name}`,
    suites: [],
    name,
    outcome: 'passed',
    failure: null,
    xfail: false,
    assertions: 1,
  });
  writeFileSync(
    join(receipts, 'receipts.json'),
    JSON.stringify({
      files: {
        [PY_TOTALS]: {
          sha1: sha1(readFileSync(join(dir, PY_TOTALS))),
          tree: treeOf(dir, SPEC_ONLY_TREE),
          machine: { os: process.platform, node: process.versions.node },
          tests: [test('test_a'), test('test_b')],
        },
      },
    }),
  );
  writeFileSync(
    join(receipts, 'attest-versions.json'),
    JSON.stringify({ [PY_TOTALS]: version }),
  );
};

const GRADLEW = `#!/bin/sh
cp -R "$FAKE_REPORTS/." .
exit "\${FAKE_EXIT:-0}"
`;

const junitReport = (names) => `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="${KT_CLASS}" tests="${names.length}" skipped="0" failures="0" errors="0" time="0.2">
${names
  .map(
    (name) =>
      `  <testcase name="${name}" classname="${KT_CLASS}" time="0.012"/>`,
  )
  .join('\n')}
</testsuite>
`;

const gradleProject = () => {
  const dir = track(gitRepo('attest-partial-gradle-'));
  const reports = track(mkdtempSync(join(tmpdir(), 'attest-partial-reports-')));
  write(dir, '.gitignore', 'build/\n');
  write(dir, 'gradlew', GRADLEW);
  chmodSync(join(dir, 'gradlew'), 0o755);
  write(dir, 'features/settings/build.gradle.kts', '');
  write(dir, KT, 'package com.drivemode.settings\n\nclass OptionSelectTest\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return { dir, reports };
};

const layReport = (reports, names) =>
  write(reports, `${KT_RESULTS}/TEST-${KT_CLASS}.xml`, junitReport(names));

describe('R:partial-keeps-version: a pytest rerun of one test', () => {
  beforeAll(pythonSide.requirePytest);

  test('after an upgrade, rerunning only test_a of a pytest file leaves test_b NOT RUN', () => {
    const dir = pytestProject();
    const env = pythonSide.pyEnv();
    expect(
      runWith(copies['0.5.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    expect(gateWith(copies['0.5.0'], dir, env)).toEqual({
      status: 0,
      said: [],
    });
    expect(
      runWith(
        copies['0.6.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
        env,
      ).status,
    ).toBe(0);
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 1,
      said: [PY_B_NOT_RUN],
    });
  });

  test('after attest pin, rerunning only test_a leaves test_b NOT RUN in a project whose tree.extensions leaves attest.json out', () => {
    const dir = pytestProject({
      'attest.json': JSON.stringify({
        pin: { tag: 'v0.5.0', commit: up.commits['v0.5.0'] },
        tree: { extensions: ['py'] },
      }),
    });
    const env = pythonSide.pyEnv(up.env);
    expect(
      runWith(copies['0.6.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 0,
      said: [],
    });
    expect(runWith(copies['0.6.0'], dir, ['pin', 'v0.6.0'], env).status).toBe(
      0,
    );
    expect(
      runWith(
        copies['0.6.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
        env,
      ).status,
    ).toBe(0);
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 1,
      said: [PY_B_NOT_RUN],
    });
  });

  test('a partial rerun under the same attest version keeps the other test counting', () => {
    const dir = pytestProject();
    const env = pythonSide.pyEnv();
    expect(
      runWith(copies['0.5.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    expect(
      runWith(
        copies['0.5.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
        env,
      ).status,
    ).toBe(0);
    expect(gateWith(copies['0.5.0'], dir, env)).toEqual({
      status: 0,
      said: [],
    });
  });

  test('rerunning the whole pytest file under the new version makes both tests count again', () => {
    const dir = pytestProject();
    const env = pythonSide.pyEnv();
    expect(
      runWith(copies['0.5.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    expect(
      runWith(
        copies['0.6.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
        env,
      ).status,
    ).toBe(0);
    const partial = gateWith(copies['0.6.0'], dir, env);
    expect(
      runWith(copies['0.6.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    expect({ partial, full: gateWith(copies['0.6.0'], dir, env) }).toEqual({
      partial: { status: 1, said: [PY_B_NOT_RUN] },
      full: { status: 0, said: [] },
    });
  });

  test('rerunning only test_a over receipts in the 0.6.0 layout leaves test_b NOT RUN', () => {
    const dir = pytestProject();
    const env = pythonSide.pyEnv();
    seed060(dir, '0.6.0');
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 1,
      said: [PY_A_NOT_RUN, PY_B_NOT_RUN],
    });
    expect(
      runWith(
        copies['0.6.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
        env,
      ).status,
    ).toBe(0);
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 1,
      said: [PY_B_NOT_RUN],
    });
  });

  test('a second partial rerun of test_a still leaves test_b NOT RUN', () => {
    const dir = pytestProject();
    const env = pythonSide.pyEnv();
    expect(
      runWith(copies['0.5.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    for (let rerun = 0; rerun < 2; rerun++)
      expect(
        runWith(
          copies['0.6.0'],
          dir,
          ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
          env,
        ).status,
      ).toBe(0);
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 1,
      said: [PY_B_NOT_RUN],
    });
  });

  test('two partial reruns at once, one of test_a and one of test_b, leave both tests counting', async () => {
    const dir = pytestProject();
    const env = pythonSide.pyEnv();
    expect(
      runWith(copies['0.5.0'], dir, ['run', '--', 'pytest', PY_TOTALS], env)
        .status,
    ).toBe(0);
    pythonSide.writeGateSpec(dir, { a: PY_A, b: PY_B });
    const [first, second] = await Promise.all([
      startRun(
        copies['0.6.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_a'],
        env,
      ),
      startRun(
        copies['0.6.0'],
        dir,
        ['run', '--', 'pytest', PY_TOTALS, '-k', 'test_b'],
        env,
      ),
    ]);
    expect([first.status, second.status]).toEqual([0, 0]);
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 0,
      said: [],
    });
  });
});

describe('R:partial-keeps-version: a Swift Testing rerun of one test', () => {
  test('after an upgrade, rerunning only one Swift Testing test leaves the other test of its file NOT RUN', () => {
    const dir = track(swiftSide.swiftRepo());
    const fake = swiftSide.fakeSwift({
      honorFilter: true,
      stream: swiftSide.toText(swiftSide.stream('full')),
    });
    try {
      const env = swiftSide.cleanEnv(fake.env);
      expect(
        runWith(copies['0.5.0'], dir, ['run', '--', 'swift', 'test'], env)
          .status,
      ).toBe(0);
      swiftSide.writeGateSpec(dir, { adds: SW_ADDS, doubles: SW_DOUBLES });
      expect(gateWith(copies['0.5.0'], dir, env)).toEqual({
        status: 0,
        said: [
          swiftSide.unverified('totals', 'R:adds', SW_ADDS),
          swiftSide.unverified('totals', 'R:doubles', SW_DOUBLES),
        ],
      });
      expect(
        runWith(
          copies['0.6.0'],
          dir,
          ['run', '--', 'swift', 'test', '--filter', SW_ADDS_ONLY],
          env,
        ).status,
      ).toBe(0);
      expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
        status: 1,
        said: [
          swiftSide.unverified('totals', 'R:adds', SW_ADDS),
          swiftSide.notRun('totals', 'R:doubles', SW_DOUBLES),
        ],
      });
    } finally {
      fake.cleanup();
    }
  });
});

describe('R:partial-keeps-version: a Gradle rerun of one test', () => {
  test('after an upgrade, rerunning only one Gradle test leaves the other test of its class NOT RUN', () => {
    const { dir, reports } = gradleProject();
    const env = cleanEnv({ FAKE_REPORTS: reports });
    layReport(reports, [KT_A, KT_B]);
    expect(
      runWith(
        copies['0.5.0'],
        dir,
        ['run', '--', './gradlew', 'testDebugUnitTest'],
        env,
      ).status,
    ).toBe(0);
    swiftSide.writeGateSpec(
      dir,
      { a: KT_REF_A, b: KT_REF_B },
      { feature: 'settings' },
    );
    expect(gateWith(copies['0.5.0'], dir, env)).toEqual({
      status: 0,
      said: [
        swiftSide.unverified('settings', 'R:a', KT_REF_A),
        swiftSide.unverified('settings', 'R:b', KT_REF_B),
      ],
    });
    rmSync(reports, { recursive: true, force: true });
    layReport(reports, [KT_A]);
    expect(
      runWith(
        copies['0.6.0'],
        dir,
        [
          'run',
          '--',
          './gradlew',
          'testDebugUnitTest',
          '--tests',
          `${KT_CLASS}.${KT_A}`,
        ],
        env,
      ).status,
    ).toBe(0);
    expect(gateWith(copies['0.6.0'], dir, env)).toEqual({
      status: 1,
      said: [swiftSide.unverified('settings', 'R:a', KT_REF_A), KT_B_NOT_RUN],
    });
  });
});
