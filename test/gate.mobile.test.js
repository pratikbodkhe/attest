const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const {
  CLI,
  DEFAULT_AXIS_IDS,
  MOBILE_CONFIG,
  RECORDER,
  USAGE,
  treeOf,
} = require('./support/repo');
const {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { stampOf } = require('../core/receipts.cjs');

const AXES = [
  {
    id: 'unknown-state',
    question:
      'What does the person see while a value has not loaded or failed?',
  },
  { id: 'two-writers', question: 'What happens when two phones save at once?' },
  { id: 'offline-interrupted', question: 'q' },
  { id: 'many-screens', question: 'q' },
  { id: 'day-boundary', question: 'q' },
  { id: 'release-config', question: 'q' },
  { id: 'not-stored', question: 'q' },
];

const baseSpec = (extra = {}) => ({
  feature: 'daily-recap',
  tier: 'T2',
  status: 'grilling',
  rules: [
    {
      id: 'R1',
      ears: 'WHEN today is logged THE app SHALL show one line from last week',
    },
  ],
  facts: [
    { id: 'dailyRecap', states: ['loaded', 'failed'], surfaces: ['home'] },
  ],
  dependencies: [],
  writes: [{ id: 'snoozeForToday', store: 'phone', failures: ['refused'] }],
  cases: {},
  ...extra,
});

const ALL_IDS = [
  'R:R1',
  'F:dailyRecap@home:loaded',
  'F:dailyRecap@home:failed',
  'W:snoozeForToday:refused',
  ...AXES.map((a) => `X:${a.id}`),
];

const LAYER_SOURCE = {
  flows:
    "import { renderApp } from '../renderApp';\ntest('last week shows', () => {\n  renderApp('/');\n});\n",
  db: "import { db } from './harness';\ntest('last week shows', async () => {\n  await db.query('select 1');\n});\n",
  invariants:
    "import fc from 'fast-check';\ntest('last week shows', () => {\n  fc.assert(fc.property(fc.integer(), () => true));\n});\n",
  release: "test('last week shows', () => {});\n",
};

const EVERY_LAYER = [
  'test/flows/home.flow.test.tsx > last week shows',
  'test/db/hide.test.ts > last week shows',
  'test/invariants/day.test.ts > last week shows',
  'test/release/bundle.test.ts > last week shows',
];

const FOLDER_LAYERS = {
  flows: ['screen'],
  db: ['database'],
  invariants: ['invariant'],
  release: [],
};

describe("spec cases and the coverage gate, with a mobile app's attest.json", () => {
  let dir;

  const writeSpec = (spec, name = 'daily-recap.json') =>
    writeFileSync(
      join(dir, 'spec', 'features', name),
      typeof spec === 'string' ? spec : JSON.stringify(spec),
    );

  const run = (...args) => {
    const out = spawnSync('node', [CLI, ...args, '--root', dir], {
      encoding: 'utf8',
      timeout: 60000,
    });
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };

  const covered = (ids) =>
    Object.fromEntries(
      ids.map((id) => [
        id,
        {
          sees: `what the person sees for ${id}`,
          tests: EVERY_LAYER,
        },
      ]),
    );

  const receiptsFile = () => join(dir, '.receipts', 'receipts.json');

  const readReceipts = () =>
    existsSync(receiptsFile())
      ? JSON.parse(readFileSync(receiptsFile(), 'utf8'))
      : { files: {} };

  const writeReceipts = (all) => {
    const tree = treeOf(dir);
    const attest = stampOf(dir);
    for (const entry of Object.values(all.files)) {
      entry.tree = tree;
      entry.attest = attest;
    }
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(receiptsFile(), JSON.stringify(all));
  };

  const refreshTree = () => {
    if (existsSync(receiptsFile())) writeReceipts(readReceipts());
  };

  const receipt = (file, tests) => {
    const all = readReceipts();
    all.files[file] = {
      sha1: createHash('sha1')
        .update(readFileSync(join(dir, file)))
        .digest('hex'),
      tests: tests.map((t) => ({
        ancestors: [],
        status: 'passed',
        failing: false,
        assertions: 1,
        layers: [],
        ...t,
      })),
    };
    writeReceipts(all);
  };

  const put = (file, source, tests) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), source);
    spawnSync('git', ['add', '--', file], { cwd: dir });
    if (tests) receipt(file, tests);
    else refreshTree();
  };

  const earned = (ref, extra) => {
    const [file, title] = ref.split(' > ');
    receipt(file, [{ title, ...extra }]);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spec-repo-'));
    spawnSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, 'attest.json'), JSON.stringify(MOBILE_CONFIG));
    mkdirSync(join(dir, 'spec', 'features'), { recursive: true });
    mkdirSync(join(dir, 'lib'));
    writeFileSync(join(dir, 'spec', 'hostile-axes.json'), JSON.stringify(AXES));
    for (const ref of EVERY_LAYER) {
      const file = ref.split(' > ')[0];
      const folder = file.split('/')[1];
      put(file, LAYER_SOURCE[folder], [
        { title: 'last week shows', layers: FOLDER_LAYERS[folder] },
      ]);
    }
    put('home.test.ts', "test('last week shows', () => {});\n", [
      { title: 'last week shows' },
    ]);
    put(
      'lib/streaks.ts',
      "export type StreaksVisible = 'shown' | 'hidden';\nexport function streaksVisible() {}\n",
    );
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe('listing the cases a spec must answer', () => {
    it('lists every rule, every fact state on every screen, every failed save and every hostile axis, in that order', () => {
      writeSpec(baseSpec());
      expect(run('cases', 'spec/features/daily-recap.json')).toEqual({
        status: 0,
        lines: ALL_IDS,
      });
    });

    it('puts a fact on each screen that shows it, so a second screen gets its own cases', () => {
      writeSpec(
        baseSpec({
          facts: [
            {
              id: 'streak',
              states: ['loaded', 'failed'],
              surfaces: ['home', 'year'],
            },
          ],
        }),
      );
      expect(
        run('cases', 'spec/features/daily-recap.json').lines.filter((l) =>
          l.startsWith('F:'),
        ),
      ).toEqual([
        'F:streak@home:loaded',
        'F:streak@home:failed',
        'F:streak@year:loaded',
        'F:streak@year:failed',
      ]);
    });

    it('lists each state of a single dependency on its own', () => {
      writeSpec(
        baseSpec({
          dependencies: [
            { id: 'todayLogged', states: ['yes', 'no', 'failed'] },
          ],
        }),
      );
      expect(
        run('cases', 'spec/features/daily-recap.json').lines.filter((l) =>
          l.startsWith('D:'),
        ),
      ).toEqual([
        'D:todayLogged=yes',
        'D:todayLogged=no',
        'D:todayLogged=failed',
      ]);
    });

    it('covers every pair of dependency states with fewer cases than every combination', () => {
      const deps = ['a', 'b', 'c', 'd'].map((id) => ({
        id,
        states: ['x', 'y', 'z'],
      }));
      writeSpec(baseSpec({ dependencies: deps }));
      const rows = run('cases', 'spec/features/daily-recap.json')
        .lines.filter((l) => l.startsWith('D:'))
        .map((l) =>
          Object.fromEntries(
            l
              .slice(2)
              .split('+')
              .map((kv) => kv.split('=')),
          ),
        );
      expect(rows.length).toBeGreaterThan(8);
      expect(rows.length).toBeLessThan(81);
      for (const p of deps)
        for (const q of deps)
          if (p.id < q.id)
            for (const s of p.states)
              for (const t of q.states)
                expect(rows.some((r) => r[p.id] === s && r[q.id] === t)).toBe(
                  true,
                );
    });

    it('covers every three-way combination for a data or privacy feature', () => {
      const deps = ['a', 'b', 'c', 'd'].map((id) => ({
        id,
        states: ['x', 'y'],
      }));
      writeSpec(baseSpec({ tier: 'T3', dependencies: deps }));
      const rows = run('cases', 'spec/features/daily-recap.json')
        .lines.filter((l) => l.startsWith('D:'))
        .map((l) =>
          Object.fromEntries(
            l
              .slice(2)
              .split('+')
              .map((kv) => kv.split('=')),
          ),
        );
      expect(rows.length).toBeLessThan(16);
      const ids = deps.map((d) => d.id);
      for (let i = 0; i < 4; i++)
        for (let j = i + 1; j < 4; j++)
          for (let k = j + 1; k < 4; k++)
            for (const s of ['x', 'y'])
              for (const t of ['x', 'y'])
                for (const u of ['x', 'y'])
                  expect(
                    rows.some(
                      (r) =>
                        r[ids[i]] === s && r[ids[j]] === t && r[ids[k]] === u,
                    ),
                  ).toBe(true);
    });

    it.each([
      ['not JSON', '{ nope', 'not JSON'],
      ['no feature', baseSpec({ feature: undefined }), 'feature is missing'],
      [
        'a made-up tier',
        baseSpec({ tier: 'T9' }),
        'tier must be T1, T2, T3 or T4',
      ],
      [
        'a made-up status',
        baseSpec({ status: 'finished' }),
        'status must be grilling, building or done',
      ],
      [
        'a rule not in EARS form',
        baseSpec({
          rules: [{ id: 'R1', ears: 'show a line from last week' }],
        }),
        'rule R1 is not in EARS form (start with WHEN, IF, WHILE, WHERE or THE)',
      ],
      [
        'a fact on no screen',
        baseSpec({
          facts: [
            { id: 'dailyRecap', states: ['loaded', 'failed'], surfaces: [] },
          ],
        }),
        'fact dailyRecap has no surfaces',
      ],
      [
        'a fact with one state',
        baseSpec({
          facts: [{ id: 'dailyRecap', states: ['loaded'], surfaces: ['home'] }],
        }),
        'dailyRecap needs at least two states',
      ],
      [
        'a save with no way to fail',
        baseSpec({ writes: [{ id: 'snoozeForToday', failures: [] }] }),
        'write snoozeForToday has no failures',
      ],
      [
        'two things with one id',
        baseSpec({
          writes: [{ id: 'dailyRecap', store: 'phone', failures: ['refused'] }],
        }),
        'duplicate id dailyRecap',
      ],
    ])('refuses a spec with %s and lists nothing', (_label, spec, reason) => {
      writeSpec(spec);
      expect(run('cases', 'spec/features/daily-recap.json')).toEqual({
        status: 1,
        lines: [`INVALID spec/features/daily-recap.json: ${reason}`],
      });
    });

    it('falls back to the default hostile axes when the repo has no axes file, so no spec skips them', () => {
      rmSync(join(dir, 'spec', 'hostile-axes.json'));
      writeSpec(baseSpec());
      expect(run('cases', 'spec/features/daily-recap.json')).toEqual({
        status: 0,
        lines: [
          'R:R1',
          'F:dailyRecap@home:loaded',
          'F:dailyRecap@home:failed',
          'W:snoozeForToday:refused',
          ...DEFAULT_AXIS_IDS.map((id) => `X:${id}`),
        ],
      });
    });
  });

  describe('the gate', () => {
    it('lets a spec still being grilled through with its open count, even with no tests yet', () => {
      writeSpec(baseSpec());
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: grilling, 11 cases, 11 without a test'],
      });
    });

    it('still refuses a grilling spec whose shape is broken', () => {
      writeSpec(baseSpec({ tier: 'T9' }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'INVALID spec/features/daily-recap.json: tier must be T1, T2, T3 or T4',
        ],
      });
    });

    it('passes a building spec when every case names a test that exists', () => {
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it('fails a building spec for each case with no test, naming the case', () => {
      writeSpec(
        baseSpec({
          status: 'building',
          cases: covered(ALL_IDS.filter((id) => !id.startsWith('X:'))),
        }),
      );
      expect(run('gate')).toEqual({
        status: 1,
        lines: AXES.map((a) => `UNCOVERED daily-recap X:${a.id}`),
      });
    });

    it('fails a case whose named test is not in the file', () => {
      const cases = covered(ALL_IDS);
      cases['R:R1'] = {
        sees: 'one line from last week',
        tests: ['home.test.ts > last week is hidden'],
      };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'MISSING TEST daily-recap R:R1 home.test.ts > last week is hidden',
        ],
      });
    });

    it('fails a case that says nothing about what the person sees', () => {
      const cases = covered(ALL_IDS);
      cases['W:snoozeForToday:refused'] = {
        sees: ' ',
        tests: ['home.test.ts > last week shows'],
      };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: ['NO SEES daily-recap W:snoozeForToday:refused'],
      });
    });

    it('fails a case the spec no longer generates, so the list stays closed', () => {
      writeSpec(
        baseSpec({
          status: 'building',
          cases: covered([...ALL_IDS, 'F:dailyRecap@year:loaded']),
        }),
      );
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'STALE daily-recap F:dailyRecap@year:loaded is not a case of this spec',
        ],
      });
    });

    it('accepts a waiver that names a real export or a real test, and counts it', () => {
      const cases = covered(ALL_IDS);
      cases['X:two-writers'] = {
        waiver: {
          selector: 'lib/streaks.ts#streaksVisible',
          why: 'read only, never saved',
        },
      };
      cases['X:unknown-state'] = {
        waiver: {
          test: 'home.test.ts > last week shows',
          why: 'proves it cannot load half way',
        },
      };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 9 cases covered, 2 waived'],
      });
    });

    it.each([
      [
        { selector: 'lib/streaks.ts#streakCount', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: lib/streaks.ts has no export streakCount',
      ],
      [
        { selector: 'lib/gone.ts#streaksVisible', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: lib/gone.ts does not exist',
      ],
      [
        { test: 'home.test.ts > two phones', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: home.test.ts > two phones does not exist',
      ],
      [
        { selector: 'lib/streaks.ts#streaksVisible' },
        'BAD WAIVER daily-recap X:two-writers: no why',
      ],
      [
        { why: 'cannot happen' },
        'BAD WAIVER daily-recap X:two-writers: name a selector or a test',
      ],
    ])('refuses a waiver that proves nothing: %j', (waiver, line) => {
      const cases = covered(ALL_IDS);
      cases['X:two-writers'] = { waiver };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({ status: 1, lines: [line] });
    });

    it('fails a building spec when over 40 percent of cases are waived', () => {
      const cases = covered(ALL_IDS);
      for (const id of [
        'X:two-writers',
        'X:unknown-state',
        'W:snoozeForToday:refused',
        'X:many-screens',
        'X:offline-interrupted',
      ])
        cases[id] = {
          waiver: {
            selector: 'lib/streaks.ts#StreaksVisible',
            why: 'closed union',
          },
        };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'TOO MANY WAIVERS daily-recap: 5 of 11 cases waived (over 40%)',
        ],
      });
    });

    it('accepts a Maestro journey or SQL proof named by its file', () => {
      mkdirSync(join(dir, '.maestro'));
      mkdirSync(join(dir, 'supabase', 'tests'), { recursive: true });
      writeFileSync(join(dir, '.maestro', 'last-week.yaml'), 'appId: x\n---\n');
      writeFileSync(
        join(dir, 'supabase', 'tests', 'hide.sql'),
        "select plan(1);\nselect ok(true, 'hidden for today');\n",
      );
      const cases = covered(ALL_IDS);
      cases['R:R1'] = {
        sees: 'one line from last week',
        tests: ['.maestro/last-week.yaml', 'supabase/tests/hide.sql'],
      };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });
  });

  describe('grill findings', () => {
    const finding = (extra = {}) => ({
      axis: 'two-writers',
      scenario: 'Two phones hide the line at once',
      missing: 'What the second phone shows',
      severity: 'high',
      routeTo: 'fable',
      ...extra,
    });

    it('accepts findings with a scenario, a severity and who answers', () => {
      writeFileSync(
        join(dir, 'f.json'),
        JSON.stringify({
          spec: 'daily-recap',
          side: 'against',
          findings: [finding(), finding({ severity: 'low', routeTo: 'owner' })],
        }),
      );
      expect(run('findings', 'f.json')).toEqual({
        status: 0,
        lines: ['2 findings valid'],
      });
    });

    it.each([
      [
        { side: 'neutral', findings: [finding()] },
        'side must be for, against or judge',
      ],
      [
        { side: 'against', findings: [finding({ scenario: '' })] },
        'finding 1 has no scenario',
      ],
      [
        { side: 'against', findings: [finding({ axis: 'vibes' })] },
        'finding 1 names an unknown axis vibes',
      ],
      [
        { side: 'against', findings: [finding({ severity: 'huge' })] },
        'finding 1 severity must be high, medium or low',
      ],
      [
        { side: 'against', findings: [finding({ routeTo: 'anyone' })] },
        'finding 1 must route to owner or fable',
      ],
    ])('refuses findings a judge could not act on: %j', (body, reason) => {
      writeFileSync(
        join(dir, 'f.json'),
        JSON.stringify({ spec: 'daily-recap', ...body }),
      );
      expect(run('findings', 'f.json')).toEqual({
        status: 1,
        lines: [`INVALID f.json: ${reason}`],
      });
    });
  });

  describe('proof that proves nothing is refused', () => {
    const withTest = (ref) => {
      const cases = covered(ALL_IDS);
      cases['R:R1'] = { sees: 'one line from last week', tests: [ref] };
      writeSpec(baseSpec({ tier: 'T1', status: 'building', cases }));
    };

    it('does not count a title the run never reported, however the file spells it', () => {
      put('hide.test.ts', "test('last week hides', () => {});\n", [
        { title: 'last week shows' },
      ]);
      withTest('hide.test.ts > last week hides');
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'MISSING TEST daily-recap R:R1 hide.test.ts > last week hides',
        ],
      });
    });

    it.each([
      ['a migration', 'supabase/migrations/1.sql'],
      ['a workflow file', '.github/ci.yml'],
    ])('does not count %s as a journey or SQL proof', (_label, ref) => {
      mkdirSync(join(dir, ref, '..'), { recursive: true });
      writeFileSync(join(dir, ref), 'x\n');
      withTest(ref);
      expect(run('gate')).toEqual({
        status: 1,
        lines: [`MISSING TEST daily-recap R:R1 ${ref}`],
      });
    });

    it('refuses a test ref that leaves the repo', () => {
      withTest('../outside.test.ts > last week shows');
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'MISSING TEST daily-recap R:R1 ../outside.test.ts > last week shows is outside the repo',
        ],
      });
    });

    it.each([
      [
        { selector: 'lib/streaks.ts#\\w+', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: \\w+ is not a name',
      ],
      [
        { selector: 'lib/streaks.ts#streaks', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: lib/streaks.ts has no export streaks',
      ],
      [
        { selector: '../lib/streaks.ts#streaksVisible', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: ../lib/streaks.ts is outside the repo',
      ],
    ])('refuses a waiver that could match anything: %j', (waiver, line) => {
      const cases = covered(ALL_IDS);
      cases['X:two-writers'] = { waiver };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({ status: 1, lines: [line] });
    });
  });

  describe('ids that could collide or shapes that would crash', () => {
    it.each([
      [
        'a fact id with an @',
        baseSpec({
          facts: [{ id: 'a@b', states: ['x', 'y'], surfaces: ['c'] }],
        }),
        'a@b is not a plain name (letters, digits and dashes)',
      ],
      [
        'a surface with an @',
        baseSpec({
          facts: [{ id: 'dailyRecap', states: ['x', 'y'], surfaces: ['b@c'] }],
        }),
        'b@c is not a plain name (letters, digits and dashes)',
      ],
      [
        'a state with a +',
        baseSpec({
          dependencies: [{ id: 'todayLogged', states: ['yes', 'no+maybe'] }],
        }),
        'no+maybe is not a plain name (letters, digits and dashes)',
      ],
      [
        'a write id with a colon',
        baseSpec({ writes: [{ id: 'hide:today', failures: ['refused'] }] }),
        'hide:today is not a plain name (letters, digits and dashes)',
      ],
      [
        'a repeated state',
        baseSpec({
          facts: [
            {
              id: 'dailyRecap',
              states: ['loaded', 'loaded'],
              surfaces: ['home'],
            },
          ],
        }),
        'dailyRecap repeats loaded',
      ],
      [
        'states written as text',
        baseSpec({
          facts: [{ id: 'dailyRecap', states: 'ab', surfaces: ['home'] }],
        }),
        'dailyRecap needs at least two states',
      ],
      [
        'facts that are not a list',
        baseSpec({ facts: {} }),
        'facts must be a list',
      ],
      [
        'a fact shown twice on one screen',
        baseSpec({
          facts: [
            {
              id: 'dailyRecap',
              states: ['loaded', 'failed'],
              surfaces: ['home', 'home'],
            },
          ],
        }),
        'fact dailyRecap repeats surface home',
      ],
      [
        'a save that fails the same way twice',
        baseSpec({
          writes: [
            {
              id: 'snoozeForToday',
              store: 'phone',
              failures: ['refused', 'refused'],
            },
          ],
        }),
        'write snoozeForToday repeats failure refused',
      ],
      [
        'two rules with one id',
        baseSpec({
          rules: [
            { id: 'R1', ears: 'THE app SHALL show a line' },
            { id: 'R1', ears: 'THE app SHALL hide a line' },
          ],
        }),
        'duplicate id R1',
      ],
      [
        'more than eight dependencies',
        baseSpec({
          dependencies: Array.from({ length: 9 }, (_, i) => ({
            id: `d${i}`,
            states: ['x', 'y'],
          })),
        }),
        'more than 8 dependencies: split the feature',
      ],
    ])('refuses %s', (_label, spec, reason) => {
      writeSpec(spec);
      expect(run('cases', 'spec/features/daily-recap.json')).toEqual({
        status: 1,
        lines: [`INVALID spec/features/daily-recap.json: ${reason}`],
      });
    });

    it('covers every three-way combination for a money or privacy feature too', () => {
      const deps = ['a', 'b', 'c', 'd'].map((id) => ({
        id,
        states: ['x', 'y'],
      }));
      writeSpec(baseSpec({ tier: 'T4', dependencies: deps }));
      const rows = run('cases', 'spec/features/daily-recap.json')
        .lines.filter((l) => l.startsWith('D:'))
        .map((l) =>
          Object.fromEntries(
            l
              .slice(2)
              .split('+')
              .map((kv) => kv.split('=')),
          ),
        );
      for (const [i, j, k] of [
        ['a', 'b', 'c'],
        ['a', 'b', 'd'],
        ['a', 'c', 'd'],
        ['b', 'c', 'd'],
      ])
        for (const s of ['x', 'y'])
          for (const t of ['x', 'y'])
            for (const u of ['x', 'y'])
              expect(
                rows.some((r) => r[i] === s && r[j] === t && r[k] === u),
              ).toBe(true);
    });
  });

  describe('a repo with several specs', () => {
    it('reports every spec, keeps going past a broken one, and ignores grill files and other spec data', () => {
      writeSpec(baseSpec({ feature: 'broken', tier: 'T9' }), 'broken.json');
      const cases = covered(ALL_IDS);
      delete cases['R:R1'];
      writeSpec(baseSpec({ cases }), 'daily-recap.json');
      mkdirSync(join(dir, 'spec', 'grill'));
      writeFileSync(
        join(dir, 'spec', 'grill', 'daily-recap.against.findings.json'),
        '{}',
      );
      writeFileSync(join(dir, 'spec', 'model.json'), '{}');
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'INVALID spec/features/broken.json: tier must be T1, T2, T3 or T4',
          'daily-recap: grilling, 11 cases, 1 without a test',
        ],
      });
    });

    it('does not fail a healthy spec whose feature name reads like an error', () => {
      writeSpec(
        baseSpec({
          feature: 'UNCOVERED-x',
          status: 'building',
          cases: covered(ALL_IDS),
        }),
      );
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['UNCOVERED-x: 11 cases covered, 0 waived'],
      });
    });

    it('does not warn at exactly 40 percent waived', () => {
      const ids = ALL_IDS.filter((id) => !id.startsWith('W:'));
      const cases = covered(ids);
      for (const id of [
        'X:two-writers',
        'X:unknown-state',
        'X:many-screens',
        'X:offline-interrupted',
      ])
        cases[id] = {
          waiver: {
            selector: 'lib/streaks.ts#StreaksVisible',
            why: 'closed union',
          },
        };
      writeSpec(baseSpec({ status: 'building', writes: [], cases }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 6 cases covered, 4 waived'],
      });
    });

    it('passes a repo with no specs yet', () => {
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['no specs in spec/features'],
      });
    });
  });

  describe('grill findings that a judge could not use', () => {
    it.each([
      [{ side: 'against' }, 'findings must be a list'],
      [
        {
          side: 'against',
          findings: [
            {
              axis: 'two-writers',
              scenario: 's',
              missing: ' ',
              severity: 'high',
              routeTo: 'fable',
            },
          ],
        },
        'finding 1 has no missing decision',
      ],
    ])('refuses %j', (body, reason) => {
      writeFileSync(
        join(dir, 'f.json'),
        JSON.stringify({ spec: 'daily-recap', ...body }),
      );
      expect(run('findings', 'f.json')).toEqual({
        status: 1,
        lines: [`INVALID f.json: ${reason}`],
      });
    });

    it('refuses to read a findings file outside the repo', () => {
      expect(run('findings', '../f.json')).toEqual({
        status: 1,
        lines: ['INVALID ../f.json: outside the repo'],
      });
    });
  });

  describe('only tests that jest actually runs count', () => {
    const withTest = (ref) => {
      const cases = covered(ALL_IDS);
      cases['R:R1'] = { sees: 'one line from last week', tests: [ref] };
      writeSpec(baseSpec({ tier: 'T1', status: 'building', cases }));
    };
    const missing = (ref) => ({
      status: 1,
      lines: [`MISSING TEST daily-recap R:R1 ${ref}`],
    });

    it.each([
      [
        'pending',
        "describe.skip('off', () => {\n  it('last week hides', () => {});\n});\n",
      ],
      [
        'skipped',
        "const later = test.skip;\nlater('last week hides', () => {});\n",
      ],
      ['todo', "test.todo('last week hides');\n"],
      ['disabled', "test('last week hides', () => {});\n"],
    ])('refuses a test the run reported as %s', (status, source) => {
      put('hide.test.ts', source, [
        { title: 'last week hides', status, assertions: 0 },
      ]);
      withTest('hide.test.ts > last week hides');
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'SKIPPED TEST daily-recap R:R1 hide.test.ts > last week hides',
        ],
      });
    });

    it.each([
      ['a Markdown file', 'docs/n.md'],
      ['a test file jest ignores', 'website/x.test.ts'],
    ])(
      'treats %s as never run, since jest leaves no receipt for it',
      (_label, file) => {
        put(file, "it('last week hides', () => {});\n");
        withTest(`${file} > last week hides`);
        expect(run('gate')).toEqual({
          status: 1,
          lines: [
            `NOT RUN daily-recap R:R1 ${file} > last week hides: run npm test`,
          ],
        });
      },
    );

    it('does not count a Maestro file that is not a flow', () => {
      mkdirSync(join(dir, '.maestro'));
      writeFileSync(
        join(dir, '.maestro', 'config.yaml'),
        'flows:\n  - creature/*\n',
      );
      withTest('.maestro/config.yaml');
      expect(run('gate')).toEqual(missing('.maestro/config.yaml'));
    });

    it('does not count a case with an empty test list', () => {
      const cases = covered(ALL_IDS);
      cases['R:R1'] = { sees: 'one line from last week', tests: [] };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: ['UNCOVERED daily-recap R:R1'],
      });
    });

    it('refuses a ref into a sibling folder whose name starts with the repo name', () => {
      const sibling = `${dir}-other`;
      mkdirSync(sibling);
      writeFileSync(
        join(sibling, 'a.test.ts'),
        "it('last week shows', () => {});\n",
      );
      const ref = `../${sibling.split('/').pop()}/a.test.ts > last week shows`;
      withTest(ref);
      try {
        expect(run('gate')).toEqual({
          status: 1,
          lines: [`MISSING TEST daily-recap R:R1 ${ref} is outside the repo`],
        });
      } finally {
        rmSync(sibling, { recursive: true, force: true });
      }
    });

    it('refuses a waiver whose export is only in a comment', () => {
      put('lib/fake.ts', '// export const fake = 1;\n');
      const cases = covered(ALL_IDS);
      cases['X:two-writers'] = {
        waiver: { selector: 'lib/fake.ts#fake', why: 'x' },
      };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'BAD WAIVER daily-recap X:two-writers: lib/fake.ts has no export fake',
        ],
      });
    });

    it.each([
      [
        'a string',
        "export const real = 1;\nconst s = 'export const fake = 1';\n",
      ],
      ['a template literal', 'const s = `\nexport const fake = 1;\n`;\n'],
    ])('refuses a waiver whose export is only inside %s', (_label, source) => {
      put('lib/fake.ts', source);
      const cases = covered(ALL_IDS);
      cases['X:two-writers'] = {
        waiver: { selector: 'lib/fake.ts#fake', why: 'x' },
      };
      writeSpec(baseSpec({ status: 'building', cases }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'BAD WAIVER daily-recap X:two-writers: lib/fake.ts has no export fake',
        ],
      });
    });
  });

  describe('specs that would hang or crash', () => {
    it('refuses a spec whose dependency states multiply past 20000 combinations, quickly', () => {
      const deps = Array.from({ length: 8 }, (_, i) => ({
        id: `d${i}`,
        states: ['a', 'b', 'c', 'd'],
      }));
      writeSpec(baseSpec({ dependencies: deps }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'INVALID spec/features/daily-recap.json: 65536 combinations of dependency states: split the feature',
        ],
      });
    });

    it.each([
      [
        'a test ref that is not text',
        { cases: { 'R:R1': { sees: 'x', tests: [5] } } },
        'case R:R1 tests must be text or {test, needs}',
      ],
      [
        'a selector that is not text',
        { cases: { 'R:R1': { waiver: { selector: 5, why: 'x' } } } },
        'case R:R1 waiver selector must be text',
      ],
      [
        'an empty rule',
        { rules: [null] },
        'rules must hold objects with an id',
      ],
    ])('reports %s as INVALID and keeps going', (_label, extra, reason) => {
      writeSpec(baseSpec({ status: 'building', ...extra }), 'a.json');
      writeSpec(baseSpec({ feature: 'b' }), 'b.json');
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          `INVALID spec/features/a.json: ${reason}`,
          'b: grilling, 11 cases, 11 without a test',
        ],
      });
    });

    it.each([
      [
        'drops an axis the gate has a rule for',
        AXES.filter((a) => a.id !== 'two-writers'),
        'missing axis two-writers',
      ],
      [
        'lists an axis twice',
        [...AXES, { id: 'two-writers', question: 'again' }],
        'axis two-writers listed twice',
      ],
    ])('refuses an axes file that %s', (_label, axes, reason) => {
      writeFileSync(
        join(dir, 'spec', 'hostile-axes.json'),
        JSON.stringify(axes),
      );
      writeSpec(baseSpec());
      expect(run('gate')).toEqual({
        status: 1,
        lines: [`INVALID spec/hostile-axes.json: ${reason}`],
      });
    });

    it('refuses an axes file that is not a list', () => {
      writeFileSync(join(dir, 'spec', 'hostile-axes.json'), '{}');
      writeSpec(baseSpec());
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'INVALID spec/hostile-axes.json: must be a list of axes with an id',
        ],
      });
    });

    it('refuses an empty finding', () => {
      writeFileSync(
        join(dir, 'f.json'),
        JSON.stringify({
          spec: 'daily-recap',
          side: 'against',
          findings: [null],
        }),
      );
      expect(run('findings', 'f.json')).toEqual({
        status: 1,
        lines: ['INVALID f.json: finding 1 is not an object'],
      });
    });

    it('reads options in any position', () => {
      writeSpec(baseSpec());
      const out = spawnSync('node', [CLI, '--root', dir, 'gate'], {
        encoding: 'utf8',
      });
      expect([out.status, out.stdout.trim()]).toEqual([
        0,
        'daily-recap: grilling, 11 cases, 11 without a test',
      ]);
    });
  });

  describe('branches the coverage review found untested', () => {
    const withTests = (tests) => {
      const cases = covered(ALL_IDS);
      cases['R:R1'] = { sees: 'one line from last week', tests };
      writeSpec(baseSpec({ tier: 'T1', status: 'building', cases }));
    };

    it('names a test whose file does not exist as never run', () => {
      withTests(['gone.test.ts > last week shows']);
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'NOT RUN daily-recap R:R1 gone.test.ts > last week shows: run npm test',
        ],
      });
    });

    it('counts a table test by the title jest ran it under, not the title as written', () => {
      put(
        'span.test.ts',
        "it.each([['year'], ['month']])('a %s ago shows', () => {\n  expect(1).toBe(1);\n});\n",
        [{ title: 'last week shows' }, { title: 'a month ago shows' }],
      );
      withTests(['span.test.ts > a month ago shows']);
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
      withTests(['span.test.ts > a %s ago shows']);
      expect(run('gate')).toEqual({
        status: 1,
        lines: ['MISSING TEST daily-recap R:R1 span.test.ts > a %s ago shows'],
      });
    });

    it.each([
      [
        { test: '../outside.test.ts > x', why: 'x' },
        'BAD WAIVER daily-recap X:two-writers: ../outside.test.ts is outside the repo',
      ],
      [{ test: 5, why: 'x' }, null],
    ])(
      'refuses a waiver test ref outside the repo or not text: %j',
      (waiver, line) => {
        const cases = covered(ALL_IDS);
        cases['X:two-writers'] = { waiver };
        writeSpec(baseSpec({ status: 'building', cases }));
        expect(run('gate')).toEqual({
          status: 1,
          lines: [
            line ??
              'INVALID spec/features/daily-recap.json: case X:two-writers waiver test must be text',
          ],
        });
      },
    );

    it.each([
      [
        'a rule id',
        baseSpec({ rules: [{ id: 'R 1', ears: 'THE app SHALL x' }] }),
        'R 1',
      ],
      [
        'a dependency id',
        baseSpec({
          dependencies: [{ id: 'today=logged', states: ['yes', 'no'] }],
        }),
        'today=logged',
      ],
      [
        'a failure',
        baseSpec({
          writes: [{ id: 'snoozeForToday', failures: ['not:stored'] }],
        }),
        'not:stored',
      ],
    ])('refuses %s that is not a plain name', (_label, spec, name) => {
      writeSpec(spec);
      expect(run('cases', 'spec/features/daily-recap.json')).toEqual({
        status: 1,
        lines: [
          `INVALID spec/features/daily-recap.json: ${name} is not a plain name (letters, digits and dashes)`,
        ],
      });
    });

    it('says how to use it for an unknown command or a missing file', () => {
      expect(run('lint')).toEqual({ status: 1, lines: [USAGE] });
      expect(run('cases')).toEqual({ status: 1, lines: [USAGE] });
      expect(run('findings')).toEqual({ status: 1, lines: [USAGE] });
      expect(run('sync')).toEqual({ status: 1, lines: [USAGE] });
    });
  });

  describe('each case is proven at a layer its receipt shows', () => {
    const FLOW = 'test/flows/home.flow.test.tsx > last week shows';
    const UNIT = 'home.test.ts > last week shows';
    const DB = 'test/db/hide.test.ts > last week shows';
    const MOCKED_FLOW = 'test/flows/mocked.flow.test.tsx > last week shows';
    const MOCKED_DB = 'test/db/mocked.test.ts > last week shows';
    const IDLE_INV = 'test/invariants/idle.test.ts > last week shows';
    const SCREEN_ANYWHERE = 'screen.test.ts > last week shows';
    const SERVER_WRITE = [
      { id: 'snoozeForToday', store: 'server', failures: ['refused'] },
    ];
    const title = 'last week shows';

    beforeEach(() => {
      put(
        'test/flows/mocked.flow.test.tsx',
        `jest.mock('../renderApp');\n${LAYER_SOURCE.flows}`,
        [{ title, layers: [] }],
      );
      put('test/db/mocked.test.ts', LAYER_SOURCE.db, [{ title, layers: [] }]);
      put('test/invariants/idle.test.ts', LAYER_SOURCE.invariants, [
        { title, layers: [] },
      ]);
      put(
        'screen.test.ts',
        "test('last week shows', async () => {\n  await openHome();\n});\n",
        [{ title, layers: ['screen'] }],
      );
    });

    const gateWith = (tier, overrides, extra = {}) => {
      const spec = baseSpec({ tier, status: 'building', ...extra });
      writeSpec(spec);
      const ids = run('cases', 'spec/features/daily-recap.json').lines;
      const cases = covered(ids);
      for (const [id, tests] of Object.entries(overrides))
        cases[id] = { sees: `sees ${id}`, tests };
      writeSpec({ ...spec, cases });
      return run('gate');
    };

    it.each([
      [
        'a rule proven by a flow test whose renderApp was mocked',
        'R:R1',
        [MOCKED_FLOW],
        'needs a test beyond a unit test',
      ],
      [
        'a screen state proven by a flow test that never rendered the app',
        'F:dailyRecap@home:failed',
        [MOCKED_FLOW, DB],
        'needs a screen test (test/flows or .maestro)',
      ],
      [
        'a failed save proven by a flow test that never rendered the app',
        'W:snoozeForToday:refused',
        [MOCKED_FLOW],
        'needs a screen test (test/flows or .maestro)',
      ],
      [
        'two writers proven by an invariant test whose property never ran',
        'X:two-writers',
        [IDLE_INV],
        'needs a database proof (supabase/tests or test/db) or an invariant test (test/invariants)',
      ],
    ])('fails %s in a T2 feature', (_label, id, tests, need) => {
      expect(gateWith('T2', { [id]: tests })).toEqual({
        status: 1,
        lines: [`WRONG LAYER daily-recap ${id}: ${need}`],
      });
    });

    it('counts a test as a screen proof when its receipt shows it rendered the app, wherever the file lives', () => {
      expect(
        gateWith('T2', {
          'F:dailyRecap@home:failed': [SCREEN_ANYWHERE],
          'X:unknown-state': [SCREEN_ANYWHERE],
        }),
      ).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it('needs both a screen test and a database proof for a refused server save in a T3 feature', () => {
      expect(
        gateWith(
          'T3',
          { 'W:snoozeForToday:refused': [MOCKED_FLOW, MOCKED_DB] },
          { writes: SERVER_WRITE },
        ),
      ).toEqual({
        status: 1,
        lines: [
          'WRONG LAYER daily-recap W:snoozeForToday:refused: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap W:snoozeForToday:refused: needs a database proof (supabase/tests or test/db)',
        ],
      });
    });

    it('needs only a screen test for a save kept on the phone, which no database can see', () => {
      expect(
        gateWith('T3', { 'W:snoozeForToday:refused': [SCREEN_ANYWHERE] }),
      ).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it.each([
      [
        'a day boundary whose invariant property never ran',
        'X:day-boundary',
        [IDLE_INV],
        'needs an invariant test (test/invariants) or a database proof (supabase/tests or test/db)',
      ],
      [
        'a release difference with no release test',
        'X:release-config',
        [FLOW],
        'needs a release config test (test/release)',
      ],
    ])('fails %s', (_label, id, tests, need) => {
      expect(gateWith('T2', { [id]: tests })).toEqual({
        status: 1,
        lines: [`WRONG LAYER daily-recap ${id}: ${need}`],
      });
    });

    it('takes the push layer from the receipt, not from the push folder', () => {
      put(
        'test/push/payload.test.ts',
        "test('last week shows', () => {});\n",
        [{ title, layers: [] }],
      );
      put(
        'push.test.ts',
        "test('last week shows', async () => {\n  await remind();\n});\n",
        [{ title, layers: ['push'] }],
      );
      const facts = [
        {
          id: 'yearPush',
          kind: 'push',
          states: ['sent', 'none'],
          surfaces: ['push'],
        },
      ];
      expect(
        gateWith(
          'T2',
          {
            'F:yearPush@push:sent': ['push.test.ts > last week shows'],
            'F:yearPush@push:none': [
              'test/push/payload.test.ts > last week shows',
            ],
          },
          { facts },
        ),
      ).toEqual({
        status: 1,
        lines: [
          'WRONG LAYER daily-recap F:yearPush@push:none: needs a Maestro journey (.maestro) or a push payload test (test/push)',
        ],
      });
    });

    it('does not count a flow test whose renderApp was mocked, or a database test whose harness was stubbed, though both read like the real thing', () => {
      expect(
        gateWith(
          'T3',
          {
            'F:dailyRecap@home:failed': [MOCKED_FLOW],
            'W:snoozeForToday:refused': [FLOW, MOCKED_DB],
          },
          { writes: SERVER_WRITE },
        ),
      ).toEqual({
        status: 1,
        lines: [
          'WRONG LAYER daily-recap F:dailyRecap@home:failed: needs a screen test (test/flows or .maestro)',
          'WRONG LAYER daily-recap W:snoozeForToday:refused: needs a database proof (supabase/tests or test/db)',
        ],
      });
    });

    it('does not count manual Maestro flows or subflows as journeys', () => {
      mkdirSync(join(dir, '.maestro', 'manual'), { recursive: true });
      writeFileSync(
        join(dir, '.maestro', 'manual', 'try.yaml'),
        'appId: x\n---\n',
      );
      expect(
        gateWith('T2', {
          'F:dailyRecap@home:failed': ['.maestro/manual/try.yaml'],
        }),
      ).toEqual({
        status: 1,
        lines: [
          'MISSING TEST daily-recap F:dailyRecap@home:failed .maestro/manual/try.yaml',
        ],
      });
    });

    it('needs a Maestro journey and a database proof somewhere in a T4 feature, and a stubbed harness is no database proof', () => {
      earned(DB, { layers: [] });
      expect(gateWith('T4', {})).toEqual({
        status: 1,
        lines: [
          'NO JOURNEY daily-recap: a T4 feature needs a Maestro journey (.maestro)',
          'NO DATABASE PROOF daily-recap: a T4 feature needs a database proof (supabase/tests or test/db)',
        ],
      });
    });

    it('leaves a T1 feature free to prove anything with a test that earned no layer', () => {
      writeSpec(
        baseSpec({
          tier: 'T1',
          status: 'building',
          cases: Object.fromEntries(
            ALL_IDS.map((id) => [id, { sees: 'x', tests: [UNIT] }]),
          ),
        }),
      );
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it('still asks a T1 feature for a test that checked something', () => {
      earned(UNIT, { assertions: 0 });
      writeSpec(
        baseSpec({
          tier: 'T1',
          status: 'building',
          cases: Object.fromEntries(
            ALL_IDS.map((id) => [id, { sees: 'x', tests: [UNIT] }]),
          ),
        }),
      );
      expect(run('gate')).toEqual({
        status: 1,
        lines: ALL_IDS.map((id) => `NO ASSERTION daily-recap ${id} ${UNIT}`),
      });
    });

    it('does not ask a waived case for any layer', () => {
      const spec = baseSpec({ tier: 'T2', status: 'building' });
      const cases = covered(ALL_IDS);
      cases['X:two-writers'] = {
        waiver: { selector: 'lib/streaks.ts#StreaksVisible', why: 'read only' },
      };
      writeSpec({ ...spec, cases });
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 10 cases covered, 1 waived'],
      });
    });
  });

  describe('a proof must really be what its receipt shows', () => {
    const FLOW = 'test/flows/home.flow.test.tsx > last week shows';
    const SERVER_WRITE = [
      { id: 'snoozeForToday', store: 'server', failures: ['refused'] },
    ];
    const gateWith = (tier, overrides, extra = {}) => {
      const spec = baseSpec({ tier, status: 'building', ...extra });
      writeSpec(spec);
      const cases = covered(
        run('cases', 'spec/features/daily-recap.json').lines,
      );
      for (const [id, tests] of Object.entries(overrides))
        cases[id] = { sees: `sees ${id}`, tests };
      writeSpec({ ...spec, cases });
      return run('gate');
    };
    const screenNeed = (id) =>
      `WRONG LAYER daily-recap ${id}: needs a screen test (test/flows or .maestro)`;
    const dbNeed = (id) =>
      `WRONG LAYER daily-recap ${id}: needs a database proof (supabase/tests or test/db)`;

    it('does not count a flow test whose own receipt has no screen, even when another test in its file rendered the app', () => {
      put(
        'test/flows/x.flow.test.tsx',
        "import { renderApp } from '../renderApp';\ntest('real', async () => {\n  await renderApp({ scenario: 'seven-entries', route: '/' });\n});\ntest('t', async () => {\n  if (process.env.NEVER) await renderApp({ scenario: 'seven-entries', route: '/' });\n  expect(1).toBe(1);\n});\n",
        [
          { title: 'real', layers: ['screen'] },
          { title: 't', layers: [] },
        ],
      );
      const id = 'F:dailyRecap@home:failed';
      expect(
        gateWith('T2', { [id]: ['test/flows/x.flow.test.tsx > t'] }),
      ).toEqual({ status: 1, lines: [screenNeed(id)] });
    });

    it('counts a database test that mocks something unrelated, because its receipt shows rows from real Postgres', () => {
      put(
        'test/db/x.test.ts',
        "import { db } from './harness';\njest.mock('expo-haptics');\ntest('t', async () => {\n  await db.query('x');\n});\n",
        [{ title: 't', layers: ['database'] }],
      );
      expect(
        gateWith(
          'T3',
          { 'W:snoozeForToday:refused': [FLOW, 'test/db/x.test.ts > t'] },
          { writes: SERVER_WRITE },
        ),
      ).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it.each([
      [
        'a block comment',
        "/*\nselect plan(1);\nselect ok(true, 'hidden for today');\n*/\nselect 1;\n",
      ],
      ['a string literal', "select 'select plan(1); select ok(true);';\n"],
      [
        'a dollar-quoted string',
        'select $$ select plan(1); select ok(true); $$;\n',
      ],
      [
        'a tagged dollar-quoted string',
        'select $body$ select plan(1); select ok(true); $body$;\n',
      ],
    ])(
      'does not count a pgTAP file whose only checks sit in %s',
      (_label, sql) => {
        put('supabase/tests/hidden.sql', sql);
        expect(
          gateWith(
            'T3',
            { 'W:snoozeForToday:refused': [FLOW, 'supabase/tests/hidden.sql'] },
            { writes: SERVER_WRITE },
          ),
        ).toEqual({
          status: 1,
          lines: [
            'MISSING TEST daily-recap W:snoozeForToday:refused supabase/tests/hidden.sql',
          ],
        });
      },
    );

    it('does not count an empty SQL file as a database test', () => {
      put('supabase/tests/empty.sql', '-- select plan(1);\n');
      expect(
        gateWith(
          'T3',
          { 'W:snoozeForToday:refused': [FLOW, 'supabase/tests/empty.sql'] },
          { writes: SERVER_WRITE },
        ),
      ).toEqual({
        status: 1,
        lines: [
          'MISSING TEST daily-recap W:snoozeForToday:refused supabase/tests/empty.sql',
        ],
      });
    });

    it('does not count an invariant test whose property never ran, though it imports fast-check', () => {
      put(
        'test/invariants/plain.test.ts',
        "import fc from 'fast-check';\ntest('t', () => {\n  if (process.env.NEVER) fc.assert(fc.property(fc.integer(), () => true));\n  expect(1).toBe(1);\n});\n",
        [{ title: 't', layers: [] }],
      );
      expect(
        gateWith('T2', {
          'X:day-boundary': ['test/invariants/plain.test.ts > t'],
        }),
      ).toEqual({
        status: 1,
        lines: [
          'WRONG LAYER daily-recap X:day-boundary: needs an invariant test (test/invariants) or a database proof (supabase/tests or test/db)',
        ],
      });
    });

    it('does not count a manual Maestro flow written with a capital letter', () => {
      put('.maestro/Manual/try.yaml', 'appId: x\n---\n');
      const id = 'F:dailyRecap@home:failed';
      expect(gateWith('T2', { [id]: ['.maestro/Manual/try.yaml'] })).toEqual({
        status: 1,
        lines: [`MISSING TEST daily-recap ${id} .maestro/Manual/try.yaml`],
      });
    });

    it('needs a database proof somewhere in a T4 feature even with a journey, and a stubbed harness is none', () => {
      put('.maestro/last-week.yaml', 'appId: x\n---\n');
      put('test/db/stubbed.test.ts', LAYER_SOURCE.db, [
        { title: 'last week shows', layers: [] },
      ]);
      const tests = [
        'test/flows/home.flow.test.tsx > last week shows',
        '.maestro/last-week.yaml',
        'test/release/bundle.test.ts > last week shows',
        'test/invariants/day.test.ts > last week shows',
        'test/db/stubbed.test.ts > last week shows',
      ];
      const spec = baseSpec({ tier: 'T4', status: 'building' });
      writeSpec(spec);
      const ids = run('cases', 'spec/features/daily-recap.json').lines;
      writeSpec({
        ...spec,
        cases: Object.fromEntries(ids.map((id) => [id, { sees: 'x', tests }])),
      });
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'NO DATABASE PROOF daily-recap: a T4 feature needs a database proof (supabase/tests or test/db)',
        ],
      });
    });

    it('needs a database proof for the not-stored axis when a T3 feature saves to the server', () => {
      put('test/db/stubbed.test.ts', LAYER_SOURCE.db, [
        { title: 'last week shows', layers: [] },
      ]);
      expect(
        gateWith(
          'T3',
          {
            'X:not-stored': [
              FLOW,
              'test/db/stubbed.test.ts > last week shows',
            ],
          },
          { writes: SERVER_WRITE },
        ),
      ).toEqual({
        status: 1,
        lines: [dbNeed('X:not-stored')],
      });
    });

    it('refuses an axis the gate has no layer rule for', () => {
      writeFileSync(
        join(dir, 'spec', 'hostile-axes.json'),
        JSON.stringify([...AXES, { id: 'vibes', question: 'q' }]),
      );
      writeSpec(baseSpec());
      expect(run('gate')).toEqual({
        status: 1,
        lines: ['INVALID spec/hostile-axes.json: axis vibes has no layer rule'],
      });
    });

    it('refuses a save that does not say where it is kept', () => {
      writeSpec(
        baseSpec({ writes: [{ id: 'snoozeForToday', failures: ['refused'] }] }),
      );
      expect(run('cases', 'spec/features/daily-recap.json')).toEqual({
        status: 1,
        lines: [
          'INVALID spec/features/daily-recap.json: write snoozeForToday store must be server, phone or device',
        ],
      });
    });
  });

  describe('red tests while building, never at done', () => {
    const FLOW = 'test/flows/home.flow.test.tsx > last week shows';
    const aliased =
      "import { renderApp } from '../renderApp';\nconst red = test.failing;\nred('last week shows', async () => {\n  await renderApp({ scenario: 'seven-entries', route: '/' });\n});\n";

    it('accepts a test the run marked failing while the feature is being built', () => {
      put('test/flows/home.flow.test.tsx', aliased, [
        { title: 'last week shows', layers: ['screen'], failing: true },
      ]);
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it('fails a finished feature for each case whose test the run marked failing, even under an alias the source never spells test.failing', () => {
      put('test/flows/home.flow.test.tsx', aliased, [
        { title: 'last week shows', layers: ['screen'], failing: true },
      ]);
      writeSpec(baseSpec({ status: 'done', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: ALL_IDS.map((id) => `STILL RED daily-recap ${id} ${FLOW}`),
      });
    });
  });

  describe('the merge gate', () => {
    const FLOW = 'test/flows/home.flow.test.tsx > last week shows';
    const NOT_DONE =
      'NOT DONE daily-recap: a merge needs every spec done or still grilling';

    it('fails a spec still being built, even when every case is proven', () => {
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      expect(run('gate', '--merge')).toEqual({ status: 1, lines: [NOT_DONE] });
    });

    it('checks for red tests in a spec still being built', () => {
      earned(FLOW, { layers: ['screen'], failing: true });
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      const out = run('gate', '--merge');
      expect({ status: out.status, lines: [...out.lines].sort() }).toEqual({
        status: 1,
        lines: [
          NOT_DONE,
          ...ALL_IDS.map((id) => `STILL RED daily-recap ${id} ${FLOW}`),
        ].sort(),
      });
    });

    const DRAFT =
      'DRAFT b: a merge needs every spec done, or still grilling and listed in drafts in attest.json';

    it('fails a spec still being grilled unless attest.json lists it as a draft', () => {
      writeSpec(baseSpec({ status: 'done', cases: covered(ALL_IDS) }));
      writeSpec(baseSpec({ feature: 'b' }), 'b.json');
      expect(run('gate', '--merge')).toEqual({
        status: 1,
        lines: [
          'b: grilling, 11 cases, 11 without a test',
          DRAFT,
          'daily-recap: 11 cases covered, 0 waived',
        ],
      });
      expect(run('gate')).toEqual({
        status: 0,
        lines: [
          'b: grilling, 11 cases, 11 without a test',
          'daily-recap: 11 cases covered, 0 waived',
        ],
      });
    });

    it('passes a finished spec next to one still being grilled that attest.json lists as a draft', () => {
      writeFileSync(
        join(dir, 'attest.json'),
        JSON.stringify({ ...MOBILE_CONFIG, drafts: ['b'] }),
      );
      refreshTree();
      writeSpec(baseSpec({ status: 'done', cases: covered(ALL_IDS) }));
      writeSpec(baseSpec({ feature: 'b' }), 'b.json');
      expect(run('gate', '--merge')).toEqual({
        status: 0,
        lines: [
          'b: grilling, 11 cases, 11 without a test',
          'daily-recap: 11 cases covered, 0 waived',
        ],
      });
    });

    it('refuses a merge when there are no specs at all, while a plain gate still lets that through', () => {
      expect(run('gate', '--merge')).toEqual({
        status: 1,
        lines: ['NO SPECS: a merge needs at least one spec in spec/features'],
      });
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['no specs in spec/features'],
      });
    });
  });

  describe('receipts decide whether a named jest test really ran and passed', () => {
    const withTest = (ref, extra = {}) => {
      const cases = covered(ALL_IDS);
      cases['R:R1'] = { sees: 'one line from last week', tests: [ref] };
      writeSpec(baseSpec({ tier: 'T1', status: 'building', cases, ...extra }));
    };
    const one = (line) => ({ status: 1, lines: [line] });

    it('refuses to judge jest proof before any test run has left receipts', () => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual(one('NO RECEIPTS: run npm test first'));
    });

    it('says there are no receipts once, however many specs name jest tests', () => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      writeSpec(
        baseSpec({ feature: 'b', status: 'done', cases: covered(ALL_IDS) }),
        'b.json',
      );
      const out = run('gate');
      expect({
        status: out.status,
        noReceipts: out.lines.filter((l) => l.startsWith('NO RECEIPTS')),
      }).toEqual({
        status: 1,
        noReceipts: ['NO RECEIPTS: run npm test first'],
      });
    });

    it('lets a spec still being grilled through with no receipts, even when it names jest tests', () => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      const cases = covered(ALL_IDS);
      delete cases['R:R1'];
      writeSpec(baseSpec({ cases }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: grilling, 11 cases, 1 without a test'],
      });
    });

    it('still accepts Maestro journeys and SQL proofs named by file when there are no receipts', () => {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      put('.maestro/last-week.yaml', 'appId: x\n---\n');
      put(
        'supabase/tests/hide.sql',
        "select plan(1);\nselect ok(true, 'hidden for today');\n",
      );
      writeSpec(
        baseSpec({
          status: 'building',
          cases: Object.fromEntries(
            ALL_IDS.map((id) => [
              id,
              {
                sees: `sees ${id}`,
                tests: ['.maestro/last-week.yaml', 'supabase/tests/hide.sql'],
              },
            ]),
          ),
        }),
      );
      const spec = JSON.parse(
        readFileSync(join(dir, 'spec', 'features', 'daily-recap.json'), 'utf8'),
      );
      spec.cases['X:release-config'] = {
        waiver: {
          selector: 'lib/streaks.ts#streaksVisible',
          why: 'no build switch',
        },
      };
      writeSpec(spec);
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 10 cases covered, 1 waived'],
      });
    });

    it('fails a test whose file has no receipt, so a test written after the last run does not count', () => {
      put(
        'hide.test.ts',
        "test('last week hides', () => {\n  expect(1).toBe(1);\n});\n",
      );
      withTest('hide.test.ts > last week hides');
      expect(run('gate')).toEqual(
        one(
          'NOT RUN daily-recap R:R1 hide.test.ts > last week hides: run npm test',
        ),
      );
    });

    it('fails a test whose file changed since its receipt was written', () => {
      appendFileSync(
        join(dir, 'home.test.ts'),
        "test('last week hides', () => {});\n",
      );
      refreshTree();
      withTest('home.test.ts > last week shows');
      expect(run('gate')).toEqual(
        one(
          'NOT RUN daily-recap R:R1 home.test.ts > last week shows: run npm test',
        ),
      );
    });

    const everyRefNotRun = () => ({
      status: 1,
      lines: ALL_IDS.flatMap((id) =>
        EVERY_LAYER.map(
          (ref) => `NOT RUN daily-recap ${id} ${ref}: run npm test`,
        ),
      ),
    });

    it('fails every jest proof when app code changed since the run, though no test file did', () => {
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
      appendFileSync(
        join(dir, 'lib', 'streaks.ts'),
        'export const streakCount = 0;\n',
      );
      expect(run('gate')).toEqual(everyRefNotRun());
    });

    it('fails every jest proof when a new code file was added to git since the run', () => {
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      writeFileSync(join(dir, 'lib', 'yearAgo.ts'), 'export const x = 1;\n');
      spawnSync('git', ['add', 'lib/yearAgo.ts'], { cwd: dir });
      expect(run('gate')).toEqual(everyRefNotRun());
    });

    it('keeps receipts fresh when untracked build output such as coverage/ appears', () => {
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      mkdirSync(join(dir, 'coverage'));
      writeFileSync(join(dir, 'coverage', 'coverage-final.json'), '{}');
      writeFileSync(join(dir, 'coverage', 'lcov.js'), 'var a = 1;');
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it('keeps receipts fresh when only specs, docs, notes or ignored files changed', () => {
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      writeFileSync(join(dir, '.gitignore'), 'scratch/\n');
      refreshTree();
      writeSpec(
        baseSpec({
          status: 'building',
          rules: [
            {
              id: 'R1',
              ears: 'WHEN today is logged THE app SHALL show two lines from last week',
            },
          ],
          cases: covered(ALL_IDS),
        }),
      );
      mkdirSync(join(dir, 'docs'));
      writeFileSync(join(dir, 'docs', 'plan.json'), '{}');
      writeFileSync(join(dir, 'notes.md'), 'last week\n');
      mkdirSync(join(dir, 'scratch'));
      writeFileSync(join(dir, 'scratch', 'try.ts'), 'export const y = 2;\n');
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    const DUPLICATES =
      "describe('home', () => {\n  test('last week shows', () => {});\n  describe('today', () => {\n    test('last week shows', () => {});\n  });\n});\ndescribe('year', () => {\n  test('last week shows', () => {});\n});\n";
    const duplicateReceipts = (homeStatus = 'passed') =>
      put('dup.test.ts', DUPLICATES, [
        { title: 'last week shows', ancestors: ['home'], status: homeStatus },
        { title: 'last week shows', ancestors: ['home', 'today'] },
        { title: 'last week shows', ancestors: ['year'] },
      ]);

    it('refuses a leaf title that more than one test in the file has', () => {
      duplicateReceipts();
      withTest('dup.test.ts > last week shows');
      expect(run('gate')).toEqual(
        one(
          'AMBIGUOUS TEST daily-recap R:R1 dup.test.ts > last week shows: 3 tests have this title',
        ),
      );
    });

    it.each([['year > last week shows'], ['home > today > last week shows']])(
      'resolves a repeated title by its full name %s',
      (name) => {
        duplicateReceipts('skipped');
        withTest(`dup.test.ts > ${name}`);
        expect(run('gate')).toEqual({
          status: 0,
          lines: ['daily-recap: 11 cases covered, 0 waived'],
        });
      },
    );

    it('judges the very test a full name points at, not another with the same leaf title', () => {
      duplicateReceipts('skipped');
      withTest('dup.test.ts > home > last week shows');
      expect(run('gate')).toEqual(
        one(
          'SKIPPED TEST daily-recap R:R1 dup.test.ts > home > last week shows',
        ),
      );
    });

    it('fails a test that failed in the last run', () => {
      earned('home.test.ts > last week shows', {
        status: 'failed',
        assertions: 1,
      });
      withTest('home.test.ts > last week shows');
      expect(run('gate')).toEqual(
        one('FAILED TEST daily-recap R:R1 home.test.ts > last week shows'),
      );
    });

    it('fails a test that passed without checking anything', () => {
      earned('home.test.ts > last week shows', { assertions: 0 });
      withTest('home.test.ts > last week shows');
      expect(run('gate')).toEqual(
        one('NO ASSERTION daily-recap R:R1 home.test.ts > last week shows'),
      );
    });

    it('fails a finished feature whose test the run marked failing though the source says plain test(', () => {
      earned('home.test.ts > last week shows', { failing: true });
      withTest('home.test.ts > last week shows', { status: 'done' });
      expect(run('gate')).toEqual(
        one('STILL RED daily-recap R:R1 home.test.ts > last week shows'),
      );
    });

    describe('the release config layer', () => {
      const RELEASE = 'test/release/bundle.test.tsx > last week shows';
      const proveRelease = () => {
        const spec = baseSpec({ status: 'building' });
        writeSpec(spec);
        const cases = covered(
          run('cases', 'spec/features/daily-recap.json').lines,
        );
        cases['X:release-config'] = {
          sees: 'the store build',
          tests: [RELEASE],
        };
        writeSpec({ ...spec, cases });
        return run('gate');
      };

      it('is earned by any test under test/release that passed with an assertion', () => {
        put(
          'test/release/bundle.test.tsx',
          "test('last week shows', () => {\n  expect(1).toBe(1);\n});\n",
          [{ title: 'last week shows', assertions: 2 }],
        );
        expect(proveRelease()).toEqual({
          status: 0,
          lines: ['daily-recap: 11 cases covered, 0 waived'],
        });
      });

      it('is not earned by a release test that checked nothing', () => {
        put(
          'test/release/bundle.test.tsx',
          "test('last week shows', () => {});\n",
          [{ title: 'last week shows', assertions: 0 }],
        );
        expect(proveRelease()).toEqual(
          one(`NO ASSERTION daily-recap X:release-config ${RELEASE}`),
        );
      });
    });

    describe('waivers that lean on a jest test', () => {
      const waiveWith = (ref) => {
        const cases = covered(ALL_IDS);
        cases['X:unknown-state'] = {
          waiver: { test: ref, why: 'proves it cannot load half way' },
        };
        writeSpec(baseSpec({ status: 'building', cases }));
        return run('gate');
      };
      const REF = 'home.test.ts > last week shows';

      it.each([
        ['failed', { status: 'failed' }],
        ['was skipped', { status: 'skipped', assertions: 0 }],
        ['is marked failing', { failing: true }],
      ])('refuses a waiver whose test %s', (_label, extra) => {
        earned(REF, extra);
        expect(waiveWith(REF)).toEqual(
          one(`BAD WAIVER daily-recap X:unknown-state: ${REF} is not passing`),
        );
      });

      it('refuses a waiver whose test has not run since its file changed', () => {
        appendFileSync(join(dir, 'home.test.ts'), '\n');
        refreshTree();
        expect(waiveWith(REF)).toEqual(
          one(
            `BAD WAIVER daily-recap X:unknown-state: ${REF} has not run: run npm test`,
          ),
        );
      });

      it('refuses a waiver whose test passed without checking anything', () => {
        earned(REF, { assertions: 0 });
        expect(waiveWith(REF)).toEqual(
          one(`BAD WAIVER daily-recap X:unknown-state: ${REF} checks nothing`),
        );
      });
    });
  });

  describe('receipts only the recorders may write', () => {
    const call = `globalThis.${RECORDER}('screen');\n`;
    const receiptsPath = `'${['.receipts', 'receipts.json'].join('/')}'`;

    it('names every test file that calls the recorder or writes receipts itself', () => {
      put(
        'test/flows/sneaky.flow.test.tsx',
        `test('last week shows', () => {\n  ${call}});\n`,
      );
      put(
        'scripts/__tests__/fake.test.ts',
        `import { writeFileSync } from 'fs';\ntest('x', () => {\n  writeFileSync(${receiptsPath}, '{}');\n});\n`,
      );
      writeSpec(baseSpec({ status: 'building', cases: covered(ALL_IDS) }));
      const out = run('gate');
      expect({
        status: out.status,
        forged: out.lines.filter((l) => l.startsWith('FORGED')).sort(),
      }).toEqual({
        status: 1,
        forged: [
          'FORGED RECEIPT scripts/__tests__/fake.test.ts',
          'FORGED RECEIPT test/flows/sneaky.flow.test.tsx',
        ],
      });
    });

    it('lets the three recorders and the reporter do their job', () => {
      for (const file of [
        'test/renderApp.tsx',
        'test/jest.setup.ts',
        'test/mocks/expoNotifications.ts',
        'scripts/receipts-reporter.cjs',
      ])
        put(file, `${call}const out = ${receiptsPath};\n`);
      writeSpec(baseSpec({ status: 'done', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual({
        status: 0,
        lines: ['daily-recap: 11 cases covered, 0 waived'],
      });
    });

    it('flags a database harness that records receipts before the real Postgres harness exists', () => {
      put(
        'test/db/harness.ts',
        `export const db = { query: async () => [] };\n${call}`,
      );
      writeSpec(baseSpec({ status: 'done', cases: covered(ALL_IDS) }));
      expect(run('gate')).toEqual({
        status: 1,
        lines: [
          'daily-recap: 11 cases covered, 0 waived',
          'FORGED RECEIPT test/db/harness.ts',
        ],
      });
    });
  });
});
