// attest run with a fake swift first on PATH. Each test says why real swift cannot reach its state
// on purpose; the streams it plays back are real captures (test/fixtures/swift/streams) with one change.
const { spawn } = require('child_process');
const {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { dirname, join } = require('path');
const { CLI, git, sha1, write } = require('./support/repo');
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
  fakeSwift,
  gitStatus,
  isEvent,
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
  test.failing(
    'swift test gets a stream path inside a new 0700 folder in the system temporary folder, gone after the run, and nothing but the receipts folder appears in the project',
    () => {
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
    },
  );

  test.failing(
    'with TMPDIR inside the repository the run starts nothing and says to set TMPDIR outside it',
    () => {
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
    },
  );

  test.failing(
    'a TMPDIR link that leads into the repository is refused like the folder itself',
    () => {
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
    },
  );

  test.failing(
    'a temporary folder reached through a link outside the repository works as usual',
    () => {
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
    },
  );
});

describe('what the person types', () => {
  test.failing(
    'each spelling of the event stream options is refused before swift test starts, naming the first such argument as typed',
    () => {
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
    },
  );

  test.failing(
    '--filter, --skip, -c release, -Xswiftc and --package-path reach swift test unchanged and in the order typed, with version 0 of the stream, and the run exits with swift test exit code',
    () => {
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
        paths: call.argv.filter((a) =>
          a.startsWith('--event-stream-output-path'),
        ).length,
        written: testsIn(receiptsOf(dir), TOTALS).length,
      }).toEqual({
        status: 3,
        typed: ['test', ...typed],
        version: '0',
        paths: 1,
        written: 11,
      });
    },
  );

  test.failing(
    '--skip-build is refused before swift test starts and receipts stay as they were',
    () => {
      const before = seedReceipts(dir);
      const out = run(['--skip-build']);
      expect({
        status: out.status,
        lines: out.lines,
        calls: fake.calls(),
        kept: receiptsBytes(dir).equals(before),
      }).toEqual({ status: 1, lines: [NO_SKIP_BUILD], calls: [], kept: true });
    },
  );

  test.failing(
    'commands other than exactly swift test, and listing tests, run nothing; attest run without -- prints UNEXPECTED ARGUMENT and the usage',
    () => {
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
    },
  );

  test.failing(
    'outside a git repository the run starts nothing and says to run git init',
    () => {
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
    },
  );
});

describe('how swift test ended', () => {
  // The error Swift 6.4 prints for an option it does not know; a toolchain older than 6.0 prints it
  // for the event stream options. No old toolchain is on this machine, so the fake plays it.
  const unknownOption = (option) =>
    `error: Unknown option '${option}'\nUsage: swift test <options> <subcommand>\n  See 'test -help' for more information.\n`;
  const sorted = (all) => [...all].sort();

  test.failing(
    'a toolchain that rejects the event stream options gives its own error, then the needs Swift 6.0 line, exit 1, no receipts written',
    () => {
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
    },
  );

  test.failing(
    'an unknown option error that names another option is a stop before any test ran, never the old toolchain line',
    () => {
      fake.set({ stderr: unknownOption('--bogus'), exit: 64 });
      const out = run([]);
      expect({ status: out.status, said: attestSaid(out.lines) }).toEqual({
        status: 64,
        said: [STOPPED_EARLY],
      });
    },
  );

  test.failing(
    'swift test that exits 0 without a stream, or with a stream that holds no start of run, exits 1 with the stopped before any test ran line',
    () => {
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
    },
  );

  test.failing(
    'when swift test stops before any test ran and a file also changed, only the stopped line prints, with swift test exit code',
    () => {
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
    },
  );

  test.failing(
    'a crash while a file changed prints only the STALE RUN line',
    () => {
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
    },
  );

  test.failing(
    'a file edited during the run gives STALE RUN naming the first changed file in path order, and no receipts are written',
    () => {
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
    },
  );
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

  test.failing(
    'a stream whose last line is cut prints line N is not JSON and writes nothing; a receipts.json that is itself torn prints INVALID at the gate',
    () => {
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
    },
  );

  test.failing('a record of another version prints unknown version', () => {
    const all = full();
    all[3] = { ...all[3], version: 1 };
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected('UNREADABLE RUN: unknown version 1'),
    );
  });

  test.failing(
    'an event kind attest does not know prints its kind and line',
    () => {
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
    },
  );

  test.failing(
    'a known record without its payload prints the line and the missing field',
    () => {
      const all = full();
      const i = at(all, 'testStarted', TEST.doubles);
      const { payload, ...rest } = all[i];
      all[i] = rest;
      expect(payload).toBeDefined();
      expect(unreadable(toText(asLines(all)))).toEqual(
        expected(`UNREADABLE RUN: line ${i + 1} is missing payload`),
      );
    },
  );

  test.failing('a payload of the wrong type counts as missing', () => {
    const all = full();
    const i = at(all, 'testStarted', TEST.doubles);
    all[i] = { ...all[i], payload: 'testStarted' };
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected(`UNREADABLE RUN: line ${i + 1} is missing payload`),
    );
  });

  test.failing('a test that ended without starting is named', () => {
    const all = full();
    all.splice(at(all, 'testStarted', TEST.doubles), 1);
    expect(unreadable(toText(asLines(all)))).toEqual(
      expected(`UNREADABLE RUN: ${TEST.doubles} ended without starting`),
    );
  });

  test.failing('tests that started and did not end are all named', () => {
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

  test.failing('a stream cut before its run ended prints no end of run', () => {
    const all = full();
    expect(all.at(-1).payload.kind).toBe('runEnded');
    expect(unreadable(toText(asLines(all.slice(0, -1))))).toEqual(
      expected('UNREADABLE RUN: no end of run'),
    );
  });

  test.failing(
    'with several problems the first reason in the rule order wins, not the first line',
    () => {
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
    },
  );

  test.failing(
    'fields attest does not know and the real valueAttached record are ignored and receipts are written as usual',
    () => {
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
    },
  );

  test.failing(
    'an issue that arrives after its test ended still fails that test',
    () => {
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
    },
  );
});

describe('where a test file lives', () => {
  test.failing(
    'a test file reached through a link to the repository gets its normal key, never one with ../',
    () => {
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
    },
  );

  test.failing(
    'a test whose file is outside the repository writes no receipts and names the test and its path',
    () => {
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
    },
  );

  test.failing(
    'a test file inside a git submodule counts as outside the repository',
    () => {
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
    },
  );

  test.failing(
    'a test that claims another test file through #sourceLocation gets its receipt under that file, where a same-named test gives AMBIGUOUS TEST',
    () => {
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
    },
  );
});

describe('writing the receipts file', () => {
  const lockFile = () => join(dir, '.receipts', '.lock');
  const holdLock = (ageSeconds = 0) => {
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(lockFile(), String(process.pid));
    const when = Date.now() / 1000 - ageSeconds;
    utimesSync(lockFile(), when, when);
  };

  test.failing(
    'a lock another attest command holds for 10 seconds stops the run with the could not write line, although the tests passed',
    () => {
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
    },
  );

  test.failing(
    'a lock older than 60 seconds is taken over without a line',
    () => {
      holdLock(120);
      const out = run([]);
      expect({
        status: out.status,
        lines: out.lines,
        written: testsIn(receiptsOf(dir), TOTALS).length,
        lockLeft: existsSync(lockFile()),
      }).toEqual({ status: 0, lines: [], written: 11, lockLeft: false });
    },
  );

  test.failing(
    'a receipts folder that cannot be written prints the could not write line with the reason, exit 1, although swift test passed',
    () => {
      const before = seedReceipts(dir);
      chmodSync(join(dir, '.receipts'), 0o555);
      const out = run([]);
      chmodSync(join(dir, '.receipts'), 0o755);
      expect(out.status).toBe(1);
      expect(out.lines).toHaveLength(1);
      expect(out.lines[0].startsWith(COULD_NOT_WRITE)).toBe(true);
      expect(out.lines[0].length).toBeGreaterThan(COULD_NOT_WRITE.length);
      expect(receiptsBytes(dir).equals(before)).toBe(true);
    },
  );

  test.failing(
    'new receipts replace the file by a rename: a reader holding the old file still has it whole, and no temporary file or lock is left',
    () => {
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
    },
  );

  test.failing(
    'two runs that end at the same moment, one full and one in another package, leave a receipts file that holds the results of both',
    async () => {
      // Two fakes with their own config, both told to finish after the same pause.
      const other = fakeSwift();
      try {
        const ios = records(stream('full')).filter(
          (r) =>
            (r.kind === 'test' &&
              (r.payload.id === TEST.adds ||
                r.payload.id === 'CoreTests.Totals')) ||
            (r.kind === 'event' &&
              (!r.payload.testID ||
                r.payload.testID === TEST.adds ||
                r.payload.testID === 'CoreTests.Totals')),
        );
        fake.set({ stream: FULL, sleepMs: 1500 });
        other.set({ stream: toText(asLines(ios)), sleepMs: 1500 });
        const a = attestRunAsync(dir, ['swift', 'test'], { env: fake.env });
        const b = attestRunAsync(
          dir,
          ['swift', 'test', '--package-path', 'ios/Core'],
          {
            env: other.env,
          },
        );
        const [ra, rb] = await Promise.all([a.done, b.done]);
        expect([ra.status, rb.status]).toEqual([0, 0]);
        const files = receiptsOf(dir);
        expect({
          root: testsIn(files, TOTALS).length,
          ios: testsIn(files, 'ios/Core/Tests/CoreTests/TotalsTests.swift').map(
            (t) => t.name,
          ),
        }).toEqual({ root: 11, ios: ['adds()'] });
      } finally {
        other.cleanup();
      }
    },
  );

  test.failing(
    'the Jest collect waits for the same lock before it writes',
    async () => {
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
    },
  );
});

describe('Ctrl-C', () => {
  test.failing(
    'Ctrl-C stops swift test, prints the stopped line, exits 130, and leaves receipts and the temporary folder as they were',
    async () => {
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
    },
  );
});

describe('the gate', () => {
  test.failing(
    'a Swift test a spec names with no receipt on the current code prints NOT RUN with the attest run hint',
    () => {
      seedReceipts(dir);
      const ref = `${TOTALS} > Totals > adds()`;
      writeGateSpec(dir, { adds: ref });
      const gate = attest(dir, ['gate']);
      expect({ status: gate.status, said: attestSaid(gate.lines) }).toEqual({
        status: 1,
        said: [`NOT RUN totals R:adds ${ref}: run attest run -- swift test`],
      });
    },
  );
});
