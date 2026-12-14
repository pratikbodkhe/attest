const { spawnSync } = require('child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const yaml = require('js-yaml');
const { gateRepo } = require('./support/gateRepo');
const { evaluate } = require('./support/expression');
const {
  REPO,
  SPEC_ONLY_TREE,
  git,
  gitRepo,
  runCli,
  write,
} = require('./support/repo');

const LABEL = 'attest-weakening-approved';
const added = (name) =>
  `NEW APPROVAL ${name}: spec/approvals/${name}.json added; a person approves this by adding the ${LABEL} label`;
const changed = (name) =>
  `NEW APPROVAL ${name}: spec/approvals/${name}.json changed; a person approves this by adding the ${LABEL} label`;
const acceptance = (line, why) =>
  `NEW ACCEPTANCE ${line}: ${why}; a person approves this by adding the ${LABEL} label`;
const NOT_APPROVED =
  'NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json';

const QUOTE = 'Add tax to every price.';
const TAX = { id: 'tax', from: ['Q1'], ears: 'THE app SHALL add tax' };
const PROOF = 'test/price.test.js > shows tax';
const COVERED = 'prices: 1 cases covered, 0 waived';
const VERIFIED = 'verified against 1 human-approved spec';
const prices = ({ status = 'building', tier = 'T3', rules = [TAX] } = {}) => ({
  feature: 'prices',
  tier,
  status,
  intent: {
    sources: ['intent/prices/request.md'],
    quotes: [{ id: 'Q1', source: 'intent/prices/request.md', text: QUOTE }],
  },
  rules,
  cases: Object.fromEntries(
    rules.map((r) => [
      `R:${r.id}`,
      { sees: `the price shows ${r.id}`, tests: [PROOF] },
    ]),
  ),
});

const workflow = (name) =>
  yaml.load(readFileSync(join(REPO, '.github', 'workflows', name), 'utf8'), {
    schema: yaml.CORE_SCHEMA,
  });
const GUARD = join(REPO, 'claude', 'hooks', 'attest-guard.mjs');
const BASE_STEP = 'Nothing loosened since the base branch';
// The step may live in any job, so it is found by name and must be there exactly once.
const baseStep = (wf) => {
  const found = Object.values(wf.jobs).flatMap((job) =>
    (job.steps ?? [])
      .map((step, at) => ({ job, step, at }))
      .filter(({ step }) => step.name === BASE_STEP),
  );
  expect(found.length).toBe(1);
  return found[0];
};

describe('gate --base names every new or changed approval file until a person labels that push', () => {
  const dirs = [];
  let dir;
  let receipts;
  const put = (file, body) =>
    write(
      dir,
      file,
      typeof body === 'string' ? body : `${JSON.stringify(body, null, 2)}\n`,
    );
  const read = (file) => readFileSync(join(dir, file), 'utf8');
  const commit = (message) => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const approve = () => {
    const out = runCli(
      ['approve', 'spec/features/prices.json', '--by', 'Sam'],
      {
        cwd: dir,
      },
    );
    if (out.status !== 0) throw new Error(out.lines.join('\n'));
  };
  const seen = (...args) => {
    receipts.refresh();
    const out = runCli(['gate', ...args], { cwd: dir });
    return { status: out.status, lines: out.lines };
  };
  // main holds prices with intent, a passing test and Sam's approval, as attest approve wrote it.
  const main = ({ status = 'building', config = {}, approved = true } = {}) => {
    receipts = gateRepo({ config, axes: [] });
    dir = receipts.dir;
    dirs.push(dir);
    put('intent/prices/request.md', `${QUOTE}\n`);
    receipts.put('test/price.test.js', "test('shows tax', () => {});\n", [
      { title: 'shows tax' },
    ]);
    put('spec/features/prices.json', prices({ status }));
    if (approved) approve();
    commit('main');
  };

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  it('a new approval file fails as NEW APPROVAL added, named by its file and never by the feature written inside it', () => {
    main();
    put(
      'spec/approvals/stock.json',
      JSON.parse(read('spec/approvals/prices.json')),
    );
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('stock')],
    });
  });

  it('approving the same spec again, so only the time changes, fails as NEW APPROVAL changed', () => {
    main();
    const before = JSON.parse(read('spec/approvals/prices.json'));
    approve();
    const after = JSON.parse(read('spec/approvals/prices.json'));
    expect(after.at).not.toBe(before.at);
    expect({ ...after, at: before.at }).toEqual(before);
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, changed('prices')],
    });
  });

  it('NEW APPROVAL lines come after every WEAKENED, accepted and NEW ACCEPTANCE line, in file name order', () => {
    main();
    put('attest.json', { recorders: ['test/x.js', 'test/y.js'] });
    const y = 'WEAKENED attest.json: recorders adds test/y.js';
    put('spec/weakened.json', {
      accepted: [{ line: y, why: 'y prepares the fixtures' }],
    });
    put('spec/approvals/b.json', { feature: 'b' });
    put('spec/approvals/a.json', { feature: 'a' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        'WEAKENED attest.json: recorders adds test/x.js',
        `accepted: ${y} (y prepares the fixtures)`,
        acceptance(y, 'y prepares the fixtures'),
        added('a'),
        added('b'),
      ],
    });
  });

  it('listing a NEW APPROVAL line in spec/weakened.json leaves it failing and adds its own NEW ACCEPTANCE line', () => {
    main();
    put('spec/approvals/stock.json', { feature: 'stock' });
    put('spec/weakened.json', {
      accepted: [{ line: added('stock'), why: 'Sam drafted it' }],
    });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        acceptance(added('stock'), 'Sam drafted it'),
        added('stock'),
      ],
    });
  });

  it('a branch that changes no approval file prints exactly the lines it printed before, and adding one adds only its line', () => {
    main();
    put('attest.json', { recorders: ['test/x.js'] });
    const before = [COVERED, 'WEAKENED attest.json: recorders adds test/x.js'];
    expect(seen('--base', 'main')).toEqual({ status: 1, lines: before });
    put('spec/approvals/stock.json', { feature: 'stock' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [...before, added('stock')],
    });
  });

  it('under --json the new approval file is a NEW APPROVAL problem named by its file, with no id or ref', () => {
    main();
    put('spec/approvals/stock.json', { feature: 'prices' });
    receipts.refresh();
    const out = runCli(['gate', '--base', 'main', '--json'], { cwd: dir });
    const body = JSON.parse(out.lines.join('\n'));
    expect({
      status: out.status,
      ok: body.ok,
      problems: body.problems,
    }).toEqual({
      status: 1,
      ok: false,
      problems: [
        {
          code: 'NEW APPROVAL',
          feature: 'stock',
          id: null,
          ref: null,
          line: added('stock'),
        },
      ],
    });
  });

  it('with --accept-new the new approval file prints nothing and passes', () => {
    main();
    put('spec/approvals/stock.json', { feature: 'stock' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('stock')],
    });
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
  });

  it('with --accept-new an unlisted WEAKENED line still prints and fails', () => {
    main();
    put('spec/features/prices.json', prices({ tier: 'T1' }));
    approve();
    put('spec/approvals/stock.json', { feature: 'stock' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        'WEAKENED prices: tier T3 -> T1',
        changed('prices'),
        added('stock'),
      ],
    });
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 1,
      lines: [COVERED, 'WEAKENED prices: tier T3 -> T1'],
    });
  });

  it('one label on that push makes CI pass --accept-new, which clears one NEW ACCEPTANCE and two NEW APPROVAL lines at once', () => {
    const { step } = baseStep(workflow('test.yml'));
    expect(step.run).toBe(
      'node cli.mjs gate --merge --base "origin/$BASE" $ACCEPT',
    );
    expect(
      evaluate(step.env.ACCEPT, {
        github: {
          event: {
            action: 'labeled',
            label: { name: LABEL },
            pull_request: { labels: [{ name: LABEL }] },
          },
        },
      }),
    ).toBe('--accept-new');
    main();
    const line = 'WEAKENED stock: spec removed';
    put('spec/weakened.json', { accepted: [{ line, why: 'stock moved out' }] });
    put('spec/approvals/a.json', { feature: 'a' });
    put('spec/approvals/b.json', { feature: 'b' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        acceptance(line, 'stock moved out'),
        added('a'),
        added('b'),
      ],
    });
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
  });

  it('the same approval written on one line, with its keys in another order or without the last line break prints no NEW APPROVAL line', () => {
    main();
    const text = read('spec/approvals/prices.json');
    const value = JSON.parse(text);
    const reordered = Object.fromEntries(Object.entries(value).reverse());
    const variants = [
      JSON.stringify(value),
      `${JSON.stringify(reordered, null, 2)}\n`,
      text.replace(/\n$/, ''),
    ];
    expect(
      variants.map((body) => {
        put('spec/approvals/prices.json', body);
        return seen('--base', 'main');
      }),
    ).toEqual([
      { status: 0, lines: [COVERED, VERIFIED] },
      { status: 0, lines: [COVERED, VERIFIED] },
      { status: 0, lines: [COVERED, VERIFIED] },
    ]);
    put('spec/approvals/prices.json', { ...value, by: 'Sim' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, changed('prices')],
    });
  });

  it('one character changed in digest.sha256, by or at prints NEW APPROVAL changed', () => {
    main();
    const value = JSON.parse(read('spec/approvals/prices.json'));
    const flip = (s) => `${s.slice(0, -1)}${s.endsWith('0') ? '1' : '0'}`;
    const edits = [
      {
        ...value,
        digest: { ...value.digest, sha256: flip(value.digest.sha256) },
      },
      { ...value, by: 'Sim' },
      { ...value, at: flip(value.at.replace(/Z$/, '')) + 'Z' },
    ];
    expect(
      edits.map((body) => {
        put('spec/approvals/prices.json', body);
        return seen('--base', 'main').lines.filter((l) =>
          l.startsWith('NEW APPROVAL'),
        );
      }),
    ).toEqual([[changed('prices')], [changed('prices')], [changed('prices')]]);
  });

  it('an approval file that is not JSON counts as changed when its text differs, and not when it is the same', () => {
    main();
    put('spec/approvals/prices.json', '{ broken');
    expect(
      seen('--base', 'main').lines.filter((l) => l.startsWith('NEW APPROVAL')),
    ).toEqual([changed('prices')]);
    put('spec/approvals/old.json', '{ broken');
    git(dir, 'checkout', '--', 'spec/approvals/prices.json');
    commit('a broken approval on main');
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
    put('spec/approvals/old.json', '{ broken ');
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, changed('old')],
    });
  });

  it('a removed approval file prints no NEW APPROVAL line, and a moved one is named only by its new file name', () => {
    main();
    git(dir, 'rm', '-q', 'spec/approvals/prices.json');
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOT_APPROVED, COVERED],
    });
    git(dir, 'rm', '-q', 'spec/features/prices.json');
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: ['no specs in spec/features', 'WEAKENED prices: spec removed'],
    });
    git(dir, 'reset', '-q', '--hard');
    git(dir, 'mv', 'spec/approvals/prices.json', 'spec/approvals/pricing.json');
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOT_APPROVED, COVERED, added('pricing')],
    });
  });

  it('a spec changed and approved again with its weakening listed prints the accepted, NEW ACCEPTANCE and NEW APPROVAL lines last, and passes with --accept-new', () => {
    main({ status: 'done' });
    const line = 'WEAKENED prices R:tax: rule text changed';
    put(
      'spec/features/prices.json',
      prices({
        status: 'done',
        rules: [{ ...TAX, ears: 'THE app SHALL add tax per line' }],
      }),
    );
    put('spec/weakened.json', {
      accepted: [{ line, why: 'tax rounds per line' }],
    });
    approve();
    expect(seen('--merge', '--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        `accepted: ${line} (tax rounds per line)`,
        acceptance(line, 'tax rounds per line'),
        changed('prices'),
      ],
    });
    expect(seen('--merge', '--base', 'main', '--accept-new')).toEqual({
      status: 0,
      lines: [COVERED, `accepted: ${line} (tax rounds per line)`, VERIFIED],
    });
  });

  it('without the weakened.json entry the rewritten rule and the new approval both fail, and --accept-new clears only the approval', () => {
    main({ status: 'done' });
    put(
      'spec/features/prices.json',
      prices({
        status: 'done',
        rules: [{ ...TAX, ears: 'THE app SHALL add tax per line' }],
      }),
    );
    approve();
    expect(seen('--merge', '--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        'WEAKENED prices R:tax: rule text changed',
        changed('prices'),
      ],
    });
    expect(seen('--merge', '--base', 'main', '--accept-new')).toEqual({
      status: 1,
      lines: [COVERED, 'WEAKENED prices R:tax: rule text changed'],
    });
  });

  it('a rule added and approved again prints the lines its new rule owes and NEW APPROVAL changed, and a rule rewritten with no new approval prints CHANGED SINCE APPROVAL and no NEW APPROVAL line', () => {
    main();
    const discount = prices({
      rules: [
        TAX,
        { id: 'discount', from: ['Q1'], ears: 'THE app SHALL discount' },
      ],
    });
    delete discount.cases['R:discount'].tests;
    put('spec/features/prices.json', discount);
    approve();
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: ['UNCOVERED prices R:discount', changed('prices')],
    });
    git(dir, 'reset', '-q', '--hard');
    const on = JSON.parse(read('spec/approvals/prices.json')).at.slice(0, 10);
    put(
      'spec/features/prices.json',
      prices({ rules: [{ ...TAX, ears: 'THE app SHALL add tax per line' }] }),
    );
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        `CHANGED SINCE APPROVAL prices: rule tax changed; Sam approved it on ${on}`,
        COVERED,
        'WEAKENED prices R:tax: rule text changed',
      ],
    });
  });

  it('the approval reset removes the label on pull_request synchronize, and pull request code gets no token that can add it', () => {
    const reset = workflow('approval-reset.yml');
    const jobs = Object.values(reset.jobs);
    const steps = jobs.flatMap((j) => j.steps);
    expect({
      on: reset.on,
      permissions: reset.permissions,
      jobPermissions: jobs.map((j) => j.permissions ?? null),
      uses: steps.filter((s) => s.uses).map((s) => s.uses),
      steps: steps.length,
      run: steps[0].run.trim().split(/\s+/),
    }).toEqual({
      on: { pull_request: { types: ['synchronize'] } },
      permissions: { 'pull-requests': 'write' },
      jobPermissions: [null],
      uses: [],
      steps: 1,
      run: [
        'gh',
        'pr',
        'edit',
        '"$PR"',
        '--repo',
        '"$REPO"',
        '--remove-label',
        LABEL,
      ],
    });
    const tests = workflow('test.yml');
    const grants = [
      tests.permissions,
      ...Object.values(tests.jobs).map((j) => j.permissions),
    ];
    const checkouts = Object.values(tests.jobs)
      .flatMap((j) => j.steps)
      .filter((s) => /^actions\/checkout@/.test(s.uses ?? ''));
    const accept = baseStep(tests).step.env.ACCEPT;
    expect({
      writesPullRequests: grants.some(
        (p) => p === 'write-all' || p?.['pull-requests'] === 'write',
      ),
      checkouts: checkouts.map((s) => s.with?.['persist-credentials']),
      acceptReadsASecret: /secrets/.test(accept),
      acceptNames: [...new Set(accept.match(/github\.[\w.]+/g) ?? [])],
    }).toEqual({
      writesPullRequests: false,
      checkouts: [false, false, false, false],
      acceptReadsASecret: false,
      acceptNames: ['github.event.action', 'github.event.label.name'],
    });
  });

  it('only adding the approval label passes --accept-new: a new push, a reopen, a removed label or another label passes none while the old label is still on', () => {
    const { step } = baseStep(workflow('test.yml'));
    const labels = [{ name: LABEL }];
    const events = {
      opened: { action: 'opened', pull_request: { labels } },
      synchronize: { action: 'synchronize', pull_request: { labels } },
      reopened: { action: 'reopened', pull_request: { labels } },
      'the approval label removed': {
        action: 'unlabeled',
        label: { name: LABEL },
        pull_request: { labels },
      },
      'another label removed': {
        action: 'unlabeled',
        label: { name: 'docs' },
        pull_request: { labels },
      },
      'another label added': {
        action: 'labeled',
        label: { name: 'docs' },
        pull_request: { labels },
      },
      'the approval label added': {
        action: 'labeled',
        label: { name: LABEL },
        pull_request: { labels },
      },
    };
    const accept = (event) => evaluate(step.env.ACCEPT, { github: { event } });
    expect(
      Object.entries(events).map(([name, event]) => [name, accept(event)]),
    ).toEqual([
      ['opened', ''],
      ['synchronize', ''],
      ['reopened', ''],
      ['the approval label removed', ''],
      ['another label removed', ''],
      ['another label added', ''],
      ['the approval label added', '--accept-new'],
    ]);
    main();
    approve();
    const run = (name) => {
      const flag = accept(events[name]);
      return seen('--base', 'main', ...(flag ? [flag] : []));
    };
    expect(run('reopened')).toEqual({
      status: 1,
      lines: [COVERED, changed('prices')],
    });
    expect(run('the approval label added')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
  });

  it('when the label cannot be removed the reset job fails with the gh error instead of passing quietly', () => {
    const reset = workflow('approval-reset.yml');
    const jobs = Object.values(reset.jobs);
    const [step] = jobs.flatMap((j) => j.steps);
    expect({
      run: step.run.trim(),
      stepContinues: step['continue-on-error'] ?? false,
      jobContinues: jobs.map((j) => j['continue-on-error'] ?? false),
      shell: step.shell ?? null,
    }).toEqual({
      run: `gh pr edit "$PR" --repo "$REPO" --remove-label ${LABEL}`,
      stepContinues: false,
      jobContinues: [false],
      shell: null,
    });
  });

  it('approvals stay draftable by agents under the default guard, and the docs name NEW APPROVAL, its label and what the label proves', () => {
    const root = gitRepo('attest-label-guard-');
    dirs.push(root);
    write(root, 'attest.json', '{}\n');
    const guard = (input) => {
      const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
      delete env.ATTEST_GUARD;
      const out = spawnSync(process.execPath, [GUARD], {
        input: JSON.stringify({ cwd: root, ...input }),
        encoding: 'utf8',
        env,
      });
      return {
        status: out.status,
        output: out.stdout ? JSON.parse(out.stdout) : null,
      };
    };
    expect([
      guard({
        tool_name: 'Write',
        tool_input: {
          file_path: join(root, 'spec', 'approvals', 'prices.json'),
        },
      }),
      guard({
        tool_name: 'Bash',
        tool_input: {
          command: 'attest approve spec/features/prices.json --by "Sam"',
        },
      }),
    ]).toEqual([
      { status: 0, output: null },
      { status: 0, output: null },
    ]);
    const doc = (name) =>
      readFileSync(join(REPO, 'docs', name), 'utf8').split('\n');
    const rows = doc('trust.md')
      .filter((l) => l.trim().startsWith('|'))
      .map((l) =>
        l
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim()),
      );
    const first =
      'An agent approves a spec: it runs `attest approve --by` or writes `spec/approvals/` itself.';
    expect({
      commands: [
        '- Each approval file in `spec/approvals/` that is new or changed since `<ref>` fails as `NEW APPROVAL`, unless the gate runs with `--accept-new`. A change only in spacing or key order is not a change, and a removed approval file prints nothing.',
        '| `WEAKENED`, `NEW ACCEPTANCE`, `NEW APPROVAL` | Read [Weakenings](#weakenings). | Undo the change, or have a person accept it. |',
      ].map((line) => doc('commands.md').includes(line)),
      trustRow: rows.find((r) => r[0] === first) ?? null,
      trustLabel: doc('trust.md').includes(
        'The label proves a person only as far as the account that adds it: any token with write access can add it, including an agent using your GitHub login on your machine.',
      ),
      howItWorks: doc('how-it-works.md').includes(
        "The fingerprint shows what changed; it is not a signature. Anyone who can edit the repository can edit the approval file, so `gate --base` prints `NEW APPROVAL` for each approval file that is new or changed, and CI passes it only with a person's label on that push.",
      ),
    }).toEqual({
      commands: [true, true],
      trustRow: [
        first,
        '`NEW APPROVAL` under `--base`, one line per new or changed approval file. It passes only with a label from a person on that push.',
        'CI runs `--base`',
      ],
      trustLabel: true,
      howItWorks: true,
    });
  });

  it('a new push that changes the approval again fails until the label is added again, and a change put back or merged on main prints nothing', () => {
    main();
    git(dir, 'checkout', '-q', '-b', 'work');
    approve();
    commit('approve again');
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, changed('prices')],
    });
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
    approve();
    commit('approve once more');
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, changed('prices')],
    });
    git(dir, 'checkout', '-q', 'main', '--', 'spec/approvals/prices.json');
    commit('put main back');
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
    git(dir, 'checkout', '-q', 'main');
    put('spec/approvals/stock.json', { feature: 'stock' });
    commit('another pull request adds stock');
    git(dir, 'checkout', '-q', 'work');
    git(dir, 'rebase', '-q', 'main');
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [COVERED, VERIFIED],
    });
    approve();
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, changed('prices')],
    });
  });

  it('only .json files are approval files, an empty or list file and a name with a space are named by the file, and an unknown base prints only BASE FAILED', () => {
    main();
    put('spec/approvals/notes.txt', 'drafted by Sam\n');
    put('spec/approvals/x.json', '[]');
    put('spec/approvals/y.json', '');
    put('spec/approvals/a b.json', { feature: 'prices' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('a b'), added('x'), added('y')],
    });
    expect(seen('--base', 'origin/nope')).toEqual({
      status: 1,
      lines: [
        COVERED,
        'BASE FAILED origin/nope: git does not know it; fetch it, never skip the check',
      ],
    });
  });

  it('an approval with no spec, the first approval folder and a removed folder are judged file by file, and CI checks the base only after the merge gate passed', () => {
    main();
    put('spec/approvals/stock.json', { feature: 'stock' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('stock')],
    });
    rmSync(join(dir, 'spec', 'approvals'), { recursive: true, force: true });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOT_APPROVED, COVERED],
    });
    main({ status: 'grilling', approved: false });
    approve();
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: ['prices: grilling, 1 cases, 0 without a test', added('prices')],
    });
    const { job, step: base, at } = baseStep(workflow('test.yml'));
    const merge = job.steps.findIndex((s) => s.name === 'Merge gate');
    expect({
      afterMerge: merge !== -1 && at > merge,
      runsAfterAFailure: /always\(\)|failure\(\)|cancelled\(\)/.test(base.if),
      continues: base['continue-on-error'] ?? false,
    }).toEqual({
      afterMerge: true,
      runsAfterAFailure: false,
      continues: false,
    });
  });

  it('an approval written by hand with the digest attest approve writes passes the merge gate but still fails gate --base as NEW APPROVAL', () => {
    main({ approved: false });
    approve();
    const real = JSON.parse(read('spec/approvals/prices.json'));
    rmSync(join(dir, 'spec', 'approvals'), { recursive: true, force: true });
    put('spec/approvals/prices.json', {
      feature: 'prices',
      by: 'Sam',
      at: '2026-12-01T09:00:00.000Z',
      digest: real.digest,
    });
    expect(seen()).toEqual({ status: 0, lines: [COVERED, VERIFIED] });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('prices')],
    });
    approve();
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('prices')],
    });
    put('spec/weakened.json', {
      accepted: [{ line: added('prices'), why: 'Sam said so' }],
    });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        COVERED,
        acceptance(added('prices'), 'Sam said so'),
        added('prices'),
      ],
    });
  });

  it('a feature named x/y with its approval in a subfolder fails as INVALID under every gate run', () => {
    main();
    const approval = JSON.parse(read('spec/approvals/prices.json'));
    put('spec/features/prices.json', { ...prices(), feature: 'x/y' });
    put('spec/approvals/x/y.json', { ...approval, feature: 'x/y' });
    const invalid =
      'INVALID spec/features/prices.json: x/y is not a plain name (letters, digits and dashes)';
    expect([
      seen('--merge'),
      seen('--base', 'main'),
      seen('--base', 'main', '--accept-new'),
    ]).toEqual([
      { status: 1, lines: [invalid] },
      { status: 1, lines: [invalid, 'WEAKENED prices: spec removed'] },
      { status: 1, lines: [invalid, 'WEAKENED prices: spec removed'] },
    ]);
  });

  it('a feature named ../prices fails as INVALID', () => {
    main();
    const approval = JSON.parse(read('spec/approvals/prices.json'));
    put('spec/features/prices.json', { ...prices(), feature: '../prices' });
    put('spec/prices.json', { ...approval, feature: '../prices' });
    const invalid =
      'INVALID spec/features/prices.json: ../prices is not a plain name (letters, digits and dashes)';
    expect([seen('--merge'), seen('--base', 'main')]).toEqual([
      { status: 1, lines: [invalid] },
      { status: 1, lines: [invalid, 'WEAKENED prices: spec removed'] },
    ]);
  });

  it('attest approve refuses a feature that is not a plain name and writes nothing', () => {
    main();
    const refuse = () =>
      runCli(['approve', 'spec/features/prices.json', '--by', 'Sam'], {
        cwd: dir,
      });
    put('spec/features/prices.json', { ...prices(), feature: 'x/y' });
    expect(refuse()).toEqual({
      status: 1,
      lines: [
        'INVALID spec/features/prices.json: x/y is not a plain name (letters, digits and dashes)',
      ],
    });
    expect(existsSync(join(dir, 'spec', 'approvals', 'x', 'y.json'))).toBe(
      false,
    );
    put('spec/features/prices.json', { ...prices(), feature: '../prices' });
    expect(refuse()).toEqual({
      status: 1,
      lines: [
        'INVALID spec/features/prices.json: ../prices is not a plain name (letters, digits and dashes)',
      ],
    });
    expect(existsSync(join(dir, 'spec', 'prices.json'))).toBe(false);
  });

  it.each(['a.b', 'a_b', 'a b'])(
    'a feature named %s fails as INVALID',
    (name) => {
      main();
      put('spec/features/prices.json', { ...prices(), feature: name });
      expect(seen('--merge')).toEqual({
        status: 1,
        lines: [
          `INVALID spec/features/prices.json: ${name} is not a plain name (letters, digits and dashes)`,
        ],
      });
    },
  );

  it('a feature named Prices-2 is a plain name and its new approval asks for the label', () => {
    main();
    const approval = JSON.parse(read('spec/approvals/prices.json'));
    put('spec/features/prices.json', { ...prices(), feature: 'Prices-2' });
    put('spec/approvals/Prices-2.json', { ...approval, feature: 'Prices-2' });
    const out = seen('--base', 'main');
    expect(out.status).toBe(1);
    expect(out.lines.some((l) => l.startsWith('INVALID'))).toBe(false);
    expect(out.lines).toContain(added('Prices-2'));
  });

  it('run with --root from another folder, the base as a full commit id or --accept-new before --base prints the same NEW APPROVAL lines', () => {
    main();
    const sha = git(dir, 'rev-parse', 'main');
    put('spec/approvals/stock.json', { feature: 'stock' });
    const away = mkdtempSync(join(tmpdir(), 'attest-label-away-'));
    dirs.push(away);
    const from = (args, cwd) => {
      receipts.refresh();
      const out = runCli(['gate', ...args], { cwd });
      return { status: out.status, lines: out.lines };
    };
    expect([
      from(['--root', dir, '--base', 'main'], away),
      from(['--base', sha], dir),
      from(['--accept-new', '--base', 'main'], dir),
    ]).toEqual([
      { status: 1, lines: [COVERED, added('stock')] },
      { status: 1, lines: [COVERED, added('stock')] },
      { status: 0, lines: [COVERED, VERIFIED] },
    ]);
  });

  it('a repo whose attest.json sets sabotage.mapsDir, protect and tree.ignore still reads approvals from spec/approvals', () => {
    main({
      config: {
        sabotage: { mapsDir: 'checks' },
        protect: { paths: ['attest.json'] },
        tree: { ignore: SPEC_ONLY_TREE.ignore },
      },
    });
    put('spec/approvals/stock.json', { feature: 'stock' });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [COVERED, added('stock')],
    });
  });
});
