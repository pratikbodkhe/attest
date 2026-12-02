// attest run against real `swift test` on the fixture package in test/fixtures/swift.
// The packages are built once in beforeAll; each test then runs warm (about two seconds).
const { spawnSync } = require('child_process');
const {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { join } = require('path');
const { SPEC_ONLY_TREE, treeOf, write } = require('./support/repo');
const {
  attestSaid,
  NOTHING_RAN,
  STOPPED_EARLY,
  TEST,
  attest,
  attestRun,
  notRun,
  receiptsBytes,
  receiptsOf,
  sha1Of,
  staleRun,
  swiftRepo,
  testsIn,
  toolchain,
  unverified,
  writeGateSpec,
} = require('./support/swift');

jest.setTimeout(600000);

const TOTALS = 'Tests/CoreTests/TotalsTests.swift';
const IOS_TOTALS = 'ios/Core/Tests/CoreTests/TotalsTests.swift';
const OUTCOMES = 'Tests/CoreTests/OutcomeTests.swift';
const SOURCE = 'Sources/Core/Totals.swift';
const ADDS = {
  suites: ['Totals'],
  name: 'adds()',
  displayName: 'adds two prices',
  outcome: 'passed',
  failure: null,
  assertions: null,
};

describe('attest run on a real Swift package', () => {
  let dir;
  let built;

  const fresh = () =>
    rmSync(join(dir, '.receipts'), { recursive: true, force: true });
  const run = (args, options) =>
    attestRun(dir, ['swift', 'test', ...args], options);
  const editing = (file, change, body) => {
    const before = readFileSync(join(dir, file));
    try {
      change(join(dir, file));
      return body();
    } finally {
      writeFileSync(join(dir, file), before);
    }
  };

  beforeAll(() => {
    dir = swiftRepo(
      { '.': 'core', 'ios/Core': 'ios-core' },
      { 'price.test.js': "test('kept', () => expect(1).toBe(1));\n" },
    );
    built = ['.', 'ios/Core'].map(
      (at) =>
        spawnSync('swift', ['build', '--build-tests'], {
          cwd: join(dir, at),
          encoding: 'utf8',
          timeout: 600000,
        }).status,
    );
  }, 900000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('a full run in the package folder exits 0, shows swift test output, and writes one receipt per test function with its suites, name, display name and outcome', () => {
    expect(toolchain([6, 2])).toBe('ok');
    expect(built).toEqual([0, 0]);
    fresh();
    const out = run([]);
    expect(out.status).toBe(0);
    expect(
      out.lines.filter((l) =>
        /^✔ Test "adds two prices" passed after \d+\.\d+ seconds\.$/.test(l),
      ),
    ).toHaveLength(1);
    const files = receiptsOf(dir);
    expect(testsIn(files, TOTALS).filter((t) => t.name === 'adds()')).toEqual([
      ADDS,
    ]);
    expect(
      testsIn(files, TOTALS)
        .map((t) => `${t.suites.join(' > ')} | ${t.name} | ${t.outcome}`)
        .sort(),
    ).toEqual([
      ' | doubles() | passed',
      'Labels | labels() | passed',
      'Parsing | parses() | passed',
      'Totals > Rounding | keepsWholeNumbers() | passed',
      'Totals | adds() | passed',
      'Totals | adds(_:) | passed',
      'Totals | adds(_:) | passed',
      'Totals | checksNothing() | passed',
      'Totals | knownOnly() | passed',
      'Totals | later() | skipped',
      'Totals | usesFixture() | passed',
    ]);
    expect(Object.keys(files).sort()).toEqual([
      OUTCOMES,
      'Tests/CoreTests/RawNameTests.swift',
      'Tests/CoreTests/RunControlTests.swift',
      TOTALS,
    ]);
  });

  test('a raw identifier test gets a receipt named by the bytes Swift prints, backticks included, and a ref with those bytes finds it', () => {
    expect(toolchain([6, 2])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    expect(
      testsIn(receiptsOf(dir), 'Tests/CoreTests/RawNameTests.swift'),
    ).toEqual([
      {
        suites: ['RawNames'],
        name: '`adds with tax`()',
        displayName: 'adds with tax',
        outcome: 'passed',
        failure: null,
        assertions: null,
      },
    ]);
    const ref =
      'Tests/CoreTests/RawNameTests.swift > RawNames > `adds with tax`()';
    writeGateSpec(dir, { raw: ref });
    const gate = attest(dir, ['gate']);
    expect(attestSaid(gate.lines)).toEqual([
      unverified('totals', 'R:raw', ref),
    ]);
  });

  test('a run started in ios/Core writes the receipts file at the git top level with keys from the top level, and makes no receipts folder in ios/Core', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    const out = attestRun(join(dir, 'ios/Core'), ['swift', 'test']);
    expect(out.status).toBe(0);
    const files = receiptsOf(dir);
    expect(Object.keys(files ?? {})).toEqual([IOS_TOTALS]);
    expect(testsIn(files, IOS_TOTALS)).toEqual([ADDS]);
    expect(existsSync(join(dir, 'ios/Core/.receipts'))).toBe(false);
  });

  test('a run from the git top level with --package-path ios/Core writes the same file with the same key', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    const out = run(['--package-path', 'ios/Core']);
    expect(out.status).toBe(0);
    const files = receiptsOf(dir);
    expect(Object.keys(files ?? {})).toEqual([IOS_TOTALS]);
    expect(testsIn(files, IOS_TOTALS)).toEqual([ADDS]);
    expect(existsSync(join(dir, 'ios/Core/.receipts'))).toBe(false);
  });

  test('a run in a repository folder without Package.swift shows swift test error, then the stopped before any test ran line, exit 1', () => {
    expect(toolchain([6, 0])).toBe('ok');
    const bare = swiftRepo({});
    try {
      const out = attestRun(bare, ['swift', 'test']);
      expect({
        status: out.status,
        swiftSaid: out.lines.includes(
          'error: Could not find Package.swift in this directory or any of its parent directories.',
        ),
        attestSaid: attestSaid(out.lines),
        receipts: receiptsBytes(bare),
      }).toEqual({
        status: 1,
        swiftSaid: true,
        attestSaid: [STOPPED_EARLY],
        receipts: null,
      });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test('each kind of issue gives the outcome and failure the person reads in the receipt, and a run with failures exits 1 with its receipts written', () => {
    expect(toolchain([6, 3])).toBe('ok');
    fresh();
    const out = run(['--filter', 'CoreTests\\.Outcomes/'], {
      env: { FIXTURE_OUTCOMES: '1' },
    });
    expect(out.status).toBe(1);
    const byName = Object.fromEntries(
      testsIn(receiptsOf(dir), OUTCOMES).map((t) => [
        t.name,
        [t.outcome, t.failure, t.assertions],
      ]),
    );
    expect(byName).toEqual({
      'failsCheck()': ['failed', 'check', null],
      'failsRequire()': ['failed', 'check', null],
      'oneArgumentFails(_:)': ['failed', 'check', null],
      'throwsError()': ['failed', 'other', null],
      'recordsIssue()': ['failed', 'other', null],
      'checkThenThrow()': ['failed', 'other', null],
      'knownIssueMissing()': ['failed', 'other', null],
      'knownOnlyPasses()': ['passed', null, null],
      'warnsOnly()': ['passed', null, null],
      'failsOnSecondRepeat()': ['passed', null, null],
      'allArgumentsPass(_:)': ['passed', null, null],
      'noArguments(_:)': ['skipped', null, null],
      'disabled()': ['skipped', null, null],
      'cancelled()': ['skipped', null, null],
    });
  });

  test('a test whose second argument calls Test.cancel gets one skipped receipt, and the run prints no UNREADABLE line', () => {
    expect(toolchain([6, 3])).toBe('ok');
    fresh();
    const out = run(['--filter', 'CoreTests\\.CancelsArgument/'], {
      env: { FIXTURE_CANCEL: '1' },
    });
    expect({
      status: out.status,
      attestSaid: attestSaid(out.lines),
      tests: testsIn(receiptsOf(dir), OUTCOMES),
    }).toEqual({
      status: 0,
      attestSaid: [],
      tests: [
        {
          suites: ['CancelsArgument'],
          name: 'cancelsSecond(_:)',
          displayName: null,
          outcome: 'skipped',
          failure: null,
          assertions: null,
        },
      ],
    });
  });

  test('a test that fails in one repeat of three is failed, although swift test prints passed for its last repeat; before Swift 6.4, which has no --maximum-repetitions, swift test refuses it and attest writes nothing', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    const repeat = () =>
      run(
        [
          '--filter',
          'CoreTests\\.Outcomes/failsOnSecondRepeat\\(\\)/',
          '--maximum-repetitions',
          '3',
        ],
        { env: { FIXTURE_OUTCOMES: '1' } },
      );
    if (toolchain([6, 4]) !== 'ok') {
      expect(run([]).status).toBe(0);
      const before = receiptsBytes(dir);
      const out = repeat();
      expect({
        status: out.status,
        attestSaid: attestSaid(out.lines),
        swiftNamedTheOption: out.lines.some((l) =>
          l.includes("'--maximum-repetitions'"),
        ),
        kept: receiptsBytes(dir).equals(before),
      }).toEqual({
        status: 64,
        attestSaid: [STOPPED_EARLY],
        swiftNamedTheOption: true,
        kept: true,
      });
      return;
    }
    const out = repeat();
    expect(out.status).toBe(1);
    expect(
      testsIn(receiptsOf(dir), OUTCOMES).filter(
        (t) => t.name === 'failsOnSecondRepeat()',
      ),
    ).toEqual([
      {
        suites: ['Outcomes'],
        name: 'failsOnSecondRepeat()',
        displayName: null,
        outcome: 'failed',
        failure: 'check',
        assertions: null,
      },
    ]);
  });

  test('a filter that matches no test and a filter that runs only XCTest tests print the no Swift Testing test ran line, exit 1, receipts as they were', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    const before = receiptsBytes(dir);
    const outcomes = ['NoSuchTest', 'LegacyTests'].map((filter) => {
      const out = run(['--filter', filter]);
      return {
        filter,
        status: out.status,
        attestSaid: attestSaid(out.lines),
        kept: receiptsBytes(dir).equals(before),
      };
    });
    expect(outcomes).toEqual([
      {
        filter: 'NoSuchTest',
        status: 1,
        attestSaid: [NOTHING_RAN],
        kept: true,
      },
      {
        filter: 'LegacyTests',
        status: 1,
        attestSaid: [NOTHING_RAN],
        kept: true,
      },
    ]);
  });

  test('a run whose every test is skipped writes skipped receipts and exits 0', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    const out = run(['--filter', 'CoreTests\\.Totals/later\\(\\)/']);
    expect({
      status: out.status,
      attestSaid: attestSaid(out.lines),
      tests: testsIn(receiptsOf(dir), TOTALS),
    }).toEqual({
      status: 0,
      attestSaid: [],
      tests: [
        {
          suites: ['Totals'],
          name: 'later()',
          displayName: null,
          outcome: 'skipped',
          failure: null,
          assertions: null,
        },
      ],
    });
  });

  test('a test that rewrites a source file with the same bytes during the run gives STALE RUN naming that file, exit 1, no receipts written', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    const before = receiptsBytes(dir);
    const sourceBefore = readFileSync(join(dir, SOURCE));
    const out = run(['--filter', 'CoreTests\\.Touch/'], {
      env: { FIXTURE_TOUCH: join(dir, SOURCE) },
    });
    expect({
      status: out.status,
      attestSaid: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      sourceKept: readFileSync(join(dir, SOURCE)).equals(sourceBefore),
    }).toEqual({
      status: 1,
      attestSaid: [staleRun(SOURCE)],
      kept: true,
      sourceKept: true,
    });
  });

  test('a compile error shows swift test error, then only the stopped before any test ran line, with the exit code swift test gave and no receipts written', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    const before = receiptsBytes(dir);
    const { out, swiftCode } = editing(
      SOURCE,
      (path) => appendFileSync(path, '\nfunc broken( {\n'),
      () => ({
        swiftCode: spawnSync('swift', ['test'], {
          cwd: dir,
          encoding: 'utf8',
          timeout: 600000,
        }).status,
        out: run([]),
      }),
    );
    expect({
      status: out.status,
      // The compiler names the broken line; macOS and Linux print it in different shapes.
      swiftSaid: out.lines.some(
        (l) => l.includes(`${SOURCE}:`) && l.includes('error'),
      ),
      attestSaid: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      status: swiftCode,
      swiftSaid: true,
      attestSaid: [STOPPED_EARLY],
      kept: true,
    });
    expect(swiftCode).not.toBe(0);
  });

  test('a test that calls fatalError ends the run with the started and did not end line naming that test, receipts byte for byte as before, and they still count at the gate', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    const ref = `${TOTALS} > Totals > adds()`;
    writeGateSpec(dir, { adds: ref });
    const before = receiptsBytes(dir);
    const out = run(['--filter', 'CoreTests\\.Crash/'], {
      env: { FIXTURE_CRASH: '1' },
    });
    const gate = attest(dir, ['gate']);
    expect({
      status: out.status,
      attestSaid: attestSaid(out.lines),
      kept: receiptsBytes(dir).equals(before),
      gate: attestSaid(gate.lines),
    }).toEqual({
      status: 1,
      attestSaid: [
        `UNREADABLE RUN: these tests started and did not end: ${TEST.crashes}`,
      ],
      kept: true,
      gate: [unverified('totals', 'R:adds', ref)],
    });
  });

  test('each receipt is stamped with its test file and the tree, so editing the test file or the code prints the attest run NOT RUN line until attest run runs again', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    const entry = receiptsOf(dir)[TOTALS];
    expect({ sha1: entry.sha1, tree: entry.tree }).toEqual({
      sha1: sha1Of(dir, TOTALS),
      tree: treeOf(dir, SPEC_ONLY_TREE),
    });
    const ref = `${TOTALS} > Totals > adds()`;
    writeGateSpec(dir, { adds: ref });
    const verdict = () => {
      const gate = attest(dir, ['gate']);
      return {
        status: gate.status,
        said: attestSaid(gate.lines),
      };
    };
    const proven = { status: 0, said: [unverified('totals', 'R:adds', ref)] };
    const stale = { status: 1, said: [notRun('totals', 'R:adds', ref)] };
    const comment = (path) => appendFileSync(path, '\n// edited\n');
    expect({
      afterRun: verdict(),
      testEdited: editing(TOTALS, comment, verdict),
      putBack: verdict(),
      codeEdited: editing(SOURCE, comment, verdict),
      codeEditedThenRun: editing(SOURCE, comment, () => {
        expect(run([]).status).toBe(0);
        return verdict();
      }),
    }).toEqual({
      afterRun: proven,
      testEdited: stale,
      putBack: proven,
      codeEdited: stale,
      codeEditedThenRun: proven,
    });
  });

  test('after a full run and an edit of the code, a filtered run of adds() alone leaves doubles() NOT RUN with the attest run hint, never MISSING TEST or UNVERIFIED', () => {
    expect(toolchain([6, 0])).toBe('ok');
    fresh();
    expect(run([]).status).toBe(0);
    const ref = `${TOTALS} > doubles()`;
    writeGateSpec(dir, { doubles: ref });
    const seen = editing(
      SOURCE,
      (path) => appendFileSync(path, '\n// edited\n'),
      () => {
        const filtered = run(['--filter', 'CoreTests\\.Totals/adds\\(\\)/']);
        const gate = attest(dir, ['gate']);
        return {
          filtered: filtered.status,
          gate: gate.status,
          said: attestSaid(gate.lines),
        };
      },
    );
    expect(seen).toEqual({
      filtered: 0,
      gate: 1,
      said: [notRun('totals', 'R:doubles', ref)],
    });
  });

  describe('names in a spec ref', () => {
    const judge = (refs) => {
      fresh();
      expect(run([]).status).toBe(0);
      writeGateSpec(dir, refs);
      return attestSaid(attest(dir, ['gate']).lines);
    };

    test('a ref by display name and a ref by function name find the same passing test, and a test outside any suite is named by file and function', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const refs = {
        display: `${TOTALS} > Totals > adds two prices`,
        function: `${TOTALS} > Totals > adds()`,
        top: `${TOTALS} > doubles()`,
      };
      expect(judge(refs).sort()).toEqual(
        Object.entries(refs)
          .map(([id, ref]) => unverified('totals', `R:${id}`, ref))
          .sort(),
      );
    });

    test('a ref that leaves out a suite, a nested suite without its outer suite, a precomposed letter for the decomposed one, and a display name holding " > " each print MISSING TEST, while the decomposed bytes find the test', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const missing = {
        noSuite: `${TOTALS} > adds()`,
        nested: `${TOTALS} > Rounding > keepsWholeNumbers()`,
        composed: `${TOTALS} > Café > labels()`,
        arrow: `${TOTALS} > Labels > totals > labels`,
      };
      const decomposed = `${TOTALS} > Café > labels()`;
      expect(judge({ ...missing, decomposed }).sort()).toEqual(
        [
          ...Object.entries(missing).map(
            ([id, ref]) => `MISSING TEST totals R:${id} ${ref}`,
          ),
          unverified('totals', 'R:decomposed', decomposed),
        ].sort(),
      );
    });

    test('two tests that match one ref print AMBIGUOUS TEST and neither is proven', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const twins = `${TOTALS} > Totals > adds(_:)`;
      expect(judge({ twins })).toEqual([
        `AMBIGUOUS TEST totals R:twins ${twins}: 2 tests have this title`,
      ]);
    });
  });

  describe('a run that covers part of the tests', () => {
    const jestRef = 'price.test.js > kept';
    const iosRef = `${IOS_TOTALS} > Totals > adds()`;

    // A Jest receipt written by attest collect, the Jest path into the same receipts file.
    const jestReceipt = () => {
      write(
        dir,
        join('.receipts', 'events', 'jest.jsonl'),
        `${JSON.stringify({
          file: 'price.test.js',
          names: ['kept'],
          sha1: sha1Of(dir, 'price.test.js'),
          status: 'passed',
          failing: false,
          assertions: 1,
          layers: [],
        })}\n`,
      );
      return attest(dir, ['collect']).status;
    };

    const everyRun = () => {
      fresh();
      expect(jestReceipt()).toBe(0);
      const ios = attestRun(join(dir, 'ios/Core'), ['swift', 'test']).status;
      const root = run([]).status;
      return { ios, root, files: receiptsOf(dir) };
    };

    test('a full run in one package keeps the other package and the Jest receipts, and a filtered run on the same code rewrites only the receipts of the tests it ran', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const { ios, root, files } = everyRun();
      expect({ ios, root }).toEqual({ ios: 0, root: 0 });
      expect(Object.keys(files).sort()).toEqual([
        OUTCOMES,
        'Tests/CoreTests/RawNameTests.swift',
        'Tests/CoreTests/RunControlTests.swift',
        TOTALS,
        IOS_TOTALS,
        'price.test.js',
      ]);
      const filtered = run(
        ['--filter', 'CoreTests\\.Outcomes/failsCheck\\(\\)/'],
        {
          env: { FIXTURE_OUTCOMES: '1' },
        },
      );
      expect(filtered.status).toBe(1);
      const after = receiptsOf(dir);
      const { [OUTCOMES]: outcomesAfter, ...othersAfter } = after;
      const { [OUTCOMES]: outcomesBefore, ...othersBefore } = files;
      expect(othersAfter).toEqual(othersBefore);
      expect(
        testsIn(after, OUTCOMES)
          .map((t) => `${t.name} ${t.outcome}`)
          .sort(),
      ).toEqual(
        testsIn(files, OUTCOMES)
          .map((t) =>
            t.name === 'failsCheck()'
              ? 'failsCheck() failed'
              : `${t.name} ${t.outcome}`,
          )
          .sort(),
      );
      expect(
        testsIn(files, OUTCOMES).every((t) => t.outcome === 'skipped'),
      ).toBe(true);
      expect(outcomesBefore).not.toEqual(outcomesAfter);
      writeGateSpec(dir, { jest: jestRef, ios: iosRef });
      expect(attestSaid(attest(dir, ['gate']).lines)).toEqual([
        unverified('totals', 'R:ios', iosRef),
      ]);
    });

    test('after an edit of the code the kept receipts of the other package and of Jest print NOT RUN', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const { ios, root } = everyRun();
      expect({ ios, root }).toEqual({ ios: 0, root: 0 });
      writeGateSpec(dir, { jest: jestRef, ios: iosRef });
      const said = editing(
        SOURCE,
        (path) => appendFileSync(path, '\n// edited\n'),
        () => attestSaid(attest(dir, ['gate']).lines),
      );
      expect(said.sort()).toEqual(
        [
          notRun('totals', 'R:ios', iosRef),
          `NOT RUN totals R:jest ${jestRef}: run npm test`,
        ].sort(),
      );
    });
  });

  describe('a test that moved, was renamed or was deleted', () => {
    const ADDS_ONLY = ['--filter', 'CoreTests\\.Totals/adds\\(\\)/'];
    const OVERLOADS = ['--filter', 'CoreTests\\.Totals/adds\\(_:\\)/'];
    const EVERY_TOTALS_TEST = [
      ' | doubles() | passed',
      'Labels | labels() | passed',
      'Parsing | parses() | passed',
      'Totals > Rounding | keepsWholeNumbers() | passed',
      'Totals | adds() | passed',
      'Totals | adds(_:) | passed',
      'Totals | adds(_:) | passed',
      'Totals | checksNothing() | passed',
      'Totals | knownOnly() | passed',
      'Totals | later() | skipped',
      'Totals | usesFixture() | passed',
    ];
    const everyTotalsTest = () =>
      testsIn(receiptsOf(dir), TOTALS)
        .map((t) => `${t.suites.join(' > ')} | ${t.name} | ${t.outcome}`)
        .sort();
    const totalsNamed = (name) =>
      testsIn(receiptsOf(dir), TOTALS).filter(
        (t) => t.suites.join(' > ') === 'Totals' && t.name === name,
      ).length;
    const lineOnTop = (path) =>
      writeFileSync(path, `// a line on top\n${readFileSync(path, 'utf8')}`);
    const replaceIn = (find, replace) => (path) =>
      writeFileSync(path, readFileSync(path, 'utf8').replace(find, replace));
    const verdict = (refs) => {
      writeGateSpec(dir, refs);
      const gate = attest(dir, ['gate']);
      return { status: gate.status, said: attestSaid(gate.lines).sort() };
    };

    test('after a line is added above adds(), a filtered run of adds() leaves exactly one adds() receipt that the gate finds, never AMBIGUOUS TEST, and a full run then leaves no stale entry', () => {
      const ref = `${TOTALS} > Totals > adds()`;
      fresh();
      const first = run(ADDS_ONLY).status;
      const seen = editing(TOTALS, lineOnTop, () => {
        const filtered = run(ADDS_ONLY).status;
        const afterFiltered = {
          adds: totalsNamed('adds()'),
          gate: verdict({ adds: ref }),
        };
        const full = run([]).status;
        return {
          filtered,
          afterFiltered,
          full,
          afterFull: {
            tests: everyTotalsTest(),
            gate: verdict({ adds: ref }),
          },
        };
      });
      const found = {
        status: 0,
        said: [unverified('totals', 'R:adds', ref)],
      };
      expect({ first, ...seen }).toEqual({
        first: 0,
        filtered: 0,
        afterFiltered: { adds: 1, gate: found },
        full: 0,
        afterFull: { tests: EVERY_TOTALS_TEST, gate: found },
      });
    });

    test('after an unfiltered run, a renamed test and a deleted test leave no receipt behind: refs naming them print MISSING TEST, never a NOT RUN that no run can clear', () => {
      const refs = {
        renamed: `${TOTALS} > Totals > checksNothing()`,
        deleted: `${TOTALS} > Totals > usesFixture()`,
      };
      fresh();
      const first = run([]).status;
      const seen = editing(
        TOTALS,
        (path) => {
          replaceIn('func checksNothing()', 'func checksNothingElse()')(path);
          replaceIn(
            '  @Test func usesFixture() {\n    #expect(Fixtures.ok)\n  }\n\n',
            '',
          )(path);
        },
        () => {
          const full = run([]).status;
          return {
            full,
            left: {
              checksNothing: totalsNamed('checksNothing()'),
              checksNothingElse: totalsNamed('checksNothingElse()'),
              usesFixture: totalsNamed('usesFixture()'),
            },
            gate: verdict(refs),
          };
        },
      );
      expect({ first, ...seen }).toEqual({
        first: 0,
        full: 0,
        left: { checksNothing: 0, checksNothingElse: 1, usesFixture: 0 },
        gate: {
          status: 1,
          said: [
            `MISSING TEST totals R:deleted ${refs.deleted}`,
            `MISSING TEST totals R:renamed ${refs.renamed}`,
          ],
        },
      });
    });

    test('after checksNothing() is renamed checksNothingElse(), a filtered run of the new name and then a full run leave adds() and checksNothingElse() but no checksNothing(), whose ref prints MISSING TEST', () => {
      const refs = {
        renamed: `${TOTALS} > Totals > checksNothing()`,
        adds: `${TOTALS} > Totals > adds()`,
      };
      fresh();
      const first = run([]).status;
      const seen = editing(
        TOTALS,
        replaceIn('func checksNothing()', 'func checksNothingElse()'),
        () => {
          const filtered = run([
            '--filter',
            'CoreTests\\.Totals/checksNothingElse\\(\\)/',
          ]).status;
          const full = run([]).status;
          return {
            filtered,
            full,
            tests: everyTotalsTest(),
            gate: verdict(refs),
          };
        },
      );
      expect({ first, ...seen }).toEqual({
        first: 0,
        filtered: 0,
        full: 0,
        tests: EVERY_TOTALS_TEST.map((t) =>
          t.replace('| checksNothing() |', '| checksNothingElse() |'),
        ).sort(),
        gate: {
          status: 1,
          said: [
            `MISSING TEST totals R:renamed ${refs.renamed}`,
            unverified('totals', 'R:adds', refs.adds),
          ],
        },
      });
    });

    test('a filtered run that does not run a kept test of a changed test file leaves that test NOT RUN until a run runs it again', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const ref = `${TOTALS} > doubles()`;
      fresh();
      const first = run([]).status;
      const seen = editing(
        TOTALS,
        (path) => appendFileSync(path, '\n// edited\n'),
        () => {
          const filtered = run(ADDS_ONLY).status;
          const afterFiltered = verdict({ doubles: ref });
          const full = run([]).status;
          return {
            filtered,
            afterFiltered,
            full,
            afterFull: verdict({ doubles: ref }),
          };
        },
      );
      expect({ first, ...seen }).toEqual({
        first: 0,
        filtered: 0,
        afterFiltered: {
          status: 1,
          said: [notRun('totals', 'R:doubles', ref)],
        },
        full: 0,
        afterFull: {
          status: 0,
          said: [unverified('totals', 'R:doubles', ref)],
        },
      });
    });

    test('an unfiltered run drops the receipts of a test file that no longer exists', () => {
      expect(toolchain([6, 0])).toBe('ok');
      const RAW = 'Tests/CoreTests/RawNameTests.swift';
      fresh();
      const first = run([]).status;
      const had = Object.keys(receiptsOf(dir)).includes(RAW);
      const bytes = readFileSync(join(dir, RAW));
      rmSync(join(dir, RAW));
      let full;
      try {
        full = run([]).status;
      } finally {
        writeFileSync(join(dir, RAW), bytes);
      }
      expect({
        first,
        had,
        full,
        files: Object.keys(receiptsOf(dir)).sort(),
      }).toEqual({
        first: 0,
        had: true,
        full: 0,
        files: [OUTCOMES, 'Tests/CoreTests/RunControlTests.swift', TOTALS],
      });
    });

    test('overloads come only from the fresh run: after lines move, a filtered run of adds(_:) leaves its two fresh receipts, and with one overload removed, exactly one', () => {
      const ref = `${TOTALS} > Totals > adds(_:)`;
      fresh();
      const first = run([]).status;
      const seen = editing(TOTALS, lineOnTop, () => {
        const moved = run(OVERLOADS).status;
        const afterMove = {
          receipts: totalsNamed('adds(_:)'),
          gate: verdict({ overloads: ref }),
        };
        replaceIn(
          '  @Test(arguments: ["1"]) func adds(_ x: String) throws {\n    #expect(try parse(x) == 1)\n  }\n\n',
          '',
        )(join(dir, TOTALS));
        const removed = run(OVERLOADS).status;
        return {
          moved,
          afterMove,
          removed,
          afterRemove: {
            receipts: totalsNamed('adds(_:)'),
            gate: verdict({ overloads: ref }),
          },
        };
      });
      expect({ first, ...seen }).toEqual({
        first: 0,
        moved: 0,
        afterMove: {
          receipts: 2,
          gate: {
            status: 1,
            said: [
              `AMBIGUOUS TEST totals R:overloads ${ref}: 2 tests have this title`,
            ],
          },
        },
        removed: 0,
        afterRemove: {
          receipts: 1,
          gate: {
            status: 0,
            said: [unverified('totals', 'R:overloads', ref)],
          },
        },
      });
    });
  });
});
