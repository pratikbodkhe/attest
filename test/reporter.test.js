const { spawnSync } = require('child_process');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { ADAPTER, sha1, treeOf } = require('./support/repo');

const MACHINE = { os: process.platform, node: process.versions.node };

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

  const record = (name, list) => {
    mkdirSync(events(), { recursive: true });
    writeFileSync(
      join(events(), name),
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
    record('111.jsonl', [
      {
        testPath: join(root, 'a.test.ts'),
        fullName: 'last week shows',
        assertions: 3,
        layers: ['screen'],
      },
    ]);
    await start();
    expect(existsSync(events()) ? readdirSync(events()) : []).toEqual([]);

    put('a.test.ts', 'abc');
    expect(
      await complete({
        'a.test.ts': [
          { title: 'last week shows', ancestorTitles: [], status: 'passed' },
        ],
      }),
    ).toEqual({
      files: {
        'a.test.ts': {
          sha1: ABC_SHA1,
          tree: treeOf(root),
          machine: MACHINE,
          tests: [
            {
              title: 'last week shows',
              ancestors: [],
              status: 'passed',
              failing: false,
              assertions: 0,
              layers: [],
            },
          ],
        },
      },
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
    mkdirSync(events(), { recursive: true });
    writeFileSync(
      join(events(), '555.jsonl'),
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
    writeFileSync(join(events(), 'stray.log'), 'not json at all\n');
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
    await start();
    put('a.test.ts', 'abc');
    const run = async () =>
      (
        await complete({
          'a.test.ts': [{ title: 't', ancestorTitles: [], status: 'passed' }],
        })
      ).files['a.test.ts'].tree;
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
    await start();
    put('a.test.js', 'abc');
    put('src/app.css', 'body { color: black; }');
    put('src/view.tsx', 'export const v = 1;');
    put('public/bundle.js', 'var a = 1;');
    const runTree = async () =>
      (
        await complete({
          'a.test.js': [{ title: 't', ancestorTitles: [], status: 'passed' }],
        })
      ).files['a.test.js'].tree;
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
