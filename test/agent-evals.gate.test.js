const { join } = require('path');
const { baseSpec } = require('./support/gateRepo');
const {
  JUDGE_PROMPT,
  EVAL_KEY,
  JUDGE_PROMPT_TEXT,
  OTHER_KEY,
  RULE1,
  RULE2,
  attestLines,
  bad,
  copyRepo,
  evalRepo,
  failedRun,
  fakeAgent,
  good,
  judgeCase,
  judgeSuite,
  otherLines,
  passedRun,
  scratch,
  hmacSign,
  sign,
  times,
} = require('./support/evals');

jest.setTimeout(600000);

const NE = 'NOT EVALUATED s: no signed eval result; run attest eval --suite s';
const stale = (what) =>
  `STALE EVAL s: ${what} changed since the eval ran; run attest eval --suite s`;
const REMOVALS = [
  { name: 'r1', case: 'c', text: RULE1 },
  { name: 'r2', case: 'd', text: RULE2 },
];
const BAD_REASON = 'R:x: mismatch, labelled match';
const SPEC = JSON.stringify(baseSpec(), null, 2);

// Does the task right only while the prompt holds both rules, so every removal is caught.
const bothRules = () => [
  {
    ifPrompt: RULE1,
    then: [{ ifPrompt: RULE2, then: good(), else: bad() }],
    else: bad(),
  },
];

const fixture = {};
beforeAll(() => {
  const agent = fakeAgent({ otherwise: bothRules() });
  const repo = evalRepo({
    agent,
    config: { requireEvals: ['s'], drafts: ['daily-recap'] },
    files: {
      [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT,
      'spec/features/daily-recap.json': SPEC,
    },
    suites: {
      s: {
        suite: judgeSuite({ runs: 5, pass: 4, removals: REMOVALS }),
        cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
      },
    },
  });
  fixture.agent = agent;
  fixture.repo = repo;
  fixture.setup = {
    eval: repo.eval([], { signed: true }),
    sabotage: repo.eval(['--sabotage'], { signed: true }),
  };
  fixture.pristine = repo.signedResults();
  // What this gate prints for the same repo with no eval suites required: the lines eval adds to.
  const plain = copyRepo(repo);
  plain.config({ drafts: ['daily-recap'] });
  fixture.baseline = {
    plain: plain.gate([]).lines,
    merge: plain.gate(['--merge']).lines,
  };
});

const SETUP = {
  eval: { status: 0, lines: [] },
  sabotage: { status: 0, lines: [] },
};
// A gate holds no secret: setting any key variable changes nothing it says.
const KEY_ENV = {
  env: {
    ATTEST_EVAL_KEY: EVAL_KEY.privateKey,
    ATTEST_EVAL_KEY_FILE: '/nonexistent',
    ATTEST_RECEIPT_KEY: 'receipt-key',
  },
};
const both = (repo, opts) => {
  const split = (out) => ({
    status: out.status,
    eval: attestLines(out.lines),
    other: otherLines(out.lines),
  });
  return {
    plain: split(repo.gate([], opts)),
    merge: split(repo.gate(['--merge'], opts)),
  };
};
// The gate prints the eval lines in both modes and fails only a merge on them.
const expectBoth = (evalLines) => ({
  plain: { status: 0, eval: evalLines, other: fixture.baseline.plain },
  merge: {
    status: evalLines.length ? 1 : 0,
    eval: evalLines,
    other: fixture.baseline.merge,
  },
});
const signedWith = (suites, pair = EVAL_KEY) => ({
  suites,
  sig: sign(suites, pair),
});
// The pristine signed result with its single suite entry changed, signed again.
const edited = (change) => {
  const suites = JSON.parse(JSON.stringify(fixture.pristine?.suites ?? []));
  if (suites[0]) change(suites[0]);
  return signedWith(suites);
};
const caseAt = (entry, name) => entry.cases.find((c) => c.case === name);
const removalAt = (entry, name) =>
  entry.removals.find((r) => r.removal === name);

describe('the gate reads the signed eval results for every suite requireEvals lists', () => {
  test('with a current signed result where every case passed and every removal was caught, gate and gate --merge pass with no eval line', () => {
    const repo = copyRepo(fixture.repo);
    expect({ setup: fixture.setup, gate: both(repo) }).toEqual({
      setup: SETUP,
      gate: expectBoth([]),
    });
  });

  test('NOT EVALUATED s when evals/results.json is missing, not JSON, unsigned, signed with another Ed25519 key or with an HMAC made with the receipt key, holds no list of suites or a misshapen entry', () => {
    const rows = [
      ['missing', (r) => r.remove('evals/results.json')],
      ['not JSON', (r) => r.writeResults('not json')],
      ['unsigned', (r) => r.writeResults({ suites: fixture.pristine?.suites })],
      [
        'another key',
        (r) => r.writeResults(signedWith(fixture.pristine?.suites, OTHER_KEY)),
      ],
      [
        'receipt key HMAC',
        (r) =>
          r.writeResults({
            suites: fixture.pristine?.suites,
            sig: hmacSign(fixture.pristine?.suites),
          }),
      ],
      ['no list', (r) => r.writeResults(signedWith({}))],
      [
        'misshapen',
        (r) =>
          r.writeResults(
            edited((s) => {
              caseAt(s, 'c').runs = [passedRun()];
            }),
          ),
      ],
    ];
    const seen = rows.map(([name, change]) => {
      const repo = copyRepo(fixture.repo);
      change(repo);
      return [name, both(repo)];
    });
    const keyed = rows.map(([name, change]) => {
      const repo = copyRepo(fixture.repo);
      change(repo);
      return [name, both(repo, KEY_ENV)];
    });
    expect({ setup: fixture.setup, seen, keyed }).toEqual({
      setup: SETUP,
      seen: rows.map(([name]) => [name, expectBoth([NE])]),
      keyed: rows.map(([name]) => [name, expectBoth([NE])]),
    });
  });

  test('STALE EVAL names the first changed input: a case file, the prompt, a file added or deleted under the suite, evals in attest.json or attest eval code; it hides the per case lines, and an unrelated file changes nothing', () => {
    const rows = [
      [
        'case file',
        (r) =>
          r.put(
            'evals/s/c/case.json',
            JSON.stringify(judgeCase('s', 'c').json),
          ),
        [stale('evals/s/c/case.json')],
      ],
      [
        'prompt',
        (r) => r.put(JUDGE_PROMPT, `${JUDGE_PROMPT_TEXT}More.\n`),
        [stale(JUDGE_PROMPT)],
      ],
      [
        'added',
        (r) => r.put('evals/s/notes.md', 'why these cases\n'),
        [stale('evals/s/notes.md')],
      ],
      [
        'deleted',
        (r) => r.remove('evals/s/d/repo/home.spec.js'),
        [stale('evals/s/d/repo/home.spec.js')],
      ],
      [
        'stub agent',
        (r) =>
          r.config({
            requireEvals: ['s'],
            drafts: ['daily-recap'],
            evals: { agent: ['node', '-e', 'process.stdout.write("{}")'] },
          }),
        [stale('evals in attest.json')],
      ],
      [
        'env',
        (r) =>
          r.config({
            requireEvals: ['s'],
            drafts: ['daily-recap'],
            evals: { agent: fixture.agent.command, env: ['EVAL_MODEL_KEY'] },
          }),
        [stale('evals in attest.json')],
      ],
      [
        'attest code',
        (r) =>
          r.writeResults(
            edited((s) => {
              s.stamp['attest#core/eval.mjs'] = '0'.repeat(64);
            }),
          ),
        [
          "STALE EVAL s: attest's eval code changed since the eval ran; run attest eval --suite s",
        ],
      ],
      [
        'first in order',
        (r) => {
          r.put(JUDGE_PROMPT, `${JUDGE_PROMPT_TEXT}More.\n`);
          r.put(
            'evals/s/d/case.json',
            JSON.stringify(judgeCase('s', 'd').json),
          );
        },
        [stale('evals/s/d/case.json')],
      ],
      [
        'stale hides failed',
        (r) => {
          r.writeResults(
            edited((s) => {
              Object.assign(caseAt(s, 'c'), {
                verdict: 'failed',
                passed: 3,
                runs: [
                  ...times(3, passedRun()),
                  ...times(2, failedRun(BAD_REASON)),
                ],
              });
            }),
          );
          r.put(JUDGE_PROMPT, `${JUDGE_PROMPT_TEXT}More.\n`);
        },
        [stale(JUDGE_PROMPT)],
      ],
      ['unrelated', (r) => r.put('README.md', '# Edited\n'), []],
    ];
    const seen = rows.map(([name, change]) => {
      const repo = copyRepo(fixture.repo);
      change(repo);
      return [name, both(repo)];
    });
    expect({ setup: fixture.setup, seen }).toEqual({
      setup: SETUP,
      seen: rows.map(([name, , lines]) => [name, expectBoth(lines)]),
    });
  });

  test('a change to any other file of attest prints EVAL DUE and passes, a failed case still fails beside it, and a new version of attest prints STALE EVAL', () => {
    const DUE =
      "EVAL DUE s: attest's code changed since the eval ran; run attest eval --suite s before the next release";
    const EVAL_CODE = stale("attest's eval code");
    const VERSION = stale("attest's version");
    const FAILED = 'EVAL FAILED s c: 3 of 5 runs passed (needs 4)';
    const zeros = '0'.repeat(64);
    const rows = [
      {
        name: 'core/next.mjs',
        keys: ['attest#core/next.mjs'],
        lines: [DUE],
        status: 0,
      },
      { name: 'cli.mjs', keys: ['attest#cli.mjs'], lines: [DUE], status: 0 },
      {
        name: 'package-lock.json',
        keys: ['attest#package-lock.json'],
        lines: [DUE],
        status: 0,
      },
      {
        name: 'adapters/jest/setup.js',
        keys: ['attest#adapters/jest/setup.js'],
        lines: [DUE],
        status: 0,
      },
      {
        name: 'core/next.mjs and a failed case',
        keys: ['attest#core/next.mjs'],
        change: (s) =>
          Object.assign(caseAt(s, 'c'), {
            verdict: 'failed',
            passed: 3,
            runs: [
              ...times(3, passedRun()),
              ...times(2, failedRun(BAD_REASON)),
            ],
          }),
        lines: [DUE, FAILED],
        status: 1,
      },
      {
        name: 'core/eval.mjs',
        keys: ['attest#core/eval.mjs'],
        lines: [EVAL_CODE],
        status: 1,
      },
      {
        name: 'packages/attest-evals/run.mjs',
        keys: ['attest#packages/attest-evals/run.mjs'],
        lines: [EVAL_CODE],
        status: 1,
      },
      {
        name: 'defaults/hostile-axes.json',
        keys: ['attest#defaults/hostile-axes.json'],
        lines: [EVAL_CODE],
        status: 1,
      },
      {
        name: 'package.json',
        keys: ['attest#package.json'],
        lines: [VERSION],
        status: 1,
      },
      {
        name: 'added VERSION',
        keys: ['attest#VERSION'],
        lines: [VERSION],
        status: 1,
      },
      {
        name: 'core/adapter.mjs and core/eval.mjs',
        keys: ['attest#core/adapter.mjs', 'attest#core/eval.mjs'],
        lines: [EVAL_CODE],
        status: 1,
      },
    ];
    const recorded = fixture.pristine?.suites?.[0]?.stamp ?? {};
    const missing = rows
      .flatMap(({ keys }) => keys)
      .filter((key) => key !== 'attest#VERSION' && !(key in recorded));
    const seen = rows.map(({ name, keys, change }) => {
      const repo = copyRepo(fixture.repo);
      repo.writeResults(
        edited((s) => {
          for (const key of keys) s.stamp[key] = zeros;
          if (change) change(s);
        }),
      );
      return [name, both(repo)];
    });
    expect({ setup: fixture.setup, missing, seen }).toEqual({
      setup: SETUP,
      missing: [],
      seen: rows.map(({ name, lines, status }) => [
        name,
        {
          plain: { status: 0, eval: lines, other: fixture.baseline.plain },
          merge: { status, eval: lines, other: fixture.baseline.merge },
        },
      ]),
    });
  });

  test('per case and removal: a missing case prints NOT EVALUATED, a failed case EVAL FAILED, a survived removal and a missing or not run removal their PROMPT SABOTAGE lines, in case then removal name order', () => {
    const failed = (entry, name) =>
      Object.assign(caseAt(entry, name), {
        verdict: 'failed',
        passed: 3,
        runs: [...times(3, passedRun()), ...times(2, failedRun(BAD_REASON))],
      });
    const survived = (entry, name) =>
      Object.assign(removalAt(entry, name), {
        verdict: 'survived',
        passed: 5,
        runs: times(5, passedRun()),
      });
    const dropCase = (entry, name) => {
      entry.cases = entry.cases.filter((c) => c.case !== name);
    };
    const dropRemoval = (entry, name) => {
      entry.removals = entry.removals.filter((r) => r.removal !== name);
    };
    const notRunRemoval = (entry, name) =>
      Object.assign(removalAt(entry, name), {
        verdict: 'not run',
        passed: 2,
        runs: [
          ...times(2, passedRun()),
          ...times(3, {
            verdict: 'failed',
            reason: 'not run: budget of $10.00 reached',
            seconds: 0,
            usage: null,
          }),
        ],
      });
    const NE_C =
      'NOT EVALUATED s c: no signed eval result; run attest eval --suite s --case c';
    const NE_D =
      'NOT EVALUATED s d: no signed eval result; run attest eval --suite s --case d';
    const FAILED = (n) => `EVAL FAILED s ${n}: 3 of 5 runs passed (needs 4)`;
    const SURVIVED =
      'PROMPT SABOTAGE SURVIVED s r1: 5 of 5 runs passed with the text removed';
    const NOT_RUN =
      'PROMPT SABOTAGE NOT RUN s r2: run attest eval --sabotage --suite s';
    const rows = [
      ['case missing', (s) => dropCase(s, 'c'), [NE_C]],
      ['case failed', (s) => failed(s, 'c'), [FAILED('c')]],
      ['removal survived', (s) => survived(s, 'r1'), [SURVIVED]],
      ['removal missing', (s) => dropRemoval(s, 'r2'), [NOT_RUN]],
      ['removal not run', (s) => notRunRemoval(s, 'r2'), [NOT_RUN]],
      [
        'removals only',
        (s) => {
          s.cases = [];
        },
        [NE_C, NE_D],
      ],
      [
        'all at once',
        (s) => {
          dropRemoval(s, 'r2');
          survived(s, 'r1');
          failed(s, 'd');
          dropCase(s, 'c');
        },
        [NE_C, FAILED('d'), SURVIVED, NOT_RUN],
      ],
    ];
    const seen = rows.map(([name, change]) => {
      const repo = copyRepo(fixture.repo);
      repo.writeResults(edited(change));
      return [name, both(repo)];
    });
    expect({ setup: fixture.setup, seen }).toEqual({
      setup: SETUP,
      seen: rows.map(([name, , lines]) => [name, expectBoth(lines)]),
    });
  });

  test('with no evals.publicKey in attest.json gate --merge prints NOT EVALUATED naming the missing key, never a pass, for a correctly signed file, an unsigned one and none, and a plain gate prints it without failing', () => {
    const NO_KEY = 'NOT EVALUATED s: attest.json names no evals.publicKey';
    const rows = [
      ['signed', (r) => r.writeResults(signedWith(fixture.pristine?.suites))],
      ['unsigned', (r) => r.writeResults({ suites: fixture.pristine?.suites })],
      ['none', (r) => r.remove('evals/results.json')],
    ];
    const seen = rows.map(([name, change]) => {
      const repo = copyRepo(fixture.repo);
      change(repo);
      const config = JSON.parse(repo.read('attest.json'));
      delete config.evals.publicKey;
      repo.put('attest.json', JSON.stringify(config));
      return [name, both(repo)];
    });
    expect({ setup: fixture.setup, seen }).toEqual({
      setup: SETUP,
      seen: rows.map(([name]) => [name, expectBoth([NO_KEY])]),
    });
  });

  test('a result signed at the owner Mac passes the merge gate holding only evals.publicKey, one verdict edited by hand voids it with NOT EVALUATED, a changed prompt makes it STALE EVAL, and an unsigned file never passes', () => {
    const handEdited = edited((s) => {
      Object.assign(caseAt(s, 'c'), {
        verdict: 'failed',
        passed: 0,
        runs: times(5, failedRun(BAD_REASON)),
      });
    });
    const flipped = JSON.parse(JSON.stringify(handEdited));
    if (flipped.suites?.[0])
      caseAt(flipped.suites[0], 'c').runs[0] = passedRun();
    const rows = [
      ['signed and current', () => {}, []],
      [
        'one verdict changed by hand',
        (r) => r.writeResults({ suites: flipped.suites, sig: handEdited.sig }),
        [NE],
      ],
      [
        'prompt edited after signing',
        (r) => r.put(JUDGE_PROMPT, `${JUDGE_PROMPT_TEXT}More.\n`),
        [stale(JUDGE_PROMPT)],
      ],
      [
        'unsigned with current stamps',
        (r) => r.writeResults({ suites: fixture.pristine?.suites }),
        [NE],
      ],
    ];
    const seen = rows.map(([name, change]) => {
      const repo = copyRepo(fixture.repo);
      change(repo);
      return [name, both(repo)];
    });
    expect({ setup: fixture.setup, seen }).toEqual({
      setup: SETUP,
      seen: rows.map(([name, , lines]) => [name, expectBoth(lines)]),
    });
  });

  test('gate run from a subfolder or from another folder with --root, with options in any order, reads the same evals/results.json and prints the same lines with the same exit status', () => {
    const repo = copyRepo(fixture.repo);
    repo.writeResults(
      edited((s) => {
        Object.assign(caseAt(s, 'c'), {
          verdict: 'failed',
          passed: 3,
          runs: [...times(3, passedRun()), ...times(2, failedRun(BAD_REASON))],
        });
      }),
    );
    const elsewhere = scratch('eval-elsewhere-');
    const runs = {
      root: repo.gate(['--merge']),
      subfolder: repo.gate(['--merge'], {
        cwd: join(repo.dir, 'evals', 's'),
      }),
      withRoot: repo.gate(['--merge', '--root', repo.dir], {
        cwd: elsewhere,
      }),
      rootFirst: repo.run(['--root', repo.dir, 'gate', '--merge'], {
        cwd: elsewhere,
      }),
    };
    const split = (out) => ({
      status: out.status,
      eval: attestLines(out.lines),
      other: otherLines(out.lines),
    });
    const want = {
      status: 1,
      eval: ['EVAL FAILED s c: 3 of 5 runs passed (needs 4)'],
      other: fixture.baseline.merge,
    };
    expect({
      setup: fixture.setup,
      seen: Object.fromEntries(
        Object.entries(runs).map(([k, v]) => [k, split(v)]),
      ),
      sameLines: Object.values(runs).every(
        (v) => JSON.stringify(v.lines) === JSON.stringify(runs.root.lines),
      ),
    }).toEqual({
      setup: SETUP,
      seen: { root: want, subfolder: want, withRoot: want, rootFirst: want },
      sameLines: true,
    });
  });
});

describe('attest.json eval settings on the gate', () => {
  test('gate and gate --merge refuse a bad requireEvals, evals or evals.env with exactly its INVALID attest.json line', () => {
    const agent = fakeAgent({ otherwise: good() });
    const repo = evalRepo({
      agent,
      files: { [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT },
      suites: {
        s: {
          suite: judgeSuite({ removals: [REMOVALS[0]] }),
          cases: { c: judgeCase('s', 'c') },
        },
      },
    });
    const rows = [
      [{ requireEvals: 's' }, 'requireEvals must be a list of suite names'],
      [
        { requireEvals: ['ghost'] },
        'requireEvals names ghost, which has no evals/ghost/suite.json',
      ],
      [{ evals: [] }, 'evals must be an object with agent and env'],
      [
        { evals: { agent: agent.command, env: 'EVAL_MODEL_KEY' } },
        'evals.env must be a list of variable names',
      ],
      [
        { evals: { agent: agent.command, env: ['ATTEST_RECEIPT_KEY'] } },
        'evals.env may not name the receipt key',
      ],
      [
        { evals: { agent: agent.command, env: ['ATTEST_RECEIPT_KEY_FILE'] } },
        'evals.env may not name the receipt key',
      ],
      [
        { evals: { agent: agent.command, env: ['ATTEST_EVAL_KEY'] } },
        'evals.env may not name the eval key',
      ],
      [
        { evals: { agent: agent.command, env: ['ATTEST_EVAL_KEY_FILE'] } },
        'evals.env may not name the eval key',
      ],
    ];
    const seen = rows.map(([config]) => {
      repo.config({ evals: { agent: agent.command }, ...config });
      return { plain: repo.gate([]), merge: repo.gate(['--merge']) };
    });
    repo.config({
      requireEvals: ['s'],
      evals: { agent: agent.command, env: ['EVAL_MODEL_KEY'] },
    });
    const gate = repo.gate([]);
    const accepted = { status: gate.status, lines: [...gate.lines].sort() };
    expect({ seen, accepted }).toEqual({
      seen: rows.map(([, problem]) => ({
        plain: { status: 1, lines: [`INVALID attest.json: ${problem}`] },
        merge: { status: 1, lines: [`INVALID attest.json: ${problem}`] },
      })),
      accepted: {
        status: 0,
        lines: [NE, 'no specs in spec/features'].sort(),
      },
    });
  });
});

describe('gate --base names every eval weakening', () => {
  const base = () => {
    const agent = fakeAgent({ otherwise: good() });
    const config = { requireEvals: ['s'], evals: { agent: agent.command } };
    const repo = evalRepo({
      agent,
      config,
      files: { [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT },
      suites: {
        s: {
          suite: judgeSuite({ runs: 5, pass: 4, removals: REMOVALS }),
          cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
        },
      },
    });
    const sha = repo.git('rev-parse', 'HEAD');
    const suite = (over) =>
      repo.put(
        'evals/s/suite.json',
        JSON.stringify(
          judgeSuite({ runs: 5, pass: 4, removals: REMOVALS, ...over }),
        ),
      );
    const check = (change) => {
      repo.git('checkout', '-q', '--', '.');
      repo.git('clean', '-fdq');
      change();
      const out = repo.gate(['--base', sha]);
      return {
        status: out.status,
        weakened: out.lines.filter((l) => l.startsWith('WEAKENED')),
        rest: out.lines.filter((l) => !l.startsWith('WEAKENED')).sort(),
      };
    };
    return { agent, config, repo, suite, check };
  };
  const REST = [NE, 'no specs in spec/features'].sort();

  test('against a base commit each eval weakening prints its WEAKENED line: requireEvals dropped, evals.agent changed, suite removed, runs or pass lowered, more allowed failures, model, grader, case removed, case answers changed, removal removed or changed', () => {
    const { agent, config, repo, suite, check } = base();
    const rows = [
      [
        () => repo.config({ ...config, requireEvals: [] }),
        ['WEAKENED attest.json: requireEvals dropped s'],
        ['no specs in spec/features'],
      ],
      [
        () =>
          repo.config({
            ...config,
            evals: { agent: [...agent.command, '--quick'] },
          }),
        ['WEAKENED attest.json: evals.agent changed'],
        REST,
      ],
      [
        () => {
          repo.config({ ...config, requireEvals: [] });
          repo.remove('evals/s');
        },
        [
          'WEAKENED attest.json: requireEvals dropped s',
          'WEAKENED evals s: suite removed',
        ],
        ['no specs in spec/features'],
      ],
      [
        () => suite({ pass: 3 }),
        [
          'WEAKENED evals s: pass 4 to 3',
          'WEAKENED evals s: allowed failures 1 to 2',
        ],
        REST,
      ],
      [
        () => suite({ runs: 4, pass: 3 }),
        ['WEAKENED evals s: runs 5 to 4', 'WEAKENED evals s: pass 4 to 3'],
        REST,
      ],
      [
        () => suite({ runs: 6 }),
        ['WEAKENED evals s: allowed failures 1 to 2'],
        REST,
      ],
      [
        () => suite({ model: 'model-b' }),
        ['WEAKENED evals s: model model-a to model-b'],
        REST,
      ],
      [
        () => suite({ grader: 'planted-gap' }),
        ['WEAKENED evals s: grader labelled-verdicts to planted-gap'],
        REST,
      ],
      [
        () => {
          repo.remove('evals/s/d');
          suite({ removals: [REMOVALS[0]] });
        },
        [
          'WEAKENED evals s: case d removed',
          'WEAKENED evals s: removal r2 removed',
        ],
        REST,
      ],
      [
        () =>
          repo.put(
            'evals/s/c/case.json',
            JSON.stringify(
              judgeCase('s', 'c', {
                labels: { 'R:x': 'match', 'R:y': 'partial' },
              }).json,
            ),
          ),
        ['WEAKENED evals s: case c answers changed'],
        REST,
      ],
      [
        () => suite({ removals: [REMOVALS[0]] }),
        ['WEAKENED evals s: removal r2 removed'],
        REST,
      ],
      [
        () => suite({ removals: [{ ...REMOVALS[0], case: 'd' }, REMOVALS[1]] }),
        ['WEAKENED evals s: removal r1 changed'],
        REST,
      ],
    ];
    const seen = rows.map(([change]) => check(change));
    expect(seen).toEqual(
      rows.map(([, weakened, rest]) => ({ status: 1, weakened, rest })),
    );
  });

  test('gate --base prints WEAKENED attest.json: evals.publicKey changed when the key is added, removed or different, never for the same key or another change in attest.json, and merge fails on it until a person accepts it and the owner label is on', () => {
    const LINE = 'WEAKENED attest.json: evals.publicKey changed';
    const { agent, config, repo } = base();
    const sha = repo.git('rev-parse', 'HEAD');
    const keyLines = (out) => out.lines.filter((l) => l === LINE);
    const reset = () => {
      repo.git('checkout', '-q', '--', '.');
      repo.git('clean', '-fdq');
    };
    const head = (evals) =>
      repo.put('attest.json', JSON.stringify({ ...config, evals }));
    const rows = {
      another: () =>
        head({ agent: agent.command, publicKey: OTHER_KEY.publicKey }),
      dropped: () => head({ agent: agent.command }),
      same: () => head({ agent: agent.command, publicKey: EVAL_KEY.publicKey }),
      elsewhere: () =>
        repo.put(
          'attest.json',
          JSON.stringify({
            ...config,
            evals: { ...config.evals, publicKey: EVAL_KEY.publicKey },
            recorders: ['test/x.test.js'],
          }),
        ),
    };
    const seen = Object.fromEntries(
      Object.entries(rows).map(([name, change]) => {
        reset();
        change();
        return [name, keyLines(repo.gate(['--base', sha]))];
      }),
    );
    reset();
    head({ agent: agent.command });
    const noKeyBase = repo.commit('no key at the base');
    head({ agent: agent.command, publicKey: EVAL_KEY.publicKey });
    const added = keyLines(repo.gate(['--base', noKeyBase]));
    reset();
    rows.another();
    const merge = repo.gate(['--merge', '--base', sha]);
    repo.put(
      'spec/weakened.json',
      JSON.stringify({ accepted: [{ line: LINE, why: 'a new signing key' }] }),
    );
    const listed = repo.gate(['--merge', '--base', sha]);
    const labelled = repo.gate(['--merge', '--base', sha, '--accept-new']);
    expect({
      seen,
      added,
      mergeFails: [merge.status, merge.lines.includes(LINE)],
      listedHeldBack: [
        listed.status,
        listed.lines.some((l) => l.startsWith(`NEW ACCEPTANCE ${LINE}`)),
      ],
      labelled: labelled.lines.filter(
        (l) => l.includes('publicKey') && /^(WEAKENED|NEW ACCEPTANCE)/.test(l),
      ),
    }).toEqual({
      seen: { another: [LINE], dropped: [LINE], same: [], elsewhere: [] },
      added: [LINE],
      mergeFails: [1, true],
      listedHeldBack: [1, true],
      labelled: [],
    });
  });

  test('raising runs and pass together, changing maxCostUsd or timeoutSeconds, or editing a file inside a case repo prints no WEAKENED line', () => {
    const { repo, suite, check } = base();
    const rows = [
      () => suite({ runs: 10, pass: 9 }),
      () => suite({ runs: 6, pass: 5 }),
      () => suite({ maxCostUsd: 2, timeoutSeconds: 5 }),
      () => repo.put('evals/s/c/repo/home.spec.js', '// a comment\n'),
    ];
    expect(rows.map(check)).toEqual(
      rows.map(() => ({ status: 0, weakened: [], rest: REST })),
    );
  });
});
