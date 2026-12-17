// spec/features/pinned-run.json case R:version-signed: each file entry in receipts.json carries,
// under the receipt key's signature, the attest version that wrote it (plus the pinned commit in a
// pinned project), no attest-versions.json file is written or read, and the gate treats an entry
// with no version, a wrong-type version or another version as proof from another attest: NOT RUN,
// or UNSIGNED RECEIPTS when the version was changed by hand under a receipt key. Never a pass,
// never INVALID.
const { spawnSync } = require('child_process');
const { existsSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { join } = require('path');
const { signatureOf, stampOf } = require('../core/receipts.cjs');
const {
  DARWIN,
  KEY,
  LINUX,
  LOCK,
  REF,
  lockSpec,
  needsRepo,
} = require('./support/needs');
const pythonSide = require('./support/pytest');
const { pluginCopy } = require('./support/plugin');

jest.setTimeout(300000);

const made = [];
const track = (dir) => (made.push(dir), dir);
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const copies = {};
beforeAll(() => {
  copies['0.5.0'] = track(pluginCopy('0.5.0'));
  copies['0.6.0'] = track(pluginCopy('0.6.0'));
}, 120000);

const PIN_COMMIT = 'a'.repeat(40);
const TOTALS = 'tests/test_totals.py';
const NAMES = 'tests/test_names.py';
const GPU = 'tests/test_gpu.py';
const SKIPPED_GPU = [
  'import pytest',
  '',
  'cupy = pytest.importorskip("cupy")',
  '',
  '',
  'def test_kernel():',
  '    assert cupy.ready()',
  '',
].join('\n');
const ADDS_REF = `${TOTALS} > TestTotals > test_adds`;
const FREE_REF = `${TOTALS} > test_free`;
const KERNEL_REF = `${GPU} > test_kernel`;

// The writers file attest 0.6.0 kept the versions in, beside the receipts. Nothing may read it.
const writersFile = (dir) => join(dir, '.receipts', 'attest-versions.json');

const inherit = (plugin, cwd, args, env) => {
  const out = spawnSync(process.execPath, [join(plugin, 'cli.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 300000,
    env,
  });
  return {
    status: out.status,
    lines: `${out.stdout ?? ''}${out.stderr ?? ''}`
      .split('\n')
      .filter((l) => l.trim()),
  };
};
const pyEnv = (extra = {}) => pythonSide.pyEnv(extra);
const pytest = (dir, plugin, args = [], extra = {}) =>
  inherit(plugin, dir, ['run', '--', 'pytest', ...args], pyEnv(extra));
const gate = (dir, plugin, extra = {}) =>
  inherit(plugin, dir, ['gate'], pyEnv(extra));

// One machine stand-in for the needs tests, as test/needs.test.js writes them.
const at = (machine, test = {}) => ({ machine, tests: [test] });
const SKIPPED = { status: 'skipped' };
const UNLOCK = 'test/unlock.test.js';
const UNLOCK_REF = `${UNLOCK} > unlocks the file`;
const proven = (conditions, runs) =>
  `PROVEN NOWHERE chflags R:locked ${REF}: needs ${conditions}, and no run on such a machine passed it (${runs})`;
const notRun = (feature, id, ref) =>
  `NOT RUN ${feature} ${id} ${ref}: run npm test`;
const BOTH_NOT_RUN = [
  pythonSide.notRun('totals', 'R:adds', ADDS_REF),
  pythonSide.notRun('totals', 'R:free', FREE_REF),
];

test('each file entry in receipts.json holds the attest version and pin that wrote it, and no attest-versions.json is written', () => {
  pythonSide.requirePytest();
  const runs = [
    {
      dir: track(pythonSide.pytestRepo()),
      plugin: copies['0.6.0'],
      stamp: '0.6.0',
    },
    {
      dir: track(
        pythonSide.pytestRepo(
          { '.': 'core' },
          {
            'attest.json': JSON.stringify({
              pin: { tag: 'v0.5.0', commit: PIN_COMMIT },
            }),
          },
        ),
      ),
      plugin: copies['0.5.0'],
      stamp: `0.5.0 ${PIN_COMMIT}`,
    },
  ];
  for (const { dir, plugin } of runs) {
    expect(pytest(dir, plugin, [TOTALS, NAMES]).status).toBe(0);
  }
  for (const { dir, stamp } of runs) {
    const files = pythonSide.receiptsOf(dir);
    expect({
      [TOTALS]: files[TOTALS].attest,
      [NAMES]: files[NAMES].attest,
    }).toEqual({ [TOTALS]: stamp, [NAMES]: stamp });
    expect(existsSync(writersFile(dir))).toBe(false);
  }
});

test('with a receipt key, a file entry whose version was changed by hand is UNSIGNED RECEIPTS', () => {
  pythonSide.requirePytest();
  const dir = track(pythonSide.pytestRepo());
  const withKey = { ATTEST_RECEIPT_KEY: KEY };
  expect(pytest(dir, copies['0.6.0'], [TOTALS, NAMES], withKey).status).toBe(0);
  pythonSide.writeGateSpec(dir, { adds: ADDS_REF });
  const untouched = gate(dir, copies['0.6.0'], withKey);
  expect({
    status: untouched.status,
    unsigned: untouched.lines.filter((l) => l.startsWith('UNSIGNED')),
  }).toEqual({ status: 0, unsigned: [] });
  const changed = JSON.parse(
    readFileSync(pythonSide.receiptsFile(dir), 'utf8'),
  );
  changed.files[TOTALS].attest = '9.9.9';
  writeFileSync(pythonSide.receiptsFile(dir), JSON.stringify(changed));
  const out = gate(dir, copies['0.6.0'], withKey);
  expect({
    status: out.status,
    said: out.lines.filter((l) => l.startsWith('UNSIGNED')),
  }).toEqual({
    status: 1,
    said: [
      `UNSIGNED RECEIPTS ${pythonSide.RECEIPTS_PATH}: not signed with the receipt key, so a test run did not write it`,
    ],
  });
});

test('with a receipt key, an old attest-versions.json edited to the running version or deleted never turns NOT RUN into a pass', () => {
  pythonSide.requirePytest();
  const dir = track(pythonSide.pytestRepo());
  const withKey = { ATTEST_RECEIPT_KEY: KEY };
  expect(pytest(dir, copies['0.5.0'], [TOTALS, NAMES], withKey).status).toBe(0);
  pythonSide.writeGateSpec(dir, { adds: ADDS_REF, free: FREE_REF });
  const files = pythonSide.receiptsOf(dir);
  for (const entry of Object.values(files)) delete entry.attest;
  writeFileSync(
    join(dir, '.receipts', 'receipts.json'),
    JSON.stringify({ files, sig: signatureOf(KEY, files) }),
  );
  expect(gate(dir, copies['0.6.0'], withKey)).toEqual({
    status: 1,
    lines: BOTH_NOT_RUN,
  });
  writeFileSync(
    writersFile(dir),
    JSON.stringify(
      Object.fromEntries(
        Object.keys(pythonSide.receiptsOf(dir)).map((name) => [name, '0.6.0']),
      ),
    ),
  );
  const edited = readFileSync(writersFile(dir));
  expect(gate(dir, copies['0.6.0'], withKey)).toEqual({
    status: 1,
    lines: BOTH_NOT_RUN,
  });
  expect(readFileSync(writersFile(dir))).toEqual(edited);
  rmSync(writersFile(dir));
  expect(gate(dir, copies['0.6.0'], withKey)).toEqual({
    status: 1,
    lines: BOTH_NOT_RUN,
  });
  expect(existsSync(writersFile(dir))).toBe(false);
});

test('receipts in the 0.6.0 layout, with the versions in attest-versions.json, show NOT RUN and never INVALID', () => {
  pythonSide.requirePytest();
  const dir = track(pythonSide.pytestRepo());
  expect(pytest(dir, copies['0.5.0'], [TOTALS, NAMES]).status).toBe(0);
  pythonSide.writeGateSpec(dir, { adds: ADDS_REF, free: FREE_REF });
  const written = JSON.parse(
    readFileSync(pythonSide.receiptsFile(dir), 'utf8'),
  );
  for (const entry of Object.values(written.files)) delete entry.attest;
  writeFileSync(pythonSide.receiptsFile(dir), JSON.stringify(written));
  writeFileSync(
    writersFile(dir),
    JSON.stringify(
      Object.fromEntries(
        Object.keys(written.files).map((name) => [name, '0.5.0']),
      ),
    ),
  );
  const out = gate(dir, copies['0.6.0']);
  expect({
    status: out.status,
    said: pythonSide.attestSaid(out.lines),
  }).toEqual({ status: 1, said: BOTH_NOT_RUN });
  expect(out.lines.filter((l) => l.startsWith('INVALID'))).toEqual([]);
});

test('a file pytest skipped as a whole records the attest version and still shows as skipped', () => {
  pythonSide.requirePytest();
  const dir = track(
    pythonSide.pytestRepo({ '.': 'core' }, { [GPU]: SKIPPED_GPU }),
  );
  expect(pytest(dir, copies['0.5.0']).status).toBe(0);
  pythonSide.writeGateSpec(dir, { kernel: KERNEL_REF });
  expect(pythonSide.attestSaid(gate(dir, copies['0.5.0']).lines)).toEqual([
    pythonSide.skippedFile('totals', 'R:kernel', KERNEL_REF),
  ]);
  const files = pythonSide.receiptsOf(dir);
  expect({
    skipped: files[GPU]?.skipped,
    tests: files[GPU]?.tests,
    attest: files[GPU]?.attest,
  }).toEqual({ skipped: true, tests: [], attest: '0.5.0' });
  expect(files[TOTALS].attest).toBe('0.5.0');
  expect(files[NAMES].attest).toBe('0.5.0');
});

test('a version of the wrong type in a file entry is NOT RUN', () => {
  const repo = needsRepo();
  repo.put(
    UNLOCK,
    "test('unlocks the file', () => {\n  expect(2).toBe(2);\n});\n",
  );
  repo.writeSpec(
    lockSpec([], {
      rules: [
        { id: 'locked', ears: 'THE app SHALL lock the file' },
        { id: 'unlocked', ears: 'THE app SHALL lock two files' },
      ],
      cases: {
        'R:locked': { sees: 'the file is locked', tests: [REF] },
        'R:unlocked': { sees: 'the file is unlocked', tests: [UNLOCK_REF] },
      },
    }),
  );
  repo.receipts({
    [LOCK]: { ...repo.entry(at(DARWIN)), attest: 5 },
    [UNLOCK]: {
      ...repo.entry({
        file: UNLOCK,
        machine: DARWIN,
        tests: [{ title: 'unlocks the file' }],
      }),
      attest: {},
    },
  });
  const out = repo.gate();
  expect(out).toEqual({
    status: 1,
    lines: [
      notRun('chflags', 'R:locked', REF),
      notRun('chflags', 'R:unlocked', UNLOCK_REF),
    ],
  });
  expect(out.lines.filter((l) => l.startsWith('INVALID'))).toEqual([]);
});

test("a job's receipt written by another attest version proves no needs test", () => {
  const repo = needsRepo();
  repo.writeSpec(
    lockSpec([{ test: REF, needs: ['darwin'] }], {
      status: 'done',
    }),
  );
  const local = {
    ...repo.entry(at(LINUX, SKIPPED)),
    attest: stampOf(repo.dir),
  };
  repo.receipts({ [LOCK]: local });
  repo.job('macos-22', {
    [LOCK]: { ...repo.entry(at(DARWIN)), attest: '0.4.0' },
  });
  expect(repo.gate(['--merge'])).toEqual({
    status: 1,
    lines: [
      proven(
        'darwin',
        'this run: linux node 22, needs not met; macos-22: darwin node 22, another attest version',
      ),
    ],
  });
});
