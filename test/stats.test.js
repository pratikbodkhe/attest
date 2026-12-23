const { spawnSync } = require('child_process');
const {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { delimiter, join } = require('path');
const {
  CLI,
  REPO,
  USAGE,
  git,
  gitRepo,
  gitWith,
  holds,
  write,
} = require('./support/repo');
const { gateRepo } = require('./support/gateRepo');

const ATTEST = '0.6.0';
const LEDGER_DIR = '.receipts';
const LEDGER_NAME = 'ledger.jsonl';
const LEDGER_FILE = join(LEDGER_DIR, LEDGER_NAME);
const VERIFIED = 'Reported from this machine, not verified';

const dirs = [];

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const tempFolder = (prefix) => {
  const made = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(made);
  return made;
};

const runStats = ({ cwd, root, env = {}, flags = [] }) => {
  const out = spawnSync('node', [CLI, 'stats', '--root', root, ...flags], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, ...env },
  });
  return {
    status: out.status,
    lines: out.stdout.replace(/\n$/, '').split('\n'),
    stderr: out.stderr,
  };
};

const stats = (root, ...flags) => runStats({ cwd: root, root, flags });
const statsFrom = (cwd, root, ...flags) => runStats({ cwd, root, flags });
const statsWithEnv = (env, root, ...flags) =>
  runStats({ cwd: root, root, env, flags });

/** A git that gives its own answer to the subcommands in the shell cases, and is git for all others. */
const gitThatAnswers = (cases) => {
  const bin = tempFolder('attest-stats-bin-');
  const realGit = spawnSync('sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).stdout.trim();
  const file = join(bin, 'git');
  writeFileSync(
    file,
    `#!/bin/sh\ncase "$1" in\n${cases}\nesac\nexec "${realGit}" "$@"\n`,
  );
  chmodSync(file, 0o755);
  return { PATH: `${bin}${delimiter}${process.env.PATH}` };
};

const seen = ({ status, lines, stderr }) => ({ status, lines, stderr });

const ledgerFile = (root) => join(root, LEDGER_DIR, LEDGER_NAME);

const ledgerText = (root, text) => {
  mkdirSync(join(root, LEDGER_DIR), { recursive: true });
  const file = ledgerFile(root);
  writeFileSync(file, text);
  return file;
};

const ledger = (root, lines) => {
  write(root, '.gitignore', `${LEDGER_DIR}\n`);
  const text = lines
    .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
    .join('\n');
  return ledgerText(root, lines.length ? `${text}\n` : '');
};

const openLine = (at, code, feature = 'prices', id = null) => ({
  at,
  attest: ATTEST,
  kind: 'open',
  code,
  feature,
  id,
});

const closedLine = (at, code, feature = 'prices', id = null) => ({
  at,
  attest: ATTEST,
  kind: 'closed',
  code,
  feature,
  id,
});

const claimLine = (at, outcome, extra = {}) => ({
  at,
  attest: ATTEST,
  kind: 'claim',
  outcome,
  ...extra,
});

const makeRepo = () => {
  const root = gitRepo('attest-stats-machine-');
  dirs.push(root);
  let day = 0;
  const stamp = () => {
    day += 1;
    return `2026-12-${String(day).padStart(2, '0')}T12:00:00Z`;
  };
  const dateOf = (sha) =>
    gitWith(
      { TZ: 'UTC' },
      root,
      'show',
      '-s',
      '--format=%cd',
      '--date=format-local:%Y-%m-%d',
      sha,
    );
  const commitAt = (at, message, files = {}) => {
    for (const [file, body] of Object.entries(files)) write(root, file, body);
    git(root, 'add', '-A');
    gitWith(
      { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      root,
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
    );
    const sha = git(root, 'rev-parse', 'HEAD');
    return { sha, date: dateOf(sha) };
  };
  const commit = (message, files = {}) => commitAt(stamp(), message, files);
  return { root, commit, commitAt, git: (...args) => git(root, ...args) };
};

const spec = (parts) =>
  JSON.stringify(
    {
      tier: 'T2',
      status: 'done',
      rules: [],
      cases: {},
      ...parts,
    },
    null,
    2,
  );

const prices = (parts = {}) => spec({ feature: 'prices', ...parts });
const other = (parts = {}) => spec({ feature: 'other', ...parts });

const baseRule = { id: 'base', ears: 'THE app SHALL total the price' };
const taxRule = { id: 'tax', ears: 'THE app SHALL add tax' };
const feeRule = { id: 'fee', ears: 'THE app SHALL add the fee' };
const vatRule = { id: 'vat', ears: 'THE app SHALL add vat' };

const baseCase = { 'R:base': { sees: 'the price is added up' } };
const taxCase = { 'R:tax': { sees: 'the total includes tax' } };
const feeCase = { 'R:fee': { sees: 'the total includes the fee' } };

const lineOf = (commit, ids) =>
  `  ${commit.sha.slice(0, 7)} ${commit.date} ${ids.join(' ')}`;

const doneRepo = () => {
  const repo = makeRepo();
  repo.commit('prices is done', {
    'spec/features/prices.json': prices({ rules: [baseRule], cases: baseCase }),
  });
  return repo;
};

const partsRepo = () => {
  const repo = makeRepo();
  repo.commit('prices is done', {
    'spec/features/prices.json': prices({ rules: [baseRule], cases: baseCase }),
  });
  const escape = repo.commit('prices gains fee', {
    'spec/features/prices.json': prices({
      rules: [baseRule, feeRule],
      cases: { ...baseCase, ...feeCase },
    }),
  });
  return { repo, escape };
};

const partsLines = () => [
  claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
  claimLine('2026-12-22T09:10:00.000Z', 'sent back', { problems: [] }),
  claimLine('2026-12-22T09:20:00.000Z', 'let stop'),
  claimLine('2026-12-22T09:30:00.000Z', 'let stop', { checked: false }),
  openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
  openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
  openLine('2026-12-22T10:00:00.000Z', 'FAILED TEST', 'prices', 'R:total'),
  closedLine('2026-12-22T10:12:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
];

const partsText = (escape) => [
  VERIFIED,
  '2 of 3 done claims sent back',
  '1 stop not checked',
  'Refusals by gate code',
  '  2 UNCOVERED',
  '  1 FAILED TEST',
  '1 refusal fixed, median 12 min, slowest 12 min',
  '2 refusals not seen fixed yet (only a full gate run sees a fix)',
  '',
  'prices: 1 escape since it was done',
  lineOf(escape, ['R:fee']),
  '1 of 1 done features had escapes',
];

/** One claim, one refusal and its fix from 2026-12-05 on, and one of each kind before it. */
const aroundTheDay = () => [
  claimLine('2026-12-04T09:00:00.000Z', 'sent back', { problems: [] }),
  claimLine('2026-12-04T10:00:00.000Z', 'let stop', { checked: false }),
  claimLine('2026-12-04T23:59:59.999Z', 'let stop'),
  claimLine('2026-12-05T00:00:00.000Z', 'let stop'),
  openLine('2026-12-04T23:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
  openLine('2026-12-05T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
  closedLine('2026-12-06T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
  openLine('2026-12-05T00:00:00.000Z', 'UNCOVERED', 'other', 'R:quiet'),
  closedLine('2026-12-06T00:00:00.000Z', 'UNCOVERED', 'other', 'R:quiet'),
];

const bodyOf = (out) => JSON.parse(out.lines.join('\n'));

describe('attest stats reads the machine ledger', () => {
  it('[R:parts] prints the ledger part under the not verified line, then its escapes, and exits 0', () => {
    const { repo, escape } = partsRepo();
    ledger(repo.root, partsLines());
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      stderr: '',
      lines: partsText(escape),
    });

    const notCounted = partsText(escape).slice(0, 8);
    expect(seen(stats(repo.root, '--base', 'nope'))).toEqual({
      status: 1,
      stderr: '',
      lines: [...notCounted, '', 'Escapes not counted: git does not know nope'],
    });
  }, 120000);

  it('[R:parts] a ledger with an unreadable line still exits 0 and names the line last', () => {
    const { repo, escape } = partsRepo();
    ledger(repo.root, [...partsLines(), 'oops']);
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      stderr: '',
      lines: [
        ...partsText(escape).slice(0, 8),
        `1 line of ${LEDGER_FILE} could not be read: 9`,
        '',
        'prices: 1 escape since it was done',
        lineOf(escape, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 120000);

  it('[R:parts] an attest.json that is not JSON and no base print only the INVALID line', () => {
    const { repo } = partsRepo();
    ledger(repo.root, partsLines());
    write(repo.root, 'attest.json', '{');
    expect(seen(stats(repo.root))).toEqual({
      status: 1,
      stderr: '',
      lines: ['INVALID attest.json: not JSON'],
    });
  }, 120000);

  it('[R:parts] a spec folder that cannot be listed takes neither part away', () => {
    const { repo, escape } = partsRepo();
    ledger(repo.root, partsLines());
    const before = seen(stats(repo.root, '--base', 'main'));
    expect(before.lines).toContain(lineOf(escape, ['R:fee']));
    rmSync(join(repo.root, 'spec', 'features'), { recursive: true });
    write(repo.root, 'spec/features', 'a file\n');
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual(before);
  }, 120000);

  it('[R:parts] docs/commands.md under stats names the ledger part, --since and every reason for no ledger', () => {
    const commands = readFileSync(join(REPO, 'docs', 'commands.md'), 'utf8');
    const start = commands.indexOf('## stats');
    const after = commands.indexOf('\n## ', start + 1);
    const section = commands.slice(start, after === -1 ? undefined : after);
    const wanted = [
      VERIFIED,
      '`--since 2026-12-01` counts only what happened from that day at 00:00 UTC on, in both parts.',
      'A problem that was first printed before that day and fixed after it is in no number.',
      'It is a plain file that anyone on this machine can edit, so it proves nothing to another person.',
      'Each clone and each worktree has its own ledger.',
      '`stops not checked` counts the stops where the hook had no answer from the gate, or let the agent go because it had already sent it back once.',
      'They are in no other number.',
      'Problems with the same code that name no feature count as one.',
      '`NOT RUN` and `NOT SABOTAGED` say that something was not checked yet, not that attest found a mistake.',
      'this is not a git repository',
      `git tracks ${LEDGER_FILE}, run git rm --cached ${LEDGER_FILE}`,
      `git does not ignore ${LEDGER_FILE}, add ${LEDGER_DIR}/ to .gitignore`,
      `git did not say whether it ignores ${LEDGER_FILE}`,
      'ATTEST_LEDGER is off',
      'attest has not written one yet',
      `${LEDGER_FILE} could not be read`,
    ];
    expect(wanted.filter((phrase) => !holds(section, phrase))).toEqual([]);
  }, 120000);

  it('[R:claims] counts only the claims the gate checked and shows the stops apart', () => {
    const twoStops = doneRepo();
    ledger(twoStops.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'let stop'),
      claimLine('2026-12-22T09:10:00.000Z', 'let stop'),
    ]);

    const unchecked = doneRepo();
    ledger(unchecked.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { checked: false }),
      claimLine('2026-12-22T09:10:00.000Z', 'let stop', { checked: false }),
    ]);

    const opensOnly = doneRepo();
    ledger(opensOnly.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);

    const noProblems = doneRepo();
    ledger(noProblems.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
    ]);

    const escapes = ['0 of 1 done features had escapes'];
    const counted = (out) => ({
      status: out.status,
      stderr: out.stderr,
      lines: out.lines,
    });
    expect({
      twoStops: counted(stats(twoStops.root, '--base', 'main')),
      unchecked: counted(stats(unchecked.root, '--base', 'main')),
      opensOnly: counted(stats(opensOnly.root, '--base', 'main')),
      noProblems: counted(stats(noProblems.root, '--base', 'main')),
    }).toEqual({
      twoStops: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '0 of 2 done claims sent back',
          'No refusals',
          '',
          ...escapes,
        ],
      },
      unchecked: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          '2 stops not checked',
          'No refusals',
          '',
          ...escapes,
        ],
      },
      opensOnly: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  1 UNCOVERED',
          'No refusals fixed',
          '1 refusal not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      noProblems: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 1 done claims sent back',
          'No refusals',
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[R:refusals] counts each refusal once, in count order then name order, and prints no total', () => {
    const twice = doneRepo();
    ledger(twice.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:05:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);

    const reopened = doneRepo();
    ledger(reopened.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T10:10:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T11:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);

    const threeNames = doneRepo();
    ledger(threeNames.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'other', 'R:tax'),
    ]);

    const mixed = doneRepo();
    ledger(mixed.root, [
      openLine('2026-12-22T10:00:00.000Z', 'NOT RUN', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'NOT RUN', 'prices', 'R:base'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:base'),
      openLine('2026-12-22T10:00:00.000Z', 'FAILED TEST', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'FAILED TEST', 'prices', 'R:fee'),
      closedLine('2026-12-22T10:05:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);

    const claimsOnly = doneRepo();
    ledger(claimsOnly.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
    ]);

    const noFeature = doneRepo();
    ledger(noFeature.root, [
      openLine('2026-12-22T10:00:00.000Z', 'NOT RUN', null, null),
      openLine('2026-12-22T10:00:00.000Z', 'OTHER', null, null),
    ]);

    const escapes = ['0 of 1 done features had escapes'];
    const counted = (out) => ({
      status: out.status,
      stderr: out.stderr,
      lines: out.lines,
    });
    expect({
      twice: counted(stats(twice.root, '--base', 'main')),
      reopened: counted(stats(reopened.root, '--base', 'main')),
      threeNames: counted(stats(threeNames.root, '--base', 'main')),
      mixed: counted(stats(mixed.root, '--base', 'main')),
      claimsOnly: counted(stats(claimsOnly.root, '--base', 'main')),
      noFeature: counted(stats(noFeature.root, '--base', 'main')),
    }).toEqual({
      twice: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  1 UNCOVERED',
          'No refusals fixed',
          '1 refusal not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      reopened: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  2 UNCOVERED',
          '1 refusal fixed, median 10 min, slowest 10 min',
          '1 refusal not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      threeNames: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  3 UNCOVERED',
          'No refusals fixed',
          '3 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      mixed: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  3 UNCOVERED',
          '  2 FAILED TEST',
          '  2 NOT RUN',
          '1 refusal fixed, median 5 min, slowest 5 min',
          '6 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      claimsOnly: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 1 done claims sent back',
          'No refusals',
          '',
          ...escapes,
        ],
      },
      noFeature: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  1 NOT RUN',
          '  1 OTHER',
          'No refusals fixed',
          '2 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
    });

    const total = stats(mixed.root, '--base', 'main').lines.filter((line) =>
      line.split(' ').includes('7'),
    );
    expect(total).toEqual([]);
  }, 120000);

  it('[R:fix-time] says how fast each fixed refusal was, with its median and slowest', () => {
    const pair = doneRepo();
    ledger(pair.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      closedLine('2026-12-22T10:10:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T10:21:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
    ]);

    const three = doneRepo();
    ledger(three.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      openLine('2026-12-20T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:base'),
      closedLine('2026-12-22T10:00:42.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T13:05:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      closedLine('2026-12-22T14:00:00.000Z', 'UNCOVERED', 'prices', 'R:base'),
    ]);

    const backAgain = doneRepo();
    ledger(backAgain.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T10:10:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T11:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T11:04:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);

    const escapes = ['0 of 1 done features had escapes'];
    const fixes = (out) => ({
      status: out.status,
      stderr: out.stderr,
      lines: out.lines,
    });
    expect({
      pair: fixes(stats(pair.root, '--base', 'main')),
      three: fixes(stats(three.root, '--base', 'main')),
      backAgain: fixes(stats(backAgain.root, '--base', 'main')),
    }).toEqual({
      pair: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  2 UNCOVERED',
          '2 refusals fixed, median 15 min, slowest 21 min',
          '',
          ...escapes,
        ],
      },
      three: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  3 UNCOVERED',
          '3 refusals fixed, median 3 h 5 min, slowest 2 d 4 h',
          '',
          ...escapes,
        ],
      },
      backAgain: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  2 UNCOVERED',
          '2 refusals fixed, median 7 min, slowest 10 min',
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[R:fix-time] reads each length in its own unit and counts from the first open line', () => {
    const fixedAfter = (opened, closed) => {
      const repo = doneRepo();
      ledger(repo.root, [
        openLine(opened, 'UNCOVERED', 'prices', 'R:tax'),
        closedLine(closed, 'UNCOVERED', 'prices', 'R:tax'),
      ]);
      return stats(repo.root, '--base', 'main').lines[4];
    };
    const secondGate = doneRepo();
    ledger(secondGate.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:30:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T11:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);
    expect({
      short: fixedAfter('2026-12-22T10:00:00.000Z', '2026-12-22T10:00:42.900Z'),
      minute: fixedAfter(
        '2026-12-22T10:00:00.000Z',
        '2026-12-22T10:01:00.000Z',
      ),
      hours: fixedAfter('2026-12-22T10:00:00.000Z', '2026-12-22T13:00:00.000Z'),
      days: fixedAfter('2026-12-20T10:00:00.000Z', '2026-12-21T10:00:00.000Z'),
      backwards: fixedAfter(
        '2026-12-22T10:00:00.000Z',
        '2026-12-22T09:00:00.000Z',
      ),
      secondGate: stats(secondGate.root, '--base', 'main').lines[4],
    }).toEqual({
      short: '1 refusal fixed, median 42 s, slowest 42 s',
      minute: '1 refusal fixed, median 1 min, slowest 1 min',
      hours: '1 refusal fixed, median 3 h, slowest 3 h',
      days: '1 refusal fixed, median 1 d, slowest 1 d',
      backwards: '1 refusal fixed, median 0 s, slowest 0 s',
      secondGate: '1 refusal fixed, median 1 h, slowest 1 h',
    });
  }, 120000);

  it('[R:fix-time] a refusal with no closed line is shown as not seen fixed yet', () => {
    const openOnly = doneRepo();
    ledger(openOnly.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
    ]);

    const strayCloses = doneRepo();
    ledger(strayCloses.root, [
      closedLine('2026-12-22T10:05:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T10:05:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      closedLine('2026-12-22T10:05:00.000Z', 'UNCOVERED', 'other', 'R:tax'),
    ]);

    const escapes = ['0 of 1 done features had escapes'];
    const fixes = (out) => ({
      status: out.status,
      stderr: out.stderr,
      lines: out.lines,
    });
    expect({
      openOnly: fixes(stats(openOnly.root, '--base', 'main')),
      strayCloses: fixes(stats(strayCloses.root, '--base', 'main')),
    }).toEqual({
      openOnly: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  2 UNCOVERED',
          'No refusals fixed',
          '2 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      strayCloses: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  1 UNCOVERED',
          'No refusals fixed',
          '1 refusal not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[R:since] counts only the claims, refusals and fixes from the start of that day in UTC', () => {
    const repo = doneRepo();
    ledger(repo.root, aroundTheDay());
    const expected = {
      status: 0,
      stderr: '',
      lines: [
        'Reported from this machine since 2026-12-05 UTC, not verified',
        '0 of 1 done claims sent back',
        'Refusals by gate code',
        '  1 UNCOVERED',
        '1 refusal fixed, median 1 d, slowest 1 d',
        '',
        '0 of 1 done features had escapes since 2026-12-05',
      ],
    };
    expect({
      utc: seen(stats(repo.root, '--base', 'main', '--since', '2026-12-05')),
      tokyo: seen(
        statsWithEnv(
          { TZ: 'Asia/Tokyo' },
          repo.root,
          '--base',
          'main',
          '--since',
          '2026-12-05',
        ),
      ),
      newYork: seen(
        statsWithEnv(
          { TZ: 'America/New_York' },
          repo.root,
          '--base',
          'main',
          '--since',
          '2026-12-05',
        ),
      ),
    }).toEqual({ utc: expected, tokyo: expected, newYork: expected });
  }, 120000);

  it('[R:since] lists only the escapes since that day and still prints the closes and unreadable lines', () => {
    const repo = makeRepo();
    repo.commitAt('2026-12-01T12:00:00Z', 'prices and taxes are done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
      'spec/features/taxes.json': other({
        feature: 'taxes',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const taxesWithTax = other({
      feature: 'taxes',
      rules: [baseRule, taxRule],
      cases: { ...baseCase, ...taxCase },
    });
    repo.commitAt('2026-12-02T12:00:00Z', 'taxes gains tax', {
      'spec/features/taxes.json': taxesWithTax,
    });
    repo.commitAt('2026-12-03T12:00:00Z', 'prices gains fee, taxes breaks', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
      'spec/features/taxes.json': '{',
    });
    const later = repo.commitAt('2026-12-05T12:00:00Z', 'prices gains tax', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule, taxRule],
        cases: { ...baseCase, ...feeCase, ...taxCase },
      }),
      'spec/features/taxes.json': taxesWithTax,
    });
    write(
      repo.root,
      'spec/features/prices.json',
      prices({
        rules: [baseRule, feeRule, taxRule, vatRule],
        cases: {
          ...baseCase,
          ...feeCase,
          ...taxCase,
          'R:vat': { sees: 'the total adds vat' },
        },
      }),
    );
    ledgerText(repo.root, 'oops\n');
    write(repo.root, '.gitignore', `${LEDGER_DIR}\n`);
    expect(
      seen(stats(repo.root, '--base', 'main', '--since', '2026-12-05')),
    ).toEqual({
      status: 0,
      stderr: '',
      lines: [
        'Reported from this machine since 2026-12-05 UTC, not verified',
        'No done claims',
        'No refusals',
        `1 line of ${LEDGER_FILE} could not be read: 1`,
        '',
        'This change closes an escape in prices: R:vat',
        'prices: 1 escape since 2026-12-05',
        lineOf(later, ['R:tax']),
        '1 version of taxes.json could not be read',
        '1 of 2 done features had escapes since 2026-12-05',
      ],
    });
  }, 120000);

  it('[R:since] refuses a value that is not a day of the calendar', () => {
    const repo = doneRepo();
    const refused = (day, ...flags) =>
      seen(stats(repo.root, ...flags, '--since', day));
    const expected = {
      status: 1,
      stderr: '',
      lines: ['MISSING VALUE --since needs a day: YYYY-MM-DD', USAGE],
    };
    expect({
      month: refused('2026-13-01'),
      day: refused('2026-02-30'),
      word: refused('yesterday'),
      time: refused('2026-12-05T10:00'),
      number: refused('5'),
      json: refused('2026-13-01', '--json'),
    }).toEqual({
      month: expected,
      day: expected,
      word: expected,
      time: expected,
      number: expected,
      json: expected,
    });
  }, 120000);

  it('[R:no-ledger] says the ledger is not written yet, or that the ledger is off', () => {
    const empty = doneRepo();
    write(empty.root, '.gitignore', `${LEDGER_DIR}\n`);
    const before = readdirSync(empty.root).sort();
    const notWritten = seen(stats(empty.root, '--base', 'main'));
    expect(readdirSync(empty.root).sort()).toEqual(before);
    const off = seen(
      statsWithEnv({ ATTEST_LEDGER: 'off' }, empty.root, '--base', 'main'),
    );

    const withLedger = doneRepo();
    ledger(withLedger.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
    ]);
    const stillRead = seen(
      statsWithEnv({ ATTEST_LEDGER: 'off' }, withLedger.root, '--base', 'main'),
    );

    const escapes = ['0 of 1 done features had escapes'];
    expect({ notWritten, off, stillRead }).toEqual({
      notWritten: {
        status: 0,
        stderr: '',
        lines: ['No ledger: attest has not written one yet', '', ...escapes],
      },
      off: {
        status: 0,
        stderr: '',
        lines: ['No ledger: ATTEST_LEDGER is off', '', ...escapes],
      },
      stillRead: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 1 done claims sent back',
          'No refusals',
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[R:no-ledger] refuses a ledger git does not ignore or tracks', () => {
    const unignored = doneRepo();
    ledgerText(
      unignored.root,
      `${JSON.stringify(openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED'))}\n`,
    );
    const notIgnored = seen(stats(unignored.root, '--base', 'main'));

    const notIgnoredAndOff = seen(
      statsWithEnv({ ATTEST_LEDGER: 'off' }, doneRepo().root, '--base', 'main'),
    );

    const tracked = doneRepo();
    ledger(tracked.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
    ]);
    tracked.git('add', '-f', LEDGER_FILE);
    tracked.git('commit', '-q', '-m', 'the ledger is committed');
    const committed = seen(stats(tracked.root, '--base', 'main'));

    const escapes = ['0 of 1 done features had escapes'];
    const doesNotIgnore = {
      status: 0,
      stderr: '',
      lines: [
        `No ledger: git does not ignore ${LEDGER_FILE}, add ${LEDGER_DIR}/ to .gitignore`,
        '',
        ...escapes,
      ],
    };
    expect({ notIgnored, notIgnoredAndOff, committed }).toEqual({
      notIgnored: doesNotIgnore,
      notIgnoredAndOff: doesNotIgnore,
      committed: {
        status: 0,
        stderr: '',
        lines: [
          `No ledger: git tracks ${LEDGER_FILE}, run git rm --cached ${LEDGER_FILE}`,
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[R:no-ledger] a folder or a file it may not read, and git that does not answer', () => {
    const folder = doneRepo();
    write(folder.root, '.gitignore', `${LEDGER_DIR}\n`);
    mkdirSync(join(folder.root, LEDGER_DIR, LEDGER_NAME), { recursive: true });
    const notAFile = seen(stats(folder.root, '--base', 'main'));

    const inTheWay = doneRepo();
    write(inTheWay.root, '.gitignore', `${LEDGER_DIR}*\n`);
    writeFileSync(join(inTheWay.root, LEDGER_DIR), '');
    const notAFolder = seen(stats(inTheWay.root, '--base', 'main'));

    const hidden = doneRepo();
    write(hidden.root, '.gitignore', `${LEDGER_DIR}\n`);
    const hiddenFile = ledgerText(hidden.root, '');
    chmodSync(hiddenFile, 0o000);
    const unreadable =
      process.getuid() === 0
        ? undefined
        : seen(stats(hidden.root, '--base', 'main'));
    chmodSync(hiddenFile, 0o644);

    const silent = doneRepo();
    write(silent.root, '.gitignore', `${LEDGER_DIR}\n`);
    const silentGit = seen(
      statsWithEnv(
        gitThatAnswers('check-ignore) sleep 5; exit 1;;'),
        silent.root,
        '--base',
        'main',
      ),
    );
    const halfSilentGit = seen(
      statsWithEnv(
        gitThatAnswers('check-ignore) exit 1;; ls-files) exit 128;;'),
        silent.root,
        '--base',
        'main',
      ),
    );

    const escapes = ['0 of 1 done features had escapes'];
    const didNotSay = {
      status: 0,
      stderr: '',
      lines: [
        `No ledger: git did not say whether it ignores ${LEDGER_FILE}`,
        '',
        ...escapes,
      ],
    };
    expect({
      notAFile,
      notAFolder,
      unreadable,
      silentGit,
      halfSilentGit,
    }).toEqual({
      notAFile: {
        status: 0,
        stderr: '',
        lines: [
          `No ledger: ${LEDGER_FILE} could not be read (not a regular file)`,
          '',
          ...escapes,
        ],
      },
      notAFolder: {
        status: 0,
        stderr: '',
        lines: [
          `No ledger: ${LEDGER_FILE} could not be read (ENOTDIR)`,
          '',
          ...escapes,
        ],
      },
      unreadable:
        unreadable === undefined
          ? undefined
          : {
              status: 0,
              stderr: '',
              lines: [
                `No ledger: ${LEDGER_FILE} could not be read (EACCES)`,
                '',
                ...escapes,
              ],
            },
      silentGit: didNotSay,
      halfSilentGit: didNotSay,
    });
  }, 120000);

  it('[R:no-ledger] in a folder that is not a git repository it says so in both parts', () => {
    const plain = tempFolder('attest-stats-plain-');
    expect(seen(stats(plain, '--base', 'main'))).toEqual({
      status: 1,
      stderr: '',
      lines: [
        'No ledger: this is not a git repository',
        '',
        'Escapes not counted: this is not a git repository',
      ],
    });
    expect(readdirSync(plain)).toEqual([]);

    const translated = statsWithEnv(
      gitThatAnswers(
        `check-ignore) [ "$LC_ALL" = C ] || { echo "fatal: Kein Git-Repository" >&2; exit 128; };;`,
      ),
      plain,
      '--base',
      'main',
    );
    expect(translated.lines[0]).toBe('No ledger: this is not a git repository');
  }, 120000);

  it('[R:unreadable] names each line it cannot use by its number and counts the others', () => {
    const repo = doneRepo();
    ledgerText(
      repo.root,
      [
        JSON.stringify(claimLine('2026-12-22T09:00:00.000Z', 'let stop')),
        'oops',
        '  ',
        '',
        '[]',
      ].join('\n') + '\n',
    );
    write(repo.root, '.gitignore', `${LEDGER_DIR}\n`);
    const two = seen(stats(repo.root, '--base', 'main'));

    const single = doneRepo();
    ledgerText(
      single.root,
      `${JSON.stringify(claimLine('2026-12-22T09:00:00.000Z', 'let stop'))}\noops\n`,
    );
    write(single.root, '.gitignore', `${LEDGER_DIR}\n`);
    const one = seen(stats(single.root, '--base', 'main'));

    const escapes = ['0 of 1 done features had escapes'];
    expect({ two, one }).toEqual({
      two: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '0 of 1 done claims sent back',
          'No refusals',
          `2 lines of ${LEDGER_FILE} could not be read: 2, 5`,
          '',
          ...escapes,
        ],
      },
      one: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '0 of 1 done claims sent back',
          'No refusals',
          `1 line of ${LEDGER_FILE} could not be read: 2`,
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[R:unreadable] rejects every kind of line it cannot use, without printing it', () => {
    const at = '2026-12-22T10:00:00.000Z';
    const bad = {
      noAt: '{"attest":"0.6.0","kind":"claim","outcome":"sent back"}',
      badAt:
        '{"at":"yesterday","attest":"0.6.0","kind":"claim","outcome":"sent back"}',
      shortTime:
        '{"at":"2026-12-22T10:00:00Z","attest":"0.6.0","kind":"claim","outcome":"sent back"}',
      onlyDay:
        '{"at":"2026-12-22","attest":"0.6.0","kind":"claim","outcome":"sent back"}',
      yearBeforeZero:
        '{"at":"-000001-12-22T10:00:00.000Z","attest":"0.6.0","kind":"claim","outcome":"sent back"}',
      yearOfSixDigits:
        '{"at":"+012026-12-22T10:00:00.000Z","attest":"0.6.0","kind":"claim","outcome":"sent back"}',
      noOutcome: `{"at":"${at}","attest":"0.6.0","kind":"claim"}`,
      badOutcome: `{"at":"${at}","attest":"0.6.0","kind":"claim","outcome":"maybe"}`,
      otherKind: `{"at":"${at}","attest":"0.6.0","kind":"note","code":"UNCOVERED","feature":"prices","id":"R:tax"}`,
      badCode: `{"at":"${at}","attest":"0.6.0","kind":"open","code":"UNCOVERED prices R:tax the price is wrong","feature":"prices","id":"R:tax"}`,
      badFeature: `{"at":"${at}","attest":"0.6.0","kind":"open","code":"UNCOVERED","feature":"../secret","id":"R:tax"}`,
      badId: `{"at":"${at}","attest":"0.6.0","kind":"open","code":"UNCOVERED","feature":"prices","id":"a b"}`,
    };
    const valid = JSON.stringify(
      claimLine('2026-12-22T09:00:00.000Z', 'sent back'),
    );
    const refused = [
      VERIFIED,
      '1 of 1 done claims sent back',
      'No refusals',
      `1 line of ${LEDGER_FILE} could not be read: 2`,
      '',
      '0 of 1 done features had escapes',
    ];
    const reported = Object.fromEntries(
      Object.entries(bad).map(([name, line]) => {
        const repo = doneRepo();
        ledgerText(repo.root, `${valid}\n${line}\n`);
        write(repo.root, '.gitignore', `${LEDGER_DIR}\n`);
        return [name, stats(repo.root, '--base', 'main').lines];
      }),
    );
    expect(reported).toEqual({
      noAt: refused,
      badAt: refused,
      shortTime: refused,
      onlyDay: refused,
      yearBeforeZero: refused,
      yearOfSixDigits: refused,
      noOutcome: refused,
      badOutcome: refused,
      otherKind: refused,
      badCode: refused,
      badFeature: refused,
      badId: refused,
    });

    const asJson = doneRepo();
    ledgerText(asJson.root, `${valid}\n${bad.badCode}\n`);
    write(asJson.root, '.gitignore', `${LEDGER_DIR}\n`);
    expect(
      bodyOf(stats(asJson.root, '--base', 'main', '--json')).ledger,
    ).toEqual({
      counted: true,
      claims: { made: 1, sentBack: 1, notChecked: 0 },
      refusals: [],
      fixes: {
        fixed: 0,
        notSeenFixed: 0,
        medianSeconds: null,
        slowestSeconds: null,
      },
      unreadable: [2],
    });
  }, 120000);

  it('[R:unreadable] a cut-off last line is skipped and a whole one counts', () => {
    const claim = JSON.stringify(
      claimLine('2026-12-22T09:00:00.000Z', 'sent back'),
    );
    const cutOff =
      '{"at":"2026-12-22T10:00:00.000Z","attest":"0.6.0","kind":"claim","outcome":"sent ba';
    const escapes = ['0 of 1 done features had escapes'];

    const cut = doneRepo();
    ledgerText(cut.root, `${claim}\n${cutOff}`);
    write(cut.root, '.gitignore', `${LEDGER_DIR}\n`);
    const withoutNewline = seen(stats(cut.root, '--base', 'main'));

    const named = doneRepo();
    ledgerText(named.root, `${claim}\n${cutOff}\n`);
    write(named.root, '.gitignore', `${LEDGER_DIR}\n`);
    const withNewline = seen(stats(named.root, '--base', 'main'));

    const whole = doneRepo();
    ledgerText(whole.root, claim);
    write(whole.root, '.gitignore', `${LEDGER_DIR}\n`);
    const noTrailing = seen(stats(whole.root, '--base', 'main'));

    const empty = doneRepo();
    ledger(empty.root, []);
    const nothing = seen(stats(empty.root, '--base', 'main'));

    expect({ withoutNewline, withNewline, noTrailing, nothing }).toEqual({
      withoutNewline: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 1 done claims sent back',
          'No refusals',
          '',
          ...escapes,
        ],
      },
      withNewline: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 1 done claims sent back',
          'No refusals',
          `1 line of ${LEDGER_FILE} could not be read: 2`,
          '',
          ...escapes,
        ],
      },
      noTrailing: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 1 done claims sent back',
          'No refusals',
          '',
          ...escapes,
        ],
      },
      nothing: {
        status: 0,
        stderr: '',
        lines: [VERIFIED, 'No done claims', 'No refusals', '', ...escapes],
      },
    });
  }, 120000);

  it('[R:json] prints one object with the ledger part, the escapes and the day', () => {
    const { repo, escape } = partsRepo();
    ledger(repo.root, partsLines());
    const parts = seen(stats(repo.root, '--base', 'main', '--json'));
    const escapes = {
      counted: true,
      base: 'main',
      done: 1,
      features: [
        {
          feature: 'prices',
          escapes: [
            { commit: escape.sha, date: escape.date, cases: ['R:fee'] },
          ],
        },
      ],
      closes: [],
      unreadable: [],
    };
    expect({
      status: parts.status,
      stderr: parts.stderr,
      body: bodyOf(parts),
    }).toEqual({
      status: 0,
      stderr: '',
      body: {
        schema: 1,
        since: null,
        ledger: {
          counted: true,
          claims: { made: 3, sentBack: 2, notChecked: 1 },
          refusals: [
            { code: 'UNCOVERED', count: 2 },
            { code: 'FAILED TEST', count: 1 },
          ],
          fixes: {
            fixed: 1,
            notSeenFixed: 2,
            medianSeconds: 720,
            slowestSeconds: 720,
          },
          unreadable: [],
        },
        escapes,
      },
    });

    const openOnly = doneRepo();
    ledger(openOnly.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
    ]);
    const openBody = bodyOf(stats(openOnly.root, '--base', 'main', '--json'));

    const pair = doneRepo();
    ledger(pair.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
      closedLine('2026-12-22T10:10:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T10:21:00.000Z', 'UNCOVERED', 'prices', 'R:fee'),
    ]);
    const pairBody = bodyOf(stats(pair.root, '--base', 'main', '--json'));

    const short = doneRepo();
    ledger(short.root, [
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
      closedLine('2026-12-22T10:00:42.900Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);
    const shortBody = bodyOf(stats(short.root, '--base', 'main', '--json'));

    const { repo: since } = partsRepo();
    ledger(since.root, aroundTheDay());
    const sinceOut = seen(
      stats(since.root, '--base', 'main', '--since', '2026-12-05', '--json'),
    );

    const noLedger = doneRepo();
    write(noLedger.root, '.gitignore', `${LEDGER_DIR}\n`);
    const absentOut = seen(stats(noLedger.root, '--base', 'main', '--json'));

    expect({
      openFixes: openBody.ledger.fixes,
      pairFixes: pairBody.ledger.fixes,
      shortFixes: shortBody.ledger.fixes,
      since: {
        status: sinceOut.status,
        stderr: sinceOut.stderr,
        body: bodyOf(sinceOut),
      },
      absent: {
        status: absentOut.status,
        stderr: absentOut.stderr,
        ledger: bodyOf(absentOut).ledger,
      },
    }).toEqual({
      openFixes: {
        fixed: 0,
        notSeenFixed: 2,
        medianSeconds: null,
        slowestSeconds: null,
      },
      pairFixes: {
        fixed: 2,
        notSeenFixed: 0,
        medianSeconds: 930,
        slowestSeconds: 1260,
      },
      shortFixes: {
        fixed: 1,
        notSeenFixed: 0,
        medianSeconds: 42,
        slowestSeconds: 42,
      },
      since: {
        status: 0,
        stderr: '',
        body: {
          schema: 1,
          since: '2026-12-05',
          ledger: {
            counted: true,
            claims: { made: 1, sentBack: 0, notChecked: 0 },
            refusals: [{ code: 'UNCOVERED', count: 1 }],
            fixes: {
              fixed: 1,
              notSeenFixed: 0,
              medianSeconds: 86400,
              slowestSeconds: 86400,
            },
            unreadable: [],
          },
          escapes: { ...escapes, features: [] },
        },
      },
      absent: {
        status: 0,
        stderr: '',
        ledger: { counted: false, reason: 'attest has not written one yet' },
      },
    });

    const broken = doneRepo();
    ledger(broken.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
    ]);
    write(broken.root, 'attest.json', '{');
    const brokenOut = seen(stats(broken.root, '--json'));
    expect({
      status: brokenOut.status,
      stderr: brokenOut.stderr,
      body: bodyOf(brokenOut),
    }).toEqual({
      status: 1,
      stderr: '',
      body: {
        schema: 1,
        since: null,
        ledger: { counted: false, reason: 'INVALID attest.json: not JSON' },
        escapes: {
          counted: false,
          base: null,
          reason: 'INVALID attest.json: not JSON',
        },
      },
    });
  }, 120000);

  it('[R:json] a folder git cannot place holds neither part, with the same reason', () => {
    const bare = tempFolder('attest-stats-bare-');
    git(bare, 'init', '--bare', '-q', '.');
    const statsHere = (...flags) =>
      spawnSync('node', [CLI, 'stats', '--base', 'main', ...flags], {
        cwd: bare,
        encoding: 'utf8',
      });
    const out = statsHere('--json');
    const reason =
      'NO PROJECT: git could not name the top folder (fatal: this operation must be run in a work tree); fix that or pass --root <folder>';
    expect({
      status: out.status,
      stderr: out.stderr,
      body: JSON.parse(out.stdout),
    }).toEqual({
      status: 1,
      stderr: '',
      body: {
        schema: 1,
        since: null,
        ledger: { counted: false, reason },
        escapes: { counted: false, base: 'main', reason },
      },
    });
    const asText = statsHere();
    expect({ status: asText.status, stdout: asText.stdout }).toEqual({
      status: 1,
      stdout: `${reason}\n`,
    });
  }, 120000);

  it('[X:stale-proof] runs twice with the same text and the same ledger, and counts a new refusal', () => {
    const repo = gateRepo();
    dirs.push(repo.dir);
    write(repo.dir, '.gitignore', `${LEDGER_DIR}\n`);
    repo.writeSpec({
      feature: 'prices',
      tier: 'T2',
      status: 'done',
      rules: [taxRule],
      cases: {},
    });
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '-m', 'base');

    // Each spec owes its one rule and the 7 questions attest asks of every spec.
    repo.run('gate');
    const first = seen(stats(repo.dir, '--base', 'main'));
    const bytes = readFileSync(ledgerFile(repo.dir), 'utf8');
    const second = seen(stats(repo.dir, '--base', 'main'));
    const same = readFileSync(ledgerFile(repo.dir), 'utf8');

    repo.writeSpec(
      {
        feature: 'other',
        tier: 'T2',
        status: 'building',
        rules: [{ id: 'quiet', ears: 'THE app SHALL stay quiet' }],
        cases: {},
      },
      'other.json',
    );
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '-m', 'other starts');
    repo.run('gate');
    const later = seen(stats(repo.dir, '--base', 'main'));

    const escapes = ['0 of 1 done features had escapes'];
    expect({ first, second, same, later }).toEqual({
      first: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  8 UNCOVERED',
          'No refusals fixed',
          '8 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      second: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  8 UNCOVERED',
          'No refusals fixed',
          '8 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
      same: bytes,
      later: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          'No done claims',
          'Refusals by gate code',
          '  16 UNCOVERED',
          'No refusals fixed',
          '16 refusals not seen fixed yet (only a full gate run sees a fix)',
          '',
          ...escapes,
        ],
      },
    });
  }, 120000);

  it('[X:hostile-input] reads a ledger of 100000 lines within 10 seconds', () => {
    const repo = doneRepo();
    const line = JSON.stringify(
      claimLine('2026-12-22T10:00:00.000Z', 'let stop'),
    );
    ledgerText(repo.root, `${Array(100000).fill(line).join('\n')}\n`);
    write(repo.root, '.gitignore', `${LEDGER_DIR}\n`);
    const started = Date.now();
    const out = seen(stats(repo.root, '--base', 'main'));
    const elapsed = Date.now() - started;
    expect({
      status: out.status,
      stderr: out.stderr,
      lines: out.lines,
      underTenSeconds: elapsed < 10000,
    }).toEqual({
      status: 0,
      stderr: '',
      lines: [
        VERIFIED,
        '0 of 100000 done claims sent back',
        'No refusals',
        '',
        '0 of 1 done features had escapes',
      ],
      underTenSeconds: true,
    });
  }, 120000);

  it('[X:hostile-input] does not crash on hostile codes, control characters, deep nesting or Windows line ends', () => {
    const at = '2026-12-22T10:00:00.000Z';
    const hostile = doneRepo();
    ledgerText(
      hostile.root,
      [
        JSON.stringify(claimLine(at, 'let stop')),
        JSON.stringify({
          at,
          attest: ATTEST,
          kind: 'open',
          code: '__proto__',
          feature: 'prices',
          id: null,
        }),
        JSON.stringify({
          at,
          attest: ATTEST,
          kind: 'open',
          code: 'constructor',
          feature: 'prices',
          id: null,
        }),
        JSON.stringify({
          at,
          attest: ATTEST,
          kind: 'open',
          code: 'UNCOVERED',
          feature: 'pr\u001b[31mices',
          id: null,
        }),
        `${'['.repeat(10000)}${']'.repeat(10000)}`,
      ].join('\n') + '\n',
    );
    write(hostile.root, '.gitignore', `${LEDGER_DIR}\n`);
    const nested = seen(stats(hostile.root, '--base', 'main'));

    const windows = doneRepo();
    const sent = JSON.stringify(claimLine(at, 'sent back', { problems: [] }));
    const stayed = JSON.stringify(claimLine(at, 'let stop'));
    ledgerText(windows.root, `${sent}\r\n${stayed}\r\n`);
    write(windows.root, '.gitignore', `${LEDGER_DIR}\n`);
    const crlf = seen(stats(windows.root, '--base', 'main'));

    expect({ nested, crlf }).toEqual({
      nested: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '0 of 1 done claims sent back',
          'No refusals',
          `4 lines of ${LEDGER_FILE} could not be read: 2, 3, 4, 5`,
          '',
          '0 of 1 done features had escapes',
        ],
      },
      crlf: {
        status: 0,
        stderr: '',
        lines: [
          VERIFIED,
          '1 of 2 done claims sent back',
          'No refusals',
          '',
          '0 of 1 done features had escapes',
        ],
      },
    });
  }, 120000);

  it('[X:partial-run] a gate that could not judge everything adds refusals and closes nothing', () => {
    const repo = gateRepo();
    dirs.push(repo.dir);
    write(repo.dir, '.gitignore', `${LEDGER_DIR}\n`);
    const pricesSpec = (cases) => ({
      feature: 'prices',
      tier: 'T2',
      status: 'done',
      rules: [taxRule],
      cases,
    });
    repo.writeSpec(pricesSpec({}));
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '-m', 'base');

    repo.run('gate');
    repo.put(
      'home.test.ts',
      "test('tax', () => {\n  expect(1).toBe(1);\n});\n",
      [{ title: 'tax' }],
    );
    repo.writeSpec(
      pricesSpec({
        'R:tax': { sees: 'the person sees tax', tests: ['home.test.ts > tax'] },
      }),
    );
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-q', '-m', 'tax is covered');
    write(repo.dir, 'spec/features/broken.json', '{');

    repo.run('gate');
    rmSync(join(repo.dir, 'spec', 'features', 'broken.json'));

    expect(seen(stats(repo.dir, '--base', 'main'))).toEqual({
      status: 0,
      stderr: '',
      lines: [
        VERIFIED,
        'No done claims',
        'Refusals by gate code',
        '  8 UNCOVERED',
        '  1 INVALID',
        'No refusals fixed',
        '9 refusals not seen fixed yet (only a full gate run sees a fix)',
        '',
        '0 of 1 done features had escapes',
      ],
    });
  }, 120000);

  it('[X:faked-proof] every number stands under not verified, and no ledger line changes the escapes or the exit code', () => {
    const { repo, escape } = partsRepo();
    const other_ = makeRepo();
    other_.commit('other is done', {
      'spec/features/other.json': other({ rules: [vatRule], cases: {} }),
    });
    write(repo.root, '.gitignore', `${LEDGER_DIR}\n`);

    const without = seen(stats(repo.root, '--base', 'main'));
    const typed = [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ];
    ledger(repo.root, typed);
    const honest = seen(stats(repo.root, '--base', 'main'));
    const withGitDir = seen(
      statsWithEnv(
        { GIT_DIR: join(other_.root, '.git'), GIT_WORK_TREE: other_.root },
        repo.root,
        '--base',
        'main',
      ),
    );

    const escapes = [
      'prices: 1 escape since it was done',
      lineOf(escape, ['R:fee']),
      '1 of 1 done features had escapes',
    ];
    const ledgerPart = [
      VERIFIED,
      '1 of 1 done claims sent back',
      'Refusals by gate code',
      '  1 UNCOVERED',
      'No refusals fixed',
      '1 refusal not seen fixed yet (only a full gate run sees a fix)',
      '',
    ];
    expect({ without, honest, withGitDir }).toEqual({
      without: {
        status: 0,
        stderr: '',
        lines: ['No ledger: attest has not written one yet', '', ...escapes],
      },
      honest: { status: 0, stderr: '', lines: [...ledgerPart, ...escapes] },
      withGitDir: { status: 0, stderr: '', lines: [...ledgerPart, ...escapes] },
    });
  }, 120000);

  it('[X:elsewhere] prints the same from the top, another folder and inside, and reads only the ledger of its root', () => {
    const { repo, escape } = partsRepo();
    ledger(repo.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'prices', 'R:tax'),
    ]);
    const away = tempFolder('attest-stats-away-');
    mkdirSync(join(repo.root, 'sub'), { recursive: true });
    const expected = {
      status: 0,
      stderr: '',
      lines: [
        VERIFIED,
        '1 of 1 done claims sent back',
        'Refusals by gate code',
        '  1 UNCOVERED',
        'No refusals fixed',
        '1 refusal not seen fixed yet (only a full gate run sees a fix)',
        '',
        'prices: 1 escape since it was done',
        lineOf(escape, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    };
    expect({
      top: seen(statsFrom(repo.root, repo.root, '--base', 'main')),
      outside: seen(statsFrom(away, repo.root, '--base', 'main')),
      inside: seen(
        statsFrom(join(repo.root, 'sub'), repo.root, '--base', 'main'),
      ),
    }).toEqual({ top: expected, outside: expected, inside: expected });

    const bigger = makeRepo();
    bigger.commit('the app spec is done', {
      'app/spec/features/inner.json': spec({
        feature: 'inner',
        rules: [baseRule],
        cases: baseCase,
      }),
      'sub/keep.txt': 'kept\n',
    });
    ledger(bigger.root, [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
      claimLine('2026-12-22T09:10:00.000Z', 'sent back', { problems: [] }),
      claimLine('2026-12-22T09:20:00.000Z', 'sent back', { problems: [] }),
    ]);
    ledger(join(bigger.root, 'app'), [
      claimLine('2026-12-22T09:00:00.000Z', 'sent back', { problems: [] }),
      openLine('2026-12-22T10:00:00.000Z', 'UNCOVERED', 'inner', 'R:base'),
    ]);
    expect(seen(stats(join(bigger.root, 'app'), '--base', 'main'))).toEqual({
      status: 0,
      stderr: '',
      lines: [
        VERIFIED,
        '1 of 1 done claims sent back',
        'Refusals by gate code',
        '  1 UNCOVERED',
        'No refusals fixed',
        '1 refusal not seen fixed yet (only a full gate run sees a fix)',
        '',
        '0 of 1 done features had escapes',
      ],
    });
  }, 120000);
});
