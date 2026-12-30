// spec/features/pinned-run.json: the repository pins one attest release, CI runs exactly that
// commit, and attest code stays out of the project. Every lookup and fetch of github.com/pratikbodkhe/attest goes
// through git to a local stand-in; the CI step is the one the docs give to paste.
const { spawn, spawnSync } = require('child_process');
const {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { dirname, join } = require('path');
const { REPO, git, gitRepo, write } = require('./support/repo');
const pythonSide = require('./support/pytest');
const swiftSide = require('./support/swift');
const {
  RECEIPTS,
  UPSTREAM,
  attest,
  attestJestPackage,
  bash,
  brokenFetchGit,
  ciStep,
  cleanEnv,
  commitAll,
  edit,
  guard,
  jestProject,
  lyingGit,
  pluginCopy,
  protectedReason,
  project,
  put,
  readJson,
  receiptsIn,
  runCiStep,
  runJest,
  snapshot,
  spyBin,
  status,
  stop,
  temp,
  upstream,
  watchJest,
} = require('./support/plugin');

const PERSON_PINS =
  'Only a person changes the attest version. A person runs: npx -y github:pratikbodkhe/attest pin v0.6.0';
const AHEAD =
  'attest plugin is v0.6.0, this repository pins v0.5.0. Your machine runs v0.6.0, CI runs v0.5.0. To align, a person runs: npx -y github:pratikbodkhe/attest pin v0.6.0';
const BEHIND =
  'attest plugin is v0.4.0, this repository pins v0.5.0. Your machine runs v0.4.0, CI runs v0.5.0. To align, run: claude plugin update attest@attest';
const NO_ATTEST =
  'attest-jest: attest is not installed on this machine, so this run writes no receipts. CI still checks.';
const NOT_RUN = 'NOT RUN prices R:tax price.test.js > adds tax: run npm test';

// An INVALID line as the pin spec words it, or with the suffix every INVALID attest.json line
// carries in the plugin spec; the specs do not yet say which, so both exact forms count.
const invalidLine = (problem) => [
  `INVALID attest.json: ${problem}`,
  `INVALID attest.json: ${problem}. A person must fix it.`,
];

const made = [];
const track = (dir) => (made.push(dir), dir);
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

let up;
const copies = {};
beforeAll(() => {
  up = upstream(['v0.4.0', 'v0.5.0', 'v0.6.0', 'v0.9.0', 'v0.10.0']);
  track(up.dir);
  for (const v of ['0.4.0', '0.5.0', '0.6.0']) copies[v] = track(pluginCopy(v));
}, 120000);

const pin = (tag, commit = up.commits[tag]) => ({ tag, commit });
const pinned = (tag = 'v0.5.0', extra = {}, files = {}) =>
  track(
    project('attest-pinned-', {
      'attest.json': { pin: pin(tag), ...extra },
      'spec/hostile-axes.json': [],
      ...files,
    }),
  );
const run = (args, { plugin = copies['0.5.0'], cwd, env = up.env } = {}) =>
  attest(args, { plugin, cwd, env });
const read = (dir, file) => readFileSync(join(dir, file), 'utf8');

// A project with one spec, its request and an approval, and a test that jest runs through
// attest-jest, so the gate has real receipts to judge.
const SPEC = {
  feature: 'prices',
  tier: 'T1',
  status: 'building',
  intent: {
    sources: ['intent/prices/request.md'],
    quotes: [
      {
        id: 'Q1',
        source: 'intent/prices/request.md',
        text: 'Please add tax to every price.',
      },
    ],
  },
  rules: [{ id: 'tax', from: ['Q1'], ears: 'THE app SHALL add tax' }],
  cases: {
    'R:tax': { sees: 'tax is added', tests: ['price.test.js > adds tax'] },
  },
};
const PRICE_TEST =
  "test('adds tax', () => {\n  expect(Math.round(100 * 1.1)).toBe(110);\n});\n";
const provenProject = (tag = 'v0.5.0', extra = {}) => {
  const dir = track(
    project('attest-proven-', {
      'spec/hostile-axes.json': [],
      'intent/prices/request.md': 'Please add tax to every price.\n',
      'spec/features/prices.json': SPEC,
      'price.test.js': PRICE_TEST,
      'package.json': { name: 'app', private: true, scripts: { test: 'jest' } },
    }),
  );
  jestProject(dir);
  put(dir, '.gitignore', `node_modules/\n${RECEIPTS}/\n`);
  // Approved with this repository's attest before the pin exists, so the approval is a given.
  const approved = attest(
    ['approve', 'spec/features/prices.json', '--by', 'Pat'],
    {
      cwd: dir,
    },
  );
  if (approved.status !== 0)
    throw new Error(`approve failed: ${approved.lines.join(' | ')}`);
  put(dir, 'attest.json', { ...(tag ? { pin: pin(tag) } : {}), ...extra });
  commitAll(dir, 'project');
  return dir;
};
const jestWith = (dir, plugin, extra = {}) =>
  runJest(dir, { env: { ATTEST_HOME: plugin, ...extra } });

describe('R:pin-recorded: attest.json pins a release tag and its commit', () => {
  test('an attest.json that pins v0.5.0 and its 40-character commit is accepted by every command', () => {
    const dir = pinned();
    for (const args of [['gate'], ['next']]) {
      const out = run(args, { cwd: dir });
      expect([args[0], out.status]).toEqual([args[0], 0]);
      expect(out.lines.filter((l) => l.startsWith('INVALID'))).toEqual([]);
    }
  });

  test('a 7-character or uppercase commit is INVALID attest.json: pin.commit must be 40 lowercase hex characters', () => {
    const sha = up.commits['v0.5.0'];
    for (const commit of [sha.slice(0, 7), sha.toUpperCase()]) {
      const dir = track(
        project('attest-pin-', {
          'attest.json': { pin: { tag: 'v0.5.0', commit } },
        }),
      );
      const out = run(['gate'], { cwd: dir });
      expect([commit, out.status]).toEqual([commit, 1]);
      expect(
        out.lines.filter((l) =>
          invalidLine(
            'pin.commit must be 40 lowercase hex characters',
          ).includes(l),
        ),
      ).toHaveLength(1);
    }
  });

  test('a tag such as v0.5.0;curl x|sh, --help or main is INVALID attest.json: pin.tag must look like v1.2.3', () => {
    for (const tag of ['v0.5.0;curl x|sh', '--help', 'main']) {
      const dir = track(
        project('attest-pin-', {
          'attest.json': { pin: { tag, commit: up.commits['v0.5.0'] } },
        }),
      );
      const out = run(['gate'], { cwd: dir });
      expect([tag, out.status]).toEqual([tag, 1]);
      expect(
        out.lines.filter((l) =>
          invalidLine('pin.tag must look like v1.2.3').includes(l),
        ),
      ).toHaveLength(1);
    }
  });

  test('when the tag and the commit disagree, CI fetches the commit and fails with PIN MISMATCH', () => {
    const dir = pinned('v0.5.0');
    writeFileSync(
      join(dir, 'attest.json'),
      JSON.stringify({ pin: pin('v0.5.0', up.commits['v0.6.0']) }),
    );
    const out = runCiStep(dir, { env: up.env });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(
      `PIN MISMATCH: tag v0.5.0 points at ${up.commits['v0.5.0']}, attest.json pins ${up.commits['v0.6.0']}`,
    );
    expect(out.attestHome).toBeUndefined();
  });
});

describe('R:pin-command: a person moves the pin with attest pin', () => {
  test('attest pin v0.6.0 records the new tag and commit, keeps every other key and says what must run again', () => {
    const dir = pinned('v0.5.0', {
      drafts: ['checkout'],
      protect: { paths: ['attest.json', 'secret/'] },
    });
    const out = run(['pin', 'v0.6.0'], { cwd: dir });
    expect(out.status).toBe(0);
    expect(out.lines).toContain(
      'pinned attest v0.6.0 (was v0.5.0). Every receipt and sabotage result is NOT RUN until the tests and sabotage run again.',
    );
    expect(readJson(join(dir, 'attest.json'))).toEqual({
      pin: pin('v0.6.0'),
      drafts: ['checkout'],
      protect: { paths: ['attest.json', 'secret/'] },
    });
  });

  test('pinning the release already pinned says attest v0.5.0 is already pinned and changes nothing', () => {
    const dir = provenProject('v0.5.0');
    expect(jestWith(dir, copies['0.5.0']).status).toBe(0);
    expect(run(['gate'], { cwd: dir }).status).toBe(0);
    const bytes = read(dir, 'attest.json');
    const out = run(['pin', 'v0.5.0'], { cwd: dir });
    expect(out.status).toBe(0);
    expect(out.lines).toContain('attest v0.5.0 is already pinned');
    expect(read(dir, 'attest.json')).toBe(bytes);
    const after = run(['gate'], { cwd: dir });
    expect([
      after.status,
      after.lines.filter((l) => l.startsWith('NOT RUN')),
    ]).toEqual([0, []]);
  });

  test('npx -y github:pratikbodkhe/attest runs the attest command line, so a person can pin from any terminal', () => {
    expect(readJson(join(REPO, 'package.json')).bin).toEqual({
      attest: 'cli.mjs',
    });
    expect(read(REPO, 'cli.mjs').split('\n')[0]).toBe('#!/usr/bin/env node');
  });
});

describe('R:pin-refuses: attest pin changes nothing when it cannot finish', () => {
  const refuses = (dir, args, opts, line) => {
    const before = snapshot(dir);
    const out = run(args, { cwd: dir, ...opts });
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [line],
    });
    expect(snapshot(dir)).toEqual(before);
  };

  test('a tag that is not an attest release changes nothing: attest pin: v9.9.9 is not an attest release', () => {
    const dir = pinned();
    refuses(
      dir,
      ['pin', 'v9.9.9'],
      {},
      'attest pin: v9.9.9 is not an attest release',
    );
  });

  test('without the network: attest pin: could not reach github.com/pratikbodkhe/attest to look up v0.6.0', () => {
    const dir = pinned();
    refuses(
      dir,
      ['pin', 'v0.6.0'],
      { env: up.offline },
      'attest pin: could not reach github.com/pratikbodkhe/attest to look up v0.6.0',
    );
  });

  test('without attest.json: attest pin: no attest.json here. Run attest init first.', () => {
    const dir = track(project());
    refuses(
      dir,
      ['pin', 'v0.6.0'],
      {},
      'attest pin: no attest.json here. Run attest init first.',
    );
  });

  test('a tag holding shell characters runs nothing: attest pin: v0.5.0;touch x is not an attest release', () => {
    const dir = pinned();
    refuses(
      dir,
      ['pin', 'v0.5.0;touch x'],
      {},
      'attest pin: v0.5.0;touch x is not an attest release',
    );
    expect(existsSync(join(dir, 'x'))).toBe(false);
    expect(existsSync(join(copies['0.5.0'], 'x'))).toBe(false);
  });
});

describe('R:pin-protected: only a person changes the attest version', () => {
  test("the agent's edit of the pin in attest.json is denied with the command a person runs", () => {
    const dir = pinned();
    expect(
      edit('attest.json', {
        cwd: dir,
        input: {
          old_string: '"tag": "v0.5.0"',
          new_string: '"tag": "v0.6.0"',
        },
      }),
    ).toMatchObject({ decision: 'deny', reason: PERSON_PINS });
    expect(
      guard(
        'Write',
        {
          file_path: join(dir, 'attest.json'),
          content: JSON.stringify({ pin: pin('v0.6.0') }, null, 2),
        },
        { cwd: dir },
      ),
    ).toMatchObject({ decision: 'deny', reason: PERSON_PINS });
  });

  test("the agent's attest pin commands are denied with the command a person runs", () => {
    const dir = pinned();
    const commands = [
      'attest pin v0.6.0',
      'npx -y github:pratikbodkhe/attest pin v0.6.0',
      `node ${join(REPO, 'cli.mjs')} pin v0.6.0`,
    ];
    expect(commands.map((c) => [c, bash(c, { cwd: dir }).reason])).toEqual(
      commands.map((c) => [c, PERSON_PINS]),
    );
  });

  test("the agent's attest pin is denied when options come before pin: attest --root . pin v0.6.0, node cli.mjs --root x pin v0.6.0 and attest --root=. pin v0.6.0", () => {
    const dir = pinned();
    const commands = [
      'attest --root . pin v0.6.0',
      `node ${join(REPO, 'cli.mjs')} --root x pin v0.6.0`,
      'attest --root=. pin v0.6.0',
    ];
    expect(commands.map((c) => [c, bash(c, { cwd: dir }).reason])).toEqual(
      commands.map((c) => [c, PERSON_PINS]),
    );
  });
});

describe('R:pin-protected: pin hidden inside another command', () => {
  test("the agent's attest pin is denied inside bash -lc, env bash -c and eval", () => {
    const dir = pinned();
    const commands = [
      'bash -lc "attest pin v0.6.0"',
      'env bash -c "attest pin v0.6.0"',
      'eval "attest pin v0.6.0"',
    ];
    expect(commands.map((c) => [c, bash(c, { cwd: dir }).reason])).toEqual(
      commands.map((c) => [c, PERSON_PINS]),
    );
  });
});

describe('R:pin-weakening: only a move to an older release needs a person', () => {
  // A repository whose main branch pins `base` (or has no pin) and whose pull request pins `head`.
  const pullRequest = (base, head) => {
    const dir = track(
      project('attest-pr-', {
        'attest.json': base ? { pin: pin(base) } : {},
        'spec/hostile-axes.json': [],
      }),
    );
    git(dir, 'checkout', '-q', '-b', 'pr');
    if (head === 'removed attest.json') git(dir, 'rm', '-q', 'attest.json');
    else put(dir, 'attest.json', head ? { pin: pin(head) } : {});
    commitAll(dir, 'move the pin');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'main');
    return dir;
  };
  const weakened = (out) => out.lines.filter((l) => l.startsWith('WEAKENED'));

  test('a pull request from v0.5.0 to v0.4.0 prints WEAKENED attest.json pin: v0.5.0 -> v0.4.0 and fails until a person approves it', () => {
    const dir = pullRequest('v0.5.0', 'v0.4.0');
    const out = run(['gate', '--base', 'main'], { cwd: dir });
    expect([out.status, weakened(out)]).toEqual([
      1,
      ['WEAKENED attest.json pin: v0.5.0 -> v0.4.0'],
    ]);
    put(dir, 'spec/weakened.json', {
      accepted: [
        {
          line: 'WEAKENED attest.json pin: v0.5.0 -> v0.4.0',
          why: 'a person chose the older release',
        },
      ],
    });
    commitAll(dir, 'accept');
    expect(run(['gate', '--base', 'main'], { cwd: dir }).status).toBe(1);
    expect(
      run(['gate', '--base', 'main', '--accept-new'], { cwd: dir }).status,
    ).toBe(0);
  });

  test('a pull request from v0.5.0 to v0.6.0 prints no WEAKENED line and needs no label', () => {
    const out = run(['gate', '--base', 'main'], {
      cwd: pullRequest('v0.5.0', 'v0.6.0'),
    });
    expect([out.status, weakened(out)]).toEqual([0, []]);
  });

  test('versions compare as three numbers: v0.9.0 to v0.10.0 is newer, and v0.10.0 to v0.9.0 is WEAKENED', () => {
    const up_ = run(['gate', '--base', 'main'], {
      cwd: pullRequest('v0.9.0', 'v0.10.0'),
    });
    expect([up_.status, weakened(up_)]).toEqual([0, []]);
    const down = run(['gate', '--base', 'main'], {
      cwd: pullRequest('v0.10.0', 'v0.9.0'),
    });
    expect([down.status, weakened(down)]).toEqual([
      1,
      ['WEAKENED attest.json pin: v0.10.0 -> v0.9.0'],
    ]);
  });

  test('a pull request that removes the pin or attest.json prints WEAKENED attest.json: removed', () => {
    for (const head of [null, 'removed attest.json']) {
      const out = run(['gate', '--base', 'main'], {
        cwd: pullRequest('v0.5.0', head),
      });
      expect([String(head), out.status, weakened(out)]).toEqual([
        String(head),
        1,
        ['WEAKENED attest.json: removed'],
      ]);
    }
  });

  test('a first pin on a base without one prints no WEAKENED line', () => {
    const out = run(['gate', '--base', 'main'], {
      cwd: pullRequest(null, 'v0.5.0'),
    });
    expect([out.status, weakened(out)]).toEqual([0, []]);
  });

  test("CI judges a pull request with the newer of the base branch's pin and the pull request's pin", () => {
    const which = (base, head) => {
      const dir = pullRequest(base, head);
      const out = runCiStep(dir, {
        env: { ...up.env, GITHUB_BASE_REF: 'main' },
      });
      return [
        `${base} -> ${head}`,
        out.status,
        out.attestHome && read(out.attestHome, 'which.txt').trim(),
      ];
    };
    expect([
      which('v0.5.0', 'v0.4.0'),
      which('v0.5.0', 'v0.6.0'),
      which(null, 'v0.5.0'),
      which('v0.5.0', null),
    ]).toEqual([
      ['v0.5.0 -> v0.4.0', 0, 'v0.5.0'],
      ['v0.5.0 -> v0.6.0', 0, 'v0.6.0'],
      ['null -> v0.5.0', 0, 'v0.5.0'],
      ['v0.5.0 -> null', 0, 'v0.5.0'],
    ]);
  });
});

describe('R:ci-exact: CI runs exactly the pinned commit', () => {
  test("the CI step names no attest version and fetches the pinned commit with git into the runner's temporary folder", () => {
    const step = ciStep();
    expect(step).not.toMatch(/v\d+\.\d+\.\d+/);
    expect(step).not.toMatch(/\b[0-9a-f]{40}\b/);
    expect(step).toContain(`git fetch --depth 1 ${UPSTREAM}`);
    const dir = pinned('v0.5.0');
    const out = runCiStep(dir, { env: up.env });
    expect(out.status).toBe(0);
    expect(out.attestHome.startsWith(`${out.runnerTemp}/`)).toBe(true);
    expect(read(out.attestHome, 'which.txt')).toBe('v0.5.0\n');
  });

  test('a fetched HEAD that differs from the pin fails with PIN MISMATCH: fetched <sha>, attest.json pins <commit>', () => {
    const dir = pinned('v0.5.0');
    const liar = lyingGit(up.commits['v0.5.0'], up.commits['v0.6.0']);
    track(liar);
    const out = runCiStep(dir, {
      env: { ...up.env, PATH: `${liar}:${process.env.PATH}` },
    });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(
      `PIN MISMATCH: fetched ${up.commits['v0.6.0']}, attest.json pins ${up.commits['v0.5.0']}`,
    );
    expect(out.attestHome).toBeUndefined();
  });

  test('a tag that was moved fails with PIN MISMATCH: tag v0.5.0 points at <B>, attest.json pins <A>', () => {
    const moved = upstream(['v0.5.0', 'v0.6.0']);
    track(moved.dir);
    const dir = track(
      project('attest-moved-', {
        'attest.json': {
          pin: { tag: 'v0.5.0', commit: moved.commits['v0.5.0'] },
        },
      }),
    );
    moved.moveTag('v0.5.0', moved.unreleased);
    const out = runCiStep(dir, { env: moved.env });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(
      `PIN MISMATCH: tag v0.5.0 points at ${moved.unreleased}, attest.json pins ${moved.commits['v0.5.0']}`,
    );
    expect(out.attestHome).toBeUndefined();
  });

  test("a commit that no release tag points at, such as a branch or a fork's commit, fails with PIN MISMATCH", () => {
    const dir = track(
      project('attest-fork-', {
        'attest.json': { pin: { tag: 'v0.5.0', commit: up.unreleased } },
      }),
    );
    const out = runCiStep(dir, { env: up.env });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(
      `PIN MISMATCH: tag v0.5.0 points at ${up.commits['v0.5.0']}, attest.json pins ${up.unreleased}`,
    );
    expect(out.attestHome).toBeUndefined();
  });

  test('a tag that does not exist fails with PIN MISMATCH: v0.5.0 is not an attest release', () => {
    const older = upstream(['v0.4.0']);
    track(older.dir);
    const dir = track(
      project('attest-no-tag-', {
        'attest.json': {
          pin: { tag: 'v0.5.0', commit: older.commits['v0.4.0'] },
        },
      }),
    );
    const out = runCiStep(dir, { env: older.env });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(
      'PIN MISMATCH: v0.5.0 is not an attest release',
    );
    expect(out.attestHome).toBeUndefined();
  });

  test('no npm install runs in the fetched code', () => {
    const dir = pinned('v0.5.0');
    const npm = spyBin('npm');
    track(npm.dir);
    const out = runCiStep(dir, {
      env: { ...up.env, PATH: `${npm.dir}:${process.env.PATH}` },
    });
    expect(out.status).toBe(0);
    expect(existsSync(npm.marker)).toBe(false);
    expect(existsSync(up.marker)).toBe(false);
  });
});

describe('R:ci-offline: CI never passes without the pinned attest', () => {
  const COULD_NOT = () =>
    `could not get the pinned attest v0.5.0 (${up.commits['v0.5.0']})`;

  test('CI with no network fails with could not get the pinned attest v0.5.0 (<commit>)', () => {
    const out = runCiStep(pinned('v0.5.0'), { env: up.offline });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(COULD_NOT());
  });

  test('a download cut short or a rate limit fails the same way, never a pass', () => {
    const broken = brokenFetchGit();
    track(broken);
    const out = runCiStep(pinned('v0.5.0'), {
      env: { ...up.env, PATH: `${broken}:${process.env.PATH}` },
    });
    expect(out.status).not.toBe(0);
    expect(out.lines).toContain(COULD_NOT());
    expect(out.attestHome).toBeUndefined();
  });

  test("a copy from the runner's cache with one changed file fails with PIN MISMATCH", () => {
    const dir = pinned('v0.5.0');
    const first = runCiStep(dir, { env: up.env });
    expect(first.status).toBe(0);
    writeFileSync(join(first.attestHome, 'which.txt'), 'changed\n');
    const second = runCiStep(dir, {
      env: up.env,
      runnerTemp: first.runnerTemp,
    });
    const reused =
      second.status !== 0 || second.attestHome === first.attestHome;
    expect(
      reused
        ? {
            status: second.status === 0 ? 0 : 'failed',
            mismatch: second.lines.some((l) => l.startsWith('PIN MISMATCH:')),
          }
        : { which: read(second.attestHome, 'which.txt') },
    ).toEqual(
      reused ? { status: 'failed', mismatch: true } : { which: 'v0.5.0\n' },
    );
  });
});

describe('R:local-mismatch: the machine runs the plugin and names the difference', () => {
  test('with the plugin at v0.6.0 and a pin of v0.5.0, attest gate and attest next name both versions on the error stream', () => {
    const dir = pinned('v0.5.0');
    for (const args of [['gate'], ['next']]) {
      const out = run(args, { plugin: copies['0.6.0'], cwd: dir });
      expect([
        args[0],
        out.err.filter((l) => l === AHEAD),
        out.out.includes(AHEAD),
      ]).toEqual([args[0], [AHEAD], false]);
    }
  });

  test('with the plugin at v0.4.0 the line ends: To align, run: claude plugin update attest@attest', () => {
    const out = run(['gate'], {
      plugin: copies['0.4.0'],
      cwd: pinned('v0.5.0'),
    });
    expect(out.err.filter((l) => l === BEHIND)).toEqual([BEHIND]);
  });

  test('attest next --json still prints valid JSON while the versions differ', () => {
    const out = run(['next', '--json'], {
      plugin: copies['0.6.0'],
      cwd: pinned('v0.5.0'),
    });
    expect(() => JSON.parse(out.stdout)).not.toThrow();
    expect(out.err).toContain(AHEAD);
  });

  test('the exit code and every other line are the same as without the difference', () => {
    const dir = pinned(
      'v0.5.0',
      {},
      {
        'spec/features/prices.json': {
          ...SPEC,
          intent: undefined,
          cases: { 'R:tax': { sees: 'tax is added', tests: [] } },
          rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
        },
      },
    );
    for (const args of [['gate'], ['next']]) {
      const same = run(args, { plugin: copies['0.5.0'], cwd: dir });
      const ahead = run(args, { plugin: copies['0.6.0'], cwd: dir });
      expect(ahead.err).toContain(AHEAD);
      expect({
        status: ahead.status,
        out: ahead.out,
        err: ahead.err.filter((l) => l !== AHEAD),
      }).toEqual({ status: same.status, out: same.out, err: same.err });
    }
  });

  test('the stop hook shows the difference once in a session and does not block because of it', () => {
    const dir = pinned('v0.5.0');
    const env = { ...up.env, XDG_CACHE_HOME: track(temp('attest-cache-')) };
    const first = stop({ cwd: dir, plugin: copies['0.6.0'], env });
    expect([first.decision, first.shown]).toEqual(['allow', [AHEAD]]);
    const second = stop({ cwd: dir, plugin: copies['0.6.0'], env });
    expect([second.decision, second.shown]).toEqual(['allow', []]);
  });

  test('with equal versions the line is absent', () => {
    const dir = pinned('v0.5.0');
    for (const args of [['gate'], ['next']]) {
      const out = run(args, { plugin: copies['0.5.0'], cwd: dir });
      expect([
        args[0],
        out.status,
        out.lines.filter((l) => l.startsWith('attest plugin is')),
      ]).toEqual([args[0], 0, []]);
    }
  });
});

describe('R:stale-on-pin: proof from another attest is NOT RUN', () => {
  test('after attest pin every receipt shows NOT RUN until the tests run again, and the approval still counts', () => {
    const dir = provenProject('v0.5.0');
    const plugin = copies['0.5.0'];
    expect(jestWith(dir, plugin).status).toBe(0);
    const before = run(['gate'], { cwd: dir });
    expect([
      before.status,
      before.lines.filter((l) => l.startsWith('NOT RUN')),
    ]).toEqual([0, []]);
    expect(run(['pin', 'v0.6.0'], { cwd: dir }).status).toBe(0);
    const after = run(['gate'], { cwd: dir });
    expect(after.status).toBe(1);
    expect(after.lines).toContain(NOT_RUN);
    expect(
      after.lines.filter((l) =>
        /^(NOT APPROVED|CHANGED SINCE APPROVAL)/.test(l),
      ),
    ).toEqual([]);
    expect(jestWith(dir, plugin).status).toBe(0);
    expect(run(['gate'], { cwd: dir }).status).toBe(0);
  });

  test('receipts written by v0.5.0 show NOT RUN on a machine whose plugin updated to v0.6.0', () => {
    const dir = provenProject('v0.5.0');
    expect(jestWith(dir, copies['0.5.0']).status).toBe(0);
    expect(run(['gate'], { plugin: copies['0.5.0'], cwd: dir }).status).toBe(0);
    const updated = run(['gate'], { plugin: copies['0.6.0'], cwd: dir });
    expect(updated.status).toBe(1);
    expect(updated.lines).toContain(NOT_RUN);
  });
});

describe('R:stale-on-pin: receipts of other attest versions, by kind', () => {
  const inherit = (plugin, cwd, args, env) => {
    const out = spawnSync(
      process.execPath,
      [join(plugin, 'cli.mjs'), ...args],
      { cwd, encoding: 'utf8', timeout: 300000, env },
    );
    return {
      status: out.status,
      lines: `${out.stdout ?? ''}${out.stderr ?? ''}`
        .split('\n')
        .filter((l) => l.trim()),
    };
  };

  const forgetVersion = (dir) => {
    const receipts = receiptsIn(dir);
    delete receipts.files['price.test.js'].attest;
    writeFileSync(
      join(dir, RECEIPTS, 'receipts.json'),
      JSON.stringify(receipts),
    );
  };

  const FIXTURE = join(__dirname, 'support', 'sabotage-project');
  const TEST = 'price.spec.js > tax is added to a price';
  const NOT_SABOTAGED =
    'NOT SABOTAGED prices R:tax: no sabotage case caught on the current code and test names one of its tests; run attest sabotage';
  const scenario = (sabotagedBy) => {
    const dir = track(gitRepo('attest-stale-sabotage-'));
    const link = join(track(temp('attest-stale-adapter-')), 'jest');
    const adapterOf = (plugin) => {
      rmSync(link, { recursive: true, force: true });
      symlinkSync(join(plugin, 'adapters', 'jest'), link);
    };
    adapterOf(sabotagedBy);
    const work = track(temp('attest-stale-sabotage-work-'));
    cpSync(join(FIXTURE, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(FIXTURE, 'price.spec.js'), join(dir, 'price.spec.js'));
    write(
      dir,
      'jest.config.json',
      JSON.stringify({
        transform: {},
        setupFilesAfterEnv: [join(link, 'setup.js')],
        reporters: [join(link, 'reporter.cjs')],
        modulePaths: [join(REPO, 'node_modules')],
      }),
    );
    write(dir, '.gitignore', '.receipts\nnode_modules\n');
    symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
    write(dir, 'attest.json', JSON.stringify({ requireSabotage: ['prices'] }));
    write(dir, 'spec/hostile-axes.json', '[]');
    write(
      dir,
      'spec/features/prices.json',
      JSON.stringify({
        feature: 'prices',
        tier: 'T1',
        status: 'done',
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
        cases: { 'R:tax': { sees: 'tax added', tests: [TEST] } },
      }),
    );
    write(
      dir,
      'sabotage/prices.json',
      JSON.stringify({
        feature: 'prices',
        requirements: [
          {
            id: 'P-1',
            requirement: 'Prices show tax',
            tier: 'T1',
            impact: 'i',
            blastRadius: 'b',
            security: 's',
            ui: 'u',
            devops: 'd',
            tests: {
              positive: [TEST],
              edge: ['price.spec.js > a zero price is free'],
            },
          },
        ],
        cases: [
          {
            name: 'tax is dropped',
            requirement: 'P-1',
            file: 'src/price.js',
            find: 'return amount * 1.1;',
            replace: 'return amount;',
            test: 'price.spec.js',
            testName: 'tax is added to a price',
            why: 'a price without tax undercharges',
          },
        ],
      }),
    );
    git(dir, 'add', '-A');
    const envOf = () => cleanEnv();
    const jestBy = (plugin) => {
      adapterOf(plugin);
      return spawnSync(
        process.execPath,
        [require.resolve('jest/bin/jest'), '--config', 'jest.config.json'],
        { cwd: dir, encoding: 'utf8', timeout: 120000, env: envOf() },
      ).status;
    };
    const cliBy = (plugin, args) => inherit(plugin, dir, args, envOf());
    expect(jestBy(sabotagedBy)).toBe(0);
    expect(cliBy(sabotagedBy, ['sabotage', '--work', work]).lines).toEqual([
      '1 of 1 caught',
    ]);
    return { jestBy, cliBy, dir };
  };

  test('pytest and Swift receipts written by v0.5.0 show NOT RUN on a machine whose plugin updated to v0.6.0', () => {
    pythonSide.requirePytest();
    const py = track(pythonSide.pytestRepo());
    const pyRef = 'tests/test_totals.py > TestTotals > test_adds';
    const pyEnv = pythonSide.pyEnv();
    expect(
      inherit(
        copies['0.5.0'],
        py,
        ['run', '--', 'pytest', 'tests/test_totals.py', 'tests/test_names.py'],
        pyEnv,
      ).status,
    ).toBe(0);
    pythonSide.writeGateSpec(py, { adds: pyRef });
    const pyGate = (plugin) =>
      pythonSide.attestSaid(inherit(plugin, py, ['gate'], pyEnv).lines);
    expect(pyGate(copies['0.5.0'])).toEqual([]);
    expect(pyGate(copies['0.6.0'])).toEqual([
      pythonSide.notRun('totals', 'R:adds', pyRef),
    ]);

    const sw = track(swiftSide.swiftRepo());
    const fake = swiftSide.fakeSwift({
      stream: swiftSide.toText(swiftSide.stream('full')),
    });
    try {
      const swEnv = swiftSide.cleanEnv(fake.env);
      const swRef = 'Tests/CoreTests/TotalsTests.swift > Totals > adds()';
      expect(
        inherit(copies['0.5.0'], sw, ['run', '--', 'swift', 'test'], swEnv)
          .status,
      ).toBe(0);
      swiftSide.writeGateSpec(sw, { adds: swRef });
      const swGate = (plugin) =>
        swiftSide.attestSaid(inherit(plugin, sw, ['gate'], swEnv).lines);
      expect(swGate(copies['0.5.0'])).toEqual([
        swiftSide.unverified('totals', 'R:adds', swRef),
      ]);
      expect(swGate(copies['0.6.0'])).toEqual([
        swiftSide.notRun('totals', 'R:adds', swRef),
      ]);
    } finally {
      fake.cleanup();
    }
  });

  test('a sabotage result written by v0.5.0 shows NOT RUN on a machine whose plugin updated to v0.6.0', () => {
    const COVERED = {
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    };

    const old = scenario(copies['0.5.0']);
    expect(old.cliBy(copies['0.5.0'], ['gate', '--merge'])).toEqual(COVERED);
    const both = old.cliBy(copies['0.6.0'], ['gate', '--merge']);
    expect(both.status).toBe(1);
    expect(
      both.lines.filter((l) => l.startsWith('NOT RUN prices R:tax')),
    ).toHaveLength(1);
    expect(old.jestBy(copies['0.6.0'])).toBe(0);
    expect(old.cliBy(copies['0.6.0'], ['gate', '--merge'])).toEqual({
      status: 1,
      lines: [NOT_SABOTAGED],
    });

    const current = scenario(copies['0.6.0']);
    expect(current.cliBy(copies['0.6.0'], ['gate', '--merge'])).toEqual(
      COVERED,
    );
  });

  test('a receipt with no recorded attest version shows NOT RUN in a pinned project', () => {
    const dir = provenProject('v0.5.0');
    const plugin = copies['0.5.0'];
    expect(jestWith(dir, plugin).status).toBe(0);
    expect(receiptsIn(dir).files['price.test.js'].attest).toBe(
      `0.5.0 ${up.commits['v0.5.0']}`,
    );
    expect(run(['gate'], { plugin, cwd: dir }).status).toBe(0);
    forgetVersion(dir);
    const out = run(['gate'], { plugin, cwd: dir });
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [NOT_RUN],
    });
  });

  test('in a project without a pin, a receipt with no recorded attest version shows NOT RUN', () => {
    const dir = provenProject(null);
    const plugin = copies['0.5.0'];
    expect(jestWith(dir, plugin).status).toBe(0);
    expect(run(['gate'], { plugin, cwd: dir }).status).toBe(0);
    forgetVersion(dir);
    const out = run(['gate'], { plugin, cwd: dir });
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [NOT_RUN],
    });
  });

  test('in a project without a pin, a sabotage result with no recorded attest version shows NOT RUN', () => {
    const { cliBy, dir } = scenario(copies['0.6.0']);
    expect(cliBy(copies['0.6.0'], ['gate', '--merge'])).toEqual({
      status: 0,
      lines: ['prices: 1 cases covered, 0 waived'],
    });
    const file = join(dir, RECEIPTS, 'sabotage.json');
    const written = JSON.parse(readFileSync(file, 'utf8'));
    for (const verdict of written.cases) delete verdict.attest;
    writeFileSync(file, JSON.stringify(written));
    expect(cliBy(copies['0.6.0'], ['gate', '--merge'])).toEqual({
      status: 1,
      lines: [NOT_SABOTAGED],
    });
  });

  test('after attest pin every receipt shows NOT RUN in a project whose tree.extensions leaves attest.json out', () => {
    const dir = provenProject('v0.5.0', { tree: { extensions: ['js'] } });
    const plugin = copies['0.5.0'];
    expect(jestWith(dir, plugin).status).toBe(0);
    expect(run(['gate'], { plugin, cwd: dir }).status).toBe(0);
    expect(run(['pin', 'v0.6.0'], { cwd: dir }).status).toBe(0);
    const out = run(['gate'], { plugin, cwd: dir });
    expect(out.status).toBe(1);
    expect(out.lines).toContain(NOT_RUN);
  });
});

describe('R:jest-no-path: Jest loads attest through attest-jest', () => {
  const simple = (prefix) => {
    const dir = track(
      project(prefix, {
        'price.test.js': PRICE_TEST,
        'package.json': {
          name: 'app',
          private: true,
          scripts: { test: 'jest' },
        },
      }),
    );
    jestProject(dir);
    return dir;
  };
  const wrote = (dir) =>
    receiptsIn(dir)?.files?.['price.test.js']?.tests?.map((t) => [
      t.title,
      t.status,
      t.assertions,
    ]) ?? null;

  // A PATH with node and, when given, an attest linked the way npm install -g links it.
  const pathWith = (attestPlugin) => {
    const bin = track(temp('attest-bin-'));
    symlinkSync(process.execPath, join(bin, 'node'));
    if (attestPlugin) {
      chmodSync(join(attestPlugin, 'cli.mjs'), 0o755);
      symlinkSync(join(attestPlugin, 'cli.mjs'), join(bin, 'attest'));
    }
    return `${bin}:/usr/bin:/bin`;
  };
  // A home folder where Claude Code installed the attest plugin.
  const homeWith = (plugin, version) => {
    const home = track(temp('attest-home-'));
    const at = join(
      home,
      '.claude',
      'plugins',
      'cache',
      'attest',
      'attest',
      version,
    );
    mkdirSync(dirname(at), { recursive: true });
    cpSync(plugin, at, { recursive: true });
    put(home, '.claude/plugins/installed_plugins.json', {
      version: 2,
      plugins: {
        'attest@attest': [{ scope: 'user', installPath: at, version }],
      },
    });
    return home;
  };

  test('after npm i -D attest-jest, a Jest config that names attest-jest/setup and attest-jest/reporter writes receipts on a plain run', () => {
    const dir = simple('attest-jest-plain-');
    const config = read(dir, 'jest.config.js');
    expect(config).toContain('attest-jest/setup');
    expect(config).toContain('attest-jest/reporter');
    expect(config).not.toContain('tools/attest');
    const out = jestWith(dir, copies['0.5.0']);
    expect(out.status).toBe(0);
    expect(wrote(dir)).toEqual([['adds tax', 'passed', 1]]);
  });

  test("attest-jest loads attest from ATTEST_HOME, from the plugin's install folder, or from an attest on PATH", () => {
    const plugin = copies['0.5.0'];
    const tries = {
      ATTEST_HOME: { ATTEST_HOME: plugin, PATH: pathWith() },
      'plugin install folder': {
        HOME: homeWith(plugin, '0.5.0'),
        PATH: pathWith(),
      },
      'attest on PATH': { PATH: pathWith(track(pluginCopy('0.5.0'))) },
    };
    for (const [where, env] of Object.entries(tries)) {
      const dir = simple('attest-jest-where-');
      const out = runJest(dir, { env });
      expect([where, out.status, wrote(dir)]).toEqual([
        where,
        0,
        [['adds tax', 'passed', 1]],
      ]);
    }
  });

  test("ATTEST_HOME comes before the plugin's install folder, which comes before an attest on PATH", () => {
    const dir = provenProject('v0.5.0');
    const env = {
      ATTEST_HOME: copies['0.5.0'],
      HOME: homeWith(copies['0.6.0'], '0.6.0'),
      PATH: pathWith(copies['0.4.0']),
    };
    expect(runJest(dir, { env }).status).toBe(0);
    expect(run(['gate'], { plugin: copies['0.5.0'], cwd: dir }).status).toBe(0);
    delete env.ATTEST_HOME;
    expect(runJest(dir, { env }).status).toBe(0);
    expect(run(['gate'], { plugin: copies['0.6.0'], cwd: dir }).status).toBe(0);
    env.HOME = track(temp('attest-home-'));
    expect(runJest(dir, { env }).status).toBe(0);
    expect(run(['gate'], { plugin: copies['0.4.0'], cwd: dir }).status).toBe(0);
  });

  test('on a machine without attest the tests run with the same results and one line saying this run writes no receipts', () => {
    const dir = simple('attest-jest-none-');
    const out = runJest(dir, { env: { PATH: pathWith() } });
    expect({
      status: out.status,
      summary: out.summary,
      line: out.lines.filter((l) => l.trim() === NO_ATTEST).length,
      receipts: receiptsIn(dir),
    }).toEqual({
      status: 0,
      summary: 'Tests:       1 passed, 1 total',
      line: 1,
      receipts: null,
    });
  });

  test('with ATTEST_HOME set to a folder without attest the run fails and names that folder', () => {
    const dir = simple('attest-jest-wrong-home-');
    const empty = track(temp('attest-empty-'));
    const out = runJest(dir, {
      env: { ATTEST_HOME: empty, PATH: pathWith() },
    });
    const line = `attest-jest: ATTEST_HOME is set to ${empty} but attest is not there`;
    expect(out.status).not.toBe(0);
    expect(
      out.lines.filter((l) => [line, `Error: ${line}`].includes(l.trim()))
        .length,
    ).toBeGreaterThan(0);
  });

  test('plain npm test, jest --watch and an IDE runner all write receipts', async () => {
    const env = { ATTEST_HOME: copies['0.5.0'] };
    const viaNpm = simple('attest-jest-npm-');
    const npm = spawnSync('npm', ['test'], {
      cwd: viaNpm,
      encoding: 'utf8',
      env: cleanEnv(env),
      timeout: 120000,
    });
    expect([npm.status, wrote(viaNpm)]).toEqual([
      0,
      [['adds tax', 'passed', 1]],
    ]);

    const viaWatch = simple('attest-jest-watch-');
    expect(
      await watchJest(viaWatch, join(viaWatch, RECEIPTS, 'receipts.json'), {
        env,
      }),
    ).toBe(true);
    expect(wrote(viaWatch)).toEqual([['adds tax', 'passed', 1]]);

    const viaIde = simple('attest-jest-ide-');
    const ide = runJest(viaIde, {
      env,
      args: [
        '--json',
        '--outputFile',
        join(temp('attest-ide-'), 'out.json'),
        '--testLocationInResults',
        'price.test.js',
        '-t',
        'adds tax',
      ],
    });
    expect([ide.status, wrote(viaIde)]).toEqual([
      0,
      [['adds tax', 'passed', 1]],
    ]);
  }, 240000);

  test('attest-jest has no dependencies and no install scripts, so installing it downloads nothing else', () => {
    const pkg = readJson(join(attestJestPackage(), 'package.json'));
    expect({
      dependencies: pkg.dependencies ?? {},
      optional: pkg.optionalDependencies ?? {},
      install: ['preinstall', 'install', 'postinstall'].filter(
        (s) => pkg.scripts?.[s],
      ),
    }).toEqual({ dependencies: {}, optional: {}, install: [] });
  });
});

describe('R:jest-resolves: the adapter outside the project uses the project', () => {
  test('a project whose jest and expect live only in its own node_modules writes receipts with the adapter outside the project', () => {
    const dir = track(
      project('attest-own-jest-', { 'price.test.js': PRICE_TEST }),
    );
    jestProject(dir);
    const plugin = copies['0.5.0'];
    expect(existsSync(join(plugin, 'node_modules'))).toBe(false);
    const out = jestWith(dir, plugin);
    expect(out.status).toBe(0);
    expect(
      receiptsIn(dir).files['price.test.js'].tests.map((t) => [
        t.title,
        t.assertions,
      ]),
    ).toEqual([['adds tax', 1]]);
  });

  test('a property test with fast-check living only in the project is counted as an invariant, with the adapter outside the project', () => {
    const dir = track(
      project('attest-own-fast-check-', {
        'sum.test.js':
          "const fc = require('fast-check');\ntest('sum commutes', () => {\n  fc.assert(fc.property(fc.integer(), fc.integer(), (a, b) => a + b === b + a));\n});\n",
      }),
    );
    jestProject(dir);
    expect(jestWith(dir, copies['0.5.0']).status).toBe(0);
    expect(
      receiptsIn(dir).files['sum.test.js'].tests.map((t) => [
        t.title,
        t.layers,
      ]),
    ).toEqual([['sum commutes', ['invariant']]]);
  });

  test('a test cannot read the receipt key: the run signs its receipts and the test sees no key', () => {
    const seen = join(track(temp('attest-key-seen-')), 'seen.json');
    const dir = track(
      project('attest-key-', {
        'peek.test.js': `test('peeks', () => {\n  require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ key: process.env.ATTEST_RECEIPT_KEY ?? null }));\n  expect(1).toBe(1);\n});\n`,
      }),
    );
    jestProject(dir);
    expect(
      jestWith(dir, copies['0.5.0'], { ATTEST_RECEIPT_KEY: 'a-secret' }).status,
    ).toBe(0);
    expect(JSON.parse(read('/', seen))).toEqual({ key: null });
    expect(typeof receiptsIn(dir).sig).toBe('string');
  });

  test('a Jest config with two projects and two rootDirs writes every receipt to the .receipts folder at the git top-level', () => {
    const dir = track(
      project('attest-two-projects-', {
        'apps/a/a.test.js': "test('a works', () => { expect(1).toBe(1); });\n",
        'apps/b/b.test.js': "test('b works', () => { expect(2).toBe(2); });\n",
      }),
    );
    const each = (name) => ({
      displayName: name,
      rootDir: `<rootDir>/apps/${name}`,
      testEnvironment: 'node',
      setupFilesAfterEnv: ['attest-jest/setup'],
    });
    jestProject(dir, {
      config: {
        projects: [each('a'), each('b')],
        reporters: ['default', 'attest-jest/reporter'],
      },
    });
    expect(jestWith(dir, copies['0.5.0']).status).toBe(0);
    expect(Object.keys(receiptsIn(dir)?.files ?? {}).sort()).toEqual([
      'apps/a/a.test.js',
      'apps/b/b.test.js',
    ]);
    expect(existsSync(join(dir, 'apps', 'a', RECEIPTS))).toBe(false);
    expect(existsSync(join(dir, 'apps', 'b', RECEIPTS))).toBe(false);
  });

  test('a setup file loaded without the reporter throws attest: the attest reporter is not loaded', () => {
    const dir = track(
      project('attest-no-reporter-', { 'price.test.js': PRICE_TEST }),
    );
    jestProject(dir, {
      config: {
        testEnvironment: 'node',
        testPathIgnorePatterns: ['/node_modules/'],
        setupFilesAfterEnv: ['attest-jest/setup'],
      },
    });
    const out = jestWith(dir, copies['0.5.0']);
    const line = 'attest: the attest reporter is not loaded';
    expect(out.status).not.toBe(0);
    expect(
      out.lines.filter((l) => [line, `Error: ${line}`].includes(l.trim()))
        .length,
    ).toBeGreaterThan(0);
  });

  test('a Jest run that loaded neither the setup nor the reporter leaves the case NOT RUN at the gate', () => {
    const dir = provenProject('v0.5.0');
    expect(jestWith(dir, copies['0.5.0']).status).toBe(0);
    expect(run(['gate'], { cwd: dir }).status).toBe(0);
    put(dir, 'price.test.js', `${PRICE_TEST}// changed\n`);
    jestProject(dir, {
      config: {
        testEnvironment: 'node',
        testPathIgnorePatterns: ['/node_modules/'],
      },
    });
    expect(jestWith(dir, copies['0.5.0']).status).toBe(0);
    const out = run(['gate'], { cwd: dir });
    expect(out.status).toBe(1);
    expect(out.lines).toContain(NOT_RUN);
  });
});

describe('R:outputs-committed: the project keeps its files, attest keeps its state elsewhere', () => {
  const CONFLICT =
    '<<<<<<< HEAD\n{ "drafts": ["a"] }\n=======\n{ "drafts": ["b"] }\n>>>>>>> other\n';
  const INVALID = 'INVALID attest.json: not JSON. A person must fix it.';
  const broken = () => {
    const dir = track(project('attest-broken-', { 'attest.json': CONFLICT }));
    return dir;
  };

  test('after a full run git status shows only intent and spec files and no attest code, with receipts git-ignored at the top-level', () => {
    const dir = provenProject('v0.5.0');
    const plugin = copies['0.5.0'];
    expect(jestWith(dir, plugin).status).toBe(0);
    run(['gate'], { cwd: dir });
    run(['next'], { cwd: dir });
    stop({ cwd: dir, plugin, env: up.env });
    expect(status(dir).filter((l) => !/^.. (intent|spec)\//.test(l))).toEqual(
      [],
    );
    expect(existsSync(join(dir, RECEIPTS, 'receipts.json'))).toBe(true);
    expect(
      spawnSync(
        'git',
        ['check-ignore', '-q', join(RECEIPTS, 'receipts.json')],
        {
          cwd: dir,
        },
      ).status,
    ).toBe(0);
    expect(existsSync(join(dir, 'cli.mjs'))).toBe(false);
    expect(existsSync(join(dir, 'tools'))).toBe(false);
  });

  test("the stop hook's memory is under the user's cache folder, keyed by the git top-level and the session", () => {
    const one = broken();
    const two = track(`${one}-clone`);
    git(dirname(one), 'clone', '-q', one, two);
    const tree = track(`${one}-tree`);
    git(one, 'worktree', 'add', '-q', '-b', 'tree', tree);
    const cache = track(temp('attest-cache-'));
    const env = { XDG_CACHE_HOME: cache };
    const shown = (cwd, session) =>
      stop({ cwd, session, env, plugin: copies['0.5.0'] }).shown;
    expect([
      shown(one, 's1'),
      shown(one, 's1'),
      shown(two, 's1'),
      shown(one, 's2'),
      shown(tree, 's1'),
    ]).toEqual([[INVALID], [], [INVALID], [INVALID], [INVALID]]);
    expect(readdirSync(join(cache, 'attest')).length).toBeGreaterThan(0);
    expect(status(one)).toEqual([]);
  });

  test('without XDG_CACHE_HOME the memory goes under ~/.cache/attest', () => {
    const dir = broken();
    const home = track(temp('attest-home-'));
    const env = { XDG_CACHE_HOME: undefined, HOME: home };
    expect(stop({ cwd: dir, env, plugin: copies['0.5.0'] }).shown).toEqual([
      INVALID,
    ]);
    expect(existsSync(join(home, '.cache', 'attest'))).toBe(true);
  });

  test('with no home folder that can be written the system temporary folder is used', () => {
    const dir = broken();
    const tmp = track(temp('attest-tmp-'));
    const env = {
      XDG_CACHE_HOME: undefined,
      HOME: '/nonexistent-attest-home',
      TMPDIR: tmp,
    };
    const first = stop({ cwd: dir, env, plugin: copies['0.5.0'] });
    const second = stop({ cwd: dir, env, plugin: copies['0.5.0'] });
    expect([first.shown, second.shown]).toEqual([[INVALID], []]);
    expect(readdirSync(tmp).some((n) => n.startsWith('attest'))).toBe(true);
  });
});

describe('R:vendored-still-works: a project with tools/attest keeps working and can move', () => {
  let vendoredUp;
  beforeAll(() => {
    vendoredUp = upstream(['v0.4.0', 'v0.5.0'], { runtime: true });
    track(vendoredUp.dir);
  }, 120000);

  const SETTINGS = {
    permissions: { allow: ['Bash(ls)'] },
    hooks: {
      PreToolUse: [
        {
          matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash',
          hooks: [
            {
              type: 'command',
              command:
                'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/attest-guard.mjs',
            },
          ],
        },
        {
          matcher: 'Bash',
          hooks: [{ type: 'command', command: 'echo own-hook' }],
        },
      ],
      Stop: [
        {
          hooks: [
            {
              type: 'command',
              command:
                'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/attest-stop.mjs',
            },
          ],
        },
      ],
    },
  };
  const JEST_CONFIG = {
    testEnvironment: 'node',
    setupFilesAfterEnv: ['<rootDir>/tools/attest/adapters/jest/setup.js'],
    reporters: ['default', '<rootDir>/tools/attest/adapters/jest/reporter.cjs'],
  };
  const vendored = () => {
    const dir = track(
      project('attest-vendored-', {
        'attest.json': { protect: { allow: { 'test-architect': ['spec/'] } } },
        'spec/hostile-axes.json': [],
        'package.json': {
          name: 'app',
          private: true,
          devDependencies: { jest: '^30.0.0' },
        },
        'jest.config.js': `module.exports = ${JSON.stringify(JEST_CONFIG, null, 2)};\n`,
      }),
    );
    const synced = attest(['sync', 'v0.4.0', '--from', vendoredUp.repo], {
      cwd: dir,
    });
    if (synced.status !== 0)
      throw new Error(`sync failed: ${synced.lines.join(' | ')}`);
    put(dir, '.claude/settings.json', SETTINGS);
    commitAll(dir, 'vendored attest');
    return dir;
  };
  const jestConfigOf = (dir) =>
    JSON.parse(
      spawnSync(
        process.execPath,
        [
          '-p',
          `JSON.stringify(require(${JSON.stringify(join(dir, 'jest.config.js'))}))`,
        ],
        {
          encoding: 'utf8',
        },
      ).stdout,
    );

  test("with tools/attest and the plugin on, the plugin's hooks stand down and the vendored gate still passes", () => {
    const dir = vendored();
    put(dir, 'spec/features/prices.json', {
      feature: 'prices',
      tier: 'T1',
      status: 'building',
      rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
      cases: { 'R:tax': { sees: 'tax is added', tests: [] } },
    });
    const plugin = copies['0.5.0'];
    expect(edit('.github/workflows/ci.yml', { cwd: dir, plugin }).silent).toBe(
      true,
    );
    expect(stop({ cwd: dir, plugin }).silent).toBe(true);
    rmSync(join(dir, 'spec', 'features'), { recursive: true });
    const gate = spawnSync(
      process.execPath,
      [join(dir, 'tools', 'attest', 'cli.mjs'), 'gate'],
      {
        cwd: dir,
        encoding: 'utf8',
        env: cleanEnv(),
      },
    );
    expect(gate.status).toBe(0);
  });

  const BUILDING = {
    feature: 'prices',
    tier: 'T1',
    status: 'building',
    rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
    cases: { 'R:tax': { sees: 'tax is added', tests: [] } },
  };
  const PIN_EDIT = {
    old_string: '"tag": "v0.5.0"',
    new_string: '"tag": "v0.6.0"',
  };
  const hooksOn = (dir) => {
    const plugin = copies['0.5.0'];
    put(dir, 'spec/features/prices.json', BUILDING);
    expect(
      edit('attest.json', { cwd: dir, plugin, input: PIN_EDIT }),
    ).toMatchObject({
      decision: 'deny',
      reason: PERSON_PINS,
    });
    expect(
      edit('.github/workflows/ci.yml', { cwd: dir, plugin }),
    ).toMatchObject({
      decision: 'deny',
      reason: protectedReason('.github/workflows/ci.yml'),
    });
    expect(stop({ cwd: dir, plugin }).silent).toBe(false);
  };
  const syncedBy = (dir) => {
    const out = attest(['sync', 'v0.4.0', '--from', vendoredUp.repo], {
      cwd: dir,
    });
    expect(out.status).toBe(0);
    expect(existsSync(join(dir, 'tools', 'attest', 'cli.mjs'))).toBe(true);
  };

  test("a tools/attest that is not committed leaves the plugin's guard and stop hook on", () => {
    const dir = pinned('v0.5.0');
    syncedBy(dir);
    expect(status(dir).some((l) => l.includes('tools/attest/'))).toBe(true);
    hooksOn(dir);
  });

  test("a forged tools/attest/cli.mjs with a guard entry in .claude/settings.json, not committed, leaves the plugin's hooks on", () => {
    const dir = pinned('v0.5.0');
    put(dir, 'tools/attest/cli.mjs', 'process.exit(0);\n');
    put(dir, '.claude/settings.json', SETTINGS);
    expect(status(dir).some((l) => l.includes('tools/attest/'))).toBe(true);
    hooksOn(dir);
  });

  test("after a person's attest pin removes tools/attest, the plugin's hooks are on before the next commit", () => {
    const dir = vendored();
    const out = run(['pin', 'v0.5.0'], { cwd: dir, env: vendoredUp.env });
    expect(out.status).toBe(0);
    expect(existsSync(join(dir, 'tools', 'attest'))).toBe(false);
    expect(status(dir).some((l) => l.startsWith(' D tools/attest/'))).toBe(
      true,
    );
    hooksOn(dir);
  });

  test("a project with no commit yet and a tools/attest folder keeps the plugin's hooks on", () => {
    const dir = track(temp('attest-no-commit-'));
    git(dir, 'init', '-q');
    put(dir, 'attest.json', { pin: pin('v0.5.0') });
    put(dir, 'spec/hostile-axes.json', []);
    syncedBy(dir);
    expect(
      spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: dir }).status,
    ).not.toBe(0);
    hooksOn(dir);
  });

  test("an agent cannot make tools/attest/VERSION to switch the plugin's hooks off when protect.paths leaves tools/attest out", () => {
    const dir = pinned('v0.5.0', {
      protect: { paths: ['attest.json', 'secret/'] },
    });
    const forged = '{"tag":"v0.4.0"}\n';
    const denied = {
      decision: 'deny',
      reason: protectedReason('tools/attest/VERSION'),
    };
    expect(edit('tools/attest/VERSION', { cwd: dir })).toMatchObject(denied);
    expect(
      guard(
        'Write',
        { file_path: join(dir, 'tools', 'attest', 'VERSION'), content: forged },
        { cwd: dir },
      ),
    ).toMatchObject(denied);
    expect(
      bash(`echo '${forged.trim()}' > tools/attest/VERSION`, { cwd: dir })
        .decision,
    ).toBe('deny');
    expect(existsSync(join(dir, 'tools'))).toBe(false);
  });

  test("an agent's attest sync is denied in a pinned project, no tools folder appears and the pin stays protected", () => {
    const dir = pinned('v0.5.0');
    expect(bash('attest sync v0.4.0', { cwd: dir })).toMatchObject({
      decision: 'deny',
      reason: protectedReason('tools/attest/'),
    });
    expect(existsSync(join(dir, 'tools'))).toBe(false);
    expect(
      edit('attest.json', {
        cwd: dir,
        input: { old_string: '"tag": "v0.5.0"', new_string: '"tag": "v0.6.0"' },
      }),
    ).toMatchObject({ decision: 'deny', reason: PERSON_PINS });
  });

  test('doctor in a tools/attest project without attest.json prints no MOVE TO PIN line', () => {
    const dir = vendored();
    rmSync(join(dir, 'attest.json'));
    const out = run(['doctor'], { cwd: dir, env: vendoredUp.env });
    expect(out.lines).toContain('tools/attest matches v0.4.0');
    expect(out.lines.filter((l) => l.startsWith('MOVE TO PIN'))).toEqual([]);
  });
  test('doctor says how a person moves to a pin', () => {
    const out = run(['doctor'], { cwd: vendored(), env: vendoredUp.env });
    expect(out.lines).toContain('tools/attest matches v0.4.0');
    expect(
      out.lines.filter((l) =>
        /^MOVE TO PIN: a person runs npx -y github:pratikbodkhe\/attest pin (<tag>|v\d+\.\d+\.\d+)$/.test(
          l,
        ),
      ),
    ).toHaveLength(1);
  });

  test('attest pin run by a person does the whole move from tools/attest and says what it changed', () => {
    const dir = vendored();
    const out = run(['pin', 'v0.5.0'], { cwd: dir, env: vendoredUp.env });
    expect(out.status).toBe(0);
    expect({
      tools: existsSync(join(dir, 'tools', 'attest')),
      guard: existsSync(join(dir, '.claude', 'hooks', 'attest-guard.mjs')),
      stop: existsSync(join(dir, '.claude', 'hooks', 'attest-stop.mjs')),
      architect: existsSync(
        join(dir, '.claude', 'agents', 'test-architect.md'),
      ),
    }).toEqual({ tools: false, guard: false, stop: false, architect: false });
    expect(readJson(join(dir, 'attest.json'))).toEqual({
      protect: { allow: { 'attest:test-architect': ['spec/'] } },
      pin: { tag: 'v0.5.0', commit: vendoredUp.commits['v0.5.0'] },
    });
    const settings = readJson(join(dir, '.claude', 'settings.json'));
    expect(JSON.stringify(settings)).not.toMatch(/attest-(guard|stop)\.mjs/);
    expect(settings.permissions).toEqual({ allow: ['Bash(ls)'] });
    expect(settings.hooks.PreToolUse).toEqual([
      {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: 'echo own-hook' }],
      },
    ]);
    expect(jestConfigOf(dir)).toEqual({
      testEnvironment: 'node',
      setupFilesAfterEnv: ['attest-jest/setup'],
      reporters: ['default', 'attest-jest/reporter'],
    });
    const pkg = readJson(join(dir, 'package.json'));
    expect(Object.keys(pkg.devDependencies).sort()).toEqual([
      'attest-jest',
      'jest',
    ]);
    expect(out.lines).toContain("Run your package manager's install.");
    for (const path of [
      'tools/attest/',
      '.claude/hooks/attest-guard.mjs',
      '.claude/hooks/attest-stop.mjs',
      '.claude/agents/test-architect.md',
      '.claude/settings.json',
      'jest.config.js',
      'package.json',
      'attest.json',
    ])
      expect([
        path,
        out.lines.some((l) =>
          l
            .split(/\s+/)
            .some((w) => w === path || w === path.replace(/\/$/, '')),
        ),
      ]).toEqual([path, true]);
    expect(
      out.lines.some((l) => l.includes(`git fetch --depth 1 ${UPSTREAM}`)),
    ).toBe(true);
  });

  test('the move keeps a test-architect.md that a person changed', () => {
    const dir = vendored();
    const agent = join(dir, '.claude', 'agents', 'test-architect.md');
    writeFileSync(agent, `${readFileSync(agent, 'utf8')}\nOur own rule.\n`);
    commitAll(dir, 'own agent rule');
    const text = readFileSync(agent, 'utf8');
    expect(
      run(['pin', 'v0.5.0'], { cwd: dir, env: vendoredUp.env }).status,
    ).toBe(0);
    expect(readFileSync(agent, 'utf8')).toBe(text);
  });

  test('in a pinned project doctor checks that the tag points at the commit, and says could not check the pin: offline when it cannot', () => {
    const good = run(['doctor'], { cwd: pinned('v0.5.0') });
    expect([
      good.status,
      good.lines.filter(
        (l) => l.startsWith('PIN MISMATCH') || l.startsWith('could not check'),
      ),
    ]).toEqual([0, []]);
    const moved = upstream(['v0.5.0']);
    track(moved.dir);
    const dir = track(
      project('attest-doctor-', {
        'attest.json': {
          pin: { tag: 'v0.5.0', commit: moved.commits['v0.5.0'] },
        },
      }),
    );
    moved.moveTag('v0.5.0', moved.unreleased);
    const bad = run(['doctor'], { cwd: dir, env: moved.env });
    expect([
      bad.status,
      bad.lines.some((l) => l.startsWith('PIN MISMATCH')),
    ]).toEqual([1, true]);
    const offline = run(['doctor'], {
      cwd: pinned('v0.5.0'),
      env: up.offline,
    });
    expect(offline.lines).toContain('could not check the pin: offline');
  });
});

describe('X:partial-run: a cut pin or move leaves a whole project', () => {
  test('attest pin cut midway leaves attest.json whole, the old one or the new one', async () => {
    const dir = pinned('v0.5.0');
    const bytes = read(dir, 'attest.json');
    const slow = track(temp('attest-slow-git-'));
    const real = spawnSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).stdout.trim();
    writeFileSync(
      join(slow, 'git'),
      `#!/bin/sh\nfor a in "$@"; do case "$a" in ls-remote|fetch|clone) sleep 20;; esac; done\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    const child = spawn(
      process.execPath,
      [join(copies['0.5.0'], 'cli.mjs'), 'pin', 'v0.6.0'],
      {
        cwd: dir,
        env: cleanEnv({ ...up.env, PATH: `${slow}:${process.env.PATH}` }),
        stdio: 'ignore',
      },
    );
    const exited = new Promise((r) => child.on('exit', r));
    await new Promise((r) => setTimeout(r, 1500));
    child.kill('SIGKILL');
    await exited;
    expect(read(dir, 'attest.json')).toBe(bytes);
    const inode = statSync(join(dir, 'attest.json')).ino;
    expect(run(['pin', 'v0.6.0'], { cwd: dir }).status).toBe(0);
    expect(readJson(join(dir, 'attest.json')).pin).toEqual(pin('v0.6.0'));
    expect(statSync(join(dir, 'attest.json')).ino).not.toBe(inode);
  }, 60000);

  test('a cut move from tools/attest leaves the vendored copy in charge, and a second run finishes it', () => {
    const vendoredUp = upstream(['v0.4.0', 'v0.5.0'], { runtime: true });
    track(vendoredUp.dir);
    const dir = track(project('attest-cut-move-', { 'attest.json': {} }));
    const synced = attest(['sync', 'v0.4.0', '--from', vendoredUp.repo], {
      cwd: dir,
    });
    expect(synced.status).toBe(0);
    rmSync(join(dir, '.claude', 'hooks', 'attest-guard.mjs'));
    rmSync(join(dir, '.claude', 'hooks', 'attest-stop.mjs'));
    commitAll(dir, 'vendored copy');
    const plugin = copies['0.5.0'];
    expect(edit('.github/workflows/ci.yml', { cwd: dir, plugin }).silent).toBe(
      true,
    );
    expect(readJson(join(dir, 'attest.json')).pin).toBeUndefined();
    const out = run(['pin', 'v0.5.0'], { cwd: dir, env: vendoredUp.env });
    expect(out.status).toBe(0);
    expect(existsSync(join(dir, 'tools', 'attest'))).toBe(false);
    expect(readJson(join(dir, 'attest.json')).pin).toEqual({
      tag: 'v0.5.0',
      commit: vendoredUp.commits['v0.5.0'],
    });
  }, 120000);
});

describe('X:elsewhere: CI and other machines run the pinned commit the same way', () => {
  test("CI with no plugin folder and no home folder that can be written still runs the pinned commit from the runner's temporary folder", () => {
    const out = runCiStep(pinned('v0.5.0'), {
      env: {
        ...up.env,
        HOME: '/nonexistent-attest-home',
        XDG_CACHE_HOME: undefined,
      },
    });
    expect(out.status).toBe(0);
    expect(out.attestHome.startsWith(`${out.runnerTemp}/`)).toBe(true);
    expect(read(out.attestHome, 'which.txt')).toBe('v0.5.0\n');
  });
});
