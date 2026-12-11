const { spawn, spawnSync } = require('child_process');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, dirname, join } = require('path');
const { ADAPTER, RECORDER } = require('./support/repo');

// Real jest processes on one temp git root: a run's events must survive another run starting,
// finishing and cleaning up, which no reporter object in this process can show.
const tempDir = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
const gitRoot = (prefix) => {
  const dir = tempDir(prefix);
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
};
const scratch = tempDir('runs-scratch-');
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// The run this suite belongs to hands its own events folder to its tests; a child jest must never
// inherit it, or its tests would write into this suite's run.
const cleanEnv = (extra) => {
  const env = { ...process.env };
  for (const name of [
    'RECEIPTS_ROOT',
    'ATTEST_ROOT',
    'ATTEST_EVENTS',
    'ATTEST_RECEIPT_KEY',
    'ATTEST_RECEIPT_KEY_FILE',
  ])
    delete env[name];
  return { ...env, ...extra };
};

// A fresh cache per run: no shared state between the two jest processes, and no timings, so
// --maxWorkers=2 really starts workers instead of running in band.
const jestArgs = (root, args) => [
  require.resolve('jest/bin/jest'),
  '--config',
  JSON.stringify({
    rootDir: root,
    testEnvironment: 'node',
    setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
    reporters: ['default', join(ADAPTER, 'reporter.cjs')],
    cacheDirectory: mkdtempSync(join(scratch, 'cache-')),
  }),
  ...args,
];

const runJest = (root, { args = ['--runInBand'], env = {} } = {}) => {
  const run = spawnSync(process.execPath, jestArgs(root, args), {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: cleanEnv(env),
  });
  return {
    pid: run.pid,
    status: run.status,
    output: `${run.stdout}${run.stderr}`,
  };
};

const startJest = (root, { args = ['--runInBand'], env = {} } = {}) => {
  const child = spawn(process.execPath, jestArgs(root, args), {
    cwd: root,
    env: cleanEnv(env),
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  let ended = false;
  const done = new Promise((resolve) =>
    child.on('close', (status) => {
      ended = true;
      resolve({ pid: child.pid, status, output });
    }),
  );
  return { child, done, ended: () => ended, output: () => output };
};

// Waits on a file the other process writes: a handshake, never a sleep standing in for one.
const appears = async (file, run) => {
  while (!existsSync(file)) {
    if (run.ended())
      throw new Error(
        `jest ended before ${basename(file)} appeared. jest said:\n${run.output()}`,
      );
    await new Promise((r) => setTimeout(r, 25));
  }
};

const events = (root) => join(root, '.receipts', 'events');
const lines = (output) => output.split('\n').map((line) => line.trim());
const summary = (output) => /Tests:.*$/m.exec(output)?.[0];

const receiptsOf = (root, output) => {
  const file = join(root, '.receipts', 'receipts.json');
  if (!existsSync(file))
    throw new Error(
      `jest left no receipts.json in ${root}. jest said:\n${output}`,
    );
  return JSON.parse(readFileSync(file, 'utf8')).files;
};

// Every entry under a folder: a file maps to its bytes, a folder to '<dir>'.
const treeUnder = (dir) => {
  const out = {};
  const walk = (at, prefix) => {
    for (const name of readdirSync(at).sort()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (statSync(join(at, name)).isDirectory()) {
        out[rel] = '<dir>';
        walk(join(at, name), rel);
      } else out[rel] = readFileSync(join(at, name), 'utf8');
    }
  };
  if (existsSync(dir)) walk(dir, '');
  return out;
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

const runFolderName = (pid) => new RegExp(`^jest-${pid}-[0-9a-f]{8}$`);

// Events of other runs for the very tests these runs make, with a count neither run makes. Folders
// named to sort before and after any real run folder, and flat files from an older adapter, so a
// reporter that reads anything beyond its own folder shows 7 whichever event it lets win.
const DECOYS = [
  '0.jsonl',
  'zzzz.jsonl',
  'jest-0-dead/0.jsonl',
  'jest-999999-dead/999999.jsonl',
];
const seedDecoys = (root, tests) => {
  const body = tests
    .map(
      ([file, title]) =>
        `${JSON.stringify({
          testPath: join(root, file),
          fullName: title,
          names: [title],
          assertions: 7,
          layers: ['database'],
        })}\n`,
    )
    .join('');
  for (const rel of DECOYS) {
    mkdirSync(dirname(join(events(root), rel)), { recursive: true });
    writeFileSync(join(events(root), rel), body);
  }
  return {
    '0.jsonl': body,
    'jest-0-dead': '<dir>',
    'jest-0-dead/0.jsonl': body,
    'jest-999999-dead': '<dir>',
    'jest-999999-dead/999999.jsonl': body,
    'zzzz.jsonl': body,
  };
};

const PRELUDE = `const { existsSync, writeFileSync } = require('fs');
const { join } = require('path');
const flags = process.env.RUN_FLAGS;
const side = process.env.RUN_SIDE;
const first = side === 'first';
const until = async (name) => {
  while (!existsSync(join(flags, name))) await new Promise((r) => setTimeout(r, 25));
};
`;

const CHECKS = `test('checks', () => {
  writeFileSync(join(flags, 'pid-same-' + side), String(process.pid));
  if (first) {
    globalThis.${RECORDER}('screen');
    expect(1).toBe(1);
    expect(2).toBe(2);
    expect(3).toBe(3);
  } else {
    globalThis.${RECORDER}('push');
    expect(1).toBe(1);
  }
});
`;

describe('two jest runs on one root, the second starting and finishing while the first is still running', () => {
  let root;
  let flags;
  let decoys;
  let firstRun;
  let secondRun;
  let afterSecond;
  let afterFirst;
  let first;

  beforeAll(async () => {
    root = gitRoot('runs-overlap-');
    flags = tempDir('runs-overlap-flags-');
    writeFileSync(
      join(root, 'same.test.js'),
      `${PRELUDE}${CHECKS}test('waits for the other run', async () => {
  if (!first) {
    expect(1).toBe(1);
    return;
  }
  writeFileSync(join(flags, 'ready'), '');
  await until('go');
  expect(1).toBe(1);
  expect(2).toBe(2);
}, 110000);
`,
    );
    decoys = seedDecoys(root, [
      ['same.test.js', 'checks'],
      ['same.test.js', 'waits for the other run'],
    ]);
    first = startJest(root, { env: { RUN_SIDE: 'first', RUN_FLAGS: flags } });
    await appears(join(flags, 'ready'), first);
    secondRun = await startJest(root, {
      env: { RUN_SIDE: 'second', RUN_FLAGS: flags },
    }).done;
    afterSecond = receiptsOf(root, secondRun.output)['same.test.js'];
    writeFileSync(join(flags, 'go'), '');
    firstRun = await first.done;
    afterFirst = receiptsOf(root, firstRun.output)['same.test.js'];
  }, 130000);

  afterAll(() => {
    if (first && !first.ended()) first.child.kill();
    rmSync(root, { recursive: true, force: true });
    rmSync(flags, { recursive: true, force: true });
  });

  it('keeps the real counts of the run whose tests were still running when the second run started and finished', () => {
    expect({
      status: firstRun.status,
      tests: afterFirst?.tests,
    }).toEqual({
      status: 0,
      tests: [
        passed('checks', 3, { layers: ['screen'] }),
        passed('waits for the other run', 2),
      ],
    });
  });

  it("gives each run's receipt only the checks and layers its own run made, never the other run's", () => {
    expect({
      second: { status: secondRun.status, tests: afterSecond?.tests },
      first: afterFirst?.tests,
    }).toEqual({
      second: {
        status: 0,
        tests: [
          passed('checks', 1, { layers: ['push'] }),
          passed('waits for the other run', 1),
        ],
      },
      first: [
        passed('checks', 3, { layers: ['screen'] }),
        passed('waits for the other run', 2),
      ],
    });
  });

  it("leaves the events of every other run in place, byte for byte, and removes each run's own", () => {
    expect(treeUnder(events(root))).toEqual(decoys);
  });
});

describe('two jest runs on one root, the first running its files in workers', () => {
  let root;
  let flags;
  let decoys;
  let firstRun;
  let secondRun;
  let afterSecond;
  let afterFirst;
  let first;

  beforeAll(async () => {
    root = gitRoot('runs-workers-');
    flags = tempDir('runs-workers-flags-');
    writeFileSync(
      join(root, 'same.test.js'),
      `${PRELUDE}${CHECKS}afterAll(() => {
  if (first) writeFileSync(join(flags, 'checked'), '');
});
`,
    );
    writeFileSync(
      join(root, 'wait.test.js'),
      `${PRELUDE}test('waits for the other run', async () => {
  writeFileSync(join(flags, 'pid-wait-' + side), String(process.pid));
  if (!first) {
    expect(1).toBe(1);
    return;
  }
  await until('checked');
  writeFileSync(join(flags, 'ready'), '');
  await until('go');
  expect(1).toBe(1);
  expect(2).toBe(2);
}, 110000);
`,
    );
    decoys = seedDecoys(root, [
      ['same.test.js', 'checks'],
      ['wait.test.js', 'waits for the other run'],
    ]);
    first = startJest(root, {
      args: ['--maxWorkers=2'],
      env: { RUN_SIDE: 'first', RUN_FLAGS: flags },
    });
    await appears(join(flags, 'ready'), first);
    secondRun = await startJest(root, {
      env: { RUN_SIDE: 'second', RUN_FLAGS: flags },
    }).done;
    afterSecond = receiptsOf(root, secondRun.output);
    writeFileSync(join(flags, 'go'), '');
    firstRun = await first.done;
    afterFirst = receiptsOf(root, firstRun.output);
  }, 130000);

  afterAll(() => {
    if (first && !first.ended()) first.child.kill();
    rmSync(root, { recursive: true, force: true });
    rmSync(flags, { recursive: true, force: true });
  });

  it('keeps the real counts of tests that ran in workers while the second run started and finished', () => {
    const pidOf = (name) => readFileSync(join(flags, name), 'utf8');
    expect({
      status: firstRun.status,
      ranInWorkers:
        pidOf('pid-same-first') !== String(firstRun.pid) &&
        pidOf('pid-wait-first') !== String(firstRun.pid),
      same: afterFirst['same.test.js']?.tests,
      wait: afterFirst['wait.test.js']?.tests,
    }).toEqual({
      status: 0,
      ranInWorkers: true,
      same: [passed('checks', 3, { layers: ['screen'] })],
      wait: [passed('waits for the other run', 2)],
    });
  });

  it("gives the run that finished first only its own counts, while the workers' run still had events", () => {
    expect({
      status: secondRun.status,
      same: afterSecond['same.test.js']?.tests,
      wait: afterSecond['wait.test.js']?.tests,
    }).toEqual({
      status: 0,
      same: [passed('checks', 1, { layers: ['push'] })],
      wait: [passed('waits for the other run', 1)],
    });
  });

  it("leaves the events of every other run in place, byte for byte, and removes each run's own", () => {
    expect(treeUnder(events(root))).toEqual(decoys);
  });
});

describe('a jest run that finishes', () => {
  const LIVE = `${JSON.stringify({ testPath: '/elsewhere/a.test.js', fullName: 'live', names: ['live'], assertions: 4, layers: ['screen'] })}\n`;

  it.each([
    ['passed', {}, false, 0, 'Tests:       2 passed, 2 total'],
    [
      'failed',
      { RUN_FAIL: '1' },
      false,
      1,
      'Tests:       1 failed, 1 passed, 2 total',
    ],
    [
      'could not write its receipts',
      {},
      true,
      1,
      'Tests:       2 passed, 2 total',
    ],
  ])(
    "removes its own events and no other run's after a run that %s",
    (_label, env, brokenReceipts, status, tests) => {
      const root = gitRoot('runs-clean-');
      const flag = join(tempDir('runs-clean-flags-'), 'seen.json');
      try {
        mkdirSync(join(events(root), 'jest-4242-abcd'), { recursive: true });
        writeFileSync(join(events(root), 'jest-4242-abcd', '4242.jsonl'), LIVE);
        if (brokenReceipts)
          writeFileSync(
            join(root, '.receipts', 'receipts.json'),
            '{"files": {',
          );
        writeFileSync(
          join(root, 'home.test.js'),
          `const { existsSync, writeFileSync } = require('fs');
test('notes where its run keeps events', () => {
  const dir = process.env.ATTEST_EVENTS ?? '';
  writeFileSync(${JSON.stringify(flag)}, JSON.stringify({ dir, existed: dir !== '' && existsSync(dir) }));
  expect(1).toBe(1);
});
test('fails when asked to', () => {
  expect(process.env.RUN_FAIL === '1' ? 2 : 1).toBe(1);
});
`,
        );
        const run = runJest(root, { env });
        const seen = JSON.parse(readFileSync(flag, 'utf8'));
        expect({
          status: run.status,
          tests: summary(run.output),
          saidMalformed: lines(run.output).includes(
            'INVALID .receipts/receipts.json: malformed',
          ),
          runFolder: {
            parent: dirname(seen.dir),
            name: basename(seen.dir),
            existed: seen.existed,
          },
          events: treeUnder(events(root)),
        }).toEqual({
          status,
          tests,
          saidMalformed: brokenReceipts,
          runFolder: {
            parent: events(root),
            name: expect.stringMatching(runFolderName(run.pid)),
            existed: true,
          },
          events: {
            'jest-4242-abcd': '<dir>',
            'jest-4242-abcd/4242.jsonl': LIVE,
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(dirname(flag), { recursive: true, force: true });
      }
    },
    130000,
  );
});

describe('a jest run whose events are removed before it finishes', () => {
  const KEPT = JSON.stringify({
    files: {
      'kept.test.js': {
        sha1: 'kept-sha',
        tree: 'kept-tree',
        tests: [passed('untouched', 5, { layers: ['database'] })],
      },
    },
  });
  let root;
  let flag;
  let run;

  beforeAll(() => {
    root = gitRoot('runs-gone-');
    flag = join(tempDir('runs-gone-flags-'), 'dir.txt');
    mkdirSync(join(root, '.receipts'));
    writeFileSync(join(root, '.receipts', 'receipts.json'), KEPT);
    writeFileSync(
      join(root, 'gone.test.js'),
      `const { rmSync, writeFileSync } = require('fs');
const events = ${JSON.stringify(`${events(root)}/`)};
test('removes the events of its own run', () => {
  const dir = process.env.ATTEST_EVENTS ?? '';
  writeFileSync(${JSON.stringify(flag)}, dir);
  if (!dir.startsWith(events)) throw new Error('no events folder of this run to remove: ' + dir);
  rmSync(dir, { recursive: true, force: true });
  expect(1).toBe(1);
});
test('runs after the events were removed', () => {
  expect(1).toBe(1);
});
`,
    );
    run = runJest(root);
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(dirname(flag), { recursive: true, force: true });
  });

  it('fails the run, says its events were removed, and leaves the receipts as they were', () => {
    const name = basename(readFileSync(flag, 'utf8'));
    expect({
      name,
      said: lines(run.output).includes(
        `INVALID .receipts/events/${name}: removed before the run finished`,
      ),
      failed: run.status !== 0,
      tests: summary(run.output),
      receipts: readFileSync(join(root, '.receipts', 'receipts.json'), 'utf8'),
    }).toEqual({
      name: expect.stringMatching(runFolderName(run.pid)),
      said: true,
      failed: true,
      tests: 'Tests:       2 passed, 2 total',
      receipts: KEPT,
    });
  });
});

describe('a jest run whose events folder turns into a file mid-run', () => {
  let root;
  let flag;
  let run;

  beforeAll(() => {
    root = gitRoot('runs-notdir-');
    flag = join(tempDir('runs-notdir-flags-'), 'dir.txt');
    writeFileSync(
      join(root, 'notdir.test.js'),
      `const { mkdirSync, rmSync, writeFileSync } = require('fs');
const events = ${JSON.stringify(`${events(root)}/`)};
const own = () => {
  const dir = process.env.ATTEST_EVENTS ?? '';
  if (!dir.startsWith(events)) throw new Error('no events folder of this run: ' + dir);
  return dir;
};
test('turns its events folder into a file', () => {
  writeFileSync(${JSON.stringify(flag)}, own());
  rmSync(own(), { recursive: true, force: true });
  writeFileSync(own(), 'not a folder');
  expect(1).toBe(1);
  expect(2).toBe(2);
});
test('gives the folder back', () => {
  rmSync(own(), { force: true });
  mkdirSync(own());
  expect(1).toBe(1);
});
`,
    );
    run = runJest(root);
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(dirname(flag), { recursive: true, force: true });
  });

  it('fails the run with the reason the check could not be saved, instead of showing the test passed with 0 checks', () => {
    const dir = readFileSync(flag, 'utf8');
    const file = join(root, '.receipts', 'receipts.json');
    const tests = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')).files['notdir.test.js']
          ?.tests ?? [])
      : [];
    expect({
      failed: run.status !== 0,
      said: lines(run.output).includes(
        `ENOTDIR: not a directory, open '${join(dir, `${run.pid}.jsonl`)}'`,
      ),
      passedWithNoChecks: tests
        .filter((t) => t.status === 'passed' && t.assertions === 0)
        .map((t) => t.title),
    }).toEqual({ failed: true, said: true, passedWithNoChecks: [] });
  });
});

describe('a jest run given RECEIPTS_ROOT as a relative path', () => {
  let root;
  let elsewhere;
  let flag;
  let run;
  let files;

  beforeAll(() => {
    root = gitRoot('runs-relative-');
    elsewhere = tempDir('runs-relative-cwd-');
    flag = join(elsewhere, 'dir.txt');
    writeFileSync(
      join(root, 'moves.test.js'),
      `const { writeFileSync } = require('fs');
const start = process.cwd();
afterAll(() => process.chdir(start));
test('checks after moving to another folder', () => {
  writeFileSync(${JSON.stringify(flag)}, process.env.ATTEST_EVENTS ?? '');
  process.chdir(${JSON.stringify(elsewhere)});
  expect(1).toBe(1);
  expect(2).toBe(2);
});
`,
    );
    run = runJest(root, { env: { RECEIPTS_ROOT: '.' } });
    files = receiptsOf(root, run.output);
  }, 130000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('hands its tests the events folder as an absolute path, so their checks land wherever a test moves to', () => {
    const dir = readFileSync(flag, 'utf8');
    expect({
      status: run.status,
      parent: dirname(dir),
      name: basename(dir),
      tests: files['moves.test.js']?.tests,
      strayEvents: existsSync(join(elsewhere, '.receipts')),
    }).toEqual({
      status: 0,
      parent: events(root),
      name: expect.stringMatching(runFolderName(run.pid)),
      tests: [passed('checks after moving to another folder', 2)],
      strayEvents: false,
    });
  });
});

const describeRunInTest = (label, args, ran) =>
  describe(`a test that starts a reporter run of its own, ${label}`, () => {
    let root;
    let other;
    let order;
    let run;
    let files;

    beforeAll(() => {
      root = gitRoot('runs-inner-');
      other = gitRoot('runs-inner-other-');
      order = join(tempDir('runs-inner-flags-'), 'order.txt');
      writeFileSync(
        join(root, 'builds.test.js'),
        `const { appendFileSync } = require('fs');
const Reporter = require(${JSON.stringify(join(ADAPTER, 'reporter.cjs'))});
const note = (title) => appendFileSync(${JSON.stringify(order)}, process.pid + ' ' + title + '\\n');
test('starts a run of its own', async () => {
  note('starts a run of its own');
  const inner = new Reporter({ rootDir: ${JSON.stringify(other)} }, {});
  await inner.onRunStart({ numTotalTestSuites: 0 }, { estimatedTime: 0, showStatus: false });
  await inner.onRunComplete(new Set(), { testResults: [] });
  expect(1).toBe(1);
  expect(2).toBe(2);
});
test('runs after it in the same file', () => {
  note('runs after it in the same file');
  expect(1).toBe(1);
  expect(2).toBe(2);
  expect(3).toBe(3);
});
`,
      );
      writeFileSync(
        join(root, 'later.test.js'),
        `test('runs in a later file', () => {
  require('fs').appendFileSync(${JSON.stringify(order)}, process.pid + ' runs in a later file\\n');
  expect(1).toBe(1);
});
`,
      );
      run = runJest(root, { args });
      files = receiptsOf(root, run.output);
    }, 130000);

    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
      rmSync(dirname(order), { recursive: true, force: true });
    });

    it("keeps its own checks, and every later test's, in the run they belong to, and leaves nothing of that run in the other root", () => {
      const noted = readFileSync(order, 'utf8')
        .trim()
        .split('\n')
        .map((line) => {
          const [pid, ...title] = line.split(' ');
          return {
            inReporterProcess: pid === String(run.pid),
            title: title.join(' '),
          };
        });
      expect({
        status: run.status,
        ran: ran(noted),
        builds: files['builds.test.js']?.tests,
        later: files['later.test.js']?.tests,
        otherFiles: Object.entries(treeUnder(join(other, '.receipts'))).filter(
          ([, bytes]) => bytes !== '<dir>',
        ),
      }).toEqual({
        status: 0,
        ran: true,
        builds: [
          passed('starts a run of its own', 2),
          passed('runs after it in the same file', 3),
        ],
        later: [passed('runs in a later file', 1)],
        otherFiles: [
          ['attest-versions.json', '{}'],
          ['receipts.json', JSON.stringify({ files: {} })],
        ],
      });
    });
  });

describeRunInTest(
  'in one process',
  ['--runInBand'],
  (noted) =>
    JSON.stringify(noted) ===
    JSON.stringify([
      { inReporterProcess: true, title: 'starts a run of its own' },
      { inReporterProcess: true, title: 'runs after it in the same file' },
      { inReporterProcess: true, title: 'runs in a later file' },
    ]),
);

describeRunInTest(
  'in workers',
  ['--maxWorkers=2'],
  (noted) => noted.length === 3 && noted.every((n) => !n.inReporterProcess),
);
