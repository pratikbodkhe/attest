const { spawnSync } = require('child_process');
const {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

jest.setTimeout(120000);

const ROOT = join(__dirname, '..');
const CLI = join(ROOT, 'cli.mjs');
const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const PRICE = readFileSync(join(FIXTURE, 'src', 'price.js'), 'utf8');

// A killed process the container's init has not reaped yet is a zombie: it no longer runs.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    // macOS has no /proc; ps shows a zombie as state Z.
    const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
    });
    return ps.status === 0 && !ps.stdout.trim().startsWith('Z');
  }
};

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

const ACT = {
  fail: 'fail();',
  wait: 'setTimeout(() => {}, 60000);',
  exit0: 'process.exit(0);',
};

describe('a confirming run that goes over the time limit', () => {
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

  // The command passes untouched, fails broken run one, then behaves per plan broken run two.
  const cmdCase = (first, second) => {
    const counter = join(scratch, 'count');
    const pids = join(scratch, 'pids');
    const script = `
const fs = require('fs');
if (fs.readFileSync('src/price.js', 'utf8').includes('1.1')) process.exit(0);
let n = 0;
try { n = parseInt(fs.readFileSync(${JSON.stringify(counter)}, 'utf8'), 10) || 0; } catch {}
fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));
fs.appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');
const fail = () => {
  console.error('tax is wrong');
  process.exit(1);
};
if (n === 0) {
  ${ACT[first]}
} else {
  ${ACT[second]}
}
`;
    return taxCase({
      test: undefined,
      testName: undefined,
      cmd: ['node', '-e', script],
      expect: 'tax is wrong',
      timeoutMs: 3000,
    });
  };

  const pidsSeen = () =>
    readFileSync(join(scratch, 'pids'), 'utf8').split('\n').filter(Boolean);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sabotage-repo-'));
    cpSync(FIXTURE, dir, {
      recursive: true,
      filter: (path) => !path.endsWith('sabotage'),
    });
    work = mkdtempSync(join(tmpdir(), 'sabotage-work-'));
    scratch = mkdtempSync(join(tmpdir(), 'confirm-timeout-'));
  });

  afterEach(() => {
    expect(readFileSync(join(dir, 'src', 'price.js'), 'utf8')).toBe(PRICE);
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });

  it('a confirming run over the limit prints TIMEOUT and is not counted', () => {
    writeFeature([cmdCase('fail', 'wait')]);
    const result = run();
    expect({
      lines: result.lines,
      status: result.status,
      brokenRuns: pidsSeen().length,
    }).toEqual({
      lines: ['TIMEOUT: tax is dropped (after 3000 ms)', '0 of 1 caught'],
      status: 1,
      brokenRuns: 2,
    });
  });

  it('no process of the slow confirming run is left running', () => {
    writeFeature([cmdCase('fail', 'wait')]);
    const result = run();
    expect({
      lines: result.lines,
      status: result.status,
      brokenRuns: pidsSeen().length,
      livePids: pidsSeen().filter(alive),
    }).toEqual({
      lines: ['TIMEOUT: tax is dropped (after 3000 ms)', '0 of 1 caught'],
      status: 1,
      brokenRuns: 2,
      livePids: [],
    });
  });

  it('a first broken run over the limit still prints TIMEOUT', () => {
    writeFeature([cmdCase('wait', 'wait')]);
    const result = run();
    expect({ lines: result.lines, status: result.status }).toEqual({
      lines: ['TIMEOUT: tax is dropped (after 3000 ms)', '0 of 1 caught'],
      status: 1,
    });
  });

  it('a confirming run that passes at once still prints FLAKY', () => {
    writeFeature([cmdCase('fail', 'exit0')]);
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
