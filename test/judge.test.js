const { appendFileSync, readFileSync, writeFileSync } = require('fs');
const { join } = require('path');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');
const { write } = require('./support/repo');

const TITLE = 'last week shows';
const UNIT = `home.test.ts > ${TITLE}`;
const SOURCE = `test('${TITLE}', () => {
  const line = render('{ not a brace }');
  expect(line).toBe('One line from last week');
});

test('another', () => {
  expect(1).toBe(1);
});
`;

describe('the test judge: does each test check what the person sees?', () => {
  let repo;
  const judge = (...args) => repo.run('judge', ...args);
  const tasks = (...args) => repo.json('judge', '--json', ...args).body.tasks;
  const record = (id, verdict, reason = 'checks the line text') =>
    judge('daily-recap', id, '--verdict', verdict, '--reason', reason);
  const judgeAll = (verdict) => ALL_IDS.forEach((id) => record(id, verdict));
  const verdicts = () =>
    JSON.parse(
      readFileSync(
        join(repo.dir, 'spec', 'judgements', 'daily-recap.json'),
        'utf8',
      ),
    );

  beforeEach(() => {
    repo = gateRepo({ config: { requireJudge: ['daily-recap'] } });
    repo.put('home.test.ts', SOURCE, [{ title: TITLE }, { title: 'another' }]);
    repo.writeSpec(
      baseSpec({ status: 'building', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
  });

  afterEach(() => repo.cleanup());

  it('hands the judge each case with what it asks, what the person sees and the source of its test', () => {
    const [first] = tasks();
    expect(first).toEqual({
      feature: 'daily-recap',
      id: 'R:R1',
      asks: 'WHEN today is logged THE app SHALL show one line from last week',
      quotes: [],
      sees: 'what the person sees for R:R1',
      tests: [
        {
          ref: UNIT,
          source: `test('${TITLE}', () => {\n  const line = render('{ not a brace }');\n  expect(line).toBe('One line from last week');\n});`,
        },
      ],
      hash: first.hash,
      state: 'missing',
      reason: null,
    });
    expect(tasks().map((t) => t.id)).toEqual(ALL_IDS);
    expect(tasks().map((t) => [t.id, t.asks])).toContainEqual([
      'F:dailyRecap@home:failed',
      'dailyRecap in the failed state on home',
    ]);
    expect(judge().lines.slice(0, 9)).toEqual([
      'daily-recap R:R1 (missing)',
      '  the case: WHEN today is logged THE app SHALL show one line from last week',
      '  the person sees: what the person sees for R:R1',
      `  test: ${UNIT}`,
      `    | test('${TITLE}', () => {`,
      "    |   const line = render('{ not a brace }');",
      "    |   expect(line).toBe('One line from last week');",
      '    | });',
      '  record: attest judge daily-recap R:R1 --verdict match|partial|mismatch --reason "<what it checks and misses>"',
    ]);
    expect(judge().lines.filter((l) => l.startsWith('daily-recap '))).toEqual(
      ALL_IDS.map((id) => `daily-recap ${id} (missing)`),
    );
    expect(
      tasks().map((t) => [t.id, t.sees, t.tests.map((x) => x.ref)]),
    ).toEqual(
      ALL_IDS.map((id) => [id, `what the person sees for ${id}`, [UNIT]]),
    );
  });

  it('records a verdict with what was judged, and asks again once the test or the promise changes', () => {
    expect(
      record('R:R1', 'partial', 'checks the text but not that it is one line')
        .lines,
    ).toEqual(['recorded partial for daily-recap R:R1']);
    expect(verdicts().cases['R:R1']).toEqual({
      verdict: 'partial',
      reason: 'checks the text but not that it is one line',
      hash: expect.stringMatching(/^[0-9a-f]{40}$/),
      at: expect.any(String),
    });
    expect(tasks().map((t) => t.id)).not.toContain('R:R1');
    appendFileSync(join(repo.dir, 'home.test.ts'), '\n');
    expect(tasks().find((t) => t.id === 'R:R1')).toBeUndefined();
    writeFileSync(
      join(repo.dir, 'home.test.ts'),
      SOURCE.replace("'One line", "'A line"),
    );
    expect(tasks().find((t) => t.id === 'R:R1').state).toBe('stale');
    record('R:R1', 'match');
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.cases['R:R1'].sees = 'two lines from last week';
    repo.writeSpec(spec);
    expect(tasks().find((t) => t.id === 'R:R1').state).toBe('stale');
  });

  it('asks again when a helper the tests share changes, but not when another test does', () => {
    record('R:R1', 'match');
    repo.put(
      'home.test.ts',
      SOURCE.replace('expect(1).toBe(1);', 'expect(2).toBe(2);'),
      [{ title: TITLE }, { title: 'another' }],
    );
    expect(tasks().map((t) => t.id)).not.toContain('R:R1');
    repo.put(
      'home.test.ts',
      `const render = () => 'One line from last week';\n${SOURCE}`,
      [{ title: TITLE }, { title: 'another' }],
    );
    expect(tasks().find((t) => t.id === 'R:R1').state).toBe('stale');
    record('R:R1', 'match');
    write(
      repo.dir,
      'helpers/screen.ts',
      "module.exports = { line: 'One line' };\n",
    );
    repo.put(
      'home.test.ts',
      `const { line } = require('./helpers/screen');\nconst render = () => 'One line from last week';\n${SOURCE}`,
      [{ title: TITLE }, { title: 'another' }],
    );
    record('R:R1', 'match');
    expect(tasks().map((t) => t.id)).not.toContain('R:R1');
    write(
      repo.dir,
      'helpers/screen.ts',
      "module.exports = { line: 'Two lines' };\n",
    );
    expect(tasks().find((t) => t.id === 'R:R1').state).toBe('stale');
  });

  it('keeps a verdict when a formatter only re-wraps the test, and asks again when what it checks changes', () => {
    record('R:R1', 'match');
    repo.put(
      'home.test.ts',
      `test(\n  '${TITLE}',\n  () => {\n    // the line from last week\n    const line = render(\n      '{ not a brace }',\n    );\n    expect(line).toBe(\n      'One line from last week',\n    );\n  },\n);\n\ntest('another', () => {\n  expect(1).toBe(1);\n});\n`,
      [{ title: TITLE }, { title: 'another' }],
    );
    expect(tasks().map((t) => t.id)).not.toContain('R:R1');
    repo.put(
      'home.test.ts',
      SOURCE.replace("toBe('One line", "toContain('One line"),
      [{ title: TITLE }, { title: 'another' }],
    );
    expect(tasks().find((t) => t.id === 'R:R1').state).toBe('stale');
  });

  it.each([
    [
      'a verdict it does not know',
      ['R:R1', '--verdict', 'fine', '--reason', 'x'],
      'JUDGE REFUSED daily-recap R:R1: --verdict must be match, partial, mismatch',
    ],
    [
      'an empty reason',
      ['R:R1', '--verdict', 'match', '--reason', ' '],
      'JUDGE REFUSED daily-recap R:R1: --reason must say what the test checks and what it misses',
    ],
    [
      'a case that names no test',
      ['R:none', '--verdict', 'match', '--reason', 'x'],
      'JUDGE REFUSED daily-recap R:none: not a case of this spec that names a test',
    ],
  ])('refuses %s, and records nothing', (_label, args, line) => {
    expect(judge('daily-recap', ...args)).toEqual({ status: 1, lines: [line] });
    expect(tasks().find((t) => t.id === 'R:R1').state).toBe('missing');
  });

  it('looks only at specs with intent or that requireJudge names', () => {
    writeFileSync(join(repo.dir, 'attest.json'), JSON.stringify({}));
    expect(judge()).toEqual({
      status: 0,
      lines: ['nothing to judge: every judged case has a current verdict'],
    });
    expect(record('R:R1', 'match')).toEqual({
      status: 1,
      lines: ['JUDGE REFUSED daily-recap: no judged spec has this feature'],
    });
  });

  it('fails a merge on a case not judged, judged stale, partial or mismatched, and passes once all match', () => {
    const run = () => repo.run('gate', '--merge');
    const merge = () => run().lines.filter((l) => /JUDGE/.test(l));
    expect(merge()).toHaveLength(ALL_IDS.length);
    expect(run().status).toBe(1);
    expect(merge()[0]).toBe(
      'NOT JUDGED daily-recap R:R1: no verdict yet; run the test-judge agent',
    );
    judgeAll('match');
    record('R:R1', 'mismatch', 'checks a mock, not the screen');
    record('X:two-writers', 'partial', 'one writer only');
    expect(merge()).toEqual([
      'JUDGED MISMATCH daily-recap R:R1: checks a mock, not the screen',
      'JUDGED PARTIAL daily-recap X:two-writers: one writer only',
    ]);
    expect(repo.run('gate').lines.filter((l) => /JUDGE/.test(l))).toEqual([]);
    expect(run().status).toBe(1);
    record('R:R1', 'match');
    record('X:two-writers', 'match');
    expect(merge()).toEqual([]);
    // A merge needs the spec done; with every case matched, nothing else stands in the way.
    repo.writeSpec(
      baseSpec({ status: 'done', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    judgeAll('match');
    const passing = run();
    expect(passing.status).toBe(0);
    writeFileSync(
      join(repo.dir, 'home.test.ts'),
      SOURCE.replace("'One line", "'A line"),
    );
    expect(merge()[0]).toBe(
      'NOT JUDGED daily-recap R:R1: the case or its test changed since the verdict; run the test-judge agent',
    );
    expect(passing.lines.filter((l) => /JUDGE/.test(l))).toEqual([]);
  });

  it("shows the person's own words, and asks again when a quote behind the case changes", () => {
    write(
      repo.dir,
      'intent/daily-recap/brief.md',
      'Show me what I logged last week.\nJust one line.\n',
    );
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.intent = {
      sources: ['intent/daily-recap/brief.md'],
      quotes: [
        {
          id: 'Q1',
          source: 'intent/daily-recap/brief.md',
          text: 'Show me what I logged last week.',
        },
      ],
    };
    spec.rules[0].from = ['Q1'];
    repo.writeSpec(spec);
    expect(tasks()[0].quotes).toEqual(['Show me what I logged last week.']);
    expect(judge().lines[2]).toBe(
      '  asked for: "Show me what I logged last week."',
    );
    record('R:R1', 'match');
    expect(tasks().map((t) => t.id)).not.toContain('R:R1');
    spec.intent.quotes[0].text = 'Just one line.';
    repo.writeSpec(spec);
    expect(tasks().find((t) => t.id === 'R:R1')).toMatchObject({
      state: 'stale',
      quotes: ['Just one line.'],
    });
  });

  it('reads the source of a table test from the title jest prints, rows included', () => {
    repo.put(
      'table.test.ts',
      "test.each([\n  ['a year', 1],\n  ['two years', 2],\n])('shows %s ago', (_label, n) => {\n  expect(n).toBeGreaterThan(0);\n});\n",
      [{ title: 'shows last week' }],
    );
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.cases['R:R1'].tests = ['table.test.ts > shows a year ago'];
    repo.writeSpec(spec);
    expect(tasks().find((t) => t.id === 'R:R1').tests[0].source).toBe(
      "test.each([\n  ['a year', 1],\n  ['two years', 2],\n])('shows %s ago', (_label, n) => {\n  expect(n).toBeGreaterThan(0);\n});",
    );
  });

  it('tells the agent to build the feature while tests written first are still marked failing', () => {
    repo.put('home.test.ts', SOURCE, [
      { title: TITLE, failing: true },
      { title: 'another' },
    ]);
    expect(repo.run('next').lines).toEqual([
      `daily-recap: implement R:R1 until ${UNIT} passes, then remove .failing from it (and ${ALL_IDS.length - 1} more)`,
    ]);
  });

  it('tells the agent to run the judge once tests pass, then to fix what it found, then that the spec is done', () => {
    const next = () => repo.run('next').lines;
    expect(next()).toEqual([
      `daily-recap: run the test-judge agent: ${ALL_IDS.length} cases to judge (attest judge --feature daily-recap)`,
    ]);
    judgeAll('match');
    record('R:R1', 'mismatch', 'checks a mock, not the screen');
    expect(next()).toEqual([
      'daily-recap: the judge says the test for R:R1 does not check what the person sees (checks a mock, not the screen); strengthen the test, or if the spec is wrong, ask the person',
    ]);
    record('R:R1', 'match');
    expect(next()).toEqual([
      'daily-recap: every case is proven: set status to done',
    ]);
  });

  it('ships a test-judge subagent that can read and run attest but not edit files', () => {
    const text = readFileSync(
      join(__dirname, '..', 'claude', 'agents', 'test-judge.md'),
      'utf8',
    );
    const front = text.split('---')[1];
    expect({
      name: /^name: (.+)$/m.exec(front)?.[1],
      tools: /^tools: (.+)$/m.exec(front)?.[1].split(', '),
      records: text.includes('cli.mjs judge <feature> <case> --verdict'),
    }).toEqual({
      name: 'test-judge',
      tools: ['Read', 'Grep', 'Glob', 'Bash'],
      records: true,
    });
  });

  it('shows the source of every test a case names', () => {
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.cases['R:R1'].tests = [UNIT, 'home.test.ts > another'];
    repo.writeSpec(spec);
    expect(tasks()[0].tests).toEqual([
      {
        ref: UNIT,
        source: expect.stringContaining(
          "expect(line).toBe('One line from last week');",
        ),
      },
      {
        ref: 'home.test.ts > another',
        source: "test('another', () => {\n  expect(1).toBe(1);\n});",
      },
    ]);
  });

  it('shows the whole source of a long test, never a shortened one', () => {
    const body = Array.from(
      { length: 150 },
      (_, i) => `  expect(${i}).toBe(${i});`,
    ).join('\n');
    const long = `test('long', () => {\n${body}\n});`;
    repo.put('home.test.ts', `${SOURCE}\n${long}\n`, [
      { title: TITLE },
      { title: 'another' },
      { title: 'long' },
    ]);
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.cases['R:R1'].tests = ['home.test.ts > long'];
    repo.writeSpec(spec);
    expect(tasks()[0].tests).toEqual([
      { ref: 'home.test.ts > long', source: long },
    ]);
  });

  it('fails a merge again when the promise behind a judged case changes', () => {
    repo.writeSpec(
      baseSpec({ status: 'done', cases: provenBy(ALL_IDS, [UNIT]) }),
    );
    judgeAll('match');
    expect(repo.run('gate', '--merge').status).toBe(0);
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.cases['R:R1'].sees = 'two lines from last week';
    repo.writeSpec(spec);
    const out = repo.run('gate', '--merge');
    expect({
      status: out.status,
      judged: out.lines.filter((l) => /JUDGE/.test(l)),
    }).toEqual({
      status: 1,
      judged: [
        'NOT JUDGED daily-recap R:R1: the case or its test changed since the verdict; run the test-judge agent',
      ],
    });
  });

  it.each([
    [
      'a verdict attest does not know',
      { 'R:R1': { verdict: 'fine', reason: 'x', hash: 'a'.repeat(40) } },
    ],
    [
      'a verdict with no reason',
      { 'R:R1': { verdict: 'match', hash: 'a'.repeat(40) } },
    ],
    ['cases that are a list', []],
  ])(
    'refuses a judgements file with %s, never reading it as judged',
    (_label, cases) => {
      write(
        repo.dir,
        'spec/judgements/daily-recap.json',
        JSON.stringify({ feature: 'daily-recap', cases }),
      );
      expect(judge()).toEqual({
        status: 1,
        lines: ['INVALID spec/judgements/daily-recap.json: malformed'],
      });
    },
  );

  it('reads the right table when two tables share a title template', () => {
    repo.put(
      'tables.test.ts',
      "test.each([['one', 1]])('shows %s', (_l, n) => {\n  expect(n).toBe(1);\n});\ntest.each([['two', 2]])('shows %s', (_l, n) => {\n  expect(n).toBe(2);\n});\n",
      [{ title: 'shows two' }],
    );
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    spec.cases['R:R1'].tests = ['tables.test.ts > shows two'];
    repo.writeSpec(spec);
    expect(tasks()[0].tests[0].source).toBe(
      "test.each([['two', 2]])('shows %s', (_l, n) => {\n  expect(n).toBe(2);\n});",
    );
  });

  it('leaves out a case that names no test and a case that is waived', () => {
    const spec = baseSpec({
      status: 'building',
      cases: provenBy(ALL_IDS, [UNIT]),
    });
    delete spec.cases['R:R1'].tests;
    spec.cases['X:two-writers'] = {
      waiver: { selector: 'lib/a.ts#a', why: 'read only' },
    };
    spec.cases['W:snoozeForToday:refused'] = {
      ...spec.cases['W:snoozeForToday:refused'],
      waiver: { selector: 'lib/a.ts#a', why: 'read only' },
    };
    repo.writeSpec(spec);
    expect(tasks().map((t) => t.id)).toEqual(
      ALL_IDS.filter(
        (id) =>
          !['R:R1', 'X:two-writers', 'W:snoozeForToday:refused'].includes(id),
      ),
    );
  });
});
