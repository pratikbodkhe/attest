// attest run with a fake swift first on PATH. Each test says why real swift cannot reach its state
// on purpose; the streams it plays back are real captures (test/fixtures/swift/streams) with one change.
const { execFileSync, spawn, spawnSync } = require('child_process');
const {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { dirname, join } = require('path');
const { ADAPTER, CLI, REPO, git, sha1, write } = require('./support/repo');
const {
  COULD_NOT_WRITE,
  NEEDS_GIT,
  NO_LIST,
  NO_SKIP_BUILD,
  ONLY_RECEIPTS,
  OLD_TOOLCHAIN,
  RECEIPTS_PATH,
  STOPPED,
  STOPPED_EARLY,
  SWIFT_ONLY,
  TEST,
  alive,
  asLines,
  attest,
  attestRun,
  attestRunAsync,
  attestSaid,
  cleanEnv,
  fakeSwift,
  gitStatus,
  isEvent,
  notRun,
  receiptsBytes,
  receiptsFile,
  receiptsOf,
  records,
  seedReceipts,
  staleRun,
  stream,
  swiftRepo,
  testsIn,
  toText,
  unverified,
  until,
  withoutStreamOptions,
  writeGateSpec,
} = require('./support/swift');

jest.setTimeout(120000);

const TOTALS = 'Tests/CoreTests/TotalsTests.swift';
const SOURCE = 'Sources/Core/Totals.swift';
const FULL = toText(stream('full'));

let dir;
let fake;
const run = (args, env = {}) =>
  attestRun(dir, ['swift', 'test', ...args], { env: { ...fake.env, ...env } });
const scratch = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// A FIFO opens for writing only once attest opens it for reading, however long a busy machine takes. If attest
// ends first, a reader of our own releases the pending open. An attest still running a minute later is
// killed and reads as hung, so the run can never wait for ever.
const feedPipe = async (file, child, done) => {
  let hung;
  let timer;
  const limit = new Promise((r) => (timer = setTimeout(r, 60000))).then(() => {
    hung = 'hung';
    process.kill(-child.pid, 'SIGKILL');
    return done;
  });
  const opening = require('fs').promises.open(file, 'w');
  const first = await Promise.race([
    opening.then((handle) => ({ handle })),
    done.then(() => ({})),
    limit.then(() => ({})),
  ]);
  let fed = false;
  if (first.handle) {
    await first.handle.write(JSON.stringify({ files: {} }));
    await first.handle.close();
    fed = true;
  } else {
    const reader = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    await (await opening).close();
    closeSync(reader);
  }
  const out = await Promise.race([done, limit]);
  clearTimeout(timer);
  return { fed, out: { ...out, status: hung ?? out.status } };
};
const OUTCOMES = 'Tests/CoreTests/OutcomeTests.swift';

beforeEach(() => {
  dir = swiftRepo({ '.': 'core', 'ios/Core': 'ios-core' });
  fake = fakeSwift({ stream: FULL });
});

afterEach(() => {
  if (existsSync(join(dir, '.receipts')))
    chmodSync(join(dir, '.receipts'), 0o755);
  rmSync(dir, { recursive: true, force: true });
  fake.cleanup();
});

// The stream as text with a test's file reached through another path: real swift prints whatever
// path its folder was reached by, so only a fake can pin one path for one test.
const withRoot = (text, root) =>
  text.split('@ROOT@').join(JSON.stringify(root).slice(1, -1));
const movedFile = (id, filePath) =>
  asLines(
    records(stream('full')).map((r) =>
      r.kind === 'test' && r.payload.id === id
        ? {
            ...r,
            payload: {
              ...r.payload,
              sourceLocation: {
                ...r.payload.sourceLocation,
                _filePath: filePath,
              },
            },
          }
        : r,
    ),
  );

describe('the event stream folder', () => {
  test('swift test gets a stream path inside a new 0700 folder in the system temporary folder, gone after the run, and nothing but the receipts folder appears in the project', () => {
    const first = run([]);
    const second = run([]);
    expect([first.status, second.status]).toEqual([0, 0]);
    const calls = fake.testCalls();
    expect(
      calls.map((c) => ({
        parent: realpathSync(dirname(c.streamDir)),
        mode: c.streamDirMode,
        fileWasThere: c.streamExisted,
        leftBehind: existsSync(c.streamDir),
      })),
    ).toEqual([
      {
        parent: realpathSync(tmpdir()),
        mode: 0o700,
        fileWasThere: false,
        leftBehind: false,
      },
      {
        parent: realpathSync(tmpdir()),
        mode: 0o700,
        fileWasThere: false,
        leftBehind: false,
      },
    ]);
    expect(calls[0].streamDir).not.toBe(calls[1].streamDir);
    expect(gitStatus(dir)).toEqual(ONLY_RECEIPTS);
  });

  test('with TMPDIR inside the repository the run starts nothing and says to set TMPDIR outside it', () => {
    const inside = join(dir, 'tmp');
    mkdirSync(inside);
    const out = run([], { TMPDIR: inside });
    expect({
      status: out.status,
      lines: out.lines,
      calls: fake.calls(),
    }).toEqual({
      status: 1,
      lines: [
        `attest run: the temporary folder ${inside} is inside this repository. Set TMPDIR to a folder outside it.`,
      ],
      calls: [],
    });
  });

  test('a TMPDIR link that leads into the repository is refused like the folder itself', () => {
    const inside = join(dir, 'tmp');
    mkdirSync(inside);
    const links = scratch('attest-link-');
    symlinkSync(inside, join(links, 'tmp'));
    try {
      const out = run([], { TMPDIR: join(links, 'tmp') });
      const said = (path) =>
        `attest run: the temporary folder ${path} is inside this repository. Set TMPDIR to a folder outside it.`;
      expect(out.status).toBe(1);
      expect([[said(join(links, 'tmp'))], [said(inside)]]).toContainEqual(
        out.lines,
      );
      expect(fake.calls()).toEqual([]);
    } finally {
      rmSync(links, { recursive: true, force: true });
    }
  });

  test('a temporary folder reached through a link outside the repository works as usual', () => {
    const real = scratch('attest-real-tmp-');
    const links = scratch('attest-link-');
    symlinkSync(real, join(links, 'tmp'));
    try {
      const out = run([], { TMPDIR: join(links, 'tmp') });
      expect({
        status: out.status,
        said: attestSaid(out.lines),
        doubles: testsIn(receiptsOf(dir), TOTALS).find(
          (t) => t.name === 'doubles()',
        )?.outcome,
        leftInTmp: readdirSync(real),
      }).toEqual({ status: 0, said: [], doubles: 'passed', leftInTmp: [] });
    } finally {
      rmSync(real, { recursive: true, force: true });
      rmSync(links, { recursive: true, force: true });
    }
  });
});

describe('what the person types', () => {
  test('each spelling of the event stream options is refused before swift test starts, naming the first such argument as typed', () => {
    const tries = [
      ['--event-stream-output-path=/x'],
      ['--event-stream-output-path', '/x'],
      ['--event-stream-version=0'],
      ['--event-stream-version', '0'],
      ['--experimental-event-stream-output=/x'],
      ['--experimental-event-stream-output', '/x'],
      ['--experimental-event-stream-version=0'],
      ['--experimental-event-stream-version', '0'],
      ['--event-stream-version', '1', '--event-stream-output-path=/y'],
    ];
    const seen = tries.map((extra) => {
      const out = run(['--filter', 'Totals', ...extra]);
      return { typed: extra[0], status: out.status, lines: out.lines };
    });
    expect(seen).toEqual(
      tries.map(([typed]) => ({
        typed,
        status: 1,
        lines: [`attest run sets the event stream itself. Remove ${typed}.`],
      })),
    );
    expect(fake.calls()).toEqual([]);
  });

  test('--filter, --skip, -c release, -Xswiftc and --package-path reach swift test unchanged and in the order typed, with version 0 of the stream, and the run exits with swift test exit code', () => {
    fake.set({ stream: FULL, exit: 3 });
    const typed = [
      '--filter',
      'Totals',
      '--skip',
      'Rounding',
      '-c',
      'release',
      '-Xswiftc',
      '-DFAST',
      '--package-path',
      '.',
    ];
    const out = run(typed);
    expect(fake.testCalls()).toHaveLength(1);
    const [call] = fake.testCalls();
    const versionAt = call.argv.indexOf('--event-stream-version');
    expect({
      status: out.status,
      typed: withoutStreamOptions(call.argv),
      version:
        versionAt >= 0
          ? call.argv[versionAt + 1]
          : call.argv
              .find((a) => a.startsWith('--event-stream-version='))
              ?.split('=')[1],
      paths: call.argv.filter((a) => a.startsWith('--event-stream-output-path'))
        .length,
      written: testsIn(receiptsOf(dir), TOTALS).length,
    }).toEqual({
      status: 3,
      typed: ['test', ...typed],
      version: '0',
      paths: 1,
      written: 11,
    });
  });

  test('--skip-build is refused before swift test starts and receipts stay as they were', () => {
    const before = seedReceipts(dir);
    const out = run(['--skip-build']);
    expect({
      status: out.status,
      lines: out.lines,
      calls: fake.calls(),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({ status: 1, lines: [NO_SKIP_BUILD], calls: [], kept: true });
  });

  test('commands other than exactly swift test, and listing tests, run nothing; attest run without -- prints UNEXPECTED ARGUMENT and the usage', () => {
    const commands = [
      [['xcrun', 'swift', 'test'], SWIFT_ONLY],
      [['/usr/bin/swift', 'test'], SWIFT_ONLY],
      [['env', 'FOO=1', 'swift', 'test'], SWIFT_ONLY],
      [['xcodebuild', 'test'], SWIFT_ONLY],
      [['swift', 'build'], SWIFT_ONLY],
      [['swift', 'test', 'list'], NO_LIST],
      [['swift', 'test', '--list-tests'], NO_LIST],
      [['swift', 'test', '--filter', 'Totals', '--list-tests'], NO_LIST],
    ];
    const seen = commands.map(([command]) => {
      const out = attestRun(dir, command, { env: fake.env });
      return { command, status: out.status, lines: out.lines };
    });
    expect(seen).toEqual(
      commands.map(([command, line]) => ({
        command,
        status: 1,
        lines: [line],
      })),
    );
    expect(fake.calls()).toEqual([]);
    expect(receiptsBytes(dir)).toBe(null);
    const bare = attestRun(dir, ['swift', 'test'], {
      env: fake.env,
      cliArgs: ['run'],
    });
    expect(bare.status).toBe(1);
    expect(bare.lines[0]).toBe('UNEXPECTED ARGUMENT swift');
    expect(bare.lines[1].startsWith('usage: attest ')).toBe(true);
    expect(bare.lines).toHaveLength(2);
  });

  test('outside a git repository the run starts nothing and says to run git init', () => {
    const bare = scratch('attest-no-git-');
    try {
      writeFileSync(
        join(bare, 'Package.swift'),
        '// swift-tools-version: 6.0\n',
      );
      const out = attestRun(bare, ['swift', 'test'], {
        env: { ...fake.env, GIT_CEILING_DIRECTORIES: dirname(bare) },
      });
      expect({
        status: out.status,
        lines: out.lines,
        calls: fake.calls(),
      }).toEqual({
        status: 1,
        lines: [NEEDS_GIT],
        calls: [],
      });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe('how swift test ended', () => {
  // The error Swift 6.4 prints for an option it does not know; a toolchain older than 6.0 prints it
  // for the event stream options. No old toolchain is on this machine, so the fake plays it.
  const unknownOption = (option) =>
    `error: Unknown option '${option}'\nUsage: swift test <options> <subcommand>\n  See 'test -help' for more information.\n`;
  const sorted = (all) => [...all].sort();

  test('a toolchain that rejects the event stream options gives its own error, then the needs Swift 6.0 line, exit 1, no receipts written', () => {
    const before = seedReceipts(dir);
    fake.set({
      stderr: unknownOption('--event-stream-output-path'),
      exit: 64,
    });
    const out = run([]);
    expect({
      status: out.status,
      lines: sorted(out.lines),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      status: 1,
      lines: sorted([
        "error: Unknown option '--event-stream-output-path'",
        'Usage: swift test <options> <subcommand>',
        "  See 'test -help' for more information.",
        OLD_TOOLCHAIN,
      ]),
      kept: true,
    });
  });

  test('an unknown option error that names another option is a stop before any test ran, never the old toolchain line', () => {
    fake.set({ stderr: unknownOption('--bogus'), exit: 64 });
    const out = run([]);
    expect({ status: out.status, said: attestSaid(out.lines) }).toEqual({
      status: 64,
      said: [STOPPED_EARLY],
    });
  });

  test('swift test that exits 0 without a stream, or with a stream that holds no start of run, exits 1 with the stopped before any test ran line', () => {
    const before = seedReceipts(dir);
    const seen = [{ exit: 0 }, { exit: 0, stream: '' }].map((step) => {
      fake.set(step);
      const out = run([]);
      return { status: out.status, lines: out.lines };
    });
    expect(seen).toEqual([
      { status: 1, lines: [STOPPED_EARLY] },
      { status: 1, lines: [STOPPED_EARLY] },
    ]);
    expect(receiptsBytes(dir).equals(before)).toBe(true);
  });

  test('when swift test stops before any test ran and a file also changed, only the stopped line prints, with swift test exit code', () => {
    fake.set({
      stderr: 'error: fake build failed\n',
      exit: 2,
      edits: [{ path: join(dir, SOURCE), content: 'public func add() {}\n' }],
    });
    const out = run([]);
    expect({ status: out.status, lines: sorted(out.lines) }).toEqual({
      status: 2,
      lines: sorted(['error: fake build failed', STOPPED_EARLY]),
    });
  });

  test('a crash while a file changed prints only the STALE RUN line', () => {
    // A crash stream is the full run cut after a test started: real swift would need a test that
    // both crashes and edits the tree, which the fixture keeps apart.
    const all = stream('full');
    const started = all.findIndex((l) =>
      isEvent(JSON.parse(l), 'testStarted', TEST.doubles),
    );
    fake.set({
      stream: toText(all.slice(0, started + 1)),
      exit: 1,
      edits: [{ path: join(dir, SOURCE), content: 'public func add() {}\n' }],
    });
    const out = run([]);
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [staleRun(SOURCE)],
    });
  });

  test('a file edited during the run gives STALE RUN naming the first changed file in path order, and no receipts are written', () => {
    const before = seedReceipts(dir);
    fake.set({
      stream: FULL,
      edits: [
        { path: join(dir, SOURCE), content: 'public func add() {}\n' },
        { path: join(dir, 'Package.swift'), content: '// changed\n' },
      ],
    });
    const out = run([]);
    expect({
      status: out.status,
      lines: out.lines,
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({ status: 1, lines: [staleRun('Package.swift')], kept: true });
  });
});

describe('a stream attest cannot read in full', () => {
  // Real swift writes whole JSON lines of version 0 with known kinds and ends its run, so each
  // broken stream below is a real capture with one change.
  const full = () => records(stream('full'));
  const at = (all, kind, id) => all.findIndex((r) => isEvent(r, kind, id));
  const unreadable = (text) => {
    const before = seedReceipts(dir);
    fake.set({ stream: text, exit: 0 });
    const out = run([]);
    return {
      status: out.status,
      lines: out.lines,
      kept: receiptsBytes(dir).equals(before),
    };
  };
  const expected = (line) => ({ status: 1, lines: [line], kept: true });

  test('a stream whose last line is cut prints line N is not JSON and writes nothing; a receipts.json that is itself torn prints INVALID at the gate', () => {
    const all = stream('full');
    const last = all.at(-1);
    const torn = [...all.slice(0, -1), last.slice(0, last.length / 2)];
    expect(unreadable(torn.join('\n'))).toEqual(
      expected(`UNREADABLE RUN: line ${all.length} is not JSON`),
    );
    writeFileSync(receiptsFile(dir), '{"files": {"Tests/Core');
    writeGateSpec(dir, { adds: `${TOTALS} > Totals > adds()` });
    expect(attest(dir, ['gate']).lines).toEqual([
      `INVALID ${RECEIPTS_PATH}: malformed`,
    ]);
  });

  test('a record of another version prints unknown version', () => {
    const all = full();
    all[3] = { ...all[3], version: 1 };
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected('UNREADABLE RUN: unknown version 1'),
    );
  });

  test('an event kind attest does not know prints its kind and line', () => {
    const all = full();
    all.splice(2, 0, {
      kind: 'event',
      payload: {
        ...all[at(all, 'testStarted', TEST.doubles)].payload,
        kind: 'testWobbled',
      },
      version: 0,
    });
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected('UNREADABLE RUN: unknown record kind testWobbled on line 3'),
    );
  });

  test('a known record without its payload prints the line and the missing field', () => {
    const all = full();
    const i = at(all, 'testStarted', TEST.doubles);
    const { payload, ...rest } = all[i];
    all[i] = rest;
    expect(payload).toBeDefined();
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected(`UNREADABLE RUN: line ${i + 1} is missing payload`),
    );
  });

  test('a payload of the wrong type counts as missing', () => {
    const all = full();
    const i = at(all, 'testStarted', TEST.doubles);
    all[i] = { ...all[i], payload: 'testStarted' };
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected(`UNREADABLE RUN: line ${i + 1} is missing payload`),
    );
  });

  test('a test that ended without starting is named', () => {
    const all = full();
    all.splice(at(all, 'testStarted', TEST.doubles), 1);
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected(`UNREADABLE RUN: ${TEST.doubles} ended without starting`),
    );
  });

  test('tests that started and did not end are all named', () => {
    const all = full();
    all.splice(at(all, 'testEnded', TEST.doubles), 1);
    all.splice(at(all, 'testEnded', TEST.parses), 1);
    const out = unreadable(toText(asLines(all)));
    expect({ status: out.status, kept: out.kept }).toEqual({
      status: 1,
      kept: true,
    });
    expect([
      [
        `UNREADABLE RUN: these tests started and did not end: ${TEST.doubles}, ${TEST.parses}`,
      ],
      [
        `UNREADABLE RUN: these tests started and did not end: ${TEST.parses}, ${TEST.doubles}`,
      ],
    ]).toContainEqual(out.lines);
  });

  test('a stream cut before its run ended prints no end of run', () => {
    const all = full();
    expect(all.at(-1).payload.kind).toBe('runEnded');
    expect(unreadable(toText(asLines(all.slice(0, -1))))).toEqual(
      expected('UNREADABLE RUN: no end of run'),
    );
  });

  test('with several problems the first reason in the rule order wins, not the first line', () => {
    const all = full();
    all.splice(1, 0, {
      kind: 'event',
      payload: { kind: 'testWobbled' },
      version: 0,
    });
    const text = asLines(all);
    text[text.length - 1] = text.at(-1).slice(0, 20);
    expect(unreadable(text.join('\n'))).toEqual(
      expected(`UNREADABLE RUN: line ${text.length} is not JSON`),
    );
  });

  test('fields attest does not know and the real valueAttached record are ignored and receipts are written as usual', () => {
    const all = full();
    expect(all.some((r) => isEvent(r, 'valueAttached'))).toBe(true);
    const i = at(all, 'testStarted', TEST.doubles);
    all[i] = {
      ...all[i],
      _added: 1,
      payload: { ...all[i].payload, _notYetKnown: true },
    };
    fake.set({ stream: toText(asLines(all)) });
    const out = run([]);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      parses: testsIn(receiptsOf(dir), TOTALS).find(
        (t) => t.name === 'parses()',
      )?.outcome,
      doubles: testsIn(receiptsOf(dir), TOTALS).find(
        (t) => t.name === 'doubles()',
      )?.outcome,
    }).toEqual({ status: 0, said: [], parses: 'passed', doubles: 'passed' });
  });

  test('an issue that arrives after its test ended still fails that test', () => {
    // Swift ties an issue to its test through task-local values, which a detached task loses, so a
    // real late issue cannot be placed after testEnded on purpose. The issue is a real capture.
    const issue = records(stream('outcomes')).find((r) =>
      isEvent(r, 'issueRecorded', TEST.failsCheck),
    );
    const all = full();
    all.splice(at(all, 'testEnded', TEST.doubles) + 1, 0, {
      ...issue,
      payload: { ...issue.payload, testID: TEST.doubles },
    });
    fake.set({ stream: toText(asLines(all)) });
    run([]);
    expect(
      testsIn(receiptsOf(dir), TOTALS)
        .filter((t) => t.name === 'doubles()')
        .map((t) => [t.outcome, t.failure]),
    ).toEqual([['failed', 'check']]);
  });

  test('a failed #expect from Swift 6.0 to 6.3, whose stream has no _expression, is failure check, and a recorded issue whose comment reads Expectation failed stays other', () => {
    // Only Swift 6.4 and later write _expression; every release since 6.0 opens a failed check's first
    // message with "Expectation failed: ", which Issue.record can never write there.
    const issues = records(stream('outcomes')).filter((r) =>
      isEvent(r, 'issueRecorded'),
    );
    const check = issues.find((r) => r.payload.testID === TEST.failsCheck);
    const { _expression, ...older } = check.payload.issue;
    expect(_expression).toBeDefined();
    const recorded = issues.find((r) =>
      r.payload.testID.startsWith('CoreTests.Outcomes/recordsIssue()/'),
    );
    expect(recorded.payload.messages[0].text).toBe('Issue recorded');
    const all = full();
    all.splice(at(all, 'testEnded', TEST.doubles), 0, {
      ...check,
      payload: { ...check.payload, testID: TEST.doubles, issue: older },
    });
    all.splice(at(all, 'testEnded', TEST.parses), 0, {
      ...recorded,
      payload: {
        ...recorded.payload,
        testID: TEST.parses,
        messages: [
          recorded.payload.messages[0],
          { symbol: 'details', text: 'Expectation failed: forged' },
        ],
      },
    });
    fake.set({ stream: toText(asLines(all)), exit: 1 });
    const out = run([]);
    const failures = (name) =>
      testsIn(receiptsOf(dir), TOTALS)
        .filter((t) => t.name === name)
        .map((t) => [t.outcome, t.failure]);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      doubles: failures('doubles()'),
      parses: failures('parses()'),
    }).toEqual({
      status: 1,
      said: [],
      doubles: [['failed', 'check']],
      parses: [['failed', 'other']],
    });
  });

  test('a time limit issue from a real capture fails its test with failure other', () => {
    // A real time limit takes a minute to pass, so its issue is a capture spliced into a test of the full run.
    const issue = records(stream('time-limit')).find((r) =>
      isEvent(r, 'issueRecorded', TEST.overTime),
    );
    expect(issue.payload.messages[0].text).toBe(
      'Time limit was exceeded: 60.000 seconds',
    );
    const all = full();
    all.splice(at(all, 'testEnded', TEST.doubles), 0, {
      ...issue,
      payload: { ...issue.payload, testID: TEST.doubles },
    });
    fake.set({ stream: toText(asLines(all)), exit: 1 });
    const out = run([]);
    expect({
      status: out.status,
      said: attestSaid(out.lines),
      doubles: testsIn(receiptsOf(dir), TOTALS)
        .filter((t) => t.name === 'doubles()')
        .map((t) => [t.outcome, t.failure]),
    }).toEqual({ status: 1, said: [], doubles: [['failed', 'other']] });
  });

  test('the real stream of a test whose second argument was cancelled gives one skipped receipt and no UNREADABLE line', () => {
    const played = stream('cancel');
    expect(records(played).some((r) => isEvent(r, 'testCaseCancelled'))).toBe(
      true,
    );
    fake.set({ stream: toText(played) });
    const out = run([]);
    expect({
      status: out.status,
      lines: out.lines,
      tests: testsIn(receiptsOf(dir), OUTCOMES),
    }).toEqual({
      status: 0,
      lines: [],
      tests: [
        {
          suites: ['CancelsArgument'],
          name: 'cancelsSecond(_:)',
          displayName: null,
          outcome: 'skipped',
          failure: null,
          assertions: null,
        },
      ],
    });
  });
});

describe('where a test file lives', () => {
  test('a test file reached through a link to the repository gets its normal key, never one with ../', () => {
    const links = scratch('attest-alias-');
    symlinkSync(dir, join(links, 'repo'));
    try {
      fake.set({ stream: FULL, root: join(links, 'repo') });
      const out = run([]);
      const keys = Object.keys(receiptsOf(dir) ?? {});
      expect({
        status: out.status,
        keys: keys.sort(),
        doubles: testsIn(receiptsOf(dir), TOTALS).find(
          (t) => t.name === 'doubles()',
        )?.outcome,
      }).toEqual({
        status: 0,
        keys: [
          'Tests/CoreTests/OutcomeTests.swift',
          'Tests/CoreTests/RawNameTests.swift',
          'Tests/CoreTests/RunControlTests.swift',
          TOTALS,
        ],
        doubles: 'passed',
      });
    } finally {
      rmSync(links, { recursive: true, force: true });
    }
  });

  test('a test whose file is outside the repository writes no receipts and names the test and its path', () => {
    const elsewhere = scratch('attest-elsewhere-');
    const file = write(elsewhere, TOTALS, readFileSync(join(dir, TOTALS)));
    try {
      const before = seedReceipts(dir);
      fake.set({
        stream: withRoot(toText(movedFile(TEST.doubles, file)), dir),
      });
      const out = run([]);
      expect({
        status: out.status,
        lines: out.lines,
        kept: receiptsBytes(dir).equals(before),
      }).toEqual({
        status: 1,
        lines: [
          `UNREADABLE RUN: ${TEST.doubles} is in ${file}, which is outside this repository`,
        ],
        kept: true,
      });
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  test('a test file inside a git submodule counts as outside the repository', () => {
    const sub = swiftRepo({ '.': 'ios-core' });
    try {
      git(
        dir,
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '-q',
        sub,
        'Vendor',
      );
      git(dir, 'commit', '-q', '-m', 'vendor');
      const file = join(dir, 'Vendor', TOTALS);
      const before = seedReceipts(dir);
      fake.set({
        stream: withRoot(toText(movedFile(TEST.doubles, file)), dir),
      });
      const out = run([]);
      expect({
        status: out.status,
        lines: out.lines,
        kept: receiptsBytes(dir).equals(before),
      }).toEqual({
        status: 1,
        lines: [
          `UNREADABLE RUN: ${TEST.doubles} is in ${file}, which is outside this repository`,
        ],
        kept: true,
      });
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  test('a test that claims another test file through #sourceLocation gets its receipt under that file, where a same-named test gives AMBIGUOUS TEST', () => {
    // A second adds() in suite Totals, declared in another file whose #sourceLocation names
    // TotalsTests.swift. The real fixture keeps one adds() so its other refs stay unique.
    const claimed = 'CoreTests.Totals/adds()/Claimed.swift:3:4';
    const all = records(stream('full'));
    const same = (r) => r.kind === 'test' && r.payload.id === TEST.adds;
    const twin = (r) =>
      same(r)
        ? { ...r, payload: { ...r.payload, id: claimed } }
        : { ...r, payload: { ...r.payload, testID: claimed } };
    const extra = all
      .filter(
        (r) =>
          same(r) ||
          isEvent(r, 'testStarted', TEST.adds) ||
          isEvent(r, 'testEnded', TEST.adds),
      )
      .map(twin);
    all.splice(-1, 0, ...extra.filter((r) => r.kind === 'event'));
    all.splice(1, 0, ...extra.filter((r) => r.kind === 'test'));
    fake.set({ stream: toText(asLines(all)) });
    expect(run([]).status).toBe(0);
    expect(
      testsIn(receiptsOf(dir), TOTALS).filter((t) => t.name === 'adds()'),
    ).toHaveLength(2);
    const ref = `${TOTALS} > Totals > adds()`;
    writeGateSpec(dir, { adds: ref });
    expect(attestSaid(attest(dir, ['gate']).lines)).toEqual([
      `AMBIGUOUS TEST totals R:adds ${ref}: 2 tests have this title`,
    ]);
  });
});

describe('writing the receipts file', () => {
  const lockFile = () => join(dir, '.receipts', '.lock');
  const holdLock = (ageSeconds = 0) => {
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(lockFile(), String(process.pid));
    const when = Date.now() / 1000 - ageSeconds;
    utimesSync(lockFile(), when, when);
  };

  test('a lock another attest command holds for 10 seconds stops the run with the could not write line, although the tests passed', () => {
    const before = seedReceipts(dir);
    holdLock();
    const started = Date.now();
    const out = run([]);
    expect({
      status: out.status,
      lines: out.lines,
      waitedTenSeconds: Date.now() - started >= 9500,
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      status: 1,
      lines: [
        `${COULD_NOT_WRITE}another attest command holds ${RECEIPTS_PATH.replace(/receipts\.json$/, '.lock')}`,
      ],
      waitedTenSeconds: true,
      kept: true,
    });
  });

  test('a lock older than 60 seconds is taken over without a line', () => {
    holdLock(120);
    const out = run([]);
    expect({
      status: out.status,
      lines: out.lines,
      written: testsIn(receiptsOf(dir), TOTALS).length,
      lockLeft: existsSync(lockFile()),
    }).toEqual({ status: 0, lines: [], written: 11, lockLeft: false });
  });

  test('a receipts folder that cannot be written prints the could not write line with the reason, exit 1, although swift test passed', () => {
    const before = seedReceipts(dir);
    chmodSync(join(dir, '.receipts'), 0o555);
    const out = run([]);
    chmodSync(join(dir, '.receipts'), 0o755);
    expect({
      status: out.status,
      lines: out.lines,
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      status: 1,
      lines: [
        `${COULD_NOT_WRITE}EACCES: permission denied, open '${lockFile()}'`,
      ],
      kept: true,
    });
  });

  // A file made impossible to replace while its folder stays writable: chflags uchg on macOS, and on Linux
  // chattr +i, which needs passwordless sudo (the CI runners have it); without it the test fails, never skips.
  test('a rename that fails prints the could not write line with the reason, and .receipts then holds only receipts.json as it was', () => {
    const before = seedReceipts(dir);
    const lock = (on) =>
      process.platform === 'darwin'
        ? execFileSync('chflags', [on ? 'uchg' : 'nouchg', receiptsFile(dir)])
        : execFileSync('sudo', [
            '-n',
            'chattr',
            on ? '+i' : '-i',
            receiptsFile(dir),
          ]);
    lock(true);
    let out;
    try {
      out = run([]);
    } finally {
      lock(false);
    }
    expect({
      status: out.status,
      lines: out.lines.map((l) =>
        l.replace(/\/\.receipts\/[^'/]+' -> /, "/<new file>' -> "),
      ),
      inFolder: readdirSync(join(dir, '.receipts')),
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({
      status: 1,
      lines: [
        `${COULD_NOT_WRITE}EPERM: operation not permitted, rename '${dir}/<new file>' -> '${receiptsFile(dir)}'`,
      ],
      inFolder: ['receipts.json'],
      kept: true,
    });
  });

  test('new receipts replace the file by a rename: a reader holding the old file still has it whole, and no temporary file or lock is left', () => {
    const before = seedReceipts(dir);
    const holder = scratch('attest-holder-');
    try {
      linkSync(receiptsFile(dir), join(holder, 'old.json'));
      expect(run([]).status).toBe(0);
      expect({
        oldStillWhole: readFileSync(join(holder, 'old.json')).equals(before),
        newWritten: testsIn(receiptsOf(dir), TOTALS).length,
        inFolder: readdirSync(join(dir, '.receipts')),
      }).toEqual({
        oldStillWhole: true,
        newWritten: 11,
        inFolder: ['receipts.json'],
      });
    } finally {
      rmSync(holder, { recursive: true, force: true });
    }
  });

  test('two runs that end while another attest command holds the lock, one full and one with --filter Totals in the same package, both land in receipts.json once the lock is released', async () => {
    // The full run's stream has no adds() and the filtered run fails adds(), so each run leaves a result
    // only it can give. A receipts file of 10 MB makes reading it take far longer than the 50 ms between
    // two tries for the lock, so two writers that did not take turns would both read the old file.
    const other = fakeSwift();
    try {
      const issue = records(stream('outcomes')).find((r) =>
        isEvent(r, 'issueRecorded', TEST.failsCheck),
      );
      const all = records(stream('full'));
      const withoutAdds = all.filter(
        (r) =>
          (r.kind === 'test' ? r.payload.id : r.payload.testID) !== TEST.adds,
      );
      const addsFails = [...all];
      addsFails.splice(
        addsFails.findIndex((r) => isEvent(r, 'testEnded', TEST.adds)),
        0,
        { ...issue, payload: { ...issue.payload, testID: TEST.adds } },
      );
      fake.set({ stream: toText(asLines(withoutAdds)) });
      other.set({
        stream: toText(asLines(addsFails)),
        honorFilter: true,
        exit: 1,
      });
      const big = { sha1: 'old', tree: 'old', tests: [] };
      seedReceipts(
        dir,
        Object.fromEntries(
          Array.from({ length: 100000 }, (_, i) => [`gone/${i}.test.js`, big]),
        ),
      );
      holdLock();
      const a = attestRunAsync(dir, ['swift', 'test'], { env: fake.env });
      const b = attestRunAsync(dir, ['swift', 'test', '--filter', 'Totals'], {
        env: other.env,
      });
      const ended = (f) =>
        f.testCalls().length === 1 && !alive(f.testCalls()[0].pid);
      expect(await until(() => ended(fake) && ended(other), 30000)).toBe(true);
      // Both now wait for the lock; releasing it starts them at the same moment.
      await pause(1000);
      rmSync(lockFile());
      const [ra, rb] = await Promise.all([a.done, b.done]);
      const files = receiptsOf(dir);
      expect({
        statuses: [ra.status, rb.status],
        lines: [ra.lines, rb.lines],
        keys: Object.keys(files ?? {}).sort(),
        adds: testsIn(files, TOTALS)
          .filter((t) => t.name === 'adds()')
          .map((t) => [t.outcome, t.failure]),
        doubles: testsIn(files, TOTALS).filter((t) => t.name === 'doubles()')
          .length,
      }).toEqual({
        statuses: [0, 1],
        lines: [[], []],
        keys: [
          OUTCOMES,
          'Tests/CoreTests/RawNameTests.swift',
          'Tests/CoreTests/RunControlTests.swift',
          TOTALS,
        ],
        adds: [['failed', 'check']],
        doubles: 1,
      });
    } finally {
      other.cleanup();
    }
  });

  test('a file edited while attest waits for the lock after the tests ended gives STALE RUN naming it, exit 1, receipts as they were', async () => {
    const before = seedReceipts(dir);
    holdLock();
    const { done } = attestRunAsync(dir, ['swift', 'test'], {
      env: fake.env,
    });
    expect(await until(() => fake.testCalls().length === 1, 15000)).toBe(true);
    const [call] = fake.testCalls();
    expect(await until(() => !alive(call.pid), 15000)).toBe(true);
    // swift test has ended; attest now waits for the lock another command holds.
    await pause(1500);
    writeFileSync(
      join(dir, SOURCE),
      `${readFileSync(join(dir, SOURCE), 'utf8')}\n// edited while attest waited\n`,
    );
    rmSync(lockFile());
    const out = await done;
    expect({
      status: out.status,
      lines: out.lines,
      kept: receiptsBytes(dir).equals(before),
    }).toEqual({ status: 1, lines: [staleRun(SOURCE)], kept: true });
  });

  test('Ctrl-C while attest writes the receipts leaves no lock and no temporary file', async () => {
    // receipts.json is a pipe, so attest stays inside its write, holding its lock, until the test feeds it.
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    execFileSync('mkfifo', [receiptsFile(dir)]);
    const { child, done } = attestRunAsync(dir, ['swift', 'test'], {
      env: fake.env,
    });
    expect(await until(() => existsSync(lockFile()), 15000)).toBe(true);
    process.kill(-child.pid, 'SIGINT');
    const { out } = await feedPipe(receiptsFile(dir), child, done);
    expect({
      hung: out.status === 'hung',
      lock: existsSync(lockFile()),
      others: readdirSync(join(dir, '.receipts')).filter(
        (name) => name !== 'receipts.json',
      ),
    }).toEqual({ hung: false, lock: false, others: [] });
  });

  test('Ctrl-C during the receipts write lets the write finish, then prints the stopped after the receipts were written line, exit 130, and receipts.json holds the new results', async () => {
    // receipts.json is a pipe, so attest stays inside its write, holding its lock, until the test feeds it.
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    execFileSync('mkfifo', [receiptsFile(dir)]);
    const { child, done } = attestRunAsync(dir, ['swift', 'test'], {
      env: fake.env,
    });
    const locked = await until(() => existsSync(lockFile()), 15000);
    process.kill(-child.pid, 'SIGINT');
    const { fed, out } = await feedPipe(receiptsFile(dir), child, done);
    expect({
      locked,
      fed,
      status: out.status,
      lines: out.lines,
      written: statSync(receiptsFile(dir)).isFile()
        ? testsIn(receiptsOf(dir), TOTALS).length
        : 0,
      lock: existsSync(lockFile()),
      others: readdirSync(join(dir, '.receipts')).filter(
        (name) => name !== 'receipts.json',
      ),
    }).toEqual({
      locked: true,
      fed: true,
      status: 130,
      lines: ['attest run: stopped after the receipts were written.'],
      written: 11,
      lock: false,
      others: [],
    });
  });

  // Loaded into each attest command (NODE_OPTIONS --require): the moment a command finds the receipts lock older
  // than 60 seconds, it waits for the other command to find the same; the first then goes on, and the second
  // goes on only after the first has made its own lock, with the old lock's state it saw. A takeover that is
  // not atomic then removes the first command's lock.
  const BARRIER = `const fs = require('fs');
const path = require('path');
const dir = process.env.LOCK_BARRIER;
const LOCK = path.join('.receipts', '.lock');
const realStat = fs.statSync;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let held = false;
const hold = (p, st) => {
  if (held || !dir || !st || !String(p).endsWith(LOCK) || Date.now() - Number(st.mtimeMs) <= 60000) return;
  held = true;
  let first = true;
  try { fs.writeFileSync(path.join(dir, 'first'), String(process.pid), { flag: 'wx' }); } catch { first = false; }
  fs.writeFileSync(path.join(dir, 'arrived-' + process.pid), '');
  const end = Date.now() + 10000;
  while (fs.readdirSync(dir).filter((n) => n.startsWith('arrived-')).length < 2 && Date.now() < end) sleep(5);
  if (first) return;
  while (Date.now() < end) {
    const now = realStat(p, { throwIfNoEntry: false });
    if (now && Number(now.mtimeMs) !== Number(st.mtimeMs)) break;
    sleep(5);
  }
};
for (const name of ['statSync', 'lstatSync']) {
  const real = fs[name];
  fs[name] = function (p, ...rest) {
    const st = real.call(this, p, ...rest);
    hold(p, st);
    return st;
  };
}
`;

  test('when two commands find the same lock older than 60 seconds, exactly one takes it over: both results land in receipts.json and no lock is left', async () => {
    // As in the test above, each run leaves a result only it can give, and a receipts file of 10 MB keeps
    // the first writer inside its write long after the second one finds the old lock, yet well inside the
    // 10 seconds the second waits for the lock, however loaded the machine.
    const other = fakeSwift();
    const barrier = scratch('attest-lock-barrier-');
    const preload = join(other.home, 'barrier.cjs');
    writeFileSync(preload, BARRIER);
    try {
      const issue = records(stream('outcomes')).find((r) =>
        isEvent(r, 'issueRecorded', TEST.failsCheck),
      );
      const all = records(stream('full'));
      const withoutAdds = all.filter(
        (r) =>
          (r.kind === 'test' ? r.payload.id : r.payload.testID) !== TEST.adds,
      );
      const addsFails = [...all];
      addsFails.splice(
        addsFails.findIndex((r) => isEvent(r, 'testEnded', TEST.adds)),
        0,
        { ...issue, payload: { ...issue.payload, testID: TEST.adds } },
      );
      fake.set({ stream: toText(asLines(withoutAdds)) });
      other.set({
        stream: toText(asLines(addsFails)),
        honorFilter: true,
        exit: 1,
      });
      const big = { sha1: 'old', tree: 'old', tests: [] };
      seedReceipts(
        dir,
        Object.fromEntries(
          Array.from({ length: 100000 }, (_, i) => [`gone/${i}.test.js`, big]),
        ),
      );
      holdLock();
      const held = {
        NODE_OPTIONS: `--require ${preload}`,
        LOCK_BARRIER: barrier,
      };
      const a = attestRunAsync(dir, ['swift', 'test'], {
        env: { ...fake.env, ...held },
      });
      const b = attestRunAsync(dir, ['swift', 'test', '--filter', 'Totals'], {
        env: { ...other.env, ...held },
      });
      const ended = (f) =>
        f.testCalls().length === 1 && !alive(f.testCalls()[0].pid);
      const bothWaiting = await until(() => ended(fake) && ended(other), 30000);
      // Both now wait for the lock; aging it past 60 seconds lets both find it old at once.
      await pause(1000);
      const old = Date.now() / 1000 - 120;
      utimesSync(lockFile(), old, old);
      const [ra, rb] = await Promise.all([a.done, b.done]);
      const files = receiptsOf(dir);
      expect({
        bothWaiting,
        statuses: [ra.status, rb.status],
        lines: [ra.lines, rb.lines],
        keys: Object.keys(files ?? {}).sort(),
        adds: testsIn(files, TOTALS)
          .filter((t) => t.name === 'adds()')
          .map((t) => [t.outcome, t.failure]),
        doubles: testsIn(files, TOTALS).filter((t) => t.name === 'doubles()')
          .length,
        lock: existsSync(lockFile()),
      }).toEqual({
        bothWaiting: true,
        statuses: [0, 1],
        lines: [[], []],
        keys: [
          OUTCOMES,
          'Tests/CoreTests/RawNameTests.swift',
          'Tests/CoreTests/RunControlTests.swift',
          TOTALS,
        ],
        adds: [['failed', 'check']],
        doubles: 1,
        lock: false,
      });
    } finally {
      other.cleanup();
      rmSync(barrier, { recursive: true, force: true });
    }
  });

  test('Ctrl-C while attest waits for a lock another command holds leaves that lock in place and receipts as they were', async () => {
    const before = seedReceipts(dir);
    holdLock();
    const { child, done } = attestRunAsync(dir, ['swift', 'test'], {
      env: fake.env,
    });
    expect(await until(() => fake.testCalls().length === 1, 15000)).toBe(true);
    const [call] = fake.testCalls();
    expect(await until(() => !alive(call.pid), 15000)).toBe(true);
    await pause(1000);
    process.kill(-child.pid, 'SIGINT');
    await done;
    expect({
      lock: existsSync(lockFile()) && readFileSync(lockFile(), 'utf8'),
      kept: receiptsBytes(dir).equals(before),
      others: readdirSync(join(dir, '.receipts')).filter(
        (name) => name !== 'receipts.json' && name !== '.lock',
      ),
    }).toEqual({ lock: String(process.pid), kept: true, others: [] });
  });

  test('a takeover claim a killed command left next to a lock older than 60 seconds is abandoned after 10 seconds: the run takes the lock over or prints the could not write line, and never waits 25 seconds', () => {
    const before = seedReceipts(dir);
    holdLock(120);
    // The claim a command makes before it removes an old lock, named after that lock, as a command
    // killed between the two leaves it.
    const old = statSync(lockFile());
    const claim = join(
      dir,
      '.receipts',
      `.lock.takeover-${old.ino}-${old.mtimeMs}`,
    );
    writeFileSync(claim, '');
    const started = Date.now();
    // Killed outright at 40 seconds: a command spinning on the lock never yields to a gentler signal.
    const ran = spawnSync('node', [CLI, 'run', '--', 'swift', 'test'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 40000,
      killSignal: 'SIGKILL',
      env: cleanEnv(fake.env),
    });
    const took = Date.now() - started;
    const out = {
      status: ran.status,
      lines: `${ran.stdout ?? ''}${ran.stderr ?? ''}`
        .split('\n')
        .filter((l) => l.trim()),
    };
    const seen = {
      status: out.status,
      lines: out.lines,
      afterTenSeconds: took >= 9500,
      beforeTwentyFive: took < 25000,
      claimLeft: existsSync(claim),
      lockLeft: existsSync(lockFile()),
    };
    const tookOver = {
      status: 0,
      lines: [],
      afterTenSeconds: true,
      beforeTwentyFive: true,
      claimLeft: false,
      lockLeft: false,
      written: 11,
    };
    const gaveUp = {
      status: 1,
      lines: [
        `${COULD_NOT_WRITE}another attest command holds ${RECEIPTS_PATH.replace(/receipts\.json$/, '.lock')}`,
      ],
      afterTenSeconds: true,
      beforeTwentyFive: true,
      claimLeft: seen.claimLeft,
      lockLeft: true,
      kept: true,
    };
    expect(
      out.status === 0
        ? { ...seen, written: testsIn(receiptsOf(dir), TOTALS).length }
        : { ...seen, kept: receiptsBytes(dir)?.equals(before) ?? false },
    ).toEqual(out.status === 0 ? tookOver : gaveUp);
  });

  test('the Jest reporter and attest collect, finding the lock held for 10 seconds, print the could not write line with attest, exit 1, and no stack trace', async () => {
    write(dir, 'price.test.js', "test('kept', () => {});\n");
    write(
      dir,
      join('.receipts', 'events', 'jest.jsonl'),
      `${JSON.stringify({
        file: 'price.test.js',
        names: ['kept'],
        sha1: sha1(readFileSync(join(dir, 'price.test.js'))),
        status: 'passed',
        failing: false,
        assertions: 1,
        layers: [],
      })}\n`,
    );
    holdLock();
    const env = { ...process.env };
    for (const name of [
      'ATTEST_ROOT',
      'RECEIPTS_ROOT',
      'ATTEST_RECEIPT_KEY',
      'ATTEST_RECEIPT_KEY_FILE',
    ])
      delete env[name];
    const finish = (command, args) =>
      new Promise((resolveRun) => {
        const child = spawn(command, args, { cwd: dir, env });
        let text = '';
        child.stdout.on('data', (c) => (text += c));
        child.stderr.on('data', (c) => (text += c));
        child.on('close', (status) =>
          resolveRun({
            status,
            lines: text.split('\n').filter((l) => l.trim()),
          }),
        );
      });
    const [collected, jest] = await Promise.all([
      finish(process.execPath, [CLI, 'collect']),
      finish(process.execPath, [
        require.resolve('jest/bin/jest'),
        '--config',
        JSON.stringify({
          rootDir: dir,
          testEnvironment: 'node',
          reporters: [join(ADAPTER, 'reporter.cjs')],
          modulePaths: [join(REPO, 'node_modules')],
        }),
      ]),
    ]);
    const line = `attest: could not write ${RECEIPTS_PATH}: another attest command holds ${RECEIPTS_PATH.replace(/receipts\.json$/, '.lock')}`;
    expect({
      collect: collected,
      jest: {
        status: jest.status,
        attestSaid: jest.lines.filter((l) => l.startsWith('attest')),
        stackTrace: jest.lines.some((l) => /^\s+at /.test(l)),
      },
    }).toEqual({
      collect: { status: 1, lines: [line] },
      jest: { status: 1, attestSaid: [line], stackTrace: false },
    });
  });

  test('the Jest collect waits for the same lock before it writes', async () => {
    write(dir, 'price.test.js', "test('kept', () => {});\n");
    write(
      dir,
      join('.receipts', 'events', 'jest.jsonl'),
      `${JSON.stringify({
        file: 'price.test.js',
        names: ['kept'],
        sha1: sha1(readFileSync(join(dir, 'price.test.js'))),
        status: 'passed',
        failing: false,
        assertions: 1,
        layers: [],
      })}\n`,
    );
    holdLock();
    const child = spawn('node', [CLI, 'collect'], {
      cwd: dir,
      stdio: 'ignore',
    });
    const exited = new Promise((r) => child.on('close', (code) => r(code)));
    await new Promise((r) => setTimeout(r, 2000));
    const writtenWhileLocked = receiptsBytes(dir) !== null;
    rmSync(lockFile());
    const code = await exited;
    expect({
      writtenWhileLocked,
      code,
      after: Object.keys(receiptsOf(dir) ?? {}),
    }).toEqual({
      writtenWhileLocked: false,
      code: 0,
      after: ['price.test.js'],
    });
  });
});

describe('Ctrl-C', () => {
  test('Ctrl-C stops swift test, prints the stopped line, exits 130, and leaves receipts and the temporary folder as they were', async () => {
    const before = seedReceipts(dir);
    const all = stream('full');
    fake.set({
      stream: toText(all.slice(0, 5)),
      hang: true,
      ignoreSigint: true,
    });
    const { child, done } = attestRunAsync(dir, ['swift', 'test'], {
      env: fake.env,
    });
    const started = await until(() => fake.testCalls().length === 1, 15000);
    expect(started).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    process.kill(-child.pid, 'SIGINT');
    const out = await done;
    const [call] = fake.testCalls();
    const swiftGone = await until(() => !alive(call.pid), 5000);
    if (!swiftGone) process.kill(call.pid, 'SIGKILL');
    expect({
      status: out.status,
      lines: out.lines,
      swiftGone,
      kept: receiptsBytes(dir).equals(before),
      streamFolderLeft: existsSync(call.streamDir),
    }).toEqual({
      status: 130,
      lines: [STOPPED],
      swiftGone: true,
      kept: true,
      streamFolderLeft: false,
    });
  });

  // A git first on PATH that, the first time attest asks it for the tracked files before swift test started
  // (or after it started, which attest asks only once it ended), leaves a mark and takes 10 seconds, so the
  // test can press Ctrl-C while attest reads the tree. The same Ctrl-C stops this git, as a terminal's would.
  const slowGit = (when) => {
    const bin = scratch('attest-slow-git-');
    const mark = join(bin, 'reading');
    const real = execFileSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
case " $* " in
  *" ls-files "*)
    if [ ! -e "$SLOW_GIT_MARK" ]; then
      if { [ "$SLOW_GIT_WHEN" = before ] && [ ! -e "$FAKE_SWIFT_LOG.count" ]; } || { [ "$SLOW_GIT_WHEN" = after ] && [ -e "$FAKE_SWIFT_LOG.count" ]; }; then
        : > "$SLOW_GIT_MARK"
        sleep 10
      fi
    fi
    ;;
esac
exec "${real}" "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    return {
      env: {
        PATH: `${bin}:${fake.env.PATH}`,
        SLOW_GIT_MARK: mark,
        SLOW_GIT_WHEN: when,
      },
      reading: () => existsSync(mark),
      cleanup: () => rmSync(bin, { recursive: true, force: true }),
    };
  };
  const stopWhileReading = async (when) => {
    const before = seedReceipts(dir);
    const tmp = scratch('attest-run-tmp-');
    const git = slowGit(when);
    try {
      const { child, done } = attestRunAsync(dir, ['swift', 'test'], {
        env: { ...fake.env, ...git.env, TMPDIR: tmp },
      });
      const reading = await until(git.reading, 15000);
      process.kill(-child.pid, 'SIGINT');
      const out = await done;
      return {
        reading,
        status: out.status,
        lines: out.lines,
        swiftTestRuns: fake.testCalls().length,
        leftInTemp: readdirSync(tmp),
        kept: receiptsBytes(dir).equals(before),
      };
    } finally {
      git.cleanup();
      rmSync(tmp, { recursive: true, force: true });
    }
  };

  test('Ctrl-C while attest reads the tree before swift test starts prints the stopped line, exits 130, starts no swift test and leaves no temporary folder', async () => {
    expect(await stopWhileReading('before')).toEqual({
      reading: true,
      status: 130,
      lines: [STOPPED],
      swiftTestRuns: 0,
      leftInTemp: [],
      kept: true,
    });
  });

  test('Ctrl-C while attest reads the tree after swift test ended prints the stopped line, exits 130, writes no receipts and leaves no temporary folder', async () => {
    expect(await stopWhileReading('after')).toEqual({
      reading: true,
      status: 130,
      lines: [STOPPED],
      swiftTestRuns: 1,
      leftInTemp: [],
      kept: true,
    });
  });

  test('a git that a signal kills every time after swift test ended leaves receipts.json as it was and prints the could not write line with git ls-files was stopped by SIGINT, exit 1', async () => {
    const before = seedReceipts(dir);
    const bin = scratch('attest-killed-git-');
    const calls = join(bin, 'calls');
    const real = execFileSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
case " $* " in
  *" ls-files "*)
    if [ -e "$FAKE_SWIFT_LOG.count" ]; then
      echo x >> "$GIT_CALLS"
      kill -INT $$
    fi
    ;;
esac
exec "${real}" "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    try {
      const { done } = attestRunAsync(dir, ['swift', 'test'], {
        env: {
          ...fake.env,
          PATH: `${bin}:${fake.env.PATH}`,
          GIT_CALLS: calls,
        },
      });
      const out = await done;
      expect({
        status: out.status,
        lines: out.lines,
        kept: receiptsBytes(dir).equals(before),
        calls: existsSync(calls)
          ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).length
          : 0,
      }).toEqual({
        status: 1,
        lines: [`${COULD_NOT_WRITE}git ls-files was stopped by SIGINT`],
        kept: true,
        calls: 3,
      });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  // Loaded into attest (NODE_OPTIONS --require): presses Ctrl-C for attest's process group, as a terminal
  // does, at one exact moment, and leaves a mark saying it did. At "stream" the moment is when attest
  // looks for the event stream file after swift test ended; at "print" it is when attest is about to
  // write CTRL_C_LINE. Real timing cannot hit either moment on purpose: a Ctrl-C sent by swift test as it
  // exits reaches attest before attest sees swift test end.
  const PRESS = `const fs = require('fs');
const mark = process.env.CTRL_C_MARK;
let pressed = false;
const press = () => {
  if (pressed) return;
  pressed = true;
  fs.writeFileSync(mark, '');
  process.kill(-process.pid, 'SIGINT');
};
if (process.env.CTRL_C_AT === 'stream') {
  const real = fs.existsSync;
  fs.existsSync = function (p, ...rest) {
    if (/attest-run-[^/]+[/]events[.]jsonl$/.test(String(p))) press();
    return real.call(this, p, ...rest);
  };
} else {
  const out = process.stdout;
  const real = out.write;
  out.write = function (chunk, ...rest) {
    if (String(chunk).includes(process.env.CTRL_C_LINE)) press();
    return real.call(this, chunk, ...rest);
  };
}
`;
  // The line attest prints for a state when nobody presses Ctrl-C, then what the person sees when Ctrl-C
  // lands at that moment.
  const pressedAt = async (at, setUp) => {
    const before = seedReceipts(dir);
    setUp();
    const quiet = run([]);
    const [line] = quiet.lines.filter((l) => !l.startsWith('error: fake'));
    const home = scratch('attest-press-');
    const tmp = scratch('attest-run-tmp-');
    writeFileSync(join(home, 'press.cjs'), PRESS);
    try {
      const { done } = attestRunAsync(dir, ['swift', 'test'], {
        env: {
          ...fake.env,
          TMPDIR: tmp,
          NODE_OPTIONS: `--require ${join(home, 'press.cjs')}`,
          CTRL_C_AT: at,
          CTRL_C_LINE: line,
          CTRL_C_MARK: join(home, 'pressed'),
        },
      });
      const out = await done;
      return {
        quiet: { status: quiet.status, line },
        pressed: existsSync(join(home, 'pressed')),
        status: out.status,
        lines: out.lines,
        leftInTemp: readdirSync(tmp),
        kept: receiptsBytes(dir).equals(before),
      };
    } finally {
      if (existsSync(join(dir, '.receipts')))
        chmodSync(join(dir, '.receipts'), 0o755);
      rmSync(home, { recursive: true, force: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  };
  // Stopped: the stopped line alone, or after the line attest was printing when Ctrl-C came.
  const stoppedAfter = (quiet, printed) => ({
    quiet,
    pressed: true,
    status: 130,
    lines: printed.length === 2 ? [quiet.line, STOPPED] : [STOPPED],
    leftInTemp: [],
    kept: true,
  });

  test('a Ctrl-C that lands while attest is about to print the stopped early, STALE RUN, UNREADABLE RUN, no test ran or could not write line still prints the stopped line and exits 130', async () => {
    const seen = {
      earlyAtStream: await pressedAt('stream', () => fake.set({ exit: 0 })),
      early: await pressedAt('print', () => fake.set({ exit: 0 })),
      stale: await pressedAt('print', () =>
        fake.set({
          stream: FULL,
          edits: [
            { path: join(dir, SOURCE), content: 'public func add() {}\n' },
          ],
        }),
      ),
      unreadable: await pressedAt('print', () => {
        const all = stream('full');
        const last = all.at(-1);
        fake.set({
          stream: [...all.slice(0, -1), last.slice(0, last.length / 2)].join(
            '\n',
          ),
        });
      }),
      nothingRan: await pressedAt('print', () =>
        fake.set({ stream: toText(stream('full').slice(0, 2)) }),
      ),
      couldNotWrite: await pressedAt('print', () => {
        fake.set({ stream: FULL });
        chmodSync(join(dir, '.receipts'), 0o555);
      }),
    };
    expect(seen).toEqual({
      earlyAtStream: stoppedAfter(
        { status: 1, line: STOPPED_EARLY },
        seen.earlyAtStream.lines,
      ),
      early: stoppedAfter({ status: 1, line: STOPPED_EARLY }, seen.early.lines),
      stale: stoppedAfter(
        { status: 1, line: staleRun(SOURCE) },
        seen.stale.lines,
      ),
      unreadable: stoppedAfter(
        {
          status: 1,
          line: `UNREADABLE RUN: line ${stream('full').length} is not JSON`,
        },
        seen.unreadable.lines,
      ),
      nothingRan: stoppedAfter(
        { status: 1, line: 'attest run: no Swift Testing test ran' },
        seen.nothingRan.lines,
      ),
      couldNotWrite: stoppedAfter(
        {
          status: 1,
          line: `${COULD_NOT_WRITE}EACCES: permission denied, open '${join(dir, '.receipts', '.lock')}'`,
        },
        seen.couldNotWrite.lines,
      ),
    });
  });
});

describe('a run that covers part of the tests', () => {
  const DOUBLES = `${TOTALS} > doubles()`;
  const idOf = (r) => (r.kind === 'test' ? r.payload.id : r.payload.testID);
  // The full run cut to the Totals suite, as swift test would run it for a filter that names Totals.
  const TOTALS_SUITE = toText(
    asLines(
      records(stream('full')).filter((r) => {
        const id = idOf(r);
        return (
          id === undefined ||
          id === 'CoreTests.Totals' ||
          id.startsWith('CoreTests.Totals/')
        );
      }),
    ),
  );
  // After a full run and an edit of the code, a run typed with args plays only the Totals suite. A
  // filtered run keeps doubles() (same file, not run) and the gate prints NOT RUN for it; a run taken
  // for a full one drops it and the gate prints MISSING TEST.
  const doublesAfter = (args) => {
    const source = readFileSync(join(dir, SOURCE));
    rmSync(join(dir, '.receipts'), { recursive: true, force: true });
    try {
      fake.set({ stream: FULL });
      const first = run([]).status;
      appendFileSync(join(dir, SOURCE), '\n// edited\n');
      fake.set({ stream: TOTALS_SUITE });
      const partial = run(args).status;
      writeGateSpec(dir, { doubles: DOUBLES });
      return {
        first,
        partial,
        doubles: testsIn(receiptsOf(dir), TOTALS).filter(
          (t) => t.name === 'doubles()',
        ).length,
        said: attestSaid(attest(dir, ['gate']).lines),
      };
    } finally {
      writeFileSync(join(dir, SOURCE), source);
    }
  };
  const filtered = {
    first: 0,
    partial: 0,
    doubles: 1,
    said: [notRun('totals', 'R:doubles', DOUBLES)],
  };

  test('-s, --specifier and --specifier= make the run filtered: a kept test of a changed file that did not run prints NOT RUN, never MISSING TEST', () => {
    expect({
      short: doublesAfter(['-s', 'Totals']),
      long: doublesAfter(['--specifier', 'Totals']),
      joined: doublesAfter(['--specifier=Totals']),
    }).toEqual({ short: filtered, long: filtered, joined: filtered });
  });

  test('--filter= and --skip= make the run filtered: a kept test of a changed file that did not run prints NOT RUN, never MISSING TEST', () => {
    expect({
      filter: doublesAfter(['--filter=Totals']),
      skip: doublesAfter(['--skip=doubles']),
    }).toEqual({ filter: filtered, skip: filtered });
  });

  test('a ref by display name that matches a kept receipt of a changed test file and a fresh receipt of a renamed test prints AMBIGUOUS TEST or NOT RUN, never proves the fresh one alone', () => {
    const ref = `${TOTALS} > Totals > adds two prices`;
    expect(run([]).status).toBe(0);
    appendFileSync(join(dir, TOTALS), '\n// edited\n');
    // adds() renamed to addsAgain(), its display name "adds two prices" kept.
    const again = TEST.adds.replace('adds()', 'addsAgain()');
    const renamed = records(stream('full'))
      .filter((r) =>
        [undefined, 'CoreTests.Totals', TEST.adds].includes(idOf(r)),
      )
      .map((r) =>
        r.kind === 'test' && r.payload.id === TEST.adds
          ? { ...r, payload: { ...r.payload, id: again, name: 'addsAgain()' } }
          : r.payload.testID === TEST.adds
            ? { ...r, payload: { ...r.payload, testID: again } }
            : r,
      );
    fake.set({ stream: toText(asLines(renamed)) });
    expect(run(['--filter', 'addsAgain']).status).toBe(0);
    writeGateSpec(dir, { adds: ref });
    const gate = attest(dir, ['gate']);
    const said = attestSaid(gate.lines);
    const named = (name) =>
      testsIn(receiptsOf(dir), TOTALS)
        .filter((t) => t.name === name)
        .map((t) => t.displayName);
    const ambiguous = [
      `AMBIGUOUS TEST totals R:adds ${ref}: 2 tests have this title`,
    ];
    expect({
      kept: named('adds()'),
      fresh: named('addsAgain()'),
      status: gate.status,
      said,
    }).toEqual({
      kept: ['adds two prices'],
      fresh: ['adds two prices'],
      status: 1,
      said: said[0]?.startsWith('AMBIGUOUS')
        ? ambiguous
        : [notRun('totals', 'R:adds', ref)],
    });
  });
});

describe('the gate', () => {
  test('a Swift test a spec names with no receipt on the current code prints NOT RUN with the attest run hint', () => {
    seedReceipts(dir);
    const ref = `${TOTALS} > Totals > adds()`;
    writeGateSpec(dir, { adds: ref });
    const gate = attest(dir, ['gate']);
    expect({ status: gate.status, said: attestSaid(gate.lines) }).toEqual({
      status: 1,
      said: [`NOT RUN totals R:adds ${ref}: run attest run -- swift test`],
    });
  });

  test('attest report shows a passing Swift test that is UNVERIFIED as not proven, with the UNVERIFIED line, never as passed', () => {
    const ref = `${TOTALS} > Totals > checksNothing()`;
    writeGateSpec(dir, { nothing: ref }, { status: 'building' });
    expect(run([]).status).toBe(0);
    const line = unverified('totals', 'R:nothing', ref);
    const json = attest(dir, ['report', 'spec/features/totals.json', '--json']);
    const out = scratch('attest-report-');
    try {
      attest(dir, [
        'report',
        'spec/features/totals.json',
        '--out',
        join(out, 'report.html'),
      ]);
      const page = readFileSync(join(out, 'report.html'), 'utf8');
      const [shown] = JSON.parse(json.stdout).cases;
      const escaped = (text) =>
        text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      expect({
        id: shown.id,
        proven: shown.tests.map((t) => t.ok),
        lineInReport: [
          ...shown.problems,
          ...shown.tests.map((t) => t.status),
        ].includes(line),
        lineOnPage: page.includes(escaped(line)),
        passedRowOnPage: page.includes('<div class="test ok">'),
      }).toEqual({
        id: 'R:nothing',
        proven: [false],
        lineInReport: true,
        lineOnPage: true,
        passedRowOnPage: false,
      });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
