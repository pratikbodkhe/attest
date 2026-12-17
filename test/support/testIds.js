const { gateRepo } = require('./gateRepo');

const AXES = [
  'unknown-state',
  'two-writers',
  'offline-interrupted',
  'many-screens',
  'day-boundary',
];

const hostileAxes = (ids = AXES) =>
  ids.map((id) => ({ id, question: `q ${id}` }));
const tagged = (id, text) => `[${id}] ${text}`;
const sourceOf = (titles) =>
  titles
    .map((title) => `test('${title}', () => {\n  expect(1).toBe(1);\n});\n`)
    .join('\n');
const receiptOf = (...titles) => titles.map((title) => ({ title }));
const waiver = { selector: 'src/price.js#withTax', why: 'checked by hand' };

const jestFile = (titles) => ({
  source: sourceOf(titles),
  tests: receiptOf(...titles),
});

const pytestTest = (name, extra = {}) => ({
  suites: ['TestTax'],
  name,
  outcome: 'passed',
  failure: null,
  xfail: false,
  assertions: 1,
  ...extra,
});

const swiftTest = (name, extra = {}) => ({
  suites: ['PriceTests'],
  suiteNames: ['PriceTests'],
  name,
  displayName: null,
  outcome: 'passed',
  failure: null,
  assertions: null,
  ...extra,
});

const priceSpec = ({ testFiles, axes = [], cases = {} } = {}) => {
  const all = {
    'R:tax': { sees: 'the price with tax' },
    ...Object.fromEntries(
      axes.map((id) => [`X:${id}`, { sees: `what the person sees for ${id}` }]),
    ),
  };
  for (const [id, spec] of Object.entries(cases))
    all[id] = { ...all[id], ...spec };
  return {
    feature: 'prices',
    tier: 'T3',
    status: 'done',
    rules: [{ id: 'tax', ears: 'THE app SHALL add tax to a price' }],
    ...(testFiles ? { testFiles } : {}),
    cases: all,
  };
};

// A prices project the gate judges: the spec's testFiles hold receipts written the way the reporter writes them.
const priceRepo = ({ testFiles, axes = [], cases = {}, files = {} } = {}) => {
  const repo = gateRepo({ axes: hostileAxes(axes) });
  repo.writeSpec(priceSpec({ testFiles, axes, cases }), 'prices.json');
  for (const [file, { source, tests }] of Object.entries(files))
    repo.put(file, source, tests);
  return repo;
};

module.exports = {
  AXES,
  hostileAxes,
  jestFile,
  priceRepo,
  priceSpec,
  pytestTest,
  receiptOf,
  sourceOf,
  swiftTest,
  tagged,
  waiver,
};
