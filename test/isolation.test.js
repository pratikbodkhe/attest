const { readFileSync, writeFileSync } = require('fs');
const { join } = require('path');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');
const { write } = require('./support/repo');

// Each check here starts from a spec that passes: done, every case proven by a test that ran,
// approved. Then one thing changes, and that check must be the only reason the gate fails.

const TITLE = 'last week shows';
const UNIT = `home.test.ts > ${TITLE}`;
const SOURCE = `test('${TITLE}', () => {\n  expect(render()).toBe('One line from last week');\n});\n`;
const BRIEF = 'Show me one line from last week.\n';
const BRIEF_PATH = 'intent/daily-recap/brief.md';
const PASSING = 'daily-recap: 11 cases covered, 0 waived';
const COUNTED = 'verified against 1 human-approved spec';

const withIntent = (extra = {}) => {
  const spec = baseSpec({
    status: 'done',
    cases: provenBy(ALL_IDS, [UNIT]),
    ...extra,
  });
  spec.intent = {
    sources: [BRIEF_PATH],
    quotes: [
      {
        id: 'Q1',
        source: BRIEF_PATH,
        text: 'Show me one line from last week.',
      },
      {
        id: 'Q2',
        source: BRIEF_PATH,
        text: 'one line',
        out: 'the same ask as Q1',
      },
    ],
  };
  for (const list of [spec.rules, spec.facts, spec.writes])
    for (const e of list) e.from = ['Q1'];
  return spec;
};

describe('each harness check is enough on its own to fail a spec that otherwise passes', () => {
  let repo;
  const gate = (...args) => repo.run('gate', ...args);
  const approve = () =>
    repo.run('approve', 'spec/features/daily-recap.json', '--by', 'Sam');

  beforeEach(() => {
    repo = gateRepo();
    repo.put('home.test.ts', SOURCE, [{ title: TITLE }]);
    write(repo.dir, BRIEF_PATH, BRIEF);
    repo.writeSpec(withIntent());
  });

  afterEach(() => repo.cleanup());

  it('passes once approved, and fails with NOT APPROVED as its only line before', () => {
    expect(gate()).toEqual({
      status: 1,
      lines: [
        'NOT APPROVED daily-recap: a person approves the spec before it is built; show it with attest approve spec/features/daily-recap.json',
        PASSING,
      ],
    });
    approve();
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
    expect(gate('--merge')).toEqual({ status: 0, lines: [PASSING, COUNTED] });
  });

  it('fails with only CHANGED SINCE APPROVAL once an approved rule is edited', () => {
    approve();
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
    const edited = withIntent();
    edited.rules[0].ears =
      'WHEN today is logged THE app SHALL show two lines from last week';
    repo.writeSpec(edited);
    const out = gate();
    expect({
      status: out.status,
      lines: out.lines.map((l) => l.split(';')[0]),
    }).toEqual({
      status: 1,
      lines: ['CHANGED SINCE APPROVAL daily-recap: rule R1 changed', PASSING],
    });
  });

  const covered = (s, ids) => {
    for (const id of ids)
      s.cases[id] = { sees: `what the person sees for ${id}`, tests: [UNIT] };
  };
  it.each([
    [
      'a fact changed',
      (s) => (s.facts[0].kind = 'screen'),
      ['fact dailyRecap changed'],
      11,
    ],
    [
      'a write changed',
      (s) => (s.writes[0].store = 'server'),
      ['write snoozeForToday changed'],
      11,
    ],
    [
      'a quote changed',
      (s) => (s.intent.quotes[1].out = 'covered by Q1'),
      ['quote Q2 changed'],
      11,
    ],
    [
      'a promise changed',
      (s) => (s.cases['R:R1'].sees = 'two lines'),
      ['what the person sees in R:R1 changed'],
      11,
    ],
    [
      'a rule added',
      (s) => {
        s.rules.push({
          id: 'R2',
          from: ['Q1'],
          ears: 'THE app SHALL show the year',
        });
        covered(s, ['R:R2']);
      },
      ['rule R2 added', 'what the person sees in R:R2 added'],
      12,
    ],
    [
      'a fact added',
      (s) => {
        s.facts.push({
          id: 'streak',
          from: ['Q1'],
          states: ['shown', 'hidden'],
          surfaces: ['home'],
        });
        covered(s, ['F:streak@home:shown', 'F:streak@home:hidden']);
      },
      [
        'fact streak added',
        'what the person sees in F:streak@home:hidden added',
        'what the person sees in F:streak@home:shown added',
      ],
      13,
    ],
    [
      'a write added',
      (s) => {
        s.writes.push({
          id: 'pin',
          from: ['Q1'],
          store: 'phone',
          failures: ['refused'],
        });
        covered(s, ['W:pin:refused']);
      },
      ['write pin added', 'what the person sees in W:pin:refused added'],
      12,
    ],
    [
      'a quote added',
      (s) =>
        s.intent.quotes.push({
          id: 'Q3',
          source: BRIEF_PATH,
          text: 'from last week',
          out: 'part of Q1',
        }),
      ['quote Q3 added'],
      11,
    ],
    [
      'a rule removed',
      (s) => {
        s.rules = [];
        delete s.cases['R:R1'];
      },
      ['rule R1 removed', 'what the person sees in R:R1 removed'],
      10,
    ],
    [
      'a fact removed',
      (s) => {
        s.facts = [];
        delete s.cases['F:dailyRecap@home:loaded'];
        delete s.cases['F:dailyRecap@home:failed'];
      },
      [
        'fact dailyRecap removed',
        'what the person sees in F:dailyRecap@home:failed removed',
        'what the person sees in F:dailyRecap@home:loaded removed',
      ],
      9,
    ],
    [
      'a write removed',
      (s) => {
        s.writes = [];
        delete s.cases['W:snoozeForToday:refused'];
      },
      [
        'write snoozeForToday removed',
        'what the person sees in W:snoozeForToday:refused removed',
      ],
      10,
    ],
    ['a quote removed', (s) => s.intent.quotes.pop(), ['quote Q2 removed'], 11],
  ])(
    'fails with only CHANGED SINCE APPROVAL once %s',
    (_label, change, changes, cases) => {
      approve();
      expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
      const edited = withIntent();
      change(edited);
      repo.writeSpec(edited);
      const out = gate();
      expect({
        status: out.status,
        lines: out.lines.map((l) => l.split(';')[0]),
      }).toEqual({
        status: 1,
        lines: [
          ...changes.map((c) => `CHANGED SINCE APPROVAL daily-recap: ${c}`),
          `daily-recap: ${cases} cases covered, 0 waived`,
        ],
      });
    },
  );

  it('fails a building spec that otherwise passes with NOT APPROVED as its only line', () => {
    repo.writeSpec(withIntent({ status: 'building' }));
    expect(gate()).toEqual({
      status: 1,
      lines: [
        'NOT APPROVED daily-recap: a person approves the spec before it is built; show it with attest approve spec/features/daily-recap.json',
        PASSING,
      ],
    });
  });

  it.each([
    ['attest.json', { guardRoots: ['test'] }, { guardRoots: ['test', 'e2e'] }],
    [
      'app.config.json',
      { apiUrl: 'https://one.invalid' },
      { apiUrl: 'https://two.invalid' },
    ],
  ])(
    'fails with every receipt NOT RUN, and nothing else, once %s is edited after the run',
    (file, before, after) => {
      repo.put(file, JSON.stringify(before));
      approve();
      expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
      write(repo.dir, file, JSON.stringify(after));
      expect(gate()).toEqual({
        status: 1,
        lines: ALL_IDS.map(
          (id) => `NOT RUN daily-recap ${id} ${UNIT}: run npm test`,
        ),
      });
    },
  );

  it('fails with only QUOTE NOT FOUND once the request is edited so the quote is gone', () => {
    approve();
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
    write(repo.dir, BRIEF_PATH, 'Show me one line from last year.\n');
    expect(gate()).toEqual({
      status: 1,
      lines: [
        'QUOTE NOT FOUND daily-recap Q1: "Show me one line from last week." is not in intent/daily-recap/brief.md; quote it exactly',
        PASSING,
      ],
    });
  });

  it('never reads a malformed approval as approved: INVALID is the only line', () => {
    approve();
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
    const file = join(repo.dir, 'spec', 'approvals', 'daily-recap.json');
    const approved = JSON.parse(readFileSync(file, 'utf8'));
    for (const malformed of [{ by: 'Sam' }, { ...approved, by: 5 }]) {
      writeFileSync(file, JSON.stringify(malformed));
      expect(gate()).toEqual({
        status: 1,
        lines: ['INVALID spec/approvals/daily-recap.json: malformed'],
      });
    }
  });
});

describe('each test-judge verdict is enough on its own to fail a merge that otherwise passes', () => {
  let repo;
  const merge = () => repo.run('gate', '--merge');
  const record = (id, verdict, reason = 'checks the line') =>
    repo.run(
      'judge',
      'daily-recap',
      id,
      '--verdict',
      verdict,
      '--reason',
      reason,
    );
  const matchAll = () => ALL_IDS.forEach((id) => record(id, 'match'));

  beforeEach(() => {
    repo = gateRepo({ config: { requireJudge: ['daily-recap'] } });
    repo.put('home.test.ts', SOURCE, [{ title: TITLE }]);
    repo.writeSpec(
      baseSpec({ status: 'done', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    matchAll();
  });

  afterEach(() => repo.cleanup());

  it('passes with every case matched', () => {
    expect(merge()).toEqual({ status: 0, lines: [PASSING] });
  });

  it.each([
    ['partial', 'JUDGED PARTIAL daily-recap R:R1: checks the line'],
    ['mismatch', 'JUDGED MISMATCH daily-recap R:R1: checks the line'],
  ])('fails with only the %s verdict', (verdict, line) => {
    record('R:R1', verdict);
    expect(merge()).toEqual({ status: 1, lines: [PASSING, line] });
  });

  it('fails with only NOT JUDGED once a case has no verdict, while plain gate still passes', () => {
    const file = join(repo.dir, 'spec', 'judgements', 'daily-recap.json');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    delete saved.cases['R:R1'];
    writeFileSync(file, JSON.stringify(saved));
    expect(merge()).toEqual({
      status: 1,
      lines: [
        PASSING,
        'NOT JUDGED daily-recap R:R1: no verdict yet; run the test-judge agent',
      ],
    });
    expect(repo.run('gate')).toEqual({ status: 0, lines: [PASSING] });
  });

  it.each(['partial', 'mismatch'])(
    'leaves plain gate passing with a %s verdict: only a merge asks for the judge',
    (verdict) => {
      record('R:R1', verdict);
      expect(repo.run('gate')).toEqual({ status: 0, lines: [PASSING] });
    },
  );

  it('fails with only NOT JUDGED once a judged test changes and runs again', () => {
    repo.put('home.test.ts', SOURCE.replace("'One line", "'A line"), [
      { title: TITLE },
    ]);
    expect(merge()).toEqual({
      status: 1,
      lines: [
        PASSING,
        ...ALL_IDS.map(
          (id) =>
            `NOT JUDGED daily-recap ${id}: the case or its test changed since the verdict; run the test-judge agent`,
        ),
      ],
    });
    // Only a merge asks for the judge: plain gate still passes with a stale verdict.
    expect(repo.run('gate')).toEqual({ status: 0, lines: [PASSING] });
  });

  it('fails with only NOT JUDGED once the promise behind a judged case changes', () => {
    const spec = baseSpec({ status: 'done', cases: provenBy(ALL_IDS, [UNIT]) });
    spec.cases['R:R1'].sees = 'two lines from last week';
    repo.writeSpec(spec);
    expect(merge()).toEqual({
      status: 1,
      lines: [
        PASSING,
        'NOT JUDGED daily-recap R:R1: the case or its test changed since the verdict; run the test-judge agent',
      ],
    });
  });
});
