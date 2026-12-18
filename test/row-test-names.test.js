const { spawnSync } = require('child_process');
const { cpSync, mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const {
  ADAPTER,
  REPO,
  git,
  gitRepo,
  runCli,
  write,
} = require('./support/repo');

jest.setTimeout(180000);

const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const CASE = 'tax is dropped';
const TITLE = 'tax is added to a price';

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

const breakFor = (amount) =>
  `if (amount === ${amount}) return amount;\n  return amount * 1.1;`;

const priceSpec = (
  rows = "[['ten', 10], ['twenty', 20]]",
) => `const { withTax } = require('./src/price');
describe.each(${rows})('a price of %s', (_, amount) => {
  test('${TITLE}', () => {
    expect(withTax(amount)).toBeCloseTo(amount * 1.1);
  });
});
`;

const mapSpec = `const { withTax, isFree } = require('./src/price');
describe.each([['ten', 10], ['twenty', 20]])('a price of %s', (_, amount) => {
  test('${TITLE}', () => {
    expect(withTax(amount)).toBeCloseTo(amount * 1.1);
  });
});
test('a zero price is free', () => {
  expect(isFree(0)).toBe(true);
});
`;

const plainSpec = `const { withTax, isFree } = require('./src/price');
describe('a price', () => {
  test('${TITLE}', () => {
    expect(withTax(100)).toBeCloseTo(110);
  });
  test('a zero price is free', () => {
    expect(isFree(0)).toBe(true);
  });
});
`;

const besideSpec = `${priceSpec()}test('${TITLE}', () => {
  expect(withTax(100)).toBeCloseTo(110);
});
`;

const separatorSpec = `const { withTax } = require('./src/price');
test('tax > total is added', () => {
  expect(withTax(100)).toBeCloseTo(110);
});
`;

const skippedSpec = `const { withTax } = require('./src/price');
test.skip('${TITLE}', () => {
  expect(withTax(100)).toBeCloseTo(110);
});
`;

const rowCase = (testName, extra = {}) => ({
  name: CASE,
  file: 'src/price.js',
  find: 'return amount * 1.1;',
  replace: breakFor(20),
  test: 'price.spec.js',
  testName,
  why: 'a price without tax undercharges',
  ...extra,
});

const requirement = (
  positive,
  edge = 'price.spec.js > a zero price is free',
) => ({
  id: 'P-1',
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'The person sees a price without tax',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a lower price',
  devops: 'none',
  tests: { positive: [positive], edge: [edge] },
});

const freshProject = () => {
  const dir = mkdtempSync(join(tmpdir(), 'row-names-'));
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (path) => !path.endsWith('sabotage'),
  });
  return { dir, work: mkdtempSync(join(tmpdir(), 'row-names-work-')) };
};

const cleanup = (dir, work) => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
};

const map = (dir, requirements, cases) =>
  write(
    dir,
    'sabotage/prices.json',
    JSON.stringify({ feature: 'prices', requirements, cases }),
  );

const runSabotage = (dir, work, { check = false, cwd } = {}) =>
  runCli(
    ['sabotage', '--root', dir, '--work', work, ...(check ? ['--check'] : [])],
    { cwd, env: cleanEnv() },
  );

describe('a sabotage case can name one row of a describe.each table', () => {
  it('[R:row-name] the case naming the twenty row is caught when only that row breaks', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of twenty > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:row-name] the case naming the ten row survives when only the twenty row breaks', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of ten > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [`SURVIVED: ${CASE}`, '0 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:one-test] the case naming a bare title that two rows share is refused as ambiguous', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [rowCase(TITLE)]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [`INVALID: ${CASE} (AMBIGUOUS TEST)`, '0 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:one-test] two rows that print the same name are refused as ambiguous under a row name', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec("[['ten', 10], ['ten', 20]]"));
      map(dir, undefined, [
        rowCase('a price of ten > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [`INVALID: ${CASE} (AMBIGUOUS TEST)`, '0 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:row-name] a plain test whose title holds the name separator is caught when named as written', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', separatorSpec);
      map(dir, undefined, [
        rowCase('tax > total is added', { replace: 'return amount;' }),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:row-name] a case naming a skipped test says it did not run', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', skippedSpec);
      map(dir, undefined, [rowCase(TITLE)]);
      const run = runSabotage(dir, work);
      expect(run.lines.filter((line) => line.startsWith('SURVIVED'))).toEqual(
        [],
      );
      expect(run).toEqual({
        status: 1,
        lines: [
          `INVALID: ${CASE} (the named test did not run)`,
          '0 of 1 caught',
        ],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:one-test] a bare title picks the plain test beside a table that shares it', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', besideSpec);
      map(dir, undefined, [rowCase(TITLE)]);
      const run = runSabotage(dir, work);
      expect(
        run.lines.filter((line) => line.includes('AMBIGUOUS TEST')),
      ).toEqual([]);
      expect(run).toEqual({
        status: 1,
        lines: [
          `INVALID: ${CASE} (a different test failed: ${TITLE})`,
          '0 of 1 caught',
        ],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:one-test] the case naming a row the table does not hold says no test is named it', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of thirty > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [
          `INVALID: ${CASE} (no test is named a price of thirty > tax is added to a price)`,
          '0 of 1 caught',
        ],
      });
    } finally {
      cleanup(dir, work);
    }
  });
});

describe('a sabotage map can name a row of a describe.each table', () => {
  it('[R:map-row] a map naming a row of a table is accepted', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', mapSpec);
      map(
        dir,
        [
          requirement(
            'price.spec.js > a price of ten > tax is added to a price',
          ),
        ],
        [
          rowCase('a price of ten > tax is added to a price', {
            requirement: 'P-1',
          }),
        ],
      );
      expect(runSabotage(dir, work, { check: true, cwd: dir })).toEqual({
        status: 0,
        lines: ['checked 1 case in 1 feature'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:map-row] a map naming a row of a title the file does not hold prints its test not found line', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', mapSpec);
      map(
        dir,
        [
          requirement(
            'price.spec.js > a price of ten > tax is dropped',
            'price.spec.js > a price of ten > tax is added to a price',
          ),
        ],
        [
          rowCase('a price of ten > tax is added to a price', {
            requirement: 'P-1',
          }),
        ],
      );
      expect(runSabotage(dir, work, { check: true, cwd: dir })).toEqual({
        status: 1,
        lines: [
          'MAP: prices P-1 positive: test not found: price.spec.js > a price of ten > tax is dropped',
        ],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[R:map-row] a map naming a bare title in a plain describe block is still accepted', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', plainSpec);
      map(
        dir,
        [requirement(`price.spec.js > ${TITLE}`)],
        [rowCase(TITLE, { requirement: 'P-1' })],
      );
      expect(runSabotage(dir, work, { check: true, cwd: dir })).toEqual({
        status: 0,
        lines: ['checked 1 case in 1 feature'],
      });
    } finally {
      cleanup(dir, work);
    }
  });
});

const gateProject = () => {
  const dir = gitRepo('row-names-gate-');
  const work = mkdtempSync(join(tmpdir(), 'row-names-gate-work-'));
  cpSync(join(FIXTURE, 'src'), join(dir, 'src'), { recursive: true });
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
  return {
    dir,
    sabotage: () =>
      runCli(['sabotage', '--work', work], { cwd: dir, env: cleanEnv() }),
    gate: () => runCli(['gate', '--merge'], { cwd: dir, env: cleanEnv() }),
    jest: () =>
      spawnSync(
        process.execPath,
        [require.resolve('jest/bin/jest'), '--config', 'jest.config.json'],
        { cwd: dir, encoding: 'utf8', timeout: 120000, env: cleanEnv() },
      ),
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    },
  };
};

const gateFixture = (
  project,
  ref,
  {
    spec = priceSpec(),
    caseTestName = 'a price of twenty > tax is added to a price',
    replace = breakFor(20),
  } = {},
) => {
  write(project.dir, 'price.spec.js', spec);
  write(
    project.dir,
    'spec/features/prices.json',
    JSON.stringify({
      feature: 'prices',
      tier: 'T1',
      status: 'done',
      rules: [
        { id: 'row-name', ears: 'THE sabotage command SHALL judge a row name' },
      ],
      cases: {
        'R:row-name': {
          sees: 'the twenty row fails under the break',
          tests: [ref],
        },
      },
    }),
  );
  map(project.dir, undefined, [rowCase(caseTestName, { replace })]);
  write(
    project.dir,
    'attest.json',
    JSON.stringify({ requireSabotage: ['prices'] }),
  );
  git(project.dir, 'add', '-A');
};

describe('gate --merge counts a caught row case only for a spec case listing that row', () => {
  it('[R:gate-row] a caught case naming the twenty row covers a spec case that lists the twenty row', () => {
    const project = gateProject();
    try {
      gateFixture(
        project,
        'price.spec.js > a price of twenty > tax is added to a price',
      );
      project.jest();
      expect(project.sabotage()).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
      expect(project.gate()).toEqual({
        status: 0,
        lines: ['prices: 1 cases covered, 0 waived'],
      });
    } finally {
      project.cleanup();
    }
  });

  it('[R:gate-row] a caught case naming the twenty row does not cover a spec case that lists only the ten row', () => {
    const project = gateProject();
    try {
      gateFixture(
        project,
        'price.spec.js > a price of ten > tax is added to a price',
      );
      project.jest();
      expect(project.sabotage()).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
      expect(project.gate()).toEqual({
        status: 1,
        lines: [
          'NOT SABOTAGED prices R:row-name: no sabotage case caught on the current code and test names one of its tests; run attest sabotage',
        ],
      });
    } finally {
      project.cleanup();
    }
  });

  it('[R:gate-row] a bare title that picked the plain test beside a table proves no row', () => {
    const project = gateProject();
    try {
      gateFixture(
        project,
        'price.spec.js > a price of ten > tax is added to a price',
        { spec: besideSpec, caseTestName: TITLE, replace: breakFor(100) },
      );
      project.jest();
      expect(project.sabotage()).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
      expect(project.gate()).toEqual({
        status: 1,
        lines: [
          'NOT SABOTAGED prices R:row-name: no sabotage case caught on the current code and test names one of its tests; run attest sabotage',
        ],
      });
    } finally {
      project.cleanup();
    }
  });
});

describe('a row name that outlived the table it named', () => {
  it('[X:stale-proof] the case naming a row that was renamed says no test is named it', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of twenty > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work).status).toBe(0);
      write(
        dir,
        'price.spec.js',
        priceSpec("[['ten', 10], ['twenty five', 25]]"),
      );
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [
          `INVALID: ${CASE} (no test is named a price of twenty > tax is added to a price)`,
          '0 of 1 caught',
        ],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[X:stale-proof] the caught case prints the same lines twice and leaves the source unchanged', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of twenty > tax is added to a price'),
      ]);
      const pricePath = join(dir, 'src', 'price.js');
      const before = readFileSync(pricePath, 'utf8');
      const first = runSabotage(dir, work);
      const second = runSabotage(dir, work);
      expect([first, second, readFileSync(pricePath, 'utf8')]).toEqual([
        { status: 0, lines: ['1 of 1 caught'] },
        { status: 0, lines: ['1 of 1 caught'] },
        before,
      ]);
    } finally {
      cleanup(dir, work);
    }
  });
});

describe('a row name is plain text, taken from the row that ran', () => {
  it('[X:hostile-input] a row name with regex characters is matched as plain text', () => {
    const { dir, work } = freshProject();
    try {
      write(
        dir,
        'price.spec.js',
        priceSpec("[['(10%)?', 10], ['twenty', 20]]"),
      );
      map(dir, undefined, [
        rowCase('a price of (10%)? > tax is added to a price', {
          replace: breakFor(10),
        }),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[X:hostile-input] a row name the pattern cannot tell from another says a different test failed', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec("[['ten', 10], ['Ten', 20]]"));
      map(dir, undefined, [
        rowCase('a price of ten > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [
          `INVALID: ${CASE} (a different test failed: ${TITLE})`,
          '0 of 1 caught',
        ],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[X:partial-run] only the named row decides when the other row fails under the break', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of twenty > tax is added to a price', {
          replace: breakFor(10),
        }),
      ]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [`SURVIVED: ${CASE}`, '0 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[X:faked-proof] a bare title hiding two failing rows is never a caught case', () => {
    const { dir, work } = freshProject();
    try {
      write(dir, 'price.spec.js', priceSpec("[['ten', 10], ['ten', 20]]"));
      map(dir, undefined, [rowCase(TITLE, { replace: 'return amount;' })]);
      expect(runSabotage(dir, work)).toEqual({
        status: 1,
        lines: [`INVALID: ${CASE} (AMBIGUOUS TEST)`, '0 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
    }
  });

  it('[X:elsewhere] the case naming the twenty row is caught when run from another folder with --root', () => {
    const { dir, work } = freshProject();
    const elsewhere = mkdtempSync(join(tmpdir(), 'row-names-elsewhere-'));
    try {
      write(dir, 'price.spec.js', priceSpec());
      map(dir, undefined, [
        rowCase('a price of twenty > tax is added to a price'),
      ]);
      expect(runSabotage(dir, work, { cwd: elsewhere })).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
    } finally {
      cleanup(dir, work);
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
