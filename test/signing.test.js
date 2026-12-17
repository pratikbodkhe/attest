const { spawnSync } = require('child_process');
const { createHmac } = require('crypto');
const { existsSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { join } = require('path');
const {
  ADAPTER,
  REPO,
  gitRepo,
  runCli,
  sha1,
  treeOf,
  write,
} = require('./support/repo');
const { stampOf } = require('../core/receipts.cjs');

const KEY = 'a-secret-only-ci-holds';
const hmac = (key, body) =>
  createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');

const SPEC = {
  feature: 'prices',
  tier: 'T1',
  status: 'building',
  rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
  cases: {
    'R:tax': { sees: 'tax added', tests: ['price.test.js > adds tax'] },
  },
};
const AXES = [];

// Runs jest on a temp repo with attest's setup and reporter, the way a project wires them.
const runJest = (root, env) =>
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

const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const name of ['RECEIPTS_ROOT', 'ATTEST_ROOT'])
    if (!(name in extra)) delete env[name];
  for (const name of ['ATTEST_RECEIPT_KEY', 'ATTEST_RECEIPT_KEY_FILE'])
    if (!(name in extra)) delete env[name];
  return env;
};

describe('receipts signed with a key only CI holds', () => {
  let dir;
  let keyFile;
  const receiptsFile = () => join(dir, '.receipts', 'receipts.json');
  const readReceipts = () => JSON.parse(readFileSync(receiptsFile(), 'utf8'));
  const gate = (env = {}, ...args) =>
    runCli(['gate', ...args], { cwd: dir, env: cleanEnv(env) });

  beforeEach(() => {
    dir = gitRepo('attest-signed-');
    keyFile = `${dir}.key`;
    write(dir, 'spec/hostile-axes.json', JSON.stringify(AXES));
    write(dir, 'spec/features/prices.json', JSON.stringify(SPEC));
    write(
      dir,
      'price.test.js',
      "test('adds tax', () => {\n  expect(1.1).toBe(1.1);\n});\n",
    );
    write(
      dir,
      'leak.test.js',
      `const fs = require('fs');
test('cannot see the key', () => {
  const seen = {
    env: process.env.ATTEST_RECEIPT_KEY ?? null,
    fileEnv: process.env.ATTEST_RECEIPT_KEY_FILE ?? null,
    file: fs.existsSync(${JSON.stringify(keyFile)}),
  };
  fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify(seen));
  expect(1).toBe(1);
});
`,
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(keyFile, { force: true });
  });

  it('signs the receipts it writes, and the gate with the key accepts them', () => {
    writeFileSync(keyFile, `${KEY}\n`);
    const run = runJest(dir, cleanEnv({ ATTEST_RECEIPT_KEY_FILE: keyFile }));
    expect(run.status).toBe(0);
    const written = readReceipts();
    expect(written.sig).toBe(hmac(KEY, written.files));
    expect(gate({ ATTEST_RECEIPT_KEY: KEY })).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });
  });

  it('takes the key before any test runs: the key file is gone and no test sees the key', () => {
    writeFileSync(keyFile, KEY);
    runJest(dir, cleanEnv({ ATTEST_RECEIPT_KEY_FILE: keyFile }));
    expect({
      keyFileLeft: existsSync(keyFile),
      seen: JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')),
    }).toEqual({
      keyFileLeft: false,
      seen: { env: null, fileEnv: null, file: false },
    });
  });

  it('refuses receipts a script wrote by hand, even with the right tree and shape', () => {
    write(
      dir,
      '.receipts/receipts.json',
      JSON.stringify({
        files: {
          'price.test.js': {
            attest: stampOf(dir),
            sha1: sha1(readFileSync(join(dir, 'price.test.js'))),
            tree: treeOf(dir, {
              ignore: ['spec/', 'docs/', '.receipts/', '*.md'],
            }),
            tests: [
              {
                title: 'adds tax',
                ancestors: [],
                status: 'passed',
                failing: false,
                assertions: 1,
                layers: [],
              },
            ],
          },
        },
      }),
    );
    expect(gate()).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });
    expect(gate({ ATTEST_RECEIPT_KEY: KEY })).toEqual({
      status: 1,
      lines: [
        'UNSIGNED RECEIPTS .receipts/receipts.json: not signed with the receipt key, so a test run did not write it',
      ],
    });
    const forged = readReceipts();
    forged.sig = hmac('a-guessed-key', forged.files);
    writeFileSync(receiptsFile(), JSON.stringify(forged));
    expect(gate({ ATTEST_RECEIPT_KEY: KEY }).lines[0]).toMatch(
      /^UNSIGNED RECEIPTS/,
    );
  });

  it('never signs entries it did not write: a planted unsigned file starts over', () => {
    write(
      dir,
      '.receipts/receipts.json',
      JSON.stringify({
        files: { 'planted.test.js': { sha1: 'x', tree: 'y', tests: [] } },
      }),
    );
    runJest(dir, cleanEnv({ ATTEST_RECEIPT_KEY: KEY }));
    expect(Object.keys(readReceipts().files).sort()).toEqual([
      'leak.test.js',
      'price.test.js',
    ]);
  });

  it('fails a merge outright when attest.json asks for signed receipts and the key is missing', () => {
    write(dir, 'attest.json', JSON.stringify({ signedReceipts: true }));
    spawnSync('git', ['add', '-A'], { cwd: dir });
    runJest(dir, cleanEnv({ ATTEST_RECEIPT_KEY: KEY }));
    expect(gate({}, '--merge')).toEqual({
      status: 1,
      lines: [
        'NO RECEIPT KEY: attest.json asks for signed receipts; set ATTEST_RECEIPT_KEY',
      ],
    });
    expect(gate({ ATTEST_RECEIPT_KEY: KEY }, '--merge').status).toBe(1);
    expect(gate({ ATTEST_RECEIPT_KEY: KEY }, '--merge').lines).toEqual([
      'NOT DONE prices: a merge needs every spec done or still grilling',
    ]);
  });

  it('signs receipts that collect writes for other adapters', () => {
    write(
      dir,
      '.receipts/events/1.jsonl',
      `${JSON.stringify({
        file: 'price.test.js',
        sha1: sha1(readFileSync(join(dir, 'price.test.js'))),
        names: ['adds tax'],
        status: 'passed',
        assertions: 1,
      })}\n`,
    );
    const out = runCli(['collect'], {
      cwd: dir,
      env: cleanEnv({ ATTEST_RECEIPT_KEY: KEY }),
    });
    expect(out.status).toBe(0);
    const written = readReceipts();
    expect(written.sig).toBe(hmac(KEY, written.files));
  });

  it('deletes the key file even when the key also came in a variable', () => {
    writeFileSync(keyFile, KEY);
    runJest(
      dir,
      cleanEnv({ ATTEST_RECEIPT_KEY: KEY, ATTEST_RECEIPT_KEY_FILE: keyFile }),
    );
    expect(existsSync(keyFile)).toBe(false);
  });
});

test('docs/trust.md says a branch of the same repository can read the key, and when to replace it', () => {
  const doc = readFileSync(join(REPO, 'docs', 'trust.md'), 'utf8');
  const start = doc.indexOf('\n## Signed receipts\n');
  const section = doc.slice(start, doc.indexOf('\n## ', start + 1));
  const rows = doc
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .map((l) =>
      l
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim()),
    );
  const bypass = 'Code reads the receipt key before the reporter takes it.';
  expect({
    limit: section
      .split('\n')
      .includes(
        'A branch of the same repository can read a key that CI gives to its runs. The branch brings its own workflow file, and it can change a file that runs before the reporter. A key that was read once signs forged receipts until you replace it. If a branch that you do not trust ran in CI, replace the secret.',
      ),
    rows: rows.filter((r) => r[0] === bypass),
  }).toEqual({
    limit: true,
    rows: [
      [
        bypass,
        '**Open** for a branch of the same repository, which can also change the workflow. Replace the key after a branch that you do not trust ran. Against an agent on your machine, protect `jest.config.js`, `globalSetup` files and `package.json` with `protect.paths`.',
        'the project lists them',
      ],
    ],
  });
});
