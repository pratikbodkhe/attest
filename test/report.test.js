const { spawnSync } = require('child_process');
const {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { join } = require('path');
const {
  ADAPTER,
  REPO,
  gitRepo,
  runCli,
  sha1,
  write,
} = require('./support/repo');

// A 1x1 PNG, as a test would save a screenshot.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const runJest = (root) =>
  spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      JSON.stringify({
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: [join(ADAPTER, 'reporter.cjs')],
        modulePaths: [join(REPO, 'node_modules')],
      }),
    ],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 120000,
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) =>
            ![
              'RECEIPTS_ROOT',
              'ATTEST_ROOT',
              'ATTEST_RECEIPT_KEY',
              'ATTEST_RECEIPT_KEY_FILE',
            ].includes(k),
        ),
      ),
    },
  );

const BRIEF = 'Add tax to every price.\n';
const spec = (extra = {}) => ({
  feature: 'prices',
  tier: 'T1',
  status: 'building',
  intent: {
    sources: ['intent/prices/brief.md'],
    quotes: [
      {
        id: 'Q1',
        source: 'intent/prices/brief.md',
        text: 'Add tax to every price.',
      },
    ],
  },
  rules: [
    { id: 'tax', from: ['Q1'], ears: 'THE app SHALL add 10 percent tax' },
  ],
  cases: {
    'R:tax': {
      sees: 'a $10.00 price shows $11.00',
      tests: ['price.test.js > shows the taxed price'],
    },
  },
  ...extra,
});

describe('evidence a test records, and the proof report built from it', () => {
  let dir;
  const receipts = () =>
    JSON.parse(readFileSync(join(dir, '.receipts', 'receipts.json'), 'utf8'))
      .files;

  beforeEach(() => {
    dir = gitRepo('attest-report-');
    write(dir, 'shot.png', '');
    writeFileSync(join(dir, 'shot.png'), PNG);
    write(dir, 'intent/prices/brief.md', BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
    write(dir, 'spec/features/prices.json', JSON.stringify(spec()));
    write(
      dir,
      'price.test.js',
      `const { join } = require('path');
test('shows the taxed price', () => {
  globalThis.__attestEvidence('price shown', '$11.00');
  globalThis.__attestEvidence('the screen', { image: join(__dirname, 'shot.png') });
  expect('$11.00').toBe('$11.00');
});
test('records nothing outside its body', () => {
  expect(1).toBe(1);
});
test('records the same screen again', () => {
  globalThis.__attestEvidence('the screen again', { image: join(__dirname, 'shot.png') });
  expect(1).toBe(1);
});
globalThis.__attestEvidence('at load', 'never kept');
`,
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps what a test saw, text and screenshots, and only from inside the test', () => {
    expect(runJest(dir).status).toBe(0);
    const [shown, quiet, again] = receipts()['price.test.js'].tests;
    const stored = readdirSync(join(dir, '.receipts', 'evidence'));
    const [name] = stored;
    // The same screenshot, recorded twice, is stored once, named by its content.
    expect(stored).toEqual([`${sha1(PNG)}.png`]);
    expect(again.evidence).toEqual([
      { label: 'the screen again', image: `evidence/${name}` },
    ]);
    expect({ shown: shown.evidence, quiet: quiet.evidence, name }).toEqual({
      shown: [
        { label: 'price shown', text: '$11.00' },
        { label: 'the screen', image: `evidence/${name}` },
      ],
      quiet: undefined,
      name: expect.stringMatching(/^[0-9a-f]{40}\.png$/),
    });
    expect(readFileSync(join(dir, '.receipts', 'evidence', name))).toEqual(PNG);
    // The value recorded while the file loaded is kept nowhere at all.
    expect(
      readFileSync(join(dir, '.receipts', 'receipts.json'), 'utf8'),
    ).not.toContain('never kept');
  });

  it("puts the person's words, the promise, the test result, the evidence and the judge side by side", () => {
    runJest(dir);
    runCli(['approve', 'spec/features/prices.json', '--by', 'Sam'], {
      cwd: dir,
    });
    runCli(
      [
        'judge',
        'prices',
        'R:tax',
        '--verdict',
        'partial',
        '--reason',
        'checks the text, not the screen',
      ],
      { cwd: dir },
    );
    const out = runCli(['report', 'spec/features/prices.json', '--json'], {
      cwd: dir,
    });
    const data = JSON.parse(out.lines.join('\n'));
    expect(data).toEqual({
      feature: 'prices',
      status: 'building',
      sources: ['intent/prices/brief.md'],
      request: { quoted: 1, total: 1, unread: [] },
      out: [],
      background: [],
      approval: { by: 'Sam', at: expect.any(String) },
      problems: [],
      cases: [
        {
          id: 'R:tax',
          asks: 'THE app SHALL add 10 percent tax',
          quotes: ['Add tax to every price.'],
          sees: 'a $10.00 price shows $11.00',
          waiver: null,
          tests: [
            {
              ref: 'price.test.js > shows the taxed price',
              ok: true,
              status: 'passed, 1 check',
              evidence: [
                { label: 'price shown', text: '$11.00' },
                {
                  label: 'the screen',
                  image: `data:image/png;base64,${PNG.toString('base64')}`,
                },
              ],
            },
          ],
          judge: {
            state: 'partial',
            reason: 'checks the text, not the screen',
          },
          problems: [],
        },
      ],
    });
    const html = readFileSync(
      join(dir, '.receipts', 'report', 'prices.html'),
      'utf8',
    );
    for (const part of [
      'approved by Sam',
      '<blockquote>Add tax to every price.</blockquote>',
      'a $10.00 price shows $11.00',
      'passed, 1 check',
      '<code>$11.00</code>',
      `src="data:image/png;base64,${PNG.toString('base64')}"`,
      '<strong>partial</strong>: the test checks only part of it',
      'checks the text, not the screen',
      'Tests pass; the judge has doubts about 1',
    ])
      expect(html).toContain(part);
    expect(html).not.toContain('>Proven</b>');
    runCli(
      [
        'judge',
        'prices',
        'R:tax',
        '--verdict',
        'match',
        '--reason',
        'checks the taxed price on screen',
      ],
      { cwd: dir },
    );
    runCli(['report', 'spec/features/prices.json'], { cwd: dir });
    expect(
      readFileSync(join(dir, '.receipts', 'report', 'prices.html'), 'utf8'),
    ).toContain('>Proven</b>');
  });

  it('counts only the judged cases that do not match in the doubts heading', () => {
    write(
      dir,
      'spec/features/prices.json',
      JSON.stringify(
        spec({
          rules: [
            {
              id: 'tax',
              from: ['Q1'],
              ears: 'THE app SHALL add 10 percent tax',
            },
            {
              id: 'round',
              from: ['Q1'],
              ears: 'THE app SHALL round to the cent',
            },
            { id: 'label', from: ['Q1'], ears: 'THE app SHALL label the tax' },
          ],
          cases: {
            'R:tax': {
              sees: 'a $10.00 price shows $11.00',
              tests: ['price.test.js > shows the taxed price'],
            },
            'R:round': {
              sees: 'a $0.05 price shows $0.06',
              tests: ['price.test.js > records nothing outside its body'],
            },
            'R:label': {
              sees: 'the price says tax included',
              tests: ['price.test.js > records the same screen again'],
            },
          },
        }),
      ),
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
    runJest(dir);
    runCli(['approve', 'spec/features/prices.json', '--by', 'Sam'], {
      cwd: dir,
    });
    const judge = (id, verdict) =>
      runCli(
        [
          'judge',
          'prices',
          id,
          '--verdict',
          verdict,
          '--reason',
          `${verdict} here`,
        ],
        { cwd: dir },
      );
    const heading = () => {
      runCli(['report', 'spec/features/prices.json'], { cwd: dir });
      const html = readFileSync(
        join(dir, '.receipts', 'report', 'prices.html'),
        'utf8',
      );
      return html.match(
        /Tests pass; the judge has doubts about \d+|>Proven</,
      )?.[0];
    };
    judge('R:tax', 'match');
    judge('R:round', 'partial');
    judge('R:label', 'mismatch');
    expect(heading()).toBe('Tests pass; the judge has doubts about 2');
    const data = JSON.parse(
      runCli(['report', 'spec/features/prices.json', '--json'], {
        cwd: dir,
      }).lines.join('\n'),
    );
    expect(
      data.cases.map((c) => [c.id, c.sees, c.tests[0].ref, c.judge.state]),
    ).toEqual([
      [
        'R:tax',
        'a $10.00 price shows $11.00',
        'price.test.js > shows the taxed price',
        'match',
      ],
      [
        'R:round',
        'a $0.05 price shows $0.06',
        'price.test.js > records nothing outside its body',
        'partial',
      ],
      [
        'R:label',
        'the price says tax included',
        'price.test.js > records the same screen again',
        'mismatch',
      ],
    ]);
    judge('R:label', 'match');
    expect(heading()).toBe('Tests pass; the judge has doubts about 1');
    judge('R:round', 'match');
    expect(heading()).toBe('>Proven<');
    const html = readFileSync(
      join(dir, '.receipts', 'report', 'prices.html'),
      'utf8',
    );
    expect(
      [
        'a $10.00 price shows $11.00',
        'a $0.05 price shows $0.06',
        'the price says tax included',
      ].map((s) => html.includes(s)),
    ).toEqual([true, true, true]);
  });

  it("shows a failing test, a stale run and an unapproved spec as not proven, with the gate's reasons", () => {
    write(
      dir,
      'price.test.js',
      "test('shows the taxed price', () => {\n  expect('$10.00').toBe('$11.00');\n});\n",
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
    runJest(dir);
    let data = JSON.parse(
      runCli(['report', 'spec/features/prices.json', '--json'], {
        cwd: dir,
      }).lines.join('\n'),
    );
    expect({
      approval: data.approval,
      problems: data.problems,
      test: data.cases[0].tests[0].status,
      caseProblems: data.cases[0].problems,
    }).toEqual({
      approval: null,
      problems: [
        'NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json',
      ],
      test: 'failed',
      caseProblems: [
        'FAILED TEST prices R:tax price.test.js > shows the taxed price',
      ],
    });
    write(dir, 'src/price.js', 'module.exports = 1;\n');
    spawnSync('git', ['add', '-A'], { cwd: dir });
    data = JSON.parse(
      runCli(['report', 'spec/features/prices.json', '--json'], {
        cwd: dir,
      }).lines.join('\n'),
    );
    expect(data.cases[0].tests[0].status).toBe('not run since the last change');
    const html = readFileSync(
      join(dir, '.receipts', 'report', 'prices.html'),
      'utf8',
    );
    expect(html).toContain('>Not proven yet</b>');
    expect(html).toContain('not approved');
    for (const reason of [
      'NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json',
      'NOT RUN prices R:tax price.test.js &gt; shows the taxed price: run npm test',
    ])
      expect(html).toContain(reason);
  });

  test('a Jest test still marked failing in a finished spec keeps the wording it had, with the STILL RED reason, never passed but not shown to fail when broken', () => {
    write(
      dir,
      'spec/features/prices.json',
      JSON.stringify(spec({ status: 'done' })),
    );
    write(
      dir,
      'price.test.js',
      "test.failing('shows the taxed price', () => {\n  expect('$10.00').toBe('$11.00');\n});\n",
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
    runJest(dir);
    const data = JSON.parse(
      runCli(['report', 'spec/features/prices.json', '--json'], {
        cwd: dir,
      }).lines.join('\n'),
    );
    expect({
      test: data.cases[0].tests.map(({ ref, ok, status }) => ({
        ref,
        ok,
        status,
      })),
      caseProblems: data.cases[0].problems,
    }).toEqual({
      test: [
        {
          ref: 'price.test.js > shows the taxed price',
          ok: true,
          status: 'passed, 1 check',
        },
      ],
      caseProblems: [
        'STILL RED prices R:tax price.test.js > shows the taxed price',
      ],
    });
  });

  it('writes the page where it is told, and says where', () => {
    runJest(dir);
    expect(
      runCli(['report', 'spec/features/prices.json', '--out', 'proof.html'], {
        cwd: dir,
      }),
    ).toEqual({
      status: 0,
      lines: ['wrote proof.html'],
    });
    const page = readFileSync(join(dir, 'proof.html'), 'utf8');
    expect(page).toContain('<blockquote>Add tax to every price.</blockquote>');
    expect(page).toContain('a $10.00 price shows $11.00');
  });
});
