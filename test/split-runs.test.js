const { spawnSync } = require('child_process');
const { createHmac } = require('crypto');
const {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { stampOf } = require('../core/receipts.cjs');
const {
  ADAPTER,
  CLI,
  REPO,
  USAGE,
  git,
  gitRepo,
  runCli,
  sha1,
  treeOf,
  write,
} = require('./support/repo');

jest.setTimeout(120000);

const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const PRICE_TEST = readFileSync(join(FIXTURE, 'price.spec.js'), 'utf8');
const KEY = 'a-secret-only-ci-holds';
const OTHER_KEY = 'the-key-another-machine-holds';
const TEST = 'price.spec.js > tax is added to a price';
const ZERO = 'price.spec.js > a zero price is free';
const PAID = 'discount.spec.js > paid orders are never free';
const NOT_SABOTAGED =
  'NOT SABOTAGED prices R:tax: no sabotage case caught on the current code and test names one of its tests; run attest sabotage';
const LEFT_OUT =
  'NOT SABOTAGED prices R:never-free: no sabotage case caught on the current code and test names one of its tests; run attest sabotage';
const SENTINEL = '{"files":{}}';

const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const name of ['RECEIPTS_ROOT', 'ATTEST_ROOT'])
    if (!(name in extra)) delete env[name];
  for (const name of ['ATTEST_RECEIPT_KEY', 'ATTEST_RECEIPT_KEY_FILE'])
    if (!(name in extra)) delete env[name];
  return env;
};

const hmac = (key, body) =>
  createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');

const clean = (path) => {
  if (path) rmSync(path, { recursive: true, force: true });
};

const jestRun = (root, env = cleanEnv()) =>
  spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      JSON.stringify({
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: [join(ADAPTER, 'reporter.cjs')],
        modulePaths: [join(REPO, 'node_modules')],
      }),
    ],
    { cwd: root, encoding: 'utf8', timeout: 120000, env },
  );

const sabotageRun = (root, work, env, ...args) => {
  const out = spawnSync(
    'node',
    [CLI, 'sabotage', '--root', root, '--work', work, ...args],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 110000,
      env: env ?? cleanEnv(),
    },
  );
  return {
    status: out.status,
    lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
  };
};

const DISCOUNT = `const { isFree } = require('./src/price');
test('paid orders are never free', () => {
  expect(isFree(10)).toBe(false);
});
`;

const broken = (name, extra = {}) => ({
  name,
  requirement: 'P-1',
  file: 'src/price.js',
  find: 'return amount * 1.1;',
  replace: 'return amount;',
  test: 'price.spec.js',
  testName: 'tax is added to a price',
  why: 'a price without tax undercharges',
  ...extra,
});
const TAX = broken('tax is dropped');
const TAX_DOUBLED = broken('tax is doubled', { replace: 'return amount * 2;' });
const FREE_FLIPS = broken('free flips', {
  find: 'return amount === 0;',
  replace: 'return amount !== 0;',
  testName: 'a zero price is free',
  requirement: 'P-2',
});
const EVERY_FREE = broken('every order is free', {
  find: 'return amount === 0;',
  replace: 'return true;',
  test: 'discount.spec.js',
  testName: 'paid orders are never free',
  requirement: 'P-3',
});

const need = (id, positive, edge) => ({
  id,
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'the person sees a price without tax',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a lower price',
  devops: 'none',
  tests: { positive: [positive], edge: [edge] },
});
const TAX_REQ = need('P-1', TEST, ZERO);
const REQS = [TAX_REQ, need('P-2', ZERO, TEST), need('P-3', PAID, ZERO)];

const tuples = (cases) =>
  cases.map((c) => [c.name, c.test, c.testName, c.verdict]).sort();

const smallProject = () => {
  const dir = mkdtempSync(join(tmpdir(), 'attest-split-'));
  cpSync(join(FIXTURE, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(FIXTURE, 'price.spec.js'), join(dir, 'price.spec.js'));
  cpSync(join(FIXTURE, 'jest.config.json'), join(dir, 'jest.config.json'));
  write(dir, 'discount.spec.js', DISCOUNT);
  write(dir, '.gitignore', '.receipts\n');
  return dir;
};

const commitAll = (root) => {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
};

const writeMap = (root, cases, requirements = REQS) =>
  write(
    root,
    'sabotage/prices.json',
    JSON.stringify({ feature: 'prices', requirements, cases }),
  );

const SINGLE_SPEC = {
  feature: 'prices',
  tier: 'T1',
  status: 'done',
  rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
  cases: { 'R:tax': { sees: 'tax added', tests: [TEST] } },
};
const THREE_SPEC = {
  feature: 'prices',
  tier: 'T1',
  status: 'done',
  rules: [
    { id: 'tax', ears: 'THE app SHALL add tax' },
    { id: 'free', ears: 'THE app SHALL keep free orders free' },
    { id: 'never-free', ears: 'THE app SHALL bill paid orders' },
  ],
  cases: {
    'R:tax': { sees: 'tax added', tests: [TEST] },
    'R:free': { sees: 'free orders stay free', tests: [ZERO] },
    'R:never-free': { sees: 'paid orders are billed', tests: [PAID] },
  },
};

const attestProject = (root, spec) => {
  cpSync(join(FIXTURE, 'src'), join(root, 'src'), { recursive: true });
  cpSync(join(FIXTURE, 'price.spec.js'), join(root, 'price.spec.js'));
  write(
    root,
    'jest.config.json',
    JSON.stringify({
      transform: {},
      setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
      reporters: [join(ADAPTER, 'reporter.cjs')],
      modulePaths: [join(REPO, 'node_modules')],
    }),
  );
  write(root, '.gitignore', '.receipts\n');
  write(root, 'attest.json', JSON.stringify({ requireSabotage: ['prices'] }));
  write(root, 'spec/hostile-axes.json', '[]');
  write(root, 'spec/features/prices.json', JSON.stringify(spec));
  git(root, 'add', '-A');
};

const runGate = (root, env, ...args) =>
  runCli(['gate', ...args], { cwd: root, env: env ?? cleanEnv() });

describe('attest join <folder>...', () => {
  let dir;
  let work;
  const receiptsFile = () => join(dir, '.receipts', 'receipts.json');
  const verdictsFile = () => join(dir, '.receipts', 'sabotage.json');
  const outReceipts = () => JSON.parse(readFileSync(receiptsFile(), 'utf8'));
  const outVerdicts = () => JSON.parse(readFileSync(verdictsFile(), 'utf8'));
  const joinRun = (...folders) =>
    runCli(['join', ...folders], { cwd: dir, env: cleanEnv() });
  const keyedJoin = (...folders) =>
    runCli(['join', ...folders], {
      cwd: dir,
      env: cleanEnv({ ATTEST_RECEIPT_KEY: KEY }),
    });
  const writeFolders = (folders) => {
    for (const [name, files] of Object.entries(folders))
      for (const [file, body] of Object.entries(files))
        write(dir, `${name}/${file}`, body);
    return folders;
  };
  const seedReceipts = () => {
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(receiptsFile(), SENTINEL);
  };
  const nothingChanged = () => {
    expect(readFileSync(receiptsFile(), 'utf8')).toBe(SENTINEL);
    expect(existsSync(verdictsFile())).toBe(false);
  };

  beforeEach(() => {
    dir = gitRepo('attest-join-');
  });
  afterEach(() => {
    clean(dir);
    clean(work);
  });

  const TREE = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const ran = (title) => ({
    title,
    ancestors: [],
    status: 'passed',
    failing: false,
    assertions: 1,
    layers: [],
  });
  const skipped = (title) => ({
    title,
    ancestors: [],
    status: 'skipped',
    failing: false,
    assertions: 0,
    layers: [],
  });
  const fileEntry = (sha1sum, tests) => ({
    sha1: sha1sum,
    tree: TREE,
    machine: { os: 'linux', node: '22.4.0' },
    tests,
  });
  const ONE_FILES = {
    'test/a.test.js': fileEntry('4f5e6d7c8b9a0192837465fecdab9876543210fe', [
      ran('loads the prices'),
      ran('shows the tax'),
    ]),
  };
  const TWO_FILES = {
    'test/b.test.js': fileEntry('777f5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a', [
      ran('signs in'),
    ]),
  };
  const verdict = (name, extra = {}) => ({
    feature: 'prices',
    name,
    requirement: 'P-1',
    file: 'src/price.js',
    find: 'return amount * 1.1;',
    replace: 'return amount;',
    test: 'price.spec.js',
    testName: 'tax is added to a price',
    why: 'a price without tax undercharges',
    verdict: 'caught',
    inputs: '3da1b2c3d4e5f60718293a4b5c6d7e8f9012feed',
    tree: TREE,
    attest: 'attest 0.6.0',
    ...extra,
  });
  const VERDICT_A = verdict('tax is dropped');
  const VERDICT_B = verdict('tax is doubled', {
    replace: 'return amount * 2;',
  });
  const UNSIGNED =
    'UNSIGNED RECEIPTS <folder>/<file>: not signed with the receipt key, so a test run did not write it';
  const unsignedFor = (folder, file) =>
    UNSIGNED.replace('<folder>/<file>', `${folder}/${file}`);

  it('join puts the receipts and verdicts of two folders together exactly as each machine recorded them', () => {
    writeFolders({
      one: {
        'receipts.json': JSON.stringify({ files: ONE_FILES }),
        'sabotage.json': JSON.stringify({ cases: [VERDICT_A] }),
      },
      two: {
        'receipts.json': JSON.stringify({ files: TWO_FILES }),
        'sabotage.json': JSON.stringify({ cases: [VERDICT_B] }),
      },
    });
    expect(joinRun('one', 'two')).toEqual({
      status: 0,
      lines: ['joined 3 tests from 2 files and 2 sabotage verdicts'],
    });
    expect(outReceipts()).toEqual({ files: { ...ONE_FILES, ...TWO_FILES } });
    expect(outVerdicts()).toEqual({ cases: [VERDICT_A, VERDICT_B] });
  });

  it('join with the receipt key signs what it writes and the signed merge gate accepts it', () => {
    attestProject(dir, SINGLE_SPEC);
    writeMap(dir, [TAX], [TAX_REQ]);
    work = mkdtempSync(join(tmpdir(), 'attest-split-work-'));
    expect(jestRun(dir, cleanEnv({ ATTEST_RECEIPT_KEY: KEY })).status).toBe(0);
    expect(
      sabotageRun(dir, work, cleanEnv({ ATTEST_RECEIPT_KEY: KEY })).lines,
    ).toEqual(['1 of 1 caught']);
    mkdirSync(join(dir, 'one'));
    cpSync(receiptsFile(), join(dir, 'one', 'receipts.json'));
    cpSync(verdictsFile(), join(dir, 'one', 'sabotage.json'));
    const sentFiles = JSON.parse(
      readFileSync(join(dir, 'one', 'receipts.json'), 'utf8'),
    ).files;
    const sentCases = JSON.parse(
      readFileSync(join(dir, 'one', 'sabotage.json'), 'utf8'),
    ).cases;
    expect(keyedJoin('one')).toEqual({
      status: 0,
      lines: ['joined 2 tests from 1 files and 1 sabotage verdicts'],
    });
    expect(outReceipts()).toEqual({
      files: sentFiles,
      sig: hmac(KEY, sentFiles),
    });
    expect(outVerdicts()).toEqual({
      cases: sentCases,
      sig: hmac(KEY, sentCases),
    });
    expect(
      runGate(dir, cleanEnv({ ATTEST_RECEIPT_KEY: KEY }), '--merge'),
    ).toEqual({ status: 0, lines: ['prices: 1 cases covered, 0 waived'] });
  });

  it('join given only receipts leaves the earlier sabotage verdicts alone', () => {
    const earlier = JSON.stringify({ cases: [VERDICT_A] });
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(verdictsFile(), earlier);
    writeFolders({
      one: { 'receipts.json': JSON.stringify({ files: ONE_FILES }) },
      two: { 'receipts.json': JSON.stringify({ files: TWO_FILES }) },
    });
    expect(joinRun('one', 'two')).toEqual({
      status: 0,
      lines: ['joined 3 tests from 2 files and 0 sabotage verdicts'],
    });
    expect(outReceipts()).toEqual({ files: { ...ONE_FILES, ...TWO_FILES } });
    expect(readFileSync(verdictsFile(), 'utf8')).toBe(earlier);
  });

  it('the attest version of each machine travels inside its receipts, and another version is NOT RUN', () => {
    attestProject(dir, SINGLE_SPEC);
    expect(jestRun(dir).status).toBe(0);
    const writersFile = join(dir, '.receipts', 'attest-versions.json');
    expect(existsSync(writersFile)).toBe(false);
    const recorded = JSON.parse(readFileSync(receiptsFile(), 'utf8')).files;
    expect(recorded['price.spec.js'].attest).toBe(
      require('../package.json').version,
    );
    for (const folder of ['same', 'other', 'pinned']) {
      mkdirSync(join(dir, folder));
      cpSync(receiptsFile(), join(dir, folder, 'receipts.json'));
    }
    const otherFile = join(dir, 'other', 'receipts.json');
    const other = JSON.parse(readFileSync(otherFile, 'utf8'));
    other.files['price.spec.js'].attest = '0.5.0';
    writeFileSync(otherFile, JSON.stringify(other));
    const joined = {
      status: 0,
      lines: ['joined 2 tests from 1 files and 0 sabotage verdicts'],
    };
    const covered = {
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    };
    expect(joinRun('same')).toEqual(joined);
    expect(runGate(dir)).toEqual(covered);
    expect(joinRun('other')).toEqual(joined);
    expect(runGate(dir)).toEqual({
      status: 1,
      lines: [
        'NOT RUN prices R:tax price.spec.js > tax is added to a price: run npm test',
      ],
    });
    write(
      dir,
      'attest.json',
      JSON.stringify({
        requireSabotage: ['prices'],
        pin: {
          tag: `v${require('../package.json').version}`,
          commit: 'a'.repeat(40),
        },
      }),
    );
    git(dir, 'add', 'attest.json');
    expect(jestRun(dir).status).toBe(0);
    expect(
      JSON.parse(readFileSync(receiptsFile(), 'utf8')).files['price.spec.js']
        .attest,
    ).toBe(`${require('../package.json').version} ${'a'.repeat(40)}`);
    cpSync(receiptsFile(), join(dir, 'pinned', 'receipts.json'));
    expect(joinRun('pinned')).toEqual(joined);
    expect(runGate(dir)).toEqual(covered);
  });

  it('a folder in the 0.6.0 layout joins without INVALID and its tests are NOT RUN', () => {
    attestProject(dir, SINGLE_SPEC);
    expect(jestRun(dir).status).toBe(0);
    const legacy = JSON.parse(readFileSync(receiptsFile(), 'utf8'));
    for (const entry of Object.values(legacy.files)) delete entry.attest;
    writeFolders({
      legacy: {
        'receipts.json': JSON.stringify(legacy),
        'attest-versions.json': JSON.stringify({
          'price.spec.js': stampOf(dir),
        }),
      },
    });
    const out = joinRun('legacy');
    expect({
      status: out.status,
      lines: out.lines,
      invalid: out.lines.filter((l) => l.startsWith('INVALID')),
    }).toEqual({
      status: 0,
      lines: ['joined 2 tests from 1 files and 0 sabotage verdicts'],
      invalid: [],
    });
    expect(existsSync(join(dir, '.receipts', 'attest-versions.json'))).toBe(
      false,
    );
    expect(runGate(dir)).toEqual({
      status: 1,
      lines: [
        'NOT RUN prices R:tax price.spec.js > tax is added to a price: run npm test',
      ],
    });
  });

  it('join refuses a folder with neither file and a malformed file, and changes nothing', () => {
    seedReceipts();
    mkdirSync(join(dir, 'empty'));
    writeFolders({
      broken: { 'receipts.json': '{' },
      shaped: { 'sabotage.json': '{}' },
    });
    expect(joinRun('empty', 'broken', 'shaped')).toEqual({
      status: 1,
      lines: [
        'INVALID empty: holds no receipts.json and no sabotage.json',
        'INVALID broken/receipts.json: malformed',
        'INVALID shaped/sabotage.json: malformed',
      ],
    });
    nothingChanged();
  });

  it('join with the receipt key refuses an unsigned and an edited file, and changes nothing', () => {
    seedReceipts();
    const files = {
      'test/a.test.js': fileEntry('4f5e6d7c8b9a0192837465fecdab9876543210fe', [
        ran('loads the prices'),
      ]),
    };
    const edited = {
      files: {
        ...files,
        'test/a.test.js': fileEntry(
          '4f5e6d7c8b9a0192837465fecdab9876543210fe',
          [ran('loads the prices'), ran('shows the tax')],
        ),
      },
      sig: hmac(KEY, files),
    };
    writeFolders({
      unsigned: { 'receipts.json': JSON.stringify({ files }) },
      edited: { 'receipts.json': JSON.stringify(edited) },
    });
    expect(keyedJoin('unsigned', 'edited')).toEqual({
      status: 1,
      lines: [
        unsignedFor('unsigned', 'receipts.json'),
        unsignedFor('edited', 'receipts.json'),
      ],
    });
    nothingChanged();
  });

  it('join with the receipt key refuses unsigned verdicts beside signed receipts', () => {
    seedReceipts();
    writeFolders({
      mixed: {
        'receipts.json': JSON.stringify({
          files: ONE_FILES,
          sig: hmac(KEY, ONE_FILES),
        }),
        'sabotage.json': JSON.stringify({ cases: [VERDICT_A] }),
      },
    });
    expect(keyedJoin('mixed')).toEqual({
      status: 1,
      lines: [unsignedFor('mixed', 'sabotage.json')],
    });
    nothingChanged();
  });

  it('join refuses a test file or a case that two folders hold, and changes nothing', () => {
    seedReceipts();
    writeFolders({
      first: {
        'receipts.json': JSON.stringify({ files: ONE_FILES }),
        'sabotage.json': JSON.stringify({ cases: [VERDICT_A] }),
      },
      second: {
        'receipts.json': JSON.stringify({
          files: { ...TWO_FILES, ...ONE_FILES },
        }),
        'sabotage.json': JSON.stringify({ cases: [VERDICT_A] }),
      },
    });
    expect(joinRun('first', 'second')).toEqual({
      status: 1,
      lines: [
        'INVALID second/receipts.json: test/a.test.js is also in first',
        'INVALID second/sabotage.json: prices > tax is dropped is also in first',
      ],
    });
    nothingChanged();
  });

  it('join prints every problem of one call', () => {
    seedReceipts();
    writeFolders({
      one: {
        'receipts.json': JSON.stringify({ files: ONE_FILES }),
        'sabotage.json': JSON.stringify({ cases: [VERDICT_A] }),
      },
      junk: { 'receipts.json': 'oops' },
      again: { 'receipts.json': JSON.stringify({ files: ONE_FILES }) },
    });
    mkdirSync(join(dir, 'nothing'));
    expect(joinRun('nothing', 'junk', 'again', 'one')).toEqual({
      status: 1,
      lines: [
        'INVALID nothing: holds no receipts.json and no sabotage.json',
        'INVALID junk/receipts.json: malformed',
        'INVALID one/receipts.json: test/a.test.js is also in again',
      ],
    });
    nothingChanged();
  });

  it('a receipt that was out of date before the join is still NOT RUN after it', () => {
    attestProject(dir, SINGLE_SPEC);
    git(dir, 'add', '-A');
    const stale = {
      sha1: sha1(readFileSync(join(dir, 'price.spec.js'))),
      tree: treeOf(dir),
    };
    const entry = {
      ...fileEntry(stale.sha1, [ran('tax is added to a price')]),
      machine: { os: process.platform, node: process.versions.node },
    };
    writeFolders({
      one: {
        'receipts.json': JSON.stringify({ files: { 'price.spec.js': entry } }),
      },
    });
    write(dir, 'price.spec.js', `${PRICE_TEST}\n`);
    git(dir, 'add', '-A');
    expect(joinRun('one')).toEqual({
      status: 0,
      lines: ['joined 1 tests from 1 files and 0 sabotage verdicts'],
    });
    expect(outReceipts()).toEqual({ files: { 'price.spec.js': entry } });
    expect(runGate(dir)).toEqual({
      status: 1,
      lines: [
        'NOT RUN prices R:tax price.spec.js > tax is added to a price: run npm test',
      ],
    });
  });

  it('a verdict whose code changed before the join is still NOT SABOTAGED after it', () => {
    attestProject(dir, SINGLE_SPEC);
    writeMap(dir, [TAX], [TAX_REQ]);
    work = mkdtempSync(join(tmpdir(), 'attest-split-work-'));
    expect(sabotageRun(dir, work).lines).toEqual(['1 of 1 caught']);
    const caught = readFileSync(verdictsFile(), 'utf8');
    mkdirSync(join(dir, 'one'));
    cpSync(verdictsFile(), join(dir, 'one', 'sabotage.json'));
    write(
      dir,
      'src/price.js',
      `${readFileSync(join(dir, 'src', 'price.js'), 'utf8')}\n`,
    );
    expect(jestRun(dir).status).toBe(0);
    expect(joinRun('one')).toEqual({
      status: 0,
      lines: ['joined 0 tests from 0 files and 1 sabotage verdicts'],
    });
    expect(outVerdicts()).toEqual({ cases: JSON.parse(caught).cases });
    expect(runGate(dir, undefined, '--merge')).toEqual({
      status: 1,
      lines: [NOT_SABOTAGED],
    });
  });

  it('join with no folder, a missing folder and wrong shapes prints one plain line each and exits 1', () => {
    expect(runCli(['join'], { cwd: dir, env: cleanEnv() })).toEqual({
      status: 1,
      lines: [USAGE],
    });
    expect(runCli(['join', 'missing'], { cwd: dir, env: cleanEnv() })).toEqual({
      status: 1,
      lines: ['INVALID missing: holds no receipts.json and no sabotage.json'],
    });
    expect(existsSync(join(dir, '.receipts'))).toBe(false);
    writeFolders({
      list: { 'receipts.json': JSON.stringify({ files: [] }) },
      notest: {
        'receipts.json': JSON.stringify({
          files: { 'a.test.js': { sha1: 'x', tree: 'y', machine: {} } },
        }),
      },
    });
    expect(joinRun('list', 'notest')).toEqual({
      status: 1,
      lines: [
        'INVALID list/receipts.json: malformed',
        'INVALID notest/receipts.json: malformed',
      ],
    });
    const entry = fileEntry('777f5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a', [
      ran('signs in'),
    ]);
    write(
      dir,
      'proto/receipts.json',
      `{"files":{"__proto__":${JSON.stringify(entry)}}}`,
    );
    expect(joinRun('proto')).toEqual({
      status: 0,
      lines: ['joined 1 tests from 1 files and 0 sabotage verdicts'],
    });
    const written = JSON.parse(readFileSync(receiptsFile(), 'utf8'));
    expect(Object.keys(written.files)).toEqual(['__proto__']);
    expect(
      Object.getOwnPropertyDescriptor(written.files, '__proto__').value,
    ).toEqual(entry);
  });

  it('a part that is left out of the join shows as NOT SABOTAGED in the merge gate', () => {
    attestProject(dir, THREE_SPEC);
    write(dir, 'discount.spec.js', DISCOUNT);
    writeMap(dir, [TAX, FREE_FLIPS, EVERY_FREE]);
    git(dir, 'add', '-A');
    work = mkdtempSync(join(tmpdir(), 'attest-split-work-'));
    expect(jestRun(dir).status).toBe(0);
    for (const [part, folder] of [
      ['1/3', 'one'],
      ['2/3', 'two'],
      ['3/3', 'three'],
    ]) {
      expect(sabotageRun(dir, work, undefined, '--shard', part)).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
      mkdirSync(join(dir, folder));
      cpSync(verdictsFile(), join(dir, folder, 'sabotage.json'));
    }
    expect(
      JSON.parse(
        readFileSync(join(dir, 'three', 'sabotage.json'), 'utf8'),
      ).cases.map((c) => c.name),
    ).toEqual(['every order is free']);
    expect(joinRun('one', 'two')).toEqual({
      status: 0,
      lines: ['joined 0 tests from 0 files and 2 sabotage verdicts'],
    });
    expect(
      outVerdicts()
        .cases.map((c) => c.name)
        .sort(),
    ).toEqual(['free flips', 'tax is dropped']);
    expect(runGate(dir, undefined, '--merge')).toEqual({
      status: 1,
      lines: [LEFT_OUT],
    });
  });

  it('join never signs receipts signed with another key or edited after they were signed', () => {
    seedReceipts();
    const skippedEntry = fileEntry('777f5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a', [
      skipped('asks to sign in'),
    ]);
    const promoted = {
      files: {
        'test/b.test.js': fileEntry(
          '777f5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a',
          [ran('asks to sign in')],
        ),
      },
      sig: hmac(KEY, { 'test/b.test.js': skippedEntry }),
    };
    writeFolders({
      other: {
        'receipts.json': JSON.stringify({
          files: ONE_FILES,
          sig: hmac(OTHER_KEY, ONE_FILES),
        }),
      },
      promoted: { 'receipts.json': JSON.stringify(promoted) },
    });
    expect(keyedJoin('other', 'promoted')).toEqual({
      status: 1,
      lines: [
        unsignedFor('other', 'receipts.json'),
        unsignedFor('promoted', 'receipts.json'),
      ],
    });
    nothingChanged();
  });

  it('join from a subfolder reads folders from there and writes at the top of the project', () => {
    mkdirSync(join(dir, 'reports'));
    for (const [name, files] of Object.entries({
      one: { 'receipts.json': JSON.stringify({ files: ONE_FILES }) },
      two: { 'receipts.json': JSON.stringify({ files: TWO_FILES }) },
    }))
      for (const [file, body] of Object.entries(files))
        write(dir, `reports/${name}/${file}`, body);
    expect(
      runCli(['join', 'one', 'two'], {
        cwd: join(dir, 'reports'),
        env: cleanEnv(),
      }),
    ).toEqual({
      status: 0,
      lines: ['joined 3 tests from 2 files and 0 sabotage verdicts'],
    });
    expect(JSON.parse(readFileSync(receiptsFile(), 'utf8'))).toEqual({
      files: { ...ONE_FILES, ...TWO_FILES },
    });
    expect(existsSync(join(dir, 'reports', '.receipts'))).toBe(false);
  });
});

describe('sabotage --shard <part>/<parts>', () => {
  let dir;
  let work;
  let keyFile;
  const resultsFile = () => join(dir, '.receipts', 'sabotage.json');
  const outCases = () => JSON.parse(readFileSync(resultsFile(), 'utf8')).cases;
  const names = (cases) => cases.map((c) => c.name).sort();
  const runShard = (...args) => sabotageRun(dir, work, undefined, ...args);
  const keyedRunShard = (...args) =>
    sabotageRun(
      dir,
      work,
      cleanEnv({ ATTEST_RECEIPT_KEY_FILE: keyFile }),
      ...args,
    );

  beforeEach(() => {
    dir = smallProject();
    work = mkdtempSync(join(tmpdir(), 'attest-split-work-'));
    git(dir, 'init', '-q');
  });
  afterEach(() => {
    clean(dir);
    clean(work);
    clean(keyFile);
  });

  it('two parts run every case once, with the cases of one test in the same part', () => {
    writeMap(dir, [TAX, TAX_DOUBLED, FREE_FLIPS, EVERY_FREE]);
    expect(runShard('--shard', '1/2')).toEqual({
      status: 0,
      lines: ['3 of 3 caught'],
    });
    const first = outCases();
    expect(names(first)).toEqual([
      'every order is free',
      'tax is doubled',
      'tax is dropped',
    ]);
    expect(tuples(first)).toEqual([
      [
        'every order is free',
        'discount.spec.js',
        'paid orders are never free',
        'caught',
      ],
      ['tax is doubled', 'price.spec.js', 'tax is added to a price', 'caught'],
      ['tax is dropped', 'price.spec.js', 'tax is added to a price', 'caught'],
    ]);
    expect(runShard('--shard', '2/2')).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    const second = outCases();
    expect(names(second)).toEqual(['free flips']);
    expect(tuples([...first, ...second])).toEqual([
      [
        'every order is free',
        'discount.spec.js',
        'paid orders are never free',
        'caught',
      ],
      ['free flips', 'price.spec.js', 'a zero price is free', 'caught'],
      ['tax is doubled', 'price.spec.js', 'tax is added to a price', 'caught'],
      ['tax is dropped', 'price.spec.js', 'tax is added to a price', 'caught'],
    ]);
  });

  it('a part with no case passes and writes an empty verdict file', () => {
    writeMap(dir, [TAX, TAX_DOUBLED, FREE_FLIPS, EVERY_FREE]);
    expect(runShard('--shard', '4/4')).toEqual({
      status: 0,
      lines: ['0 of 0 caught'],
    });
    expect(outCases()).toEqual([]);
  });

  it('--changed with --shard keeps only the earlier verdicts of its own part', () => {
    writeMap(dir, [TAX, TAX_DOUBLED, FREE_FLIPS, EVERY_FREE]);
    commitAll(dir);
    expect(runShard()).toEqual({ status: 0, lines: ['4 of 4 caught'] });
    const full = outCases();
    expect(names(full)).toEqual([
      'every order is free',
      'free flips',
      'tax is doubled',
      'tax is dropped',
    ]);
    expect(runShard('--changed', 'HEAD', '--shard', '1/2')).toEqual({
      status: 0,
      lines: ['nothing changed that a case covers'],
    });
    expect(JSON.parse(readFileSync(resultsFile(), 'utf8'))).toEqual({
      cases: [full[0], full[1], full[3]],
    });
  });

  it('--changed with --shard runs a changed case in exactly one part and the parts together hold every verdict once', () => {
    writeMap(dir, [TAX, TAX_DOUBLED, EVERY_FREE, FREE_FLIPS]);
    commitAll(dir);
    expect(runShard()).toEqual({ status: 0, lines: ['4 of 4 caught'] });
    const full = readFileSync(resultsFile(), 'utf8');
    const before = JSON.parse(full).cases;
    write(dir, 'discount.spec.js', `${DISCOUNT}// touched\n`);
    expect(runShard('--changed', 'HEAD', '--shard', '1/2')).toEqual({
      status: 0,
      lines: ['nothing changed that a case covers'],
    });
    const first = outCases();
    expect(first).toEqual([before[0], before[1], before[3]]);
    writeFileSync(resultsFile(), full);
    expect(runShard('--changed', 'HEAD', '--shard', '2/2')).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    const second = outCases();
    expect(names(second)).toEqual(['every order is free']);
    expect(second[0].inputs).not.toBe(before[2].inputs);
    expect(names([...first, ...second])).toEqual(names(before));
  });

  it('a --shard value that is not a part of a number of parts runs nothing and keeps the key file', () => {
    writeMap(dir, [TAX, TAX_DOUBLED, FREE_FLIPS, EVERY_FREE]);
    commitAll(dir);
    keyFile = `${dir}.receipt-key`;
    writeFileSync(keyFile, KEY);
    for (const value of [
      '0/2',
      '3/2',
      '1',
      '1/0',
      'a/b',
      '1.5/2',
      '-1/2',
      '1/2/3',
    ]) {
      expect(keyedRunShard('--shard', value)).toEqual({
        status: 1,
        lines: [
          `BAD SHARD ${value}: give a part and a number of parts, such as 1/4`,
        ],
      });
      expect(existsSync(resultsFile())).toBe(false);
      expect(readFileSync(keyFile, 'utf8')).toBe(KEY);
    }
  });

  it('--shard shares out only the cases of --feature, wherever it is written', () => {
    writeMap(dir, [TAX], [TAX_REQ]);
    write(
      dir,
      'sabotage/ship.json',
      JSON.stringify({
        feature: 'ship',
        requirements: [need('P-2', ZERO, TEST)],
        cases: [FREE_FLIPS],
      }),
    );
    commitAll(dir);
    expect(runShard('--shard', '1/2')).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    expect(names(outCases())).toEqual(['tax is dropped']);
    expect(runShard('--feature', 'ship', '--shard', '1/2')).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    expect(outCases().map((c) => c.name)).toEqual(['free flips']);
    const shared = JSON.parse(readFileSync(resultsFile(), 'utf8'));
    expect(runShard('--shard', '1/2', '--feature', 'ship')).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    expect(JSON.parse(readFileSync(resultsFile(), 'utf8'))).toEqual(shared);
  });
});
