const { spawnSync } = require('child_process');
const {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const {
  ADAPTER,
  CLI,
  REPO,
  USAGE,
  git,
  gitRepo,
  holds,
  runCli,
  write,
} = require('./support/repo');
const { gateRepo } = require('./support/gateRepo');
const { attest, pluginCopy, project, upstream } = require('./support/plugin');

const SOURCE = 'intent/prices/brief.md';
const BRIEF = `Please add tax to every price.
Show money with two decimals, like $3.50.
No accounts needed.
`;
const DAY = {
  id: 'day-boundary',
  question: 'What does the person see when the day changes?',
};
const SPEC = 'spec/features/prices.json';
const SABOTAGE_RESULT = join('.receipts', 'sabotage.json');
const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const STOP = join(REPO, 'claude', 'hooks', 'attest-stop.mjs');
const VERSION = JSON.parse(
  readFileSync(join(REPO, 'package.json'), 'utf8'),
).version;

const ASK =
  'no spec yet: ask the person what to build, save their words in intent/<feature>/request.md, then run attest next again';
const ASK_LINE = `ASK THE PERSON: ${ASK}`;
const WRITE_PRICES =
  'prices: write spec/features/prices.json from intent/prices/ with the spec-grill skill, quoting it in an intent block';
const INIT_NEXT =
  'Next: commit attest.json and .claude/settings.json, then save what you want built in intent/<feature>/request.md and run attest next.';
const INIT_AGENT = 'In Claude Code, /attest:spec-grill does this with you.';
const SAY_DAY = 'prices: say what the person sees in X:day-boundary';
const FIX_WAIVER =
  'prices: fix the waiver of X:day-boundary: name a selector or a test';
const ANSWER_Q2 =
  'prices: answer Q2 with a rule, fact or write, or mark it out of scope with the reason';
const ASK_PERSON =
  'prices: ASK THE PERSON: show the person the spec with attest approve spec/features/prices.json and ask them to approve it';
const CHANGED_DAY =
  'prices: ASK THE PERSON: the spec changed since it was approved (what the person sees in X:day-boundary changed); show it with attest approve spec/features/prices.json and ask the person to approve again';
const BAD_WAIVER_NAME =
  'BAD WAIVER prices X:day-boundary: name a selector or a test';
const BAD_WAIVER_WHY = 'BAD WAIVER prices X:day-boundary: no why';
const MAP_INVALID =
  'INVALID sabotage/prices.json: must be {"feature": "<name>", "cases": [...]}';
const NOT_SABOTAGED =
  'NOT SABOTAGED prices R:tax: no sabotage case caught on the current code and test names one of its tests; run attest sabotage';
const NO_SPECS = 'NO SPECS: a merge needs at least one spec in spec/features';
const COMMANDS = [
  'init',
  'cases',
  'gate',
  'findings',
  'collect',
  'sync',
  'pin',
  'join',
  'sabotage',
  'eval',
  'doctor',
  'trace',
  'approve',
  'next',
  'judge',
  'report',
  'run',
  'stats',
];

const FORMS = [
  ['plain', []],
  ['--check', ['--check']],
  ['--changed', ['--changed']],
  ['--shard 1/2', ['--shard', '1/2']],
  ['--case anything', ['--case', 'anything']],
  ['--feature other', ['--feature', 'other']],
];
const REFUSED_IN_EVERY_FORM = Object.fromEntries(
  FORMS.map(([name]) => [name, { status: 1, lines: [MAP_INVALID] }]),
);

const dirs = [];
const ups = [];

afterEach(() => {
  for (const up of ups.splice(0)) up.cleanup();
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const keep = (dir) => (dirs.push(dir), dir);
const made = (prefix = 'attest-first-hour-') => keep(gitRepo(prefix));
const temp = (prefix) => keep(mkdtempSync(join(tmpdir(), prefix)));

const env = () => ({ ...process.env, ATTEST_LEDGER: 'off' });
const run = (args, options = {}) =>
  runCli(args, { ...options, env: { ...env(), ...(options.env ?? {}) } });
const seen = (out) => ({ status: out.status, lines: out.lines });
const body = (out) => {
  const text = out.lines.join('\n');
  try {
    return JSON.parse(text);
  } catch {
    return { unparsable: text };
  }
};
const fileText = (dir, file) => {
  try {
    return readFileSync(join(dir, file), 'utf8');
  } catch {
    return null;
  }
};

const askJson = (enrolled) =>
  JSON.stringify({
    schema: 1,
    enrolled,
    steps: enrolled
      ? [{ id: 'f8428c7d', feature: null, who: 'person', line: ASK, more: 0 }]
      : [],
  });

const quote = (id, text, extra = {}) => ({
  id,
  source: SOURCE,
  text,
  ...extra,
});

const prices = (parts = {}) => ({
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
    { id: 'tax', from: ['Q1'], ears: 'THE app SHALL add tax to every price' },
    { id: 'money', from: ['Q2'], ears: 'THE app SHALL show two decimals' },
  ],
  cases: {
    'R:tax': { sees: 'the price shows tax' },
    'R:money': { sees: '$3.5 shows as $3.50' },
    'X:day-boundary': { sees: 'the total uses the day the person sees' },
  },
  ...parts,
});

const waiving = (waiver, status = 'building') =>
  prices({
    status,
    cases: {
      'R:tax': { sees: 'the price shows tax' },
      'R:money': { sees: '$3.5 shows as $3.50' },
      'X:day-boundary': {
        sees: 'the total uses the day the person sees',
        waiver,
      },
    },
  });

const withoutDaySees = (status) => {
  const spec = prices({ status });
  delete spec.cases['X:day-boundary'];
  return spec;
};

const unansweredQuote = (status) => {
  const spec = prices({ status });
  spec.rules = spec.rules.filter((rule) => rule.id !== 'money');
  delete spec.cases['R:money'];
  return spec;
};

const newRepo = () => {
  const dir = made();
  write(dir, SOURCE, BRIEF);
  write(dir, 'spec/hostile-axes.json', JSON.stringify([DAY]));
  return dir;
};

const putSpec = (dir, spec) => write(dir, SPEC, JSON.stringify(spec));
const APPROVAL = 'spec/approvals/prices.json';
const approvalSaved = (dir) => existsSync(join(dir, APPROVAL));

const enrolledRepo = (files = {}) => {
  const dir = made();
  write(dir, 'attest.json', '{}');
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  return dir;
};

const sabotageInEveryForm = (dir) =>
  Object.fromEntries(
    FORMS.map(([name, flags]) => [
      name,
      seen(run(['sabotage', ...flags], { cwd: dir })),
    ]),
  );

const stopHook = (dir) => {
  const cache = temp('attest-first-hour-cache-');
  return spawnSync(process.execPath, [STOP], {
    input: JSON.stringify({ hook_event_name: 'Stop', cwd: dir }),
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...env(),
      ATTEST_CLI: CLI,
      CLAUDE_PROJECT_DIR: dir,
      XDG_CACHE_HOME: cache,
    },
  });
};

describe('R:start: a new repository gets one step for the person', () => {
  it('[R:start] asks the person what to build, in text and as JSON', () => {
    const dir = enrolledRepo();
    expect({
      text: seen(run(['next'], { cwd: dir })),
      json: seen(run(['next', '--json'], { cwd: dir })),
    }).toEqual({
      text: { status: 0, lines: [ASK_LINE] },
      json: { status: 0, lines: [askJson(true)] },
    });
  }, 120000);

  it('[R:start] a file in intent is not a saved request', () => {
    const dir = enrolledRepo({
      'intent/notes.md': 'Add tax to every price.\n',
    });
    expect({
      text: seen(run(['next'], { cwd: dir })),
      json: seen(run(['next', '--json'], { cwd: dir })),
    }).toEqual({
      text: { status: 0, lines: [ASK_LINE] },
      json: { status: 0, lines: [askJson(true)] },
    });
  }, 120000);

  it.each([
    ['a file', (dir) => write(dir, 'intent', 'Add tax.')],
    [
      'a folder with a link to nothing',
      (dir) => {
        mkdirSync(join(dir, 'intent'));
        symlinkSync('gone', join(dir, 'intent', 'prices'));
      },
    ],
  ])('[R:start] asks the person when intent is %s', (_label, make) => {
    const dir = enrolledRepo();
    make(dir);
    expect(seen(run(['next'], { cwd: dir }))).toEqual({
      status: 0,
      lines: [ASK_LINE],
    });
  });

  it('[R:start] names the folder a first spec is written from', () => {
    const dir = enrolledRepo({
      'intent/prices/request.md': 'Add tax to every price.\n',
    });
    expect(seen(run(['next'], { cwd: dir }))).toEqual({
      status: 0,
      lines: [WRITE_PRICES],
    });
  }, 120000);

  it('[R:start] says nothing to do only when a spec is done and proven', () => {
    const repo = gateRepo({ axes: [] });
    keep(repo.dir);
    repo.writeSpec({
      feature: 'prices',
      tier: 'T1',
      status: 'done',
      rules: [],
      cases: {},
    });
    expect(seen(run(['next'], { cwd: repo.dir }))).toEqual({
      status: 0,
      lines: ['nothing to do: every spec is done and proven'],
    });
  }, 120000);

  it('[R:start] without attest.json prints the same person step and says not enrolled', () => {
    const dir = made();
    expect({
      text: seen(run(['next'], { cwd: dir })),
      json: seen(run(['next', '--json'], { cwd: dir })),
    }).toEqual({
      text: { status: 0, lines: [ASK_LINE] },
      json: { status: 0, lines: [askJson(false)] },
    });
  }, 120000);

  it('[R:start] the stop hook lets an agent stop in that new repository', () => {
    const dir = enrolledRepo();
    const out = stopHook(dir);
    expect({ status: out.status, stdout: out.stdout }).toEqual({
      status: 0,
      stdout: '',
    });
  }, 120000);
});

describe('R:init: the last two lines name a step for any agent or person', () => {
  const initIn = () => {
    const up = upstream();
    ups.push(up);
    const plugin = keep(pluginCopy('0.5.0'));
    const dir = keep(project('attest-first-hour-init-'));
    const init = () =>
      attest(['init'], {
        plugin,
        cwd: dir,
        env: { ATTEST_LEDGER: 'off', ...up.env },
      });
    return { dir, init };
  };

  it('[R:init] the first init ends with the next step for any agent or person', () => {
    const { dir, init } = initIn();
    const out = init();
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 0,
      lines: [`attest.json written at ${dir}`, INIT_NEXT, INIT_AGENT],
    });
  }, 120000);

  it('[R:init] a second init names the pinned tag and repeats no next step', () => {
    const { init } = initIn();
    init();
    const again = init();
    expect({ status: again.status, lines: again.lines }).toEqual({
      status: 0,
      lines: ['attest.json pins v0.5.0'],
    });
  }, 120000);
});

describe('R:report: a report without a spec prints the usage', () => {
  const reportRepo = () => made();

  it('[R:report] without a spec prints the usage line, exits 1 and writes nothing', () => {
    const forms = [[], ['--json'], ['--out', 'page.html']];
    expect(
      forms.map((flags) => {
        const dir = reportRepo();
        const before = readdirSync(dir).sort();
        const out = seen(run(['report', ...flags], { cwd: dir }));
        return {
          flags: flags.join(' '),
          out,
          unchanged:
            JSON.stringify(readdirSync(dir).sort()) === JSON.stringify(before),
        };
      }),
    ).toEqual(
      forms.map((flags) => ({
        flags: flags.join(' '),
        out: { status: 1, lines: [USAGE] },
        unchanged: true,
      })),
    );
  }, 120000);

  it('[R:report] a spec still writes its page and names the file', () => {
    const dir = reportRepo();
    putSpec(dir, {
      feature: 'prices',
      tier: 'T1',
      status: 'grilling',
      rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
      cases: { 'R:tax': { sees: 'tax is added' } },
    });
    const page = join('.receipts', 'report', 'prices.html');
    expect({
      out: seen(run(['report', SPEC], { cwd: dir })),
      written: existsSync(join(dir, page)),
    }).toEqual({
      out: {
        status: 0,
        lines: [`wrote ${['.receipts', 'report', 'prices.html'].join('/')}`],
      },
      written: true,
    });
  }, 120000);
});

describe('R:help: one usage line names run and every other command', () => {
  it('[R:help] prints the usage line with run and every command but same-agent', () => {
    const out = run(['--help']);
    const printed = out.lines.join('\n');
    expect(seen(out)).toEqual({ status: 0, lines: [USAGE] });
    expect(COMMANDS.filter((name) => !holds(printed, name))).toEqual([]);
    expect(holds(printed, 'same-agent')).toBe(false);
  }, 120000);
});

describe('R:next-before-approval: the agent step holds while approve refuses', () => {
  const nextAndApprove = (spec) => {
    const dir = newRepo();
    putSpec(dir, spec);
    return {
      next: seen(run(['next'], { cwd: dir })),
      approve: run(['approve', SPEC, '--by', 'Sam'], { cwd: dir }),
      saved: approvalSaved(dir),
    };
  };
  const checked = ({ next, approve, saved }) => ({
    next,
    approve: { status: approve.status, saved },
  });

  it.each(['grilling', 'building', 'done'])(
    '[R:next-before-approval] %s: each refusal is the agent step, then the person step',
    (status) => {
      const noSees = nextAndApprove(withoutDaySees(status));
      const badWaiver = nextAndApprove(
        waiving({ why: 'the day is the phone clock' }, status),
      );
      const unanswered = nextAndApprove(unansweredQuote(status));
      const ready = nextAndApprove(prices({ status }));
      expect({
        noSees: checked(noSees),
        badWaiver: checked(badWaiver),
        unanswered: checked(unanswered),
        ready: checked(ready),
      }).toEqual({
        noSees: {
          next: { status: 0, lines: [SAY_DAY] },
          approve: { status: 1, saved: false },
        },
        badWaiver: {
          next: { status: 0, lines: [FIX_WAIVER] },
          approve: { status: 1, saved: false },
        },
        unanswered: {
          next: { status: 0, lines: [ANSWER_Q2] },
          approve: { status: 1, saved: false },
        },
        ready: {
          next: { status: 0, lines: [ASK_PERSON] },
          approve: { status: 0, saved: true },
        },
      });
    },
    120000,
  );

  it('[R:next-before-approval] an approved spec that loses a sees asks for it before asking the person again', () => {
    const dir = newRepo();
    const built = prices({ status: 'building' });
    putSpec(dir, built);
    const approved = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    delete built.cases['X:day-boundary'];
    putSpec(dir, built);
    const missing = seen(run(['next'], { cwd: dir }));
    const back = prices({ status: 'building' });
    back.cases['X:day-boundary'].sees = 'the total uses the day at noon';
    putSpec(dir, back);
    const changed = seen(run(['next'], { cwd: dir }));
    expect({ approved: approved.status, missing, changed }).toEqual({
      approved: 0,
      missing: { status: 0, lines: [SAY_DAY] },
      changed: { status: 0, lines: [CHANGED_DAY] },
    });
  }, 120000);

  it.each(['grilling', 'building', 'done'])(
    '[R:next-before-approval] %s: an approved spec whose request changed asks for the quote',
    (status) => {
      const dir = newRepo();
      putSpec(dir, prices({ status }));
      const approved = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
      write(dir, SOURCE, BRIEF.replace('two decimals', 'three decimals'));
      expect({
        approved: approved.status,
        next: seen(run(['next'], { cwd: dir })),
      }).toEqual({
        approved: 0,
        next: {
          status: 0,
          lines: [
            'prices: quote Q2 exactly as the source says it (and 1 more)',
          ],
        },
      });
    },
    120000,
  );
});

describe('R:next-before-approval: what is still missing is counted and never skipped', () => {
  const NIGHT = { id: 'night', question: 'What does the person see at night?' };
  const SAY_NIGHT = 'prices: say what the person sees in X:night';
  const askedAtNight = (dir) =>
    write(dir, 'spec/hostile-axes.json', JSON.stringify([DAY, NIGHT]));

  it('[R:next-before-approval] a question added after a grilling spec was approved is asked first', () => {
    const dir = newRepo();
    putSpec(dir, prices({ status: 'grilling' }));
    const approved = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    askedAtNight(dir);
    expect({
      approved: approved.status,
      next: seen(run(['next'], { cwd: dir })),
    }).toEqual({ approved: 0, next: { status: 0, lines: [SAY_NIGHT] } });
  }, 120000);

  const MISSING_IN_TWO_CASES = {
    'R:tax': { sees: 'the price shows tax', waiver: { why: 'later' } },
    'R:money': { sees: '$3.5 shows as $3.50', waiver: { why: 'later' } },
  };
  const EVERY_SEES = {
    ...MISSING_IN_TWO_CASES,
    'X:day-boundary': { sees: 'the day the person sees' },
    'X:night': { sees: 'the same total' },
  };
  const UNANSWERED = prices().rules.map((rule) => ({ ...rule, from: [] }));

  it.each([
    [
      'the intent comes first',
      { rules: UNANSWERED, cases: MISSING_IN_TWO_CASES },
      'answer Q1 with a rule, fact or write, or mark it out of scope with the reason',
      3,
    ],
    [
      'then what the person sees',
      { cases: MISSING_IN_TWO_CASES },
      'say what the person sees in X:day-boundary',
      1,
    ],
    [
      'then the waivers',
      { cases: EVERY_SEES },
      'fix the waiver of R:tax: name a selector or a test',
      1,
    ],
    [
      'and why a waiver is refused',
      {
        cases: {
          ...EVERY_SEES,
          'R:tax': {
            sees: 'the price shows tax',
            waiver: { test: 'test/prices.test.js > tax is added', why: '' },
          },
        },
      },
      'fix the waiver of R:tax: no why',
      1,
    ],
  ])(
    '[R:next-before-approval] %s, as a step for the agent with its own count',
    (_label, parts, line, more) => {
      const dir = newRepo();
      askedAtNight(dir);
      write(dir, 'attest.json', '{}');
      putSpec(dir, prices(parts));
      const { steps } = body(run(['next', '--json'], { cwd: dir }));
      expect(steps.map(({ id, ...rest }) => rest)).toEqual([
        { feature: 'prices', who: 'agent', line, more },
      ]);
    },
    120000,
  );

  it('[R:next-before-approval] an approval file cut by a merge hides no step of a spec being grilled', () => {
    const dir = newRepo();
    putSpec(dir, withoutDaySees('grilling'));
    write(dir, APPROVAL, '<<<<<<<');
    expect(seen(run(['next'], { cwd: dir }))).toEqual({
      status: 0,
      lines: [SAY_DAY],
    });
  }, 120000);
});

describe('R:waiver: approve refuses a waiver it cannot use', () => {
  const approveIn = (waiver) => {
    const dir = newRepo();
    putSpec(dir, waiving(waiver));
    const out = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    return { dir, out };
  };

  it('[R:waiver] refuses a waiver with only a why, with and without --by, and saves nothing', () => {
    const withBy = approveIn({ why: 'the day is the phone clock' });
    const plain = newRepo();
    putSpec(plain, waiving({ why: 'the day is the phone clock' }));
    const withoutBy = run(['approve', SPEC], { cwd: plain });
    expect({
      withBy: {
        first: withBy.out.lines[0],
        status: withBy.out.status,
        last: withBy.out.lines.at(-1),
        saved: approvalSaved(withBy.dir),
      },
      withoutBy: { ...seen(withoutBy), saved: approvalSaved(plain) },
    }).toEqual({
      withBy: {
        first: 'prices (T1, building), from intent/prices/brief.md',
        status: 1,
        last: BAD_WAIVER_NAME,
        saved: false,
      },
      withoutBy: { status: 1, lines: withBy.out.lines, saved: false },
    });
  }, 120000);

  it('[R:waiver] looks only at the cases the spec owes', () => {
    const dir = newRepo();
    const spec = prices({ status: 'building' });
    spec.cases['X:gone'] = { waiver: { why: 'later' } };
    putSpec(dir, spec);
    const out = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    expect({ status: out.status, saved: approvalSaved(dir) }).toEqual({
      status: 0,
      saved: true,
    });
  }, 120000);

  it('[R:waiver] a waiver with a test and an empty why has no why', () => {
    const { out } = approveIn({
      test: 'test/prices.test.js > tax is added',
      why: '',
    });
    expect({ status: out.status, last: out.lines.at(-1) }).toEqual({
      status: 1,
      last: BAD_WAIVER_WHY,
    });
  }, 120000);

  it('[R:waiver] names both bad waivers when a spec has two', () => {
    const dir = newRepo();
    putSpec(
      dir,
      prices({
        status: 'building',
        cases: {
          'R:tax': { sees: 'the price shows tax', waiver: { why: 'later' } },
          'R:money': { sees: '$3.5 shows as $3.50' },
          'X:day-boundary': {
            sees: 'the total uses the day the person sees',
            waiver: { why: 'the day is the phone clock' },
          },
        },
      }),
    );
    const out = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    expect({
      status: out.status,
      bad: out.lines.filter((line) => line.startsWith('BAD WAIVER')),
      saved: approvalSaved(dir),
    }).toEqual({
      status: 1,
      bad: [
        'BAD WAIVER prices R:tax: name a selector or a test',
        BAD_WAIVER_NAME,
      ],
      saved: false,
    });
  }, 120000);

  it('[R:waiver] a refusal leaves an approval saved earlier byte for byte', () => {
    const dir = newRepo();
    putSpec(dir, prices({ status: 'building' }));
    run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    const before = fileText(dir, APPROVAL);
    putSpec(dir, waiving({ why: 'the day is the phone clock' }));
    const out = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    expect({
      status: out.status,
      same: fileText(dir, APPROVAL) === before,
    }).toEqual({ status: 1, same: true });
  }, 120000);

  it.each([
    [
      'a test not written yet',
      {
        why: 'the test comes with the code',
        test: 'test/prices.test.js > tax',
      },
    ],
    [
      'a selector in a file not written yet',
      {
        why: 'the selector comes with the code',
        selector: 'src/prices.js#tax',
      },
    ],
  ])(
    '[R:waiver] approves a waiver with a why and %s',
    (_label, waiver) => {
      const { dir, out } = approveIn(waiver);
      expect({
        status: out.status,
        last: out.lines.at(-1),
        saved: approvalSaved(dir),
      }).toEqual({
        status: 0,
        last: expect.stringMatching(
          /^approved prices by Sam on \d{4}-\d\d-\d\d; saved spec\/approvals\/prices\.json$/,
        ),
        saved: true,
      });
    },
    120000,
  );
});

describe('R:map-shape: a sabotage map of the wrong shape is refused by name', () => {
  const mapRepo = (text) => {
    const dir = made();
    write(dir, 'sabotage/prices.json', text);
    return dir;
  };
  const SHAPES = [
    ['a list', '[]'],
    ['the text null', 'null'],
    ['no cases', JSON.stringify({ feature: 'prices', breaks: [] })],
    ['no feature', JSON.stringify({ cases: [] })],
  ];

  it.each(SHAPES)(
    '[R:map-shape] refuses a map with %s in every form and starts no case',
    (_label, text) => {
      const dir = mapRepo(text);
      expect({
        forms: sabotageInEveryForm(dir),
        result: existsSync(join(dir, SABOTAGE_RESULT)),
      }).toEqual({ forms: REFUSED_IN_EVERY_FORM, result: false });
    },
    120000,
  );

  it('[R:map-shape] an empty list of cases is a valid map, with or without other keys', () => {
    const bare = mapRepo(JSON.stringify({ feature: 'prices', cases: [] }));
    const extra = mapRepo(
      JSON.stringify({ feature: 'prices', requirements: [], cases: [] }),
    );
    expect({
      bare: seen(run(['sabotage', '--check'], { cwd: bare })),
      extra: seen(run(['sabotage', '--check'], { cwd: extra })),
    }).toEqual({
      bare: { status: 0, lines: ['checked 0 cases in 1 feature'] },
      extra: { status: 0, lines: ['checked 0 cases in 1 feature'] },
    });
  }, 120000);

  it('[R:map-shape] a file that is not JSON keeps its own line', () => {
    const dir = mapRepo('{');
    expect(seen(run(['sabotage'], { cwd: dir }))).toEqual({
      status: 1,
      lines: ['INVALID sabotage/prices.json: not JSON'],
    });
  }, 120000);
});

describe('X:stale-proof: the same repository gives the same step', () => {
  it('[X:stale-proof] the same step twice, then the write step, then the person step again', () => {
    const dir = enrolledRepo();
    const first = body(run(['next', '--json'], { cwd: dir }));
    const second = body(run(['next', '--json'], { cwd: dir }));
    write(dir, 'intent/prices/request.md', 'Add tax to every price.\n');
    const request = seen(run(['next'], { cwd: dir }));
    rmSync(join(dir, 'intent'), { recursive: true, force: true });
    const gone = seen(run(['next'], { cwd: dir }));
    const asked = {
      schema: 1,
      enrolled: true,
      steps: [
        { id: 'f8428c7d', feature: null, who: 'person', line: ASK, more: 0 },
      ],
    };
    expect({ first, second, request, gone }).toEqual({
      first: asked,
      second: asked,
      request: { status: 0, lines: [WRITE_PRICES] },
      gone: { status: 0, lines: [ASK_LINE] },
    });
  }, 120000);
});

describe('X:hostile-input: a wrong waiver or map never crashes a command', () => {
  const WAIVERS = [
    ['a text', 'the day is the phone clock'],
    ['a list', ['the day is the phone clock']],
    ['a number', 7],
    ['an empty object', {}],
    ['an empty text', ''],
    ['zero', 0],
    ['false', false],
    ['null', null],
    ['a test of only spaces', { test: ' ', why: 'later' }],
    ['a selector of only spaces', { selector: ' ', why: 'later' }],
  ];

  it.each(WAIVERS)(
    '[X:hostile-input] approve refuses a waiver that is %s',
    (_label, waiver) => {
      const dir = newRepo();
      putSpec(dir, waiving(waiver));
      const out = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
      expect({
        status: out.status,
        last: out.lines.at(-1),
        saved: approvalSaved(dir),
        failed: out.lines.filter((line) => line.startsWith('FAILED')),
      }).toEqual({
        status: 1,
        last: BAD_WAIVER_NAME,
        saved: false,
        failed: [],
      });
    },
    120000,
  );

  const MAPS = [
    ['cases is a text', { feature: 'prices', cases: 'none' }],
    ['cases holds a number', { feature: 'prices', cases: [7] }],
    ['cases holds null', { feature: 'prices', cases: [null] }],
    ['feature is an empty text', { feature: '', cases: [] }],
    ['feature is only spaces', { feature: '   ', cases: [] }],
    ['feature is a number', { feature: 7, cases: [] }],
    ['feature has no letter', { feature: '1-2', cases: [] }],
  ];

  it.each(MAPS)(
    '[X:hostile-input] sabotage refuses a map whose %s',
    (_label, map) => {
      const dir = made();
      write(dir, 'sabotage/prices.json', JSON.stringify(map));
      expect(sabotageInEveryForm(dir)).toEqual(REFUSED_IN_EVERY_FORM);
    },
    120000,
  );
});

describe('X:partial-run: a wrong map stops the whole run', () => {
  const GOOD = {
    feature: 'prices',
    cases: [
      {
        name: 'tax is dropped',
        file: 'src/price.js',
        find: 'return amount * 1.1;',
        replace: 'return amount;',
        test: 'price.test.js',
        testName: 'tax is added',
        why: 'a price without tax undercharges',
      },
    ],
  };

  it('[X:partial-run] a wrong map stops the run before any case and leaves the results alone', () => {
    const dir = made();
    write(dir, 'sabotage/prices.json', JSON.stringify(GOOD));
    write(dir, 'sabotage/zeta.json', '[]');
    const before = JSON.stringify({
      cases: [
        {
          feature: 'prices',
          name: 'tax is dropped',
          test: 'price.test.js',
          testName: 'tax is added',
          verdict: 'caught',
          attest: VERSION,
        },
      ],
    });
    write(dir, SABOTAGE_RESULT, before);
    const out = run(['sabotage'], { cwd: dir });
    expect({
      status: out.status,
      lines: out.lines,
      same: fileText(dir, SABOTAGE_RESULT) === before,
    }).toEqual({
      status: 1,
      lines: [
        'INVALID sabotage/zeta.json: must be {"feature": "<name>", "cases": [...]}',
      ],
      same: true,
    });
  }, 120000);

  it('[X:partial-run] names only the first wrong map in name order', () => {
    const dir = made();
    write(dir, 'sabotage/a-bad.json', '[]');
    write(dir, 'sabotage/b-bad.json', 'null');
    expect(seen(run(['sabotage'], { cwd: dir }))).toEqual({
      status: 1,
      lines: [
        'INVALID sabotage/a-bad.json: must be {"feature": "<name>", "cases": [...]}',
      ],
    });
  }, 120000);
});

describe('X:faked-proof: no record hides a hole in the proof', () => {
  it('[X:faked-proof] a waiver made incomplete after approval still fails the gate', () => {
    const dir = newRepo();
    putSpec(dir, prices({ status: 'building' }));
    const approved = run(['approve', SPEC, '--by', 'Sam'], { cwd: dir });
    putSpec(dir, waiving({ why: 'the day is the phone clock' }));
    const out = run(['gate'], { cwd: dir });
    expect({
      approved: approved.status,
      status: out.status,
      bad: out.lines.filter((line) => line.startsWith('BAD WAIVER')),
    }).toEqual({
      approved: 0,
      status: 1,
      bad: ['BAD WAIVER prices X:day-boundary: name a selector or a test'],
    });
  }, 120000);

  it('[X:faked-proof] a map of the wrong shape stops the verdicts of that file counting, and no others', () => {
    const dir = made();
    const work = temp('attest-first-hour-work-');
    cpSync(join(FIXTURE, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(FIXTURE, 'price.spec.js'), join(dir, 'price.spec.js'));
    write(
      dir,
      'jest.config.json',
      JSON.stringify({
        transform: {},
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: [join(ADAPTER, 'reporter.cjs')],
        modulePaths: [join(REPO, 'node_modules')],
      }),
    );
    write(dir, '.gitignore', '.receipts\n');
    write(dir, 'attest.json', JSON.stringify({ requireSabotage: ['prices'] }));
    write(dir, 'spec/hostile-axes.json', '[]');
    putSpec(dir, {
      feature: 'prices',
      tier: 'T1',
      status: 'done',
      rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
      cases: {
        'R:tax': {
          sees: 'tax is added',
          tests: ['price.spec.js > tax is added to a price'],
        },
      },
    });
    const jest = () => {
      git(dir, 'add', '-A');
      spawnSync(
        process.execPath,
        [require.resolve('jest/bin/jest'), '--config', 'jest.config.json'],
        { cwd: dir, encoding: 'utf8', timeout: 120000, env: env() },
      );
    };
    const merge = () => seen(run(['gate', '--merge'], { cwd: dir }));
    write(
      dir,
      'sabotage/prices.json',
      JSON.stringify({
        feature: 'prices',
        cases: [
          {
            name: 'tax is dropped',
            file: 'src/price.js',
            find: 'return amount * 1.1;',
            replace: 'return amount;',
            test: 'price.spec.js',
            testName: 'tax is added to a price',
            why: 'a price without tax undercharges',
          },
        ],
      }),
    );
    jest();
    const sabotage = seen(run(['sabotage', '--work', work], { cwd: dir }));
    const proven = merge();
    const next = seen(run(['next'], { cwd: dir }));
    write(dir, 'sabotage/other.json', '[]');
    jest();
    const otherWrong = merge();
    write(dir, 'sabotage/prices.json', '[]');
    jest();
    const wrongShape = merge();
    rmSync(join(dir, 'sabotage'), { recursive: true });
    write(dir, 'sabotage', 'not a folder');
    jest();
    expect({
      sabotage,
      proven,
      next,
      otherWrong,
      wrongShape,
      noFolder: merge(),
    }).toEqual({
      sabotage: { status: 0, lines: ['1 of 1 caught'] },
      proven: { status: 0, lines: ['prices: 1 cases covered, 0 waived'] },
      next: {
        status: 0,
        lines: ['nothing to do: every spec is done and proven'],
      },
      otherWrong: { status: 0, lines: ['prices: 1 cases covered, 0 waived'] },
      wrongShape: { status: 1, lines: [NOT_SABOTAGED] },
      noFolder: { status: 1, lines: [NOT_SABOTAGED] },
    });
  }, 240000);

  it('[X:faked-proof] a merge with no spec says what a merge needs', () => {
    const dir = made();
    expect(seen(run(['gate', '--merge'], { cwd: dir }))).toEqual({
      status: 1,
      lines: [NO_SPECS],
    });
  }, 120000);
});

describe('X:elsewhere: the same answers from any folder', () => {
  it('[X:elsewhere] next, next --json and report read the same from inside and through --root', () => {
    const dir = enrolledRepo();
    mkdirSync(join(dir, 'sub'), { recursive: true });
    const away = temp('attest-first-hour-away-');
    const forms = (args) => ({
      top: seen(run(args, { cwd: dir })),
      inside: seen(run(args, { cwd: join(dir, 'sub') })),
      before: seen(run(['--root', dir, ...args], { cwd: away })),
      after: seen(run([...args, '--root', dir], { cwd: away })),
    });
    const next = { status: 0, lines: [ASK_LINE] };
    const json = { status: 0, lines: [askJson(true)] };
    const report = { status: 1, lines: [USAGE] };
    expect({
      next: forms(['next']),
      json: forms(['next', '--json']),
      report: forms(['report']),
    }).toEqual({
      next: { top: next, inside: next, before: next, after: next },
      json: { top: json, inside: json, before: json, after: json },
      report: { top: report, inside: report, before: report, after: report },
    });
  }, 120000);
});
