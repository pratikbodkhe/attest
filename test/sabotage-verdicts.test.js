const { spawnSync } = require('child_process');
const {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, join } = require('path');
const { git, write } = require('./support/repo');
const {
  attest,
  pytestReady,
  pytestRepo,
  writeGateSpec,
} = require('./support/pytest');

jest.setTimeout(300000);

const ROOT = join(__dirname, '..');
const CLI = join(ROOT, 'cli.mjs');
const FIXTURE = join(__dirname, 'support', 'sabotage-project');

const made = [];
const scratch = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const requirement = {
  id: 'P-1',
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'The person sees a price without tax',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a lower price',
  devops: 'none',
  tests: { positive: { pending: 'ATT-024' }, edge: { pending: 'ATT-024' } },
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

// A jest project with a sabotage map of the given cases; env entries set (a string) or remove (undefined) a variable.
const jestRun = (spec, cases, env = {}) => {
  const dir = scratch('verdicts-repo-');
  const work = scratch('verdicts-work-');
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (path) => !path.endsWith('sabotage'),
  });
  writeFileSync(join(dir, 'price.spec.js'), spec);
  mkdirSync(join(dir, 'sabotage'));
  writeFileSync(
    join(dir, 'sabotage', 'prices.json'),
    JSON.stringify({
      feature: 'prices',
      requirements: [requirement],
      cases,
    }),
  );
  const childEnv = { ...process.env };
  delete childEnv.FORCE_COLOR;
  for (const [name, value] of Object.entries(env))
    if (value === undefined) delete childEnv[name];
    else childEnv[name] = value;
  const out = spawnSync(
    'node',
    [CLI, 'sabotage', '--root', dir, '--work', work],
    { encoding: 'utf8', timeout: 200000, env: childEnv },
  );
  return {
    dir,
    status: out.status,
    lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
  };
};

// Counts the runs of the test on the same broken code: the first run is the baseline, the second the broken run
// that is caught, the third the second broken run, which does what `third` says.
const counted = (marker, third) => `const fs = require('fs');
const { withTax, isFree } = require('./src/price');
const marker = ${JSON.stringify(marker)};
test('tax is added to a price', () => {
  const n = (fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) : 0) + 1;
  fs.writeFileSync(marker, String(n));
  if (n === 3) {
    ${third}
  }
  expect(n === 2 ? 0 : 1).toBe(1);
});
test('a zero price is free', () => {
  const n = Number(fs.readFileSync(marker, 'utf8'));
  expect(n === 3 ? 'another test fails' : 'passes').toBe('passes');
});
`;

describe('R:second-verdict: the second broken run prints its own verdict', () => {
  const jestSecond = (third, extra = {}) => {
    const marker = join(scratch('verdicts-marks-'), 'runs');
    const result = jestRun(counted(marker, third), [taxCase(extra)]);
    return {
      status: result.status,
      lines: result.lines,
      runs: readFileSync(marker, 'utf8'),
    };
  };
  const commandSecond = (third) => {
    const marker = join(scratch('verdicts-marks-'), 'runs');
    const script = `const fs = require('fs');
const n = (fs.existsSync(${JSON.stringify(marker)}) ? Number(fs.readFileSync(${JSON.stringify(marker)}, 'utf8')) : 0) + 1;
fs.writeFileSync(${JSON.stringify(marker)}, String(n));
if (n === 2) { console.error('tax is wrong'); process.exit(1); }
if (n === 3) { ${third} }`;
    const result = jestRun('test("x", () => {});\n', [
      taxCase({
        test: undefined,
        testName: undefined,
        cmd: ['node', '-e', script],
        expect: 'tax is wrong',
        timeoutMs: 3000,
      }),
    ]);
    return {
      status: result.status,
      lines: result.lines,
      runs: readFileSync(marker, 'utf8'),
    };
  };
  const pytestSecond = (third) => {
    expect(pytestReady()).toBe('ok');
    const marks = scratch('verdicts-marks-');
    const dir = pytestRepo(
      { '.': 'core' },
      {
        'src/second.py': 'VALUE = 1\n',
        'tests/test_second.py': [
          'import os',
          'import time',
          'from pathlib import Path',
          '',
          'import second',
          '',
          '',
          'def test_second():',
          '    mark = Path(os.environ["RUN_COUNT"])',
          '    n = int(mark.read_text()) + 1 if mark.exists() else 1',
          '    mark.write_text(str(n))',
          '    if n == 3:',
          `        ${third}`,
          '    assert second.VALUE == 1 or n == 2',
          '    assert n != 2',
          '',
        ].join('\n'),
      },
    );
    made.push(dir);
    const work = join(dir, '..', `${basename(dir)}-work`);
    mkdirSync(work, { recursive: true });
    made.push(work);
    write(
      dir,
      'sabotage/second.json',
      JSON.stringify({
        feature: 'totals',
        requirements: [{ ...requirement, id: 'T-1' }],
        cases: [
          {
            name: 'second hangs',
            requirement: 'T-1',
            file: 'src/second.py',
            find: 'VALUE = 1',
            replace: 'VALUE = 2',
            test: 'tests/test_second.py',
            testName: 'test_second',
            why: 'a wrong value',
            timeoutMs: 20000,
          },
        ],
      }),
    );
    writeGateSpec(dir, { second: 'tests/test_second.py > test_second' });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'map and spec');
    const result = attest(dir, ['sabotage', '--work', work], {
      env: { RUN_COUNT: join(marks, 'runs') },
      timeout: 200000,
    });
    return {
      status: result.status,
      lines: result.lines,
      runs: readFileSync(join(marks, 'runs'), 'utf8'),
    };
  };
  const SLEEP =
    'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);';

  test('a jest case whose second broken run times out prints TIMEOUT, never FLAKY, and is not counted', () => {
    expect(jestSecond(SLEEP, { timeoutMs: 10000 })).toEqual({
      status: 1,
      lines: ['TIMEOUT: tax is dropped (after 10000 ms)', '0 of 1 caught'],
      runs: '3',
    });
  });

  test('a jest case whose second broken run fails another test prints INVALID with that test, never FLAKY, and is not counted', () => {
    expect(jestSecond('', { runAll: true })).toEqual({
      status: 1,
      lines: [
        'INVALID: tax is dropped (a different test failed: a zero price is free)',
        '0 of 1 caught',
      ],
      runs: '3',
    });
  });

  test('a jest case whose second broken run crashes prints INVALID for the crash, never FLAKY, and is not counted', () => {
    expect(jestSecond("throw new Error('boom');")).toEqual({
      status: 1,
      lines: [
        'INVALID: tax is dropped (the test crashed instead of failing an assertion)',
        '0 of 1 caught',
      ],
      runs: '3',
    });
  });

  test('a command case whose second broken run times out prints TIMEOUT, never FLAKY, and is not counted', () => {
    expect(commandSecond('setTimeout(() => {}, 60000);')).toEqual({
      status: 1,
      lines: ['TIMEOUT: tax is dropped (after 3000 ms)', '0 of 1 caught'],
      runs: '3',
    });
  });

  test('a command case whose second broken run fails without the expected text prints INVALID, never FLAKY, and is not counted', () => {
    expect(
      commandSecond("console.error('something else'); process.exit(1);"),
    ).toEqual({
      status: 1,
      lines: [
        'INVALID: tax is dropped (failed for another reason)',
        '0 of 1 caught',
      ],
      runs: '3',
    });
  });

  test('a pytest case whose second broken run times out prints TIMEOUT, never FLAKY, and is not counted', () => {
    expect(pytestSecond('time.sleep(60)')).toEqual({
      status: 1,
      lines: ['TIMEOUT: second hangs (after 20000 ms)', '0 of 1 caught'],
      runs: '3',
    });
  });

  test('a pytest case whose second broken run fails without an assert prints INVALID, never FLAKY, and is not counted', () => {
    expect(pytestSecond('raise RuntimeError("boom")')).toEqual({
      status: 1,
      lines: [
        'INVALID: second hangs (the test failed on something other than a failed assert, pytest.raises or pytest.warns)',
        '0 of 1 caught',
      ],
      runs: '3',
    });
  });
});

describe("R:plain-test-env: the test gets the person's own FORCE_COLOR", () => {
  const seen = `const { withTax } = require('./src/price');
test('tax is added to a price', () => {
  expect(process.env.FORCE_COLOR).toBeUndefined();
  expect(withTax(100)).toBe(110.00000000000001);
});
`;
  const colored = seen.replace('toBeUndefined()', "toBe('1')");

  test('with FORCE_COLOR not set the test sees none, passes its baseline and the case is caught', () => {
    const result = jestRun(seen, [taxCase()]);
    expect({ status: result.status, lines: result.lines }).toEqual({
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
    });
  });

  test('with FORCE_COLOR=1 set by the person the test sees 1 and the case is still caught', () => {
    const result = jestRun(colored, [taxCase()], { FORCE_COLOR: '1' });
    expect({ status: result.status, lines: result.lines }).toEqual({
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
    });
  });
});

describe('R:dash-name: a jest test named with a leading dash is selected by its name', () => {
  const dashed = (marker) => `const fs = require('fs');
const { withTax } = require('./src/price');
test('-x drops tax', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
test('a zero price is free', () => {
  fs.writeFileSync(${JSON.stringify(marker)}, 'ran');
  expect(0).toBe(0);
});
`;
  const dashCase = (extra) => taxCase({ testName: '-x drops tax', ...extra });

  test('a broken "-x drops tax" is caught and no other test in the file runs', () => {
    const marker = join(scratch('verdicts-marks-'), 'other-ran');
    const result = jestRun(dashed(marker), [dashCase()]);
    expect({
      status: result.status,
      lines: result.lines,
      otherTestRan: existsSync(marker),
    }).toEqual({
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
      otherTestRan: false,
    });
  });

  test('a "-x drops tax" whose break does nothing SURVIVED and no other test in the file runs', () => {
    const marker = join(scratch('verdicts-marks-'), 'other-ran');
    const result = jestRun(dashed(marker), [
      dashCase({ replace: 'return amount * 1.1 ;' }),
    ]);
    expect({
      status: result.status,
      lines: result.lines,
      otherTestRan: existsSync(marker),
    }).toEqual({
      status: 1,
      lines: ['SURVIVED: tax is dropped', '0 of 1 caught'],
      otherTestRan: false,
    });
  });
});
