const { existsSync, readFileSync, rmSync } = require('fs');
const { join } = require('path');
const { gitRepo, runCli, write } = require('./support/repo');

const BRIEF = `Please add tax to every price.
Show money with two decimals, like $3.50.
No accounts needed.
`;
const SOURCE = 'intent/prices/brief.md';
const quote = (id, text, extra = {}) => ({
  id,
  source: SOURCE,
  text,
  ...extra,
});

const spec = (extra = {}) => ({
  feature: 'prices',
  tier: 'T1',
  status: 'grilling',
  intent: {
    sources: [SOURCE],
    quotes: [
      quote('Q1', 'Please add tax to every price.'),
      quote('Q2', 'Show money with two decimals, like $3.50.'),
      quote('Q3', 'No accounts needed.', { out: 'a non-goal' }),
    ],
  },
  rules: [
    {
      id: 'tax',
      from: ['Q1'],
      ears: 'THE app SHALL add 10 percent tax to every price',
    },
    { id: 'money', from: ['Q2'], ears: 'THE app SHALL show two decimals' },
  ],
  cases: {
    'R:tax': { sees: 'a $10.00 price shows $11.00' },
    'R:money': { sees: '$3.5 shows as $3.50' },
  },
  ...extra,
});

describe('the spec traces back to what the person asked for', () => {
  let dir;
  const put = (s) => write(dir, 'spec/features/prices.json', JSON.stringify(s));
  const run = (...args) => runCli(args, { cwd: dir });

  beforeEach(() => {
    dir = gitRepo('attest-intent-');
    write(dir, SOURCE, BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('maps every quote to what answers it, and exits 0 when all is answered', () => {
    put(spec());
    expect(run('trace', 'spec/features/prices.json')).toEqual({
      status: 0,
      lines: [
        'Q1 "Please add tax to every price." -> R:tax',
        'Q2 "Show money with two decimals, like $3.50." -> R:money',
        'Q3 "No accounts needed." -> out of scope: a non-goal',
      ],
    });
  });

  it('names a quote nothing answers, a rule nobody asked for, and a quote not in its source', () => {
    const s = spec();
    s.rules[1].from = undefined;
    s.rules.push({ id: 'free-shipping', ears: 'THE app SHALL ship for free' });
    s.intent.quotes[0].text = 'Please add VAT to every price.';
    put(s);
    expect(run('trace', 'spec/features/prices.json')).toEqual({
      status: 1,
      lines: [
        'Q1 "Please add VAT to every price." -> R:tax',
        'Q2 "Show money with two decimals, like $3.50." -> NOTHING',
        'Q3 "No accounts needed." -> out of scope: a non-goal',
        'QUOTE NOT FOUND prices Q1: "Please add VAT to every price." is not in intent/prices/brief.md; quote it exactly',
        'UNADDRESSED prices Q2: "Show money with two decimals, like $3.50." has no rule, fact or write; answer it or mark it out of scope',
        'UNQUOTED prices: "Please add tax to every price." (intent/prices/brief.md:1) is not quoted; quote it and answer it, or give it an "out" reason',
        'UNSOURCED prices R:money: no quote asks for this; cite one, or ask the person and save the answer as a source',
        'UNSOURCED prices R:free-shipping: no quote asks for this; cite one, or ask the person and save the answer as a source',
      ],
    });
  });

  it('reads a quote loosely across line breaks and curly quotes, and trusts a paraphrase of a picture', () => {
    write(
      dir,
      SOURCE,
      'Please add tax\nto every ‘price’.\nShow money with two decimals, like $3.50.\nNo accounts needed.\n',
    );
    const s = spec();
    s.intent.quotes[0].text = "please add tax to every 'price'.";
    s.intent.sources.push('intent/prices/sketch.png');
    write(dir, 'intent/prices/sketch.png', 'not really a png');
    s.intent.quotes.push({
      id: 'Q4',
      source: 'intent/prices/sketch.png',
      text: 'The total sits under the list',
      paraphrase: true,
    });
    s.rules.push({
      id: 'total',
      from: ['Q4'],
      ears: 'THE app SHALL show the total under the list',
    });
    s.cases['R:total'] = { sees: 'the total is the last line' };
    put(s);
    const traced = run('trace', 'spec/features/prices.json');
    expect({
      status: traced.status,
      notFound: traced.lines.filter((l) => l.startsWith('QUOTE NOT FOUND')),
    }).toEqual({ status: 0, notFound: [] });
  });

  it('still checks a quote marked as a paraphrase when its source is text', () => {
    const s = spec();
    s.intent.quotes[0] = {
      ...s.intent.quotes[0],
      text: 'Please add VAT.',
      paraphrase: true,
    };
    put(s);
    const traced = run('trace', 'spec/features/prices.json');
    expect({ status: traced.status, last: traced.lines.slice(-2) }).toEqual({
      status: 1,
      last: [
        'QUOTE NOT FOUND prices Q1: "Please add VAT." is not in intent/prices/brief.md; quote it exactly',
        'UNQUOTED prices: "Please add tax to every price." (intent/prices/brief.md:1) is not quoted; quote it and answer it, or give it an "out" reason',
      ],
    });
  });

  it('traces facts and writes as well as rules', () => {
    const s = spec();
    s.facts = [
      {
        id: 'total',
        from: ['Q2'],
        states: ['shown', 'empty'],
        surfaces: ['cart'],
      },
    ];
    s.facts.push({ id: 'stock', states: ['some', 'none'], surfaces: ['cart'] });
    s.writes = [
      { id: 'save-cart', store: 'device', failures: ['full'] },
      {
        id: 'save-price',
        from: ['Q1'],
        store: 'server',
        failures: ['refused'],
      },
    ];
    put(s);
    const traced = run('trace', 'spec/features/prices.json');
    expect({ status: traced.status, lines: traced.lines }).toEqual({
      status: 1,
      lines: [
        'Q1 "Please add tax to every price." -> R:tax, W:save-price',
        'Q2 "Show money with two decimals, like $3.50." -> R:money, F:total',
        'Q3 "No accounts needed." -> out of scope: a non-goal',
        'UNSOURCED prices F:stock: no quote asks for this; cite one, or ask the person and save the answer as a source',
        'UNSOURCED prices W:save-cart: no quote asks for this; cite one, or ask the person and save the answer as a source',
      ],
    });
  });

  it('names a source that was never saved', () => {
    rmSync(join(dir, SOURCE));
    put(spec());
    expect(run('trace', 'spec/features/prices.json').lines.at(-1)).toBe(
      'MISSING SOURCE prices: intent/prices/brief.md is not in the repo; save what was asked for there',
    );
  });

  it.each([
    [
      'a rule citing a quote that does not exist',
      (s) => (s.rules[0].from = ['Q9']),
      'rule tax cites Q9, which is not a quote',
    ],
    [
      'a quote whose source is not listed',
      (s) => (s.intent.quotes[0].source = 'other.md'),
      'quote Q1 source other.md is not in intent sources',
    ],
    [
      'a quote out of scope with no reason',
      (s) => (s.intent.quotes[2].out = ' '),
      'quote Q3 out must say why it is out of scope',
    ],
    [
      'a rule citing quotes with no intent block',
      (s) => delete s.intent,
      'rule tax cites quotes but the spec has no intent',
    ],
  ])('refuses %s as INVALID', (_label, change, reason) => {
    const s = spec();
    change(s);
    put(s);
    expect(run('cases', 'spec/features/prices.json')).toEqual({
      status: 1,
      lines: [`INVALID spec/features/prices.json: ${reason}`],
    });
  });
});

describe('a person approves the spec before it is built', () => {
  let dir;
  const put = (s) => write(dir, 'spec/features/prices.json', JSON.stringify(s));
  const run = (...args) => runCli(args, { cwd: dir });
  const approval = () =>
    JSON.parse(
      readFileSync(join(dir, 'spec', 'approvals', 'prices.json'), 'utf8'),
    );

  beforeEach(() => {
    dir = gitRepo('attest-approve-');
    write(dir, SOURCE, BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('shows the person what will be built, what they will see and what was left out, and how to approve', () => {
    put(spec());
    expect(run('approve', 'spec/features/prices.json')).toEqual({
      status: 0,
      lines: [
        'prices (T1, grilling), from intent/prices/brief.md',
        'What will be built:',
        '  tax: THE app SHALL add 10 percent tax to every price',
        '      asked for in Q1: "Please add tax to every price."',
        '  money: THE app SHALL show two decimals',
        '      asked for in Q2: "Show money with two decimals, like $3.50."',
        'What the person sees:',
        '  R:tax: a $10.00 price shows $11.00',
        '  R:money: $3.5 shows as $3.50',
        'Left out on purpose:',
        '  Q3 "No accounts needed.": a non-goal',
        'To approve, the person runs: attest approve spec/features/prices.json --by "<their name>"',
      ],
    });
  });

  it('records who approved what, and refuses while the spec has gaps', () => {
    const gappy = spec();
    delete gappy.cases['R:money'];
    gappy.rules[0].from = undefined;
    put(gappy);
    const refused = run('approve', 'spec/features/prices.json', '--by', 'Sam');
    expect({
      status: refused.status,
      gaps: refused.lines.filter((l) => /^[A-Z]{2,}/.test(l)),
      saved: existsSync(join(dir, 'spec', 'approvals', 'prices.json')),
    }).toEqual({
      status: 1,
      gaps: [
        'UNADDRESSED prices Q1: "Please add tax to every price." has no rule, fact or write; answer it or mark it out of scope',
        'UNSOURCED prices R:tax: no quote asks for this; cite one, or ask the person and save the answer as a source',
        'NO SEES prices R:money: say what the person sees before approval',
      ],
      saved: false,
    });
    put(spec());
    expect(
      run('approve', 'spec/features/prices.json', '--by', 'Sam').lines[0],
    ).toMatch(
      /^approved prices by Sam on \d{4}-\d\d-\d\d; saved spec\/approvals\/prices\.json$/,
    );
    expect({
      by: approval().by,
      rules: Object.keys(approval().digest?.items ?? {})
        .filter((name) => name.startsWith('rule '))
        .sort(),
    }).toEqual({
      by: 'Sam',
      rules: ['rule money', 'rule tax'],
    });
  });

  it('fails a spec being built that nobody approved, then names each change made after approval', () => {
    const notApproved =
      'NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json';
    for (const status of ['building', 'done']) {
      put(spec({ status }));
      const out = run('gate');
      expect({ status: out.status, first: out.lines[0] }).toEqual({
        status: 1,
        first: notApproved,
      });
    }
    put(spec());
    run('approve', 'spec/features/prices.json', '--by', 'Sam');
    const changed = spec({ status: 'building', tier: 'T2' });
    changed.rules[0].ears = 'THE app SHALL add 20 percent tax to every price';
    changed.rules.push({
      id: 'round',
      from: ['Q2'],
      ears: 'THE app SHALL round half up',
    });
    changed.cases['R:money'].sees = '$3.5 shows as 3.50';
    changed.cases['R:round'] = { sees: '$1.005 shows $1.01' };
    put(changed);
    expect(run('gate').status).toBe(1);
    expect(run('gate').lines.filter((l) => l.startsWith('CHANGED'))).toEqual(
      [
        'tier T1 -> T2',
        'rule tax changed',
        'rule round added',
        'what the person sees in R:money changed',
        'what the person sees in R:round added',
      ].map(
        (c) =>
          `CHANGED SINCE APPROVAL prices: ${c}; Sam approved it on ${approval().at.slice(0, 10)}`,
      ),
    );
  });

  it('names a fact, a write or a quote changed since approval', () => {
    const approved = spec();
    approved.facts = [
      {
        id: 'total',
        from: ['Q2'],
        states: ['shown', 'empty'],
        surfaces: ['cart'],
      },
    ];
    approved.writes = [
      { id: 'save-cart', from: ['Q2'], store: 'device', failures: ['full'] },
    ];
    for (const id of [
      'F:total@cart:shown',
      'F:total@cart:empty',
      'W:save-cart:full',
    ])
      approved.cases[id] = { sees: `what the person sees for ${id}` };
    put(approved);
    run('approve', 'spec/features/prices.json', '--by', 'Sam');
    const changed = JSON.parse(
      JSON.stringify({ ...approved, status: 'building' }),
    );
    changed.facts[0].surfaces = ['cart', 'receipt'];
    changed.writes[0].failures = ['full', 'blocked'];
    changed.intent.quotes[2].out = 'not this year';
    put(changed);
    const stamp = `; Sam approved it on ${new Date().toISOString().slice(0, 10)}`;
    const out = run('gate');
    expect({
      status: out.status,
      changed: out.lines.filter((l) => l.startsWith('CHANGED')),
    }).toEqual({
      status: 1,
      changed: [
        'quote Q3 changed',
        'fact total changed',
        'write save-cart changed',
      ].map((c) => `CHANGED SINCE APPROVAL prices: ${c}${stamp}`),
    });
    const removed = JSON.parse(JSON.stringify(changed));
    removed.facts = [];
    removed.writes = [];
    removed.rules = removed.rules.filter((r) => r.id !== 'money');
    removed.intent.quotes = removed.intent.quotes.filter((q) => q.id !== 'Q3');
    for (const id of [
      'R:money',
      'F:total@cart:shown',
      'F:total@cart:empty',
      'W:save-cart:full',
    ])
      delete removed.cases[id];
    put(removed);
    expect(
      run('gate')
        .lines.filter((l) => l.startsWith('CHANGED'))
        .map((l) => l.split(': ')[1].split(';')[0]),
    ).toEqual([
      'quote Q3 removed',
      'rule money removed',
      'fact total removed',
      'write save-cart removed',
      'what the person sees in F:total@cart:empty removed',
      'what the person sees in F:total@cart:shown removed',
      'what the person sees in R:money removed',
      'what the person sees in W:save-cart:full removed',
    ]);
  });

  it('names a fact, a write or a quote added since approval', () => {
    put(spec());
    run('approve', 'spec/features/prices.json', '--by', 'Sam');
    const grown = spec({ status: 'building' });
    grown.intent.quotes.push(
      quote('Q4', 'No accounts needed.', { out: 'still a non-goal' }),
    );
    grown.facts = [
      {
        id: 'total',
        from: ['Q2'],
        states: ['shown', 'empty'],
        surfaces: ['cart'],
      },
    ];
    grown.writes = [
      { id: 'save-cart', from: ['Q2'], store: 'device', failures: ['full'] },
    ];
    for (const id of [
      'F:total@cart:shown',
      'F:total@cart:empty',
      'W:save-cart:full',
    ])
      grown.cases[id] = { sees: `what the person sees for ${id}` };
    put(grown);
    const out = run('gate');
    expect({
      status: out.status,
      changed: out.lines
        .filter((l) => l.startsWith('CHANGED'))
        .map((l) => l.split(': ')[1].split(';')[0]),
    }).toEqual({
      status: 1,
      changed: [
        'quote Q4 added',
        'fact total added',
        'write save-cart added',
        'what the person sees in F:total@cart:empty added',
        'what the person sees in F:total@cart:shown added',
        'what the person sees in W:save-cart:full added',
      ],
    });
  });

  it('never asks for approval of a spec with no intent block, as before', () => {
    const old = spec({ status: 'building' });
    delete old.intent;
    for (const r of old.rules) delete r.from;
    put(old);
    expect(run('gate')).toEqual({
      status: 1,
      lines: ['UNCOVERED prices R:tax', 'UNCOVERED prices R:money'],
    });
  });

  it('ignores test names and status when deciding what changed: those prove the spec, not what it promises', () => {
    put(spec());
    run('approve', 'spec/features/prices.json', '--by', 'Sam');
    const built = spec({ status: 'building' });
    built.cases['R:tax'].tests = ['prices.test.js > adds tax'];
    put(built);
    expect(run('gate').lines.some((l) => /APPROVED/.test(l))).toBe(false);
  });
});

describe('attest next says the one thing to do next, and who does it', () => {
  let dir;
  const put = (s) => write(dir, 'spec/features/prices.json', JSON.stringify(s));
  const next = () => runCli(['next'], { cwd: dir });

  beforeEach(() => {
    dir = gitRepo('attest-next-');
    write(dir, SOURCE, BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('walks a feature from a saved request to a built spec', () => {
    expect(next().lines).toEqual([
      'prices: write spec/features/prices.json from intent/prices/ with the spec-grill skill, quoting it in an intent block',
    ]);
    const unanswered = spec();
    unanswered.rules.pop();
    put(unanswered);
    expect(next().lines).toEqual([
      'prices: answer Q2 with a rule, fact or write, or mark it out of scope with the reason',
    ]);
    const unseen = spec();
    delete unseen.cases['R:money'];
    put(unseen);
    expect(next().lines).toEqual([
      'prices: say what the person sees in R:money',
    ]);
    put(spec());
    expect(next().lines).toEqual([
      'prices: ASK THE PERSON: show the person the spec with attest approve spec/features/prices.json and ask them to approve it',
    ]);
    runCli(['approve', 'spec/features/prices.json', '--by', 'Sam'], {
      cwd: dir,
    });
    expect(next().lines).toEqual([
      'prices: the person approved it: set status to building and write a failing test for each case (test-architect agent)',
    ]);
    put(spec({ status: 'building' }));
    expect(next().lines).toEqual([
      'prices: write a test for R:tax that checks what the person sees: a $10.00 price shows $11.00 (and 1 more)',
    ]);
  });

  it('gives exactly one step per feature when features are at different stages', () => {
    put(spec());
    write(dir, 'intent/stock/notes.md', 'Show how many are left.\n');
    const other = spec({ feature: 'stock' });
    other.intent = {
      sources: ['intent/stock/notes.md'],
      quotes: [
        {
          id: 'Q1',
          source: 'intent/stock/notes.md',
          text: 'Show how many are left.',
        },
      ],
    };
    other.rules = [{ id: 'left', ears: 'THE app SHALL show the count left' }];
    other.cases = { 'R:left': { sees: '3 left' } };
    write(dir, 'spec/features/stock.json', JSON.stringify(other));
    expect(next().lines).toEqual([
      'prices: ASK THE PERSON: show the person the spec with attest approve spec/features/prices.json and ask them to approve it',
      'stock: answer Q1 with a rule, fact or write, or mark it out of scope with the reason (and 1 more)',
    ]);
  });

  it('asks the person again, naming what moved, when an approved spec changes', () => {
    put(spec());
    runCli(['approve', 'spec/features/prices.json', '--by', 'Sam'], {
      cwd: dir,
    });
    const changed = spec({ status: 'building' });
    changed.rules[0].ears = 'THE app SHALL add 20 percent tax';
    put(changed);
    expect(next().lines).toEqual([
      'prices: ASK THE PERSON: the spec changed since it was approved (rule tax changed); show it with attest approve spec/features/prices.json and ask the person to approve again',
    ]);
  });

  it('gives each step as JSON with who does it', () => {
    write(dir, 'attest.json', '{}');
    put(spec());
    const out = runCli(['next', '--json'], { cwd: dir });
    expect(JSON.parse(out.lines.join('\n'))).toEqual({
      schema: 1,
      enrolled: true,
      steps: [
        {
          id: 'effad7ff',
          feature: 'prices',
          who: 'person',
          line: 'show the person the spec with attest approve spec/features/prices.json and ask them to approve it',
          more: 0,
        },
      ],
    });
  });

  it('asks the person what to build when no request is waiting and there is no spec', () => {
    rmSync(join(dir, 'intent'), { recursive: true });
    expect(next()).toEqual({
      status: 0,
      lines: [
        'ASK THE PERSON: no spec yet: ask the person what to build, save their words in intent/<feature>/request.md, then run attest next again',
      ],
    });
  });
});

describe('the reference app', () => {
  it('traces every sentence of its brief', () => {
    const out = runCli(
      ['trace', 'spec/features/split-bill.json', '--root', '.'],
      { cwd: join(__dirname, '..', 'examples', 'split-bill') },
    );
    expect({
      status: out.status,
      unanswered: out.lines.filter((l) =>
        / -> NOTHING$|^[A-Z ]+ split-bill/.test(l),
      ),
    }).toEqual({
      status: 0,
      unanswered: [],
    });
  });
});

describe('the harness when proof goes stale, input is hostile, a run is partial, or it runs from elsewhere', () => {
  let dir;
  const put = (s) => write(dir, 'spec/features/prices.json', JSON.stringify(s));
  const run = (...args) => runCli(args, { cwd: dir });

  beforeEach(() => {
    dir = gitRepo('attest-harness-edges-');
    write(dir, SOURCE, BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fails an approved spec once the request it quotes is edited so the quote is gone', () => {
    put(spec());
    run('approve', 'spec/features/prices.json', '--by', 'Sam');
    put(spec({ status: 'building' }));
    write(
      dir,
      SOURCE,
      BRIEF.replace('Please add tax to every price.', 'Please add VAT.'),
    );
    const out = run('gate');
    expect({ status: out.status, first: out.lines[0] }).toEqual({
      status: 1,
      first:
        'QUOTE NOT FOUND prices Q1: "Please add tax to every price." is not in intent/prices/brief.md; quote it exactly',
    });
  });

  it.each([
    [
      'an approval file that is not JSON',
      'spec/approvals/prices.json',
      '{ "by": ',
      'INVALID spec/approvals/prices.json: malformed',
    ],
    [
      'an approval cut off before its content',
      'spec/approvals/prices.json',
      '{"feature": "prices", "by": "Sam"}',
      'INVALID spec/approvals/prices.json: malformed',
    ],
    [
      'a judgements file that is not JSON',
      'spec/judgements/prices.json',
      '[1, 2',
      'INVALID spec/judgements/prices.json: malformed',
    ],
  ])(
    'refuses %s by name, never reading it as approved or judged',
    (_label, file, body, line) => {
      put(
        spec({
          status: 'building',
          cases: {
            ...spec().cases,
            'R:tax': { sees: 'tax', tests: ['p.test.js > adds tax'] },
          },
        }),
      );
      write(dir, file, body);
      const command = file.includes('judgements') ? ['judge'] : ['gate'];
      const out = run(...command);
      expect({ status: out.status, last: out.lines.at(-1) }).toEqual({
        status: 1,
        last: line,
      });
    },
  );

  it.each([
    [
      'a source path that leaves the repo',
      (s) => {
        s.intent.sources.push('../outside.md');
        s.intent.quotes.push({
          id: 'Q4',
          source: '../outside.md',
          text: 'x',
          out: 'n/a',
        });
      },
      'MISSING SOURCE prices: ../outside.md is not in the repo; save what was asked for there',
    ],
  ])('names %s', (_label, change, line) => {
    const s = spec();
    change(s);
    put(s);
    expect(run('trace', 'spec/features/prices.json').lines.at(-1)).toBe(line);
  });

  it.each([
    [
      'a quote whose text is a number',
      (s) => (s.intent.quotes[0].text = 5),
      'quote Q1 has no text',
    ],
    [
      'quotes that are not a list',
      (s) => (s.intent.quotes = {}),
      'intent quotes must be a list',
    ],
    [
      'a from that is not a list',
      (s) => (s.rules[0].from = 'Q1'),
      'rule tax from must be a list of quote ids',
    ],
  ])('refuses %s as INVALID', (_label, change, reason) => {
    const s = spec();
    change(s);
    put(s);
    expect(run('trace', 'spec/features/prices.json')).toEqual({
      status: 1,
      lines: [`INVALID spec/features/prices.json: ${reason}`],
    });
  });

  it('keeps every case it did not judge listed after a partial judging run', () => {
    put(
      spec({
        status: 'building',
        cases: {
          'R:tax': { sees: 'tax', tests: ['p.test.js > adds tax'] },
          'R:money': { sees: '$3.50', tests: ['p.test.js > shows money'] },
        },
      }),
    );
    write(
      dir,
      'p.test.js',
      "test('adds tax', () => {\n  expect(1).toBe(1);\n});\ntest('shows money', () => {\n  expect(2).toBe(2);\n});\n",
    );
    run(
      'judge',
      'prices',
      'R:tax',
      '--verdict',
      'match',
      '--reason',
      'checks the taxed price',
    );
    expect(run('judge').lines.filter((l) => /^prices /.test(l))).toEqual([
      'prices R:money (missing)',
    ]);
  });

  it('works the same from another folder with options in any order', () => {
    const other = gitRepo('attest-harness-other-');
    try {
      put(spec());
      const inside = (...args) => runCli(args, { cwd: dir });
      const from = (...args) => runCli(args, { cwd: other });
      for (const [here, there] of [
        [['next'], ['next', '--root', dir]],
        [['next'], ['--root', dir, 'next']],
        [['next'], [`--root=${dir}`, 'next']],
        [
          ['trace', 'spec/features/prices.json'],
          ['trace', `--root=${dir}`, 'spec/features/prices.json'],
        ],
        [
          ['approve', 'spec/features/prices.json'],
          ['approve', '--root', dir, 'spec/features/prices.json'],
        ],
        [
          ['approve', 'spec/features/prices.json'],
          ['approve', 'spec/features/prices.json', `--root=${dir}`],
        ],
      ])
        expect(from(...there)).toEqual(inside(...here));
      expect(
        from(
          'approve',
          `--root=${dir}`,
          '--by=Sam',
          'spec/features/prices.json',
        ).lines[0],
      ).toMatch(
        /^approved prices by Sam on \d{4}-\d\d-\d\d; saved spec\/approvals\/prices\.json$/,
      );
      expect(existsSync(join(dir, 'spec', 'approvals', 'prices.json'))).toBe(
        true,
      );
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});
