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

const DASH_PRICE_SPEC = `const { withTax, isFree } = require('./src/price');
test('--tax is added to a price', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
test('-n a zero price is free', () => {
  expect(isFree(0)).toBe(true);
});
test('tax is added to a price', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
`;

const REGEX_PRICE_SPEC = `const { withTax, isFree } = require('./src/price');
test('--tax (10%) is added to a price?', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
test('-n a zero price is free', () => {
  expect(isFree(0)).toBe(true);
});
test('tax is added to a price', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
`;

const OPTION_PRICE_SPEC = `const { withTax, isFree } = require('./src/price');
test('--passWithNoTests', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
test('-n a zero price is free', () => {
  expect(isFree(0)).toBe(true);
});
`;

const freshProject = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sabotage-repo-'));
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (path) => !path.endsWith('sabotage'),
  });
  return { dir, work: mkdtempSync(join(tmpdir(), 'sabotage-work-')) };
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
    positive: ['price.spec.js > --tax is added to a price'],
    edge: ['price.spec.js > -n a zero price is free'],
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
  testName: '--tax is added to a price',
  why: 'a price without tax undercharges',
  ...extra,
});

describe('a sabotage case can name a test whose title starts with a dash', () => {
  let dir;
  let work;

  const writeFeature = (cases, requirements = [T1('P-1')]) => {
    mkdirSync(join(dir, 'sabotage'), { recursive: true });
    writeFileSync(
      join(dir, 'sabotage', 'prices.json'),
      JSON.stringify({ feature: 'prices', requirements, cases }),
    );
  };

  const run = () => {
    const out = spawnSync(
      'node',
      [CLI, 'sabotage', '--root', dir, '--work', work],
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

  beforeEach(() => {
    ({ dir, work } = freshProject());
    writeFileSync(join(dir, 'price.spec.js'), DASH_PRICE_SPEC);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it('a case naming --tax is added to a price is caught when that test fails under the break', () => {
    writeFeature([taxCase()]);
    expect(run()).toEqual({
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
    });
  });

  it('a case naming -n a zero price is free survives, though other tests in the file fail under the break', () => {
    writeFeature([taxCase({ testName: '-n a zero price is free' })]);
    expect(run()).toEqual({
      status: 1,
      lines: ['SURVIVED: tax is dropped', '0 of 1 caught'],
    });
  });

  it('a title with a dash and regex characters is matched as plain text', () => {
    writeFileSync(join(dir, 'price.spec.js'), REGEX_PRICE_SPEC);
    writeFeature(
      [taxCase({ testName: '--tax (10%) is added to a price?' })],
      [
        T1('P-1', {
          tests: {
            positive: ['price.spec.js > --tax (10%) is added to a price?'],
            edge: ['price.spec.js > -n a zero price is free'],
          },
        }),
      ],
    );
    expect(run()).toEqual({
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
    });
  });

  it('a title that is itself a jest option is run as a test name', () => {
    writeFileSync(join(dir, 'price.spec.js'), OPTION_PRICE_SPEC);
    writeFeature(
      [taxCase({ testName: '--passWithNoTests' })],
      [
        T1('P-1', {
          tests: {
            positive: ['price.spec.js > --passWithNoTests'],
            edge: ['price.spec.js > -n a zero price is free'],
          },
        }),
      ],
    );
    expect(run()).toEqual({
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
    });
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    ({ dir, work } = freshProject());
    writeFileSync(join(dir, 'price.spec.js'), OPTION_PRICE_SPEC);
    writeFeature(
      [
        taxCase({
          testName: '--passWithNoTests',
          find: 'return amount === 0;',
          replace: 'return amount === 1;',
        }),
      ],
      [
        T1('P-1', {
          tests: {
            positive: ['price.spec.js > --passWithNoTests'],
            edge: ['price.spec.js > -n a zero price is free'],
          },
        }),
      ],
    );
    expect(run()).toEqual({
      status: 1,
      lines: ['SURVIVED: tax is dropped', '0 of 1 caught'],
    });
  });

  it('running the caught case twice prints the same lines and leaves the source as it was', () => {
    writeFeature([taxCase()]);
    const pricePath = join(dir, 'src', 'price.js');
    const priceBefore = readFileSync(pricePath, 'utf8');
    const first = run();
    const second = run();
    const priceAfter = readFileSync(pricePath, 'utf8');
    const expected = {
      status: 0,
      lines: ['caught: tax is dropped', '1 of 1 caught'],
    };
    expect([first, second, priceAfter]).toEqual([
      expected,
      expected,
      priceBefore,
    ]);
  });
});
