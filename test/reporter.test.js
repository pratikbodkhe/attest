const { spawnSync } = require('child_process');
const {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, join } = require('path');
const { ADAPTER, sha1, treeOf } = require('./support/repo');

const MACHINE = { os: process.platform, node: process.versions.node };
const ATTEST = require('../package.json').version;

const ABC_SHA1 = 'a9993e364706816aba3e25717850c26c9cd0d89d';

// The reporter under test tells its own jest run where events go; this suite's own run must keep
// writing its events to attest's root, or its receipts would land in the temp repo.
const reporterFor = (rootDir) => {
  const own = process.env.ATTEST_ROOT;
  const Reporter = require(join(ADAPTER, 'reporter.cjs'));
  const made = new Reporter({ rootDir }, {});
  if (own === undefined) delete process.env.ATTEST_ROOT;
  else process.env.ATTEST_ROOT = own;
  return made;
};

describe('the jest adapter reporter', () => {
  let root;
  let reporter;
  const events = () => join(root, '.receipts', 'events');
  const receiptsFile = () => join(root, '.receipts', 'receipts.json');

  const put = (file, source) => {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), source);
    spawnSync('git', ['add', '--', file], { cwd: root });
    return join(root, file);
  };

  // The folder this reporter's run made for its own events, found on disk (never through
  // process.env, which may still name the folder of the run this suite belongs to).
  const runFolder = () => {
    const mine = (existsSync(events()) ? readdirSync(events()) : []).filter(
      (name) => name.startsWith(`jest-${process.pid}-`),
    );
    if (mine.length !== 1)
      throw new Error(
        `expected one events folder of this run in ${events()}, found ${JSON.stringify(mine)}`,
      );
    return join(events(), mine[0]);
  };

  const record = (name, list, dir = runFolder()) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, name),
      list.map((e) => JSON.stringify(e)).join('\n') + '\n',
    );
  };

  const complete = async (files) => {
    await reporter.onRunComplete(new Set(), {
      testResults: Object.entries(files).map(([file, results]) => ({
        testFilePath: join(root, file),
        testResults: results.map((r) => ({
          ...r,
          fullName: [...r.ancestorTitles, r.title].join(' '),
          failing: r.failing ?? false,
        })),
      })),
    });
    return JSON.parse(readFileSync(receiptsFile(), 'utf8'));
  };

  const start = async () => {
    await reporter.onRunStart(
      { numTotalTestSuites: 1 },
      { estimatedTime: 0, showStatus: false },
    );
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'receipts-'));
    spawnSync('git', ['init', '-q'], { cwd: root });
    reporter = reporterFor(root);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('starts every run with no events left from the run before', async () => {
    const leftover = {
      testPath: join(root, 'a.test.ts'),
      fullName: 'last week shows',
      names: ['last week shows'],
      assertions: 3,
      layers: ['screen'],
    };
    // Named to sort before and after this run's own folder, plus a flat file from an older adapter,
    // so reading any of them shows 3 whichever event wins.
    record('111.jsonl', [leftover], events());
    record('0.jsonl', [leftover], join(events(), 'jest-0-dead'));
    record('999999.jsonl', [leftover], join(events(), 'jest-999999-dead'));
    await start();
    const path = put('a.test.ts', 'abc');
    record(`${process.pid}.jsonl`, [
      {
        testPath: path,
        fullName: 'its own',
        names: ['its own'],
        assertions: 2,
        layers: ['push'],
      },
    ]);
    expect(
      await complete({
        'a.test.ts': [
          { title: 'last week shows', ancestorTitles: [], status: 'passed' },
          { title: 'its own', ancestorTitles: [], status: 'passed' },
        ],
      }),
    ).toEqual({
      files: {
        'a.test.ts': {
          sha1: ABC_SHA1,
          tree: treeOf(root),
          machine: MACHINE,
          attest: ATTEST,
          tests: [
            {
              title: 'last week shows',
              ancestors: [],
              status: 'passed',
              failing: false,
              assertions: 0,
              layers: [],
            },
            {
              title: 'its own',
              ancestors: [],
              status: 'passed',
              failing: false,
              assertions: 2,
              layers: ['push'],
            },
          ],
        },
      },
    });
  });

  it('removes, when a run starts, the events of other runs nothing has written to for 24 hours, and keeps every other run and every flat file', async () => {
    const hoursAgo = (hours) => Date.now() / 1000 - hours * 3600;
    const age = (rel, hours) =>
      utimesSync(join(events(), rel), hoursAgo(hours), hoursAgo(hours));
    const folder = (name, hours, files) => {
      mkdirSync(join(events(), name), { recursive: true });
      for (const [file, fileHours] of Object.entries(files)) {
        writeFileSync(join(events(), name, file), `${name}/${file}\n`);
        age(`${name}/${file}`, fileHours);
      }
      age(name, hours);
    };
    const flat = (name, hours) => {
      mkdirSync(events(), { recursive: true });
      writeFileSync(join(events(), name), `${name}\n`);
      age(name, hours);
    };
    folder('jest-101-aaaa', 25, { '101.jsonl': 25 });
    folder('jest-102-bbbb', 25, { '102.jsonl': 23 });
    folder('jest-103-cccc', 23, { '103.jsonl': 25 });
    folder('jest-104-dddd', 23, { '104.jsonl': 23 });
    folder('jest-105-eeee', 25, {});
    folder('xcode-107', 25, { '107.jsonl': 25 });
    flat('old.jsonl', 25);
    flat('jest-106-ffff.jsonl', 25);

    await start();
    const own = runFolder();
    const kept = readdirSync(events())
      .filter((name) => name !== basename(own))
      .sort();
    expect({
      kept,
      bytes: Object.fromEntries(
        kept.flatMap((name) =>
          name.endsWith('.jsonl')
            ? [[name, readFileSync(join(events(), name), 'utf8')]]
            : readdirSync(join(events(), name)).map((file) => [
                `${name}/${file}`,
                readFileSync(join(events(), name, file), 'utf8'),
              ]),
        ),
      ),
      handedToTests: process.env.ATTEST_EVENTS,
    }).toEqual({
      kept: [
        'jest-102-bbbb',
        'jest-103-cccc',
        'jest-104-dddd',
        'jest-106-ffff.jsonl',
        'old.jsonl',
        'xcode-107',
      ],
      bytes: {
        'jest-102-bbbb/102.jsonl': 'jest-102-bbbb/102.jsonl\n',
        'jest-103-cccc/103.jsonl': 'jest-103-cccc/103.jsonl\n',
        'jest-104-dddd/104.jsonl': 'jest-104-dddd/104.jsonl\n',
        'jest-106-ffff.jsonl': 'jest-106-ffff.jsonl\n',
        'old.jsonl': 'old.jsonl\n',
        'xcode-107/107.jsonl': 'xcode-107/107.jsonl\n',
      },
      handedToTests: own,
    });
  });

  it('replaces the receipts file whole, so a run already reading it reads the whole old file, and leaves no temp file', async () => {
    const before = JSON.stringify({
      files: {
        'test/db/kept.test.ts': {
          sha1: 'kept-sha',
          tests: [
            {
              title: 'untouched',
              ancestors: [],
              status: 'passed',
              failing: false,
              assertions: 5,
              layers: ['database'],
            },
          ],
        },
      },
    });
    mkdirSync(join(root, '.receipts'), { recursive: true });
    writeFileSync(receiptsFile(), before);
    await start();
    put('a.test.ts', 'abc');
    const reader = openSync(receiptsFile(), 'r');
    try {
      const after = await complete({
        'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
      });
      expect({
        readerSaw: readFileSync(reader, 'utf8'),
        nowHolds: Object.keys(after.files).sort(),
        besideIt: readdirSync(join(root, '.receipts'))
          .filter((name) => name !== 'events')
          .sort(),
      }).toEqual({
        readerSaw: before,
        nowHolds: ['a.test.ts', 'test/db/kept.test.ts'],
        besideIt: ['receipts.json'],
      });
    } finally {
      closeSync(reader);
    }
  });

  it('still removes its own events when finishing the run breaks with an error, and hands that error on', async () => {
    await start();
    const own = basename(runFolder());
    let thrown;
    try {
      await reporter.onRunComplete(new Set(), {
        get testResults() {
          throw new Error('the results could not be read');
        },
      });
    } catch (error) {
      thrown = error.message;
    }
    expect({
      thrown,
      left: (existsSync(events()) ? readdirSync(events()) : []).filter(
        (name) => name === own,
      ),
      receipts: existsSync(receiptsFile()),
    }).toEqual({
      thrown: 'the results could not be read',
      left: [],
      receipts: false,
    });
  });

  it('refuses to finish a run that never started: says so, fails the run and leaves the receipts as they were', async () => {
    const kept = JSON.stringify({
      files: { 'kept.test.ts': { sha1: 'kept-sha', tests: [] } },
    });
    mkdirSync(join(root, '.receipts'), { recursive: true });
    writeFileSync(receiptsFile(), kept);
    put('a.test.ts', 'abc');
    const said = jest.spyOn(console, 'error').mockImplementation(() => {});
    let thrown;
    try {
      try {
        await reporter.onRunComplete(new Set(), {
          testResults: [
            {
              testFilePath: join(root, 'a.test.ts'),
              testResults: [
                {
                  title: 't',
                  ancestorTitles: [],
                  fullName: 't',
                  status: 'passed',
                  failing: false,
                },
              ],
            },
          ],
        });
      } catch (error) {
        thrown = error.message;
      }
      const error = reporter.getLastError();
      expect({
        thrown,
        said: said.mock.calls,
        lastError: error && {
          path: error.invalidPath,
          message: error.message,
        },
        receipts: readFileSync(receiptsFile(), 'utf8'),
      }).toEqual({
        thrown: undefined,
        said: [['INVALID .receipts/events: the run never started']],
        lastError: {
          path: '.receipts/events',
          message: 'the run never started',
        },
        receipts: kept,
      });
    } finally {
      said.mockRestore();
    }
  });

  // No real disk lets a root user's rename fail after the temp file is written, so fs is swapped for
  // one whose rename fails like a full or cross-device disk; what is checked is what is left on disk.
  it('leaves no temp file and hands the error on when the receipts file cannot be replaced, and the old receipts stay', async () => {
    const before = JSON.stringify({
      files: { 'kept.test.ts': { sha1: 'kept-sha', tests: [] } },
    });
    mkdirSync(join(root, '.receipts'), { recursive: true });
    writeFileSync(receiptsFile(), before);
    let Reporter;
    jest.isolateModules(() => {
      jest.doMock('fs', () => ({
        ...jest.requireActual('fs'),
        renameSync: () => {
          throw Object.assign(
            new Error('EXDEV: cross-device link not permitted, rename'),
            { code: 'EXDEV' },
          );
        },
      }));
      Reporter = require(join(ADAPTER, 'reporter.cjs'));
    });
    jest.dontMock('fs');
    const own = process.env.ATTEST_ROOT;
    reporter = new Reporter({ rootDir: root }, {});
    if (own === undefined) delete process.env.ATTEST_ROOT;
    else process.env.ATTEST_ROOT = own;
    await start();
    put('a.test.ts', 'abc');
    let thrown;
    try {
      await reporter.onRunComplete(new Set(), {
        testResults: [
          {
            testFilePath: join(root, 'a.test.ts'),
            testResults: [
              {
                title: 't',
                ancestorTitles: [],
                fullName: 't',
                status: 'passed',
                failing: false,
              },
            ],
          },
        ],
      });
    } catch (error) {
      thrown = error.message;
    }
    expect({
      thrown,
      besideIt: readdirSync(join(root, '.receipts'))
        .filter((name) => name !== 'events')
        .sort(),
      receipts: readFileSync(receiptsFile(), 'utf8'),
    }).toEqual({
      thrown: 'EXDEV: cross-device link not permitted, rename',
      besideIt: ['receipts.json'],
      receipts: before,
    });
  });

  it('writes one receipt per test with what it recorded, and nothing for a test that recorded nothing', async () => {
    await start();
    const path = put('test/flows/home.flow.test.tsx', 'abc');
    record('222.jsonl', [
      {
        testPath: path,
        fullName: 'home last week shows',
        assertions: 2,
        layers: ['push', 'screen'],
      },
    ]);
    record('333.jsonl', [
      {
        testPath: path,
        fullName: 'home a red test',
        assertions: 1,
        layers: ['screen'],
      },
    ]);
    expect(
      await complete({
        'test/flows/home.flow.test.tsx': [
          {
            title: 'last week shows',
            ancestorTitles: ['home'],
            status: 'passed',
          },
          {
            title: 'a red test',
            ancestorTitles: ['home'],
            status: 'passed',
            failing: true,
          },
          { title: 'later', ancestorTitles: ['home'], status: 'todo' },
          { title: 'off', ancestorTitles: [], status: 'pending' },
          { title: 'broke', ancestorTitles: [], status: 'failed' },
        ],
      }),
    ).toEqual({
      files: {
        'test/flows/home.flow.test.tsx': {
          sha1: ABC_SHA1,
          tree: treeOf(root),
          machine: MACHINE,
          attest: ATTEST,
          tests: [
            {
              title: 'last week shows',
              ancestors: ['home'],
              status: 'passed',
              failing: false,
              assertions: 2,
              layers: ['push', 'screen'],
            },
            {
              title: 'a red test',
              ancestors: ['home'],
              status: 'passed',
              failing: true,
              assertions: 1,
              layers: ['screen'],
            },
            {
              title: 'later',
              ancestors: ['home'],
              status: 'todo',
              failing: false,
              assertions: 0,
              layers: [],
            },
            {
              title: 'off',
              ancestors: [],
              status: 'pending',
              failing: false,
              assertions: 0,
              layers: [],
            },
            {
              title: 'broke',
              ancestors: [],
              status: 'failed',
              failing: false,
              assertions: 0,
              layers: [],
            },
          ],
        },
      },
    });
  });

  it('matches each test to its own event by file and full name, never by the leaf title alone', async () => {
    await start();
    const a = put('a.test.ts', 'abc');
    const b = put('b.test.ts', 'abc');
    record('444.jsonl', [
      {
        testPath: a,
        fullName: 'year last week shows',
        assertions: 4,
        layers: ['invariant'],
      },
      {
        testPath: b,
        fullName: 'home last week shows',
        assertions: 9,
        layers: ['push'],
      },
    ]);
    const receipts = await complete({
      'a.test.ts': [
        {
          title: 'last week shows',
          ancestorTitles: ['home'],
          status: 'passed',
        },
        {
          title: 'last week shows',
          ancestorTitles: ['year'],
          status: 'passed',
        },
      ],
    });
    expect(
      receipts.files['a.test.ts'].tests.map((t) => [
        t.ancestors,
        t.assertions,
        t.layers,
      ]),
    ).toEqual([
      [['home'], 0, []],
      [['year'], 4, ['invariant']],
    ]);
    expect(Object.keys(receipts.files)).toEqual(['a.test.ts']);
  });

  it('stamps each file with the sha1 of its bytes at the end of the run', async () => {
    await start();
    put('a.test.ts', 'abc');
    put('b.test.ts', '');
    const receipts = await complete({
      'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
      'b.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
    });
    expect([
      receipts.files['a.test.ts'].sha1,
      receipts.files['b.test.ts'].sha1,
    ]).toEqual([ABC_SHA1, 'da39a3ee5e6b4b0d3255bfef95601890afd80709']);
  });

  it('keeps receipts of files this run did not touch and replaces those it ran', async () => {
    const kept = {
      sha1: 'kept-sha',
      tests: [
        {
          title: 'untouched',
          ancestors: [],
          status: 'passed',
          failing: false,
          assertions: 5,
          layers: ['database'],
        },
      ],
    };
    mkdirSync(join(root, '.receipts'), { recursive: true });
    writeFileSync(
      receiptsFile(),
      JSON.stringify({
        files: {
          'test/db/kept.test.ts': kept,
          'a.test.ts': {
            sha1: 'old-sha',
            tests: [
              {
                title: 'deleted since',
                ancestors: [],
                status: 'passed',
                failing: false,
                assertions: 1,
                layers: ['screen'],
              },
            ],
          },
        },
      }),
    );
    await start();
    put('a.test.ts', 'abc');
    expect(
      await complete({
        'a.test.ts': [{ title: 'new', ancestorTitles: [], status: 'failed' }],
      }),
    ).toEqual({
      files: {
        'test/db/kept.test.ts': kept,
        'a.test.ts': {
          sha1: ABC_SHA1,
          tree: treeOf(root),
          machine: MACHINE,
          attest: ATTEST,
          tests: [
            {
              title: 'new',
              ancestors: [],
              status: 'failed',
              failing: false,
              assertions: 0,
              layers: [],
            },
          ],
        },
      },
    });
  });

  it('stamps each file with a tree of every file git tracks, leaving out specs, docs, notes, receipts, untracked and ignored files', async () => {
    await start();
    put('a.test.ts', 'abc');
    put('.gitignore', 'scratch/\n');
    put('spec/features/x.json', '{}');
    put('docs/plan.json', '{}');
    put('notes.md', 'last week');
    put('lib/readme.txt', 'x');
    put('scratch/try.ts', 'export const y = 2;');
    mkdirSync(join(root, 'coverage'));
    writeFileSync(join(root, 'coverage', 'lcov.js'), 'var a = 1;');
    const receipts = await complete({
      'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
    });
    const line = (path, bytes) => `${path}\0${sha1(bytes)}\n`;
    expect(receipts.files['a.test.ts'].tree).toBe(
      sha1(
        line('.gitignore', 'scratch/\n') +
          line('a.test.ts', 'abc') +
          line('lib/readme.txt', 'x'),
      ),
    );
  });

  it('changes the tree when any tracked file changes, or a new one is added', async () => {
    await start();
    put('a.test.ts', 'abc');
    const first = (
      await complete({
        'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
      })
    ).files['a.test.ts'].tree;
    put('lib/streaks.ts', 'export const streakCount = 0;');
    await start();
    const second = (
      await complete({
        'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
      })
    ).files['a.test.ts'].tree;
    expect([first, second]).toEqual([
      '5a8115840e6d0eec2625aed76c5e1f4aa03a96b4',
      treeOf(root),
    ]);
    expect(second).not.toBe(first);
  });

  it('still writes receipts from every readable event when an events file has a torn line or is not JSON at all', async () => {
    await start();
    const path = put('a.test.ts', 'abc');
    writeFileSync(
      join(runFolder(), '555.jsonl'),
      JSON.stringify({
        testPath: path,
        fullName: 'kept',
        assertions: 2,
        layers: ['screen'],
      }) +
        '\n{"testPath": "' +
        path +
        '", "fullN',
    );
    writeFileSync(join(runFolder(), 'stray.log'), 'not json at all\n');
    record('666.jsonl', [
      {
        testPath: path,
        fullName: 'also kept',
        assertions: 1,
        layers: ['push'],
      },
    ]);
    const receipts = await complete({
      'a.test.ts': [
        { title: 'kept', ancestorTitles: [], status: 'passed' },
        { title: 'also kept', ancestorTitles: [], status: 'passed' },
        { title: 'torn', ancestorTitles: [], status: 'passed' },
      ],
    });
    expect(
      receipts.files['a.test.ts'].tests.map((t) => [
        t.title,
        t.assertions,
        t.layers,
      ]),
    ).toEqual([
      ['kept', 2, ['screen']],
      ['also kept', 1, ['push']],
      ['torn', 0, []],
    ]);
  });

  it('changes the tree when a snapshot is added or edited', async () => {
    put('a.test.ts', 'abc');
    const run = async () => {
      await start();
      return (
        await complete({
          'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
        })
      ).files['a.test.ts'].tree;
    };
    const before = await run();
    put('__snapshots__/a.test.ts.snap', 'exports[`t 1`] = `"last week"`;');
    const added = await run();
    put('__snapshots__/a.test.ts.snap', 'exports[`t 1`] = `"two years ago"`;');
    const edited = await run();
    expect(new Set([before, added, edited]).size).toBe(3);
    expect(edited).toBe(treeOf(root));
  });

  it.each([
    ['could not run at all', { testExecError: { message: 'boom' } }],
    [
      'failed outside its tests',
      { failureMessage: 'afterAll broke', numFailingTests: 0 },
    ],
  ])(
    'marks every test failed in a file that %s',
    async (_label, suiteError) => {
      await start();
      const path = put('a.test.ts', 'abc');
      record('777.jsonl', [
        { testPath: path, fullName: 'one', assertions: 1, layers: ['screen'] },
      ]);
      await reporter.onRunComplete(new Set(), {
        testResults: [
          {
            testFilePath: path,
            ...suiteError,
            testResults: [
              {
                title: 'one',
                ancestorTitles: [],
                fullName: 'one',
                status: 'passed',
                failing: false,
              },
              {
                title: 'two',
                ancestorTitles: [],
                fullName: 'two',
                status: 'passed',
                failing: false,
              },
            ],
          },
        ],
      });
      const { files } = JSON.parse(readFileSync(receiptsFile(), 'utf8'));
      expect(files['a.test.ts'].tests.map((t) => [t.title, t.status])).toEqual([
        ['one', 'failed'],
        ['two', 'failed'],
      ]);
    },
  );

  it('stamps the tree with the file kinds and ignored folders the project names in attest.json', async () => {
    const tree = {
      extensions: ['js', 'json', 'css'],
      ignore: ['spec/', 'docs/', '.receipts/', 'public/'],
    };
    put('attest.json', JSON.stringify({ tree }));
    reporter = reporterFor(root);
    put('a.test.js', 'abc');
    put('src/app.css', 'body { color: black; }');
    put('src/view.tsx', 'export const v = 1;');
    put('public/bundle.js', 'var a = 1;');
    const runTree = async () => {
      await start();
      return (
        await complete({
          'a.test.js': [{ title: 't', ancestorTitles: [], status: 'passed' }],
        })
      ).files['a.test.js'].tree;
    };
    const first = await runTree();
    const firstOracle = treeOf(root, tree);
    put('src/view.tsx', 'export const v = 2;');
    put('public/bundle.js', 'var a = 2;');
    const afterIgnored = await runTree();
    put('src/app.css', 'body { color: white; }');
    const afterStyle = await runTree();
    expect([first, afterIgnored, afterStyle]).toEqual([
      firstOracle,
      firstOracle,
      treeOf(root, tree),
    ]);
    expect(afterStyle).not.toBe(first);
  });
});
