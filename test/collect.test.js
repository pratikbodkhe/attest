const {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { runCli, sha1, treeOf, write } = require('./support/repo');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');
const { stampOf } = require('../core/receipts.cjs');

const MACHINE = { os: process.platform, node: process.versions.node };

const eventIn =
  (root) =>
  (file, names, extra = {}) => ({
    file,
    names,
    sha1: sha1(readFileSync(join(root, file))),
    status: 'passed',
    failing: false,
    assertions: 1,
    layers: [],
    ...extra,
  });

const lines = (...events) => events.map((e) => JSON.stringify(e)).join('\n');

describe('collecting receipts written by any runner', () => {
  let repo;
  const A = 'test/a.spec.js';
  const B = 'test/b.spec.js';
  const C = 'test/c.spec.js';
  const KEPT = {
    sha1: 'kept-sha',
    tree: 'kept-tree',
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

  const events = (name, body) =>
    write(repo.dir, `.receipts/events/${name}`, body);
  const event = (...args) => eventIn(repo.dir)(...args);
  const receiptsNow = () => JSON.parse(readFileSync(repo.receiptsFile, 'utf8'));

  beforeEach(() => {
    repo = gateRepo();
    repo.put(A, "it('last week shows', () => {});\n");
    repo.put(B, "it('b passes', () => {});\n");
    repo.put(C, "it('c', () => {});\n");
    write(
      repo.dir,
      '.receipts/receipts.json',
      JSON.stringify({
        files: {
          'test/kept.spec.js': KEPT,
          [A]: { sha1: 'old-sha', tree: 'old-tree', tests: [] },
        },
      }),
    );
  });

  afterEach(() => repo.cleanup());

  it('writes one receipt per file that ran, keeps files that did not run, and skips torn lines and files that are not jsonl', () => {
    write(
      repo.dir,
      'attest.json',
      JSON.stringify({ collectLayers: ['^test/a\\.spec\\.js$'] }),
    );
    events(
      'a.jsonl',
      `${lines(
        event(A, ['home', 'last week shows'], {
          assertions: 3,
          layers: ['screen'],
        }),
        event(A, ['home', 'later'], { status: 'todo', assertions: 0 }),
      )}\n{"file": "${A}", "na`,
    );
    events(
      'b.jsonl',
      `${lines(event(B, ['b passes'], { status: 'failed', failing: true }))}\n`,
    );
    events('stray.txt', `${lines(event(C, ['c']))}\n`);
    const out = repo.run('collect');
    expect({
      out,
      receipts: JSON.parse(readFileSync(repo.receiptsFile, 'utf8')),
    }).toEqual({
      out: { status: 0, lines: ['collected 3 tests from 2 files'] },
      receipts: {
        files: {
          'test/kept.spec.js': KEPT,
          [A]: {
            attest: stampOf(repo.dir),
            sha1: sha1(readFileSync(join(repo.dir, A))),
            tree: treeOf(repo.dir),
            machine: MACHINE,
            tests: [
              {
                title: 'last week shows',
                ancestors: ['home'],
                status: 'passed',
                failing: false,
                assertions: 3,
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
            ],
          },
          [B]: {
            attest: stampOf(repo.dir),
            sha1: sha1(readFileSync(join(repo.dir, B))),
            tree: treeOf(repo.dir),
            machine: MACHINE,
            tests: [
              {
                title: 'b passes',
                ancestors: [],
                status: 'failed',
                failing: true,
                assertions: 1,
                layers: [],
              },
            ],
          },
        },
      },
    });
  });

  it('gives the gate receipts it accepts, and a file edited after the run counts as not run', () => {
    events(
      'run.jsonl',
      `${lines(event(A, ['home', 'last week shows'], { assertions: 2 }))}\n`,
    );
    const ref = `${A} > home > last week shows`;
    repo.writeSpec(
      baseSpec({
        tier: 'T1',
        status: 'building',
        cases: provenBy(ALL_IDS, [ref]),
      }),
    );
    const collected = repo.run('collect');
    const fresh = repo.run('gate');
    writeFileSync(join(repo.dir, A), "it('last week shows', () => 1);\n");
    expect({ collected, fresh, edited: repo.run('gate') }).toEqual({
      collected: { status: 0, lines: ['collected 1 tests from 1 files'] },
      fresh: { status: 0, lines: ['daily-recap: 11 cases covered, 0 waived'] },
      edited: {
        status: 1,
        lines: ALL_IDS.map(
          (id) => `NOT RUN daily-recap ${id} ${ref}: run npm test`,
        ),
      },
    });
  });

  it('trusts no layer an event declares unless attest.json names that file', () => {
    events(
      'run.jsonl',
      `${lines(
        event(A, ['last week shows'], { layers: ['screen'] }),
        event(B, ['b passes'], { layers: ['database'] }),
      )}\n`,
    );
    repo.run('collect');
    const untrusted = receiptsNow();
    write(
      repo.dir,
      'attest.json',
      JSON.stringify({ collectLayers: ['^test/a\\.spec\\.js$'] }),
    );
    const collected = repo.run('collect');
    const trusted = receiptsNow();
    const layersOf = (all) =>
      [A, B].map((file) => [file, all.files[file].tests[0].layers]);
    expect({
      untrusted: layersOf(untrusted),
      collected,
      trusted: layersOf(trusted),
      assertions: trusted.files[B].tests[0].assertions,
    }).toEqual({
      untrusted: [
        [A, []],
        [B, []],
      ],
      collected: { status: 0, lines: ['collected 2 tests from 2 files'] },
      trusted: [
        [A, ['screen']],
        [B, []],
      ],
      assertions: 1,
    });
  });

  it('drops an event whose test file changed since it ran, or that carries no sha1', () => {
    const stale = event(A, ['last week shows'], { assertions: 4 });
    writeFileSync(join(repo.dir, A), "it('last week shows', () => 2);\n");
    const { sha1: _dropped, ...unsigned } = event(B, ['b passes']);
    events(
      'run.jsonl',
      `${lines(stale, unsigned, event(C, ['c'], { assertions: 2 }))}\n`,
    );
    const out = repo.run('collect');
    expect({ out, receipts: receiptsNow() }).toEqual({
      out: {
        status: 0,
        lines: [
          'collected 1 tests from 1 files',
          'dropped 1 events: no sha1',
          'dropped 1 events: file changed since it ran',
        ],
      },
      receipts: {
        files: {
          'test/kept.spec.js': KEPT,
          [A]: { sha1: 'old-sha', tree: 'old-tree', tests: [] },
          [C]: {
            attest: stampOf(repo.dir),
            sha1: sha1(readFileSync(join(repo.dir, C))),
            tree: treeOf(repo.dir),
            machine: MACHINE,
            tests: [
              {
                title: 'c',
                ancestors: [],
                status: 'passed',
                failing: false,
                assertions: 2,
                layers: [],
              },
            ],
          },
        },
      },
    });
  });

  it('drops an event that points at a folder', () => {
    events(
      'run.jsonl',
      `${lines({ ...event(A, ['last week shows']), file: 'test' })}\n`,
    );
    const before = readFileSync(repo.receiptsFile, 'utf8');
    expect({
      out: repo.run('collect'),
      files: Object.keys(receiptsNow().files),
    }).toEqual({
      out: {
        status: 0,
        lines: [
          'collected 0 tests from 0 files',
          'dropped 1 events: not a file',
        ],
      },
      files: Object.keys(JSON.parse(before).files),
    });
  });
});

describe('collecting from receipts or events that are broken', () => {
  let repo;

  beforeEach(() => {
    repo = gateRepo();
    repo.put('test/a.spec.js', "it('a', () => {});\n");
    write(
      repo.dir,
      '.receipts/events/run.jsonl',
      `${lines(eventIn(repo.dir)('test/a.spec.js', ['a']))}\n`,
    );
  });

  afterEach(() => repo.cleanup());

  it('refuses a receipts file that is not JSON and leaves it as it was', () => {
    write(repo.dir, '.receipts/receipts.json', '{"files": {');
    expect({
      out: repo.run('collect'),
      receipts: readFileSync(repo.receiptsFile, 'utf8'),
    }).toEqual({
      out: { status: 1, lines: ['INVALID .receipts/receipts.json: malformed'] },
      receipts: '{"files": {',
    });
  });

  it('refuses a folder inside the events folder and writes no receipts', () => {
    write(repo.dir, '.receipts/events/nested.jsonl/run.jsonl', '');
    expect({
      out: repo.run('collect'),
      receipts: existsSync(repo.receiptsFile),
    }).toEqual({
      out: {
        status: 1,
        lines: ['INVALID .receipts/events/nested.jsonl: not a file'],
      },
      receipts: false,
    });
  });
});

describe('collecting outside a git repository', () => {
  let dir;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('refuses, since receipts need the tree git lists, and writes no receipts', () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'attest-nogit-')));
    write(dir, 'test/a.spec.js', "it('a', () => {});\n");
    write(
      dir,
      '.receipts/events/run.jsonl',
      `${lines(eventIn(dir)('test/a.spec.js', ['a']))}\n`,
    );
    expect({
      out: runCli(['collect', '--root', dir]),
      receipts: existsSync(join(dir, '.receipts', 'receipts.json')),
    }).toEqual({
      out: { status: 1, lines: [`INVALID ${dir}: not a git repository`] },
      receipts: false,
    });
  });
});
