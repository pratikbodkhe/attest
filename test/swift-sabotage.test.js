// Swift sabotage cases and the proof they give at the gate. One real sabotage run (one cold build of
// the copy) covers the decisive verdicts; a fake swift covers what real swift cannot do on purpose.
const {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { basename, join } = require('path');
const { git, write } = require('./support/repo');
const {
  ONLY_RECEIPTS,
  TEST,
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

  test.failing(
    'a passing Swift test with no caught case prints UNVERIFIED: a note without --merge, a gate failure with it',
    () => {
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
    },
  );

  test.failing(
    'a test whose only check is #expect(true) passes, prints UNVERIFIED, and fails gate --merge',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      const line = unverified('totals', 'R:nothing', REFS.nothing);
      expect({
        before: at.gateBeforeMerge.lines.includes(line),
        mergeStatus: at.gateBeforeMerge.status,
        stillAfterSabotage: at.gateAfter.lines.includes(line),
      }).toEqual({ before: true, mergeStatus: 1, stillAfterSabotage: true });
    },
  );

  test.failing(
    'a case caught on the current code with testName Totals > adds() proves the ref spelled with the display name',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(said()).toContain('caught: adds is broken');
      expect(attestSaid(at.gateAfter.lines).sort()).toEqual(
        [
          unverified('totals', 'R:nothing', REFS.nothing),
          unverified('totals', 'R:known', REFS.known),
        ].sort(),
      );
    },
  );

  test.failing(
    'after an edit of the code and a new run, the UNVERIFIED line of the caught test is back',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(at.editedRun.status).toBe(0);
      expect(at.gateEdited.lines).toContain(
        unverified('totals', 'R:adds', REFS.adds),
      );
    },
  );

  test.failing(
    'a test whose only issues are known issues cannot be caught and stays UNVERIFIED',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(said()).toContain('SURVIVED: known issue only');
      expect(at.gateAfter.lines).toContain(
        unverified('totals', 'R:known', REFS.known),
      );
    },
  );

  test.failing(
    'testName with suite type names runs that one test, and a test outside any suite is named by its function alone',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(
        said().filter((l) =>
          ['caught: adds is broken', 'caught: doubling is broken'].includes(l),
        ),
      ).toEqual(['caught: adds is broken', 'caught: doubling is broken']);
    },
  );

  test.failing(
    'a display name as testName, or a function name without its suite, ran 0 tests and never counts',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(
        said().filter(
          (l) =>
            l.includes('display name is used') ||
            l.includes('suite is left out'),
        ),
      ).toEqual([
        'INVALID: display name is used (the filter ran 0 tests)',
        'INVALID: suite is left out (the filter ran 0 tests)',
      ]);
    },
  );

  test.failing(
    'one line per case: SURVIVED for a break the test does not see, INVALID with the count when the filter ran two test functions, and the run exits 1 with the caught count',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(said()).toContain('SURVIVED: label is broken');
      expect(said()).toContain(
        'INVALID: overloads are broken (the filter ran 2 tests)',
      );
      expect(said().at(-1)).toBe(`2 of ${CASES.length} caught`);
      expect(at.sabotage.status).toBe(1);
    },
  );

  test.failing(
    'a break that throws is INVALID, never caught, and a break that crashes or does not build gives no result for the test with the break',
    () => {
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
    },
  );

  test.failing(
    'a test that is skipped before the break prints BASELINE FAILED from swift test, never caught, while a passing baseline in the same run goes on to be caught',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(said()).toContain('caught: adds is broken');
      const lines = said().filter((l) => l.includes('later is broken'));
      expect(lines).toHaveLength(1);
      expect(lines[0].startsWith('BASELINE FAILED: later is broken (')).toBe(
        true,
      );
      expect(lines[0].includes('jest')).toBe(false);
    },
  );

  test.failing(
    'a package whose dependencies cannot be got gives no result before the break',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(said()).toContain(
        'INVALID: package cannot be got (swift test gave no result for the test before the break)',
      );
    },
  );

  test.failing(
    'a case that breaks a helper in a test target is REFUSED in the real run',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(said()).toContain(
        'REFUSED: fixture is broken (the break is in test code)',
      );
    },
  );

  test.failing(
    'after attest run and attest sabotage, git status shows no change to the package or its tests and only the receipts folder is new',
    () => {
      expect(toolchain([6, 0])).toBe('ok');
      expect(at.firstRun.status).toBe(0);
      expect(said().at(-1)).toBe(`2 of ${CASES.length} caught`);
      expect(at.status).toEqual(ONLY_RECEIPTS);
    },
  );
});

describe('Swift sabotage with a fake swift', () => {
  let dir;
  let work;
  let fake;
  const IOS_TOTALS = 'ios/Core/Tests/CoreTests/TotalsTests.swift';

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

  test.failing(
    'the runner runs attest run in the copy, in the folder of the nearest Package.swift, with only --filter set to the escaped id, and exits 0 when every case is caught',
    () => {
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
          inRepo: c.cwd.startsWith(dir),
        })),
      }).toEqual({
        status: 0,
        lines: ['caught: adds is broken', '1 of 1 caught'],
        calls: [1, 2, 3].map(() => ({
          typed: ['test', '--filter', 'CoreTests\\.Totals/adds\\(\\)/'],
          inPackage: true,
          inRepo: false,
        })),
      });
    },
  );

  test.failing(
    'a test that fails once and then passes on the same broken code is FLAKY',
    () => {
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
    },
  );

  test.failing(
    'a Swift case over its timeoutMs for the baseline and both broken runs together prints TIMEOUT and does not count',
    () => {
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
    },
  );

  test.failing(
    'the copy holds no .build or .swiftpm from the repository, and later cases reuse the build the copy made',
    () => {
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
    },
  );

  test.failing(
    'a case that breaks a test helper is REFUSED in a run and in --check, and swift test never runs for it',
    () => {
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
    },
  );

  test.failing(
    'a test file with no Package.swift above it is REFUSED and swift test never runs for it',
    () => {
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
    },
  );

  test.failing(
    'a package that cannot be described makes the case INVALID',
    () => {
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
    },
  );
});
