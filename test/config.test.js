const {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const {
  DEFAULT_AXIS_IDS,
  MOBILE_CONFIG,
  RECORDER,
  runCli,
  sha1,
  write,
} = require('./support/repo');
const {
  ALL_IDS,
  BASE_IDS,
  baseSpec,
  gateRepo,
  provenBy,
} = require('./support/gateRepo');

const TITLE = 'last week shows';
const UNIT = `home.test.ts > ${TITLE}`;
const call = `globalThis.${RECORDER}('screen');\n`;

describe('a repo with no attest.json gets the spec-only gate', () => {
  let repo;

  beforeEach(() => {
    repo = gateRepo();
    repo.put('home.test.ts', `test('${TITLE}', () => {});\n`, [
      { title: TITLE },
    ]);
    repo.put('lib/streaks.ts', 'export function streaksVisible() {}\n');
  });

  afterEach(() => repo.cleanup());

  it('passes a T2 spec proven only by unit tests, which mobile rules would call the wrong layer', () => {
    repo.writeSpec(
      baseSpec({ status: 'building', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    const plain = repo.run('gate');
    repo.put('attest.json', JSON.stringify(MOBILE_CONFIG));
    const mobile = repo.run('gate');
    expect({ plain, mobile }).toEqual({
      plain: { status: 0, lines: ['daily-recap: 11 cases covered, 0 waived'] },
      mobile: {
        status: 1,
        lines: [
          'WRONG LAYER daily-recap R:R1: needs a test beyond a unit test',
          'WRONG LAYER daily-recap F:dailyRecap@home:loaded: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap F:dailyRecap@home:failed: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap W:snoozeForToday:refused: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap X:unknown-state: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap X:two-writers: needs a database proof (supabase/tests or test/db) or an invariant test (test/invariants)',
          'WRONG LAYER daily-recap X:offline-interrupted: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap X:many-screens: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap X:day-boundary: needs an invariant test (test/invariants) or a database proof (supabase/tests or test/db)',
          'WRONG LAYER daily-recap X:release-config: needs a release config test (test/release)',
          'WRONG LAYER daily-recap X:not-stored: needs a screen test (test/flows or .maestro)',
        ],
      },
    });
  });

  it('passes a T4 spec with no journey and no database proof, since no layer is required anywhere', () => {
    repo.writeSpec(
      baseSpec({
        tier: 'T4',
        status: 'building',
        cases: provenBy(ALL_IDS, [UNIT]),
      }),
    );
    expect(repo.run('gate')).toEqual({
      status: 0,
      lines: ['daily-recap: 11 cases covered, 0 waived'],
    });
  });

  it('still refuses tests that never ran, are missing, checked nothing or failed, and receipts written by hand', () => {
    repo.put('quiet.test.ts', "test('checks nothing', () => {});\n", [
      { title: 'checks nothing', assertions: 0 },
    ]);
    repo.put('red.test.ts', "test('breaks', () => {});\n", [
      { title: 'breaks', status: 'failed' },
    ]);
    repo.put('test/sneaky.test.js', `test('x', () => {\n  ${call}});\n`);
    repo.put('test/jest.setup.ts', call);
    repo.put(
      'scripts/__tests__/outside.test.js',
      `test('x', () => {\n  ${call}});\n`,
    );
    const cases = provenBy(ALL_IDS, [UNIT]);
    cases['R:R1'].tests = [`gone.test.ts > ${TITLE}`];
    cases['F:dailyRecap@home:loaded'].tests = [
      'home.test.ts > last week hides',
    ];
    cases['F:dailyRecap@home:failed'].tests = ['quiet.test.ts > checks nothing'];
    cases['W:snoozeForToday:refused'].tests = ['red.test.ts > breaks'];
    repo.writeSpec(baseSpec({ status: 'building', cases }));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        `NOT RUN daily-recap R:R1 gone.test.ts > ${TITLE}: run npm test`,
        'MISSING TEST daily-recap F:dailyRecap@home:loaded home.test.ts > last week hides',
        'NO ASSERTION daily-recap F:dailyRecap@home:failed quiet.test.ts > checks nothing',
        'FAILED TEST daily-recap W:snoozeForToday:refused red.test.ts > breaks',
        'FORGED RECEIPT test/jest.setup.ts',
        'FORGED RECEIPT test/sneaky.test.js',
      ],
    });
  });

  it('counts no Maestro or SQL file as proof, since no file proofs are configured', () => {
    repo.put('.maestro/last-week.yaml', 'appId: x\n---\n');
    repo.put(
      'supabase/tests/hide.sql',
      "select plan(1);\nselect ok(true, 'hidden for today');\n",
    );
    const cases = provenBy(ALL_IDS, [UNIT]);
    cases['R:R1'].tests = ['.maestro/last-week.yaml', 'supabase/tests/hide.sql'];
    repo.writeSpec(baseSpec({ tier: 'T1', status: 'building', cases }));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'MISSING TEST daily-recap R:R1 .maestro/last-week.yaml',
        'MISSING TEST daily-recap R:R1 supabase/tests/hide.sql',
      ],
    });
  });

  it('still fails a merge while a spec is being built', () => {
    repo.writeSpec(
      baseSpec({ status: 'building', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    expect(repo.run('gate', '--merge')).toEqual({
      status: 1,
      lines: [
        'NOT DONE daily-recap: a merge needs every spec done or still grilling',
      ],
    });
  });

  it('still judges waivers', () => {
    const cases = provenBy(ALL_IDS, [UNIT]);
    cases['X:two-writers'] = {
      waiver: { selector: 'lib/streaks.ts#streaksVisible', why: 'read only' },
    };
    cases['X:unknown-state'] = {
      waiver: { selector: 'lib/streaks.ts#streakCount', why: 'x' },
    };
    repo.writeSpec(baseSpec({ status: 'building', cases }));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'BAD WAIVER daily-recap X:unknown-state: lib/streaks.ts has no export streakCount',
      ],
    });
  });

  it('refuses an attest.json that is not JSON and judges nothing else', () => {
    repo.writeSpec(baseSpec());
    writeFileSync(join(repo.dir, 'attest.json'), '{ nope');
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: ['INVALID attest.json: not JSON'],
    });
  });
});

describe('hostile axes in a repo with no attest.json', () => {
  let repo;
  afterEach(() => repo.cleanup());

  it('uses the default axes when the repo has no axes file', () => {
    repo = gateRepo({ axes: null });
    repo.writeSpec(baseSpec());
    expect(repo.run('cases', 'spec/features/daily-recap.json')).toEqual({
      status: 0,
      lines: [...BASE_IDS, ...DEFAULT_AXIS_IDS.map((id) => `X:${id}`)],
    });
  });

  it('checks grill findings against the default axes when the repo has no axes file', () => {
    repo = gateRepo({ axes: null });
    const finding = {
      scenario: 'Two phones hide the line at once',
      missing: 'What the second phone shows',
      severity: 'high',
      routeTo: 'fable',
    };
    repo.put(
      'f.json',
      JSON.stringify({
        side: 'against',
        findings: [{ ...finding, axis: 'two-writers' }],
      }),
    );
    repo.put(
      'g.json',
      JSON.stringify({
        side: 'against',
        findings: [{ ...finding, axis: 'stale-cache' }],
      }),
    );
    expect([
      repo.run('findings', 'f.json'),
      repo.run('findings', 'g.json'),
    ]).toEqual([
      { status: 0, lines: ['1 findings valid'] },
      {
        status: 1,
        lines: ['INVALID g.json: finding 1 names an unknown axis stale-cache'],
      },
    ]);
  });

  it('accepts any axis id the repo lists, and asks no layer of it', () => {
    repo = gateRepo({
      axes: [
        { id: 'vibes', question: 'q' },
        { id: 'cost', question: 'q' },
      ],
    });
    repo.put('home.test.ts', `test('${TITLE}', () => {});\n`, [
      { title: TITLE },
    ]);
    const ids = [...BASE_IDS, 'X:vibes', 'X:cost'];
    repo.writeSpec(baseSpec());
    const cases = repo.run('cases', 'spec/features/daily-recap.json');
    repo.writeSpec(
      baseSpec({ status: 'building', cases: provenBy(ids, [UNIT]) }),
    );
    expect({ cases, gate: repo.run('gate') }).toEqual({
      cases: { status: 0, lines: ids },
      gate: { status: 0, lines: ['daily-recap: 6 cases covered, 0 waived'] },
    });
  });
});

const WEB_CONFIG = {
  tree: {
    extensions: ['ts', 'js', 'json', 'css'],
    ignore: ['spec/', 'docs/', '.receipts/', 'public/'],
  },
  recorders: ['e2e/support/recorder.ts'],
  guardRoots: ['e2e', 'src'],
  pathLayers: { 'e2e/smoke/': ['deploy'] },
  fileProofs: [],
  proofs: {
    browser: { layers: ['browser'], text: 'a browser test (e2e)' },
    api: { layers: ['api'], text: 'an api test (tests/api)' },
    apiOrBrowser: {
      layers: ['api', 'browser'],
      text: 'an api or browser test',
    },
    deploy: { layers: ['deploy'], text: 'a deploy smoke test (e2e/smoke)' },
  },
  needs: {
    rule: ['apiOrBrowser'],
    dependency: ['browser'],
    fact: { default: ['browser'], read: [] },
    write: { default: ['browser'], server: ['api'] },
    axis: { 'stale-cache': ['browser'], 'deploy-skew': ['deploy'] },
    axisServer: { 'stale-cache': ['api'] },
  },
};

const WEB_AXES = [
  { id: 'stale-cache', question: 'What does a reader see from an old cache?' },
  {
    id: 'deploy-skew',
    question: 'What breaks while old and new code both serve?',
  },
];

const WEB_IDS = [...BASE_IDS, 'X:stale-cache', 'X:deploy-skew'];

describe('a web project whose attest.json names its own layers and rules', () => {
  const API = `tests/api/hide.test.ts > ${TITLE}`;
  const BROWSER = `e2e/home.test.ts > ${TITLE}`;
  const SMOKE = `e2e/smoke/deploy.test.ts > ${TITLE}`;
  const PLAIN_E2E = `e2e/plain.test.ts > ${TITLE}`;
  const WEB_UNIT = `unit.test.ts > ${TITLE}`;
  const SCREEN = `screen.test.ts > ${TITLE}`;
  let repo;

  const proper = () => ({
    ...provenBy(['R:R1'], [API]),
    ...provenBy(
      [
        'F:dailyRecap@home:loaded',
        'F:dailyRecap@home:failed',
        'W:snoozeForToday:refused',
        'X:stale-cache',
      ],
      [BROWSER],
    ),
    ...provenBy(['X:deploy-skew'], [SMOKE]),
  });

  beforeEach(() => {
    repo = gateRepo({ config: WEB_CONFIG, axes: WEB_AXES });
    const source = `test('${TITLE}', () => {});\n`;
    repo.put('tests/api/hide.test.ts', source, [
      { title: TITLE, layers: ['api'] },
    ]);
    repo.put('e2e/home.test.ts', source, [
      { title: TITLE, layers: ['browser'] },
    ]);
    repo.put('e2e/smoke/deploy.test.ts', source, [{ title: TITLE }]);
    repo.put('e2e/plain.test.ts', source, [{ title: TITLE }]);
    repo.put('unit.test.ts', source, [{ title: TITLE }]);
    repo.put('screen.test.ts', source, [{ title: TITLE, layers: ['screen'] }]);
  });

  afterEach(() => repo.cleanup());

  it('passes a T2 spec whose cases are proven at the layers the project asks for', () => {
    repo.writeSpec(baseSpec({ status: 'building', cases: proper() }));
    expect(repo.run('gate')).toEqual({
      status: 0,
      lines: ['daily-recap: 6 cases covered, 0 waived'],
    });
  });

  it("names the missing layer in the project's own words, and a mobile layer counts for nothing", () => {
    const cases = proper();
    cases['R:R1'].tests = [WEB_UNIT];
    cases['F:dailyRecap@home:loaded'].tests = [SCREEN];
    cases['F:dailyRecap@home:failed'].tests = [API];
    cases['X:deploy-skew'].tests = [PLAIN_E2E];
    repo.writeSpec(baseSpec({ status: 'building', cases }));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'WRONG LAYER daily-recap R:R1: needs an api or browser test',
        'WRONG LAYER daily-recap F:dailyRecap@home:loaded: needs a browser test (e2e)',
        'WRONG LAYER daily-recap F:dailyRecap@home:failed: needs a browser test (e2e)',
        'WRONG LAYER daily-recap X:deploy-skew: needs a deploy smoke test (e2e/smoke)',
      ],
    });
  });

  it('asks a T3 server save and its axis for the extra proofs the project lists', () => {
    const cases = proper();
    cases['W:snoozeForToday:refused'].tests = [WEB_UNIT];
    repo.writeSpec(
      baseSpec({
        tier: 'T3',
        status: 'building',
        writes: [
          { id: 'snoozeForToday', store: 'server', failures: ['refused'] },
        ],
        cases,
      }),
    );
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'WRONG LAYER daily-recap W:snoozeForToday:refused: needs a browser test (e2e)',
        'WRONG LAYER daily-recap W:snoozeForToday:refused: needs an api test (tests/api)',
        'WRONG LAYER daily-recap X:stale-cache: needs an api test (tests/api)',
      ],
    });
  });

  it('asks a T4 spec for no journey or database proof when the project lists no top layers', () => {
    repo.writeSpec(
      baseSpec({ tier: 'T4', status: 'building', cases: proper() }),
    );
    expect(repo.run('gate')).toEqual({
      status: 0,
      lines: ['daily-recap: 6 cases covered, 0 waived'],
    });
  });

  it("asks a T4 spec for each top layer in the project's own words, and a bare layer name gets a plain line", () => {
    repo.put(
      'attest.json',
      JSON.stringify({
        ...WEB_CONFIG,
        needs: {
          ...WEB_CONFIG.needs,
          top: [
            {
              layer: 'audit',
              code: 'NO AUDIT TRAIL',
              text: 'an audit log test (tests/audit)',
            },
            'api',
          ],
        },
      }),
    );
    repo.put('tests/audit/log.test.ts', `test('${TITLE}', () => {});\n`, [
      { title: TITLE, layers: ['audit', 'api'] },
    ]);
    const cases = proper();
    cases['R:R1'].tests = [BROWSER];
    repo.writeSpec(baseSpec({ tier: 'T4', status: 'building', cases }));
    const missing = repo.run('gate');
    cases['R:R1'].tests = [`tests/audit/log.test.ts > ${TITLE}`];
    repo.writeSpec(baseSpec({ tier: 'T4', status: 'building', cases }));
    expect({ missing, shown: repo.run('gate') }).toEqual({
      missing: {
        status: 1,
        lines: [
          'NO AUDIT TRAIL daily-recap: a T4 feature needs an audit log test (tests/audit)',
          'NO API daily-recap: a T4 feature needs a api test',
        ],
      },
      shown: { status: 0, lines: ['daily-recap: 6 cases covered, 0 waived'] },
    });
  });

  it('asks nothing of a fact the project marks read, and a browser test of each dependency state', () => {
    const spec = baseSpec({
      status: 'building',
      facts: [
        {
          id: 'cached',
          kind: 'read',
          states: ['fresh', 'stale'],
          surfaces: ['home'],
        },
      ],
      dependencies: [{ id: 'online', states: ['yes', 'no'] }],
    });
    const cases = {
      ...provenBy(['R:R1'], [API]),
      ...provenBy(['F:cached@home:fresh', 'F:cached@home:stale'], [WEB_UNIT]),
      ...provenBy(['D:online=yes'], [WEB_UNIT]),
      ...provenBy(
        ['D:online=no', 'W:snoozeForToday:refused', 'X:stale-cache'],
        [BROWSER],
      ),
      ...provenBy(['X:deploy-skew'], [SMOKE]),
    };
    repo.writeSpec({ ...spec, cases });
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'WRONG LAYER daily-recap D:online=yes: needs a browser test (e2e)',
      ],
    });
  });

  it('guards only the folders the project names, and lets its own recorder through', () => {
    repo.put('e2e/sneaky.test.ts', `test('x', () => {\n  ${call}});\n`);
    repo.put('src/fake.ts', "export const out = '.receipts/receipts.json';\n");
    repo.put('e2e/support/recorder.ts', call);
    repo.put('test/jest.setup.ts', call);
    repo.put(
      'scripts/__tests__/x.test.ts',
      `test('x', () => {\n  ${call}});\n`,
    );
    repo.writeSpec(baseSpec());
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'daily-recap: grilling, 6 cases, 6 without a test',
        'FORGED RECEIPT e2e/sneaky.test.ts',
        'FORGED RECEIPT src/fake.ts',
      ],
    });
  });

  it('counts no Maestro or SQL file when the project lists no file proofs', () => {
    repo.put('.maestro/last-week.yaml', 'appId: x\n---\n');
    repo.put(
      'supabase/tests/hide.sql',
      "select plan(1);\nselect ok(true, 'hidden for today');\n",
    );
    const cases = provenBy(WEB_IDS, [WEB_UNIT]);
    cases['R:R1'].tests = ['.maestro/last-week.yaml', 'supabase/tests/hide.sql'];
    repo.writeSpec(baseSpec({ tier: 'T1', status: 'building', cases }));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'MISSING TEST daily-recap R:R1 .maestro/last-week.yaml',
        'MISSING TEST daily-recap R:R1 supabase/tests/hide.sql',
      ],
    });
  });

  it('makes receipts stale only when a file kind the project hashes changes outside its ignored folders', () => {
    repo.put('src/app.css', 'body { color: black; }\n');
    repo.put('src/view.tsx', 'export const v = 1;\n');
    repo.put('public/app.js', 'var a = 1;\n');
    repo.writeSpec(
      baseSpec({
        tier: 'T1',
        status: 'building',
        cases: provenBy(WEB_IDS, [WEB_UNIT]),
      }),
    );
    writeFileSync(join(repo.dir, 'src', 'view.tsx'), 'export const v = 2;\n');
    writeFileSync(join(repo.dir, 'public', 'app.js'), 'var a = 2;\n');
    const untouched = repo.run('gate');
    writeFileSync(join(repo.dir, 'src', 'app.css'), 'body { color: white; }\n');
    expect({ untouched, styled: repo.run('gate') }).toEqual({
      untouched: {
        status: 0,
        lines: ['daily-recap: 6 cases covered, 0 waived'],
      },
      styled: {
        status: 1,
        lines: WEB_IDS.map(
          (id) => `NOT RUN daily-recap ${id} ${WEB_UNIT}: run npm test`,
        ),
      },
    });
  });

  it.each([
    [
      'leaves out an axis the project has a rule for',
      [WEB_AXES[0]],
      'missing axis deploy-skew',
    ],
    [
      'lists an axis only the mobile config has a rule for',
      [...WEB_AXES, { id: 'unknown-state', question: 'q' }],
      'axis unknown-state has no layer rule',
    ],
    [
      'lists an axis twice',
      [...WEB_AXES, { id: 'stale-cache', question: 'again' }],
      'axis stale-cache listed twice',
    ],
  ])('refuses an axes file that %s', (_label, axes, reason) => {
    writeFileSync(
      join(repo.dir, 'spec', 'hostile-axes.json'),
      JSON.stringify(axes),
    );
    repo.writeSpec(baseSpec());
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [`INVALID spec/hostile-axes.json: ${reason}`],
    });
  });
});

describe('an attest.json with a typo', () => {
  let repo;

  beforeEach(() => {
    repo = gateRepo();
    repo.writeSpec(baseSpec());
  });

  afterEach(() => repo.cleanup());

  it.each([
    [
      'a top-level key attest does not know',
      { guardRoot: ['e2e'] },
      'unknown key guardRoot',
    ],
    [
      'a needs key attest does not know',
      { proofs: {}, needs: { axes: {} } },
      'unknown key needs.axes',
    ],
    [
      'a needs entry naming a proof that is not in proofs',
      { proofs: {}, needs: { rule: ['beyondUnit'] } },
      'needs names beyondUnit, which is not in proofs',
    ],
    [
      'a drafts entry that is not a feature name',
      { drafts: ['b', 3] },
      'drafts is not a list of feature names',
    ],
    [
      'a requireSabotage entry that is not a name',
      { requireSabotage: [true] },
      'requireSabotage is not a list of tiers or feature names',
    ],
    [
      'a signedReceipts that is not true or false',
      { signedReceipts: 'yes' },
      'signedReceipts is not true or false',
    ],
  ])('refuses %s and judges nothing else', (_label, config, reason) => {
    writeFileSync(join(repo.dir, 'attest.json'), JSON.stringify(config));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [`INVALID attest.json: ${reason}`],
    });
  });

  it('accepts every key the contract names', () => {
    writeFileSync(
      join(repo.dir, 'attest.json'),
      JSON.stringify({
        ...MOBILE_CONFIG,
        collectLayers: ['^e2e/'],
        needs: { ...MOBILE_CONFIG.needs },
        drafts: ['daily-recap'],
        requireSabotage: ['T3', 'daily-recap'],
        signedReceipts: false,
      }),
    );
    expect(repo.run('gate')).toEqual({
      status: 0,
      lines: ['daily-recap: grilling, 11 cases, 11 without a test'],
    });
  });
});

describe('the gate outside a git repository', () => {
  let dir;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to judge jest proof, since receipts need the tree git lists', () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'attest-nogit-gate-')));
    write(dir, 'home.test.ts', `test('${TITLE}', () => {});\n`);
    write(
      dir,
      '.receipts/receipts.json',
      JSON.stringify({
        files: {
          'home.test.ts': {
            sha1: sha1(readFileSync(join(dir, 'home.test.ts'))),
            tree: sha1(''),
            tests: [
              {
                title: TITLE,
                ancestors: [],
                status: 'passed',
                failing: false,
                assertions: 1,
                layers: [],
              },
            ],
          },
        },
      }),
    );
    const ids = [...BASE_IDS, ...DEFAULT_AXIS_IDS.map((id) => `X:${id}`)];
    write(
      dir,
      'spec/features/daily-recap.json',
      JSON.stringify(
        baseSpec({
          tier: 'T1',
          status: 'building',
          cases: provenBy(ids, [UNIT]),
        }),
      ),
    );
    expect(runCli(['gate', '--root', dir])).toEqual({
      status: 1,
      lines: [`INVALID ${dir}: not a git repository`],
    });
  });
});

describe('nested attest.json entries', () => {
  let repo;

  beforeEach(() => {
    repo = gateRepo();
    repo.writeSpec(baseSpec());
  });

  afterEach(() => repo.cleanup());

  it.each([
    [
      'a file proof with a key attest does not know',
      {
        fileProofs: [{ kind: 'maestro', match: '^x', layer: ['journey'] }],
      },
      'unknown key fileProofs[0].layer',
    ],
    [
      'a file proof that is not an object',
      { fileProofs: ['maestro'] },
      'fileProofs[0] is not an object',
    ],
    [
      'a file proof whose pattern is broken',
      { fileProofs: [{ kind: 'pgtap', match: '(', layers: ['database'] }] },
      'fileProofs[0].match is not a valid pattern',
    ],
    [
      'a collectLayers pattern that is broken',
      { collectLayers: ['('] },
      'collectLayers[0] is not a valid pattern',
    ],
  ])('refuses %s and names attest.json', (_label, config, reason) => {
    writeFileSync(join(repo.dir, 'attest.json'), JSON.stringify(config));
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [`INVALID attest.json: ${reason}`],
    });
  });

  it('keeps every default the project leaves out when attest.json names only some keys', () => {
    repo.put(
      'attest.json',
      JSON.stringify({
        tree: {
          extensions: ['ts', 'js', 'json'],
          ignore: ['spec/', 'docs/', '.receipts/'],
        },
      }),
    );
    repo.put('home.test.ts', `test('${TITLE}', () => {});\n`, [
      { title: TITLE },
    ]);
    repo.put('test/sneaky.test.js', `test('x', () => {\n  ${call}});\n`);
    repo.writeSpec(
      baseSpec({ status: 'building', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'daily-recap: 11 cases covered, 0 waived',
        'FORGED RECEIPT test/sneaky.test.js',
      ],
    });
  });
});

describe('receipts that a test outside the guarded folders wrote', () => {
  let repo;

  afterEach(() => repo.cleanup());

  it('names any file with a receipt that writes receipts, wherever it lives, and lets a listed recorder through', () => {
    repo = gateRepo({ config: { recorders: ['e2e/recorder.test.js'] } });
    repo.put(
      'e2e/sneaky.test.js',
      `test('x', () => {\n  require('fs').writeFileSync('.receipts/receipts.json', '{}');\n});\n`,
      [{ title: 'x' }],
    );
    repo.put('e2e/recorder.test.js', `test('y', () => {\n  ${call}});\n`, [
      { title: 'y' },
    ]);
    repo.put('e2e/quiet.test.js', `test('z', () => {\n  ${call}});\n`);
    repo.writeSpec(baseSpec());
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'daily-recap: grilling, 11 cases, 11 without a test',
        'FORGED RECEIPT e2e/sneaky.test.js',
      ],
    });
  });
});

describe('a receipts file that is not JSON', () => {
  let repo;

  afterEach(() => repo.cleanup());

  it('makes the gate refuse to judge', () => {
    repo = gateRepo();
    repo.put('home.test.ts', `test('${TITLE}', () => {});\n`);
    write(repo.dir, '.receipts/receipts.json', '{"files": {');
    repo.writeSpec(
      baseSpec({ status: 'building', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: ['INVALID .receipts/receipts.json: malformed'],
    });
  });
});
