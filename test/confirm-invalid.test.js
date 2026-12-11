const {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { spawnSync } = require('child_process');
const { tmpdir } = require('os');
const { join } = require('path');

jest.setTimeout(120000);

const ROOT = join(__dirname, '..');
const CLI = join(ROOT, 'cli.mjs');
const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const PRICE = readFileSync(join(FIXTURE, 'src', 'price.js'), 'utf8');

const T1 = (id, extra = {}) => ({
  id,
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'The person sees a price without tax',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a lower price',
  devops: 'none',
  tests: {
    positive: ['price.spec.js > tax is added to a price'],
    edge: ['price.spec.js > a zero price is free'],
  },
  ...extra,
});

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

describe('a confirming run that fails for another reason', () => {
  let dir;
  let work;
  let scratch;

  const writeFeature = (cases, requirements = [T1('P-1')]) => {
    mkdirSync(join(dir, 'sabotage'), { recursive: true });
    writeFileSync(
      join(dir, 'sabotage', 'prices.json'),
      JSON.stringify({ feature: 'prices', requirements, cases }),
    );
  };

  const run = (...args) => {
    const out = spawnSync(
      'node',
      [CLI, 'sabotage', '--root', dir, '--work', work, ...args],
      {
        encoding: 'utf8',
        timeout: 110000,
      },
    );
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };

  // The command passes untouched, fails broken run one with tax is wrong,
  // then broken run two behaves per plan: other fails for another reason,
  // silent fails with no output, pass exits 0.
  const cmdCase = (plan) => {
    const counter = join(scratch, 'count');
    const script = `
const fs = require('fs');
const plan = ${JSON.stringify(plan)};
if (fs.readFileSync('src/price.js', 'utf8').includes('1.1')) process.exit(0);
let n = 0;
try { n = parseInt(fs.readFileSync(${JSON.stringify(counter)}, 'utf8'), 10) || 0; } catch {}
fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));
if (n === 0) {
  console.error('tax is wrong');
  process.exit(1);
}
if (plan === 'other') {
  console.error('disk is full');
  process.exit(1);
}
if (plan === 'silent') {
  process.exit(1);
}
process.exit(0);
`;
    return taxCase({
      test: undefined,
      testName: undefined,
      cmd: ['node', '-e', script],
      expect: 'tax is wrong',
      timeoutMs: 20000,
    });
  };

  // brokenRuns is the counter value the command wrote, read after the run.
  const brokenRuns = () => {
    try {
      return parseInt(readFileSync(join(scratch, 'count'), 'utf8'), 10) || 0;
    } catch {
      return 0;
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sabotage-repo-'));
    cpSync(FIXTURE, dir, {
      recursive: true,
      filter: (path) => !path.endsWith('sabotage'),
    });
    work = mkdtempSync(join(tmpdir(), 'sabotage-work-'));
    scratch = mkdtempSync(join(tmpdir(), 'confirm-invalid-'));
  });

  afterEach(() => {
    expect(readFileSync(join(dir, 'src', 'price.js'), 'utf8')).toBe(PRICE);
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });

  it('a confirming run that fails for another reason prints its own INVALID line', () => {
    writeFeature([cmdCase('other')]);
    const result = run();
    expect({
      lines: result.lines,
      status: result.status,
      brokenRuns: brokenRuns(),
    }).toEqual({
      lines: [
        'INVALID: tax is dropped (failed for another reason)',
        '0 of 1 caught',
      ],
      status: 1,
      brokenRuns: 2,
    });
  });

  it('running the same project twice prints the same lines', () => {
    writeFeature([cmdCase('other')]);
    const first = run();
    writeFileSync(join(scratch, 'count'), '0');
    const second = run();
    expect([first, second]).toEqual([
      {
        lines: [
          'INVALID: tax is dropped (failed for another reason)',
          '0 of 1 caught',
        ],
        status: 1,
      },
      {
        lines: [
          'INVALID: tax is dropped (failed for another reason)',
          '0 of 1 caught',
        ],
        status: 1,
      },
    ]);
  });

  it('a confirming run that fails with no output prints the same INVALID line', () => {
    writeFeature([cmdCase('silent')]);
    const result = run();
    expect({ lines: result.lines, status: result.status }).toEqual({
      lines: [
        'INVALID: tax is dropped (failed for another reason)',
        '0 of 1 caught',
      ],
      status: 1,
    });
  });

  it('a confirming run that passes still prints FLAKY', () => {
    writeFeature([cmdCase('pass')]);
    const result = run();
    expect({ lines: result.lines, status: result.status }).toEqual({
      lines: [
        'FLAKY: tax is dropped (failed once, then passed on the same broken code)',
        '0 of 1 caught',
      ],
      status: 1,
    });
  });
});
