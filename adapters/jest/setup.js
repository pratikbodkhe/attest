const { createHash } = require('crypto');
const { appendFileSync, copyFileSync, mkdirSync, readFileSync } = require('fs');
const { createRequire } = require('module');
const { join } = require('path');

// Only what happens while a test function runs counts: hooks, module load and late async work do not.
// Tests that run at the same time cannot tell their recordings apart, so overlap voids both.
const running = new Map();
const projectRoot = process.env.ATTEST_ROOT ?? process.env.RECEIPTS_ROOT;
if (!projectRoot)
  throw new Error(
    'attest: add tools/attest/adapters/jest/reporter.cjs to jest reporters',
  );
const mockWindow = () => {
  const [only] = running.size === 1 ? [...running.values()] : [];
  return only && !only.tainted ? only : undefined;
};

Object.defineProperty(globalThis, '__recordReceipt', {
  value: (layer) => void mockWindow()?.layers.add(layer),
});
// Evidence is what a test saw, for the person to read in attest report: a value as text, or a
// screenshot ({ image: path }), copied by content under .receipts/evidence. Like layers, it counts
// only from inside the test function, and overlapping tests record none.
const MAX_TEXT = 2000;
Object.defineProperty(globalThis, '__attestEvidence', {
  value: (label, value) => {
    const window = mockWindow();
    if (!window || typeof label !== 'string') return;
    if (value && typeof value === 'object' && typeof value.image === 'string') {
      const bytes = readFileSync(value.image);
      const name = `${createHash('sha1').update(bytes).digest('hex')}.png`;
      const dir = join(
        process.env.RECEIPTS_ROOT ?? projectRoot,
        '.receipts',
        'evidence',
      );
      mkdirSync(dir, { recursive: true });
      copyFileSync(value.image, join(dir, name));
      window.evidence.push({ label, image: `evidence/${name}` });
    } else {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      window.evidence.push({ label, text: String(text).slice(0, MAX_TEXT) });
    }
  },
});
Object.defineProperty(globalThis, '__receiptLayers', {
  value: () => [...(mockWindow()?.layers ?? [])].sort(),
});

globalThis[Symbol.for('EVENT_HANDLERS')].push(({ name, test }) => {
  if (!test) return;
  if (name === 'test_fn_start') {
    const overlap = running.size > 0;
    for (const w of running.values()) w.tainted = true;
    running.set(test, {
      layers: new Set(),
      evidence: [],
      baseline: expect.getState().assertionCalls,
      tainted: overlap,
    });
    return;
  }
  const window = running.get(test);
  if (!window || (name !== 'test_fn_success' && name !== 'test_fn_failure'))
    return;
  const names = [test.name];
  for (let at = test.parent; at?.parent; at = at.parent) names.unshift(at.name);
  const dir = join(
    process.env.RECEIPTS_ROOT ?? projectRoot,
    '.receipts',
    'events',
  );
  mkdirSync(dir, { recursive: true });
  appendFileSync(
    join(dir, `${process.pid}.jsonl`),
    `${JSON.stringify({
      testPath: expect.getState().testPath,
      fullName: names.join(' '),
      names,
      assertions: window.tainted
        ? 0
        : expect.getState().assertionCalls - window.baseline,
      layers: window.tainted ? [] : [...window.layers].sort(),
      evidence: window.tainted ? [] : window.evidence,
    })}\n`,
  );
  running.delete(test);
});

let fastCheck;
try {
  fastCheck = createRequire(join(projectRoot, 'attest')).resolve('fast-check');
} catch {}

if (fastCheck)
  jest.doMock(fastCheck, () => {
    const actual = jest.requireActual(fastCheck);
    const assert = (property, params) => {
      const window = mockWindow();
      const finish = (details) => {
        if (details.failed)
          throw new Error(actual.defaultReportMessage(details));
        if (details.numRuns > 0 && window && window === mockWindow())
          globalThis.__recordReceipt('invariant');
      };
      const details = actual.check(property, params);
      return details?.then
        ? details.then(async (d) => {
            if (d.failed)
              throw new Error(await actual.asyncDefaultReportMessage(d));
            finish(d);
          })
        : finish(details);
    };
    return {
      ...actual,
      __esModule: true,
      assert,
      default: { ...actual.default, assert },
    };
  });
