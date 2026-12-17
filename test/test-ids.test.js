const { rmSync } = require('fs');
const { tmpdir } = require('os');
const { git, runCli, write } = require('./support/repo');
const {
  AXES,
  jestFile,
  priceRepo,
  priceSpec,
  pytestTest,
  receiptOf,
  sourceOf,
  swiftTest,
  tagged,
  waiver,
} = require('./support/testIds');

const PRICE = 'test/price.test.js';
const ID_TITLES = ['[R:tax] adds 10%', ...AXES.map((axis) => `[X:${axis}]`)];

const gate = (repo, ...args) => repo.run('gate', ...args);
const weakened = (result) =>
  result.lines.filter((line) => line.startsWith('WEAKENED'));
const functionName = (id) => id.replace(/[^A-Za-z0-9]/g, '_');

let repos = [];
const project = (options) => {
  const repo = priceRepo(options);
  repos.push(repo);
  return repo;
};

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  repos = [];
});

const PY_SOURCE = [
  'import pytest',
  '',
  'class TestTax:',
  "    @pytest.mark.parametrize('n', [1, 2])",
  '    def test_R_tax__adds(self, n):',
  '        assert n == n',
  ...AXES.flatMap((axis) => [
    '',
    `    def test_${functionName(`X:${axis}`)}(self):`,
    '        assert True',
  ]),
  '',
].join('\n');

const PY_TESTS = [
  pytestTest('test_R_tax__adds[1]'),
  pytestTest('test_R_tax__adds[2]'),
  ...AXES.map((axis) => pytestTest(`test_${functionName(`X:${axis}`)}`)),
];

const SWIFT_FILE = 'Tests/CoreTests/PriceTests.swift';
const KOTLIN_FILE = 'app/src/test/java/PriceTest.kt';
const swiftSource = (declaration) =>
  `import Testing\n\nstruct PriceTests {\n  ${declaration} {\n    #expect(1 == 1)\n  }\n}\n`;

const SAME_NAME_SPEC = {
  feature: 'prices',
  tier: 'T3',
  status: 'done',
  rules: [
    { id: 'a', ears: 'THE app SHALL add a' },
    { id: 'a--b', ears: 'THE app SHALL add b' },
  ],
  testFiles: ['tests/test_price.py'],
  cases: {
    'R:a': { sees: 'the person sees a' },
    'R:a--b': { sees: 'the person sees b' },
  },
};

const SAME_NAME_PY = [
  'class TestA:',
  '    def test_R_a(self):',
  '        assert True',
  '',
  '    def test_R_a__b(self):',
  '        assert True',
  '',
].join('\n');

const passingProject = () =>
  project({
    testFiles: [PRICE],
    axes: AXES,
    files: { [PRICE]: jestFile(ID_TITLES) },
  });

describe('test files', () => {
  it.each([
    ['text instead of a list', PRICE],
    ['an empty list', []],
  ])(
    '[R:test-files] testFiles as %s prints the INVALID line and exits 1',
    (_name, testFiles) => {
      const repo = project({ testFiles });
      const result = gate(repo);
      expect(result.lines).toEqual([
        'INVALID spec/features/prices.json: testFiles must be a list of paths',
      ]);
      expect(result.status).toBe(1);
    },
  );

  it('[R:test-files] a path that is no file prints the INVALID line and exits 1', () => {
    const repo = project({ testFiles: ['test/gone.test.js'] });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'INVALID spec/features/prices.json: testFiles test/gone.test.js is not a file',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:test-files] a file listed twice prints the INVALID line and exits 1', () => {
    const repo = project({
      testFiles: [PRICE, PRICE],
      files: { [PRICE]: jestFile(['[R:tax] adds 10%']) },
    });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'INVALID spec/features/prices.json: testFiles test/price.test.js is listed twice',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:test-files] a file named by two specs prints INVALID for each and exits 1', () => {
    const repo = project({
      testFiles: [PRICE],
      axes: AXES,
      files: { [PRICE]: jestFile(ID_TITLES) },
    });
    repo.writeSpec(priceSpec({ testFiles: [PRICE], axes: AXES }), 'other.json');
    const result = gate(repo);
    expect([...result.lines].sort()).toEqual([
      'INVALID spec/features/other.json: testFiles test/price.test.js is in testFiles of another spec',
      'INVALID spec/features/prices.json: testFiles test/price.test.js is in testFiles of another spec',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:test-files] an id in a file the spec does not name proves nothing', () => {
    const repo = project({
      testFiles: [PRICE],
      files: {
        [PRICE]: jestFile(['adds nothing']),
        'test/other.test.js': jestFile(['[R:tax] adds 10%']),
      },
    });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'UNCOVERED prices R:tax: no test in testFiles carries the id',
    ]);
    expect(result.status).toBe(1);
  });
});

describe('ids in test names', () => {
  it('[R:id-in-title] six tests carrying the ids print the covered line and exit 0', () => {
    const repo = passingProject();
    const result = gate(repo);
    expect(result.lines).toEqual(['prices: 6 cases covered, 0 waived']);
    expect(result.status).toBe(0);
  });

  it('[R:id-in-title] an empty tests list is no list: the tagged test still counts', () => {
    const repo = project({
      testFiles: [PRICE],
      cases: { 'R:tax': { tests: [] } },
      files: { [PRICE]: jestFile(['[R:tax] adds 10%']) },
    });
    const result = gate(repo);
    expect(result.lines).toEqual(['prices: 1 cases covered, 0 waived']);
    expect(result.status).toBe(0);
  });

  it('[R:id-in-title] a tag on the describe title leaves the case uncovered', () => {
    const repo = project({
      testFiles: [PRICE],
      files: {
        [PRICE]: {
          source: sourceOf(['adds 10%']),
          tests: [{ title: 'adds 10%', ancestors: ['[R:tax]'] }],
        },
      },
    });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'UNCOVERED prices R:tax: no test in testFiles carries the id',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:id-in-function] a pytest test judges its case by both parameter sets', () => {
    const repo = project({ testFiles: ['tests/test_price.py'], axes: AXES });
    repo.put('tests/test_price.py', PY_SOURCE, PY_TESTS);
    const result = gate(repo);
    expect(result.lines).toEqual(['prices: 6 cases covered, 0 waived']);
    expect(result.status).toBe(0);
  });

  it('[R:id-in-function] a Swift display name proves nothing', () => {
    const repo = project({
      testFiles: [SWIFT_FILE],
      files: {
        [SWIFT_FILE]: {
          source: swiftSource('@Test("[R:tax]") func other()'),
          tests: [swiftTest('other()', { displayName: '[R:tax]' })],
        },
      },
    });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'UNCOVERED prices R:tax: no test in testFiles carries the id',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:id-in-function] a pytest name that only starts like the id proves nothing', () => {
    const file = 'tests/test_price.py';
    const repo = project({
      testFiles: [file],
      files: {
        [file]: {
          source:
            'class TestTax:\n    def test_R_tax_free(self):\n        assert True\n',
          tests: [pytestTest('test_R_tax_free')],
        },
      },
    });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'UNCOVERED prices R:tax: no test in testFiles carries the id',
    ]);
    expect(result.status).toBe(1);
  });

  it.each([
    [
      'Swift',
      SWIFT_FILE,
      swiftSource('@Test func R_tax__adds()'),
      swiftTest('R_tax__adds()'),
    ],
    [
      'Kotlin',
      KOTLIN_FILE,
      'class PriceTest {\n  @Test fun R_tax__adds() = check(1 == 1)\n}\n',
      {
        suites: ['PriceTest'],
        name: 'R_tax__adds',
        outcome: 'passed',
        assertions: null,
      },
    ],
  ])(
    '[R:id-in-function] a %s test named after the id prints what the same test prints when it is listed',
    (_language, file, source, test) => {
      const files = { [file]: { source, tests: [test] } };
      const byId = gate(project({ testFiles: [file], files }));
      const ref = [file, ...test.suites, test.name].join(' > ');
      const listed = gate(
        project({ cases: { 'R:tax': { tests: [ref] } }, files }),
      );
      expect(byId.lines.filter((l) => l.startsWith('UNVERIFIED'))).toHaveLength(
        1,
      );
      expect(byId).toEqual(listed);
    },
  );

  it('[R:id-in-function] one failing parameter set fails the case', () => {
    const file = 'tests/test_price.py';
    const repo = project({
      testFiles: [file],
      files: {
        [file]: {
          source: PY_SOURCE,
          tests: [
            pytestTest('test_R_tax__adds[1]'),
            pytestTest('test_R_tax__adds[2]', { outcome: 'failed' }),
          ],
        },
      },
    });
    const result = gate(repo);
    expect(result.lines).toEqual([
      `FAILED TEST prices R:tax ${file} > TestTax > test_R_tax__adds[2]`,
    ]);
    expect(result.status).toBe(1);
  });
});

describe('a case with no test', () => {
  it('[R:no-test] a deleted id test prints the UNCOVERED line and exits 1', () => {
    const repo = passingProject();
    const rest = ID_TITLES.slice(1);
    repo.put(PRICE, sourceOf(rest), receiptOf(...rest));
    const result = gate(repo);
    expect(result.lines).toEqual([
      'UNCOVERED prices R:tax: no test in testFiles carries the id',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:no-test] removed receipts print NO RECEIPTS and no UNCOVERED line', () => {
    const repo = passingProject();
    rmSync(repo.receiptsFile, { force: true });
    const result = gate(repo);
    expect(result.lines).toEqual(['NO RECEIPTS: run npm test first']);
    expect(result.status).toBe(1);
  });
});

describe('names that collide in a function', () => {
  it('[R:same-name] two ids with one function form print the INVALID line and exit 1', () => {
    const repo = project({});
    repo.writeSpec(SAME_NAME_SPEC, 'prices.json');
    repo.put('tests/test_price.py', SAME_NAME_PY, [
      pytestTest('test_R_a', { suites: ['TestA'] }),
      pytestTest('test_R_a__b', { suites: ['TestA'] }),
    ]);
    const result = gate(repo);
    expect(result.lines).toEqual([
      'INVALID spec/features/prices.json: R:a and R:a--b are the same name in a function',
    ]);
    expect(result.status).toBe(1);
  });

  it('[R:same-name] the same two ids are fine when testFiles holds only Jest files', () => {
    const repo = project({ axes: [] });
    repo.writeSpec({ ...SAME_NAME_SPEC, testFiles: [PRICE] }, 'prices.json');
    const titles = ['[R:a] shows a', '[R:a--b] shows b'];
    repo.put(PRICE, sourceOf(titles), receiptOf(...titles));
    const result = gate(repo);
    expect(result.lines).toEqual(['prices: 2 cases covered, 0 waived']);
    expect(result.status).toBe(0);
  });
});

describe('listed tests win', () => {
  const listed = { 'R:tax': { tests: [`${PRICE} > old name`] } };

  it('[R:listed-wins] a listed test prints what the same spec prints without testFiles', () => {
    const withFiles = project({
      testFiles: [PRICE],
      cases: listed,
      files: { [PRICE]: jestFile(ID_TITLES) },
    });
    const withoutFiles = project({
      cases: listed,
      files: { [PRICE]: jestFile(ID_TITLES) },
    });
    const listedRun = gate(withFiles);
    const plainRun = gate(withoutFiles);
    expect(listedRun.lines).toEqual(plainRun.lines);
    expect(listedRun.status).toBe(plainRun.status);
  });

  it('[R:listed-wins] a spec without testFiles ignores tests carrying an id', () => {
    const repo = project({
      axes: AXES,
      cases: listed,
      files: {
        [PRICE]: {
          source: sourceOf(['other name']),
          tests: receiptOf('other name'),
        },
      },
    });
    const before = gate(repo);
    repo.put(PRICE, sourceOf(ID_TITLES), receiptOf(...ID_TITLES));
    const after = gate(repo);
    expect(after.lines).toEqual(before.lines);
    expect(after.status).toBe(before.status);
  });
});

describe('a spec that lists every test', () => {
  it.each([
    ['a listed test', { tests: [`${PRICE} > [R:tax] adds 10%`] }],
    ['a waiver', { waiver }],
  ])(
    '[R:listed-wins] with %s, after an edit it prints only the lines it prints without testFiles',
    (_what, proof) => {
      const run = (testFiles) => {
        const repo = project({
          testFiles,
          cases: { 'R:tax': proof },
          files: {
            'src/price.js': {
              source: 'export function withTax() {\n  return 1;\n}\n',
            },
            [PRICE]: jestFile(['[R:tax] adds 10%']),
          },
        });
        write(
          repo.dir,
          'src/price.js',
          'export function withTax() {\n  return 2;\n}\n',
        );
        return gate(repo);
      };
      const result = run([PRICE]);
      expect(result).toEqual(run(undefined));
      expect(result.status).toBe(1);
    },
  );
});

describe('test ids at the base', () => {
  const commitBase = (repo) => {
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '-m', 'base');
  };

  it('[R:fewer-tests] a deleted id test prints the WEAKENED line and exits 1', () => {
    const two = ['[R:tax] adds 10%', '[R:tax] adds 20%'];
    const repo = project({
      testFiles: [PRICE],
      files: { [PRICE]: jestFile(two) },
    });
    commitBase(repo);
    repo.put(PRICE, sourceOf(two.slice(0, 1)), receiptOf(two[0]));
    const result = gate(repo, '--base', 'main');
    expect(weakened(result)).toEqual([
      'WEAKENED prices R:tax: tests with the id: 1, at main: 2',
    ]);
    expect(result.status).toBe(1);
  });

  it.each([
    [
      'pytest function',
      'tests/test_price.py',
      ['test_R_tax__a', 'test_R_tax__b'],
      (name) => `def ${name}():\n    assert True\n`,
    ],
    [
      'Kotlin test with spaces in its name',
      KOTLIN_FILE,
      ['R_tax__adds ten percent', 'R_tax__rounds down'],
      (name) => `@Test fun \`${name}\`() = check(1 == 1)\n`,
    ],
  ])(
    '[R:fewer-tests] a deleted %s prints the WEAKENED line too',
    (_what, file, names, sourceFor) => {
      const fileWith = (kept) => ({
        source: kept.map(sourceFor).join('\n'),
        tests: kept.map((name) => pytestTest(name, { suites: [] })),
      });
      const repo = project({
        testFiles: [file],
        files: { [file]: fileWith(names) },
      });
      commitBase(repo);
      const { source, tests } = fileWith(names.slice(0, 1));
      repo.put(file, source, tests);
      const result = gate(repo, '--base', 'main');
      expect(weakened(result)).toEqual([
        'WEAKENED prices R:tax: tests with the id: 1, at main: 2',
      ]);
      expect(result.status).toBe(1);
    },
  );

  it.each([
    ['text', PRICE, 'testFiles must be a list of paths'],
    ['a folder', ['test'], 'testFiles test is not a file'],
  ])(
    '[X:hostile-input] testFiles turned into %s since main prints its INVALID line, not a crash',
    (_what, testFiles, reason) => {
      const repo = project({
        testFiles: [PRICE],
        files: { [PRICE]: jestFile(['[R:tax] adds 10%']) },
      });
      commitBase(repo);
      repo.writeSpec(priceSpec({ testFiles }), 'prices.json');
      const result = gate(repo, '--base', 'main');
      expect(result.lines).toContain(
        `INVALID spec/features/prices.json: ${reason}`,
      );
      expect(result.status).toBe(1);
    },
  );

  it.each([
    [
      'a line comment',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "// test('[R:tax] adds 20%', () => {});\n",
    ],
    [
      'a comment after code',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "const tax = 1; // test('[R:tax] adds 20%', () => {});\n",
    ],
    [
      'a block comment',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "/*\ntest('[R:tax] adds 20%', () => {});\n*/\n",
    ],
    [
      'a text that is no test',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "const old = '[R:tax] adds 20%';\n",
    ],
    [
      'a comment after a title with // and a glob in it',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "const files = 'src/**/*.js'; /* test('[R:tax] adds 20%') */ const url = 'a // b';\n",
    ],
    [
      'a Python text in the middle of a line',
      'tests/test_price.py',
      'def test_R_tax__b():\n    assert True\n',
      'old = "def test_R_tax__b():"\n',
    ],
    [
      'a comment with no space before it',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "foo();// test('[R:tax] adds 20%', () => {});\n",
    ],
    [
      'a text that looks like a test call',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      'const s = "test(\'[R:tax] adds 20%\', () => {})";\n',
    ],
    [
      'a template of several lines that looks like a test call',
      PRICE,
      "test('[R:tax] adds 20%', () => {});\n",
      "const s = `\ntest('[R:tax] adds 20%', () => {});\n`;\n",
    ],
    [
      'a Python comment after code',
      'tests/test_price.py',
      'def test_R_tax__b():\n    assert True\n',
      'tax = 1  # def test_R_tax__b():\n',
    ],
    [
      'a Python comment',
      'tests/test_price.py',
      'def test_R_tax__b():\n    assert True\n',
      '# def test_R_tax__b():\n',
    ],
    [
      'a call of a Python helper',
      'tests/test_price.py',
      'def test_R_tax__b():\n    assert True\n',
      'print("test_R_tax__b()")\n',
    ],
  ])(
    '[R:fewer-tests] a deleted test whose id stays in %s still prints the WEAKENED line',
    (_where, file, second, decoy) => {
      const python = file.endsWith('.py');
      const first = python
        ? 'def test_R_tax__a():\n    assert True\n\n'
        : "test('[R:tax] adds 10%', () => {});\n";
      const tests = python
        ? [pytestTest('test_R_tax__a', { suites: [] })]
        : receiptOf('[R:tax] adds 10%');
      const repo = project({
        testFiles: [file],
        files: { [file]: { source: first + second, tests } },
      });
      commitBase(repo);
      repo.put(file, first + decoy, tests);
      expect(weakened(gate(repo, '--base', 'main'))).toEqual([
        'WEAKENED prices R:tax: tests with the id: 1, at main: 2',
      ]);
    },
  );

  it('[R:fewer-tests] a Kotlin comment with no space before it hides no deleted test', () => {
    const named = (name) => `@Test fun ${name}() = check(1 == 1)\n`;
    const tests = [pytestTest('R_tax__a', { suites: [] })];
    const repo = project({
      testFiles: [KOTLIN_FILE],
      files: {
        [KOTLIN_FILE]: { source: named('R_tax__a') + named('R_tax__b'), tests },
      },
    });
    commitBase(repo);
    repo.put(
      KOTLIN_FILE,
      `${named('R_tax__a')}val x = 1;// fun R_tax__b() {\n`,
      tests,
    );
    expect(weakened(gate(repo, '--base', 'main'))).toEqual([
      'WEAKENED prices R:tax: tests with the id: 1, at main: 2',
    ]);
  });

  it('[R:fewer-tests] listing one of two tagged tests is fewer tests, and listing both is not', () => {
    const two = ['[R:tax] adds 10%', '[R:tax] adds 20%'];
    const repo = project({
      testFiles: [PRICE],
      files: { [PRICE]: jestFile(two) },
    });
    commitBase(repo);
    const list = (titles) => {
      const tests = titles.map((title) => `${PRICE} > ${title}`);
      repo.writeSpec(
        priceSpec({ testFiles: [PRICE], cases: { 'R:tax': { tests } } }),
        'prices.json',
      );
      return weakened(gate(repo, '--base', 'main'));
    };
    expect(list(two)).toEqual([]);
    expect(list(two.slice(0, 1))).toEqual([
      'WEAKENED prices R:tax: tests with the id: 1, at main: 2',
    ]);
  });

  it('[R:fewer-tests] a title with // in it still counts', () => {
    const two = ['[R:tax] adds 10%', '[R:tax] 5 // 2 is 2'];
    const repo = project({
      testFiles: [PRICE],
      files: { [PRICE]: jestFile(two) },
    });
    commitBase(repo);
    repo.put(PRICE, sourceOf(two.slice(0, 1)), receiptOf(two[0]));
    expect(weakened(gate(repo, '--base', 'main'))).toEqual([
      'WEAKENED prices R:tax: tests with the id: 1, at main: 2',
    ]);
  });

  it('[R:fewer-tests] a table test counts as one test, whatever its rows', () => {
    const table = (rows) =>
      `test.each([${rows}])(\n  '[R:tax] adds %s',\n  () => {},\n);\n`;
    const tests = receiptOf('[R:tax] adds 1');
    const repo = project({
      testFiles: [PRICE],
      files: { [PRICE]: { source: table('1, 2'), tests } },
    });
    commitBase(repo);
    repo.put(PRICE, table('1'), tests);
    expect(weakened(gate(repo, '--base', 'main'))).toEqual([]);
    repo.put(PRICE, "// '[R:tax]'\n", tests);
    expect(weakened(gate(repo, '--base', 'main'))).toEqual([
      'WEAKENED prices R:tax: tests with the id: 0, at main: 1',
    ]);
  });

  it('[R:fewer-tests] a renamed id test prints no WEAKENED line', () => {
    const repo = project({
      testFiles: [PRICE],
      files: {
        [PRICE]: jestFile(['[R:tax] adds 10%', '[R:tax] adds 20%']),
      },
    });
    commitBase(repo);
    const renamed = ['[R:tax] adds 10%', '[R:tax] another title'];
    repo.put(PRICE, sourceOf(renamed), receiptOf(...renamed));
    const result = gate(repo, '--base', 'main');
    expect(weakened(result)).toEqual([]);
    expect(result.status).toBe(0);
  });
});

describe('the judge sees the same task', () => {
  it('[R:judge-same] judge prints the same task for an id test and a listed test', () => {
    const repo = passingProject();
    write(repo.dir, 'attest.json', JSON.stringify({ requireJudge: ['T3'] }));
    repo.refresh();
    const byId = repo.run('judge', '--json');
    repo.writeSpec(
      priceSpec({
        testFiles: [PRICE],
        axes: AXES,
        cases: { 'R:tax': { tests: [`${PRICE} > [R:tax] adds 10%`] } },
      }),
      'prices.json',
    );
    const byList = repo.run('judge', '--json');
    expect(byId.lines.join('\n')).toContain('[R:tax] adds 10%');
    expect(byList.lines).toEqual(byId.lines);
    expect(byList.status).toBe(byId.status);
  });
});

describe('stale and partial runs', () => {
  it('[X:stale-proof] a changed source with no run prints the NOT RUN line and exits 1', () => {
    const repo = project({
      testFiles: [PRICE],
      axes: AXES,
      files: {
        'src/price.js': { source: 'module.exports = () => 1;\n' },
        [PRICE]: jestFile(ID_TITLES),
      },
    });
    write(repo.dir, 'src/price.js', 'module.exports = () => 2;\n');
    const result = gate(repo);
    expect(result.lines).toEqual([
      'NOT RUN prices test/price.test.js: run npm test',
    ]);
    expect(result.status).toBe(1);
  });

  it('[X:partial-run] a file not run on the current code prints its NOT RUN line', () => {
    const other = 'test/other.test.js';
    const repo = project({
      testFiles: [PRICE, other],
      axes: AXES,
      files: { [PRICE]: jestFile(ID_TITLES), [other]: jestFile(['adds 1']) },
    });
    write(repo.dir, other, sourceOf(['adds 2']));
    repo.receipt(PRICE, jestFile(ID_TITLES).tests);
    const result = gate(repo);
    expect(result.lines).toEqual([
      'NOT RUN prices test/other.test.js: run npm test',
    ]);
    expect(result.status).toBe(1);
    expect(repo.json('gate').body.specs[0].proven).toBe(0);
  });
});

describe('hostile input', () => {
  it('[X:hostile-input] a path outside the repository prints the INVALID line and exits 1', () => {
    const repo = project({ testFiles: ['../outside.test.js'] });
    const result = gate(repo);
    expect(result.lines).toEqual([
      'INVALID spec/features/prices.json: testFiles ../outside.test.js is outside the repository',
    ]);
    expect(result.status).toBe(1);
  });
});

describe('faked proof', () => {
  it('[X:faked-proof] a test with no expect prints the same NO ASSERTION line a listed test prints', () => {
    const tests = [{ title: '[R:tax]', assertions: 0 }];
    const source = "test('[R:tax]', () => {\n});\n";
    const byId = project({
      testFiles: [PRICE],
      files: { [PRICE]: { source, tests } },
    });
    const listed = project({
      cases: { 'R:tax': { tests: [`${PRICE} > [R:tax]`] } },
      files: { [PRICE]: { source, tests } },
    });
    const idRun = gate(byId);
    const listedRun = gate(listed);
    expect(idRun.lines).toEqual(listedRun.lines);
    expect(idRun.status).toBe(listedRun.status);
    expect(idRun.status).toBe(1);
  });

  it('[X:faked-proof] a skipped test prints the same SKIPPED TEST line a listed test prints', () => {
    const tests = [{ title: '[R:tax]', status: 'skipped', assertions: 0 }];
    const source = "it.skip('[R:tax]', () => {\n  expect(1).toBe(1);\n});\n";
    const byId = project({
      testFiles: [PRICE],
      files: { [PRICE]: { source, tests } },
    });
    const listed = project({
      cases: { 'R:tax': { tests: [`${PRICE} > [R:tax]`] } },
      files: { [PRICE]: { source, tests } },
    });
    const idRun = gate(byId);
    const listedRun = gate(listed);
    expect(idRun.lines).toEqual(listedRun.lines);
    expect(idRun.status).toBe(listedRun.status);
    expect(idRun.status).toBe(1);
  });
});

describe('checked from another folder', () => {
  it('[X:elsewhere] the passing project prints the covered line and exits 0', () => {
    const repo = passingProject();
    const result = runCli(['gate', '--root', repo.dir], { cwd: tmpdir() });
    expect(result.lines).toEqual(['prices: 6 cases covered, 0 waived']);
    expect(result.status).toBe(0);
  });
});

describe('what a person gets wrong when a test carries an id', () => {
  it('[R:id-in-title] a tag that only starts the same is not the case: [R:tax-free] proves nothing', () => {
    const repo = project({
      testFiles: ['test/price.test.js'],
      files: {
        'test/price.test.js': {
          source: sourceOf([tagged('R:tax-free', 'adds 10%')]),
          tests: receiptOf(tagged('R:tax-free', 'adds 10%')),
        },
      },
    });
    expect(gate(repo)).toEqual({
      status: 1,
      lines: ['UNCOVERED prices R:tax: no test in testFiles carries the id'],
    });
  });

  it('[R:id-in-title] a tag in the middle of a title proves nothing', () => {
    const repo = project({
      testFiles: ['test/price.test.js'],
      files: {
        'test/price.test.js': {
          source: sourceOf(['adds 10% [R:tax]']),
          tests: receiptOf('adds 10% [R:tax]'),
        },
      },
    });
    expect(gate(repo)).toEqual({
      status: 1,
      lines: ['UNCOVERED prices R:tax: no test in testFiles carries the id'],
    });
  });

  it('[R:id-in-title] a failing test beside a passing one with the same id fails the case', () => {
    const repo = project({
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
    expect(gate(repo)).toEqual({
      status: 1,
      lines: [
        'FAILED TEST prices R:tax test/price.test.js > [R:tax] rounds down',
      ],
    });
  });

  it('[R:listed-wins] a waived case with a tagged test stays waived, and the tag covers nothing', () => {
    const titles = AXES.map((id) => tagged(`X:${id}`, 'is safe'));
    titles.push(tagged('R:tax', 'adds 10%'));
    const repo = project({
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
    expect(gate(repo)).toEqual({
      status: 0,
      lines: ['prices: 5 cases covered, 1 waived'],
    });
  });
});
