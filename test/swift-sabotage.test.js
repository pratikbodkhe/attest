// Swift sabotage cases and the proof they give at the gate. One real sabotage run (one cold build of
// the copy) covers the decisive verdicts; a fake swift covers what real swift cannot do on purpose.
const { spawn, spawnSync } = require('child_process');
const {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, join } = require('path');
const { CLI, git, treeOf, write } = require('./support/repo');
const {
  caseInputs: olderCaseInputs,
} = require('./fixtures/attest-0.4.0/case-inputs');
const {
  ONLY_RECEIPTS,
  TEST,
  alive,
  asLines,
  attest,
  attestRun,
  attestSaid,
  fakeSwift,
  gitStatus,
  isEvent,
  records,
  stream,
  swiftRepo,
  toText,
  toolchain,
  unverified,
  until,
  writeGateSpec,
} = require('./support/swift');

jest.setTimeout(900000);

const TOTALS = 'Tests/CoreTests/TotalsTests.swift';
const SOURCE = 'Sources/Core/Totals.swift';

const requirement = {
  id: 'T-1',
  requirement: 'Totals add up',
  tier: 'T1',
  impact: 'The person pays a wrong total',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a wrong total',
  devops: 'none',
  tests: { positive: { pending: 'ATT-19' }, edge: { pending: 'ATT-19' } },
};
const swiftCase = (name, extra) => ({
  name,
  requirement: 'T-1',
  file: SOURCE,
  find: 'a + b',
  replace: 'a - b',
  test: TOTALS,
  testName: 'Totals > adds()',
  why: 'a wrong total',
  ...extra,
});
// The full run with a failed #expect on adds() and doubles(), the issue taken from a real capture.
const brokenStream = () => {
  const issue = records(stream('outcomes')).find((r) =>
    isEvent(r, 'issueRecorded', TEST.failsCheck),
  );
  const all = records(stream('full'));
  for (const id of [TEST.adds, TEST.doubles]) {
    const ended = all.findIndex((r) => isEvent(r, 'testEnded', id));
    all.splice(ended, 0, {
      ...issue,
      payload: { ...issue.payload, testID: id },
    });
  }
  return toText(asLines(all));
};
const CLEAN = { stream: toText(stream('full')) };
const BROKEN = { stream: brokenStream(), exit: 1 };
const writeMap = (dir, cases) =>
  write(
    dir,
    'sabotage/totals.json',
    JSON.stringify({ feature: 'totals', requirements: [requirement], cases }),
  );

describe('a real sabotage run on Swift cases', () => {
  let dir;
  let work;
  const at = {};
  const REFS = {
    adds: `${TOTALS} > Totals > adds two prices`,
    nothing: `${TOTALS} > Totals > checksNothing()`,
    known: `${TOTALS} > Totals > knownOnly()`,
  };
  const CASES = [
    swiftCase('adds is broken'),
    swiftCase('doubling is broken', {
      find: 'a * 2',
      replace: 'a * 3',
      testName: 'doubles()',
    }),
    swiftCase('label is broken', {
      find: '"total \\(a)"',
      replace: '"sum \\(a)"',
    }),
    swiftCase('overloads are broken', { testName: 'Totals > adds(_:)' }),
    swiftCase('display name is used', {
      testName: 'Totals > adds two prices',
    }),
    swiftCase('suite is left out', { testName: 'adds()' }),
    swiftCase('parse throws', {
      find: 'return value',
      replace: 'throw ParseError()',
      testName: 'Parsing > parses()',
    }),
    swiftCase('doubling crashes', {
      find: 'a * 2',
      replace: 'fatalError("broken")',
      testName: 'doubles()',
    }),
    swiftCase('doubling does not build', {
      find: 'a * 2',
      replace: 'a *',
      testName: 'doubles()',
    }),
    swiftCase('later is broken', { testName: 'Totals > later()' }),
    swiftCase('known issue only', { testName: 'Totals > knownOnly()' }),
    swiftCase('fixture is broken', {
      file: 'Tests/CoreTests/Support/Fixtures.swift',
      find: 'static let ok = true',
      replace: 'static let ok = false',
      testName: 'Totals > usesFixture()',
    }),
    swiftCase('package cannot be got', {
      file: 'Broken/Sources/Broken/Broken.swift',
      find: '  1',
      replace: '  2',
      test: 'Broken/Tests/BrokenTests/BrokenTests.swift',
      testName: 'one()',
    }),
  ];

  beforeAll(() => {
    dir = swiftRepo({ '.': 'core', Broken: 'broken' });
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    writeMap(dir, CASES);
    writeGateSpec(dir, REFS);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map and spec');
    const gate = (...args) => attest(dir, ['gate', ...args]);
    at.firstRun = attestRun(dir, ['swift', 'test']);
    at.gateBefore = gate();
    at.gateBeforeMerge = gate('--merge');
    at.sabotage = attest(dir, ['sabotage', '--work', work], {
      timeout: 1800000,
    });
    at.gateAfter = gate();
    const before = readFileSync(join(dir, SOURCE));
    appendFileSync(join(dir, SOURCE), '\n// edited\n');
    at.editedRun = attestRun(dir, ['swift', 'test']);
    at.gateEdited = gate();
    writeFileSync(join(dir, SOURCE), before);
    at.status = gitStatus(dir);
  }, 1800000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const said = () => at.sabotage.lines;
  // The line a case printed, picked by its name: "<verdict>: <name>" or "<verdict>: <name> (<why>)".
  const lineOf = (name) =>
    said().filter((l) => {
      const rest = l.slice(l.indexOf(': ') + 2);
      return rest === name || rest.startsWith(`${name} (`);
    });
  const EVERY_LINE = [
    'caught: adds is broken',
    'caught: doubling is broken',
    'SURVIVED: label is broken',
    'INVALID: overloads are broken (the filter ran 2 tests)',
    'INVALID: display name is used (the filter ran 0 tests)',
    'INVALID: suite is left out (the filter ran 0 tests)',
    'INVALID: parse throws (the test failed on something other than a failed #expect or #require)',
    'INVALID: doubling crashes (swift test gave no result for the test with the break)',
    'INVALID: doubling does not build (swift test gave no result for the test with the break)',
    'BASELINE FAILED: later is broken (swift test: skipped before any change)',
    'SURVIVED: known issue only',
    'REFUSED: fixture is broken (the break is in test code)',
    'INVALID: package cannot be got (swift test gave no result for the test before the break)',
    `2 of ${CASES.length} caught`,
  ];

  test('a passing Swift test with no caught case prints UNVERIFIED: a note without --merge, a gate failure with it', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(at.firstRun.status).toBe(0);
    expect({
      status: at.gateBefore.status,
      said: attestSaid(at.gateBefore.lines).sort(),
      mergeStatus: at.gateBeforeMerge.status,
      mergeSaid: attestSaid(at.gateBeforeMerge.lines).sort(),
    }).toEqual({
      status: 0,
      said: Object.entries(REFS)
        .map(([id, ref]) => unverified('totals', `R:${id}`, ref))
        .sort(),
      mergeStatus: 1,
      mergeSaid: Object.entries(REFS)
        .map(([id, ref]) => unverified('totals', `R:${id}`, ref))
        .sort(),
    });
  });

  test('a test whose only check is #expect(true) passes, prints UNVERIFIED, and fails gate --merge', () => {
    expect(toolchain([6, 0])).toBe('ok');
    const line = unverified('totals', 'R:nothing', REFS.nothing);
    expect({
      before: at.gateBeforeMerge.lines.includes(line),
      mergeStatus: at.gateBeforeMerge.status,
      stillAfterSabotage: at.gateAfter.lines.includes(line),
    }).toEqual({ before: true, mergeStatus: 1, stillAfterSabotage: true });
  });

  test('a case caught on the current code with testName Totals > adds() proves the ref spelled with the display name', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(lineOf('adds is broken')).toEqual(['caught: adds is broken']);
    expect(attestSaid(at.gateAfter.lines).sort()).toEqual(
      [
        unverified('totals', 'R:nothing', REFS.nothing),
        unverified('totals', 'R:known', REFS.known),
      ].sort(),
    );
  });

  test('after an edit of the code and a new run, the UNVERIFIED line of the caught test is back', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(at.editedRun.status).toBe(0);
    expect(attestSaid(at.gateEdited.lines).sort()).toEqual(
      Object.entries(REFS)
        .map(([id, ref]) => unverified('totals', `R:${id}`, ref))
        .sort(),
    );
  });

  test('a test whose only issues are known issues cannot be caught and stays UNVERIFIED', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(lineOf('known issue only')).toEqual(['SURVIVED: known issue only']);
    expect(attestSaid(at.gateAfter.lines).sort()).toEqual(
      [
        unverified('totals', 'R:nothing', REFS.nothing),
        unverified('totals', 'R:known', REFS.known),
      ].sort(),
    );
  });

  test('testName with suite type names runs that one test, and a test outside any suite is named by its function alone', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(
      said().filter((l) =>
        ['caught: adds is broken', 'caught: doubling is broken'].includes(l),
      ),
    ).toEqual(['caught: adds is broken', 'caught: doubling is broken']);
  });

  test('a display name as testName, or a function name without its suite, ran 0 tests and never counts', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(
      said().filter(
        (l) =>
          l.includes('display name is used') || l.includes('suite is left out'),
      ),
    ).toEqual([
      'INVALID: display name is used (the filter ran 0 tests)',
      'INVALID: suite is left out (the filter ran 0 tests)',
    ]);
  });

  test('one line per case: SURVIVED for a break the test does not see, INVALID with the count when the filter ran two test functions, and the run exits 1 with the caught count', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect({ status: at.sabotage.status, lines: said() }).toEqual({
      status: 1,
      lines: EVERY_LINE,
    });
  });

  test('a break that throws is INVALID, never caught, and a break that crashes or does not build gives no result for the test with the break', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(
      said().filter((l) =>
        ['parse throws', 'doubling crashes', 'doubling does not build'].some(
          (name) => l.includes(`: ${name}`),
        ),
      ),
    ).toEqual([
      'INVALID: parse throws (the test failed on something other than a failed #expect or #require)',
      'INVALID: doubling crashes (swift test gave no result for the test with the break)',
      'INVALID: doubling does not build (swift test gave no result for the test with the break)',
    ]);
  });

  test('a test that is skipped before the break prints BASELINE FAILED from swift test, never caught, while a passing baseline in the same run goes on to be caught', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect({
      later: lineOf('later is broken'),
      adds: lineOf('adds is broken'),
    }).toEqual({
      later: [
        'BASELINE FAILED: later is broken (swift test: skipped before any change)',
      ],
      adds: ['caught: adds is broken'],
    });
  });

  test('a package whose dependencies cannot be got gives no result before the break', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(lineOf('package cannot be got')).toEqual([
      'INVALID: package cannot be got (swift test gave no result for the test before the break)',
    ]);
  });

  test('a case that breaks a helper in a test target is REFUSED in the real run', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(lineOf('fixture is broken')).toEqual([
      'REFUSED: fixture is broken (the break is in test code)',
    ]);
  });

  test('after attest run and attest sabotage, git status shows no change to the package or its tests and only the receipts folder is new', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(at.firstRun.status).toBe(0);
    expect(said().at(-1)).toBe(`2 of ${CASES.length} caught`);
    expect(at.status).toEqual(ONLY_RECEIPTS);
  });
});

describe('Swift sabotage with a fake swift', () => {
  let dir;
  let work;
  let fake;
  const IOS_TOTALS = 'ios/Core/Tests/CoreTests/TotalsTests.swift';

  const sabotage = (...args) =>
    attest(dir, ['sabotage', '--work', work, ...args], { env: fake.env });

  beforeEach(() => {
    dir = swiftRepo({ '.': 'core', 'ios/Core': 'ios-core' });
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    fake = fakeSwift();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    fake.cleanup();
  });

  test('the runner runs attest run in the copy, in the folder of the nearest Package.swift, with only --filter set to the escaped id, and exits 0 when every case is caught', () => {
    writeMap(dir, [
      swiftCase('adds is broken', {
        file: 'ios/Core/Sources/Core/Totals.swift',
        test: IOS_TOTALS,
      }),
    ]);
    fake.set({
      honorFilter: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: BROKEN,
        clean: CLEAN,
      },
    });
    const out = sabotage();
    const calls = fake.testCalls();
    expect({
      status: out.status,
      lines: out.lines,
      calls: calls.map((c) => ({
        typed: c.argv.filter(
          (a, i, all) =>
            !a.startsWith('--event-stream') &&
            !(all[i - 1] ?? '').startsWith('--event-stream'),
        ),
        inPackage: c.cwd.endsWith('/ios/Core'),
        inRepo: `${c.cwd}/`.startsWith(`${dir}/`),
      })),
    }).toEqual({
      status: 0,
      lines: ['caught: adds is broken', '1 of 1 caught'],
      calls: [1, 2, 3].map(() => ({
        typed: ['test', '--filter', '^CoreTests\\.Totals/adds\\(\\)/'],
        inPackage: true,
        inRepo: false,
      })),
    });
  });

  test('a test that fails once and then passes on the same broken code is FLAKY', () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    fake.set({ honorFilter: true, steps: [CLEAN, BROKEN, CLEAN] });
    const out = sabotage();
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [
        'FLAKY: adds is broken (failed once, then passed on the same broken code)',
        '0 of 1 caught',
      ],
    });
  });

  test('a Swift case over its timeoutMs for the baseline and both broken runs together prints TIMEOUT and does not count', () => {
    // Each run alone finishes well inside the limit; only the three together pass it.
    writeMap(dir, [swiftCase('adds is broken', { timeoutMs: 3000 })]);
    fake.set({
      honorFilter: true,
      steps: [
        { ...CLEAN, sleepMs: 1200 },
        { ...BROKEN, sleepMs: 1200 },
        { ...BROKEN, sleepMs: 1200 },
      ],
    });
    const out = sabotage();
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: ['TIMEOUT: adds is broken (after 3000 ms)', '0 of 1 caught'],
    });
  });

  test('the copy holds no .build or .swiftpm from the repository, and later cases reuse the build the copy made', () => {
    for (const marker of ['.build/marker', '.swiftpm/marker'])
      write(dir, marker, 'from the repository');
    writeMap(dir, [
      swiftCase('adds is broken'),
      swiftCase('doubling is broken', {
        find: 'a * 2',
        replace: 'a * 3 /* a - b */',
        testName: 'doubles()',
      }),
    ]);
    fake.set({
      honorFilter: true,
      marks: ['.build/marker', '.swiftpm/marker', '.build/made-in-copy'],
      make: ['.build/made-in-copy'],
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: BROKEN,
        clean: CLEAN,
      },
    });
    const out = sabotage();
    expect(out.lines).toEqual([
      'caught: adds is broken',
      'caught: doubling is broken',
      '2 of 2 caught',
    ]);
    const marks = fake.testCalls().map((c) => c.marks);
    expect(marks[0]).toEqual([]);
    expect(
      marks.slice(1).every((m) => m.join() === '.build/made-in-copy'),
    ).toBe(true);
    expect(marks.length).toBeGreaterThan(1);
  });

  test('a case that breaks a test helper is REFUSED in a run and in --check, and swift test never runs for it', () => {
    writeMap(dir, [
      swiftCase('fixture is broken', {
        file: 'Tests/CoreTests/Support/Fixtures.swift',
        find: 'static let ok = true',
        replace: 'static let ok = false',
        testName: 'Totals > usesFixture()',
      }),
    ]);
    fake.set({ honorFilter: true, ...CLEAN });
    const out = sabotage();
    const check = sabotage('--check');
    expect({
      status: out.status,
      lines: out.lines,
      checkStatus: check.status,
      checkRefused: check.lines.includes(
        'REFUSED: fixture is broken (the break is in test code)',
      ),
      swiftTestRuns: fake.testCalls().length,
    }).toEqual({
      status: 1,
      lines: [
        'REFUSED: fixture is broken (the break is in test code)',
        '0 of 1 caught',
      ],
      checkStatus: 1,
      checkRefused: true,
      swiftTestRuns: 0,
    });
  });

  test('a test file with no Package.swift above it is REFUSED and swift test never runs for it', () => {
    write(dir, 'Loose/loose.swift', 'func loose() -> Int {\n  return 1\n}\n');
    write(
      dir,
      'Loose/LooseTests.swift',
      'import Testing\n\n@Test func loose() {\n  #expect(loose() == 1)\n}\n',
    );
    rmSync(join(dir, 'Package.swift'));
    writeMap(dir, [
      swiftCase('loose code is broken', {
        file: 'Loose/loose.swift',
        find: 'return 1',
        replace: 'return 2',
        test: 'Loose/LooseTests.swift',
        testName: 'loose()',
      }),
    ]);
    fake.set({ honorFilter: true, ...CLEAN });
    const out = sabotage();
    expect({
      status: out.status,
      lines: out.lines,
      swiftTestRuns: fake.testCalls().length,
    }).toEqual({
      status: 1,
      lines: [
        'REFUSED: loose code is broken (no Package.swift above Loose/LooseTests.swift)',
        '0 of 1 caught',
      ],
      swiftTestRuns: 0,
    });
  });

  // A fake swift that runs for 15 seconds unless it is stopped, far past each case's limit here.
  const HANG = { hang: true, hangMs: 15000 };
  const scratchTmp = () =>
    realpathSync(mkdtempSync(join(tmpdir(), 'attest-sabotage-tmp-')));
  const leftRunning = async () => {
    const pids = fake.testCalls().map((c) => c.pid);
    const running = [];
    for (const pid of pids)
      if (!(await until(() => !alive(pid), 3000))) running.push(pid);
    for (const pid of running) process.kill(pid, 'SIGKILL');
    return running;
  };
  const runFolders = (tmp) =>
    readdirSync(tmp).filter((name) => name.startsWith('attest-run-'));

  test('a case over its time limit leaves no swift test running and no attest run temporary folder', async () => {
    writeMap(dir, [swiftCase('adds is broken', { timeoutMs: 3000 })]);
    fake.set({ honorFilter: true, steps: [HANG] });
    const tmp = scratchTmp();
    try {
      const out = attest(dir, ['sabotage', '--work', work], {
        env: { ...fake.env, TMPDIR: tmp },
      });
      expect(out.lines).toEqual([
        'TIMEOUT: adds is broken (after 3000 ms)',
        '0 of 1 caught',
      ]);
      expect({
        swiftTestRuns: fake.testCalls().length,
        running: await leftRunning(),
        endedOnItsOwn: fake.endedOnTheirOwn(),
        folders: runFolders(tmp),
      }).toEqual({
        swiftTestRuns: 1,
        running: [],
        endedOnItsOwn: [],
        folders: [],
      });
    } finally {
      await leftRunning();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('Ctrl-C during a Swift case leaves no swift test running and no attest run temporary folder', async () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    fake.set({ honorFilter: true, steps: [HANG] });
    const tmp = scratchTmp();
    try {
      // Its own process group, so Ctrl-C reaches sabotage the way a terminal sends it.
      const child = spawn(process.execPath, [CLI, 'sabotage', '--work', work], {
        cwd: dir,
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, ...fake.env, TMPDIR: tmp },
      });
      const exited = new Promise((r) => child.on('close', r));
      expect(await until(() => fake.testCalls().length === 1, 30000)).toBe(
        true,
      );
      process.kill(-child.pid, 'SIGINT');
      await exited;
      expect({
        running: await leftRunning(),
        endedOnItsOwn: fake.endedOnTheirOwn(),
        folders: runFolders(tmp),
      }).toEqual({ running: [], endedOnItsOwn: [], folders: [] });
    } finally {
      await leftRunning();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a second broken run that crashes or does not build prints INVALID for the run with the break, never FLAKY', () => {
    const cut = records(BROKEN.stream.split('\n').filter(Boolean));
    const crash = {
      stream: toText(
        asLines(
          cut.slice(
            0,
            cut.findIndex((r) => isEvent(r, 'testStarted', TEST.adds)) + 1,
          ),
        ),
      ),
      exit: 1,
    };
    const noBuild = { stderr: 'error: fake build failed\n', exit: 1 };
    writeMap(dir, [swiftCase('adds is broken')]);
    const seen = [crash, noBuild].map((second) => {
      rmSync(`${fake.env.FAKE_SWIFT_LOG}.count`, { force: true });
      fake.set({ honorFilter: true, steps: [CLEAN, BROKEN, second] });
      const out = sabotage();
      return { status: out.status, lines: out.lines };
    });
    const invalid = {
      status: 1,
      lines: [
        'INVALID: adds is broken (swift test gave no result for the test with the break)',
        '0 of 1 caught',
      ],
    };
    expect(seen).toEqual([invalid, invalid]);
  });

  test('a second broken run that times out prints TIMEOUT, never FLAKY', async () => {
    writeMap(dir, [swiftCase('adds is broken', { timeoutMs: 6000 })]);
    fake.set({ honorFilter: true, steps: [CLEAN, BROKEN, HANG] });
    try {
      const out = sabotage();
      expect({ status: out.status, lines: out.lines }).toEqual({
        status: 1,
        lines: ['TIMEOUT: adds is broken (after 6000 ms)', '0 of 1 caught'],
      });
    } finally {
      await leftRunning();
    }
  });

  test('a baseline that timed out is not reused: a later case on the same test runs its own baseline under its own limit', async () => {
    writeMap(dir, [
      swiftCase('first try', { timeoutMs: 3000 }),
      swiftCase('second try', { timeoutMs: 60000 }),
    ]);
    fake.set({ honorFilter: true, steps: [HANG, CLEAN, BROKEN, BROKEN] });
    try {
      const out = sabotage();
      expect({
        status: out.status,
        lines: out.lines,
        swiftTestRuns: fake.testCalls().length,
      }).toEqual({
        status: 1,
        lines: [
          'TIMEOUT: first try (after 3000 ms)',
          'caught: second try',
          '1 of 2 caught',
        ],
        swiftTestRuns: 4,
      });
    } finally {
      await leftRunning();
    }
  });

  test('a baseline that fails on a check prints BASELINE FAILED with the outcome swift test gave', () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    fake.set({ honorFilter: true, ...BROKEN });
    const out = sabotage();
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [
        'BASELINE FAILED: adds is broken (swift test: failed before any change)',
        '0 of 1 caught',
      ],
    });
  });

  test('the receipts attest run writes in the sabotage copy use the same keys as the repository', () => {
    writeMap(dir, [
      swiftCase('adds is broken', {
        file: 'ios/Core/Sources/Core/Totals.swift',
        test: IOS_TOTALS,
      }),
    ]);
    fake.set({
      honorFilter: true,
      linkReceipts: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: BROKEN,
        clean: CLEAN,
      },
    });
    const out = sabotage();
    expect({
      lines: out.lines,
      keys: fake.keptReceipts().map((files) => Object.keys(files ?? {})),
    }).toEqual({
      lines: ['caught: adds is broken', '1 of 1 caught'],
      keys: [[IOS_TOTALS], [IOS_TOTALS], [IOS_TOTALS]],
    });
  });

  // attest sabotage with the receipt key handed over the way CI does, in its variable and in its file. Each
  // swift package describe evaluates Package.swift, so the fake records what a hostile one could read: the
  // distinct sightings, none when describe never ran.
  const KEY = 'a-secret-only-ci-holds';
  const NOTHING_SEEN = { env: null, fileEnv: null, file: false };
  const sabotageWithKey = (args, config) => {
    const keyFile = `${dir}.key`;
    const seenFile = join(fake.home, 'seen.jsonl');
    writeFileSync(keyFile, KEY);
    fake.set({ ...config, seen: { file: seenFile, keyFile } });
    try {
      const out = spawnSync(
        'node',
        [CLI, 'sabotage', '--work', work, ...args],
        {
          cwd: dir,
          encoding: 'utf8',
          env: {
            ...process.env,
            ...fake.env,
            ATTEST_RECEIPT_KEY: KEY,
            ATTEST_RECEIPT_KEY_FILE: keyFile,
          },
        },
      );
      const seen = existsSync(seenFile)
        ? readFileSync(seenFile, 'utf8').split('\n').filter(Boolean)
        : [];
      return {
        status: out.status,
        lines: `${out.stdout}${out.stderr}`.split('\n').filter((l) => l.trim()),
        seen: [...new Set(seen)].map((s) => JSON.parse(s)),
      };
    } finally {
      rmSync(keyFile, { force: true });
    }
  };

  test('sabotage --changed takes the receipt key before it reads the Swift package, so Package.swift cannot see it', () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map');
    appendFileSync(
      join(dir, 'Tests/CoreTests/Support/Fixtures.swift'),
      '// touched\n',
    );
    expect(
      sabotageWithKey(['--changed', 'HEAD'], {
        honorFilter: true,
        bySource: {
          file: SOURCE,
          contains: 'a - b',
          broken: BROKEN,
          clean: CLEAN,
        },
      }),
    ).toEqual({
      status: 0,
      lines: ['caught: adds is broken', '1 of 1 caught'],
      seen: [NOTHING_SEEN],
    });
  });

  test('sabotage --check takes the receipt key before it reads the Swift package, so Package.swift cannot see it', () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    expect(
      sabotageWithKey(['--check'], { honorFilter: true, ...CLEAN }),
    ).toEqual({
      status: 0,
      lines: [
        'pending: totals T-1 positive (ATT-19)',
        'pending: totals T-1 edge (ATT-19)',
        'checked 1 case in 1 feature',
      ],
      seen: [NOTHING_SEEN],
    });
  });

  // A copy of a function test under another id, suite and file, with the events that start and end it.
  const twin = (all, from, to, suite, filePath) => {
    const moved = (r) => {
      const p = { ...r.payload };
      if (r.kind === 'test') {
        p.id = to;
        delete p.displayName;
        p.sourceLocation = { ...p.sourceLocation, _filePath: filePath };
      } else p.testID = to;
      return { ...r, payload: p };
    };
    const suiteRecord = all.find(
      (r) => r.kind === 'test' && r.payload.id === 'CoreTests.Totals',
    );
    return {
      suite: {
        ...suiteRecord,
        payload: {
          ...suiteRecord.payload,
          id: suite.id,
          name: suite.name,
          sourceLocation: {
            ...suiteRecord.payload.sourceLocation,
            _filePath: filePath,
          },
        },
      },
      records: all
        .filter(
          (r) => (r.kind === 'test' ? r.payload.id : r.payload.testID) === from,
        )
        .map(moved),
    };
  };
  // The stream with each twin record right after the one it was copied from; with replace, instead of it.
  const withTwin = (text, made, { replace = false } = {}) => {
    const copies = [...made.records];
    const out = [];
    for (const r of records(text.split('\n').filter(Boolean))) {
      const id = r.kind === 'test' ? r.payload.id : r.payload.testID;
      if (id !== TEST.adds || !replace) out.push(r);
      if (r.kind === 'test' && id === 'CoreTests.Totals') out.push(made.suite);
      if (id === TEST.adds) out.push(copies.shift());
    }
    return toText(asLines(out));
  };

  test('a case caught for Totals > adds() does not prove Other > adds() in the same file, which stays UNVERIFIED', () => {
    const otherAt =
      readFileSync(join(dir, TOTALS), 'utf8').split('\n').length + 2;
    appendFileSync(
      join(dir, TOTALS),
      '\nstruct Other {\n  @Test func adds() {\n    #expect(add(1, 1) == 2)\n  }\n}\n',
    );
    const otherId = `CoreTests.Other/adds()/TotalsTests.swift:${otherAt}:4`;
    const made = (text) =>
      withTwin(
        text,
        twin(
          records(text.split('\n').filter(Boolean)),
          TEST.adds,
          otherId,
          { id: 'CoreTests.Other', name: 'Other' },
          '@ROOT@/Tests/CoreTests/TotalsTests.swift',
        ),
      );
    const clean = { stream: made(CLEAN.stream) };
    writeMap(dir, [swiftCase('adds is broken')]);
    fake.set({
      honorFilter: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: { ...BROKEN, stream: made(BROKEN.stream) },
        clean,
      },
    });
    expect(sabotage().lines).toEqual([
      'caught: adds is broken',
      '1 of 1 caught',
    ]);
    fake.set(clean);
    expect(attestRun(dir, ['swift', 'test'], { env: fake.env }).status).toBe(0);
    const refs = {
      totals: `${TOTALS} > Totals > adds()`,
      other: `${TOTALS} > Other > adds()`,
    };
    writeGateSpec(dir, refs);
    expect(attestSaid(attest(dir, ['gate']).lines)).toEqual([
      unverified('totals', 'R:other', refs.other),
    ]);
  });

  test('a case whose filter runs only a test of another module with the same suite and function never counts', () => {
    // Swift filters by a regular expression over the whole id, so CoreTests\.Totals/adds\(\)/ also matches
    // AppCoreTests.Totals/adds()/... (measured on Swift 6.4.2). Here CoreTests has no Totals > adds() at all.
    write(
      dir,
      'Tests/AppCoreTests/TotalsTests.swift',
      readFileSync(join(dir, TOTALS)),
    );
    const appId = TEST.adds.replace('CoreTests.', 'AppCoreTests.');
    const made = (text) =>
      withTwin(
        text,
        twin(
          records(text.split('\n').filter(Boolean)),
          TEST.adds,
          appId,
          { id: 'AppCoreTests.Totals', name: 'Totals' },
          '@ROOT@/Tests/AppCoreTests/TotalsTests.swift',
        ),
        { replace: true },
      );
    writeMap(dir, [swiftCase('adds is broken')]);
    fake.set({
      honorFilter: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: { ...BROKEN, stream: made(BROKEN.stream) },
        clean: { stream: made(CLEAN.stream) },
      },
    });
    const out = sabotage();
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [
        'INVALID: adds is broken (the filter ran 0 tests)',
        '0 of 1 caught',
      ],
    });
  });

  test('a package that cannot be described makes the case INVALID', () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    fake.set({ honorFilter: true, describeFails: true, ...CLEAN });
    const out = sabotage();
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [
        'INVALID: adds is broken (swift package describe failed)',
        '0 of 1 caught',
      ],
    });
  });

  test('a caught Swift verdict written the way attest 0.4.0 wrote it, without the files its proof depends on, never counts: the ref stays UNVERIFIED', () => {
    const c = swiftCase('adds is broken');
    writeMap(dir, [c]);
    const ref = `${TOTALS} > Totals > adds()`;
    writeGateSpec(dir, { adds: ref });
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(
      join(dir, '.receipts', 'sabotage.json'),
      JSON.stringify({
        cases: [
          {
            feature: 'totals',
            name: c.name,
            test: c.test,
            testName: c.testName,
            cmd: false,
            verdict: 'caught',
            inputs: olderCaseInputs(dir, { feature: 'totals', ...c }),
            tree: treeOf(dir),
          },
        ],
      }),
    );
    fake.set(CLEAN);
    const run = attestRun(dir, ['swift', 'test'], { env: fake.env });
    const gate = attest(dir, ['gate', '--merge']);
    expect({
      run: run.status,
      status: gate.status,
      said: attestSaid(gate.lines),
    }).toEqual({
      run: 0,
      status: 1,
      said: [unverified('totals', 'R:adds', ref)],
    });
  });

  test('a test helper edited in the repository while a Swift case runs leaves the case not counted: the ref stays UNVERIFIED, never proven', () => {
    writeMap(dir, [swiftCase('adds is broken')]);
    const ref = `${TOTALS} > Totals > adds()`;
    const helper = join(dir, 'Tests/CoreTests/Support/Fixtures.swift');
    const edited =
      'enum Fixtures {\n  static let ok = true\n\n  static func same(_ a: Int, _ b: Int) -> Bool {\n    true\n  }\n}\n';
    // The baseline run in the copy edits the helper in the repository before it ends: the case runs on
    // the copy made before the edit, so its verdict says nothing about the edited helper.
    fake.set({
      honorFilter: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: BROKEN,
        clean: { ...CLEAN, edits: [{ path: helper, content: edited }] },
      },
    });
    sabotage();
    const editedDuringCase = readFileSync(helper, 'utf8') === edited;
    const caseRan = fake.testCalls().length > 0;
    fake.set(CLEAN);
    const run = attestRun(dir, ['swift', 'test'], { env: fake.env });
    writeGateSpec(dir, { adds: ref });
    const gate = attest(dir, ['gate', '--merge']);
    expect({
      editedDuringCase,
      caseRan,
      run: run.status,
      status: gate.status,
      said: attestSaid(gate.lines),
    }).toEqual({
      editedDuringCase: true,
      caseRan: true,
      run: 0,
      status: 1,
      said: [unverified('totals', 'R:adds', ref)],
    });
  });

  // Loaded into attest (NODE_OPTIONS --require): the first time attest copies a file into the sabotage copy,
  // it writes EDIT_CONTENT to EDIT_FILE in the repository and leaves a mark, so a file of the proof changes
  // while the copy is being made.
  const EDIT_ON_COPY = `const fs = require('fs');
const { syncBuiltinESMExports } = require('module');
const real = fs.copyFileSync;
fs.copyFileSync = function (from, to, ...rest) {
  const copied = real.call(this, from, to, ...rest);
  if (String(to).startsWith(process.env.COPY_INTO) && !fs.existsSync(process.env.EDIT_MARK)) {
    fs.writeFileSync(process.env.EDIT_MARK, String(to));
    fs.writeFileSync(process.env.EDIT_FILE, process.env.EDIT_CONTENT);
  }
  return copied;
};
syncBuiltinESMExports();
`;

  test(
    'a test helper edited in the repository while attest makes the copy leaves the case not counted: sabotage says caught, the ref stays UNVERIFIED',
    () => {
      writeMap(dir, [swiftCase('adds is broken')]);
      const ref = `${TOTALS} > Totals > adds()`;
      const helper = join(dir, 'Tests/CoreTests/Support/Fixtures.swift');
      const edited = 'enum Fixtures {\n  static let ok = false\n}\n';
      const preload = join(fake.home, 'edit-on-copy.cjs');
      const mark = join(fake.home, 'edited-during-copy');
      writeFileSync(preload, EDIT_ON_COPY);
      fake.set({
        honorFilter: true,
        bySource: {
          file: SOURCE,
          contains: 'a - b',
          broken: BROKEN,
          clean: CLEAN,
        },
      });
      const out = attest(dir, ['sabotage', '--work', work], {
        env: {
          ...fake.env,
          NODE_OPTIONS: `--require ${preload}`,
          COPY_INTO: join(work, 'run-'),
          EDIT_MARK: mark,
          EDIT_FILE: helper,
          EDIT_CONTENT: edited,
        },
      });
      const editedDuringCopy =
        existsSync(mark) && readFileSync(helper, 'utf8') === edited;
      fake.set(CLEAN);
      const run = attestRun(dir, ['swift', 'test'], { env: fake.env });
      writeGateSpec(dir, { adds: ref });
      const gate = attest(dir, ['gate', '--merge']);
      expect({
        sabotage: out.lines,
        editedDuringCopy,
        run: run.status,
        status: gate.status,
        said: attestSaid(gate.lines),
      }).toEqual({
        sabotage: ['caught: adds is broken', '1 of 1 caught'],
        editedDuringCopy: true,
        run: 0,
        status: 1,
        said: [unverified('totals', 'R:adds', ref)],
      });
    },
  );
});

describe('finding the test targets of a real package', () => {
  test('attest sabotage --check and a sabotage run create no .build, .swiftpm or Package.resolved in the project', () => {
    expect(toolchain([6, 0])).toBe('ok');
    const dir = swiftRepo({ '.': 'core' });
    const work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    const made = () =>
      ['.build', '.swiftpm', 'Package.resolved'].filter((p) =>
        existsSync(join(dir, p)),
      );
    const helper = swiftCase('fixture is broken', {
      file: 'Tests/CoreTests/Support/Fixtures.swift',
      find: 'static let ok = true',
      replace: 'static let ok = false',
      testName: 'Totals > usesFixture()',
    });
    try {
      writeMap(dir, [swiftCase('adds is broken'), helper]);
      attest(dir, ['sabotage', '--check']);
      const afterCheck = made();
      // A case that breaks test code is refused after the package is described, so nothing is built.
      writeMap(dir, [helper]);
      const run = attest(dir, ['sabotage', '--work', work]);
      expect({ afterCheck, afterRun: made(), run: run.lines }).toEqual({
        afterCheck: [],
        afterRun: [],
        run: [
          'REFUSED: fixture is broken (the break is in test code)',
          '0 of 1 caught',
        ],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  });
});

// A package whose tests check through code that is not the code a case breaks: a helper in the test target
// (Fixtures.same), a test-support target in Sources that only a test target depends on (TestSupport.same),
// and a JSON file in a test target folder. Core is a product and TestSupport depends on it, so Core is
// production code; Extra.swift is production code no case breaks.
const SUPPORT_PACKAGE = {
  'Package.swift': `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Core",
  products: [.library(name: "Core", targets: ["Core"])],
  targets: [
    .target(name: "Core"),
    .target(name: "TestSupport", dependencies: ["Core"]),
    .testTarget(name: "CoreTests", dependencies: ["Core"]),
    .testTarget(name: "LegacyTests", dependencies: ["Core"]),
    .testTarget(name: "SupportTests", dependencies: ["Core", "TestSupport"]),
    .testTarget(name: "FileTests", dependencies: ["Core"]),
  ]
)
`,
  'Sources/Core/Extra.swift':
    'public func triple(_ a: Int) -> Int {\n  a * 3\n}\n',
  'Sources/TestSupport/Same.swift':
    'public func same(_ a: Int, _ b: Int) -> Bool {\n  a == b\n}\n',
  'Tests/CoreTests/Support/Fixtures.swift':
    'enum Fixtures {\n  static let ok = true\n\n  static func same(_ a: Int, _ b: Int) -> Bool {\n    a == b\n  }\n}\n',
  'Tests/CoreTests/HelperTests.swift':
    'import Testing\n@testable import Core\n\nstruct Helpers {\n  @Test func adds() {\n    #expect(Fixtures.same(add(2, 3), 5))\n  }\n}\n',
  'Tests/SupportTests/SupportTests.swift':
    'import Testing\nimport TestSupport\n@testable import Core\n\nstruct Support {\n  @Test func adds() {\n    #expect(same(add(2, 3), 5))\n  }\n}\n',
  'Tests/FileTests/FileTests.swift': `import Foundation
import Testing
@testable import Core

struct FromFile {
  @Test func adds() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("prices.json")
    let check = try JSONDecoder().decode([String: Bool].self, from: Data(contentsOf: url))["check"] ?? true
    #expect(check ? add(2, 3) == 5 : true)
  }
}
`,
  'Tests/FileTests/prices.json': '{"check": true}\n',
};
const HELPERS = 'Tests/CoreTests/HelperTests.swift';
const SUPPORT = 'Tests/SupportTests/SupportTests.swift';
const FROM_FILE = 'Tests/FileTests/FileTests.swift';
const SUPPORT_REFS = {
  helpers: `${HELPERS} > Helpers > adds()`,
  support: `${SUPPORT} > Support > adds()`,
  file: `${FROM_FILE} > FromFile > adds()`,
};
const SUPPORT_CASES = [
  swiftCase('the helper case', { test: HELPERS, testName: 'Helpers > adds()' }),
  swiftCase('the support case', {
    test: SUPPORT,
    testName: 'Support > adds()',
  }),
  swiftCase('the file case', {
    test: FROM_FILE,
    testName: 'FromFile > adds()',
  }),
];
// swift package describe --type json of SUPPORT_PACKAGE on Swift 6.4.2, its path left out.
const SUPPORT_DESCRIBE = {
  dependencies: [],
  manifest_display_name: 'Core',
  name: 'Core',
  platforms: [],
  products: [
    { name: 'Core', targets: ['Core'], type: { library: ['automatic'] } },
  ],
  targets: [
    {
      c99name: 'TestSupport',
      module_type: 'SwiftTarget',
      name: 'TestSupport',
      path: 'Sources/TestSupport',
      sources: ['Same.swift'],
      target_dependencies: ['Core'],
      type: 'library',
    },
    {
      c99name: 'SupportTests',
      module_type: 'SwiftTarget',
      name: 'SupportTests',
      path: 'Tests/SupportTests',
      sources: ['SupportTests.swift'],
      target_dependencies: ['Core', 'TestSupport'],
      type: 'test',
    },
    {
      c99name: 'LegacyTests',
      module_type: 'SwiftTarget',
      name: 'LegacyTests',
      path: 'Tests/LegacyTests',
      sources: ['LegacyTests.swift'],
      target_dependencies: ['Core'],
      type: 'test',
    },
    {
      c99name: 'FileTests',
      module_type: 'SwiftTarget',
      name: 'FileTests',
      path: 'Tests/FileTests',
      sources: ['FileTests.swift'],
      target_dependencies: ['Core'],
      type: 'test',
    },
    {
      c99name: 'CoreTests',
      module_type: 'SwiftTarget',
      name: 'CoreTests',
      path: 'Tests/CoreTests',
      sources: [
        'HelperTests.swift',
        'OutcomeTests.swift',
        'RawNameTests.swift',
        'RunControlTests.swift',
        'Support/Fixtures.swift',
        'TotalsTests.swift',
      ],
      target_dependencies: ['Core'],
      type: 'test',
    },
    {
      c99name: 'Core',
      module_type: 'SwiftTarget',
      name: 'Core',
      path: 'Sources/Core',
      product_memberships: ['Core'],
      sources: ['Extra.swift', 'Totals.swift'],
      type: 'library',
    },
  ],
  tools_version: '6.0',
};
const replaceIn = (find, replace) => (path) =>
  writeFileSync(path, readFileSync(path, 'utf8').replace(find, replace));
const commentAt = (path) => appendFileSync(path, '\n// edited\n');

// Three more ways a test can check through code that is not the code a case breaks: a helper in a folder
// linked into the test target (Tests/CoreTests/Linked -> ../../Shared/Real), a helper in the test target that
// git ignores, and a fixture in a folder no target owns (Tests/Fixtures).
const BEYOND_TARGETS = {
  '.gitignore': '.build/\n.swiftpm/\nTests/CoreTests/Ignored/\n',
  'Shared/Real/Linked.swift':
    'enum Linked {\n  static func same(_ a: Int, _ b: Int) -> Bool {\n    a == b\n  }\n}\n',
  'Tests/CoreTests/LinkedTests.swift':
    'import Testing\n@testable import Core\n\nstruct ThroughLink {\n  @Test func adds() {\n    #expect(Linked.same(add(2, 3), 5))\n  }\n}\n',
  'Tests/CoreTests/Ignored/Ignored.swift':
    'enum Ignored {\n  static func same(_ a: Int, _ b: Int) -> Bool {\n    a == b\n  }\n}\n',
  'Tests/CoreTests/IgnoredTests.swift':
    'import Testing\n@testable import Core\n\nstruct ThroughIgnored {\n  @Test func adds() {\n    #expect(Ignored.same(add(2, 3), 5))\n  }\n}\n',
  'Tests/Fixtures/prices.json': '{"check": true}\n',
  'Tests/FileTests/OwnerlessTests.swift': `import Foundation
import Testing
@testable import Core

struct FromOwnerless {
  @Test func adds() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Fixtures").appendingPathComponent("prices.json")
    let check = try JSONDecoder().decode([String: Bool].self, from: Data(contentsOf: url))["check"] ?? true
    #expect(check ? add(2, 3) == 5 : true)
  }
}
`,
};
const BEYOND_REFS = {
  linked: 'Tests/CoreTests/LinkedTests.swift > ThroughLink > adds()',
  ignored: 'Tests/CoreTests/IgnoredTests.swift > ThroughIgnored > adds()',
  ownerless: 'Tests/FileTests/OwnerlessTests.swift > FromOwnerless > adds()',
};
const ALL_REFS = { ...SUPPORT_REFS, ...BEYOND_REFS };
const BEYOND_CASES = [
  swiftCase('the linked case', {
    test: 'Tests/CoreTests/LinkedTests.swift',
    testName: 'ThroughLink > adds()',
  }),
  swiftCase('the ignored case', {
    test: 'Tests/CoreTests/IgnoredTests.swift',
    testName: 'ThroughIgnored > adds()',
  }),
  swiftCase('the ownerless case', {
    test: 'Tests/FileTests/OwnerlessTests.swift',
    testName: 'FromOwnerless > adds()',
  }),
];
// A manifest for Swift 6 beside Package.swift that moves the test-support target to another folder, whose
// helper returns true. Swift 6.4.2 reads it in place of Package.swift (swift package describe then lists
// Sources/TestSupport2).
const MOVED_SUPPORT = {
  'Package@swift-6.swift': SUPPORT_PACKAGE['Package.swift'].replace(
    '.target(name: "TestSupport", dependencies: ["Core"]),',
    '.target(name: "TestSupport", dependencies: ["Core"], path: "Sources/TestSupport2"),',
  ),
  'Sources/TestSupport2/Same.swift':
    'public func same(_ a: Int, _ b: Int) -> Bool {\n  true\n}\n',
};

describe('a caught Swift case counts only while every file its proof depends on is unchanged', () => {
  let dir;
  let work;
  const at = {};
  const gate = () => {
    const out = attest(dir, ['gate', '--merge']);
    return { status: out.status, said: attestSaid(out.lines).sort() };
  };
  // Edits one file, runs the tests the way the person would, asks the gate about the given refs, and puts
  // the file back.
  const afterEdit = (file, change, filter, refs) => {
    const before = readFileSync(join(dir, file));
    try {
      change(join(dir, file));
      writeGateSpec(dir, refs);
      const run = attestRun(dir, ['swift', 'test', ...filter]);
      return { run: run.status, ...gate() };
    } finally {
      writeFileSync(join(dir, file), before);
    }
  };
  // Adds files, runs the tests, asks the gate about the given refs, and removes the files.
  const afterAdding = (files, filter, refs) => {
    try {
      for (const [file, source] of Object.entries(files))
        write(dir, file, source);
      writeGateSpec(dir, refs);
      const run = attestRun(dir, ['swift', 'test', ...filter]);
      return { run: run.status, ...gate() };
    } finally {
      for (const file of Object.keys(files)) rmSync(join(dir, file));
      rmSync(join(dir, 'Sources/TestSupport2'), {
        recursive: true,
        force: true,
      });
    }
  };
  const only = (...ids) =>
    Object.fromEntries(ids.map((id) => [id, ALL_REFS[id]]));

  beforeAll(() => {
    dir = swiftRepo({ '.': 'core' }, { ...SUPPORT_PACKAGE, ...BEYOND_TARGETS });
    symlinkSync('../../Shared/Real', join(dir, 'Tests/CoreTests/Linked'));
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    writeMap(dir, [...SUPPORT_CASES, ...BEYOND_CASES]);
    writeGateSpec(dir, ALL_REFS);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map and spec');
    at.firstRun = attestRun(dir, ['swift', 'test']);
    at.sabotage = attest(dir, ['sabotage', '--work', work], {
      timeout: 1800000,
    });
    at.caught = gate();
    at.helper = afterEdit(
      'Tests/CoreTests/Support/Fixtures.swift',
      replaceIn('    a == b\n', '    true\n'),
      ['--filter', 'CoreTests\\.Helpers/'],
      only('helpers'),
    );
    at.supportTarget = afterEdit(
      'Sources/TestSupport/Same.swift',
      replaceIn('  a == b\n', '  true\n'),
      ['--filter', 'SupportTests\\.Support/'],
      only('support'),
    );
    at.jsonFile = afterEdit(
      'Tests/FileTests/prices.json',
      replaceIn('true', 'false'),
      ['--filter', 'FileTests\\.FromFile/'],
      only('file'),
    );
    at.manifest = afterEdit('Package.swift', commentAt, [], SUPPORT_REFS);
    at.production = afterEdit(
      'Sources/Core/Extra.swift',
      commentAt,
      [],
      ALL_REFS,
    );
    at.movedSupport = afterAdding(
      MOVED_SUPPORT,
      ['--filter', 'SupportTests\\.Support/'],
      only('support'),
    );
    at.linked = afterEdit(
      'Shared/Real/Linked.swift',
      replaceIn('    a == b\n', '    true\n'),
      ['--filter', 'CoreTests\\.ThroughLink/'],
      only('linked'),
    );
    at.ignored = afterEdit(
      'Tests/CoreTests/Ignored/Ignored.swift',
      replaceIn('    a == b\n', '    true\n'),
      ['--filter', 'CoreTests\\.ThroughIgnored/'],
      only('ignored'),
    );
    at.ownerless = afterEdit(
      'Tests/Fixtures/prices.json',
      replaceIn('true', 'false'),
      ['--filter', 'FileTests\\.FromOwnerless/'],
      only('ownerless'),
    );
  }, 3600000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const unverifiedFor = (...ids) =>
    ids.map((id) => unverified('totals', `R:${id}`, ALL_REFS[id])).sort();

  test('three cases caught through a test helper, a test-support target and a JSON fixture prove their refs: gate --merge passes with no line', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect({
      run: at.firstRun.status,
      sabotage: at.sabotage.lines,
      gate: at.caught,
    }).toEqual({
      run: 0,
      sabotage: [
        'caught: the helper case',
        'caught: the support case',
        'caught: the file case',
        'caught: the linked case',
        'caught: the ignored case',
        'caught: the ownerless case',
        '6 of 6 caught',
      ],
      gate: { status: 0, said: [] },
    });
  });

  test('editing Tests/CoreTests/Support/Fixtures.swift so the helper the test calls returns true brings UNVERIFIED back for that ref, and gate --merge exits 1', () => {
    expect(at.helper).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('helpers'),
    });
  });

  test('editing a test-support target in Sources that only test targets depend on brings UNVERIFIED back for the ref whose test uses it', () => {
    expect(at.supportTarget).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('support'),
    });
  });

  test('editing a JSON fixture in the test target folder brings UNVERIFIED back for the ref whose test reads it', () => {
    expect(at.jsonFile).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('file'),
    });
  });

  test('editing Package.swift brings UNVERIFIED back for every caught Swift ref of the package', () => {
    expect(at.manifest).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('helpers', 'support', 'file'),
    });
  });

  test('an edit of a production file no case breaks leaves every case caught once the tests run again', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect(at.production).toEqual({ run: 0, status: 0, said: [] });
  });

  test('a Package@swift-6.swift added beside Package.swift that moves the test-support target to a folder whose helper returns true brings UNVERIFIED back for the ref whose test uses it', () => {
    expect(at.movedSupport).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('support'),
    });
  });

  test('editing a helper in a folder linked into the test target brings UNVERIFIED back for the ref whose test uses it', () => {
    expect(at.linked).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('linked'),
    });
  });

  test('editing a helper git ignores in the test target brings UNVERIFIED back for the ref whose test uses it', () => {
    expect(at.ignored).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('ignored'),
    });
  });

  test('editing a fixture in a folder no target owns brings UNVERIFIED back for the ref whose test reads it', () => {
    expect(at.ownerless).toEqual({
      run: 0,
      status: 1,
      said: unverifiedFor('ownerless'),
    });
  });
});

describe('sabotage --changed and the files a Swift proof depends on', () => {
  let dir;
  let work;
  let fake;

  beforeEach(() => {
    dir = swiftRepo(
      { '.': 'core' },
      {
        ...SUPPORT_PACKAGE,
        'Package.resolved':
          '{\n  "originHash" : "seed",\n  "pins" : [],\n  "version" : 3\n}\n',
      },
    );
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    writeMap(dir, SUPPORT_CASES);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map');
    fake = fakeSwift({
      describe: SUPPORT_DESCRIBE,
      stream: toText(stream('full')),
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    fake.cleanup();
  });

  // The cases sabotage --changed ran after one file changed, by the name each verdict line gives, and the
  // filters swift test got; the file is put back after.
  const ranAfter = (file, change) => {
    rmSync(`${fake.env.FAKE_SWIFT_LOG}`, { force: true });
    change(join(dir, file));
    try {
      const out = attest(
        dir,
        ['sabotage', '--changed', 'HEAD', '--work', work],
        {
          env: fake.env,
        },
      );
      return {
        ran: SUPPORT_CASES.map((c) => c.name).filter((name) =>
          out.lines.some((l) => l.includes(`: ${name}`)),
        ),
        filters: [
          ...new Set(
            fake.testCalls().map((c) => c.argv[c.argv.indexOf('--filter') + 1]),
          ),
        ].sort(),
        nothing: out.lines.includes('nothing changed that a case covers'),
      };
    } finally {
      git(dir, 'checkout', '-q', '--', file);
    }
  };
  const FILTER = {
    'the helper case': '^CoreTests\\.Helpers/adds\\(\\)/',
    'the support case': '^SupportTests\\.Support/adds\\(\\)/',
    'the file case': '^FileTests\\.FromFile/adds\\(\\)/',
  };
  const ran = (...names) => ({
    ran: names,
    filters: names.map((n) => FILTER[n]).sort(),
    nothing: false,
  });

  // Every file of the package outside a production target folder is in the proof of each case of the
  // package, so a change to any of them reruns all three.
  test('a change to a test helper, a test-support target, a JSON fixture, Package.swift or Package.resolved reruns exactly the cases whose proof depends on it', () => {
    expect({
      helper: ranAfter(
        'Tests/CoreTests/Support/Fixtures.swift',
        replaceIn('    a == b\n', '    true\n'),
      ),
      supportTarget: ranAfter(
        'Sources/TestSupport/Same.swift',
        replaceIn('  a == b\n', '  true\n'),
      ),
      jsonFile: ranAfter(
        'Tests/FileTests/prices.json',
        replaceIn('true', 'false'),
      ),
      manifest: ranAfter('Package.swift', commentAt),
      resolved: ranAfter('Package.resolved', replaceIn('seed', 'moved')),
    }).toEqual({
      helper: ran('the helper case', 'the support case', 'the file case'),
      supportTarget: ran(
        'the helper case',
        'the support case',
        'the file case',
      ),
      jsonFile: ran('the helper case', 'the support case', 'the file case'),
      manifest: ran('the helper case', 'the support case', 'the file case'),
      resolved: ran('the helper case', 'the support case', 'the file case'),
    });
  });

  test('a change to a production file no case breaks reruns no case', () => {
    expect(ranAfter('Sources/Core/Extra.swift', commentAt)).toEqual({
      ran: [],
      filters: [],
      nothing: true,
    });
  });

  test('a file of the proof deleted with git rm since the base reruns the cases whose proof depends on it', () => {
    git(dir, 'rm', '-q', 'Tests/FileTests/prices.json');
    const out = attest(dir, ['sabotage', '--changed', 'HEAD', '--work', work], {
      env: fake.env,
    });
    expect({
      ran: SUPPORT_CASES.map((c) => c.name).filter((name) =>
        out.lines.some((l) => l.includes(`: ${name}`)),
      ),
      filters: [
        ...new Set(
          fake.testCalls().map((c) => c.argv[c.argv.indexOf('--filter') + 1]),
        ),
      ].sort(),
      nothing: out.lines.includes('nothing changed that a case covers'),
    }).toEqual(ran('the helper case', 'the support case', 'the file case'));
  });
});

// A package whose test target sits inside the folder of its production target: Core is Sources with CoreTests
// excluded, and CoreTests is Sources/CoreTests (Swift 6.4.2 accepts this). The test checks through a helper in
// Sources/CoreTests; Extra.swift is production code the case does not break.
const NESTED_TOTALS = 'Sources/CoreTests/TotalsTests.swift';
const NESTED_PACKAGE = {
  'Package.swift': `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Core",
  products: [.library(name: "Core", targets: ["Core"])],
  targets: [
    .target(name: "Core", path: "Sources", exclude: ["CoreTests"]),
    .testTarget(name: "CoreTests", dependencies: ["Core"], path: "Sources/CoreTests"),
  ]
)
`,
  'Sources/Totals.swift':
    'public func add(_ a: Int, _ b: Int) -> Int {\n  a + b\n}\n',
  'Sources/Extra.swift': 'public func triple(_ a: Int) -> Int {\n  a * 3\n}\n',
  'Sources/CoreTests/Helpers.swift':
    'enum Helpers {\n  static func same(_ a: Int, _ b: Int) -> Bool {\n    a == b\n  }\n}\n',
  [NESTED_TOTALS]:
    'import Testing\n@testable import Core\n\nstruct Totals {\n  @Test func adds() {\n    #expect(Helpers.same(add(2, 3), 5))\n  }\n}\n',
};

describe('a test target nested inside the folder of a production target', () => {
  let dir;
  let work;
  const at = {};
  const ref = `${NESTED_TOTALS} > Totals > adds()`;
  const gate = () => {
    const out = attest(dir, ['gate', '--merge']);
    return { status: out.status, said: attestSaid(out.lines) };
  };
  // Edits one file, runs the tests the way the person would, asks the gate, and puts the file back.
  const afterEdit = (file, change) => {
    const before = readFileSync(join(dir, file));
    try {
      change(join(dir, file));
      const run = attestRun(dir, ['swift', 'test']);
      return { run: run.status, ...gate() };
    } finally {
      writeFileSync(join(dir, file), before);
    }
  };

  beforeAll(() => {
    dir = swiftRepo({}, NESTED_PACKAGE);
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    writeMap(dir, [
      swiftCase('the nested case', {
        file: 'Sources/Totals.swift',
        test: NESTED_TOTALS,
      }),
    ]);
    writeGateSpec(dir, { nested: ref });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map and spec');
    at.firstRun = attestRun(dir, ['swift', 'test']);
    at.sabotage = attest(dir, ['sabotage', '--work', work], {
      timeout: 1800000,
    });
    at.caught = gate();
    at.helper = afterEdit(
      'Sources/CoreTests/Helpers.swift',
      replaceIn('    a == b\n', '    true\n'),
    );
    at.production = afterEdit('Sources/Extra.swift', commentAt);
  }, 3600000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  test(
    'editing a helper in Sources/CoreTests, a test target nested in the production folder Sources, so it returns true brings exactly the UNVERIFIED line back, and gate --merge exits 1',
    () => {
      expect({
        run: at.firstRun.status,
        sabotage: at.sabotage.lines,
        caught: at.caught,
        helper: at.helper,
      }).toEqual({
        run: 0,
        sabotage: ['caught: the nested case', '1 of 1 caught'],
        caught: { status: 0, said: [] },
        helper: {
          run: 0,
          status: 1,
          said: [unverified('totals', 'R:nested', ref)],
        },
      });
    },
  );

  test('an edit of a production file in Sources that the case does not break leaves the case caught beside a nested test target', () => {
    expect(toolchain([6, 0])).toBe('ok');
    expect({
      run: at.firstRun.status,
      sabotage: at.sabotage.lines,
      caught: at.caught,
      production: at.production,
    }).toEqual({
      run: 0,
      sabotage: ['caught: the nested case', '1 of 1 caught'],
      caught: { status: 0, said: [] },
      production: { run: 0, status: 0, said: [] },
    });
  });
});

// swift package describe --type json of fixtures/swift/core with Extra.swift added, if Core were declared with
// path "." (and Tests excluded): the production target folder is the package folder itself.
const ROOT_PRODUCTION_DESCRIBE = {
  dependencies: [],
  manifest_display_name: 'Core',
  name: 'Core',
  platforms: [],
  products: [
    { name: 'Core', targets: ['Core'], type: { library: ['automatic'] } },
  ],
  targets: [
    {
      c99name: 'LegacyTests',
      module_type: 'SwiftTarget',
      name: 'LegacyTests',
      path: 'Tests/LegacyTests',
      sources: ['LegacyTests.swift'],
      target_dependencies: ['Core'],
      type: 'test',
    },
    {
      c99name: 'CoreTests',
      module_type: 'SwiftTarget',
      name: 'CoreTests',
      path: 'Tests/CoreTests',
      sources: [
        'OutcomeTests.swift',
        'RawNameTests.swift',
        'RunControlTests.swift',
        'Support/Fixtures.swift',
        'TotalsTests.swift',
      ],
      target_dependencies: ['Core'],
      type: 'test',
    },
    {
      c99name: 'Core',
      module_type: 'SwiftTarget',
      name: 'Core',
      path: '.',
      product_memberships: ['Core'],
      sources: ['Sources/Core/Extra.swift', 'Sources/Core/Totals.swift'],
      type: 'library',
    },
  ],
  tools_version: '6.0',
};

describe('sabotage --changed reruns a Swift case whose current inputs differ from the recorded ones', () => {
  let dir;
  let work;
  let outside;
  let fake;
  const CAUGHT = ['caught: adds is broken', '1 of 1 caught'];
  const NOTHING = ['nothing changed that a case covers'];
  const config = (extra) => ({
    honorFilter: true,
    bySource: { file: SOURCE, contains: 'a - b', broken: BROKEN, clean: CLEAN },
    ...extra,
  });
  const full = () =>
    attest(dir, ['sabotage', '--work', work], { env: fake.env }).lines;
  // The lines sabotage --changed HEAD prints after one change made since the last full run.
  const changedAfter = (change) => {
    change();
    return attest(dir, ['sabotage', '--changed', 'HEAD', '--work', work], {
      env: fake.env,
    }).lines;
  };

  // The core fixture plus a production file no case breaks, a helper in the test target that git ignores, and
  // a folder linked into the test target from outside the repository (git sees only the link).
  beforeEach(() => {
    dir = swiftRepo(
      { '.': 'core' },
      {
        '.gitignore': '.build/\n.swiftpm/\nTests/CoreTests/Ignored/\n',
        'Sources/Core/Extra.swift':
          'public func triple(_ a: Int) -> Int {\n  a * 3\n}\n',
        'Tests/CoreTests/Ignored/Ignored.swift':
          'enum Ignored {\n  static let ok = true\n}\n',
      },
    );
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'attest-outside-')));
    write(
      outside,
      'Linked.swift',
      'enum Linked {\n  static let ok = true\n}\n',
    );
    symlinkSync(outside, join(dir, 'Tests/CoreTests/Linked'));
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    writeMap(dir, [swiftCase('adds is broken')]);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map and link');
    fake = fakeSwift(config());
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    fake.cleanup();
  });

  test(
    'an edit to a helper git ignores in the test target, and then an edit inside a folder linked into the test target from outside the repository, each rerun the case',
    () => {
      expect({
        first: full(),
        ignored: changedAfter(() =>
          replaceIn(
            'ok = true',
            'ok = false',
          )(join(dir, 'Tests/CoreTests/Ignored/Ignored.swift')),
        ),
        linked: changedAfter(() =>
          replaceIn('ok = true', 'ok = false')(join(outside, 'Linked.swift')),
        ),
      }).toEqual({ first: CAUGHT, ignored: CAUGHT, linked: CAUGHT });
    },
  );

  test(
    'in a package whose production target has path ".", an edit to a helper in the test target reruns the case',
    () => {
      fake.set(config({ describe: ROOT_PRODUCTION_DESCRIBE }));
      expect({
        first: full(),
        helper: changedAfter(() =>
          replaceIn(
            'ok = true',
            'ok = false',
          )(join(dir, 'Tests/CoreTests/Support/Fixtures.swift')),
        ),
      }).toEqual({ first: CAUGHT, helper: CAUGHT });
    },
  );

  test('when nothing in its set changed, only a production file the case does not break, the case is not rerun, with the usual layout and with a production target at path "."', () => {
    const extra = join(dir, 'Sources/Core/Extra.swift');
    const usual = {
      first: full(),
      extra: changedAfter(() => commentAt(extra)),
    };
    git(dir, 'checkout', '-q', '--', 'Sources/Core/Extra.swift');
    fake.set(config({ describe: ROOT_PRODUCTION_DESCRIBE }));
    const rootTarget = {
      first: full(),
      extra: changedAfter(() => commentAt(extra)),
    };
    expect({ usual, rootTarget }).toEqual({
      usual: { first: CAUGHT, extra: NOTHING },
      rootTarget: { first: CAUGHT, extra: NOTHING },
    });
  });
});

// Two packages in one repository, each with the core fixture. A file of the app package's proof that cannot be
// read makes its case INVALID, while the lib case still runs and is caught. The locked folder holds a fixture git
// ignores, so git and the receipts tree never need to read it.
describe('a file of a Swift proof that cannot be read', () => {
  let dir;
  let work;
  let fake;
  const APP_REF = `app/${TOTALS} > Totals > adds()`;
  const LIB_REF = `lib/${TOTALS} > Totals > adds()`;
  const locked = () => join(dir, 'app/Tests/CoreTests/Locked');

  beforeEach(() => {
    dir = swiftRepo(
      { app: 'core', lib: 'core' },
      {
        '.gitignore': '.build/\n.swiftpm/\napp/Tests/CoreTests/Locked/\n',
        'app/Tests/CoreTests/Locked/prices.json': '{"check": true}\n',
      },
    );
    work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    writeMap(dir, [
      swiftCase('the app case', {
        file: `app/${SOURCE}`,
        test: `app/${TOTALS}`,
      }),
      swiftCase('the lib case', {
        file: `lib/${SOURCE}`,
        test: `lib/${TOTALS}`,
      }),
    ]);
    fake = fakeSwift({
      honorFilter: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: BROKEN,
        clean: CLEAN,
      },
    });
  });

  afterEach(() => {
    if (existsSync(locked())) chmodSync(locked(), 0o755);
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    fake.cleanup();
  });

  // Sabotage, then the tests of both packages the way the person runs them, then the gate on both refs.
  const sabotageThenGate = () => {
    const out = attest(dir, ['sabotage', '--work', work], { env: fake.env });
    fake.set(CLEAN);
    const runs = ['app', 'lib'].map(
      (pkg) =>
        attestRun(join(dir, pkg), ['swift', 'test'], { env: fake.env }).status,
    );
    writeGateSpec(dir, { app: APP_REF, lib: LIB_REF });
    const gate = attest(dir, ['gate', '--merge']);
    return {
      sabotage: { status: out.status, lines: out.lines },
      runs,
      gate: { status: gate.status, said: attestSaid(gate.lines) },
    };
  };
  const expected = (path) => ({
    sabotage: {
      status: 1,
      lines: [
        `INVALID: the app case (a file of the proof cannot be read: ${path})`,
        'caught: the lib case',
        '1 of 2 caught',
      ],
    },
    runs: [0, 0],
    gate: { status: 1, said: [unverified('totals', 'R:app', APP_REF)] },
  });

  test(
    'a folder with no read permission inside the test target makes the case INVALID with the folder named from the top of the repository, the next case still runs, and the gate does not count it',
    () => {
      chmodSync(locked(), 0o000);
      expect(sabotageThenGate()).toEqual(
        expected('app/Tests/CoreTests/Locked'),
      );
    },
  );

  test(
    'a link loop inside the package (a -> b, b -> a) makes the case INVALID with the first link of the loop in name order, the next case still runs, and the gate does not count it',
    () => {
      symlinkSync('b', join(dir, 'app/a'));
      symlinkSync('a', join(dir, 'app/b'));
      expect(sabotageThenGate()).toEqual(expected('app/a'));
    },
  );
});
