const { spawnSync } = require('child_process');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { gitRepo, runCli, write } = require('./support/repo');
const {
  attest,
  attestRun,
  attestSaid,
  notRun,
  swiftRepo,
  toolchain,
  writeGateSpec,
} = require('./support/swift');
const {
  DARWIN,
  KEY,
  LINUX,
  LOCK,
  RECEIPTS,
  REF,
  cleanEnv,
  fakeSwift,
  hmac,
  jobFile,
  lockSpec,
  needsRepo,
  runJest,
} = require('./support/needs');

const COVERED = 'chflags: 1 cases covered, 0 waived';
const SKIPPED = { status: 'skipped' };
const sorted = (lines) => [...lines].sort();
const needs = (...conditions) => [{ test: REF, needs: conditions }];
const at = (machine, test = {}, extra = {}) => ({
  machine,
  tests: [test],
  ...extra,
});
const proven = (conditions, runs) =>
  `PROVEN NOWHERE chflags R:locked ${REF}: needs ${conditions}, and no run on such a machine passed it (${runs})`;
const json = (out) => JSON.parse(out.lines.join('\n'));

describe('a spec names the machines a test can run on', () => {
  let repo;
  const INVALID = 'INVALID spec/features/chflags.json: case R:locked';
  const SHAPE = `${INVALID} tests must be text or {test, needs}`;
  const notCondition = (text) =>
    `${INVALID} needs ${JSON.stringify(text)} is not a condition: use darwin, linux, node >= 22 or swift >= 6.4`;

  beforeAll(() => {
    repo = needsRepo();
    repo.put('test/flow.yaml', 'appId: x\n');
  });
  afterAll(() => repo.cleanup());

  const judge = (tests) => {
    repo.writeSpec(lockSpec(tests));
    return repo.gate();
  };

  it('judges a test that needs darwin and swift >= 6.4 like any other test once it passed on such a machine', () => {
    repo.receipts({
      [LOCK]: repo.entry(at({ ...DARWIN, swift: '6.4' })),
    });
    expect(judge(needs('darwin', 'swift >= 6.4'))).toEqual({
      status: 0,
      lines: [COVERED],
    });
  });

  it('accepts linux, node >= V and swift >= V with one to three numbers, at most one per kind', () => {
    repo.receipts({
      [LOCK]: repo.entry(at({ os: 'linux', node: '22.3.0', swift: '6.4.1' })),
    });
    for (const conditions of [
      ['linux', 'node >= 22.0', 'swift >= 6.4.1'],
      ['node >= 0'],
      ['node >= 22.3.0'],
      ['swift >= 6'],
    ])
      expect({ conditions, ...judge(needs(...conditions)) }).toEqual({
        conditions,
        status: 0,
        lines: [COVERED],
      });
  });

  it('names a condition outside the grammar as not a condition, case by case', () => {
    for (const text of [
      'macos',
      'windows',
      'Darwin',
      'darwin ',
      ' linux',
      '',
      'swift>=6.4',
      'swift  >= 6.4',
      'swift >= 6.4.1.2',
      'node > 22',
      'node >= 022',
      'swift >= 6.04',
      'swift >= v6.4',
      'swift >= 6.4-rc1',
      'node >= 22.',
      'python >= 3',
    ])
      expect({ text, ...judge(needs(text)) }).toEqual({
        text,
        status: 1,
        lines: [notCondition(text)],
      });
  });

  it('names an empty list, an extra key, a needs that is not a list of text or a test that is not text as the wrong shape', () => {
    for (const tests of [
      [{ test: REF, needs: [] }],
      [{ test: REF, needs: ['darwin'], why: 'only macOS has chflags' }],
      [{ test: REF }],
      [{ test: REF, needs: 'darwin' }],
      [{ test: 5, needs: ['darwin'] }],
      [{ needs: ['darwin'] }],
      [{ test: REF, needs: [5] }],
      [{ test: REF, needs: [null] }],
      [REF, 7],
    ])
      expect({ tests, ...judge(tests) }).toEqual({
        tests,
        status: 1,
        lines: [SHAPE],
      });
  });

  it('names two conditions on the same thing', () => {
    for (const [conditions, kind] of [
      [['darwin', 'linux'], 'os'],
      [['darwin', 'darwin'], 'os'],
      [['node >= 20', 'node >= 22'], 'node'],
      [['swift >= 6', 'linux', 'swift >= 6.4'], 'swift'],
    ])
      expect({ conditions, ...judge(needs(...conditions)) }).toEqual({
        conditions,
        status: 1,
        lines: [`${INVALID} needs more than one condition on ${kind}`],
      });
  });

  it('refuses needs on a file proof that leaves no receipt', () => {
    expect(judge([{ test: 'test/flow.yaml', needs: ['darwin'] }])).toEqual({
      status: 1,
      lines: [
        `${INVALID} needs works only on a test that leaves a receipt, and test/flow.yaml is a file`,
      ],
    });
  });

  it('keeps a waiver test as text', () => {
    repo.writeSpec(
      lockSpec([], {
        cases: {
          'R:locked': {
            sees: 'the file is locked',
            waiver: {
              test: { test: REF, needs: ['darwin'] },
              why: 'macOS only',
            },
          },
        },
      }),
    );
    expect(repo.gate()).toEqual({
      status: 1,
      lines: [`${INVALID} waiver test must be text`],
    });
  });

  it('refuses needs on a pytest test', () => {
    const PYTEST = 'test/test_lock.py > test_locks_the_file';
    repo.receipts({ [LOCK]: repo.entry(at(LINUX)) });
    repo.writeSpec(lockSpec([REF], { feature: 'other' }), 'other.json');
    try {
      expect(judge([{ test: PYTEST, needs: ['darwin'] }])).toEqual({
        status: 1,
        lines: [
          `${INVALID} needs does not work on a pytest test yet, and ${PYTEST} is one`,
          'other: 1 cases covered, 0 waived',
        ],
      });
    } finally {
      rmSync(join(repo.dir, 'spec/features/other.json'));
    }
  });

  it('still judges the other specs when one names a bad condition', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX)) });
    repo.writeSpec(lockSpec([REF], { feature: 'other' }), 'other.json');
    try {
      expect(judge(needs('macos'))).toEqual({
        status: 1,
        lines: [notCondition('macos'), 'other: 1 cases covered, 0 waived'],
      });
    } finally {
      rmSync(join(repo.dir, 'spec/features/other.json'));
    }
  });
});

describe('a test run records the machine it ran on', () => {
  let dir;
  let bins;
  const THIS = { os: process.platform, node: process.versions.node };
  const receiptsNow = () =>
    JSON.parse(readFileSync(join(dir, RECEIPTS, 'receipts.json'), 'utf8'));
  // No receipts file reads as null, so a run that wrote none fails the assertion instead of crashing.
  const machines = () =>
    existsSync(join(dir, RECEIPTS, 'receipts.json'))
      ? Object.fromEntries(
          Object.entries(receiptsNow().files).map(([f, e]) => [f, e.machine]),
        )
      : null;
  const withPath = (path, extra = {}) => cleanEnv({ PATH: path, ...extra });
  const swiftSpec = () =>
    write(
      dir,
      'spec/features/chflags.json',
      JSON.stringify(lockSpec(needs('swift >= 6.4'))),
    );

  beforeEach(() => {
    dir = gitRepo('attest-machine-');
    bins = mkdtempSync(join(tmpdir(), 'attest-machine-bin-'));
    write(dir, 'spec/hostile-axes.json', '[]');
    write(dir, 'spec/features/chflags.json', JSON.stringify(lockSpec([REF])));
    write(
      dir,
      LOCK,
      "test('locks the file', () => {\n  expect(1).toBe(1);\n});\n",
    );
    write(
      dir,
      'test/other.test.js',
      "test('other', () => {\n  expect(2).toBe(2);\n});\n",
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bins, { recursive: true, force: true });
  });

  it('writes this machine operating system and node version into every file entry, and no swift when no spec names a swift condition', () => {
    const path = `${fakeSwift(join(bins, 'swift'), 'Swift version 6.4.1 (swift-6.4.1-RELEASE)')}:${process.env.PATH}`;
    expect(runJest(dir, withPath(path)).status).toBe(0);
    expect(machines()).toEqual({ [LOCK]: THIS, 'test/other.test.js': THIS });
  });

  it('signs the machine with the rest of the file entry, so editing it fails the gate as unsigned receipts', () => {
    expect(runJest(dir, cleanEnv({ ATTEST_RECEIPT_KEY: KEY })).status).toBe(0);
    const written = receiptsNow();
    expect(written.files[LOCK].machine).toEqual(THIS);
    expect(written.sig).toBe(hmac(KEY, written.files));
    const gate = () =>
      runCli(['gate', '--root', dir], {
        env: cleanEnv({ ATTEST_RECEIPT_KEY: KEY }),
      });
    expect(gate()).toEqual({ status: 0, lines: [COVERED] });
    written.files[LOCK].machine.os =
      process.platform === 'darwin' ? 'linux' : 'darwin';
    writeFileSync(
      join(dir, RECEIPTS, 'receipts.json'),
      JSON.stringify(written),
    );
    expect(gate()).toEqual({
      status: 1,
      lines: [
        `UNSIGNED RECEIPTS ${RECEIPTS}/receipts.json: not signed with the receipt key, so a test run did not write it`,
      ],
    });
  });

  it('marks tests kept from a run on another machine as not run', () => {
    expect(toolchain([6, 2])).toBe('ok');
    const pkg = swiftRepo();
    try {
      const totals = 'Tests/CoreTests/TotalsTests.swift';
      const ref = `${totals} > doubles()`;
      const swiftTest = (args) =>
        attestRun(pkg, ['swift', 'test', ...args], { timeout: 900000 });
      const receiptsFile = join(pkg, RECEIPTS, 'receipts.json');
      writeGateSpec(pkg, { doubles: ref });
      expect(swiftTest([]).status).toBe(0);
      const first = JSON.parse(readFileSync(receiptsFile, 'utf8'));
      first.files[totals].machine = {
        os: process.platform === 'darwin' ? 'linux' : 'darwin',
        node: '18.0.0',
      };
      writeFileSync(receiptsFile, JSON.stringify(first));
      expect(
        swiftTest(['--filter', 'CoreTests\\.Totals/adds\\(\\)/']).status,
      ).toBe(0);
      expect(attestSaid(attest(pkg, ['gate']).lines)).toEqual([
        notRun('totals', 'R:doubles', ref),
      ]);
    } finally {
      rmSync(pkg, { recursive: true, force: true });
    }
  });

  it('records the swift version swift --version prints when a spec names a swift condition', () => {
    swiftSpec();
    for (const [text, version] of [
      ['Swift version 6.4.1 (swift-6.4.1-RELEASE)', '6.4.1'],
      [
        'Apple Swift version 6.3 (swiftlang-6.3.0.1.2 clang-1700.0.13.3)',
        '6.3',
      ],
    ]) {
      const path = `${fakeSwift(join(bins, version), text)}:${process.env.PATH}`;
      expect(runJest(dir, withPath(path)).status).toBe(0);
      expect({ text, machines: machines() }).toEqual({
        text,
        machines: {
          [LOCK]: { ...THIS, swift: version },
          'test/other.test.js': { ...THIS, swift: version },
        },
      });
    }
  });

  it('records swift as null when swift is not installed', () => {
    swiftSpec();
    const onlyGit = join(bins, 'only-git');
    mkdirSync(onlyGit);
    const git = spawnSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).stdout.trim();
    symlinkSync(realpathSync(git), join(onlyGit, 'git'));
    expect(runJest(dir, withPath(onlyGit)).status).toBe(0);
    expect(machines()).toEqual({
      [LOCK]: { ...THIS, swift: null },
      'test/other.test.js': { ...THIS, swift: null },
    });
  });

  it('records no swift when swift fails or prints no version in its usual words', () => {
    swiftSpec();
    for (const [name, text, code] of [
      ['fails', 'Swift version 6.4.1 (swift-6.4.1-RELEASE)', 1],
      ['lowercase', 'swift version 6.4.1', 0],
      ['garbage', 'hello', 0],
    ]) {
      const path = `${fakeSwift(join(bins, name), text, code)}:${process.env.PATH}`;
      expect(runJest(dir, withPath(path)).status).toBe(0);
      expect({ name, machines: machines() }).toEqual({
        name,
        machines: { [LOCK]: THIS, 'test/other.test.js': THIS },
      });
    }
  });

  it('records the machine when attest collect writes receipts for another runner', () => {
    const { sha1 } = require('./support/repo');
    write(
      dir,
      `${RECEIPTS}/events/1.jsonl`,
      `${JSON.stringify({
        file: LOCK,
        sha1: sha1(readFileSync(join(dir, LOCK))),
        names: ['locks the file'],
        status: 'passed',
        assertions: 1,
      })}\n`,
    );
    const out = runCli(['collect'], { cwd: dir, env: cleanEnv() });
    expect(out.status).toBe(0);
    expect(machines()).toEqual({ [LOCK]: THIS });
  });

  // No spec here names swift, so the scan reads every entry in spec/features, the folder included.
  it('still records the machine when a folder named like a spec sits in spec/features', () => {
    mkdirSync(join(dir, 'spec', 'features', 'x.json'));
    const path = `${fakeSwift(join(bins, 'swift'), 'Swift version 6.4.1 (swift-6.4.1-RELEASE)')}:${process.env.PATH}`;
    const run = runJest(dir, withPath(path));
    expect({ status: run.status, machines: machines() }).toEqual({
      status: 0,
      machines: { [LOCK]: THIS, 'test/other.test.js': THIS },
    });
  });

  it('collect still records the machine when a folder named like a spec sits in spec/features', () => {
    const { sha1 } = require('./support/repo');
    mkdirSync(join(dir, 'spec', 'features', 'x.json'));
    write(
      dir,
      `${RECEIPTS}/events/1.jsonl`,
      `${JSON.stringify({
        file: LOCK,
        sha1: sha1(readFileSync(join(dir, LOCK))),
        names: ['locks the file'],
        status: 'passed',
        assertions: 1,
      })}\n`,
    );
    const out = runCli(['collect'], { cwd: dir, env: cleanEnv() });
    expect({ out, machines: machines() }).toEqual({
      out: { status: 0, lines: ['collected 1 tests from 1 files'] },
      machines: { [LOCK]: THIS },
    });
  });
});

describe('a skip on a machine that cannot run the test is excused in its own job', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
  });
  afterEach(() => repo.cleanup());

  const skippedOn = (machine, conditions) => {
    repo.receipts({ [LOCK]: repo.entry(at(machine, SKIPPED)) });
    repo.writeSpec(lockSpec(needs(...conditions)));
    return repo.gate();
  };

  it('excuses a test that needs darwin and was skipped on linux, and passes the job', () => {
    expect(skippedOn(LINUX, ['darwin'])).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });

  it('says this run had no swift when swift was not installed', () => {
    expect(skippedOn({ ...DARWIN, swift: null }, ['swift >= 6.4'])).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs swift >= 6.4, this run had no swift; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });

  it('names the swift and node versions the run had when they are too old', () => {
    expect(skippedOn({ ...DARWIN, swift: '6.3' }, ['swift >= 6.4'])).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs swift >= 6.4, this run had swift 6.3; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
    expect(skippedOn(LINUX, ['node >= 24'])).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs node >= 24, this run had node 22.3.0; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });

  it('names only the conditions not met, joined with and, in the order the spec lists them', () => {
    expect(skippedOn(LINUX, ['darwin', 'node >= 22'])).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
    expect(
      skippedOn({ ...LINUX, swift: null }, ['darwin', 'swift >= 6.4']),
    ).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin and swift >= 6.4, this run was on linux and this run had no swift; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
    expect(
      skippedOn({ ...DARWIN, swift: '6.3.9' }, ['swift >= 6.4', 'linux']),
    ).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs swift >= 6.4 and linux, this run had swift 6.3.9 and this run was on darwin; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });

  it('excuses on the condition known not met even when another condition cannot be settled', () => {
    expect(skippedOn(LINUX, ['darwin', 'swift >= 6.4'])).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });
});

describe('an excused test asks for no layer in its own job', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo({
      config: {
        proofs: { screen: { layers: ['screen'], text: 'a screen test' } },
        needs: { rule: ['screen'] },
      },
    });
    repo.writeSpec(lockSpec(needs('darwin')));
  });
  afterEach(() => repo.cleanup());

  it('prints no WRONG LAYER for a case whose only test is excused', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    expect(repo.gate()).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });

  it('still prints WRONG LAYER when the same test passed on darwin without the layer', () => {
    repo.receipts({ [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate()).toEqual({
      status: 1,
      lines: ['WRONG LAYER chflags R:locked: needs a screen test'],
    });
  });
});

describe('an excused test silences nothing else in its case or its spec', () => {
  let repo;
  const UNLOCK = 'test/unlock.test.js > unlocks the file';
  const EXCUSED_LOCK = `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`;
  const withSibling = (sibling, extra = {}) => {
    repo.receipts({
      [LOCK]: repo.entry(at(LINUX, SKIPPED)),
      'test/unlock.test.js': repo.entry({
        file: 'test/unlock.test.js',
        tests: [{ title: 'unlocks the file', ...sibling }],
      }),
    });
    repo.writeSpec(lockSpec([{ test: REF, needs: ['darwin'] }, UNLOCK], extra));
    const out = repo.gate();
    return { status: out.status, lines: sorted(out.lines) };
  };

  beforeEach(() => {
    repo = needsRepo();
    repo.put('test/unlock.test.js', "test('unlocks the file', () => {});\n");
  });
  afterEach(() => repo.cleanup());

  it('prints STILL RED for a sibling test marked failing next to the EXCUSED note, and fails', () => {
    expect(withSibling({ failing: true }, { status: 'done' })).toEqual({
      status: 1,
      lines: sorted([EXCUSED_LOCK, `STILL RED chflags R:locked ${UNLOCK}`]),
    });
  });

  it('prints NO ASSERTION for a sibling test that checked nothing next to the EXCUSED note, and fails', () => {
    expect(withSibling({ assertions: 0 })).toEqual({
      status: 1,
      lines: sorted([EXCUSED_LOCK, `NO ASSERTION chflags R:locked ${UNLOCK}`]),
    });
  });

  it('prints SKIPPED TEST for a sibling test with no needs that was skipped, next to the EXCUSED note, and fails', () => {
    expect(withSibling(SKIPPED)).toEqual({
      status: 1,
      lines: sorted([EXCUSED_LOCK, `SKIPPED TEST chflags R:locked ${UNLOCK}`]),
    });
  });

  it('counts the excused case as covered beside the other cases of the spec', () => {
    repo.receipts({
      [LOCK]: repo.entry(at(LINUX, SKIPPED)),
      'test/unlock.test.js': repo.entry({
        file: 'test/unlock.test.js',
        tests: [{ title: 'unlocks the file' }],
      }),
    });
    repo.writeSpec(
      lockSpec([], {
        rules: [
          { id: 'locked', ears: 'THE app SHALL lock the file' },
          { id: 'unlocked', ears: 'THE app SHALL unlock the file' },
        ],
        cases: {
          'R:locked': { sees: 'the file is locked', tests: needs('darwin') },
          'R:unlocked': { sees: 'the file is unlocked', tests: [UNLOCK] },
        },
      }),
    );
    expect(repo.gate()).toEqual({
      status: 0,
      lines: [EXCUSED_LOCK, 'chflags: 2 cases covered, 0 waived'],
    });
  });

  it('still prints TOO MANY WAIVERS when the spec with an excused case is over 40 percent waived', () => {
    repo.receipts({
      [LOCK]: repo.entry(at(LINUX, SKIPPED)),
      'test/unlock.test.js': repo.entry({
        file: 'test/unlock.test.js',
        tests: [{ title: 'unlocks the file' }],
      }),
    });
    const waived = (sees) => ({
      sees,
      waiver: { test: UNLOCK, why: 'proven by the unlock test' },
    });
    repo.writeSpec(
      lockSpec([], {
        rules: [
          { id: 'locked', ears: 'THE app SHALL lock the file' },
          { id: 'unlocked', ears: 'THE app SHALL unlock the file' },
          { id: 'relocked', ears: 'THE app SHALL lock the file again' },
        ],
        cases: {
          'R:locked': { sees: 'the file is locked', tests: needs('darwin') },
          'R:unlocked': waived('the file is unlocked'),
          'R:relocked': waived('the file is locked again'),
        },
      }),
    );
    const out = repo.gate();
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([
        EXCUSED_LOCK,
        'TOO MANY WAIVERS chflags: 2 of 3 cases waived (over 40%)',
      ]),
    });
  });
});

describe('a pass counts only with at least one assertion, everywhere', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
  });
  afterEach(() => repo.cleanup());

  it('prints NO ASSERTION under --merge for a linux test that passed with a negative or non-number assertion count', () => {
    repo.writeSpec(lockSpec(needs('linux'), { status: 'done' }));
    for (const assertions of [-1, 'many', null]) {
      repo.receipts({ [LOCK]: repo.entry(at(LINUX, { assertions })) });
      expect({ assertions, ...repo.gate(['--merge']) }).toEqual({
        assertions,
        status: 1,
        lines: [`NO ASSERTION chflags R:locked ${REF}`],
      });
    }
  });

  it('prints NO ASSERTION for a test with no needs that passed with a negative assertion count', () => {
    repo.writeSpec(lockSpec([REF]));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, { assertions: -1 })) });
    expect(repo.gate()).toEqual({
      status: 1,
      lines: [`NO ASSERTION chflags R:locked ${REF}`],
    });
  });

  it('never clears PROVEN NOWHERE with a darwin job whose pass has a negative assertion count', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-22', {
      [LOCK]: repo.entry(at(DARWIN, { assertions: -1 })),
    });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; macos-22: darwin node 22, no assertion',
        ),
      ],
    });
  });
});

describe('a test with needs gets no excuse for anything but a skip where it cannot run', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
    repo.writeSpec(lockSpec(needs('darwin')));
  });
  afterEach(() => repo.cleanup());

  const ran = (machine, test) => {
    repo.receipts({ [LOCK]: repo.entry(at(machine, test)) });
    return repo.gate();
  };

  it('prints FAILED TEST for a test that needs darwin and failed on linux', () => {
    expect(ran(LINUX, { status: 'failed' })).toEqual({
      status: 1,
      lines: [`FAILED TEST chflags R:locked ${REF}`],
    });
  });

  it('prints NO ASSERTION for a test that needs darwin and checked nothing on linux', () => {
    expect(ran(LINUX, { assertions: 0 })).toEqual({
      status: 1,
      lines: [`NO ASSERTION chflags R:locked ${REF}`],
    });
  });

  it('prints SKIPPED TEST for a test skipped on a machine that meets every condition', () => {
    expect(ran(DARWIN, SKIPPED)).toEqual({
      status: 1,
      lines: [`SKIPPED TEST chflags R:locked ${REF}`],
    });
    repo.writeSpec(lockSpec(needs('darwin', 'node >= 22', 'swift >= 6.4')));
    expect(ran({ ...DARWIN, swift: '6.4.0' }, SKIPPED)).toEqual({
      status: 1,
      lines: [`SKIPPED TEST chflags R:locked ${REF}`],
    });
  });

  it('prints no line in the plain gate for a test that needs darwin and passed on linux', () => {
    expect(ran(LINUX, {})).toEqual({ status: 0, lines: [COVERED] });
  });

  it('never prints EXCUSED under gate --merge', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [proven('darwin', 'this run: linux node 22, needs not met')],
    });
  });
});

describe('gate --merge asks for a pass on a machine that meets the needs', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
    repo.put('test/other.test.js', "test('other', () => {});\n");
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
  });
  afterEach(() => repo.cleanup());
  const merge = () => repo.gate(['--merge']);

  it('prints PROVEN NOWHERE when the only run was on linux and skipped the test', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    expect(merge()).toEqual({
      status: 1,
      lines: [proven('darwin', 'this run: linux node 22, needs not met')],
    });
  });

  it('still prints PROVEN NOWHERE when the test passed on linux', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX)) });
    expect(merge()).toEqual({
      status: 1,
      lines: [proven('darwin', 'this run: linux node 22, needs not met')],
    });
  });

  it('names every job it read, by folder name in order, with why each did not count', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('a-failed', {
      [LOCK]: repo.entry(at(DARWIN, { status: 'failed' })),
    });
    repo.job('b-noassert', {
      [LOCK]: repo.entry(at(DARWIN, { assertions: 0 })),
    });
    repo.job('c-notrun', {
      'test/other.test.js': repo.entry({
        file: 'test/other.test.js',
        machine: DARWIN,
        tests: [{ title: 'other' }],
      }),
    });
    repo.job('d-older', {
      [LOCK]: repo.entry(at(DARWIN, {}, { tree: 'a-tree-before-this-change' })),
    });
    repo.job('e-skipped', { [LOCK]: repo.entry(at(DARWIN, SKIPPED)) });
    repo.job('f-linux', {
      [LOCK]: repo.entry(at({ os: 'linux', node: '24.1.0' })),
    });
    repo.job('g-nomachine', { [LOCK]: repo.entry({}) });
    expect(merge()).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; a-failed: darwin node 22, failed; b-noassert: darwin node 22, no assertion; c-notrun: not run; d-older: darwin node 22, older code; e-skipped: darwin node 22, skipped; f-linux: linux node 24, needs not met; g-nomachine: no machine recorded',
        ),
      ],
    });
  });

  it('clears with a pass on darwin in this run', () => {
    repo.receipts({ [LOCK]: repo.entry(at(DARWIN)) });
    expect(merge()).toEqual({ status: 0, lines: [COVERED] });
  });

  it('always prints PROVEN NOWHERE for node >= 999, even after a pass', () => {
    repo.writeSpec(lockSpec(needs('node >= 999'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(DARWIN)) });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(merge()).toEqual({
      status: 1,
      lines: [
        proven(
          'node >= 999',
          'this run: darwin node 22, needs not met; macos-22: darwin node 22, needs not met',
        ),
      ],
    });
  });

  it('names every condition in PROVEN NOWHERE, joined with and', () => {
    repo.writeSpec(
      lockSpec(needs('darwin', 'swift >= 6.4'), { status: 'done' }),
    );
    repo.receipts({
      [LOCK]: repo.entry(at({ ...LINUX, swift: null }, SKIPPED)),
    });
    expect(merge()).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin and swift >= 6.4',
          'this run: linux node 22, needs not met',
        ),
      ],
    });
  });
});

describe('a pass held in another job brings its own layers and red flag', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo({
      config: {
        proofs: { screen: { layers: ['screen'], text: 'a screen test' } },
        needs: { rule: ['screen'] },
      },
    });
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
  });
  afterEach(() => repo.cleanup());

  it('counts the layers the darwin job recorded', () => {
    repo.job('macos-22', {
      [LOCK]: repo.entry(at(DARWIN, { layers: ['screen'] })),
    });
    expect(repo.gate(['--merge'])).toEqual({ status: 0, lines: [COVERED] });
  });

  it('prints WRONG LAYER when the darwin job recorded no screen layer', () => {
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: ['WRONG LAYER chflags R:locked: needs a screen test'],
    });
  });

  it('prints STILL RED when the darwin pass was a test marked failing', () => {
    repo.job('macos-22', {
      [LOCK]: repo.entry(at(DARWIN, { layers: ['screen'], failing: true })),
    });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [`STILL RED chflags R:locked ${REF}`],
    });
  });
});

describe('a rule under requireSabotage still needs a caught sabotage case', () => {
  let repo;
  afterEach(() => repo.cleanup());

  it('prints NOT SABOTAGED for a rule whose only test has needs this run does not meet', () => {
    repo = needsRepo({ config: { requireSabotage: ['chflags'] } });
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        'NOT SABOTAGED chflags R:locked: no sabotage case caught on the current code and test names one of its tests; run attest sabotage',
      ],
    });
  });
});

describe('gate --merge reads receipts other CI jobs left under the jobs folder', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
  });
  afterEach(() => repo.cleanup());
  const UNSIGNED = (name) =>
    `UNSIGNED RECEIPTS ${jobFile(name)}: not signed with the receipt key, so a test run did not write it`;
  const MALFORMED = (name) => `INVALID ${jobFile(name)}: malformed`;
  const ONLY_THIS_RUN = proven(
    'darwin',
    'this run: linux node 22, needs not met',
  );

  it('clears PROVEN NOWHERE on linux with a signed darwin job where the test passed', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) }, { key: KEY });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) }, { key: KEY });
    expect(repo.gate(['--merge'], { key: KEY })).toEqual({
      status: 0,
      lines: [COVERED],
    });
  });

  it('does not clear with a darwin job for other code or another version of the test file', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    for (const stamp of [
      { tree: 'a-tree-before-this-change' },
      { sha1: 'a-test-file-before-this-change' },
    ]) {
      repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN, {}, stamp)) });
      expect({ stamp, ...repo.gate(['--merge']) }).toEqual({
        stamp,
        status: 1,
        lines: [
          proven(
            'darwin',
            'this run: linux node 22, needs not met; macos-22: darwin node 22, older code',
          ),
        ],
      });
    }
  });

  it('with the key set, fails an unsigned or wrongly signed job file even when another job proves the test', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) }, { key: KEY });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) }, { key: KEY });
    repo.job('macos-15', { [LOCK]: repo.entry(at(DARWIN)) });
    const files = { [LOCK]: repo.entry(at(DARWIN)) };
    repo.job('macos-14', files, { sig: hmac('a-guessed-key', files) });
    const out = repo.gate(['--merge'], { key: KEY });
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([COVERED, UNSIGNED('macos-14'), UNSIGNED('macos-15')]),
    });
  });

  it('takes no pass from an unsigned job file and does not list it as a run', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) }, { key: KEY });
    repo.job('macos-15', { [LOCK]: repo.entry(at(DARWIN)) });
    const out = repo.gate(['--merge'], { key: KEY });
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([ONLY_THIS_RUN, UNSIGNED('macos-15')]),
    });
  });

  it('trusts an unsigned job file like the local receipts when no key is set', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate(['--merge'])).toEqual({ status: 0, lines: [COVERED] });
  });

  it('names a job file that is not JSON or has no files as malformed and takes no pass from it', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.rawJob('broken', '{"files": ');
    repo.rawJob('empty', JSON.stringify({ tests: [] }));
    const out = repo.gate(['--merge']);
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([ONLY_THIS_RUN, MALFORMED('broken'), MALFORMED('empty')]),
    });
  });

  it('fails a malformed job file even when another job proves the test', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    repo.rawJob('broken', 'not json at all');
    const out = repo.gate(['--merge']);
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([COVERED, MALFORMED('broken')]),
    });
  });

  it('names a job file whose files is a list, or whose entries or tests are not well formed, as malformed and takes no pass from it', () => {
    repo.put('test/other.test.js', "test('other', () => {});\n");
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    const pass = () => repo.entry(at(DARWIN));
    const shapes = {
      'files is a list': [pass()],
      'entry is text': { [LOCK]: 'passed on darwin' },
      'entry is null': { [LOCK]: null },
      'tests is not a list': { [LOCK]: { ...pass(), tests: 'passed' } },
      'a test is null': { [LOCK]: { ...pass(), tests: [null] } },
      'a test is a number': {
        [LOCK]: { ...pass(), tests: [...pass().tests, 5] },
      },
      'ancestors is a number': {
        [LOCK]: { ...pass(), tests: [{ ...pass().tests[0], ancestors: 5 }] },
      },
      'ancestors is text': {
        [LOCK]: {
          ...pass(),
          tests: [{ ...pass().tests[0], ancestors: 'the lock' }],
        },
      },
      'another file entry is broken': {
        [LOCK]: pass(),
        'test/other.test.js': 7,
      },
    };
    for (const [shape, files] of Object.entries(shapes)) {
      repo.rawJob('macos-22', JSON.stringify({ files }));
      const out = repo.gate(['--merge']);
      expect({ shape, status: out.status, lines: sorted(out.lines) }).toEqual({
        shape,
        status: 1,
        lines: sorted([ONLY_THIS_RUN, MALFORMED('macos-22')]),
      });
    }
  });

  it('never reads the jobs folder in the plain gate', () => {
    repo.writeSpec(lockSpec(needs('darwin')));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) }, { key: KEY });
    repo.rawJob('broken', 'not json at all');
    repo.job('macos-15', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate([], { key: KEY })).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });
});

describe('gate --base names a test that newly carries a condition', () => {
  let repo;
  const OTHER = `${LOCK} > locks the file twice`;
  const weakened = () =>
    repo
      .gate(['--base', 'main'])
      .lines.filter((l) => l.startsWith('WEAKENED '));
  const withTests = (tests) => repo.writeSpec(lockSpec(tests));

  beforeEach(() => {
    repo = needsRepo();
  });
  afterEach(() => repo.cleanup());

  it('names each condition the base did not give the test, and no lost proof for the same ref rewritten as an object', () => {
    withTests([REF]);
    repo.commit();
    withTests(needs('darwin', 'swift >= 6.4'));
    expect(weakened()).toEqual([
      `WEAKENED chflags R:locked: ${REF} now needs darwin`,
      `WEAKENED chflags R:locked: ${REF} now needs swift >= 6.4`,
    ]);
  });

  it('names the new text when a version moves either way', () => {
    withTests(needs('swift >= 6.4'));
    repo.commit();
    withTests(needs('swift >= 6.5'));
    expect(weakened()).toEqual([
      `WEAKENED chflags R:locked: ${REF} now needs swift >= 6.5`,
    ]);
    withTests(needs('swift >= 6.3'));
    expect(weakened()).toEqual([
      `WEAKENED chflags R:locked: ${REF} now needs swift >= 6.3`,
    ]);
  });

  it('prints nothing when a test drops a condition, loses all of them, or keeps the same ones', () => {
    withTests(needs('darwin', 'swift >= 6.4'));
    repo.commit();
    withTests(needs('darwin'));
    expect(weakened()).toEqual([]);
    withTests([REF]);
    expect(weakened()).toEqual([]);
    withTests(needs('darwin', 'swift >= 6.4'));
    expect(weakened()).toEqual([]);
  });

  it('prints nothing for a test new to the case that arrives with needs', () => {
    withTests([REF]);
    repo.commit();
    withTests([REF, { test: OTHER, needs: ['darwin'] }]);
    expect(weakened()).toEqual([]);
  });

  it('names a renamed test as no longer proven by its old ref, and nothing about its needs', () => {
    withTests([REF]);
    repo.commit();
    withTests([{ test: OTHER, needs: ['darwin'] }]);
    expect(weakened()).toEqual([
      `WEAKENED chflags R:locked: no longer proven by ${REF}`,
    ]);
  });
});

describe('proof from before the code changed never counts', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
    repo.put('src/lock.js', 'module.exports = () => true;\n');
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
  });
  afterEach(() => repo.cleanup());

  it('never clears PROVEN NOWHERE with a darwin pass recorded before the code changed', () => {
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    repo.put('src/lock.js', 'module.exports = () => false;\n');
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; macos-22: darwin node 22, older code',
        ),
      ],
    });
  });

  it('never clears PROVEN NOWHERE with a darwin pass recorded before the test file changed', () => {
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    repo.put(LOCK, "test('locks the file', () => { /* changed */ });\n");
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; macos-22: darwin node 22, older code',
        ),
      ],
    });
  });

  it('prints NOT RUN and no EXCUSED when the local receipt is stale', () => {
    repo.writeSpec(lockSpec(needs('darwin')));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.put('src/lock.js', 'module.exports = () => false;\n');
    expect(repo.gate()).toEqual({
      status: 1,
      lines: [`NOT RUN chflags R:locked ${REF}: run npm test`],
    });
  });

  it('prints NOT RUN and nothing else under --merge when the local receipt is stale', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.put('src/lock.js', 'module.exports = () => false;\n');
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [`NOT RUN chflags R:locked ${REF}: run npm test`],
    });
  });
});

describe('versions are compared by number', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
  });
  afterEach(() => repo.cleanup());
  const mergeWith = (conditions, machine) => {
    repo.writeSpec(lockSpec(needs(...conditions), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(machine)) });
    return repo.gate(['--merge']);
  };

  it('counts swift 6.10 as meeting swift >= 6.4, and the exact version as meeting it', () => {
    for (const swift of ['6.10', '6.4', '6.4.0', '7'])
      expect({
        swift,
        ...mergeWith(['swift >= 6.4'], { ...DARWIN, swift }),
      }).toEqual({ swift, status: 0, lines: [COVERED] });
  });

  it('counts swift 6.3.9 as below swift >= 6.4', () => {
    expect(mergeWith(['swift >= 6.4'], { ...DARWIN, swift: '6.3.9' })).toEqual({
      status: 1,
      lines: [
        proven('swift >= 6.4', 'this run: darwin node 22, needs not met'),
      ],
    });
  });

  it('reads node 22.0.0 as meeting node >= 22 and node >= 22.0, and 21.99.99 as not', () => {
    for (const condition of ['node >= 22', 'node >= 22.0'])
      expect({
        condition,
        ...mergeWith([condition], { os: 'linux', node: '22.0.0' }),
      }).toEqual({ condition, status: 0, lines: [COVERED] });
    expect(
      mergeWith(['node >= 22'], { os: 'linux', node: '21.99.99' }),
    ).toEqual({
      status: 1,
      lines: [proven('node >= 22', 'this run: linux node 21, needs not met')],
    });
  });

  it('reads a recorded swift 6.4-dev as 6.4', () => {
    expect(
      mergeWith(['swift >= 6.4'], { ...DARWIN, swift: '6.4-dev' }),
    ).toEqual({ status: 0, lines: [COVERED] });
    expect(
      mergeWith(['swift >= 6.4.1'], { ...DARWIN, swift: '6.4-dev' }),
    ).toEqual({
      status: 1,
      lines: [
        proven('swift >= 6.4.1', 'this run: darwin node 22, needs not met'),
      ],
    });
  });
});

describe('a run that cannot settle a condition excuses nothing and proves nothing', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
    repo.put('test/unlock.test.js', "test('unlocks the file', () => {});\n");
  });
  afterEach(() => repo.cleanup());
  const UNLOCK = 'test/unlock.test.js > unlocks the file';
  const twoRules = (lockNeeds, unlockNeeds, extra = {}) =>
    lockSpec([], {
      rules: [
        { id: 'locked', ears: 'THE app SHALL lock the file' },
        { id: 'unlocked', ears: 'THE app SHALL unlock the file' },
      ],
      cases: {
        'R:locked': {
          sees: 'the file is locked',
          tests: [{ test: REF, needs: lockNeeds }],
        },
        'R:unlocked': {
          sees: 'the file is unlocked',
          tests: [{ test: UNLOCK, needs: unlockNeeds }],
        },
      },
      ...extra,
    });

  it('prints SKIPPED TEST for an entry with no machine, and judges the other entries normally', () => {
    repo.writeSpec(twoRules(['darwin'], ['darwin']));
    repo.receipts({
      [LOCK]: repo.entry({ tests: [SKIPPED] }),
      'test/unlock.test.js': repo.entry({
        file: 'test/unlock.test.js',
        machine: LINUX,
        tests: [{ title: 'unlocks the file', status: 'skipped' }],
      }),
    });
    expect(repo.gate()).toEqual({
      status: 1,
      lines: [
        `SKIPPED TEST chflags R:locked ${REF}`,
        `EXCUSED chflags R:unlocked ${UNLOCK}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
      ],
    });
  });

  it('prints SKIPPED TEST for a test that needs swift skipped where no swift was recorded or it could not be read', () => {
    repo.writeSpec(lockSpec(needs('swift >= 6.4')));
    for (const machine of [DARWIN, { ...DARWIN, swift: 'unknown' }]) {
      repo.receipts({ [LOCK]: repo.entry(at(machine, SKIPPED)) });
      expect({ machine, ...repo.gate() }).toEqual({
        machine,
        status: 1,
        lines: [`SKIPPED TEST chflags R:locked ${REF}`],
      });
    }
  });

  it('prints SKIPPED TEST for a test that needs node skipped where the node version could not be read', () => {
    repo.writeSpec(lockSpec(needs('node >= 22')));
    repo.receipts({
      [LOCK]: repo.entry(at({ os: 'linux', node: 'v-next' }, SKIPPED)),
    });
    expect(repo.gate()).toEqual({
      status: 1,
      lines: [`SKIPPED TEST chflags R:locked ${REF}`],
    });
  });

  it('never clears PROVEN NOWHERE with a job entry that has no machine', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('old-attest', { [LOCK]: repo.entry({}) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; old-attest: no machine recorded',
        ),
      ],
    });
  });

  it('never clears PROVEN NOWHERE with a darwin job that recorded no swift for a test that needs swift', () => {
    repo.writeSpec(
      lockSpec(needs('darwin', 'swift >= 6.4'), { status: 'done' }),
    );
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin and swift >= 6.4',
          'this run: linux node 22, needs not met; macos-22: darwin node 22, needs not met',
        ),
      ],
    });
  });

  it('prints SKIPPED TEST, not EXCUSED, for a skip whose recorded machine is missing its os or has a bad os or node', () => {
    for (const [machine, conditions] of [
      [{ node: '22.0.0' }, ['darwin']],
      [{ os: 7, node: '22.0.0' }, ['darwin']],
      [null, ['darwin']],
      ['linux', ['darwin']],
      [{ os: 'linux', node: null }, ['node >= 22']],
      [{ os: 'linux', node: 21 }, ['node >= 22']],
      [{ os: 'linux', node: '22.0.0', swift: 6.3 }, ['swift >= 6.4']],
    ]) {
      repo.writeSpec(lockSpec(needs(...conditions)));
      repo.receipts({ [LOCK]: repo.entry(at(machine, SKIPPED)) });
      expect({ machine, ...repo.gate() }).toEqual({
        machine,
        status: 1,
        lines: [`SKIPPED TEST chflags R:locked ${REF}`],
      });
    }
  });

  it('reads a job entry with no os or a non-text os as no machine recorded under --merge', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('a-no-os', { [LOCK]: repo.entry(at({ node: '22.0.0' })) });
    repo.job('b-os-number', {
      [LOCK]: repo.entry(at({ os: 7, node: '22.0.0' })),
    });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; a-no-os: no machine recorded; b-os-number: no machine recorded',
        ),
      ],
    });
  });
});

describe('a file proof named like a built-in property is judged as any file proof', () => {
  let repo;
  const NAMES = ['constructor', '__proto__', 'toString'];
  beforeEach(() => {
    repo = needsRepo({
      config: {
        fileProofs: [
          {
            kind: 'maestro',
            match: '^(constructor|__proto__|toString)$',
            layers: ['journey'],
          },
        ],
      },
    });
    for (const name of NAMES) repo.put(name, 'appId: com.example.lock\n');
  });
  afterEach(() => repo.cleanup());

  it('covers a case proven by a file named constructor, __proto__ or toString', () => {
    for (const name of NAMES) {
      repo.writeSpec(lockSpec([name]));
      expect({ name, ...repo.gate() }).toEqual({
        name,
        status: 0,
        lines: [COVERED],
      });
    }
  });

  it('covers a file named constructor next to a test with needs, and still excuses that test', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.writeSpec(lockSpec(['constructor', ...needs('darwin')]));
    expect(repo.gate()).toEqual({
      status: 0,
      lines: [
        `EXCUSED chflags R:locked ${REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
        COVERED,
      ],
    });
  });

  it('asks --merge for a darwin pass of the test with needs, and nothing of the file named __proto__', () => {
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.writeSpec(
      lockSpec(['__proto__', ...needs('darwin')], { status: 'done' }),
    );
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [proven('darwin', 'this run: linux node 22, needs not met')],
    });
  });
});

describe('a proof faked to dodge a skip is caught', () => {
  let repo;
  beforeEach(() => {
    repo = needsRepo();
  });
  afterEach(() => repo.cleanup());

  it('shows WEAKENED under --base and still asks for a darwin pass under --merge', () => {
    repo.writeSpec(lockSpec([REF], { status: 'done' }));
    repo.commit();
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [`SKIPPED TEST chflags R:locked ${REF}`],
    });
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    const out = repo.gate(['--merge', '--base', 'main']);
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([
        proven('darwin', 'this run: linux node 22, needs not met'),
        `WEAKENED chflags R:locked: ${REF} now needs darwin`,
      ]),
    });
  });

  it('refuses a hand-written job file without the signature when the key is set', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) }, { key: KEY });
    repo.rawJob(
      'macos-22',
      JSON.stringify({ files: { [LOCK]: repo.entry(at(DARWIN)) } }),
    );
    const out = repo.gate(['--merge'], { key: KEY });
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 1,
      lines: sorted([
        proven('darwin', 'this run: linux node 22, needs not met'),
        `UNSIGNED RECEIPTS ${jobFile('macos-22')}: not signed with the receipt key, so a test run did not write it`,
      ]),
    });
  });

  it('does not clear with a darwin job where the test was skipped or checked nothing', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-14', { [LOCK]: repo.entry(at(DARWIN, SKIPPED)) });
    repo.job('macos-15', { [LOCK]: repo.entry(at(DARWIN, { assertions: 0 })) });
    expect(repo.gate(['--merge'])).toEqual({
      status: 1,
      lines: [
        proven(
          'darwin',
          'this run: linux node 22, needs not met; macos-14: darwin node 22, skipped; macos-15: darwin node 22, no assertion',
        ),
      ],
    });
  });

  it('reads a job file committed to the repo like any other', () => {
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) });
    repo.commit('keep the macos receipts');
    expect(repo.gate(['--merge'])).toEqual({ status: 0, lines: [COVERED] });
  });
});

describe('job receipts are found wherever the gate is pointed', () => {
  let repo;
  let elsewhere;
  beforeEach(() => {
    repo = needsRepo();
    elsewhere = mkdtempSync(join(tmpdir(), 'attest-needs-cwd-'));
    repo.writeSpec(lockSpec(needs('darwin'), { status: 'done' }));
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) });
  });
  afterEach(() => {
    repo.cleanup();
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('reads the jobs folder under --root, never the one in the folder it runs from', () => {
    const proof = JSON.stringify({
      files: { [LOCK]: repo.entry(at(DARWIN)) },
    });
    write(elsewhere, jobFile('macos-22'), proof);
    expect(repo.gate(['--merge'], { cwd: elsewhere })).toEqual({
      status: 1,
      lines: [proven('darwin', 'this run: linux node 22, needs not met')],
    });
    repo.rawJob('macos-22', proof);
    expect(repo.gate(['--merge'], { cwd: elsewhere })).toEqual({
      status: 0,
      lines: [COVERED],
    });
  });

  it('counts a pass from a job with any folder name', () => {
    repo.job('build 7 (arm64).x', { [LOCK]: repo.entry(at(DARWIN)) });
    expect(repo.gate(['--merge'])).toEqual({ status: 0, lines: [COVERED] });
  });

  it('ignores a file sitting directly in the jobs folder', () => {
    repo.job('macos-22', { [LOCK]: repo.entry(at(DARWIN)) }, { key: KEY });
    repo.receipts({ [LOCK]: repo.entry(at(LINUX, SKIPPED)) }, { key: KEY });
    write(repo.dir, `${RECEIPTS}/jobs/receipts.json`, 'not json at all');
    write(repo.dir, `${RECEIPTS}/jobs/notes.txt`, 'hello');
    expect(repo.gate(['--merge'], { key: KEY })).toEqual({
      status: 0,
      lines: [COVERED],
    });
  });
});

describe('a Swift test carries needs like any test', () => {
  let repo;
  const SWIFT = 'Tests/LockTests/LockTests.swift';
  const SWIFT_REF = `${SWIFT} > LockTests > locks the file`;
  const swiftTest = (outcome, extra = {}) => ({
    suites: ['LockTests'],
    suiteNames: ['LockTests'],
    name: 'locksTheFile()',
    displayName: 'locks the file',
    outcome,
    assertions: undefined,
    ...extra,
  });
  const swiftAt = (machine, test, extra = {}) =>
    repo.entry({ machine, file: SWIFT, tests: [test], ...extra });
  const swiftNeeds = [{ test: SWIFT_REF, needs: ['darwin'] }];
  const excusedLine = `EXCUSED chflags R:locked ${SWIFT_REF}: needs darwin, this run was on linux; gate --merge still needs a run where it passed`;
  const nowhere = (runs) =>
    `PROVEN NOWHERE chflags R:locked ${SWIFT_REF}: needs darwin, and no run on such a machine passed it (${runs})`;

  beforeEach(() => {
    repo = needsRepo();
    repo.put(
      SWIFT,
      '@Suite struct LockTests { @Test("locks the file") func locksTheFile() {} }\n',
    );
    repo.writeSpec(lockSpec(swiftNeeds, { status: 'done' }));
    repo.receipts({ [SWIFT]: swiftAt(LINUX, swiftTest('skipped')) });
  });
  afterEach(() => repo.cleanup());

  const withJob = (test, extra) =>
    repo.job('macos', { [SWIFT]: swiftAt(DARWIN, test, extra) });
  const merge = () => repo.gate(['--merge']);
  const proofLines = () =>
    merge().lines.filter((l) => l.startsWith('PROVEN NOWHERE'));

  it('excuses a Swift test that needs darwin and was skipped on linux, and passes the job', () => {
    expect(repo.gate()).toEqual({
      status: 0,
      lines: [excusedLine, COVERED],
    });
  });

  it('counts a darwin job where the Swift test passed with no assertion count', () => {
    withJob(swiftTest('passed'));
    expect(merge().lines).toEqual([
      `UNVERIFIED chflags R:locked ${SWIFT_REF}: passed, but nothing shows it fails when the code is broken. Add a sabotage case.`,
    ]);
  });

  it('prints PROVEN NOWHERE when the darwin job holds the Swift test from older runs, as not run', () => {
    withJob(swiftTest('passed', { stale: true }));
    expect(proofLines()).toEqual([
      nowhere(
        'this run: linux node 22, needs not met; macos: darwin node 22, not run',
      ),
    ]);
  });

  it('prints PROVEN NOWHERE when the darwin job failed the Swift test', () => {
    withJob(swiftTest('failed'));
    expect(proofLines()).toEqual([
      nowhere(
        'this run: linux node 22, needs not met; macos: darwin node 22, failed',
      ),
    ]);
  });

  it('reads a job test written without suites as not run, with no INVALID line and no crash', () => {
    withJob(swiftTest('passed', { suites: undefined }));
    const out = merge();
    expect(out.lines.filter((l) => l.startsWith('INVALID'))).toEqual([]);
    expect(proofLines()).toEqual([
      nowhere(
        'this run: linux node 22, needs not met; macos: darwin node 22, not run',
      ),
    ]);
  });

  it('reads a job test written without suiteNames as not run', () => {
    withJob(swiftTest('passed', { suiteNames: undefined }));
    expect(proofLines()).toEqual([
      nowhere(
        'this run: linux node 22, needs not met; macos: darwin node 22, not run',
      ),
    ]);
  });
});
