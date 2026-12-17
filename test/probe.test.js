const { spawnSync } = require('child_process');
const {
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
const { join } = require('path');
const { ADAPTER, RECORDER, REPO, copyRuntime } = require('./support/repo');

const runJestFull = (config, { cwd, env }) => {
  const run = spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      JSON.stringify(config),
      '--runInBand',
    ],
    { cwd, encoding: 'utf8', timeout: 120000, env },
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

const runJest = (config, options) => runJestFull(config, options).output;

const receiptsIn = (root, output) => {
  const file = join(root, '.receipts', 'receipts.json');
  if (!existsSync(file))
    throw new Error(
      `jest left no receipts.json in ${root}. jest said:\n${output}`,
    );
  return JSON.parse(readFileSync(file, 'utf8')).files;
};

// ATTEST_EVENTS names the events folder of the run this suite belongs to; a child jest that
// inherited it would write into this suite's run instead of its own.
const withoutReceiptsRoot = () => {
  const env = { ...process.env };
  delete env.RECEIPTS_ROOT;
  delete env.ATTEST_ROOT;
  delete env.ATTEST_EVENTS;
  return env;
};

const PROBES = {
  'body.test.js': `const fc = require('fast-check');
test('empty', () => {});
test('one check', () => {
  expect(1).toBe(1);
});
describe('a', () => {
  test('b c', () => {
    expect(1).toBe(1);
  });
});
describe('a b', () => {
  test('c', () => {
    expect(1).toBe(1);
    expect(2).toBe(2);
  });
});
test.failing('red', () => {
  expect(1).toBe(2);
});
test('property', () => {
  fc.assert(fc.property(fc.integer(), (n) => n + 0 === n));
});
test('empty property', () => {
  fc.assert(fc.property(fc.integer(), () => {}));
});
test('property that checks', () => {
  fc.assert(
    fc.property(fc.integer(), (n) => {
      expect(n).toBe(n);
    }),
    { numRuns: 5 },
  );
});
test('no runs', () => {
  fc.assert(fc.property(fc.integer(), () => true), { numRuns: 0 });
  expect(1).toBe(1);
});
`,
  'beforeEach.test.js': `beforeEach(() => {
  expect(1).toBe(1);
});
test('plain', () => {});
`,
  'describeHooks.test.js': `describe('after', () => {
  afterEach(() => {
    expect(1).toBe(1);
  });
  test('t', () => {});
});
describe('before', () => {
  beforeEach(() => {
    expect(1).toBe(1);
  });
  test('t', () => {});
});
`,
  'late.test.js': `const fc = require('fast-check');
test('starts a property it never waits for', () => {
  fc.assert(
    fc.asyncProperty(fc.constant(1), async () => {
      await new Promise((r) => setTimeout(r, 20));
      return true;
    }),
    { numRuns: 1 },
  );
});
test('runs next', async () => {
  await new Promise((r) => setTimeout(r, 300));
  expect(1).toBe(1);
});
`,
  'moduleLoad.test.js': `const fc = require('fast-check');
fc.assert(fc.property(fc.integer(), () => true));
globalThis.${RECORDER}('push');
test('first', () => {
  expect(1).toBe(1);
});
`,
  'concurrent.test.js': `test.concurrent('records', async () => {
  await new Promise((r) => setTimeout(r, 50));
  globalThis.${RECORDER}('push');
  expect(1).toBe(1);
});
test.concurrent('records after the first ended', async () => {
  await new Promise((r) => setTimeout(r, 150));
  globalThis.${RECORDER}('screen');
  expect(1).toBe(1);
});
test('runs alone', () => {
  globalThis.${RECORDER}('screen');
  expect(1).toBe(1);
});
`,
  'afterAllThrows.test.js': `test('passes', () => {
  expect(1).toBe(1);
});
afterAll(() => {
  throw new Error('teardown broke');
});
`,
  'beforeAll.test.js': `const fc = require('fast-check');
beforeAll(() => {
  fc.assert(fc.property(fc.integer(), () => true));
  globalThis.${RECORDER}('screen');
});
test('first', () => {
  expect(1).toBe(1);
});
`,
};

const passed = (title, assertions, extra = {}) => ({
  title,
  ancestors: [],
  status: 'passed',
  failing: false,
  assertions,
  layers: [],
  ...extra,
});

describe('receipts written by a real jest run', () => {
  let root;
  let files;
  let output;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'receipts-probe-'));
    spawnSync('git', ['init', '-q'], { cwd: root });
    for (const [name, source] of Object.entries(PROBES))
      writeFileSync(join(root, name), source);
    const config = {
      rootDir: root,
      testEnvironment: 'node',
      setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
      reporters: ['default', join(ADAPTER, 'reporter.cjs')],
      modulePaths: [join(REPO, 'node_modules')],
    };
    output = runJest(config, {
      cwd: REPO,
      env: { ...withoutReceiptsRoot(), RECEIPTS_ROOT: root },
    });
    files = receiptsIn(root, output);
  }, 130000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('runs every probe file', () => {
    expect({
      files: Object.keys(files).sort(),
      summary: /Tests:.*$/m.exec(output)?.[0],
    }).toEqual({
      files: Object.keys(PROBES).sort(),
      summary: 'Tests:       20 passed, 20 total',
    });
  });

  it('counts only the checks a test body makes, apart for titles that join the same way, and marks a failing test', () => {
    expect(files['body.test.js'].tests).toEqual([
      passed('empty', 0),
      passed('one check', 1),
      passed('b c', 1, { ancestors: ['a'] }),
      passed('c', 2, { ancestors: ['a b'] }),
      passed('red', 1, { failing: true }),
      passed('property', 0, { layers: ['invariant'] }),
      passed('empty property', 0, { layers: ['invariant'] }),
      passed('property that checks', 5, { layers: ['invariant'] }),
      passed('no runs', 1),
    ]);
  });

  it('does not count checks made in a file-level beforeEach', () => {
    expect(files['beforeEach.test.js'].tests).toEqual([passed('plain', 0)]);
  });

  it('does not count checks made in a describe-level afterEach or beforeEach', () => {
    expect(files['describeHooks.test.js'].tests).toEqual([
      passed('t', 0, { ancestors: ['after'] }),
      passed('t', 0, { ancestors: ['before'] }),
    ]);
  });

  it('drops a recording that lands after its test ended, so it never reaches the next test', () => {
    expect(files['late.test.js'].tests).toEqual([
      passed('starts a property it never waits for', 0),
      passed('runs next', 1),
    ]);
  });

  it('does not give the first test what the file recorded while loading', () => {
    expect(files['moduleLoad.test.js'].tests).toEqual([passed('first', 1)]);
  });

  it('does not give the first test what a beforeAll recorded', () => {
    expect(files['beforeAll.test.js'].tests).toEqual([passed('first', 1)]);
  });

  it('gives no layer and no checks to tests whose runs overlapped, even one that records after the other ended, and leaves the test that ran alone alone', () => {
    expect(
      files['concurrent.test.js'].tests.map((t) =>
        t.title === 'runs alone'
          ? t
          : [t.title, t.status, t.assertions, t.layers],
      ),
    ).toEqual([
      ['records', 'passed', 0, []],
      ['records after the first ended', 'passed', 0, []],
      passed('runs alone', 1, { layers: ['screen'] }),
    ]);
  });

  it('marks a test failed when its file failed after it, in an afterAll', () => {
    expect(files['afterAllThrows.test.js'].tests).toEqual([
      passed('passes', 1, { status: 'failed' }),
    ]);
  });
});

describe('where a real jest run leaves its receipts', () => {
  let root;
  let elsewhere;
  let files;
  let output;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'receipts-rootdir-'));
    elsewhere = mkdtempSync(join(tmpdir(), 'receipts-cwd-'));
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(
      join(root, 'home.test.js'),
      `test('last week shows', () => {
  globalThis.${RECORDER}('screen');
  expect(1).toBe(1);
  expect(2).toBe(2);
});
`,
    );
    output = runJest(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: ['default', join(ADAPTER, 'reporter.cjs')],
      },
      { cwd: elsewhere, env: withoutReceiptsRoot() },
    );
    files = receiptsIn(root, output);
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('records what each test did under the jest rootDir, though jest was started from another folder', () => {
    expect({
      files,
      strayReceipts: existsSync(join(elsewhere, '.receipts')),
      adapterReceipts: existsSync(join(ADAPTER, '.receipts')),
      repoReceipts: existsSync(join(REPO, 'adapters', '.receipts')),
    }).toEqual({
      files: {
        'home.test.js': {
          attest: require('../package.json').version,
          sha1: expect.stringMatching(/^[0-9a-f]{40}$/),
          tree: expect.stringMatching(/^[0-9a-f]{40}$/),
          machine: { os: process.platform, node: process.versions.node },
          tests: [passed('last week shows', 2, { layers: ['screen'] })],
        },
      },
      strayReceipts: false,
      adapterReceipts: false,
      repoReceipts: false,
    });
  });
});

describe('a vendored jest adapter in a project without fast-check', () => {
  let root;
  let files;
  let output;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'receipts-nofc-'));
    spawnSync('git', ['init', '-q'], { cwd: root });
    copyRuntime(join(root, 'tools', 'attest'));
    writeFileSync(
      join(root, 'plain.test.js'),
      `test('one check', () => {
  expect(1).toBe(1);
});
test('fast-check is not faked into the project', () => {
  expect(() => require('fast-check')).toThrow(/Cannot find module 'fast-check'/);
});
`,
    );
    const adapter = join(root, 'tools', 'attest', 'adapters', 'jest');
    output = runJest(
      {
        rootDir: root,
        testEnvironment: 'node',
        testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tools/'],
        setupFilesAfterEnv: [join(adapter, 'setup.js')],
        reporters: ['default', join(adapter, 'reporter.cjs')],
      },
      { cwd: root, env: withoutReceiptsRoot() },
    );
    files = receiptsIn(root, output);
  }, 130000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('runs the tests and writes receipts instead of crashing on the missing fast-check', () => {
    expect({
      summary: /Tests:.*$/m.exec(output)?.[0],
      tests: files['plain.test.js'].tests,
    }).toEqual({
      summary: 'Tests:       2 passed, 2 total',
      tests: [
        passed('one check', 1),
        passed('fast-check is not faked into the project', 1),
      ],
    });
  });
});

describe('the jest adapter used straight from attest in a project without fast-check', () => {
  let root;
  let files;
  let output;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-direct-nofc-')));
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(
      join(root, 'plain.test.js'),
      `test('one check', () => {
  expect(1).toBe(1);
});
test('fast-check is not faked into the project', () => {
  expect(() => require('fast-check')).toThrow(/Cannot find module 'fast-check'/);
});
`,
    );
    output = runJest(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: ['default', join(ADAPTER, 'reporter.cjs')],
      },
      { cwd: root, env: withoutReceiptsRoot() },
    );
    files = receiptsIn(root, output);
  }, 130000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("looks for fast-check in the project, never in attest's own folder", () => {
    expect({
      summary: /Tests:.*$/m.exec(output)?.[0],
      tests: files['plain.test.js'].tests,
    }).toEqual({
      summary: 'Tests:       2 passed, 2 total',
      tests: [
        passed('one check', 1),
        passed('fast-check is not faked into the project', 1),
      ],
    });
  });
});

describe('the jest setup without the attest reporter', () => {
  let root;
  let elsewhere;
  let run;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-noreporter-')));
    elsewhere = realpathSync(
      mkdtempSync(join(tmpdir(), 'receipts-noreporter-cwd-')),
    );
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(
      join(root, 'home.test.js'),
      `test('last week shows', () => {
  expect(1).toBe(1);
});
`,
    );
    run = runJestFull(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
      },
      { cwd: elsewhere, env: withoutReceiptsRoot() },
    );
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('fails the run, says to add the reporter, and leaves no events anywhere', () => {
    expect({
      said: run.output
        .split('\n')
        .map((line) => line.trim())
        .includes(
          'attest: add tools/attest/adapters/jest/reporter.cjs to jest reporters',
        ),
      failed: run.status !== 0,
      root: existsSync(join(root, '.receipts')),
      elsewhere: existsSync(join(elsewhere, '.receipts')),
    }).toEqual({ said: true, failed: true, root: false, elsewhere: false });
  });
});

describe('the jest setup without the attest reporter, with RECEIPTS_ROOT set', () => {
  let root;
  let elsewhere;
  let run;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-noreporter-rr-')));
    elsewhere = realpathSync(
      mkdtempSync(join(tmpdir(), 'receipts-noreporter-rr-cwd-')),
    );
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(
      join(root, 'home.test.js'),
      `test('last week shows', () => {
  expect(1).toBe(1);
});
`,
    );
    run = runJestFull(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
      },
      {
        cwd: elsewhere,
        env: { ...withoutReceiptsRoot(), RECEIPTS_ROOT: root },
      },
    );
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('fails the run, says to add the reporter, and leaves no events anywhere, though RECEIPTS_ROOT names where they would go', () => {
    expect({
      said: run.output
        .split('\n')
        .map((line) => line.trim())
        .includes(
          'attest: add tools/attest/adapters/jest/reporter.cjs to jest reporters',
        ),
      failed: run.status !== 0,
      root: existsSync(join(root, '.receipts')),
      elsewhere: existsSync(join(elsewhere, '.receipts')),
    }).toEqual({ said: true, failed: true, root: false, elsewhere: false });
  });
});

describe('a jest run whose receipts file is not JSON', () => {
  let root;
  let run;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-corrupt-')));
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(
      join(root, 'home.test.js'),
      `test('last week shows', () => {
  expect(1).toBe(1);
});
`,
    );
    mkdirSync(join(root, '.receipts'));
    writeFileSync(join(root, '.receipts', 'receipts.json'), '{"files": {');
    run = runJestFull(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: ['default', join(ADAPTER, 'reporter.cjs')],
      },
      { cwd: root, env: withoutReceiptsRoot() },
    );
  }, 130000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('fails the run with the broken file named, and leaves it as it was', () => {
    expect({
      said: run.output
        .split('\n')
        .map((line) => line.trim())
        .includes('INVALID .receipts/receipts.json: malformed'),
      failed: run.status !== 0,
      receipts: readFileSync(join(root, '.receipts', 'receipts.json'), 'utf8'),
    }).toEqual({ said: true, failed: true, receipts: '{"files": {' });
  });
});

describe('a test that builds a reporter of its own', () => {
  let root;
  let other;
  let files;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-inner-')));
    other = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-inner-other-')));
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(
      join(root, 'builds.test.js'),
      `const Reporter = require(${JSON.stringify(join(ADAPTER, 'reporter.cjs'))});
test('builds a reporter and still counts its own checks', () => {
  new Reporter({ rootDir: ${JSON.stringify(other)} }, {});
  expect(1).toBe(1);
  expect(2).toBe(2);
});
`,
    );
    const output = runJest(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: ['default', join(ADAPTER, 'reporter.cjs')],
      },
      { cwd: root, env: withoutReceiptsRoot() },
    );
    files = receiptsIn(root, output);
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });

  it("keeps that test's own receipt in its own run", () => {
    expect({
      tests: files['builds.test.js'].tests,
      strayEvents: existsSync(join(other, '.receipts')),
    }).toEqual({
      tests: [passed('builds a reporter and still counts its own checks', 2)],
      strayEvents: false,
    });
  });
});

describe('a jest run outside a git repository', () => {
  let root;
  let run;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-nogit-')));
    writeFileSync(
      join(root, 'home.test.js'),
      `test('last week shows', () => {
  expect(1).toBe(1);
});
`,
    );
    run = runJestFull(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: ['default', join(ADAPTER, 'reporter.cjs')],
      },
      { cwd: root, env: withoutReceiptsRoot() },
    );
  }, 130000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('says receipts need a git repository, fails the run and writes no receipts', () => {
    expect({
      said: run.output
        .split('\n')
        .map((line) => line.trim())
        .includes(`INVALID ${root}: not a git repository`),
      failed: run.status !== 0,
      receipts: existsSync(join(root, '.receipts', 'receipts.json')),
    }).toEqual({ said: true, failed: true, receipts: false });
  });
});

describe('a jest adapter kept outside a project that has fast-check', () => {
  let root;
  let attest;
  let files;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'receipts-project-fc-')));
    attest = realpathSync(
      mkdtempSync(join(tmpdir(), 'receipts-attest-alone-')),
    );
    spawnSync('git', ['init', '-q'], { cwd: root });
    copyRuntime(attest);
    mkdirSync(join(root, 'node_modules'));
    symlinkSync(
      join(REPO, 'node_modules', 'fast-check'),
      join(root, 'node_modules', 'fast-check'),
    );
    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    writeFileSync(
      join(root, 'property.test.js'),
      `const fc = require('fast-check');
test('property', () => {
  fc.assert(fc.property(fc.integer(), (n) => n + 0 === n));
});
`,
    );
    const adapter = join(attest, 'adapters', 'jest');
    const output = runJest(
      {
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(adapter, 'setup.js')],
        reporters: ['default', join(adapter, 'reporter.cjs')],
      },
      { cwd: root, env: withoutReceiptsRoot() },
    );
    files = receiptsIn(root, output);
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(attest, { recursive: true, force: true });
  });

  it("finds the project's fast-check and records the invariant once a property ran", () => {
    expect(files['property.test.js'].tests).toEqual([
      passed('property', 0, { layers: ['invariant'] }),
    ]);
  });
});
