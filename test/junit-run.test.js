// attest run -- ./gradlew against a stand-in gradlew that writes the JUnit XML reports a test hands it, as Gradle
// writes them to <module>/build/test-results/<task>/. No JVM runs: the reports are what Gradle writes for
// Kotlin JUnit 4 and Robolectric tests.
const {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { git, gitRepo, write } = require('./support/repo');
const {
  attest,
  attestRun,
  receiptsOf,
  staleRun,
  unverified,
  writeGateSpec,
} = require('./support/swift');

const SETTINGS =
  'features/settings/src/test/java/com/drivemode/settings/OptionSelectTest.kt';
const MUSIC =
  'features/music/src/test/kotlin/com/drivemode/music/MusicViewModelTest.kt';
const POINT_A =
  'libraries/a/src/test/java/com/drivemode/model/DataPointTest.kt';
const POINT_B =
  'libraries/b/src/test/java/com/drivemode/model/DataPointTest.kt';
const OPTIONS =
  'features/settings/src/main/java/com/drivemode/settings/Options.kt';
const SETTINGS_RESULTS =
  'features/settings/build/test-results/testDebugUnitTest';
const MUSIC_RESULTS = 'features/music/build/test-results/testDebugUnitTest';
const THEME = 'select on the next theme makes it the theme';
const NO_REPORT =
  'attest run: Gradle wrote no JUnit XML report in this run. If its test task was UP-TO-DATE, run it again with --rerun.';

const GRADLEW = `#!/bin/sh
cp -R "$FAKE_REPORTS/." .
if [ -n "$FAKE_TOUCH" ]; then echo changed >> "$FAKE_TOUCH"; fi
exit "\${FAKE_EXIT:-0}"
`;

const escape = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// One test case as Gradle writes it: self-closing when it passed, with a failure, error or skipped element otherwise.
const testcase = (classname, name, outcome = 'passed') => {
  const open = `    <testcase name="${escape(name)}" classname="${classname}" time="0.012"`;
  const inner = {
    passed: null,
    failed:
      '<failure message="java.lang.AssertionError: expected:&lt;1&gt; but was:&lt;2&gt;" type="java.lang.AssertionError">java.lang.AssertionError: expected:&lt;1&gt; but was:&lt;2&gt;\n\tat org.junit.Assert.fail(Assert.java:89)</failure>',
    error:
      '<error message="boom" type="java.lang.IllegalStateException">java.lang.IllegalStateException: boom</error>',
    skipped: '<skipped/>',
  }[outcome];
  return inner ? `${open}>\n      ${inner}\n    </testcase>` : `${open}/>`;
};

// A report of one class, with output that quotes a test case Gradle never ran.
const report = (classname, cases) => `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="${classname}" tests="${cases.length}" skipped="0" failures="0" errors="0" timestamp="2026-12-15T10:00:00" hostname="ci" time="0.2">
  <properties/>
${cases.map(([name, outcome]) => testcase(classname, name, outcome)).join('\n')}
  <system-out><![CDATA[<testcase name="never ran" classname="com.drivemode.settings.OptionSelectTest"/>]]></system-out>
  <system-err><![CDATA[]]></system-err>
</testsuite>
`;

const kotlinClass = (pkg, name, body = '') =>
  `package ${pkg}\n\nclass ${name} {\n${body}}\n`;

describe('attest run -- ./gradlew', () => {
  let dir;
  let reports;

  const lay = (results, classname, cases) =>
    write(
      reports,
      `${results}/TEST-${classname}.xml`,
      report(classname, cases),
    );
  const run = (env = {}, args = ['testDebugUnitTest']) =>
    attestRun(dir, ['./gradlew', ...args], {
      env: { FAKE_REPORTS: reports, ...env },
    });
  const testsOf = (file) =>
    (receiptsOf(dir)?.[file]?.tests ?? []).map(
      ({ suites, name, outcome, assertions }) => ({
        suites,
        name,
        outcome,
        assertions,
      }),
    );

  beforeEach(() => {
    dir = gitRepo('attest-junit-');
    reports = mkdtempSync(join(tmpdir(), 'attest-junit-reports-'));
    write(dir, '.gitignore', 'build/\n');
    write(dir, 'gradlew', GRADLEW);
    chmodSync(join(dir, 'gradlew'), 0o755);
    write(dir, 'features/settings/build.gradle.kts', '');
    write(dir, 'features/music/build.gradle.kts', '');
    write(dir, 'libraries/a/build.gradle.kts', '');
    write(dir, 'libraries/b/build.gradle.kts', '');
    write(
      dir,
      SETTINGS,
      kotlinClass('com.drivemode.settings', 'OptionSelectTest'),
    );
    write(dir, MUSIC, kotlinClass('com.drivemode.music', 'MusicViewModelTest'));
    write(dir, POINT_A, kotlinClass('com.drivemode.model', 'DataPointTest'));
    write(dir, POINT_B, kotlinClass('com.drivemode.model', 'DataPointTest'));
    write(
      dir,
      OPTIONS,
      'package com.drivemode.settings\n\nfun next(theme: Int) = theme + 1\n',
    );
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'fixture');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reports, { recursive: true, force: true });
  });

  it('a run writes one receipt per JUnit test case under its Kotlin test file, with its class, its name, its outcome and no count of checks', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'passed'],
      [
        'select on the next battery format makes it the battery format',
        'failed',
      ],
      ['select on the first clock format makes it 12 hour', 'error'],
      ['select on imperial makes it the distance unit', 'skipped'],
    ]);
    const out = run({ FAKE_EXIT: '1' });
    expect(out.lines).toEqual([]);
    expect(out.status).toBe(1);
    const suites = ['OptionSelectTest'];
    expect(testsOf(SETTINGS)).toEqual([
      { suites, name: THEME, outcome: 'passed', assertions: null },
      {
        suites,
        name: 'select on the next battery format makes it the battery format',
        outcome: 'failed',
        assertions: null,
      },
      {
        suites,
        name: 'select on the first clock format makes it 12 hour',
        outcome: 'failed',
        assertions: null,
      },
      {
        suites,
        name: 'select on imperial makes it the distance unit',
        outcome: 'skipped',
        assertions: null,
      },
    ]);
  });

  it('a test name with the trailing () that JUnit 5 and Robolectric add gets a receipt without it', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [`${THEME}()`, 'passed'],
      ['shows the screen()[parked]', 'passed'],
    ]);
    expect(run().status).toBe(0);
    expect(testsOf(SETTINGS).map((t) => t.name)).toEqual([
      THEME,
      'shows the screen()[parked]',
    ]);
  });

  it('a nested class gets a receipt in the file of its outermost class, with each class from the outermost in', () => {
    lay(
      SETTINGS_RESULTS,
      'com.drivemode.settings.OptionSelectTest$WhileGuiding',
      [['select on the next language switches it at once', 'passed']],
    );
    expect(run().status).toBe(0);
    expect(testsOf(SETTINGS)).toEqual([
      {
        suites: ['OptionSelectTest', 'WhileGuiding'],
        name: 'select on the next language switches it at once',
        outcome: 'passed',
        assertions: null,
      },
    ]);
  });

  it('a class is found in the java or kotlin folder of any source set of the module whose build folder holds the report', () => {
    lay(MUSIC_RESULTS, 'com.drivemode.music.MusicViewModelTest', [
      ['right key skips to the next track', 'passed'],
    ]);
    lay(
      'libraries/a/build/test-results/test',
      'com.drivemode.model.DataPointTest',
      [['a point keeps its value', 'passed']],
    );
    lay(
      'libraries/b/build/test-results/test',
      'com.drivemode.model.DataPointTest',
      [['a point has no unit', 'failed']],
    );
    expect(run().status).toBe(0);
    expect(testsOf(MUSIC).map((t) => t.name)).toEqual([
      'right key skips to the next track',
    ]);
    expect(testsOf(POINT_A).map((t) => [t.name, t.outcome])).toEqual([
      ['a point keeps its value', 'passed'],
    ]);
    expect(testsOf(POINT_B).map((t) => [t.name, t.outcome])).toEqual([
      ['a point has no unit', 'failed'],
    ]);
  });

  it('a test case in two reports, such as the debug and the release unit tests, fails when one of them failed', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'failed'],
    ]);
    lay(
      'features/settings/build/test-results/testReleaseUnitTest',
      'com.drivemode.settings.OptionSelectTest',
      [[THEME, 'passed']],
    );
    run();
    expect(testsOf(SETTINGS)).toEqual([
      {
        suites: ['OptionSelectTest'],
        name: THEME,
        outcome: 'failed',
        assertions: null,
      },
    ]);
  });

  it('a report that Gradle did not write in this run gives no receipt', () => {
    write(
      dir,
      `${MUSIC_RESULTS}/TEST-com.drivemode.music.MusicViewModelTest.xml`,
      report('com.drivemode.music.MusicViewModelTest', [
        ['right key skips to the next track', 'passed'],
      ]),
    );
    const old = new Date(Date.now() - 3600000);
    utimesSync(
      join(
        dir,
        `${MUSIC_RESULTS}/TEST-com.drivemode.music.MusicViewModelTest.xml`,
      ),
      old,
      old,
    );
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'passed'],
    ]);
    expect(run().status).toBe(0);
    expect(Object.keys(receiptsOf(dir))).toEqual([SETTINGS]);
  });

  it('a run in which Gradle wrote no report says so, exits 1 and writes no receipts', () => {
    const out = run();
    expect(out.lines).toEqual([NO_REPORT]);
    expect(out.status).toBe(1);
    expect(receiptsOf(dir)).toBeNull();
  });

  it('a test class with no test file in a source set gets no receipt and a line that names it, and the others get theirs', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'passed'],
    ]);
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.GeneratedTest', [
      ['runs', 'passed'],
    ]);
    const out = run();
    expect(out.lines).toEqual([
      'attest run: no test file in a source set for com.drivemode.settings.GeneratedTest, so its tests get no receipt',
    ]);
    expect(out.status).toBe(0);
    expect(Object.keys(receiptsOf(dir))).toEqual([SETTINGS]);
  });

  it('a report that is not JUnit XML stops the run with UNREADABLE RUN and writes no receipts', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'passed'],
    ]);
    write(reports, `${MUSIC_RESULTS}/TEST-broken.xml`, '{"not": "xml"}\n');
    const out = run();
    expect(out.lines).toEqual([
      `UNREADABLE RUN: ${MUSIC_RESULTS}/TEST-broken.xml is not JUnit XML`,
    ]);
    expect(out.status).toBe(1);
    expect(receiptsOf(dir)).toBeNull();
  });

  it('a tracked file that changes while Gradle runs gives STALE RUN and writes no receipts', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'passed'],
    ]);
    const out = run({ FAKE_TOUCH: OPTIONS });
    expect(out.lines).toEqual([staleRun(OPTIONS)]);
    expect(out.status).toBe(1);
    expect(receiptsOf(dir)).toBeNull();
  });

  it('a whole run replaces the receipts of each file it reported, and a run with --tests keeps the tests it left out', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      [THEME, 'passed'],
      ['shows the screen', 'passed'],
    ]);
    run();
    rmSync(reports, { recursive: true, force: true });
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.OptionSelectTest', [
      ['initializationError', 'failed'],
    ]);
    run({}, ['testDebugUnitTest', '--tests', 'com.drivemode.settings.*']);
    expect(testsOf(SETTINGS).map((t) => [t.name, t.outcome])).toEqual([
      [THEME, 'passed'],
      ['shows the screen', 'passed'],
      ['initializationError', 'failed'],
    ]);
    run();
    expect(testsOf(SETTINGS).map((t) => [t.name, t.outcome])).toEqual([
      ['initializationError', 'failed'],
    ]);
  });

  it('gradle works in place of ./gradlew, and a class in the default package of the root module gets its receipt', () => {
    write(dir, 'build.gradle', '');
    write(dir, 'src/test/kotlin/RootTest.kt', 'class RootTest\n');
    write(dir, 'bin/gradle', GRADLEW);
    chmodSync(join(dir, 'bin/gradle'), 0o755);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'root module');
    lay('build/test-results/test', 'RootTest', [['root runs', 'passed']]);
    const out = attestRun(dir, ['gradle', 'test'], {
      env: {
        FAKE_REPORTS: reports,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      },
    });
    expect(out.status).toBe(0);
    expect(testsOf('src/test/kotlin/RootTest.kt')).toEqual([
      {
        suites: ['RootTest'],
        name: 'root runs',
        outcome: 'passed',
        assertions: null,
      },
    ]);
  });

  it('a run whose reports name no class with a test file writes no receipts and exits 1', () => {
    lay(SETTINGS_RESULTS, 'com.drivemode.settings.GeneratedTest', [
      ['runs', 'passed'],
    ]);
    const out = run();
    expect(out.lines).toEqual([
      'attest run: no test file in a source set for com.drivemode.settings.GeneratedTest, so its tests get no receipt',
    ]);
    expect(out.status).toBe(1);
    expect(receiptsOf(dir)).toBeNull();
  });

  it('only TEST-*.xml files are reports, and a comment marker in test output hides no test case', () => {
    write(
      reports,
      `${SETTINGS_RESULTS}/TEST-com.drivemode.settings.OptionSelectTest.xml`,
      `<?xml version='1.0' encoding='UTF-8'?>
<testsuites>
  <testsuite name='com.drivemode.settings.OptionSelectTest'>
    <testcase classname='com.drivemode.settings.OptionSelectTest' name='a &lt;theme&gt; &amp; a &#x1F600; &#x110000;'>
      <system-out><![CDATA[log <!-- opens]]></system-out>
    </testcase>
    <testcase name="${THEME}" classname="com.drivemode.settings.OptionSelectTest">
      <system-out><![CDATA[log --> closes]]></system-out>
    </testcase>
  </testsuite>
</testsuites>
`,
    );
    write(reports, `${SETTINGS_RESULTS}/coverage.xml`, '<coverage/>\n');
    expect(run().status).toBe(0);
    expect(testsOf(SETTINGS).map((t) => t.name)).toEqual([
      'a <theme> & a \u{1F600} &#x110000;',
      THEME,
    ]);
  });

  it('a run with -a or --no-rebuild is refused, because the tests could run a build of older code', () => {
    for (const option of ['-a', '--no-rebuild']) {
      const out = run({}, ['testDebugUnitTest', option]);
      expect(out.lines).toEqual([
        `attest run cannot use ${option}, because the tests could run a build of older code. Remove ${option}.`,
      ]);
      expect(out.status).toBe(1);
    }
  });
});

describe('the gate on Kotlin refs', () => {
  let dir;
  let reports;
  const ref = (name) => `${SETTINGS} > OptionSelectTest > ${name}`;
  const SCREEN = 'shows the screen exactly as gen1';

  // A Gradle command case: the stand-in fails with Gradle's line for the named test when the break is in the code.
  const caseFor = (testName, find) => ({
    name: `${testName} is broken`,
    requirement: 'S-1',
    file: OPTIONS,
    find,
    replace: 'theme',
    cmd: [
      'sh',
      '-c',
      `grep -q "${find}" ${OPTIONS} || { echo "OptionSelectTest > ${testName} FAILED"; exit 1; }`,
    ],
    expect: `OptionSelectTest > ${testName.replace(/[[\]]/g, '\\$&')} FAILED`,
    test: SETTINGS,
    testName: `OptionSelectTest > ${testName}`,
    why: 'the theme does not change',
  });

  const setUp = (cases) => {
    dir = gitRepo('attest-junit-gate-');
    reports = mkdtempSync(join(tmpdir(), 'attest-junit-reports-'));
    write(dir, '.gitignore', 'build/\n');
    write(dir, 'gradlew', GRADLEW);
    chmodSync(join(dir, 'gradlew'), 0o755);
    write(dir, 'features/settings/build.gradle.kts', '');
    write(
      dir,
      SETTINGS,
      kotlinClass('com.drivemode.settings', 'OptionSelectTest'),
    );
    write(
      dir,
      OPTIONS,
      'package com.drivemode.settings\n\nfun next(theme: Int) = theme + 1\nfun parked(theme: Int) = theme + 2\n',
    );
    write(
      dir,
      'sabotage/settings.json',
      JSON.stringify({
        feature: 'settings',
        requirements: [
          {
            id: 'S-1',
            requirement: 'Select changes the option',
            tier: 'T1',
            impact: 'i',
            blastRadius: 'b',
            security: 's',
            ui: 'u',
            devops: 'd',
            tests: { positive: [ref(THEME)], edge: [ref(SCREEN)] },
          },
        ],
        cases,
      }),
    );
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'fixture');
    write(
      reports,
      `${SETTINGS_RESULTS}/TEST-com.drivemode.settings.OptionSelectTest.xml`,
      report('com.drivemode.settings.OptionSelectTest', [
        [THEME, 'passed'],
        [`${SCREEN}[parked]`, 'passed'],
        [`${SCREEN}[moving]`, 'passed'],
        ['select on imperial makes it the distance unit', 'failed'],
      ]),
    );
  };
  const gradle = () =>
    attestRun(dir, ['./gradlew', 'testDebugUnitTest'], {
      env: { FAKE_REPORTS: reports, FAKE_EXIT: '1' },
    });
  const gate = (args = []) => attest(dir, ['gate', ...args]);
  const problemLines = (out) =>
    out.lines.filter((l) => /^[A-Z][A-Z ]+ /.test(l) && !l.startsWith('GATE'));

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(reports, { recursive: true, force: true });
  });

  it('a passing Kotlin test with no sabotage case is UNVERIFIED, never NO ASSERTION, and gate --merge fails on it', () => {
    setUp([]);
    gradle();
    writeGateSpec(dir, { theme: ref(THEME) }, { feature: 'settings' });
    const plain = gate();
    expect(plain.lines).toContain(
      unverified('settings', 'R:theme', ref(THEME)),
    );
    expect(plain.lines.join('\n')).not.toMatch(/NO ASSERTION/);
    expect(plain.status).toBe(0);
    const merge = gate(['--merge']);
    expect(problemLines(merge)).toEqual([
      unverified('settings', 'R:theme', ref(THEME)),
    ]);
    expect(merge.status).toBe(1);
  });

  it('a caught Gradle command sabotage case that names the test proves it, and a ref without [scenario] needs each scenario proven', () => {
    setUp([
      caseFor(THEME, 'theme + 1'),
      caseFor(`${SCREEN}[parked]`, 'theme + 2'),
    ]);
    gradle();
    expect(attest(dir, ['sabotage']).lines).toEqual(['2 of 2 caught']);
    writeGateSpec(
      dir,
      {
        theme: ref(THEME),
        parked: ref(`${SCREEN}[parked]`),
        screen: ref(SCREEN),
      },
      { feature: 'settings' },
    );
    const merge = gate(['--merge']);
    expect(problemLines(merge)).toEqual([
      unverified('settings', 'R:screen', ref(SCREEN)),
    ]);
  });

  it('with requireSabotage, a caught Gradle command case that names the test is the sabotage the rule needs', () => {
    setUp([caseFor(THEME, 'theme + 1')]);
    write(
      dir,
      'attest.json',
      JSON.stringify({ requireSabotage: ['settings'] }),
    );
    gradle();
    expect(attest(dir, ['sabotage']).lines).toEqual(['1 of 1 caught']);
    writeGateSpec(dir, { theme: ref(THEME) }, { feature: 'settings' });
    const merge = gate(['--merge']);
    expect(problemLines(merge)).toEqual([]);
    expect(merge.status).toBe(0);
  });

  it('sabotage refuses a Kotlin case without a cmd, and a Kotlin case whose break is in test code', () => {
    const helper =
      'features/settings/src/testDebug/java/com/drivemode/settings/Helper.kt';
    setUp([
      { ...caseFor(THEME, 'theme + 1'), name: 'no cmd', cmd: undefined },
      { ...caseFor(THEME, 'theme + 1'), name: 'test code', file: helper },
    ]);
    write(dir, helper, 'fun help(theme: Int) = theme + 1\n');
    const out = attest(dir, ['sabotage', '--check']);
    expect(out.lines).toEqual(
      expect.arrayContaining([
        'REFUSED: no cmd (a JUnit case needs a cmd, such as a Gradle run)',
        'REFUSED: test code (the break is in test code)',
      ]),
    );
    expect(out.status).toBe(1);
  });

  it('a Kotlin ref with needs is refused, as a pytest ref is', () => {
    setUp([]);
    writeGateSpec(dir, { theme: ref(THEME) }, { feature: 'settings' });
    const spec = JSON.parse(
      readFileSync(join(dir, 'spec/features/settings.json'), 'utf8'),
    );
    spec.cases['R:theme'].tests = [{ test: ref(THEME), needs: ['linux'] }];
    write(dir, 'spec/features/settings.json', JSON.stringify(spec));
    const out = gate();
    expect(out.lines.join('\n')).toContain(
      `case R:theme needs does not work on a JUnit test yet, and ${ref(THEME)} is one`,
    );
    expect(out.status).toBe(1);
  });

  it('a Kotlin ref that has not run says to run attest run -- ./gradlew test, and a failed Kotlin test is FAILED TEST', () => {
    setUp([]);
    writeGateSpec(dir, { theme: ref(THEME) }, { feature: 'settings' });
    expect(problemLines(gate())).toEqual([
      `NOT RUN settings R:theme ${ref(THEME)}: run attest run -- ./gradlew test`,
    ]);
    gradle();
    const imperial = ref('select on imperial makes it the distance unit');
    writeGateSpec(dir, { imperial }, { feature: 'settings' });
    expect(problemLines(gate())).toEqual([
      `FAILED TEST settings R:imperial ${imperial}`,
    ]);
  });
});
