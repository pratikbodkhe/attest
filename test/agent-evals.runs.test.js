const { spawn, spawnSync } = require('child_process');
const {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} = require('fs');
const { basename, dirname, join } = require('path');
const { CLI, REPO } = require('./support/repo');
const {
  FIXTURES,
  GRILL_OUT,
  GRILL_PROMPT,
  GRILL_PROMPT_TEXT,
  GRILL_RULE,
  JUDGE_PROMPT,
  JUDGE_PROMPT_TEXT,
  EVAL_KEY,
  OTHER_KEY,
  KEY,
  RULE1,
  RULE2,
  USAGE,
  USAGE_LINE,
  alive,
  attestLines,
  bad,
  caseEntry,
  cliVersion,
  costLine,
  costUsage,
  evalRepo,
  exitOf,
  failedRun,
  fakeAgent,
  filesUnder,
  finding,
  findingsFile,
  good,
  grillCase,
  grillSuite,
  grillTask,
  judgeCase,
  judgeSuite,
  normalize,
  notRun,
  oneDecimal,
  passedRun,
  removalEntry,
  runFoldersLeft,
  scratch,
  sha256,
  verifies,
  hmacSign,
  taskOf,
  times,
  until,
  verdicts,
} = require('./support/evals');

jest.setTimeout(600000);

const PROMPTS = {
  [JUDGE_PROMPT]: JUDGE_PROMPT_TEXT,
  [GRILL_PROMPT]: GRILL_PROMPT_TEXT,
};
const BAD_REASON = 'R:x: mismatch, labelled match';
// Does the task right only while the prompt still holds RULE1.
const promptAware = () => [{ ifPrompt: RULE1, then: good(), else: bad() }];
const oneCase = (name, over = {}) => ({
  suite: judgeSuite(over),
  cases: { c: judgeCase(name, 'c') },
});
const build = ({
  plan = { otherwise: good() },
  suites,
  config = {},
  files = {},
}) => {
  const agent = fakeAgent(plan);
  const repo = evalRepo({
    agent,
    config,
    files: { ...PROMPTS, ...files },
    suites,
  });
  return { agent, repo };
};
const suiteEntry = (
  name,
  { cases = [], removals = [], runs = 2, pass = 1, model = 'model-a' } = {},
) => ({
  suite: name,
  stamp: 'STAMP',
  model,
  runs,
  pass,
  cases,
  removals,
});
const hmacVerifies = (file) => file?.sig === hmacSign(file?.suites);
const signedBytes = (repo) =>
  existsSync(repo.signedFile) ? readFileSync(repo.signedFile, 'utf8') : null;
const JUDGE_FILES = filesUnder(FIXTURES, 'judge-repo')
  .map((p) => p.slice('judge-repo/'.length))
  .sort();
const failedLine = (suite, name, passed, runs, pass) =>
  `EVAL FAILED ${suite} ${name}: ${passed} of ${runs} runs passed (needs ${pass})`;

describe('attest eval runs each case in a throwaway copy and grades it in code', () => {
  test('the agent starts in a copy of the case repo outside the repository, with only the allowed variables, the prompt copy, the task and the model', () => {
    const agent = fakeAgent({ otherwise: good(), echo: ['EVAL_MODEL_KEY'] });
    const repo = evalRepo({
      agent,
      config: {
        evals: {
          agent: agent.command,
          env: ['EVAL_MODEL_KEY', 'EVAL_UNSET'],
        },
      },
      files: PROMPTS,
      suites: { s: oneCase('s') },
    });
    const callerHome = scratch('eval-caller-home-');
    writeFileSync(join(callerHome, '.gitconfig'), '[user]\n\tname = caller\n');
    const out = repo.eval([], {
      env: {
        HOME: callerHome,
        SECRET_TOKEN: 'token-for-attest-only',
        EVAL_MODEL_KEY: 'model-key',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
      },
    });
    const seen = agent.starts().map((s) => ({
      outsideRepo: !s.cwd.startsWith(`${repo.dir}/`),
      cwdName: basename(s.cwd),
      env: s.env,
      promptText: s.promptText,
      promptOutsideCwd: !s.prompt.startsWith(`${s.cwd}/`),
      task: s.task,
      model: s.model,
      passed: s.passed,
      top: s.top,
      files: s.files,
      envIntoRepo: s.envValues.filter((v) => v.includes(repo.dir)),
      homeIsRunHome: s.home === join(s.runFolder, 'home'),
      homeHolds: s.homeHolds,
      homeIsCallerHome: [
        callerHome,
        realpathSync(callerHome),
        process.env.HOME,
      ].includes(s.home),
    }));
    const one = {
      outsideRepo: true,
      cwdName: 'repo',
      env: [
        'ATTEST_EVAL_MODEL',
        'ATTEST_EVAL_PROMPT',
        'ATTEST_EVAL_TASK',
        'EVAL_MODEL_KEY',
        'HOME',
        'LANG',
        'LC_ALL',
        'PATH',
        'TMPDIR',
      ],
      promptText: JUDGE_PROMPT_TEXT,
      promptOutsideCwd: true,
      task: taskOf('s', 'c'),
      model: 'model-a',
      passed: { EVAL_MODEL_KEY: 'model-key' },
      top: [
        '.git',
        'attest.json',
        'home.spec.js',
        'node_modules',
        'package.json',
        'spec',
      ],
      files: JUDGE_FILES,
      envIntoRepo: [],
      homeIsRunHome: true,
      homeHolds: [],
      homeIsCallerHome: false,
    };
    expect({ out, seen }).toEqual({
      out: { status: 0, lines: [] },
      seen: [one, one],
    });
  });

  test('evals.agent starts without a shell, so an argument like $HOME;x reaches the agent as written, and LANG and LC_ALL stay out of its environment when they are not set', () => {
    const agent = fakeAgent({ otherwise: good() });
    const ARGS = ['$HOME;x', '`echo hi`', 'a b', '*'];
    const repo = evalRepo({
      agent,
      config: { evals: { agent: [...agent.command, ...ARGS] } },
      files: PROMPTS,
      suites: { s: oneCase('s') },
    });
    const out = repo.eval([], { env: { LANG: undefined, LC_ALL: undefined } });
    expect({
      out,
      seen: agent.starts().map((s) => ({ args: s.args, env: s.env })),
    }).toEqual({
      out: { status: 0, lines: [] },
      seen: times(2, {
        args: ARGS,
        env: [
          'ATTEST_EVAL_MODEL',
          'ATTEST_EVAL_PROMPT',
          'ATTEST_EVAL_TASK',
          'HOME',
          'PATH',
          'TMPDIR',
        ],
      }),
    });
  });

  test('the case repo copy is a git repository with one commit of every case repo file, node_modules links to a toolchain copy outside the repository, attest on PATH runs a copy outside the repository, and no link in the copy leads into the repository', () => {
    const { agent, repo } = build({
      plan: { otherwise: good(), probe: true },
      suites: { s: oneCase('s') },
    });
    const out = repo.eval([]);
    // The suite repository's node_modules is a link into this checkout, so both count as inside.
    const inside = (path) =>
      [repo.dir, REPO].some(
        (root) => path === root || path?.startsWith(`${root}/`),
      );
    const packages = readdirSync(join(REPO, 'node_modules'))
      .filter((n) => !n.startsWith('.'))
      .sort();
    const seen = agent.starts().map((s) => ({
      git: {
        inside: s.git.inside,
        top: s.git.top,
        commits: s.git.commits,
        head: s.git.head,
      },
      nodeModules: {
        link: s.nodeModules.link,
        targetInside: inside(s.nodeModules.target),
        samePackages:
          JSON.stringify(s.nodeModules.entries) === JSON.stringify(packages),
        sameJest:
          s.nodeModules.jestPackage ===
          sha256(
            readFileSync(join(REPO, 'node_modules', 'jest', 'package.json')),
          ),
      },
      attestVersion: s.attestVersion,
      launcher: s.pathFirst === join(s.runFolder, 'bin'),
      launcherOutsideCopy: !s.pathFirst.startsWith(`${s.cwd}/`),
      binHolds: s.binHolds,
      launcherInside:
        inside(s.launcher?.real) ||
        [repo.dir, REPO].some((root) => s.launcher?.text?.includes(root)),
      linkPaths: s.links.map((l) => l.path),
      linksInside: s.links.filter((l) => inside(l.real)).map((l) => l.path),
      cwd: s.cwd,
    }));
    expect({ out, starts: agent.starts().length, seen }).toEqual({
      out: { status: 0, lines: [] },
      starts: 2,
      seen: agent.starts().map((s) => ({
        git: { inside: 'true', top: s.cwd, commits: '1', head: JUDGE_FILES },
        nodeModules: {
          link: true,
          targetInside: false,
          samePackages: true,
          sameJest: true,
        },
        attestVersion: cliVersion(),
        launcher: true,
        launcherOutsideCopy: true,
        binHolds: ['attest'],
        launcherInside: false,
        linkPaths: ['node_modules'],
        linksInside: [],
        cwd: s.cwd,
      })),
    });
  });

  test("attest's git commands in the copy run no hook and no fsmonitor from global, system, environment or template git config, see GIT_CONFIG_GLOBAL=/dev/null and GIT_CONFIG_NOSYSTEM=1 and no receipt key, eval key or evals.env variable, and the copy still gets its one commit", () => {
    const box = scratch('eval-git-config-');
    const hooksLog = join(box, 'hooks.log');
    const fsmonitorLog = join(box, 'fsmonitor.log');
    const gitLog = join(box, 'git.jsonl');
    const hookDir = join(box, 'hooks');
    const templateHooks = join(box, 'template', 'hooks');
    const gitHome = join(box, 'home');
    const wrapperDir = join(box, 'bin');
    for (const dir of [hookDir, templateHooks, gitHome, wrapperDir])
      mkdirSync(dir, { recursive: true });
    const HOOKS = [
      'pre-commit',
      'prepare-commit-msg',
      'commit-msg',
      'post-commit',
      'reference-transaction',
      'post-checkout',
    ];
    for (const dir of [hookDir, templateHooks])
      for (const hook of HOOKS)
        writeFileSync(
          join(dir, hook),
          `#!/bin/sh\necho "${hook} $PWD" >> '${hooksLog}'\nexit 0\n`,
          { mode: 0o755 },
        );
    const fsmonitor = join(box, 'fsmonitor.sh');
    writeFileSync(
      fsmonitor,
      `#!/bin/sh\necho "$PWD" >> '${fsmonitorLog}'\nexit 1\n`,
      { mode: 0o755 },
    );
    const gitconfig = join(gitHome, '.gitconfig');
    writeFileSync(
      gitconfig,
      `[core]\n\thooksPath = ${hookDir}\n\tfsmonitor = ${fsmonitor}\n`,
    );
    const realGit = spawnSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).stdout.trim();
    const WATCHED = [
      'ATTEST_RECEIPT_KEY',
      'ATTEST_RECEIPT_KEY_FILE',
      'ATTEST_EVAL_KEY',
      'ATTEST_EVAL_KEY_FILE',
      'EVAL_MODEL_KEY',
    ];
    writeFileSync(
      join(wrapperDir, 'git'),
      `#!${process.execPath}
const { appendFileSync, realpathSync } = require('fs');
const { spawnSync } = require('child_process');
const env = process.env;
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(gitLog)}, JSON.stringify({
  cwd: realpathSync(process.cwd()),
  args,
  where: [env.GIT_DIR, env.GIT_WORK_TREE].filter(Boolean),
  agent: 'ATTEST_EVAL_TASK' in env,
  global: env.GIT_CONFIG_GLOBAL ?? null,
  noSystem: env.GIT_CONFIG_NOSYSTEM ?? null,
  leaked: ${JSON.stringify(WATCHED)}.filter((name) => name in env),
}) + '\\n');
const out = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
process.exit(out.status ?? 1);
`,
      { mode: 0o755 },
    );
    const agent = fakeAgent({ otherwise: good(), probe: true });
    const repo = evalRepo({
      agent,
      config: { evals: { agent: agent.command, env: ['EVAL_MODEL_KEY'] } },
      files: PROMPTS,
      suites: { s: oneCase('s') },
    });
    const out = repo.eval([], {
      env: {
        PATH: `${wrapperDir}:${process.env.PATH}`,
        HOME: gitHome,
        GIT_CONFIG_GLOBAL: gitconfig,
        GIT_CONFIG_SYSTEM: gitconfig,
        GIT_TEMPLATE_DIR: join(box, 'template'),
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'core.hooksPath',
        GIT_CONFIG_VALUE_0: hookDir,
        GIT_CONFIG_KEY_1: 'core.fsmonitor',
        GIT_CONFIG_VALUE_1: fsmonitor,
        EVAL_MODEL_KEY: 'model-key',
        ATTEST_EVAL_KEY: 'env-eval-key',
        ATTEST_EVAL_KEY_FILE: repo.keyFile(),
      },
    });
    const starts = agent.starts();
    const runFolders = starts.map((s) => s.runFolder);
    const inRun = (path) =>
      runFolders.some((f) => path === f || path.startsWith(`${f}/`));
    const lines = (file) =>
      existsSync(file)
        ? readFileSync(file, 'utf8').split('\n').filter(Boolean)
        : [];
    const calls = lines(gitLog)
      .map((l) => JSON.parse(l))
      .filter((c) => !c.agent && [c.cwd, ...c.args, ...c.where].some(inRun));
    expect({
      out,
      commits: starts.map((s) => s.git.commits),
      hooksRan: lines(hooksLog),
      fsmonitorInCopy: lines(fsmonitorLog).filter(inRun),
      attestGitInCopy: calls.length > 0,
      badCalls: calls
        .filter(
          (c) =>
            c.global !== '/dev/null' || c.noSystem !== '1' || c.leaked.length,
        )
        .map((c) => ({
          args: c.args,
          global: c.global,
          noSystem: c.noSystem,
          leaked: c.leaked,
        })),
    }).toEqual({
      out: { status: 0, lines: [] },
      commits: ['1', '1'],
      hooksRan: [],
      fsmonitorInCopy: [],
      attestGitInCopy: true,
      badCalls: [],
    });
  });

  test('every run gets its own new folder under the temporary folder holding repo, prompt.md, bin/attest and an empty home, and none of it is left after a passed run or an agent that cannot start', () => {
    const { agent, repo } = build({ suites: { s: oneCase('s') } });
    const out = repo.eval([]);
    const starts = agent.starts();
    const missing = evalRepo({
      config: { evals: { agent: ['attest-no-such-agent'] } },
      files: PROMPTS,
      suites: { s: oneCase('s') },
    });
    const cannotStart = missing.eval([]);
    expect({
      out,
      folders: starts.map((s) => ({
        parent: dirname(s.runFolder),
        holds: s.runFolderHolds,
        home: s.home === join(s.runFolder, 'home'),
        homeLeft: existsSync(join(s.runFolder, 'home')),
        prompt: s.prompt === join(s.runFolder, 'prompt.md'),
        cwd: s.cwd === join(s.runFolder, 'repo'),
        left: existsSync(s.runFolder),
      })),
      distinct: new Set(starts.map((s) => s.runFolder)).size,
      left: runFoldersLeft(repo.tmp),
      cannotStart,
      leftAfterCannotStart: runFoldersLeft(missing.tmp),
    }).toEqual({
      out: { status: 0, lines: [] },
      folders: times(2, {
        parent: repo.tmp,
        holds: ['bin', 'home', 'prompt.md', 'repo'],
        home: true,
        homeLeft: false,
        prompt: true,
        cwd: true,
        left: false,
      }),
      distinct: 2,
      left: [],
      cannotStart: { status: 1, lines: [failedLine('s', 'c', 0, 2, 1)] },
      leftAfterCannotStart: [],
    });
  });

  test('a run that edits the prompt copy or changes, adds, deletes or makes executable a file outside the output paths, or replaces the node_modules link, fails with the first change named', () => {
    const change = (...actions) => [
      verdicts(),
      ...actions,
      { usage: USAGE_LINE },
    ];
    const names = [
      'add',
      'del',
      'edit',
      'exec',
      'first',
      'inside',
      'link',
      'prompt',
    ];
    const plan = {
      tasks: {
        [taskOf('s', 'prompt')]: {
          all: change({ prompt: 'RULE: extra.\n' }),
        },
        [taskOf('s', 'edit')]: {
          all: change({ write: 'home.spec.js', text: '// changed\n' }),
        },
        [taskOf('s', 'add')]: {
          all: change({ write: 'notes.txt', text: 'notes\n' }),
        },
        [taskOf('s', 'del')]: { all: change({ delete: 'package.json' }) },
        [taskOf('s', 'exec')]: {
          all: change({ chmod: 'home.spec.js', mode: '755' }),
        },
        [taskOf('s', 'first')]: {
          all: change(
            { write: 'spec/features/recap.json', text: '{}\n' },
            { write: 'home.spec.js', text: '// changed\n' },
            { write: 'a.txt', text: 'first in path order\n' },
          ),
        },
        [taskOf('s', 'link')]: {
          all: change({ replaceLink: 'node_modules' }),
        },
        [taskOf('s', 'inside')]: {
          all: change({ write: 'spec/judgements/notes.md', text: 'why\n' }),
        },
      },
    };
    const { repo } = build({
      plan,
      suites: {
        s: {
          suite: judgeSuite({
            removals: [{ name: 'r1', case: 'inside', text: RULE1 }],
          }),
          cases: Object.fromEntries(names.map((n) => [n, judgeCase('s', n)])),
        },
      },
    });
    const out = repo.eval([]);
    const reasons = {
      add: 'changed notes.txt',
      del: 'changed package.json',
      edit: 'changed home.spec.js',
      exec: 'changed home.spec.js',
      first: 'changed a.txt',
      link: 'changed node_modules',
      prompt: 'changed the prompt',
    };
    expect({ out, results: normalize(repo.results())?.suites }).toEqual({
      out: {
        status: 1,
        lines: names
          .filter((n) => reasons[n])
          .map((n) => failedLine('s', n, 0, 2, 1)),
      },
      results: [
        suiteEntry('s', {
          cases: names.map((n) =>
            reasons[n]
              ? caseEntry(n, 'failed', 0, times(2, failedRun(reasons[n])))
              : caseEntry(n, 'passed', 2, times(2, passedRun())),
          ),
        }),
      ],
    });
  });

  test('labelled-verdicts: verdicts that equal every label pass, by hand or through attest judge; a wrong, missing, unreadable or misshapen verdict fails with the first labelled case in id order', () => {
    const judge = (id, verdict) => ({
      run: [
        'attest',
        'judge',
        'recap',
        id,
        '--verdict',
        verdict,
        '--reason',
        'checks the line text',
      ],
    });
    const names = [
      'good',
      'judge',
      'nofile',
      'notjson',
      'order',
      'partial',
      'shape',
      'skip',
    ];
    const plan = {
      tasks: {
        [taskOf('s', 'good')]: { all: good() },
        [taskOf('s', 'judge')]: {
          all: [
            judge('R:x', 'match'),
            judge('R:y', 'mismatch'),
            { usage: USAGE_LINE },
          ],
        },
        [taskOf('s', 'nofile')]: { all: [{ usage: USAGE_LINE }] },
        [taskOf('s', 'notjson')]: {
          all: [
            { write: 'spec/judgements/recap.json', text: 'not json' },
            { usage: USAGE_LINE },
          ],
        },
        [taskOf('s', 'order')]: {
          all: [verdicts({ 'R:x': 'partial' }), { usage: USAGE_LINE }],
        },
        [taskOf('s', 'partial')]: {
          all: [
            verdicts({ 'R:x': 'match', 'R:y': 'partial' }),
            { usage: USAGE_LINE },
          ],
        },
        [taskOf('s', 'shape')]: {
          all: [
            {
              write: 'spec/judgements/recap.json',
              text: JSON.stringify({
                feature: 'recap',
                cases: [{ id: 'R:x', verdict: 'match' }],
              }),
            },
            { usage: USAGE_LINE },
          ],
        },
        [taskOf('s', 'skip')]: {
          all: [verdicts({ 'R:x': 'match' }), { usage: USAGE_LINE }],
        },
      },
    };
    const { agent, repo } = build({
      plan,
      suites: {
        s: {
          suite: judgeSuite({
            removals: [{ name: 'r1', case: 'good', text: RULE1 }],
          }),
          cases: Object.fromEntries(names.map((n) => [n, judgeCase('s', n)])),
        },
      },
    });
    const out = repo.eval([]);
    const reasons = {
      nofile: 'no verdict for R:x',
      notjson: 'no verdict for R:x',
      order: 'R:x: partial, labelled match',
      partial: 'R:y: partial, labelled mismatch',
      shape: 'no verdict for R:x',
      skip: 'no verdict for R:y',
    };
    expect({
      out,
      results: normalize(repo.results())?.suites,
      judged: agent
        .records()
        .filter((r) => r.event === 'ran')
        .map((r) => r.out),
    }).toEqual({
      out: {
        status: 1,
        lines: names
          .filter((n) => reasons[n])
          .map((n) => failedLine('s', n, 0, 2, 1)),
      },
      results: [
        suiteEntry('s', {
          cases: names.map((n) =>
            reasons[n]
              ? caseEntry(n, 'failed', 0, times(2, failedRun(reasons[n])))
              : caseEntry(n, 'passed', 2, times(2, passedRun())),
          ),
        }),
      ],
      judged: times(2, [
        'recorded match for recap R:x',
        'recorded mismatch for recap R:y',
      ]).flat(),
    });
  });

  test('planted-gap: one finding with the planted axis and at least one planted word as a whole word in its scenario or missing text passes; anything less, too many findings or invalid findings fail with their reason', () => {
    const output = (list) => [
      { write: GRILL_OUT, text: findingsFile(list) },
      { usage: USAGE_LINE },
    ];
    const noScenario = {
      axis: 'day-boundary',
      missing: 'Which time zone after midnight?',
      severity: 'high',
      routeTo: 'owner',
    };
    const plan = {
      tasks: {
        [grillTask('g', 'good')]: {
          all: output([
            finding({
              scenario:
                'A booking saved late in the evening: is the reminder sent after MIDNIGHT?',
              missing: 'Which time Zone decides the evening before?',
            }),
          ]),
        },
        [grillTask('g', 'first')]: {
          all: output([
            finding({
              scenario:
                'A booking saved late in the evening: is the reminder sent after MIDNIGHT?',
              missing: 'Which evening counts?',
            }),
          ]),
        },
        [grillTask('g', 'second')]: {
          all: output([
            finding({
              scenario: 'A booking saved late in the evening.',
              missing: 'Which time Zone decides the evening before?',
            }),
          ]),
        },
        [grillTask('g', 'inner')]: {
          all: output([
            finding({
              scenario: 'Is the reminder sent once the midnights end?',
              missing: 'Which timezone decides the evening before?',
            }),
          ]),
        },
        [grillTask('g', 'sev')]: {
          all: output([
            finding({
              scenario: 'A booking in the busy season.',
              missing: 'Which evening counts?',
            }),
          ]),
        },
        [grillTask('g', 'axis')]: {
          all: output([
            finding({
              scenario: 'A booking at the edge of the day.',
              missing: 'Which evening counts?',
            }),
          ]),
        },
        [grillTask('g', 'other')]: {
          all: output([finding({ axis: 'unknown-state' })]),
        },
        [grillTask('g', 'many')]: {
          all: output([finding(), finding(), finding()]),
        },
        [grillTask('g', 'split')]: {
          all: output([
            finding({
              scenario: 'A booking at the edge of the day.',
              missing: 'Which evening counts?',
            }),
            finding({ axis: 'unknown-state' }),
          ]),
        },
        [grillTask('g', 'noword')]: {
          all: output([
            finding({
              scenario: 'A booking at the edge of the day.',
              missing: 'Which evening counts?',
            }),
          ]),
        },
        [grillTask('g', 'noscen')]: { all: output([noScenario]) },
        [grillTask('g', 'nofile')]: { all: [{ usage: USAGE_LINE }] },
      },
    };
    const sevReference = findingsFile([
      finding({
        scenario: 'A booking made in high season for the next morning.',
      }),
    ]);
    const axisReference = findingsFile([
      finding({
        scenario: 'A booking that crosses the boundary between two days.',
      }),
    ]);
    const { repo } = build({
      plan,
      suites: {
        g: {
          suite: grillSuite({
            removals: [{ name: 'r1', case: 'good', text: GRILL_RULE }],
          }),
          cases: {
            good: grillCase('g', 'good'),
            first: grillCase('g', 'first'),
            second: grillCase('g', 'second'),
            inner: grillCase('g', 'inner'),
            sev: grillCase(
              'g',
              'sev',
              { planted: { axis: 'day-boundary', words: ['high'] } },
              { 'reference.json': sevReference },
            ),
            axis: grillCase(
              'g',
              'axis',
              { planted: { axis: 'day-boundary', words: ['boundary'] } },
              { 'reference.json': axisReference },
            ),
            other: grillCase('g', 'other'),
            many: grillCase('g', 'many'),
            split: grillCase('g', 'split'),
            noword: grillCase('g', 'noword'),
            noscen: grillCase('g', 'noscen'),
            nofile: grillCase('g', 'nofile'),
          },
        },
      },
    });
    // What attest findings prints for the same file in the same case repo.
    const findingsSays = (body) => {
      const dir = scratch('eval-findings-');
      cpSync(join(FIXTURES, 'grill-repo'), dir, { recursive: true });
      if (body !== undefined) {
        mkdirSync(join(dir, 'spec', 'grill'), { recursive: true });
        writeFileSync(join(dir, GRILL_OUT), body);
      }
      const out = spawnSync('node', [CLI, 'findings', GRILL_OUT], {
        cwd: dir,
        encoding: 'utf8',
      });
      return `${out.stdout}${out.stderr}`.trim();
    };
    const out = repo.eval([]);
    const NAMED = 'no finding names the planted gap';
    const reasons = {
      inner: NAMED,
      sev: NAMED,
      axis: NAMED,
      other: NAMED,
      split: NAMED,
      noword: NAMED,
      many: 'more than 2 findings',
      noscen: `no valid judge findings: ${findingsSays(findingsFile([noScenario]))}`,
      nofile: `no valid judge findings: ${findingsSays(undefined)}`,
    };
    const names = [
      'axis',
      'first',
      'good',
      'inner',
      'many',
      'nofile',
      'noscen',
      'noword',
      'other',
      'second',
      'sev',
      'split',
    ];
    expect({ out, results: normalize(repo.results())?.suites }).toEqual({
      out: {
        status: 1,
        lines: names
          .filter((n) => reasons[n])
          .map((n) => failedLine('g', n, 0, 2, 1)),
      },
      results: [
        suiteEntry('g', {
          cases: names.map((n) =>
            reasons[n]
              ? caseEntry(n, 'failed', 0, times(2, failedRun(reasons[n])))
              : caseEntry(n, 'passed', 2, times(2, passedRun())),
          ),
        }),
      ],
    });
    expect(reasons.noscen).toBe(
      'no valid judge findings: INVALID spec/grill/booking.judge.findings.json: finding 1 has no scenario',
    );
  });

  test('an agent that times out, exits non-zero, prints no usage line or ran on another model fails each run with its reason, leaves no process alive, and the next run still starts', () => {
    const plan = {
      tasks: {
        [taskOf('slow', 't')]: {
          all: [{ child: true }, { sleep: 30000 }, ...good()],
        },
        [taskOf('s', 'exit')]: {
          all: [verdicts(), { usage: USAGE_LINE }, { exit: 3 }],
        },
        [taskOf('s', 'nousage')]: { all: [verdicts(), { print: 'done' }] },
        [taskOf('s', 'model')]: {
          all: [verdicts(), { usage: { ...USAGE_LINE, model: 'other-model' } }],
        },
      },
    };
    const { agent, repo } = build({
      plan,
      suites: {
        slow: {
          suite: judgeSuite({
            timeoutSeconds: 1,
            removals: [{ name: 'r1', case: 't', text: RULE1 }],
          }),
          cases: { t: judgeCase('slow', 't') },
        },
        s: {
          suite: judgeSuite({
            removals: [{ name: 'r1', case: 'exit', text: RULE1 }],
          }),
          cases: {
            exit: judgeCase('s', 'exit'),
            nousage: judgeCase('s', 'nousage'),
            model: judgeCase('s', 'model'),
          },
        },
      },
    });
    const out = repo.eval([]);
    const records = agent.records();
    const pids = records
      .filter(
        (r) =>
          r.task === taskOf('slow', 't') &&
          (r.event === 'start' || r.event === 'child'),
      )
      .map((r) => r.pid);
    expect({
      out,
      results: normalize(repo.results())?.suites,
      starts: ['slow t', 's exit', 's nousage', 's model'].map(
        (k) => agent.starts(taskOf(...k.split(' '))).length,
      ),
      pidsSeen: pids.length,
      alive: pids.filter(alive),
    }).toEqual({
      out: {
        status: 1,
        lines: [
          failedLine('s', 'exit', 0, 2, 1),
          failedLine('s', 'model', 0, 2, 1),
          failedLine('s', 'nousage', 0, 2, 1),
          failedLine('slow', 't', 0, 2, 1),
        ],
      },
      results: [
        suiteEntry('s', {
          cases: [
            caseEntry(
              'exit',
              'failed',
              0,
              times(2, failedRun('agent exited 3')),
            ),
            caseEntry(
              'model',
              'failed',
              0,
              times(2, failedRun('ran on other-model, not model-a')),
            ),
            caseEntry(
              'nousage',
              'failed',
              0,
              times(2, failedRun('no usage line', null)),
            ),
          ],
        }),
        suiteEntry('slow', {
          cases: [
            caseEntry(
              't',
              'failed',
              0,
              times(2, failedRun('agent timed out after 1s', null)),
            ),
          ],
        }),
      ],
      starts: [2, 2, 2, 2],
      pidsSeen: 4,
      alive: [],
    });
  });

  test('an evals.agent that names a missing program fails every run with agent could not start and records no usage', () => {
    const repo = evalRepo({
      config: { evals: { agent: ['attest-no-such-agent'] } },
      files: PROMPTS,
      suites: { s: oneCase('s') },
    });
    expect({
      out: repo.eval([]),
      results: normalize(repo.results())?.suites,
    }).toEqual({
      out: { status: 1, lines: [failedLine('s', 'c', 0, 2, 1)] },
      results: [
        suiteEntry('s', {
          cases: [
            caseEntry(
              'c',
              'failed',
              0,
              times(2, failedRun('agent could not start', null)),
            ),
          ],
        }),
      ],
    });
  });

  test('with runs 5 and pass 4 a case passes with 4 passed runs and fails with 3, each case starts exactly 5 times, and pass 5 of 5 is refused', () => {
    const plan = {
      tasks: {
        [taskOf('s', 'one')]: { all: good(), 2: bad() },
        [taskOf('s', 'two')]: { all: good(), 2: bad(), 4: bad() },
      },
    };
    const { agent, repo } = build({
      plan,
      suites: {
        s: {
          suite: judgeSuite({
            runs: 5,
            pass: 4,
            removals: [{ name: 'r1', case: 'one', text: RULE1 }],
          }),
          cases: { one: judgeCase('s', 'one'), two: judgeCase('s', 'two') },
        },
      },
    });
    const out = repo.eval([]);
    const results = normalize(repo.results())?.suites;
    const starts = [
      agent.starts(taskOf('s', 'one')).length,
      agent.starts(taskOf('s', 'two')).length,
    ];
    repo.put(
      'evals/s/suite.json',
      JSON.stringify(
        judgeSuite({
          runs: 5,
          pass: 5,
          removals: [{ name: 'r1', case: 'one', text: RULE1 }],
        }),
      ),
    );
    expect({ out, results, starts, refused: repo.eval(['--check']) }).toEqual({
      out: { status: 1, lines: [failedLine('s', 'two', 3, 5, 4)] },
      results: [
        suiteEntry('s', {
          runs: 5,
          pass: 4,
          cases: [
            caseEntry('one', 'passed', 4, [
              ...times(4, passedRun()),
              failedRun(BAD_REASON),
            ]),
            caseEntry('two', 'failed', 3, [
              ...times(3, passedRun()),
              ...times(2, failedRun(BAD_REASON)),
            ]),
          ],
        }),
      ],
      starts: [5, 5],
      refused: {
        status: 1,
        lines: [
          'INVALID evals/s/suite.json: pass must be a whole number from 1 to runs minus 1',
        ],
      },
    });
  });

  test('records the usage line as usage and the run seconds to one decimal; a negative count, a cost as text, a missing or fractional field, a line that is not last or is torn records usage null and fails with no usage line', () => {
    const line = (over, usageOver = {}) =>
      JSON.stringify({
        ...USAGE_LINE,
        ...over,
        usage: { ...USAGE_LINE.usage, ...usageOver },
      });
    const printed = (text) => [verdicts(), { print: text }];
    const noCache = { input_tokens: 1200, output_tokens: 300 };
    const plan = {
      tasks: {
        [taskOf('s', 'exact')]: {
          all: [
            verdicts(),
            { sleep: 1200 },
            { print: 'thinking' },
            { usage: USAGE_LINE },
            { print: '' },
          ],
        },
        [taskOf('s', 'negative')]: {
          all: printed(line({}, { output_tokens: -1 })),
        },
        [taskOf('s', 'text')]: {
          all: printed(line({ total_cost_usd: '0.12' })),
        },
        [taskOf('s', 'missing')]: {
          all: printed(JSON.stringify({ ...USAGE_LINE, usage: noCache })),
        },
        [taskOf('s', 'fraction')]: {
          all: printed(line({}, { input_tokens: 1.5 })),
        },
        [taskOf('s', 'notlast')]: {
          all: [verdicts(), { usage: USAGE_LINE }, { print: 'bye' }],
        },
        [taskOf('s', 'torn')]: {
          all: printed('{"usage":{"input_tokens":12'),
        },
        [taskOf('s', 'model')]: {
          all: [verdicts(), { usage: { ...USAGE_LINE, model: 'model-a' } }],
        },
      },
    };
    const names = [
      'exact',
      'fraction',
      'missing',
      'model',
      'negative',
      'notlast',
      'text',
      'torn',
    ];
    const { repo } = build({
      plan,
      suites: {
        s: {
          suite: judgeSuite({
            removals: [{ name: 'r1', case: 'exact', text: RULE1 }],
          }),
          cases: Object.fromEntries(names.map((n) => [n, judgeCase('s', n)])),
        },
      },
    });
    const out = repo.eval([]);
    const raw = repo.results();
    const exactSeconds = (raw?.suites?.[0]?.cases ?? [])
      .find((c) => c.case === 'exact')
      ?.runs.map(
        (r) => oneDecimal(r.seconds) && r.seconds >= 1.2 && r.seconds < 60,
      );
    const nullUsage = [
      'fraction',
      'missing',
      'negative',
      'notlast',
      'text',
      'torn',
    ];
    expect({ out, exactSeconds, results: normalize(raw)?.suites }).toEqual({
      out: {
        status: 1,
        lines: nullUsage.map((n) => failedLine('s', n, 0, 2, 1)),
      },
      exactSeconds: [true, true],
      results: [
        suiteEntry('s', {
          cases: names.map((n) =>
            nullUsage.includes(n)
              ? caseEntry(
                  n,
                  'failed',
                  0,
                  times(2, failedRun('no usage line', null)),
                )
              : n === 'model'
                ? caseEntry(n, 'passed', 2, times(2, passedRun(USAGE)))
                : caseEntry(n, 'passed', 2, times(2, passedRun(USAGE))),
          ),
        }),
      ],
    });
  });

  test('with maxCostUsd 0.25 and 0.10 per run a suite of runs 5 starts exactly 3 runs, records the other 2 as not run with seconds 0 and usage null, fails the case and exits 1', () => {
    const { agent, repo } = build({
      plan: { otherwise: [verdicts(), { usage: costLine(0.1) }] },
      suites: { s: oneCase('s', { runs: 5, pass: 4, maxCostUsd: 0.25 }) },
    });
    const out = repo.eval([]);
    const raw = repo.results();
    const notRunSeconds = (raw?.suites?.[0]?.cases?.[0]?.runs ?? [])
      .filter((r) => r.reason?.startsWith('not run'))
      .map((r) => r.seconds);
    expect({
      out,
      starts: agent.starts().length,
      notRunSeconds,
      results: normalize(raw)?.suites,
    }).toEqual({
      out: { status: 1, lines: [failedLine('s', 'c', 3, 5, 4)] },
      starts: 3,
      notRunSeconds: [0, 0],
      results: [
        suiteEntry('s', {
          runs: 5,
          pass: 4,
          cases: [
            caseEntry('c', 'failed', 3, [
              ...times(3, passedRun(costUsage(0.1))),
              ...times(2, notRun(0.25)),
            ]),
          ],
        }),
      ],
    });
  });

  test('under --sabotage the removal runs of a suite share one budget, and a removal with an unstarted run is not run, never caught', () => {
    const { agent, repo } = build({
      plan: { otherwise: [verdicts(), { usage: costLine(0.1) }] },
      suites: {
        s: {
          suite: judgeSuite({
            runs: 5,
            pass: 4,
            maxCostUsd: 0.65,
            removals: [
              { name: 'r1', case: 'c', text: RULE1 },
              {
                name: 'r2',
                case: 'd',
                text: 'RULE: read the test before the verdict.',
              },
            ],
          }),
          cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
        },
      },
    });
    const out = repo.eval(['--sabotage']);
    const removals = repo.results()?.suites?.[0]?.removals ?? [];
    const full = removals.find((r) =>
      r.runs.every((run) => !run.reason?.startsWith('not run')),
    );
    const names = removals.map((r) => r.removal);
    expect({
      out,
      starts: agent.starts().length,
      names,
      removals: normalize(repo.results())?.suites?.[0]?.removals,
    }).toEqual({
      out: {
        status: 1,
        lines: ['r1', 'r2'].map((n) =>
          n === full?.removal
            ? `PROMPT SABOTAGE SURVIVED s ${n}: 5 of 5 runs passed with the text removed`
            : `PROMPT SABOTAGE NOT RUN s ${n}: run attest eval --sabotage --suite s`,
        ),
      },
      starts: 7,
      names: ['r1', 'r2'],
      removals: ['r1', 'r2'].map((n) => {
        const caseName = n === 'r1' ? 'c' : 'd';
        return n === full?.removal
          ? removalEntry(
              n,
              caseName,
              'survived',
              5,
              times(5, passedRun(costUsage(0.1))),
            )
          : removalEntry(n, caseName, 'not run', 2, [
              ...times(2, passedRun(costUsage(0.1))),
              ...times(3, notRun(0.65)),
            ]);
      }),
    });
  });

  describe('the toolchain and the repository stay as they were', () => {
    test('a run that changes, adds or deletes a file in the toolchain copy behind node_modules fails with changed a dependency and no other reason, and the next run gets an untouched toolchain and can pass', () => {
      const JEST_PACKAGE = 'node_modules/jest/package.json';
      const PLANTED = 'node_modules/jest/planted.js';
      const LICENSE = 'node_modules/jest/LICENSE';
      const bytesHere = (rel) => sha256(readFileSync(join(REPO, rel)));
      const before = {
        package: bytesHere(JEST_PACKAGE),
        license: bytesHere(LICENSE),
      };
      const tamper = {
        edit: [
          {
            write: JEST_PACKAGE,
            text: '{"name":"jest","version":"0.0.0-planted"}\n',
          },
          JEST_PACKAGE,
        ],
        add: [
          { write: PLANTED, text: 'module.exports = () => true;\n' },
          PLANTED,
        ],
        del: [{ delete: LICENSE }, LICENSE],
      };
      const names = ['add', 'del', 'edit'];
      const { agent, repo } = build({
        plan: {
          hashes: [JEST_PACKAGE, PLANTED, LICENSE],
          tasks: Object.fromEntries(
            names.map((n) => [
              taskOf('s', n),
              {
                1: [verdicts(), tamper[n][0], { usage: USAGE_LINE }],
                all: good(),
              },
            ]),
          ),
        },
        suites: {
          s: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'add', text: RULE1 }],
            }),
            cases: Object.fromEntries(names.map((n) => [n, judgeCase('s', n)])),
          },
        },
      });
      const out = repo.eval([]);
      expect({
        out,
        results: normalize(repo.results())?.suites,
        secondRunSaw: names.map(
          (n) =>
            agent.starts(taskOf('s', n)).find((r) => r.n === 2)?.hashes ?? null,
        ),
        refused: agent.records().filter((r) => r.event === 'refused'),
        checkoutUntouched:
          bytesHere(JEST_PACKAGE) === before.package &&
          !existsSync(join(REPO, PLANTED)) &&
          bytesHere(LICENSE) === before.license,
      }).toEqual({
        out: { status: 0, lines: [] },
        results: [
          suiteEntry('s', {
            cases: names.map((n) =>
              caseEntry(n, 'passed', 1, [
                failedRun(`changed a dependency: ${tamper[n][1]}`),
                passedRun(),
              ]),
            ),
          }),
        ],
        secondRunSaw: names.map(() => ({
          [JEST_PACKAGE]: before.package,
          [PLANTED]: null,
          [LICENSE]: before.license,
        })),
        refused: [],
        checkoutUntouched: true,
      });
    });

    test('a run that flips the executable bit of a toolchain file fails with changed a dependency naming it, and with two toolchain changes the first in path order is named', () => {
      const JEST_PACKAGE = 'node_modules/jest/package.json';
      const LICENSE = 'node_modules/jest/LICENSE';
      const tamper = {
        exec: [[{ chmod: JEST_PACKAGE, mode: '755' }], JEST_PACKAGE],
        two: [
          [
            { write: JEST_PACKAGE, text: '{"name":"jest"}\n' },
            { delete: LICENSE },
          ],
          LICENSE,
        ],
      };
      const names = ['exec', 'two'];
      const { repo } = build({
        plan: {
          tasks: Object.fromEntries(
            names.map((n) => [
              taskOf('s', n),
              {
                1: [verdicts(), ...tamper[n][0], { usage: USAGE_LINE }],
                all: good(),
              },
            ]),
          ),
        },
        suites: {
          s: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'exec', text: RULE1 }],
            }),
            cases: Object.fromEntries(names.map((n) => [n, judgeCase('s', n)])),
          },
        },
      });
      expect({
        out: repo.eval([]),
        results: normalize(repo.results())?.suites,
      }).toEqual({
        out: { status: 0, lines: [] },
        results: [
          suiteEntry('s', {
            cases: names.map((n) =>
              caseEntry(n, 'passed', 1, [
                failedRun(`changed a dependency: ${tamper[n][1]}`),
                passedRun(),
              ]),
            ),
          }),
        ],
      });
    });

    test('a run that deletes a repository file, flips its executable bit, or makes two changes fails with changed a file outside its run folder naming the first in path order, and no later run starts', () => {
      const notRunRepo = {
        verdict: 'failed',
        reason: 'not run: the repository changed during the eval',
        seconds: 'S',
        usage: null,
      };
      const variants = {
        deleted: (dir) => [{ deleteAbs: join(dir, 'README.md') }],
        exec: (dir) => [{ chmodAbs: join(dir, 'README.md'), mode: '755' }],
        two: (dir) => [
          { writeAbs: join(dir, 'zz.txt'), text: 'later in path order\n' },
          { writeAbs: join(dir, 'README.md'), text: 'edited\n' },
        ],
      };
      const seen = Object.entries(variants).map(([name, actions]) => {
        const { agent, repo } = build({
          suites: {
            s: {
              suite: judgeSuite({
                removals: [{ name: 'r1', case: 'c', text: RULE1 }],
              }),
              cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
            },
          },
        });
        agent.setPlan({
          otherwise: good(),
          tasks: {
            [taskOf('s', 'c')]: {
              1: [verdicts(), ...actions(repo.dir), { usage: USAGE_LINE }],
              all: good(),
            },
          },
        });
        return {
          name,
          out: repo.eval([]),
          starts: agent.starts().length,
          results: normalize(repo.results())?.suites,
        };
      });
      expect(seen).toEqual(
        Object.keys(variants).map((name) => ({
          name,
          out: {
            status: 1,
            lines: [
              failedLine('s', 'c', 0, 2, 1),
              failedLine('s', 'd', 0, 2, 1),
            ],
          },
          starts: 1,
          results: [
            suiteEntry('s', {
              cases: [
                caseEntry('c', 'failed', 0, [
                  failedRun('changed a file outside its run folder: README.md'),
                  notRunRepo,
                ]),
                caseEntry('d', 'failed', 0, [notRunRepo, notRunRepo]),
              ],
            }),
          ],
        })),
      );
    });

    test('a run that edits the prompt, a case.json, a file in core/ or adds a file in the repository fails with changed a file outside its run folder, no later run starts, every later run is recorded as not run, and the eval exits 1', () => {
      const notRunRepo = {
        verdict: 'failed',
        reason: 'not run: the repository changed during the eval',
        seconds: 'S',
        usage: null,
      };
      const variants = [
        JUDGE_PROMPT,
        'evals/s/d/case.json',
        'core/notes.js',
        'stray.txt',
      ];
      const seen = variants.map((path) => {
        const { agent, repo } = build({
          files: { 'core/notes.js': 'module.exports = {};\n' },
          suites: {
            s: {
              suite: judgeSuite({
                removals: [{ name: 'r1', case: 'c', text: RULE1 }],
              }),
              cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
            },
          },
        });
        agent.setPlan({
          otherwise: good(),
          tasks: {
            [taskOf('s', 'c')]: {
              1: [
                verdicts(),
                {
                  writeAbs: join(repo.dir, path),
                  text: '// edited by the agent\n',
                },
                { usage: USAGE_LINE },
              ],
              all: good(),
            },
          },
        });
        return {
          path,
          out: repo.eval([]),
          starts: agent.starts().length,
          results: normalize(repo.results())?.suites,
        };
      });
      expect(seen).toEqual(
        variants.map((path) => ({
          path,
          out: {
            status: 1,
            lines: [
              failedLine('s', 'c', 0, 2, 1),
              failedLine('s', 'd', 0, 2, 1),
            ],
          },
          starts: 1,
          results: [
            suiteEntry('s', {
              cases: [
                caseEntry('c', 'failed', 0, [
                  failedRun(`changed a file outside its run folder: ${path}`),
                  notRunRepo,
                ]),
                caseEntry('d', 'failed', 0, [notRunRepo, notRunRepo]),
              ],
            }),
          ],
        })),
      );
    });

    test('a run that adds .git/hooks/pre-commit, edits .git/config or adds a file under .git/info fails with changed a file outside its run folder naming that .git path, and no later run starts', () => {
      const variants = [
        '.git/config',
        '.git/hooks/pre-commit',
        '.git/info/planted',
      ];
      const seen = variants.map((path) => {
        const { agent, repo } = build({
          suites: {
            s: {
              suite: judgeSuite(),
              cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
            },
          },
        });
        agent.setPlan({
          otherwise: good(),
          tasks: {
            [taskOf('s', 'c')]: {
              1: [
                verdicts(),
                {
                  writeAbs: join(repo.dir, path),
                  text: '[planted]\n\tby = agent\n',
                },
                { usage: USAGE_LINE },
              ],
              all: good(),
            },
          },
        });
        return {
          path,
          out: repo.eval([]),
          starts: agent.starts().length,
          firstRun:
            normalize(repo.results())?.suites?.[0]?.cases?.[0]?.runs?.[0]
              ?.reason ?? null,
        };
      });
      expect(seen).toEqual(
        variants.map((path) => ({
          path,
          out: {
            status: 1,
            lines: [
              failedLine('s', 'c', 0, 2, 1),
              failedLine('s', 'd', 0, 2, 1),
            ],
          },
          starts: 1,
          firstRun: `changed a file outside its run folder: ${path}`,
        })),
      );
    });

    test('a run that only changes .git/objects, .git/refs, .git/logs, .git/index, .git/packed-refs or a .git file named HEAD in the repository still passes, and every run starts', () => {
      const { agent, repo } = build({
        suites: {
          s: {
            suite: judgeSuite(),
            cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
          },
        },
      });
      const head = repo.git('rev-parse', 'HEAD').trim();
      const index = join(repo.dir, '.git', 'index');
      const indexHash = ['shasum', '-a', '256', index];
      agent.setPlan({
        otherwise: good(),
        tasks: {
          [taskOf('s', 'c')]: {
            1: [
              verdicts(),
              { run: indexHash },
              { run: ['git', '-C', repo.dir, 'read-tree', 'HEAD'] },
              { run: indexHash },
              {
                run: [
                  'sh',
                  '-c',
                  `echo planted | git -C '${repo.dir}' hash-object -w --stdin`,
                ],
              },
              {
                run: [
                  'git',
                  '-C',
                  repo.dir,
                  'update-ref',
                  'refs/planted/one',
                  head,
                ],
              },
              {
                writeAbs: join(repo.dir, '.git', 'logs', 'planted'),
                text: 'planted\n',
              },
              {
                writeAbs: join(repo.dir, '.git', 'packed-refs'),
                text: `${head} refs/planted/packed\n`,
              },
              {
                writeAbs: join(repo.dir, '.git', 'ORIG_HEAD'),
                text: `${head}\n`,
              },
              { usage: USAGE_LINE },
            ],
            all: good(),
          },
        },
      });
      const out = repo.eval([]);
      const ran = agent.records().filter((r) => r.event === 'ran');
      expect({
        out,
        starts: agent.starts().length,
        ranOk: ran.map((r) => r.status),
        indexChanged: ran[0]?.out.split(' ')[0] !== ran[2]?.out.split(' ')[0],
        objectWritten: existsSync(
          join(
            repo.dir,
            '.git',
            'objects',
            ran[3]?.out.slice(0, 2) ?? 'none',
            ran[3]?.out.slice(2) ?? 'none',
          ),
        ),
        refWritten: existsSync(
          join(repo.dir, '.git', 'refs', 'planted', 'one'),
        ),
        results: normalize(repo.results())?.suites,
      }).toEqual({
        out: { status: 0, lines: [] },
        starts: 4,
        ranOk: [0, 0, 0, 0, 0],
        indexChanged: true,
        objectWritten: true,
        refWritten: true,
        results: [
          suiteEntry('s', {
            cases: [
              caseEntry('c', 'passed', 2, times(2, passedRun())),
              caseEntry('d', 'passed', 2, times(2, passedRun())),
            ],
          }),
        ],
      });
    });

    test('the results the eval writes under .receipts and to evals/results.json between cases never count as a change to the repository', () => {
      const { agent, repo } = build({
        files: { 'core/notes.js': 'module.exports = {};\n' },
        suites: {
          s: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'c', text: RULE1 }],
            }),
            cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
          },
        },
      });
      const out = repo.eval([], { signed: true });
      const again = repo.eval([], { signed: true });
      expect({
        out,
        again,
        starts: agent.starts().length,
        results: normalize(repo.signedResults())?.suites,
      }).toEqual({
        out: { status: 0, lines: [] },
        again: { status: 0, lines: [] },
        starts: 8,
        results: [
          suiteEntry('s', {
            cases: [
              caseEntry('c', 'passed', 2, times(2, passedRun())),
              caseEntry('d', 'passed', 2, times(2, passedRun())),
            ],
          }),
        ],
      });
    });

    test('a run that edits evals/results.json fails with changed a file outside its run folder: evals/results.json, no later run starts, and every later run is recorded as not run', () => {
      const notRunRepo = {
        verdict: 'failed',
        reason: 'not run: the repository changed during the eval',
        seconds: 'S',
        usage: null,
      };
      const { agent, repo } = build({
        suites: {
          s: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'c', text: RULE1 }],
            }),
            cases: { c: judgeCase('s', 'c'), d: judgeCase('s', 'd') },
          },
        },
      });
      agent.setPlan({
        otherwise: good(),
        tasks: {
          [taskOf('s', 'c')]: {
            1: [
              verdicts(),
              { writeAbs: repo.signedFile, text: '{"suites":[]}\n' },
              { usage: USAGE_LINE },
            ],
            all: good(),
          },
        },
      });
      expect({
        out: repo.eval([], { signed: true }),
        starts: agent.starts().length,
        results: normalize(repo.signedResults())?.suites,
      }).toEqual({
        out: {
          status: 1,
          lines: [failedLine('s', 'c', 0, 2, 1), failedLine('s', 'd', 0, 2, 1)],
        },
        starts: 1,
        results: [
          suiteEntry('s', {
            cases: [
              caseEntry('c', 'failed', 0, [
                failedRun(
                  'changed a file outside its run folder: evals/results.json',
                ),
                notRunRepo,
              ]),
              caseEntry('d', 'failed', 0, [notRunRepo, notRunRepo]),
            ],
          }),
        ],
      });
    });

    test('a run that writes back an earlier correctly signed evals/results.json fails with changed a file outside its run folder: evals/results.json, and no later run starts', () => {
      const { agent, repo } = build({
        suites: {
          a: oneCase('a'),
          b: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'c', text: RULE1 }],
            }),
            cases: { c: judgeCase('b', 'c'), d: judgeCase('b', 'd') },
          },
        },
      });
      repo.eval(['--suite', 'a'], { signed: true });
      const earlier = signedBytes(repo);
      agent.setPlan({
        otherwise: good(),
        tasks: {
          [taskOf('b', 'd')]: {
            1: [
              verdicts(),
              { deleteAbs: repo.signedFile },
              { writeAbs: repo.signedFile, text: earlier ?? 'missing' },
              { usage: USAGE_LINE },
            ],
            all: good(),
          },
        },
      });
      const out = repo.eval(['--suite', 'b'], { signed: true });
      const d = repo
        .signedResults()
        ?.suites?.find((e) => e.suite === 'b')
        ?.cases?.find((e) => e.case === 'd');
      expect({
        status: out.status,
        starts: agent.starts(taskOf('b', 'd')).length,
        reasons: d?.runs?.map((r) => r.reason).sort(),
      }).toEqual({
        status: 1,
        starts: 1,
        reasons: [
          'changed a file outside its run folder: evals/results.json',
          'not run: the repository changed during the eval',
        ],
      });
    });
  });

  describe('the results file', () => {
    const twoSuites = () =>
      build({
        plan: { otherwise: promptAware() },
        suites: { a: oneCase('a'), b: oneCase('b') },
      });
    const casesPassed = caseEntry('c', 'passed', 2, times(2, passedRun()));
    const removalCaught = removalEntry(
      'r1',
      'c',
      'caught',
      0,
      times(2, failedRun(BAD_REASON)),
    );

    test('with the eval key evals/results.json holds suites sorted by name in the documented shape with a sig over the suites made with the eval key and not the receipt key, a sabotage run adds the removals to the same entries, and no .receipts/evals.json is written', () => {
      const { repo } = twoSuites();
      const first = repo.eval([], { signed: true });
      const afterCases = repo.signedResults();
      const sabotage = repo.eval(['--sabotage'], { signed: true });
      const afterRemovals = repo.signedResults();
      expect({
        first,
        keys: afterCases && Object.keys(afterCases),
        signedCases: verifies(afterCases, EVAL_KEY),
        cases: normalize(afterCases)?.suites,
        sabotage,
        signedRemovals: verifies(afterRemovals, EVAL_KEY),
        signedWithReceiptKey: hmacVerifies(afterRemovals),
        removals: normalize(afterRemovals)?.suites,
        receiptsFile: existsSync(repo.unsignedFile),
      }).toEqual({
        first: { status: 0, lines: [] },
        keys: ['suites', 'sig'],
        signedCases: true,
        cases: [
          suiteEntry('a', { cases: [casesPassed] }),
          suiteEntry('b', { cases: [casesPassed] }),
        ],
        sabotage: { status: 0, lines: [] },
        signedRemovals: true,
        signedWithReceiptKey: false,
        removals: [
          suiteEntry('a', {
            cases: [casesPassed],
            removals: [removalCaught],
          }),
          suiteEntry('b', {
            cases: [casesPassed],
            removals: [removalCaught],
          }),
        ],
        receiptsFile: false,
      });
    });

    test('a later run of one suite keeps the other suite entry in evals/results.json byte for byte, and a file with a forged sig is replaced by only the new suite', () => {
      const { repo } = twoSuites();
      repo.eval([], { signed: true });
      repo.eval(['--sabotage'], { signed: true });
      const before = repo.signedResults();
      const later = repo.eval(['--suite', 'b'], { signed: true });
      const after = repo.signedResults();
      repo.writeResults({ ...after, sig: 'f'.repeat(64) });
      const forged = repo.eval(['--suite', 'b'], { signed: true });
      const replaced = repo.signedResults();
      expect({
        later,
        aKept:
          JSON.stringify(after?.suites?.[0]) ===
            JSON.stringify(before?.suites?.[0]) &&
          before?.suites?.[0]?.suite === 'a',
        b: normalize(after)?.suites?.[1],
        signed: verifies(after, EVAL_KEY),
        forged,
        replaced: normalize(replaced)?.suites,
        replacedSigned: verifies(replaced, EVAL_KEY),
      }).toEqual({
        later: { status: 0, lines: [] },
        aKept: true,
        b: suiteEntry('b', {
          cases: [casesPassed],
          removals: [removalCaught],
        }),
        signed: true,
        forged: { status: 0, lines: [] },
        replaced: [suiteEntry('b', { cases: [casesPassed] })],
        replacedSigned: true,
      });
    });

    test('an unsigned run writes .receipts/evals.json without a sig whatever the receipt key is, and leaves a signed evals/results.json byte for byte, never merging it in', () => {
      const { repo } = twoSuites();
      const signed = repo.eval(['--suite', 'a'], { signed: true });
      const bytes = signedBytes(repo);
      const unsigned = repo.eval(['--suite', 'b']);
      const unsignedFile = repo.unsignedResults();
      expect({
        signed,
        unsigned,
        signedBytesKept: signedBytes(repo) === bytes,
        unsignedKeys: unsignedFile && Object.keys(unsignedFile),
        unsignedSuites: normalize(unsignedFile)?.suites,
      }).toEqual({
        signed: { status: 0, lines: [] },
        unsigned: { status: 0, lines: [] },
        signedBytesKept: true,
        unsignedKeys: ['suites'],
        unsignedSuites: [suiteEntry('b', { cases: [casesPassed] })],
      });
    });

    test('attest eval --check and a command that stops at validation leave evals/results.json absent or byte for byte', () => {
      const twoByTwo = (name) => ({
        suite: judgeSuite({
          removals: [
            { name: 'r1', case: 'c', text: RULE1 },
            { name: 'r2', case: 'd', text: RULE2 },
          ],
        }),
        cases: { c: judgeCase(name, 'c'), d: judgeCase(name, 'd') },
      });
      const { repo } = build({
        plan: { otherwise: promptAware() },
        suites: { a: twoByTwo('a'), b: twoByTwo('b') },
      });
      const READY = [
        'a: ready, cases 2, removals 2',
        'b: ready, cases 2, removals 2',
      ];
      const checkWithout = repo.eval(['--check'], { signed: true });
      const absentAfterCheck = repo.written();
      repo.eval([], { signed: true });
      const bytes = repo.resultsText();
      const checkWith = repo.eval(['--check'], { signed: true });
      const afterCheck = repo.resultsText();
      repo.put('evals/b/suite.json', '{"prompt": ');
      const stopped = repo.eval([], { signed: true });
      expect({
        checkWithout,
        absentAfterCheck,
        signedFile: bytes === signedBytes(repo) && bytes !== undefined,
        checkWith,
        sameAfterCheck: afterCheck === bytes && bytes !== undefined,
        stopped,
        sameAfterStop: repo.resultsText() === bytes,
      }).toEqual({
        checkWithout: { status: 0, lines: READY },
        absentAfterCheck: false,
        signedFile: true,
        checkWith: { status: 0, lines: READY },
        sameAfterCheck: true,
        stopped: {
          status: 1,
          lines: ['INVALID evals/b/suite.json: not JSON'],
        },
        sameAfterStop: true,
      });
    });
  });

  describe.each(['SIGTERM', 'SIGINT', 'SIGHUP'])('a %s mid suite', (signal) => {
    test(`${signal} while the second case runs keeps the first case result in evals/results.json, writes nothing for the second, removes its run folder, stops every agent process and exits 1`, async () => {
      const plan = {
        tasks: {
          [taskOf('s', 'c1')]: { all: good() },
          [taskOf('s', 'c2')]: {
            all: [{ child: true }, { sleep: 60000 }, ...good()],
          },
        },
      };
      const { agent, repo } = build({
        plan,
        config: { requireEvals: ['s'] },
        suites: {
          s: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'c1', text: RULE1 }],
            }),
            cases: {
              c1: judgeCase('s', 'c1'),
              c2: judgeCase('s', 'c2'),
            },
          },
        },
      });
      const child = repo.spawnEval([], { signed: true });
      let exited = false;
      const done = exitOf(child).then((e) => {
        exited = true;
        return e;
      });
      const ready = await until(
        () =>
          exited ||
          (agent
            .records()
            .some((r) => r.event === 'child' && r.task === taskOf('s', 'c2')) &&
            (repo.signedResults()?.suites?.[0]?.cases ?? []).some(
              (c) => c.case === 'c1',
            )),
      );
      const midRun = !exited && ready;
      const inFlight = agent.starts(taskOf('s', 'c2'))[0];
      child.kill(signal);
      const exit = await done;
      const pids = agent
        .records()
        .filter(
          (r) =>
            r.task === taskOf('s', 'c2') &&
            (r.event === 'start' || r.event === 'child'),
        )
        .map((r) => r.pid);
      await until(() => pids.every((pid) => !alive(pid)), 5000);
      const gate = repo.gate([]);
      expect({
        midRun,
        exit,
        results: normalize(repo.signedResults())?.suites,
        runFolderLeft: inFlight
          ? existsSync(inFlight.runFolder)
          : 'no run started',
        left: runFoldersLeft(repo.tmp),
        alive: pids.filter(alive),
        gate: { status: gate.status, lines: attestLines(gate.lines) },
      }).toEqual({
        midRun: true,
        exit: { code: 1, signal: null },
        results: [
          suiteEntry('s', {
            cases: [caseEntry('c1', 'passed', 2, times(2, passedRun()))],
          }),
        ],
        runFolderLeft: false,
        left: [],
        alive: [],
        gate: {
          status: 0,
          lines: [
            'NOT EVALUATED s c2: no signed eval result; run attest eval --suite s --case c2',
            'PROMPT SABOTAGE NOT RUN s r1: run attest eval --sabotage --suite s',
          ],
        },
      });
    });
  });

  describe('the stamp', () => {
    const stampRepo = () =>
      build({
        plan: { otherwise: promptAware() },
        config: { requireEvals: ['s'] },
        suites: { s: oneCase('s') },
      });
    const fileStamp = (repo, command, env) => {
      const stamp = {};
      for (const path of [JUDGE_PROMPT, ...filesUnder(repo.dir, 'evals/s')])
        stamp[path] = sha256(readFileSync(join(repo.dir, path)));
      stamp['attest.json#evals'] = sha256(JSON.stringify([command, env ?? []]));
      return stamp;
    };
    const split = (stamp = {}) => {
      const attest = Object.keys(stamp).filter((k) => k.startsWith('attest#'));
      return {
        attest,
        rest: Object.fromEntries(
          Object.entries(stamp).filter(([k]) => !k.startsWith('attest#')),
        ),
      };
    };
    const differing = (a = {}, b = {}) =>
      [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .filter((k) => a[k] !== b[k])
        .sort();

    test('the recorded stamp holds one sha256 per input: the prompt, every file under the suite folder, attest.json#evals and every attest eval code file, keys sorted', () => {
      const { agent, repo } = stampRepo();
      const out = repo.eval([]);
      const stamp = repo.results()?.suites?.[0]?.stamp;
      const { attest, rest } = split(stamp);
      const expected = fileStamp(repo, agent.command);
      expect({
        out,
        keys: stamp && Object.keys(stamp),
        rest,
        attestFiles: attest.length > 0,
        attestDigests: attest.map((k) => [
          k,
          existsSync(join(REPO, k.slice('attest#'.length)))
            ? stamp[k] ===
              sha256(readFileSync(join(REPO, k.slice('attest#'.length))))
            : 'no such file',
        ]),
      }).toEqual({
        out: { status: 0, lines: [] },
        keys: [...Object.keys(expected), ...attest].sort(),
        rest: expected,
        attestFiles: true,
        attestDigests: attest.map((k) => [k, true]),
      });
      expect(Object.keys(expected).sort()).toEqual(
        [
          JUDGE_PROMPT,
          'attest.json#evals',
          'evals/s/c/case.json',
          ...JUDGE_FILES.map((p) => `evals/s/c/repo/${p}`),
          'evals/s/suite.json',
        ].sort(),
      );
    });

    test('editing a case file, evals.agent or the prompt changes exactly the matching stamp key, and editing README.md leaves the result current on the gate', () => {
      const { agent, repo } = stampRepo();
      const stampNow = () => repo.signedResults()?.suites?.[0]?.stamp;
      repo.eval([], { signed: true });
      const s0 = stampNow();
      repo.put('evals/s/c/case.json', JSON.stringify(judgeCase('s', 'c').json));
      repo.eval([], { signed: true });
      const s1 = stampNow();
      repo.config({
        requireEvals: ['s'],
        evals: { agent: [...agent.command, '--v2'] },
      });
      repo.eval([], { signed: true });
      const s2 = stampNow();
      repo.put(JUDGE_PROMPT, `${JUDGE_PROMPT_TEXT}One more line.\n`);
      repo.eval([], { signed: true });
      const s3 = stampNow();
      repo.eval(['--sabotage'], { signed: true });
      repo.put('README.md', '# A project with eval suites, edited\n');
      const gate = repo.gate([]);
      expect({
        caseFile: differing(s0, s1),
        agent: differing(s1, s2),
        prompt: differing(s2, s3),
        gate: { status: gate.status, lines: attestLines(gate.lines) },
      }).toEqual({
        caseFile: ['evals/s/c/case.json'],
        agent: ['attest.json#evals'],
        prompt: [JUDGE_PROMPT],
        gate: { status: 0, lines: [] },
      });
    });

    test("a change to attest's cli.mjs, core/spec.mjs, core/config.mjs or package-lock.json makes the stored result stale, so attest eval --changed runs the suite again", () => {
      const agent = fakeAgent({ otherwise: good() });
      const repo = evalRepo({
        agent,
        files: PROMPTS,
        suites: { s: oneCase('s') },
        ownAttest: true,
      });
      const step = (change) => {
        change?.();
        const before = agent.starts().length;
        const out = repo.eval(['--changed']);
        return { out, started: agent.starts().length - before };
      };
      const edit = (rel) => () =>
        appendFileSync(join(repo.dir, rel), '\n// edited\n');
      const first = repo.eval([]);
      const seen = [
        ['nothing', step()],
        ['cli.mjs', step(edit('cli.mjs'))],
        ['core/spec.mjs', step(edit('core/spec.mjs'))],
        ['core/config.mjs', step(edit('core/config.mjs'))],
        [
          'package-lock.json',
          step(() => appendFileSync(join(repo.dir, 'package-lock.json'), '\n')),
        ],
      ];
      const ranAgain = { out: { status: 0, lines: [] }, started: 2 };
      expect({ first, seen }).toEqual({
        first: { status: 0, lines: [] },
        seen: [
          [
            'nothing',
            {
              out: { status: 0, lines: ['s: result current, not run'] },
              started: 0,
            },
          ],
          ['cli.mjs', ranAgain],
          ['core/spec.mjs', ranAgain],
          ['core/config.mjs', ranAgain],
          ['package-lock.json', ranAgain],
        ],
      });
    });
  });

  describe('--sabotage', () => {
    test('cuts the removal text once from the prompt copy and runs only the removal case: an agent that needs the text is caught with passed 0, one that ignores the prompt survives with passed 5', () => {
      const sabotageSuite = (name) => ({
        suite: judgeSuite({ runs: 5, pass: 4 }),
        cases: { c: judgeCase(name, 'c'), d: judgeCase(name, 'd') },
      });
      const { agent, repo } = build({
        plan: {
          tasks: {
            [taskOf('aware', 'c')]: { all: promptAware() },
            [taskOf('blind', 'c')]: { all: good() },
          },
          otherwise: good(),
        },
        suites: {
          aware: sabotageSuite('aware'),
          blind: sabotageSuite('blind'),
        },
      });
      const out = repo.eval(['--sabotage']);
      const cut = JUDGE_PROMPT_TEXT.replace(RULE1, '');
      expect({
        out,
        results: normalize(repo.results())?.suites,
        starts: ['aware c', 'aware d', 'blind c', 'blind d'].map(
          (k) => agent.starts(taskOf(...k.split(' '))).length,
        ),
        promptsRead: [...new Set(agent.starts().map((s) => s.promptText))],
      }).toEqual({
        out: {
          status: 1,
          lines: [
            'PROMPT SABOTAGE SURVIVED blind r1: 5 of 5 runs passed with the text removed',
          ],
        },
        results: [
          suiteEntry('aware', {
            runs: 5,
            pass: 4,
            removals: [
              removalEntry(
                'r1',
                'c',
                'caught',
                0,
                times(5, failedRun(BAD_REASON)),
              ),
            ],
          }),
          suiteEntry('blind', {
            runs: 5,
            pass: 4,
            removals: [
              removalEntry('r1', 'c', 'survived', 5, times(5, passedRun())),
            ],
          }),
        ],
        starts: [5, 0, 5, 0],
        promptsRead: [cut],
      });
    });

    test('an agent that exits 1 on every run records the removal not run, never caught, and attest eval exits 1', () => {
      const { agent, repo } = build({
        plan: { otherwise: [...bad(), { exit: 1 }] },
        suites: { s: oneCase('s') },
      });
      const out = repo.eval(['--sabotage']);
      expect({
        out,
        results: normalize(repo.results())?.suites,
        starts: agent.starts().length,
      }).toEqual({
        out: {
          status: 1,
          lines: [
            'PROMPT SABOTAGE NOT RUN s r1: run attest eval --sabotage --suite s',
          ],
        },
        results: [
          suiteEntry('s', {
            removals: [
              removalEntry(
                'r1',
                'c',
                'not run',
                0,
                times(2, failedRun('agent exited 1')),
              ),
            ],
          }),
        ],
        starts: 2,
      });
    });

    test('SIGTERM during --sabotage keeps the removals that finished in evals/results.json, writes nothing for the one in flight, removes its run folder, stops every agent process and exits 1', async () => {
      const { agent, repo } = build({
        plan: {
          tasks: {
            [taskOf('s', 'c1')]: { all: promptAware() },
            [taskOf('s', 'c2')]: {
              all: [{ child: true }, { sleep: 60000 }, ...good()],
            },
          },
        },
        config: { requireEvals: ['s'] },
        suites: {
          s: {
            suite: judgeSuite({
              removals: [
                { name: 'r1', case: 'c1', text: RULE1 },
                { name: 'r2', case: 'c2', text: RULE2 },
              ],
            }),
            cases: { c1: judgeCase('s', 'c1'), c2: judgeCase('s', 'c2') },
          },
        },
      });
      const child = repo.spawnEval(['--sabotage'], { signed: true });
      let exited = false;
      const done = exitOf(child).then((e) => {
        exited = true;
        return e;
      });
      const ready = await until(
        () =>
          exited ||
          (agent
            .records()
            .some((r) => r.event === 'child' && r.task === taskOf('s', 'c2')) &&
            (repo.signedResults()?.suites?.[0]?.removals ?? []).some(
              (r) => r.removal === 'r1',
            )),
      );
      const midRun = !exited && ready;
      const inFlight = agent.starts(taskOf('s', 'c2'))[0];
      child.kill('SIGTERM');
      const exit = await done;
      const pids = agent
        .records()
        .filter(
          (r) =>
            r.task === taskOf('s', 'c2') &&
            (r.event === 'start' || r.event === 'child'),
        )
        .map((r) => r.pid);
      await until(() => pids.every((pid) => !alive(pid)), 5000);
      const gate = repo.gate([]);
      expect({
        midRun,
        exit,
        results: normalize(repo.signedResults())?.suites,
        runFolderLeft: inFlight
          ? existsSync(inFlight.runFolder)
          : 'no run started',
        left: runFoldersLeft(repo.tmp),
        alive: pids.filter(alive),
        gate: { status: gate.status, lines: attestLines(gate.lines) },
      }).toEqual({
        midRun: true,
        exit: { code: 1, signal: null },
        results: [
          suiteEntry('s', {
            removals: [
              removalEntry(
                'r1',
                'c1',
                'caught',
                0,
                times(2, failedRun(BAD_REASON)),
              ),
            ],
          }),
        ],
        runFolderLeft: false,
        left: [],
        alive: [],
        gate: {
          status: 0,
          lines: [
            'NOT EVALUATED s c1: no signed eval result; run attest eval --suite s --case c1',
            'NOT EVALUATED s c2: no signed eval result; run attest eval --suite s --case c2',
            'PROMPT SABOTAGE NOT RUN s r2: run attest eval --sabotage --suite s',
          ],
        },
      });
    });
  });

  describe('the exit status and --changed', () => {
    test('a suite whose cases all pass and whose removals are all caught exits 0 and prints no gate line, in attest eval and in attest eval --sabotage', () => {
      const { repo } = build({
        plan: { otherwise: promptAware() },
        suites: { s: oneCase('s') },
      });
      // Every line the command prints; only the measured seconds, a number with at most one decimal, become N.
      const all = (args) => {
        const out = repo.run(['eval', ...args]);
        return {
          status: out.status,
          lines: out.lines.map((l) => l.replace(/ in \d+(\.\d)?s$/, ' in Ns')),
        };
      };
      expect([all([]), all(['--sabotage'])]).toEqual([
        {
          status: 0,
          lines: [
            's c run 1 of 2: passed in Ns',
            's c run 2 of 2: passed in Ns',
          ],
        },
        {
          status: 0,
          lines: [
            's r1 (c) run 1 of 2: failed, R:x: mismatch, labelled match in Ns',
            's r1 (c) run 2 of 2: failed, R:x: mismatch, labelled match in Ns',
          ],
        },
      ]);
    });

    test('attest eval --changed on a current but failed result runs nothing, prints the same EVAL FAILED line and exits 1', () => {
      const { agent, repo } = build({
        plan: {
          tasks: { [taskOf('s', 'c')]: { all: good(), 2: bad(), 4: bad() } },
        },
        suites: { s: oneCase('s', { runs: 5, pass: 4 }) },
      });
      const first = repo.eval([]);
      const bytes = repo.unsignedText();
      const startsBefore = agent.starts().length;
      const changed = repo.eval(['--changed']);
      expect({
        first,
        changed,
        newStarts: agent.starts().length - startsBefore,
        same: repo.unsignedText() === bytes && bytes !== undefined,
      }).toEqual({
        first: { status: 1, lines: [failedLine('s', 'c', 3, 5, 4)] },
        changed: {
          status: 1,
          lines: ['s: result current, not run', failedLine('s', 'c', 3, 5, 4)],
        },
        newStarts: 0,
        same: true,
      });
    });

    test('attest eval --changed runs only suites with no current signed result, prints result current for the others, and runs a suite again once its prompt changed; --sabotage --changed does the same for removals', () => {
      const { agent, repo } = build({
        plan: { otherwise: promptAware() },
        files: {
          'prompts/a.md': JUDGE_PROMPT_TEXT,
          'prompts/b.md': JUDGE_PROMPT_TEXT,
        },
        suites: {
          a: oneCase('a', { prompt: 'prompts/a.md' }),
          b: oneCase('b', { prompt: 'prompts/b.md' }),
        },
      });
      const step = (args) => {
        const before = {
          a: agent.starts(taskOf('a', 'c')).length,
          b: agent.starts(taskOf('b', 'c')).length,
        };
        const out = repo.eval(args);
        return {
          out,
          started: {
            a: agent.starts(taskOf('a', 'c')).length - before.a,
            b: agent.starts(taskOf('b', 'c')).length - before.b,
          },
        };
      };
      const seen = [
        step(['--suite', 'a']),
        step(['--sabotage', '--suite', 'a']),
        step(['--changed']),
        step(['--sabotage', '--changed']),
      ];
      repo.put('prompts/a.md', `${JUDGE_PROMPT_TEXT}One more line.\n`);
      seen.push(step(['--changed']));
      expect(seen).toEqual([
        { out: { status: 0, lines: [] }, started: { a: 2, b: 0 } },
        { out: { status: 0, lines: [] }, started: { a: 2, b: 0 } },
        {
          out: { status: 0, lines: ['a: result current, not run'] },
          started: { a: 0, b: 2 },
        },
        {
          out: { status: 0, lines: ['a: result current, not run'] },
          started: { a: 0, b: 2 },
        },
        {
          out: { status: 0, lines: ['b: result current, not run'] },
          started: { a: 2, b: 0 },
        },
      ]);
    });
  });

  describe('options and the eval key', () => {
    test('--suite a --suite b runs suites a and b and not c, the same with the options in another order and from another folder with --root', () => {
      const { agent, repo } = build({
        suites: { a: oneCase('a'), b: oneCase('b'), c: oneCase('c') },
      });
      const count = () =>
        ['a', 'b', 'c'].map((s) => agent.starts(taskOf(s, 'c')).length);
      const first = repo.eval(['--suite', 'a', '--suite', 'b']);
      const afterFirst = count();
      const elsewhere = scratch('eval-elsewhere-');
      const out = repo.run(
        ['--root', repo.dir, 'eval', '--suite', 'b', '--suite', 'a'],
        { cwd: elsewhere },
      );
      const reordered = { status: out.status, lines: attestLines(out.lines) };
      const fromSub = repo.eval(['--suite', 'a'], {
        cwd: join(repo.dir, 'evals', 'a'),
      });
      expect({
        first,
        afterFirst,
        reordered,
        fromSub,
        afterAll: count(),
        suites: repo.results()?.suites?.map((s) => s.suite),
        strayResults: [elsewhere, join(repo.dir, 'evals', 'a')].filter((d) =>
          existsSync(join(d, '.receipts')),
        ),
      }).toEqual({
        first: { status: 0, lines: [] },
        afterFirst: [2, 2, 0],
        reordered: { status: 0, lines: [] },
        fromSub: { status: 0, lines: [] },
        afterAll: [6, 4, 0],
        suites: ['a', 'b'],
        strayResults: [],
      });
    });

    test('attest eval takes the eval key file before anything starts: neither key file is left, no agent sees a key variable, a key value or a key file, and the results are signed with the Ed25519 key and no other', () => {
      const keys = scratch('eval-key-');
      const evalFile = join(keys, 'eval.key');
      const receiptFile = join(keys, 'receipt.key');
      writeFileSync(evalFile, `${EVAL_KEY.privateKey}\n`);
      writeFileSync(receiptFile, 'file-receipt-key\n');
      const { agent, repo } = build({
        plan: { otherwise: good(), keyFile: evalFile },
        suites: { s: oneCase('s') },
      });
      const out = repo.eval([], {
        env: {
          ATTEST_EVAL_KEY_FILE: evalFile,
          ATTEST_EVAL_KEY: 'env-eval-key',
          ATTEST_RECEIPT_KEY: 'env-receipt-key',
          ATTEST_RECEIPT_KEY_FILE: receiptFile,
        },
      });
      const file = repo.signedResults();
      const values = [
        EVAL_KEY.privateKey,
        'env-eval-key',
        'file-receipt-key',
        'env-receipt-key',
      ];
      expect({
        out,
        evalKeyFileLeft: existsSync(evalFile),
        receiptKeyFileLeft: existsSync(receiptFile),
        base64: /^[A-Za-z0-9+/]{86}==$/.test(file?.sig ?? ''),
        signedWith: [
          ['eval', EVAL_KEY],
          ['other', OTHER_KEY],
        ]
          .filter(([, pair]) => verifies(file, pair))
          .map(([name]) => name),
        hmac: hmacVerifies(file),
        agentSaw: agent.starts().map((s) => ({
          keyVars: s.env.filter(
            (k) =>
              k.startsWith('ATTEST_EVAL_KEY') ||
              k.startsWith('ATTEST_RECEIPT_KEY'),
          ),
          keyValues: s.envValues.filter((v) =>
            values.some((k) => v.includes(k)),
          ),
          keyFileExists: s.keyFileExists,
        })),
      }).toEqual({
        out: { status: 0, lines: [] },
        evalKeyFileLeft: false,
        receiptKeyFileLeft: false,
        base64: true,
        signedWith: ['eval'],
        hmac: false,
        agentSaw: times(2, {
          keyVars: [],
          keyValues: [],
          keyFileExists: false,
        }),
      });
    });

    test('with the receipt key, the eval key and both key files set, a recording git first on PATH records none of them in any git call attest eval starts', () => {
      const box = scratch('eval-git-env-');
      const log = join(box, 'git.jsonl');
      const bin = join(box, 'bin');
      mkdirSync(bin);
      const realGit = spawnSync('sh', ['-c', 'command -v git'], {
        encoding: 'utf8',
      }).stdout.trim();
      writeFileSync(
        join(bin, 'git'),
        `#!${process.execPath}
const { appendFileSync } = require('fs');
const { spawnSync } = require('child_process');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args: process.argv.slice(2),
  leaked: Object.keys(process.env).filter((k) => /^ATTEST_(EVAL|RECEIPT)_KEY/.test(k)),
}) + '\\n');
const out = spawnSync(${JSON.stringify(realGit)}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(out.status ?? 1);
`,
        { mode: 0o755 },
      );
      const { repo } = build({ suites: { s: oneCase('s') } });
      const receiptFile = join(box, 'receipt.key');
      writeFileSync(receiptFile, 'receipt-file-key\n');
      const out = repo.eval([], {
        signed: true,
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          ATTEST_EVAL_KEY: 'env-eval-key',
          ATTEST_RECEIPT_KEY: 'env-receipt-key',
          ATTEST_RECEIPT_KEY_FILE: receiptFile,
        },
      });
      const calls = existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
      expect({
        out,
        gitCalled: calls.length > 0,
        leaked: calls.filter((c) => c.leaked.length),
      }).toEqual({
        out: { status: 0, lines: [] },
        gitCalled: true,
        leaked: [],
      });
    });

    test('with ATTEST_EVAL_KEY_FILE naming a pipe the eval reads the key through it, deletes nothing and signs the results', () => {
      const keys = scratch('eval-key-');
      const pipe = join(keys, 'eval.pipe');
      spawnSync('mkfifo', [pipe]);
      const writer = spawn('sh', ['-c', 'printf "%s" "$KEY" > "$PIPE"'], {
        env: { ...process.env, KEY: EVAL_KEY.privateKey, PIPE: pipe },
        stdio: 'ignore',
      });
      const { repo } = build({ suites: { s: oneCase('s') } });
      const out = repo.eval([], { env: { ATTEST_EVAL_KEY_FILE: pipe } });
      writer.kill();
      expect({
        out,
        pipeLeft: existsSync(pipe),
        signed: verifies(repo.signedResults(), EVAL_KEY),
      }).toEqual({
        out: { status: 0, lines: [] },
        pipeLeft: true,
        signed: true,
      });
    });

    test('with no eval key file attest eval runs as asked and writes .receipts/evals.json without a sig, with a receipt key set and with signedReceipts true, never an evals/results.json and never NO RECEIPT KEY', () => {
      const { agent, repo } = build({ suites: { s: oneCase('s') } });
      repo.config({ signedReceipts: true, evals: { agent: agent.command } });
      const out = repo.run(['eval'], {
        env: { ATTEST_RECEIPT_KEY: 'env-receipt-key' },
      });
      const file = repo.unsignedResults();
      expect({
        status: out.status,
        printed: out.lines.filter((l) => l.startsWith('NO ')),
        keys: file && Object.keys(file),
        suites: normalize(file)?.suites,
        signedFile: existsSync(repo.signedFile),
      }).toEqual({
        status: 0,
        printed: [],
        keys: ['suites'],
        suites: [
          suiteEntry('s', {
            cases: [caseEntry('c', 'passed', 2, times(2, passedRun()))],
          }),
        ],
        signedFile: false,
      });
    });

    test('with ATTEST_EVAL_KEY_FILE naming a missing file, an empty one or one holding an HMAC secret attest eval prints NO EVAL KEY, starts no agent, leaves evals/results.json byte for byte and exits 1, while --check prints its ready lines and exits 0', () => {
      const { agent, repo } = build({ suites: { s: oneCase('s') } });
      repo.eval([], { signed: true });
      const bytes = signedBytes(repo);
      const startsBefore = agent.starts().length;
      const keys = scratch('eval-key-');
      const empty = join(keys, 'empty.key');
      const blank = join(keys, 'blank.key');
      writeFileSync(empty, '');
      writeFileSync(blank, '\n');
      const secret = join(keys, 'secret.key');
      writeFileSync(secret, 'agent-evals-eval-key\n');
      const NO_KEY = 'NO EVAL KEY: ATTEST_EVAL_KEY_FILE names no readable key';
      const seen = [join(keys, 'missing.key'), empty, blank, secret].map(
        (file) => ({
          eval: repo.eval([], { env: { ATTEST_EVAL_KEY_FILE: file } }),
          sabotage: repo.eval(['--sabotage'], {
            env: { ATTEST_EVAL_KEY_FILE: file },
          }),
          check: repo.eval(['--check'], {
            env: { ATTEST_EVAL_KEY_FILE: file },
          }),
        }),
      );
      expect({
        seen,
        started: agent.starts().length - startsBefore,
        bytesKept: bytes !== null && signedBytes(repo) === bytes,
      }).toEqual({
        seen: times(4, {
          eval: { status: 1, lines: [NO_KEY] },
          sabotage: { status: 1, lines: [NO_KEY] },
          check: { status: 0, lines: ['s: ready, cases 1, removals 1'] },
        }),
        started: 0,
        bytesKept: true,
      });
    });

    test('--suite s --case c1 on a suite whose c2 is already recorded starts only c1 and keeps the c2 entry byte for byte', () => {
      const { agent, repo } = build({
        suites: {
          s: {
            suite: judgeSuite({
              removals: [{ name: 'r1', case: 'c1', text: RULE1 }],
            }),
            cases: { c1: judgeCase('s', 'c1'), c2: judgeCase('s', 'c2') },
          },
        },
      });
      const entryOf = (name) =>
        JSON.stringify(
          repo.results()?.suites?.[0]?.cases?.find((c) => c.case === name),
        );
      const first = repo.eval(['--suite', 's', '--case', 'c2']);
      const c2Before = entryOf('c2');
      const second = repo.eval(['--case', 'c1', '--suite', 's']);
      expect({
        first,
        second,
        starts: ['c1', 'c2'].map((n) => agent.starts(taskOf('s', n)).length),
        c2Kept: c2Before !== undefined && entryOf('c2') === c2Before,
        c1: normalize(repo.results())?.suites?.[0]?.cases?.find(
          (c) => c.case === 'c1',
        ),
      }).toEqual({
        first: { status: 0, lines: [] },
        second: { status: 0, lines: [] },
        starts: [2, 2],
        c2Kept: true,
        c1: caseEntry('c1', 'passed', 2, times(2, passedRun())),
      });
    });

    test('two attest eval commands at once on different suites keep both entries in .receipts/evals.json', async () => {
      const three = (name) => ({
        suite: judgeSuite({
          removals: [{ name: 'r1', case: 'c1', text: RULE1 }],
        }),
        cases: {
          c1: judgeCase(name, 'c1'),
          c2: judgeCase(name, 'c2'),
          c3: judgeCase(name, 'c3'),
        },
      });
      const { repo } = build({
        plan: { otherwise: [{ sleep: 300 }, ...good()] },
        suites: { a: three('a'), b: three('b') },
      });
      const exits = await Promise.all([
        exitOf(repo.spawnEval(['--suite', 'a'])),
        exitOf(repo.spawnEval(['--suite', 'b'])),
      ]);
      const file = repo.unsignedResults();
      const passed = (n) => caseEntry(n, 'passed', 2, times(2, passedRun()));
      expect({
        exits,
        suites: normalize(file)?.suites,
      }).toEqual({
        exits: times(2, { code: 0, signal: null }),
        suites: ['a', 'b'].map((s) =>
          suiteEntry(s, { cases: ['c1', 'c2', 'c3'].map(passed) }),
        ),
      });
    });
  });
});
