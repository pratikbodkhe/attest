const { spawnSync } = require('child_process');
const { mkdirSync, mkdtempSync, rmSync, symlinkSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const {
  CLI,
  USAGE,
  git,
  gitRepo,
  gitWith,
  runCli,
  write,
} = require('./support/repo');

const NO_HISTORY =
  'this clone has no full history; fetch it with git fetch --unshallow';
const NO_ESCAPES = { status: 0, lines: ['0 of 1 done features had escapes'] };
const AS_IS = [
  'INVALID',
  'NO PROJECT',
  'NO FOLDER',
  'MISSING VALUE',
  'UNKNOWN OPTION',
  '{',
];

const withoutLedger = (body) => {
  const kept = { ...body };
  delete kept.ledger;
  return kept;
};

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
    timeout: 60000,
    env: { ...process.env, ...env },
  });
  const printed = out.stdout.replace(/\n$/, '').split('\n');
  let lines;
  if (printed[0].startsWith('No ledger: ') && printed[1] === '') {
    lines = printed.slice(2);
  } else if (AS_IS.some((start) => printed[0].startsWith(start))) {
    lines = printed;
  } else {
    throw new Error(`stats printed no "No ledger:" line:\n${out.stdout}`);
  }
  const errors = out.stderr.replace(/\n$/, '').split('\n').filter(Boolean);
  return {
    status: out.status,
    lines: [...lines, ...errors],
    stderr: out.stderr,
  };
};

const stats = (root, ...flags) => runStats({ cwd: root, root, flags });
const statsFrom = (cwd, root, ...flags) => runStats({ cwd, root, flags });
const statsWithEnv = (env, root, ...flags) =>
  runStats({ cwd: root, root, env, flags });

const seen = ({ status, lines }) => ({ status, lines });

const makeRepo = () => {
  const root = gitRepo('attest-stats-');
  dirs.push(root);
  let day = 0;
  const stamp = () => {
    day += 1;
    return `2026-12-${String(day).padStart(2, '0')}T12:00:00Z`;
  };
  const dated = (sha) => ({
    sha,
    date: gitWith(
      { TZ: 'UTC' },
      root,
      'show',
      '-s',
      '--format=%cd',
      '--date=format-local:%Y-%m-%d',
      sha,
    ),
  });
  const commit = (message, files = {}) => {
    for (const [file, body] of Object.entries(files))
      if (body === null) git(root, 'rm', '-q', file);
      else write(root, file, body);
    git(root, 'add', '-A');
    const at = stamp();
    gitWith(
      { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      root,
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
    );
    return dated(git(root, 'rev-parse', 'HEAD'));
  };
  const merge = (branch, message) => {
    const at = stamp();
    gitWith(
      { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      root,
      'merge',
      '-q',
      '--no-ff',
      '-m',
      message,
      branch,
    );
    return dated(git(root, 'rev-parse', 'HEAD'));
  };
  return { root, commit, merge, git: (...args) => git(root, ...args) };
};

const lineOf = (commit, ids) =>
  `  ${commit.sha.slice(0, 7)} ${commit.date} ${ids.join(' ')}`;

const spec = (parts) =>
  JSON.stringify(
    {
      tier: 'T2',
      status: 'done',
      rules: [],
      facts: [],
      writes: [],
      dependencies: [],
      cases: {},
      ...parts,
    },
    null,
    2,
  );

const prices = (parts = {}) => spec({ feature: 'prices', ...parts });

const baseRule = { id: 'base', ears: 'THE app SHALL total the price' };
const taxRule = { id: 'tax', ears: 'THE app SHALL add tax' };
const feeRule = { id: 'fee', ears: 'THE app SHALL add fee' };
const totalRule = { id: 'total', ears: 'THE app SHALL total the fee' };
const vatRule = { id: 'vat', ears: 'THE app SHALL add tax' };

const baseCase = { 'R:base': { sees: 'the price is added up' } };
const taxCase = { 'R:tax': { sees: 'the total includes tax' } };
const feeCase = { 'R:fee': { sees: 'the total includes the fee' } };

const pricesRepoWithTwoEscapes = () => {
  const repo = makeRepo();
  repo.commit('prices and other are done', {
    'spec/features/prices.json': prices({ rules: [baseRule], cases: baseCase }),
    'spec/features/other.json': spec({
      feature: 'other',
      rules: [{ id: 'quiet', ears: 'THE app SHALL stay quiet' }],
      cases: { 'R:quiet': { sees: 'nothing shows' } },
    }),
  });
  repo.git('checkout', '-q', '-b', 'branch');
  repo.commit('the branch adds tax', {
    'spec/features/prices.json': prices({
      rules: [baseRule, taxRule],
      cases: { ...baseCase, ...taxCase },
    }),
  });
  repo.git('checkout', '-q', 'main');
  const merge = repo.merge('branch', 'merge the branch');
  const squash = repo.commit('the squashed commit adds fee and total', {
    'spec/features/prices.json': prices({
      rules: [baseRule, taxRule, feeRule, totalRule],
      cases: {
        ...baseCase,
        ...taxCase,
        ...feeCase,
        'R:total': { sees: 'the total adds up' },
      },
    }),
  });
  return { repo, merge, squash };
};

describe('attest stats counts escapes', () => {
  it('[R:count] prints one line per feature with its escapes newest first, ends with how many done features had escapes, and follows a spec through deletes, moves and renames', () => {
    const { repo, merge, squash } = pricesRepoWithTwoEscapes();
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 2 escapes since it was done',
        lineOf(squash, ['R:fee', 'R:total']),
        lineOf(merge, ['R:tax']),
        '1 of 2 done features had escapes',
      ],
    });

    const firstDone = makeRepo();
    firstDone.commit('the commit that first sets prices to done adds a rule', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    expect(seen(stats(firstDone.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: ['0 of 1 done features had escapes'],
    });

    const stillBuilding = makeRepo();
    stillBuilding.commit('prices starts building', {
      'spec/features/prices.json': prices({
        status: 'building',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    stillBuilding.commit('a rule is added while building', {
      'spec/features/prices.json': prices({
        status: 'building',
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    stillBuilding.commit('prices becomes done', {
      'spec/features/prices.json': prices({
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    expect(seen(stats(stillBuilding.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: ['0 of 1 done features had escapes'],
    });

    const branch = makeRepo();
    branch.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    branch.git('checkout', '-q', '-b', 'branch');
    let rules = [baseRule];
    let cases = { ...baseCase };
    for (const rule of [taxRule, feeRule, totalRule]) {
      rules = [...rules, rule];
      cases = { ...cases, [`R:${rule.id}`]: { sees: `the ${rule.id} lands` } };
      branch.commit(`the branch adds ${rule.id}`, {
        'spec/features/prices.json': prices({ rules, cases }),
      });
    }
    branch.git('checkout', '-q', 'main');
    const mergedOnce = branch.merge('branch', 'merge the branch');
    expect(seen(stats(branch.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(mergedOnce, ['R:tax', 'R:fee', 'R:total']),
        '1 of 1 done features had escapes',
      ],
    });

    const setBack = makeRepo();
    setBack.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    setBack.commit('prices is building again', {
      'spec/features/prices.json': prices({
        status: 'building',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const whileBuilding = setBack.commit('a rule lands while building', {
      'spec/features/prices.json': prices({
        status: 'building',
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect(seen(stats(setBack.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(whileBuilding, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });

    const doneAgain = makeRepo();
    doneAgain.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    doneAgain.commit('prices is building again', {
      'spec/features/prices.json': prices({
        status: 'building',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const backToDone = doneAgain.commit('prices is done again with fee', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect(seen(stats(doneAgain.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(backToDone, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });

    const quiet = makeRepo();
    quiet.commit('two done specs without additions', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
      'spec/features/other.json': spec({
        feature: 'other',
        rules: [{ id: 'quiet', ears: 'THE app SHALL stay quiet' }],
        cases: { 'R:quiet': { sees: 'nothing shows' } },
      }),
    });
    expect(seen(stats(quiet.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: ['0 of 2 done features had escapes'],
    });

    const removed = makeRepo();
    removed.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const keptEscape = removed.commit('prices gains fee', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    removed.commit('the spec file is deleted', {
      'spec/features/prices.json': null,
    });
    expect(seen(stats(removed.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(keptEscape, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });

    const moved = makeRepo();
    moved.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    moved.commit('the spec file moves', {
      'spec/features/prices.json': null,
      'spec/features/pricing-rules.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const movedRule = moved.commit('prices gains fee', {
      'spec/features/pricing-rules.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect(seen(stats(moved.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(movedRule, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });

    const renamed = makeRepo();
    renamed.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const renamedRule = renamed.commit('prices becomes pricing with fee', {
      'spec/features/prices.json': spec({
        feature: 'pricing',
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect(seen(stats(renamed.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'pricing: 1 escape since it was done',
        lineOf(renamedRule, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });

    const split = makeRepo();
    split.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const splitEscape = split.commit('prices gains fee', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    split.commit('prices is deleted and a pricing spec appears elsewhere', {
      'spec/features/prices.json': null,
      'spec/features/pricing.json': spec({
        feature: 'pricing',
        rules: [feeRule],
        cases: feeCase,
      }),
    });
    expect(seen(stats(split.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(splitEscape, ['R:fee']),
        '1 of 2 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:count] lists the features by name, whatever their files are called', () => {
    const repo = makeRepo();
    const both = (rules, cases) => ({
      'spec/features/a.json': spec({ feature: 'zebra', rules, cases }),
      'spec/features/z.json': spec({ feature: 'apple', rules, cases }),
    });
    repo.commit('both are done', both([baseRule], baseCase));
    const fee = repo.commit(
      'both gain fee',
      both([baseRule, feeRule], { ...baseCase, ...feeCase }),
    );
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'apple: 1 escape since it was done',
        lineOf(fee, ['R:fee']),
        'zebra: 1 escape since it was done',
        lineOf(fee, ['R:fee']),
        '2 of 2 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:added] counts a new rule, fact surface, write failure and dependency state, and does not count questions, edits, removals, renames or mixes of states that were there', () => {
    const base = {
      feature: 'prices',
      rules: [taxRule, baseRule],
      facts: [
        { id: 'total', states: ['loaded', 'failed'], surfaces: ['screen'] },
      ],
      writes: [{ id: 'save', store: 'server', failures: ['slow'] }],
      dependencies: [{ id: 'network', states: ['online', 'offline', 'busy'] }],
      cases: {
        'R:tax': { sees: 'the total includes tax' },
        'R:base': { sees: 'the price is added up' },
        'F:total@screen:loaded': { sees: 'the total loads' },
        'F:total@screen:failed': { sees: 'the total shows an error' },
        'W:save:slow': { sees: 'saving takes a while' },
        'D:network=online': { sees: 'the total refreshes' },
        'D:network=offline': { sees: 'the total comes from the saved copy' },
      },
    };
    const change = (files) => {
      const repo = makeRepo();
      repo.commit('prices is done', {
        'spec/features/prices.json': spec(base),
      });
      const made = repo.commit('the change', files);
      return { made, out: seen(stats(repo.root, '--base', 'main')) };
    };
    const changed = (parts) =>
      change({ 'spec/features/prices.json': spec({ ...base, ...parts }) });
    const escapeWith = (result, ids) => ({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(result.made, ids),
        '1 of 1 done features had escapes',
      ],
    });

    const rule = changed({
      rules: [...base.rules, feeRule],
      cases: { ...base.cases, ...feeCase },
    });
    expect(rule.out).toEqual(escapeWith(rule, ['R:fee']));

    const surface = changed({
      facts: [
        {
          id: 'total',
          states: ['loaded', 'failed'],
          surfaces: ['screen', 'receipt'],
        },
      ],
      cases: {
        ...base.cases,
        'F:total@receipt:loaded': { sees: 'the receipt shows the total' },
        'F:total@receipt:failed': { sees: 'the receipt shows an error' },
      },
    });
    expect(surface.out).toEqual(
      escapeWith(surface, ['F:total@receipt:loaded', 'F:total@receipt:failed']),
    );

    const failure = changed({
      writes: [{ id: 'save', store: 'server', failures: ['slow', 'full'] }],
      cases: { ...base.cases, 'W:save:full': { sees: 'saving fails' } },
    });
    expect(failure.out).toEqual(escapeWith(failure, ['W:save:full']));

    const state = changed({
      dependencies: [
        { id: 'network', states: ['online', 'offline', 'busy', 'slow'] },
      ],
      cases: {
        ...base.cases,
        'D:network=slow': { sees: 'the total waits' },
      },
    });
    expect(state.out).toEqual(escapeWith(state, ['D:network=slow']));

    expect(
      change({
        'spec/hostile-axes.json': JSON.stringify([
          {
            id: 'many-screens',
            question: 'what if the total spans two screens',
          },
        ]),
      }).out,
    ).toEqual(NO_ESCAPES);

    expect(
      changed({
        rules: [{ id: 'tax', ears: 'THE app SHALL add a tax' }, baseRule],
      }).out,
    ).toEqual(NO_ESCAPES);

    expect(
      changed({
        cases: {
          ...base.cases,
          'R:tax': { sees: 'the total includes the tax' },
        },
      }).out,
    ).toEqual(NO_ESCAPES);

    expect(changed({ rules: [baseRule] }).out).toEqual(NO_ESCAPES);
    expect(
      changed({
        dependencies: [{ id: 'network', states: ['online', 'busy'] }],
        cases: {
          ...base.cases,
          'D:network=offline': undefined,
          'D:network=online': { sees: 'the total refreshes' },
        },
      }).out,
    ).toEqual(NO_ESCAPES);

    expect(
      changed({
        rules: [vatRule, baseRule],
        cases: {
          ...base.cases,
          'R:tax': undefined,
          'R:vat': { sees: 'the total includes tax' },
        },
      }).out,
    ).toEqual(NO_ESCAPES);

    expect(
      changed({
        rules: [{ id: 'vat', ears: 'THE app SHALL add vat' }, baseRule],
        cases: {
          ...base.cases,
          'R:tax': undefined,
          'R:vat': { sees: 'the total includes tax' },
        },
      }).out,
    ).toEqual(NO_ESCAPES);

    const renamedWithFee = changed({
      rules: [vatRule, baseRule, feeRule],
      cases: {
        ...base.cases,
        'R:tax': undefined,
        'R:vat': { sees: 'the total includes tax' },
        ...feeCase,
      },
    });
    expect(renamedWithFee.out).toEqual(escapeWith(renamedWithFee, ['R:fee']));

    const replaced = changed({
      rules: [{ id: 'fee', ears: 'THE app SHALL add the fee' }, baseRule],
      cases: {
        ...base.cases,
        'R:tax': undefined,
        'R:fee': { sees: 'the total adds the fee' },
      },
    });
    expect(replaced.out).toEqual(escapeWith(replaced, ['R:fee']));

    const copied = changed({
      rules: [
        baseRule,
        { id: 'one', ears: 'THE app SHALL add tax' },
        { id: 'two', ears: 'THE app SHALL add tax' },
      ],
      cases: {
        ...base.cases,
        'R:tax': undefined,
        'R:one': { sees: 'the total adds one tax' },
        'R:two': { sees: 'the total adds two taxes' },
      },
    });
    expect(copied.out).toEqual(escapeWith(copied, ['R:two']));

    expect(
      changed({
        dependencies: [
          { id: 'network', states: ['online', 'busy', 'no-network'] },
        ],
        cases: {
          ...base.cases,
          'D:network=offline': undefined,
          'D:network=no-network': {
            sees: 'the total comes from the saved copy',
          },
        },
      }).out,
    ).toEqual(NO_ESCAPES);

    expect(
      changed({
        dependencies: [
          { id: 'connection', states: ['online', 'offline', 'busy'] },
        ],
        cases: {
          ...base.cases,
          'D:network=online': undefined,
          'D:network=offline': undefined,
          'D:connection=online': { sees: 'the total refreshes' },
          'D:connection=offline': {
            sees: 'the total comes from the saved copy',
          },
        },
      }).out,
    ).toEqual(NO_ESCAPES);

    const twoNew = changed({
      dependencies: [
        { id: 'network', states: ['online', 'busy', 'slow', 'fast'] },
      ],
      cases: {
        ...base.cases,
        'D:network=offline': undefined,
        'D:network=slow': { sees: 'the total waits' },
        'D:network=fast': { sees: 'the total races' },
      },
    });
    expect(twoNew.out).toEqual(escapeWith(twoNew, ['D:network=fast']));

    const factBase = {
      feature: 'prices',
      facts: [
        { id: 'total', states: ['loaded', 'failed'], surfaces: ['screen'] },
      ],
      cases: {
        'F:total@screen:loaded': {},
        'F:total@screen:failed': {},
      },
    };
    const factRepo = makeRepo();
    factRepo.commit('the fact cases have no sees text', {
      'spec/features/prices.json': spec(factBase),
    });
    const renamedFact = factRepo.commit('the fact is renamed', {
      'spec/features/prices.json': spec({
        ...factBase,
        facts: [
          { id: 'sum', states: ['loaded', 'failed'], surfaces: ['screen'] },
        ],
        cases: {
          'F:sum@screen:loaded': {},
          'F:sum@screen:failed': {},
        },
      }),
    });
    expect(seen(stats(factRepo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(renamedFact, ['F:sum@screen:loaded', 'F:sum@screen:failed']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:closes] names a case this change adds to a done spec as closing an escape, before the counts, and names nothing the branch did not add', () => {
    const opened = prices({
      rules: [taxRule],
      cases: taxCase,
    });
    const withFee = prices({
      rules: [taxRule, feeRule],
      cases: { ...taxCase, ...feeCase },
    });
    const repo = makeRepo();
    repo.commit('prices is done', { 'spec/features/prices.json': opened });
    repo.git('checkout', '-q', '-b', 'work');
    write(repo.root, 'spec/features/prices.json', withFee);
    const uncommitted = seen(stats(repo.root, '--base', 'main'));
    repo.commit('the branch adds fee');
    const committed = seen(stats(repo.root, '--base', 'main'));
    repo.git('checkout', '-q', 'main');
    const untouched = seen(stats(repo.root, '--base', 'main'));
    expect({ uncommitted, committed, untouched }).toEqual({
      uncommitted: {
        status: 0,
        lines: [
          'This change closes an escape in prices: R:fee',
          '0 of 1 done features had escapes',
        ],
      },
      committed: {
        status: 0,
        lines: [
          'This change closes an escape in prices: R:fee',
          '0 of 1 done features had escapes',
        ],
      },
      untouched: { status: 0, lines: ['0 of 1 done features had escapes'] },
    });

    const behind = makeRepo();
    behind.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    behind.git('checkout', '-q', '-b', 'work');
    behind.git('checkout', '-q', 'main');
    const mainTax = behind.commit('main gains tax', {
      'spec/features/prices.json': prices({
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    behind.git('checkout', '-q', 'work');
    write(
      behind.root,
      'spec/features/prices.json',
      prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    );
    expect(seen(stats(behind.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'This change closes an escape in prices: R:fee',
        'prices: 1 escape since it was done',
        lineOf(mainTax, ['R:tax']),
        '1 of 1 done features had escapes',
      ],
    });

    const newSpec = makeRepo();
    newSpec.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    newSpec.git('checkout', '-q', '-b', 'work');
    write(
      newSpec.root,
      'spec/features/other.json',
      spec({
        feature: 'other',
        rules: [{ id: 'quiet', ears: 'THE app SHALL stay quiet' }],
        cases: { 'R:quiet': { sees: 'nothing shows' } },
      }),
    );
    expect(seen(stats(newSpec.root, '--base', 'main'))).toEqual(NO_ESCAPES);

    const neverDone = makeRepo();
    neverDone.commit('prices is done and other is building', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
      'spec/features/other.json': spec({
        feature: 'other',
        status: 'building',
        rules: [{ id: 'quiet', ears: 'THE app SHALL stay quiet' }],
        cases: { 'R:quiet': { sees: 'nothing shows' } },
      }),
    });
    neverDone.git('checkout', '-q', '-b', 'work');
    write(
      neverDone.root,
      'spec/features/other.json',
      spec({
        feature: 'other',
        status: 'building',
        rules: [{ id: 'quiet', ears: 'THE app SHALL stay quiet' }, feeRule],
        cases: { 'R:quiet': { sees: 'nothing shows' }, ...feeCase },
      }),
    );
    expect(seen(stats(neverDone.root, '--base', 'main'))).toEqual(NO_ESCAPES);

    const onlyRenamed = makeRepo();
    onlyRenamed.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
    });
    onlyRenamed.git('checkout', '-q', '-b', 'work');
    write(
      onlyRenamed.root,
      'spec/features/prices.json',
      prices({
        rules: [vatRule],
        cases: { 'R:vat': { sees: 'the total includes tax' } },
      }),
    );
    expect(seen(stats(onlyRenamed.root, '--base', 'main'))).toEqual(NO_ESCAPES);
  }, 60000);

  it('[R:closes] a rule the base dropped after this branch left it is not one this change adds', () => {
    const repo = makeRepo();
    repo.commit('prices is done with fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule, feeRule],
        cases: { ...taxCase, ...feeCase },
      }),
    });
    repo.git('branch', 'work');
    repo.commit('main drops fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
    });
    repo.git('checkout', '-q', 'work');
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual(NO_ESCAPES);
  }, 60000);

  it('[R:base] takes the base from --base, then sabotage.base in attest.json, then origin/main', () => {
    const repo = makeRepo();
    const start = repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    repo.git('checkout', '-q', '-b', 'trunk');
    const onTrunk = repo.commit('trunk gains tax', {
      'spec/features/prices.json': prices({
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    repo.git('checkout', '-q', 'main');
    const onMain = repo.commit('main gains fee', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    repo.git('checkout', '-q', '-b', 'release');
    const onRelease = repo.commit('release gains total', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule, totalRule],
        cases: {
          ...baseCase,
          ...feeCase,
          'R:total': { sees: 'the total adds up' },
        },
      }),
    });
    repo.git('checkout', '-q', 'main');
    const bare = join(tempFolder('attest-stats-origin-'), 'repo.git');
    git(tmpdir(), 'clone', '-q', '--bare', repo.root, bare);
    repo.git('remote', 'add', 'origin', bare);
    repo.git('fetch', '-q', 'origin');
    repo.git('checkout', '-q', '-b', 'work', start.sha);

    const fromOrigin = seen(stats(repo.root));
    repo.commit('the work branch sets sabotage.base', {
      'attest.json': JSON.stringify({ sabotage: { base: 'trunk' } }),
    });
    const fromConfig = seen(stats(repo.root));
    const fromFlag = seen(stats(repo.root, '--base', 'release'));
    expect({ fromOrigin, fromConfig, fromFlag }).toEqual({
      fromOrigin: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(onMain, ['R:fee']),
          '1 of 1 done features had escapes',
        ],
      },
      fromConfig: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(onTrunk, ['R:tax']),
          '1 of 1 done features had escapes',
        ],
      },
      fromFlag: {
        status: 0,
        lines: [
          'prices: 2 escapes since it was done',
          lineOf(onRelease, ['R:total']),
          lineOf(onMain, ['R:fee']),
          '1 of 1 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:not-counted] prints only Escapes not counted with the reason and exits 1 when the history or the repository is not there', () => {
    const { repo } = pricesRepoWithTwoEscapes();
    const shallow = tempFolder('attest-stats-shallow-');
    git(
      tmpdir(),
      'clone',
      '-q',
      '--depth',
      '1',
      `file://${repo.root}`,
      shallow,
    );
    expect(seen(stats(shallow, '--base', 'main'))).toEqual({
      status: 1,
      lines: [`Escapes not counted: ${NO_HISTORY}`],
    });
    expect(seen(stats(repo.root, '--base', 'nope'))).toEqual({
      status: 1,
      lines: ['Escapes not counted: git does not know nope'],
    });
    const plain = tempFolder('attest-stats-plain-');
    expect(seen(stats(plain, '--base', 'main'))).toEqual({
      status: 1,
      lines: ['Escapes not counted: this is not a git repository'],
    });
    expect(seen(stats(repo.root, '--base', '-x'))).toEqual({
      status: 1,
      lines: ['Escapes not counted: git does not know -x'],
    });
  }, 60000);

  it('[R:unreadable] compares the next readable version with the last readable one and names the versions it could not read', () => {
    const broken = makeRepo();
    broken.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    broken.commit('prices is left as text that is not JSON', {
      'spec/features/prices.json': 'prices, but not as a spec\n',
    });
    const repaired = broken.commit('prices is repaired with fee', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    const asText = seen(stats(broken.root, '--base', 'main'));

    const numeric = makeRepo();
    numeric.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    numeric.commit('prices is left with rules as a number', {
      'spec/features/prices.json': JSON.stringify({
        feature: 'prices',
        tier: 'T2',
        status: 'done',
        rules: 3,
        cases: {},
      }),
    });
    const numericRepair = numeric.commit('prices is repaired with fee', {
      'spec/features/prices.json': prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect({
      asText,
      asNumber: seen(stats(numeric.root, '--base', 'main')),
    }).toEqual({
      asText: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(repaired, ['R:fee']),
          '1 version of prices.json could not be read',
          '1 of 1 done features had escapes',
        ],
      },
      asNumber: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(numericRepair, ['R:fee']),
          '1 version of prices.json could not be read',
          '1 of 1 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:json] prints one JSON object on stdout, full commits newest first, and the not counted body with no features key', () => {
    const { repo, merge, squash } = pricesRepoWithTwoEscapes();
    const json = stats(repo.root, '--base', 'main', '--json');
    const shallow = tempFolder('attest-stats-shallow-');
    git(
      tmpdir(),
      'clone',
      '-q',
      '--depth',
      '1',
      `file://${repo.root}`,
      shallow,
    );
    const shallowJson = stats(shallow, '--base', 'main', '--json');
    const body = (out) => {
      try {
        return JSON.parse(out.lines.join('\n'));
      } catch {
        return { unparsable: out.lines };
      }
    };
    expect({
      status: json.status,
      stderr: json.stderr,
      body: withoutLedger(body(json)),
    }).toEqual({
      status: 0,
      stderr: '',
      body: {
        schema: 1,
        since: null,
        escapes: {
          counted: true,
          base: 'main',
          done: 2,
          features: [
            {
              feature: 'prices',
              escapes: [
                {
                  commit: squash.sha,
                  date: squash.date,
                  cases: ['R:fee', 'R:total'],
                },
                {
                  commit: merge.sha,
                  date: merge.date,
                  cases: ['R:tax'],
                },
              ],
            },
          ],
          closes: [],
          unreadable: [],
        },
      },
    });
    expect({
      status: shallowJson.status,
      stderr: shallowJson.stderr,
      body: withoutLedger(body(shallowJson)),
    }).toEqual({
      status: 1,
      stderr: '',
      body: {
        schema: 1,
        since: null,
        escapes: { counted: false, base: 'main', reason: NO_HISTORY },
      },
    });
  }, 60000);

  it('[R:json] a broken attest.json is told as JSON, and a refused command line as its usage', () => {
    const repo = makeRepo();
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    write(repo.root, 'attest.json', '{');
    const broken = stats(repo.root, '--json');
    const refused = stats(repo.root, '--json', '--bse', 'main');
    expect({
      status: broken.status,
      stderr: broken.stderr,
      body: withoutLedger(JSON.parse(broken.lines.join('\n'))),
    }).toEqual({
      status: 1,
      stderr: '',
      body: {
        schema: 1,
        since: null,
        escapes: {
          counted: false,
          base: null,
          reason: 'INVALID attest.json: not JSON',
        },
      },
    });
    expect(seen(refused)).toEqual({
      status: 1,
      lines: ['UNKNOWN OPTION --bse for stats', USAGE],
    });
  }, 60000);

  it('[X:stale-proof] an uncommitted spec edit changes only the closes line, and a second run prints the same text', () => {
    const repo = makeRepo();
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
    });
    const fee = repo.commit('prices gains fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule, feeRule],
        cases: { ...taxCase, ...feeCase },
      }),
    });
    repo.git('checkout', '-q', '-b', 'work');
    const before = seen(stats(repo.root, '--base', 'main'));
    write(
      repo.root,
      'spec/features/prices.json',
      prices({
        rules: [taxRule, feeRule, vatRule],
        cases: {
          ...taxCase,
          ...feeCase,
          'R:vat': { sees: 'the total adds vat' },
        },
      }),
    );
    const edited = seen(stats(repo.root, '--base', 'main'));
    const again = seen(stats(repo.root, '--base', 'main'));
    const counts = [
      'prices: 1 escape since it was done',
      lineOf(fee, ['R:fee']),
      '1 of 1 done features had escapes',
    ];
    expect({ before, edited, again }).toEqual({
      before: { status: 0, lines: counts },
      edited: {
        status: 0,
        lines: ['This change closes an escape in prices: R:vat', ...counts],
      },
      again: {
        status: 0,
        lines: ['This change closes an escape in prices: R:vat', ...counts],
      },
    });
  }, 60000);

  it('[X:hostile-input] a feature that is a sentence, a list or missing and a __proto__ case or constructor rule do not crash stats, and a file name with spaces, quotes or letters outside ASCII is read like any other', () => {
    const builtRule = { id: 'constructor', ears: 'THE app SHALL build' };
    const builtCase = { 'R:constructor': { sees: 'the shop is built' } };
    const repo = makeRepo();
    repo.commit('done specs and hostile specs', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
      'spec/features/prïces "one".json': spec({
        feature: 'taxes',
        rules: [baseRule, builtRule],
        cases: { ...baseCase, ...builtCase },
      }),
      'spec/features/sentence.json': JSON.stringify({
        feature: 'prices are the best thing in the shop',
        tier: 'T2',
        status: 'building',
        rules: [{ id: 'long', ears: 'THE app SHALL take a long time' }],
        cases: { 'R:long': { sees: 'the price takes a long time' } },
      }),
      'spec/features/list.json':
        '{"feature":["a","b"],"tier":"T2","status":"building","rules":[],"cases":{}}',
      'spec/features/missing.json':
        '{"tier":"T2","status":"building","rules":[],"cases":{}}',
      'spec/features/proto.json':
        '{"feature":"proto","tier":"T2","status":"building","rules":[{"id":"constructor","ears":"THE app SHALL build"}],"cases":{"__proto__":{"sees":"x"}}}',
    });
    const changed = repo.commit('prices and taxes gain fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule, feeRule, builtRule],
        cases: { ...taxCase, ...feeCase, ...builtCase },
      }),
      'spec/features/prïces "one".json': spec({
        feature: 'taxes',
        rules: [baseRule, builtRule, feeRule],
        cases: { ...baseCase, ...builtCase, ...feeCase },
      }),
    });
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(changed, ['R:fee', 'R:constructor']),
        'taxes: 1 escape since it was done',
        lineOf(changed, ['R:fee']),
        '1 version of list.json could not be read',
        '1 version of missing.json could not be read',
        '1 version of sentence.json could not be read',
        '2 of 2 done features had escapes',
      ],
    });
  }, 60000);

  it('[X:partial-run] a spec that is deleted and added back with one more rule is an escape with that rule, and a file that is not a .json file is ignored', () => {
    const repo = makeRepo();
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
      'spec/features/notes.md': 'notes\n',
    });
    repo.commit('the spec file is deleted', {
      'spec/features/prices.json': null,
    });
    const back = repo.commit('the spec file is added back with fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule, feeRule],
        cases: { ...taxCase, ...feeCase },
      }),
    });
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(back, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[X:faked-proof] a replace ref, a graft or GIT_DIR pointing at another repository does not change what stats counts', () => {
    const repo = makeRepo();
    const done = repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
    });
    const added = repo.commit('prices gains fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule, feeRule],
        cases: { ...taxCase, ...feeCase },
      }),
    });
    const counted = {
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(added, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    };
    const honest = seen(stats(repo.root, '--base', 'main'));
    repo.git('replace', added.sha, done.sha);
    const replaced = seen(stats(repo.root, '--base', 'main'));
    repo.git('replace', '-d', added.sha);
    repo.git('replace', '--graft', added.sha);
    const grafted = seen(stats(repo.root, '--base', 'main'));

    const other = makeRepo();
    other.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    other.commit('prices gains total', {
      'spec/features/prices.json': prices({
        rules: [baseRule, totalRule],
        cases: { ...baseCase, 'R:total': { sees: 'the total adds up' } },
      }),
    });
    const withGitDir = seen(
      statsWithEnv(
        { GIT_DIR: join(other.root, '.git') },
        repo.root,
        '--base',
        'main',
      ),
    );
    expect({ honest, replaced, grafted, withGitDir }).toEqual({
      honest: counted,
      replaced: counted,
      grafted: counted,
      withGitDir: counted,
    });
  }, 60000);

  it('[X:elsewhere] --root prints the same from the top, another folder and inside the repo, and a repo whose specs sit in a subfolder counts only its own', () => {
    const repo = makeRepo();
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [taxRule],
        cases: taxCase,
      }),
      'sub/keep.txt': 'kept\n',
    });
    const added = repo.commit('prices gains fee', {
      'spec/features/prices.json': prices({
        rules: [taxRule, feeRule],
        cases: { ...taxCase, ...feeCase },
      }),
    });
    const away = tempFolder('attest-stats-away-');
    const counted = {
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(added, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    };
    expect({
      top: seen(statsFrom(repo.root, repo.root, '--base', 'main')),
      outside: seen(statsFrom(away, repo.root, '--base', 'main')),
      inside: seen(
        statsFrom(join(repo.root, 'sub'), repo.root, '--base', 'main'),
      ),
    }).toEqual({ top: counted, outside: counted, inside: counted });

    const bigger = makeRepo();
    bigger.commit('a root spec and an app spec are done', {
      'spec/features/rooted.json': spec({
        feature: 'rooted',
        rules: [baseRule],
        cases: baseCase,
      }),
      'app/spec/features/inner.json': spec({
        feature: 'inner',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const innerFee = bigger.commit('both gain fee', {
      'spec/features/rooted.json': spec({
        feature: 'rooted',
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
      'app/spec/features/inner.json': spec({
        feature: 'inner',
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect(seen(stats(join(bigger.root, 'app'), '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'inner: 1 escape since it was done',
        lineOf(innerFee, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:count] a feature renamed onto the name of a deleted draft keeps its history', () => {
    const repo = makeRepo();
    repo.commit('a draft pricing spec lives in old.json', {
      'spec/features/old.json': spec({
        feature: 'pricing',
        status: 'building',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    repo.commit('the draft is deleted', { 'spec/features/old.json': null });
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const early = repo.commit('prices gains tax', {
      'spec/features/prices.json': prices({
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    const renamed = repo.commit('prices becomes pricing with fee', {
      'spec/features/prices.json': spec({
        feature: 'pricing',
        rules: [baseRule, taxRule, feeRule],
        cases: { ...baseCase, ...taxCase, ...feeCase },
      }),
    });
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'pricing: 2 escapes since it was done',
        lineOf(renamed, ['R:fee']),
        lineOf(early, ['R:tax']),
        '1 of 1 done features had escapes',
      ],
    });

    const deleted = makeRepo();
    deleted.commit('pricing is done', {
      'spec/features/old.json': spec({
        feature: 'pricing',
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const oldEscape = deleted.commit('pricing gains tax', {
      'spec/features/old.json': spec({
        feature: 'pricing',
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    deleted.commit('the pricing spec is deleted', {
      'spec/features/old.json': null,
    });
    deleted.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    const renamedAgain = deleted.commit('prices becomes pricing with fee', {
      'spec/features/prices.json': spec({
        feature: 'pricing',
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    });
    expect(seen(stats(deleted.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'pricing: 2 escapes since it was done',
        lineOf(renamedAgain, ['R:fee']),
        lineOf(oldEscape, ['R:tax']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:count] two files with one feature name are one feature', () => {
    const repo = makeRepo();
    repo.commit('two done files with the feature prices', {
      'spec/features/a.json': prices({ rules: [baseRule], cases: baseCase }),
      'spec/features/b.json': prices({ rules: [taxRule], cases: taxCase }),
    });
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual(NO_ESCAPES);

    const fee = repo.commit('b gains fee', {
      'spec/features/b.json': prices({
        rules: [taxRule, feeRule],
        cases: { ...taxCase, ...feeCase },
      }),
    });
    const total = repo.commit('a gains total', {
      'spec/features/a.json': prices({
        rules: [baseRule, totalRule],
        cases: { ...baseCase, 'R:total': { sees: 'the total adds up' } },
      }),
    });
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'prices: 2 escapes since it was done',
        lineOf(total, ['R:total']),
        lineOf(fee, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:count] the day shown is the commit date in UTC', () => {
    const repo = makeRepo();
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    write(
      repo.root,
      'spec/features/prices.json',
      prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    );
    repo.git('add', '-A');
    gitWith(
      {
        GIT_AUTHOR_DATE: '2026-11-01T12:00:00Z',
        GIT_COMMITTER_DATE: '2026-12-09T23:30:00-0500',
      },
      repo.root,
      'commit',
      '-q',
      '-m',
      'prices gains fee',
    );
    const sha = repo.git('rev-parse', 'HEAD');
    const expected = {
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        `  ${sha.slice(0, 7)} 2026-12-10 R:fee`,
        '1 of 1 done features had escapes',
      ],
    };
    const tokyo = seen(
      statsWithEnv({ TZ: 'Asia/Tokyo' }, repo.root, '--base', 'main'),
    );
    const newYork = seen(
      statsWithEnv({ TZ: 'America/New_York' }, repo.root, '--base', 'main'),
    );

    const odd = makeRepo();
    odd.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    write(
      odd.root,
      'spec/features/prices.json',
      prices({
        rules: [baseRule, feeRule],
        cases: { ...baseCase, ...feeCase },
      }),
    );
    odd.git('add', '-A');
    gitWith(
      {
        GIT_AUTHOR_DATE: '2026-11-01T12:00:00Z',
        GIT_COMMITTER_DATE: '@99999999999999 +0000',
      },
      odd.root,
      'commit',
      '-q',
      '-m',
      'prices gains fee',
    );
    const oddSha = odd.git('rev-parse', 'HEAD');
    expect({
      tokyo,
      newYork,
      impossible: seen(stats(odd.root, '--base', 'main')),
    }).toEqual({
      tokyo: expected,
      newYork: expected,
      impossible: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          `  ${oddSha.slice(0, 7)} 1970-01-01 R:fee`,
          '1 of 1 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:added] a renamed dependency or rule is matched to the case it came from', () => {
    const pricesChanged = (before, after) =>
      changed({ [A]: before }, { [A]: after });

    const beforeStates = spec({
      feature: 'prices',
      dependencies: [
        { id: 'cache', states: ['online', 'offline'] },
        { id: 'network', states: ['online', 'offline'] },
      ],
      cases: {
        'D:cache=online': { sees: 'the cache is on' },
        'D:cache=offline': { sees: 'the cache is off' },
        'D:network=online': { sees: 'the network is on' },
        'D:network=offline': { sees: 'the network is off' },
      },
    });
    const afterStates = spec({
      feature: 'prices',
      dependencies: [
        { id: 'link', states: ['online', 'offline'] },
        { id: 'cache', states: ['online', 'stale'] },
      ],
      cases: {
        'D:cache=online': { sees: 'the cache is on' },
        'D:cache=stale': { sees: 'the cache is off' },
        'D:link=online': { sees: 'the network is on' },
        'D:link=offline': { sees: 'the network is off' },
      },
    });
    expect(pricesChanged(beforeStates, afterStates).out).toEqual(NO_ESCAPES);

    const beforeDisk = spec({
      feature: 'prices',
      dependencies: [{ id: 'net', states: ['online', 'offline', 'slow'] }],
      cases: {
        'D:net=online': { sees: 'the net is on' },
        'D:net=offline': { sees: 'the net is off' },
        'D:net=slow': { sees: 'the net is slow' },
      },
    });
    const afterDisk = spec({
      feature: 'prices',
      dependencies: [
        { id: 'net', states: ['online', 'offline'] },
        { id: 'disk', states: ['online', 'offline', 'slow'] },
      ],
      cases: {
        'D:net=online': { sees: 'the net is on' },
        'D:net=offline': { sees: 'the net is off' },
        'D:disk=online': { sees: 'the disk is on' },
        'D:disk=offline': { sees: 'the disk is off' },
        'D:disk=slow': { sees: 'the disk is slow' },
      },
    });
    const disk = pricesChanged(beforeDisk, afterDisk);
    expect(disk.out).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(disk.made, ['D:disk=online', 'D:disk=offline', 'D:disk=slow']),
        '1 of 1 done features had escapes',
      ],
    });

    const taxText = 'THE app SHALL add tax';
    const beforeRules = spec({
      feature: 'prices',
      rules: [
        { id: 'one', ears: taxText },
        { id: 'two', ears: taxText },
      ],
      cases: {
        'R:one': { sees: 'the total adds one tax' },
        'R:two': { sees: 'the total adds two taxes' },
      },
    });
    const afterRules = spec({
      feature: 'prices',
      rules: [
        { id: 'three', ears: taxText },
        { id: 'four', ears: taxText },
      ],
      cases: {
        'R:three': { sees: 'the total adds two taxes' },
        'R:four': { sees: 'the total adds four taxes' },
      },
    });
    expect(pricesChanged(beforeRules, afterRules).out).toEqual(NO_ESCAPES);

    const twoTexts = beforeRules.replace(
      `"id": "two",\n      "ears": "${taxText}"`,
      '"id": "two",\n      "ears": "THE app SHALL add tax twice"',
    );
    expect(twoTexts).not.toBe(beforeRules);
    expect(pricesChanged(twoTexts, afterRules).out).toEqual(NO_ESCAPES);
  }, 60000);

  it('[R:closes] a spec in the working tree that cannot be read is left to the gate', () => {
    const invalidLine = (root) =>
      runCli(['gate', '--root', root], { cwd: root }).lines.find((line) =>
        line.startsWith('INVALID spec/features/'),
      );

    const unreadable = makeRepo();
    unreadable.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    unreadable.git('checkout', '-q', '-b', 'work');
    write(
      unreadable.root,
      'spec/features/prices.json',
      'prices, but not a spec\n',
    );
    expect(seen(stats(unreadable.root, '--base', 'main'))).toEqual(NO_ESCAPES);
    expect(invalidLine(unreadable.root)).toBe(
      'INVALID spec/features/prices.json: not JSON',
    );

    const folder = makeRepo();
    folder.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    folder.git('checkout', '-q', '-b', 'work');
    mkdirSync(join(folder.root, 'spec', 'features', 'x.json'), {
      recursive: true,
    });
    expect(seen(stats(folder.root, '--base', 'main'))).toEqual(NO_ESCAPES);
    expect(invalidLine(folder.root)).toBe(
      'INVALID spec/features/x.json: not JSON',
    );
  }, 60000);

  it('[R:not-counted] says why when no single commit is where the branch left', () => {
    const orphan = makeRepo();
    orphan.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    orphan.git('checkout', '-q', '--orphan', 'alone');
    orphan.commit('a branch with no shared history', {
      'alone.txt': 'alone\n',
    });
    expect(seen(stats(orphan.root, '--base', 'main'))).toEqual({
      status: 1,
      lines: [
        'Escapes not counted: git finds no commit where this branch left main',
      ],
    });

    const crossed = makeRepo();
    crossed.commit('main starts', { 'start.txt': 'start\n' });
    crossed.git('checkout', '-q', '-b', 'work');
    const work = crossed.commit('work adds a file', { 'work.txt': 'work\n' });
    crossed.git('checkout', '-q', 'main');
    crossed.commit('main adds a change', { 'start.txt': 'main\n' });
    crossed.git('checkout', '-q', 'work');
    crossed.merge('main', 'work merges main');
    crossed.git('checkout', '-q', 'main');
    crossed.merge(work.sha, 'main merges work');
    crossed.git('checkout', '-q', 'work');
    expect(seen(stats(crossed.root, '--base', 'main'))).toEqual({
      status: 1,
      lines: [
        'Escapes not counted: this branch left main at more than one commit; merge main into it',
      ],
    });
  }, 60000);

  it('[R:not-counted] a base that holds no spec files is not a zero', () => {
    const bodyOf = (out) => {
      try {
        return JSON.parse(out.lines.join('\n'));
      } catch {
        return { unparsable: out.lines };
      }
    };
    const both = (root) => {
      const text = stats(root, '--base', 'main');
      const json = stats(root, '--base', 'main', '--json');
      return {
        text: seen(text),
        json: { status: json.status, body: withoutLedger(bodyOf(json)) },
      };
    };
    const expected = {
      text: {
        status: 1,
        lines: ['Escapes not counted: main has no spec files in spec/features'],
      },
      json: {
        status: 1,
        body: {
          schema: 1,
          since: null,
          escapes: {
            counted: false,
            base: 'main',
            reason: 'main has no spec files in spec/features',
          },
        },
      },
    };

    const ignored = makeRepo();
    ignored.commit('spec is ignored', { '.gitignore': 'spec/\n' });
    write(
      ignored.root,
      'spec/features/prices.json',
      prices({ rules: [baseRule], cases: baseCase }),
    );

    const linked = makeRepo();
    mkdirSync(join(linked.root, 'spec'), { recursive: true });
    symlinkSync('../real', join(linked.root, 'spec', 'features'), 'dir');
    linked.commit('spec/features is a link to real', {
      'real/prices.json': prices({ rules: [baseRule], cases: baseCase }),
    });

    expect({ ignored: both(ignored.root), linked: both(linked.root) }).toEqual({
      ignored: expected,
      linked: expected,
    });
  }, 60000);

  it('[X:elsewhere] git settings of the person do not change the count', () => {
    const repo = makeRepo();
    repo.commit('prices is done', {
      'spec/features/prices.json': prices({
        rules: [baseRule],
        cases: baseCase,
      }),
    });
    repo.git('checkout', '-q', '-b', 'branch');
    repo.commit('the branch adds tax', {
      'spec/features/prices.json': prices({
        rules: [baseRule, taxRule],
        cases: { ...baseCase, ...taxCase },
      }),
    });
    repo.git('checkout', '-q', 'main');
    const { date } = repo.merge('branch', 'merge the branch');
    const key = join(tempFolder('attest-stats-key-'), 'signing-key');
    const keygen = ['-q', '-t', 'ed25519', '-N', '', '-f', key];
    expect(spawnSync('ssh-keygen', keygen).status).toBe(0);
    gitWith(
      { GIT_COMMITTER_DATE: `${date}T12:00:00Z` },
      repo.root,
      ...['-c', 'gpg.format=ssh', '-c', `user.signingkey=${key}`],
      ...['commit', '-q', '--amend', '--no-edit', '-S'],
    );
    const sha = repo.git('rev-parse', 'HEAD');
    expect(repo.git('cat-file', 'commit', sha)).toContain('SSH SIGNATURE');
    const baseline = {
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf({ sha, date }, ['R:tax']),
        '1 of 1 done features had escapes',
      ],
    };
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual(baseline);

    const settings = [
      ['log.diffMerges', 'remerge'],
      ['log.diffMerges', 'off'],
      ['log.showSignature', 'true'],
      ['i18n.logOutputEncoding', 'UTF-16'],
      ['diff.renames', 'copies'],
      ['color.ui', 'always'],
      ['core.quotePath', 'true'],
    ];
    for (const [name, value] of settings) {
      repo.git('config', name, value);
      expect({
        name,
        value,
        ...seen(stats(repo.root, '--base', 'main')),
      }).toEqual({ name, value, ...baseline });
      repo.git('config', '--unset', name);
    }
  }, 60000);

  const changed = (before, after) => {
    const repo = makeRepo();
    repo.commit('before', before);
    const made = repo.commit('the change', after);
    return { made, out: seen(stats(repo.root, '--base', 'main')) };
  };
  const A = 'spec/features/a.json';
  const B = 'spec/features/b.json';
  const named = (feature, rules, parts = {}) =>
    spec({
      feature,
      rules,
      cases: Object.fromEntries(
        rules.map(({ id, ears }) => [`R:${id}`, { sees: `after ${ears}` }]),
      ),
      ...parts,
    });

  it('[R:count] features renamed to one name join their histories, and a new holder of the old name starts from it', () => {
    const joined = changed(
      { [A]: named('alpha', [baseRule]), [B]: named('beta', [totalRule]) },
      { [A]: named('gamma', [baseRule]), [B]: named('gamma', [totalRule]) },
    );
    const withFee = changed(
      {
        [A]: named('alpha', [baseRule]),
        [B]: named('beta', [totalRule]),
      },
      {
        [A]: named('gamma', [baseRule, feeRule]),
        [B]: named('gamma', [totalRule]),
      },
    );
    const draft = { status: 'building' };
    const extras = changed(
      {
        [A]: named('prices', [baseRule]),
        [B]: named('extras', [feeRule], draft),
      },
      { [B]: named('prices', [feeRule], draft) },
    );
    const draftHadFee = changed(
      {
        [A]: named('prices', [baseRule]),
        [B]: named('pricing', [feeRule], draft),
      },
      { [A]: named('pricing', [baseRule, feeRule]), [B]: null },
    );
    const intoLive = changed(
      { [A]: named('alpha', [baseRule]), [B]: named('beta', [totalRule]) },
      { [B]: named('alpha', [totalRule]) },
    );
    const squashed = changed(
      {
        [A]: named('prices', [baseRule]),
        [B]: named('pricing', [totalRule], draft),
      },
      { [A]: named('pricing', [baseRule, feeRule]), [B]: null },
    );
    const takenOver = changed(
      { [A]: named('prices', [baseRule]) },
      {
        [A]: named('pricing', [baseRule]),
        [B]: named('prices', [baseRule, feeRule]),
      },
    );
    const oneFee = (made, feature) => ({
      status: 0,
      lines: [
        `${feature}: 1 escape since it was done`,
        lineOf(made, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });
    expect({
      joined: joined.out,
      withFee: withFee.out,
      intoLive: intoLive.out,
      squashed: squashed.out,
      extras: extras.out,
      draftHadFee: draftHadFee.out,
      takenOver: takenOver.out,
    }).toEqual({
      joined: NO_ESCAPES,
      withFee: oneFee(withFee.made, 'gamma'),
      intoLive: NO_ESCAPES,
      squashed: oneFee(squashed.made, 'pricing'),
      extras: oneFee(extras.made, 'prices'),
      draftHadFee: oneFee(draftHadFee.made, 'pricing'),
      takenOver: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(takenOver.made, ['R:fee']),
          '1 of 2 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:count] a draft renamed to the name of a deleted done spec takes over its escapes and its done', () => {
    const repo = makeRepo();
    const draft = { status: 'building' };
    repo.commit('pricing is done', { [A]: named('pricing', [baseRule]) });
    const fee = repo.commit('pricing gains fee', {
      [A]: named('pricing', [baseRule, feeRule]),
    });
    repo.commit('pricing is deleted, a draft starts', {
      [A]: null,
      [B]: named('draft', [totalRule], draft),
    });
    repo.commit('the draft becomes pricing', {
      [B]: named('pricing', [totalRule], draft),
    });
    const tax = repo.commit('pricing gains tax', {
      [B]: named('pricing', [totalRule, taxRule], draft),
    });
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'pricing: 2 escapes since it was done',
        lineOf(tax, ['R:tax']),
        lineOf(fee, ['R:fee']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:added] a rename stays within its kind, ignores the order of states, and takes the closest text', () => {
    const same = { sees: 'the total is saved' };
    const write = { id: 'save', store: 'server', failures: ['full'] };
    const kinds = changed(
      { [A]: prices({ rules: [taxRule], cases: { 'R:tax': same } }) },
      { [A]: prices({ writes: [write], cases: { 'W:save:full': same } }) },
    );
    const net = (id, states) =>
      prices({ dependencies: [{ id, states }], cases: {} });
    const order = changed(
      { [A]: net('net', ['on', 'off']) },
      { [A]: net('link', ['off', 'on']) },
    );
    const ruled = (one, two) =>
      prices({
        rules: [one, two].map(([id, ears]) => ({ id, ears })),
        cases: Object.fromEntries(
          [one, two].map(([id, , sees]) => [`R:${id}`, { sees }]),
        ),
      });
    const [add, show] = ['THE app SHALL add', 'THE app SHALL show'];
    const closest = changed(
      { [A]: ruled(['one', add, 'a total'], ['two', show, 'a total']) },
      { [A]: ruled(['three', show, 'a total'], ['four', add, 'a sum']) },
    );
    expect({
      kinds: kinds.out,
      order: order.out,
      closest: closest.out,
    }).toEqual({
      kinds: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(kinds.made, ['W:save:full']),
          '1 of 1 done features had escapes',
        ],
      },
      order: NO_ESCAPES,
      closest: NO_ESCAPES,
    });
  }, 60000);

  it('[R:closes] a rule added to a spec that was done and is building again is named', () => {
    const repo = makeRepo();
    const open = { status: 'building' };
    repo.commit('prices is done', { [A]: named('prices', [baseRule]) });
    repo.commit('prices is reopened', {
      [A]: named('prices', [baseRule], open),
    });
    repo.git('checkout', '-q', '-b', 'work');
    write(repo.root, A, named('prices', [baseRule, feeRule], open));
    expect(seen(stats(repo.root, '--base', 'main'))).toEqual({
      status: 0,
      lines: [
        'This change closes an escape in prices: R:fee',
        '0 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:unreadable] the files stand in order of name, and one that was never readable is still named', () => {
    const repo = makeRepo();
    repo.commit('b breaks', { [A]: prices(), [B]: '{' });
    repo.commit('a breaks', { [A]: '{' });
    const only = makeRepo();
    only.commit('the only spec is broken', { [A]: '{' });
    expect({
      two: seen(stats(repo.root, '--base', 'main')),
      only: seen(stats(only.root, '--base', 'main')),
    }).toEqual({
      two: {
        status: 0,
        lines: [
          '1 version of a.json could not be read',
          '1 version of b.json could not be read',
          '0 of 1 done features had escapes',
        ],
      },
      only: {
        status: 0,
        lines: [
          '1 version of a.json could not be read',
          '0 of 0 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:count] a done spec deleted by the renaming commit was there, one deleted before it was not', () => {
    const draft = { status: 'building' };
    const bothDone = changed(
      {
        [A]: named('prices', [baseRule]),
        [B]: named('pricing', [totalRule, feeRule]),
      },
      { [A]: named('pricing', [baseRule, feeRule]), [B]: null },
    );
    const draftOntoDone = changed(
      {
        [A]: named('pricing', [baseRule]),
        [B]: named('draft', [totalRule], draft),
      },
      { [A]: null, [B]: named('pricing', [totalRule], draft) },
    );
    const repo = makeRepo();
    repo.commit('both are done', {
      [A]: named('prices', [baseRule]),
      [B]: named('pricing', [totalRule, feeRule]),
    });
    repo.commit('pricing is deleted', { [B]: null });
    const renamed = repo.commit('prices becomes pricing', {
      [A]: named('pricing', [baseRule, feeRule]),
    });
    expect({
      bothDone: bothDone.out,
      draftOntoDone: draftOntoDone.out,
      deletedBefore: seen(stats(repo.root, '--base', 'main')),
    }).toEqual({
      bothDone: NO_ESCAPES,
      draftOntoDone: NO_ESCAPES,
      deletedBefore: {
        status: 0,
        lines: [
          'pricing: 1 escape since it was done',
          lineOf(renamed, ['R:fee']),
          '1 of 1 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:count] a done spec that moves, or splits into two names, hides no new case', () => {
    const X = 'spec/features/x.json';
    const draft = { status: 'building' };
    const moved = changed(
      {
        [A]: named('prices', [baseRule]),
        [X]: named('extras', [feeRule], draft),
      },
      {
        [A]: null,
        [B]: named('prices', [baseRule]),
        [X]: named('prices', [feeRule], draft),
      },
    );
    const split = changed(
      { [A]: named('prices', [baseRule]), [B]: named('prices', [totalRule]) },
      {
        [A]: named('left', [baseRule]),
        [B]: named('right', [totalRule, feeRule]),
      },
    );
    expect({ moved: moved.out, split: split.out }).toEqual({
      moved: {
        status: 0,
        lines: [
          'prices: 1 escape since it was done',
          lineOf(moved.made, ['R:fee']),
          '1 of 1 done features had escapes',
        ],
      },
      split: {
        status: 0,
        lines: [
          'right: 1 escape since it was done',
          lineOf(split.made, ['R:fee']),
          '1 of 2 done features had escapes',
        ],
      },
    });
  }, 60000);

  it('[R:added] a new state counts although another dependency with the same states is gone', () => {
    const on = (...dependencies) =>
      prices({
        dependencies: dependencies.map(([id, ...states]) => ({ id, states })),
        cases: {},
      });
    const grown = changed(
      { [A]: on(['net', 'on', 'off', 'slow'], ['cache', 'on', 'off']) },
      { [A]: on(['cache', 'on', 'off', 'slow']) },
    );
    expect(grown.out).toEqual({
      status: 0,
      lines: [
        'prices: 1 escape since it was done',
        lineOf(grown.made, ['D:cache=slow']),
        '1 of 1 done features had escapes',
      ],
    });
  }, 60000);

  it('[R:json] a folder git cannot place is told as JSON', () => {
    const bare = tempFolder('attest-escapes-bare-');
    git(bare, 'init', '--bare', '-q', '.');
    const run = (...args) =>
      spawnSync(process.execPath, [CLI, 'stats', '--base', 'main', ...args], {
        cwd: bare,
        encoding: 'utf8',
      });
    const reason =
      'NO PROJECT: git could not name the top folder (fatal: this operation must be run in a work tree); fix that or pass --root <folder>';
    const told = ({ status, stdout, stderr }) => ({ status, stdout, stderr });
    const json = run('--json');
    expect({
      json: {
        status: json.status,
        stderr: json.stderr,
        body: withoutLedger(JSON.parse(json.stdout)),
      },
      text: told(run()),
    }).toEqual({
      json: {
        status: 1,
        stderr: '',
        body: {
          schema: 1,
          since: null,
          escapes: { counted: false, base: 'main', reason },
        },
      },
      text: { status: 1, stdout: `${reason}\n`, stderr: '' },
    });
  }, 60000);
});
