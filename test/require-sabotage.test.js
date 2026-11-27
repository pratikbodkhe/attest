const { spawnSync } = require('child_process');
const { createHmac } = require('crypto');
const {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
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

const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const KEY = 'a-secret-only-ci-holds';
const TEST = 'price.spec.js > tax is added to a price';

const requirement = {
  id: 'P-1',
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'i',
  blastRadius: 'b',
  security: 's',
  ui: 'u',
  devops: 'd',
  tests: { positive: [TEST], edge: ['price.spec.js > a zero price is free'] },
};

const taxCase = (extra = {}) => ({
  name: 'tax is dropped',
  requirement: 'P-1',
  file: 'src/price.js',
  find: 'return amount * 1.1;',
  replace: 'return amount;',
  test: 'price.spec.js',
  testName: 'tax is added to a price',
  why: 'a price without tax undercharges',
  ...extra,
});

const env = (extra = {}) => {
  const out = { ...process.env, ...extra };
  for (const name of [
    'RECEIPTS_ROOT',
    'ATTEST_ROOT',
    'ATTEST_RECEIPT_KEY',
    'ATTEST_RECEIPT_KEY_FILE',
  ])
    if (!(name in extra)) delete out[name];
  return out;
};

describe('requireSabotage: a rule needs a sabotage case caught on its current code and test', () => {
  let dir;
  let work;
  const gate = (extra) =>
    runCli(['gate', '--merge'], { cwd: dir, env: env(extra) });
  const sabotage = (extra) =>
    runCli(['sabotage', '--work', work], { cwd: dir, env: env(extra) });
  const jest = (extra) =>
    spawnSync(
      process.execPath,
      [require.resolve('jest/bin/jest'), '--config', 'jest.config.json'],
      { cwd: dir, encoding: 'utf8', timeout: 120000, env: env(extra) },
    );
  const writeMap = (cases) =>
    write(
      dir,
      'sabotage/prices.json',
      JSON.stringify({ feature: 'prices', requirements: [requirement], cases }),
    );
  const NOT_SABOTAGED =
    'NOT SABOTAGED prices R:tax: no sabotage case caught on the current code and test names one of its tests; run attest sabotage';

  beforeEach(() => {
    dir = gitRepo('attest-require-sabotage-');
    work = mkdtempSync(join(tmpdir(), 'attest-require-sabotage-work-'));
    cpSync(join(FIXTURE, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(FIXTURE, 'price.spec.js'), join(dir, 'price.spec.js'));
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
    write(dir, 'attest.json', JSON.stringify({ requireSabotage: ['prices'] }));
    write(dir, 'spec/hostile-axes.json', '[]');
    write(
      dir,
      'spec/features/prices.json',
      JSON.stringify({
        feature: 'prices',
        tier: 'T1',
        status: 'done',
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
        cases: { 'R:tax': { sees: 'tax added', tests: [TEST] } },
      }),
    );
    git(dir, 'add', '-A');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it('fails a rule with no sabotage run, then passes it once a case naming its test is caught', () => {
    jest();
    expect(gate()).toEqual({ status: 1, lines: [NOT_SABOTAGED] });
    writeMap([taxCase()]);
    git(dir, 'add', '-A');
    jest();
    expect(sabotage().lines).toEqual([
      'caught: tax is dropped',
      '1 of 1 caught',
    ]);
    expect(gate()).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });
  });

  it('never counts a case that survived, or one caught before the code changed', () => {
    writeMap([
      taxCase({
        find: 'return amount === 0;',
        replace: 'return amount === 0;',
      }),
    ]);
    git(dir, 'add', '-A');
    jest();
    expect(sabotage().lines.at(-1)).toBe('0 of 1 caught');
    expect(gate().lines).toEqual([NOT_SABOTAGED]);

    writeMap([taxCase()]);
    git(dir, 'add', '-A');
    jest();
    sabotage();
    writeFileSync(
      join(dir, 'src', 'price.js'),
      `${readFileSync(join(dir, 'src', 'price.js'), 'utf8')}\n`,
    );
    jest();
    expect(gate().lines).toEqual([NOT_SABOTAGED]);
  });

  it('asks nothing of a feature requireSabotage does not name', () => {
    write(dir, 'attest.json', JSON.stringify({ requireSabotage: ['T4'] }));
    git(dir, 'add', '-A');
    jest();
    expect(gate()).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });
  });

  it('with a receipt key, signs its results and ignores results written by hand', () => {
    writeMap([taxCase()]);
    git(dir, 'add', '-A');
    jest({ ATTEST_RECEIPT_KEY: KEY });
    sabotage({ ATTEST_RECEIPT_KEY: KEY });
    const file = join(dir, '.receipts', 'sabotage.json');
    const results = JSON.parse(readFileSync(file, 'utf8'));
    expect(results.sig).toBe(
      createHmac('sha256', KEY)
        .update(JSON.stringify(results.cases))
        .digest('hex'),
    );
    expect(gate({ ATTEST_RECEIPT_KEY: KEY })).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });

    writeFileSync(file, JSON.stringify({ cases: results.cases }));
    expect(gate({ ATTEST_RECEIPT_KEY: KEY }).lines).toEqual([NOT_SABOTAGED]);
  });

  it('takes the key before any case runs, so a case cannot read it and sign forged results', () => {
    const keyFile = `${dir}.key`;
    const seenFile = `${dir}.seen.json`;
    writeFileSync(keyFile, KEY);
    write(
      dir,
      'probe.js',
      `const fs = require('fs');
fs.writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
  env: process.env.ATTEST_RECEIPT_KEY ?? null,
  fileEnv: process.env.ATTEST_RECEIPT_KEY_FILE ?? null,
  file: fs.existsSync(${JSON.stringify(keyFile)}),
}));
if (!fs.readFileSync('src/price.js', 'utf8').includes('1.1')) { fs.writeSync(1, 'tax is wrong\\n'); process.exit(1); }
`,
    );
    writeMap([
      taxCase({
        test: undefined,
        testName: undefined,
        cmd: ['node', 'probe.js'],
        expect: '^tax is wrong',
      }),
    ]);
    git(dir, 'add', '-A');
    try {
      expect(sabotage({ ATTEST_RECEIPT_KEY_FILE: keyFile }).lines).toEqual([
        'caught: tax is dropped',
        '1 of 1 caught',
      ]);
      expect(JSON.parse(readFileSync(seenFile, 'utf8'))).toEqual({
        env: null,
        fileEnv: null,
        file: false,
      });
    } finally {
      rmSync(keyFile, { force: true });
      rmSync(seenFile, { force: true });
    }
  });

  it('refuses a case that breaks a test instead of the code, and never counts a command case', () => {
    writeMap([
      taxCase({
        name: 'the test is broken',
        file: 'price.spec.js',
        find: 'toBe(110.00000000000001)',
        replace: 'toBe(1)',
      }),
    ]);
    git(dir, 'add', '-A');
    jest();
    expect(sabotage().lines).toEqual([
      'REFUSED: the test is broken (file is a test: break the code it checks, not the test)',
      '0 of 1 caught',
    ]);
    write(
      dir,
      'probe.js',
      "if (!require('fs').readFileSync('src/price.js', 'utf8').includes('1.1')) { require('fs').writeSync(1, 'tax is wrong\\n'); process.exit(1); }\n",
    );
    writeMap([taxCase({ cmd: ['node', 'probe.js'], expect: '^tax is wrong' })]);
    git(dir, 'add', '-A');
    jest();
    expect(sabotage().lines).toEqual([
      'caught: tax is dropped',
      '1 of 1 caught',
    ]);
    expect(gate().lines).toEqual([NOT_SABOTAGED]);
  });

  it('keeps a verdict through unrelated changes, so sabotage --changed is enough', () => {
    writeMap([taxCase()]);
    git(dir, 'add', '-A');
    git(
      dir,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-qm',
      'base',
    );
    jest();
    sabotage();
    write(dir, 'src/other.js', 'module.exports = 1;\n');
    git(dir, 'add', '-A');
    jest();
    expect(
      runCli(['sabotage', '--changed', 'HEAD', '--work', work], {
        cwd: dir,
        env: env(),
      }).lines,
    ).toEqual(['nothing changed that a case covers']);
    expect(gate()).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });
  });

  it('names a requireSabotage or requireJudge entry that matches no tier and no spec', () => {
    write(
      dir,
      'attest.json',
      JSON.stringify({ requireSabotage: ['price'], requireJudge: ['t1'] }),
    );
    git(dir, 'add', '-A');
    jest();
    expect(gate().lines).toEqual([
      'prices: 1 cases covered, 0 waived',
      'UNKNOWN NAME requireSabotage price: no tier T1 to T4 and no spec has this feature, so it requires nothing',
      'UNKNOWN NAME requireJudge t1: no tier T1 to T4 and no spec has this feature, so it requires nothing',
    ]);
  });

  it('tells the agent to run sabotage, and lets a draft stay unfinished', () => {
    jest();
    expect(runCli(['next'], { cwd: dir, env: env() }).lines).toEqual([
      'prices: run attest sabotage: R:tax needs a sabotage case caught on its current code and test; add one to the map if none names its tests',
    ]);
    writeMap([taxCase()]);
    git(dir, 'add', '-A');
    jest();
    sabotage();
    expect(runCli(['next'], { cwd: dir, env: env() }).lines).toEqual([
      'nothing to do: every spec is done and proven',
    ]);
  });
});
