const { spawnSync } = require('child_process');
const { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { basename, dirname, join } = require('path');
const {
  ADAPTER,
  REPO,
  git,
  gitRepo,
  runCli,
  write,
} = require('./support/repo');
const {
  AXES,
  priceRepo,
  receiptOf,
  sourceOf,
  tagged,
  waiver,
} = require('./support/testIds');
const {
  attest,
  attestRun,
  fakeSwift,
  swiftRepo,
  unverified,
} = require('./support/swift');

const py = require('./support/pytest');

jest.setTimeout(180000);

const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const IDS_FILE = 'Tests/CoreTests/IdTests.swift';
const SOURCE = 'Sources/Core/Totals.swift';
const TAX_TEST = 'CoreTests.IdTests/test_R_tax()/IdTests.swift:5:4';
const MORE_TEST = 'CoreTests.IdTests/test_R_tax__more()/IdTests.swift:9:4';
const TAX_REF = `${IDS_FILE} > IdTests > test_R_tax()`;
const MORE_REF = `${IDS_FILE} > IdTests > test_R_tax__more()`;

const KOTLIN_TEST = 'app/src/test/java/shop/PriceTest.kt';
const KOTLIN_SOURCE = 'app/src/main/java/shop/Price.kt';
// Judges Price.kt itself and writes the JUnit report a real Gradle run would write.
const GRADLEW = `#!/bin/sh
out=app/build/test-results/test
mkdir -p "$out"
adds='/>'
code=0
if ! grep -Fq 'a * 2' ${KOTLIN_SOURCE}; then
  adds='><failure message="expected"/></testcase>'
  code=1
  echo 'PriceTest > R_tax__adds FAILED'
fi
cat > "$out/TEST-shop.PriceTest.xml" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="shop.PriceTest">
  <testcase name="R_tax__adds" classname="shop.PriceTest"$adds
  <testcase name="R_tax__free" classname="shop.PriceTest"/>
</testsuite>
XML
exit $code
`;

const cleanEnv = () => {
  const env = { ...process.env };
  for (const name of [
    'RECEIPTS_ROOT',
    'ATTEST_ROOT',
    'ATTEST_RECEIPT_KEY',
    'ATTEST_RECEIPT_KEY_FILE',
  ])
    delete env[name];
  return env;
};

const requirement = {
  id: 'P-1',
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'The person sees a price without tax',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a lower price',
  devops: 'none',
  tests: {
    positive: ['price.spec.js > [R:tax] tax is added to a price'],
    edge: ['price.spec.js > a zero price is free'],
  },
};

const jestProject = () => {
  const dir = gitRepo('attest-test-ids-');
  const work = mkdtempSync(join(tmpdir(), 'attest-test-ids-work-'));
  cpSync(join(FIXTURE, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(FIXTURE, 'check.js'), join(dir, 'check.js'));
  write(
    dir,
    'jest.config.json',
    JSON.stringify({
      transform: {},
      setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
      reporters: [join(ADAPTER, 'reporter.cjs')],
      modulePaths: [join(REPO, 'node_modules')],
    }),
  );
  write(dir, '.gitignore', '.receipts\n');
  write(dir, 'spec/hostile-axes.json', '[]');
  const jest = () =>
    spawnSync(
      process.execPath,
      [require.resolve('jest/bin/jest'), '--config', 'jest.config.json'],
      { cwd: dir, encoding: 'utf8', timeout: 120000, env: cleanEnv() },
    );
  const sabotage = (...args) =>
    runCli(['sabotage', '--work', work, ...args], {
      cwd: dir,
      env: cleanEnv(),
    });
  const gate = (...args) =>
    runCli(['gate', ...args], { cwd: dir, env: cleanEnv() });
  return {
    dir,
    jest,
    sabotage,
    gate,
    test: (titles) =>
      write(
        dir,
        'price.spec.js',
        `const { withTax } = require('./src/price');\n${titles
          .map(
            (title) =>
              `test('${title}', () => {\n  expect(withTax(100)).toBeCloseTo(110);\n});\n`,
          )
          .join('')}`,
      ),
    spec: (cases, testFiles) =>
      write(
        dir,
        'spec/features/prices.json',
        JSON.stringify({
          feature: 'prices',
          tier: 'T1',
          status: 'done',
          rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
          ...(testFiles ? { testFiles } : {}),
          cases,
        }),
      ),
    map: (cases, requirements = [requirement]) =>
      write(
        dir,
        'sabotage/prices.json',
        JSON.stringify({ feature: 'prices', requirements, cases }),
      ),
    config: (body) => write(dir, 'attest.json', JSON.stringify(body)),
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    },
  };
};

const fixtureProject = () => {
  const dir = mkdtempSync(join(tmpdir(), 'attest-test-ids-plain-'));
  cpSync(FIXTURE, dir, { recursive: true });
  const sabotage = (...args) =>
    runCli(['sabotage', '--root', dir, ...args], { env: cleanEnv() });
  return {
    dir,
    sabotage,
    map: (body) => write(dir, 'sabotage/prices.json', JSON.stringify(body)),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
};

const swiftLocation = (line, column = 4) => ({
  _filePath: `@ROOT@/${IDS_FILE}`,
  column,
  fileID: 'CoreTests/IdTests.swift',
  line,
});
const testRecord = (payload) =>
  JSON.stringify({ kind: 'test', payload, version: 0 });
const eventRecord = (payload) =>
  JSON.stringify({
    kind: 'event',
    payload: {
      instant: { absolute: 1, since1970: 1 },
      messages: [],
      ...payload,
    },
    version: 0,
  });
const streamOf = (records) => `${records.join('\n')}\n`;

const swiftTests = () => [
  testRecord({
    id: 'CoreTests.IdTests',
    kind: 'suite',
    name: 'IdTests',
    sourceLocation: swiftLocation(3, 2),
  }),
  testRecord({
    id: TAX_TEST,
    kind: 'function',
    name: 'test_R_tax()',
    isParameterized: false,
    sourceLocation: swiftLocation(5),
  }),
  testRecord({
    id: MORE_TEST,
    kind: 'function',
    name: 'test_R_tax__more()',
    isParameterized: false,
    sourceLocation: swiftLocation(9),
  }),
];

const passed = (id, name) =>
  eventRecord({
    kind: 'testEnded',
    testID: id,
    messages: [{ symbol: 'pass', text: `Test ${name} passed.` }],
  });

const cleanStream = () =>
  streamOf([
    eventRecord({ kind: 'runStarted' }),
    ...swiftTests(),
    eventRecord({ kind: 'testStarted', testID: TAX_TEST }),
    passed(TAX_TEST, 'test_R_tax()'),
    eventRecord({ kind: 'testStarted', testID: MORE_TEST }),
    passed(MORE_TEST, 'test_R_tax__more()'),
    eventRecord({ kind: 'runEnded' }),
  ]);

// Only the first of the two tests fails its check; the second still passes.
const brokenStream = () =>
  streamOf([
    eventRecord({ kind: 'runStarted' }),
    ...swiftTests(),
    eventRecord({ kind: 'testStarted', testID: TAX_TEST }),
    eventRecord({
      kind: 'issueRecorded',
      testID: TAX_TEST,
      messages: [
        { symbol: 'fail', text: 'Expectation failed: add(1, 1) == 3' },
      ],
      issue: {
        isKnown: false,
        _expression: {
          sourceCode: 'add(1, 1) == 3',
          runtimeTypeName: 'Swift.Bool',
          runtimeValue: 'false',
        },
        sourceLocation: swiftLocation(6, 5),
      },
    }),
    eventRecord({
      kind: 'testEnded',
      testID: TAX_TEST,
      messages: [
        { symbol: 'fail', text: 'Test test_R_tax() failed with 1 issue.' },
      ],
    }),
    eventRecord({ kind: 'testStarted', testID: MORE_TEST }),
    passed(MORE_TEST, 'test_R_tax__more()'),
    eventRecord({ kind: 'runEnded' }),
  ]);

describe('a sabotage case named by the id of a case', () => {
  it('[R:break-by-case] a case named by id is caught by the test that carries it, and gate --merge proves it', () => {
    const project = jestProject();
    try {
      project.test([
        tagged('R:tax', 'tax is added to a price'),
        'a zero price is free',
      ]);
      project.spec({ 'R:tax': { sees: 'the taxed price' } }, ['price.spec.js']);
      project.map([
        {
          name: 'tax is dropped',
          requirement: 'P-1',
          case: 'R:tax',
          file: 'src/price.js',
          find: 'return amount * 1.1;',
          replace: 'return amount;',
          why: 'a price without tax undercharges',
        },
      ]);
      project.config({ requireSabotage: ['prices'] });
      git(project.dir, 'add', '-A');
      project.jest();
      expect(project.sabotage()).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
      expect(project.gate('--merge')).toEqual({
        status: 0,
        lines: ['prices: 1 cases covered, 0 waived'],
      });
    } finally {
      project.cleanup();
    }
  });

  it('[R:break-by-case] a break that has not run, or ran before the test changed, proves nothing to gate --merge', () => {
    const project = jestProject();
    const titles = [tagged('R:tax', 'tax is added to a price')];
    const notSabotaged = {
      status: 1,
      lines: [
        'NOT SABOTAGED prices R:tax: no sabotage case caught on the current code and test names one of its tests; run attest sabotage',
      ],
    };
    try {
      project.test(titles);
      project.spec({ 'R:tax': { sees: 'the taxed price' } }, ['price.spec.js']);
      write(
        project.dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          cases: [
            {
              name: 'tax is dropped',
              case: 'R:tax',
              file: 'src/price.js',
              find: 'return amount * 1.1;',
              replace: 'return amount;',
              why: 'a price without tax undercharges',
            },
          ],
        }),
      );
      project.config({ requireSabotage: ['prices'] });
      git(project.dir, 'add', '-A');
      project.jest();
      expect(project.gate('--merge')).toEqual(notSabotaged);
      expect(project.sabotage().lines).toEqual(['1 of 1 caught']);
      expect(project.gate('--merge').status).toBe(0);
      project.test([...titles, 'another test']);
      project.jest();
      expect(project.gate('--merge')).toEqual(notSabotaged);
    } finally {
      project.cleanup();
    }
  });

  it('[R:break-by-case] an id carried by tests in two files is refused with the MAP line', () => {
    const repo = priceRepo({
      testFiles: ['test/a.test.js', 'test/b.test.js'],
      files: {
        'test/a.test.js': {
          source: sourceOf([tagged('R:tax', 'adds 10%')]),
          tests: receiptOf(tagged('R:tax', 'adds 10%')),
        },
        'test/b.test.js': {
          source: sourceOf([tagged('R:tax', 'rounds down')]),
          tests: receiptOf(tagged('R:tax', 'rounds down')),
        },
        'src/price.js': {
          source: 'function withTax(a) {\n  return a * 1.1;\n}\n',
        },
      },
    });
    try {
      write(
        repo.dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          cases: [
            {
              name: 'tax is dropped',
              case: 'R:tax',
              file: 'src/price.js',
              find: 'a * 1.1',
              replace: 'a',
              why: 'a price without tax undercharges',
            },
          ],
        }),
      );
      git(repo.dir, 'add', '-A');
      expect(repo.run('sabotage', '--check')).toEqual({
        status: 1,
        lines: [
          'MAP: prices case tax is dropped: R:tax stands for tests in more than one file',
        ],
      });
    } finally {
      repo.cleanup();
    }
  });

  it('[R:break-by-case] an id no test carries is refused with the MAP line', () => {
    const repo = priceRepo({
      testFiles: ['test/a.test.js'],
      files: {
        'test/a.test.js': {
          source: sourceOf(['adds 10%']),
          tests: receiptOf('adds 10%'),
        },
        'src/price.js': { source: 'exports.withTax = (a) => a * 1.1;\n' },
      },
    });
    try {
      write(
        repo.dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          cases: [
            {
              name: 'tax is dropped',
              case: 'R:tax',
              file: 'src/price.js',
              find: 'a * 1.1',
              replace: 'a',
              why: 'a price without tax undercharges',
            },
          ],
        }),
      );
      git(repo.dir, 'add', '-A');
      expect(repo.run('sabotage', '--check')).toEqual({
        status: 1,
        lines: ['MAP: prices case tax is dropped: R:tax stands for no test'],
      });
    } finally {
      repo.cleanup();
    }
  });

  it('[R:break-by-case] a pytest id runs its own tests only, and a near-miss name that fails beside them counts for nothing', () => {
    expect(py.pytestReady()).toBe('ok');
    const file = 'tests/test_ids.py';
    const dir = py.pytestRepo(
      { '.': 'core' },
      {
        [file]: `from src.totals import add


def test_R_tax__adds():
    assert add(1, 1) == 2


def test_R_tax__zero():
    assert add(0, 0) == 0


def test_R_tax_free():
    if add(1, 1) != 2:
        raise RuntimeError('not a check')
    assert True
`,
      },
    );
    const work = mkdtempSync(join(tmpdir(), 'attest-test-ids-work-'));
    try {
      write(dir, 'spec/hostile-axes.json', '[]');
      write(
        dir,
        'attest.json',
        JSON.stringify({ requireSabotage: ['prices'] }),
      );
      write(
        dir,
        'spec/features/prices.json',
        JSON.stringify({
          feature: 'prices',
          tier: 'T1',
          status: 'done',
          rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
          testFiles: [file],
          cases: { 'R:tax': { sees: 'the total with tax' } },
        }),
      );
      write(
        dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          cases: [
            {
              name: 'tax is dropped',
              case: 'R:tax',
              file: 'src/totals.py',
              find: 'return a + b',
              replace: 'return a - b',
              why: 'a total without tax',
            },
          ],
        }),
      );
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'fixture');
      const run = py.attestRun(dir, [py.PYTHON, '-m', 'pytest', '-q', file]);
      const sabotage = py.attest(dir, ['sabotage', '--work', work], {
        env: { VIRTUAL_ENV: dirname(dirname(py.PYTHON)) },
      });
      const gate = py.attest(dir, ['gate', '--merge']);
      expect({
        run: run.status,
        sabotage: { status: sabotage.status, lines: sabotage.lines },
        gate: { status: gate.status, lines: gate.lines },
      }).toEqual({
        run: 0,
        sabotage: { status: 0, lines: ['1 of 1 caught'] },
        gate: { status: 0, lines: ['prices: 1 cases covered, 0 waived'] },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('[R:break-by-case] only the Kotlin test that failed with the break is proven, the other stays UNVERIFIED', () => {
    const dir = gitRepo('attest-test-ids-kotlin-');
    const work = mkdtempSync(join(tmpdir(), 'attest-test-ids-work-'));
    const env = cleanEnv();
    try {
      write(dir, '.gitignore', 'build/\n.receipts\n');
      write(dir, 'gradlew', GRADLEW);
      chmodSync(join(dir, 'gradlew'), 0o755);
      write(dir, 'app/build.gradle.kts', '');
      write(
        dir,
        KOTLIN_SOURCE,
        'package shop\n\nfun withTax(a: Int) = a * 2\n',
      );
      write(
        dir,
        KOTLIN_TEST,
        'package shop\n\nclass PriceTest {\n  @Test fun R_tax__adds() = check(withTax(1) == 2)\n  @Test fun R_tax__free() = check(withTax(0) == 0)\n}\n',
      );
      write(dir, 'spec/hostile-axes.json', '[]');
      write(
        dir,
        'spec/features/prices.json',
        JSON.stringify({
          feature: 'prices',
          tier: 'T1',
          status: 'done',
          rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
          testFiles: [KOTLIN_TEST],
          cases: { 'R:tax': { sees: 'the total with tax' } },
        }),
      );
      write(
        dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          cases: [
            {
              name: 'tax is dropped',
              case: 'R:tax',
              file: KOTLIN_SOURCE,
              find: 'a * 2',
              replace: 'a',
              cmd: ['./gradlew', 'test', '--rerun'],
              expect: 'PriceTest > R_tax__adds FAILED',
              why: 'a total without tax',
            },
          ],
        }),
      );
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'fixture');
      const run = attestRun(dir, ['./gradlew', 'test'], { env });
      const sabotage = attest(dir, ['sabotage', '--work', work], { env });
      const gate = attest(dir, ['gate', '--merge'], { env });
      expect({
        run: run.status,
        sabotage: { status: sabotage.status, lines: sabotage.lines },
        gate: { status: gate.status, lines: gate.lines },
      }).toEqual({
        run: 0,
        sabotage: { status: 0, lines: ['1 of 1 caught'] },
        gate: {
          status: 1,
          lines: [
            unverified(
              'prices',
              'R:tax',
              `${KOTLIN_TEST} > PriceTest > R_tax__free`,
            ),
          ],
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('[R:break-by-case] only the Swift test that failed with the break is proven, the other stays UNVERIFIED', () => {
    const dir = swiftRepo({ '.': 'core' });
    const work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    const fake = fakeSwift({
      honorFilter: true,
      bySource: {
        file: SOURCE,
        contains: 'a - b',
        broken: { stream: brokenStream(), exit: 1 },
        clean: { stream: cleanStream() },
      },
    });
    try {
      write(
        dir,
        IDS_FILE,
        `import Testing
@testable import Core

struct IdTests {
  @Test func test_R_tax() {
    #expect(add(1, 1) == 3)
  }

  @Test func test_R_tax__more() {
    #expect(add(1, 1) == 2)
  }
}
`,
      );
      write(
        dir,
        'attest.json',
        JSON.stringify({ requireSabotage: ['prices'] }),
      );
      write(dir, 'spec/hostile-axes.json', '[]');
      write(
        dir,
        'spec/features/prices.json',
        JSON.stringify({
          feature: 'prices',
          tier: 'T1',
          status: 'done',
          rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
          testFiles: [IDS_FILE],
          cases: { 'R:tax': { sees: 'the total with tax' } },
        }),
      );
      write(
        dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          requirements: [
            {
              id: 'P-1',
              requirement: 'Totals carry tax',
              tier: 'T1',
              impact: 'The person pays a wrong total',
              blastRadius: 'one screen',
              security: 'none',
              ui: 'a wrong total',
              devops: 'none',
              tests: { positive: [TAX_REF], edge: [MORE_REF] },
            },
          ],
          cases: [
            {
              name: 'tax is dropped',
              requirement: 'P-1',
              case: 'R:tax',
              file: SOURCE,
              find: 'a + b',
              replace: 'a - b',
              why: 'a total without tax',
            },
          ],
        }),
      );
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'fixture');
      const run = attestRun(dir, ['swift', 'test'], { env: fake.env });
      const sabotage = attest(dir, ['sabotage', '--work', work], {
        env: fake.env,
      });
      const gate = attest(dir, ['gate', '--merge']);
      expect({
        run: run.status,
        sabotage: { status: sabotage.status, lines: sabotage.lines },
        gate: { status: gate.status, lines: gate.lines },
      }).toEqual({
        run: 0,
        sabotage: { status: 0, lines: ['1 of 1 caught'] },
        gate: {
          status: 1,
          lines: [unverified('prices', 'R:tax', MORE_REF)],
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
      fake.cleanup();
    }
  });
});

describe('a sabotage map with no requirements', () => {
  it('[R:no-requirements] a map with one case and no requirements block is accepted', () => {
    const project = fixtureProject();
    try {
      project.map({
        feature: 'prices',
        cases: [
          {
            name: 'tax is dropped',
            file: 'src/price.js',
            find: 'return amount * 1.1;',
            replace: 'return amount;',
            test: 'price.spec.js',
            testName: 'tax is added to a price',
            why: 'a price without tax undercharges',
          },
        ],
      });
      expect(project.sabotage()).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
    } finally {
      project.cleanup();
    }
  });

  it('[R:no-requirements] a T2 requirement that names no tests still prints its MAP lines', () => {
    const project = fixtureProject();
    try {
      project.map({
        feature: 'prices',
        requirements: [
          {
            id: 'P-1',
            requirement: 'Prices show tax',
            tier: 'T2',
            impact: 'The person sees a price without tax',
            blastRadius: 'one screen',
            security: 'none',
            ui: 'a lower price',
            devops: 'none',
          },
        ],
        cases: [
          {
            name: 'tax is dropped',
            requirement: 'P-1',
            file: 'src/price.js',
            find: 'return amount * 1.1;',
            replace: 'return amount;',
            test: 'price.spec.js',
            testName: 'tax is added to a price',
            why: 'a price without tax undercharges',
          },
        ],
      });
      expect(project.sabotage('--check')).toEqual({
        status: 1,
        lines: ['MAP: prices P-1: missing positive, edge, negative'],
      });
    } finally {
      project.cleanup();
    }
  });
});

describe('what a person gets wrong when a test carries an id', () => {
  it('[X:hostile-input] a map case with both case and testName is refused with the MAP line', () => {
    const repo = priceRepo({
      testFiles: ['test/price.test.js'],
      files: {
        'test/price.test.js': {
          source: sourceOf([
            tagged('R:tax', 'adds 10%'),
            tagged('R:tax', 'rounds down'),
          ]),
          tests: receiptOf(
            tagged('R:tax', 'adds 10%'),
            tagged('R:tax', 'rounds down'),
          ),
        },
        'src/price.js': {
          source: 'function withTax(a) {\n  return a * 1.1;\n}\n',
        },
      },
    });
    try {
      write(
        repo.dir,
        'sabotage/prices.json',
        JSON.stringify({
          feature: 'prices',
          requirements: [
            {
              id: 'P-1',
              requirement: 'Prices show tax',
              tier: 'T1',
              impact: 'The person sees a price without tax',
              blastRadius: 'one screen',
              security: 'none',
              ui: 'a lower price',
              devops: 'none',
              tests: {
                positive: ['test/price.test.js > [R:tax] adds 10%'],
                edge: ['test/price.test.js > [R:tax] rounds down'],
              },
            },
          ],
          cases: [
            {
              name: 'tax is dropped',
              requirement: 'P-1',
              case: 'R:tax',
              testName: '[R:tax] adds 10%',
              file: 'src/price.js',
              find: 'a * 1.1',
              replace: 'a',
              why: 'a price without tax undercharges',
            },
          ],
        }),
      );
      git(repo.dir, 'add', '-A');
      expect(repo.run('sabotage', '--check')).toEqual({
        status: 1,
        lines: [
          'MAP: prices case tax is dropped: case cannot be used with test or testName',
        ],
      });
    } finally {
      repo.cleanup();
    }
  });

  it('[R:id-in-title] a tag that only starts the same is not the case: [R:tax-free] proves nothing', () => {
    const repo = priceRepo({
      testFiles: ['test/price.test.js'],
      files: {
        'test/price.test.js': {
          source: sourceOf([tagged('R:tax-free', 'adds 10%')]),
          tests: receiptOf(tagged('R:tax-free', 'adds 10%')),
        },
      },
    });
    try {
      expect(repo.run('gate')).toEqual({
        status: 1,
        lines: ['UNCOVERED prices R:tax: no test in testFiles carries the id'],
      });
    } finally {
      repo.cleanup();
    }
  });

  it('[R:id-in-title] a tag in the middle of a title proves nothing', () => {
    const repo = priceRepo({
      testFiles: ['test/price.test.js'],
      files: {
        'test/price.test.js': {
          source: sourceOf(['adds 10% [R:tax]']),
          tests: receiptOf('adds 10% [R:tax]'),
        },
      },
    });
    try {
      expect(repo.run('gate')).toEqual({
        status: 1,
        lines: ['UNCOVERED prices R:tax: no test in testFiles carries the id'],
      });
    } finally {
      repo.cleanup();
    }
  });

  it('[R:id-in-title] a failing test beside a passing one with the same id fails the case', () => {
    const repo = priceRepo({
      testFiles: ['test/price.test.js'],
      files: {
        'test/price.test.js': {
          source: sourceOf([
            tagged('R:tax', 'adds 10%'),
            tagged('R:tax', 'rounds down'),
          ]),
          tests: [
            { title: tagged('R:tax', 'adds 10%') },
            {
              title: tagged('R:tax', 'rounds down'),
              status: 'failed',
              failing: true,
            },
          ],
        },
      },
    });
    try {
      expect(repo.run('gate')).toEqual({
        status: 1,
        lines: [
          'FAILED TEST prices R:tax test/price.test.js > [R:tax] rounds down',
        ],
      });
    } finally {
      repo.cleanup();
    }
  });

  it('[R:listed-wins] a waived case with a tagged test stays waived, and the tag covers nothing', () => {
    const titles = AXES.map((id) => tagged(`X:${id}`, 'is safe'));
    titles.push(tagged('R:tax', 'adds 10%'));
    const repo = priceRepo({
      axes: AXES,
      testFiles: ['test/price.test.js'],
      cases: { 'R:tax': { waiver } },
      files: {
        'test/price.test.js': {
          source: sourceOf(titles),
          tests: receiptOf(...titles),
        },
        'src/price.js': {
          source: 'export function withTax(a) {\n  return a * 1.1;\n}\n',
        },
      },
    });
    try {
      expect(repo.run('gate')).toEqual({
        status: 0,
        lines: ['prices: 5 cases covered, 1 waived'],
      });
    } finally {
      repo.cleanup();
    }
  });
});
