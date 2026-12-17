const { spawnSync } = require('child_process');
const {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} = require('fs');
const { tmpdir } = require('os');
const { join, relative, sep } = require('path');
const {
  DEFAULT_AXIS_IDS,
  REPO,
  USAGE,
  copyRuntime,
  git,
  gitRepo,
  runCli,
  sha1,
  write,
} = require('./support/repo');
const { AXES, gateRepo, provenBy } = require('./support/gateRepo');

const VERSION = require('../package.json').version;

const specOf = (feature, rule, extra = {}) =>
  JSON.stringify({
    feature,
    tier: 'T3',
    status: 'done',
    rules: [{ id: rule, ears: `THE app SHALL ${rule}` }],
    cases: {},
    ...extra,
  });

const idsOf = (rule) => [
  `R:${rule}`,
  ...DEFAULT_AXIS_IDS.map((axis) => `X:${axis}`),
];
const uncovered = (feature, rule) =>
  idsOf(rule).map((id) => `UNCOVERED ${feature} ${id}`);

const DEMO = { status: 1, lines: uncovered('demo', 'works') };
const NO_SPECS = { status: 0, lines: ['no specs in spec/features'] };
const NO_SPECS_MERGE = {
  status: 1,
  lines: ['NO SPECS: a merge needs at least one spec in spec/features'],
};

const from = (cwd, ...args) => runCli(args, { cwd });

// A sabotage map for the demo feature whose one case fails its command once src/app.js loses its tax.
const demoMap = (cmdPrefix = '') =>
  JSON.stringify({
    feature: 'demo',
    requirements: [
      {
        id: 'D-1',
        requirement: 'Prices show tax',
        tier: 'T1',
        impact: 'i',
        blastRadius: 'b',
        security: 's',
        ui: 'u',
        devops: 'd',
        tests: {
          positive: ['test/demo.test.js > works'],
          edge: ['test/demo.test.js > works'],
        },
      },
    ],
    cases: [
      {
        name: 'tax is dropped',
        requirement: 'D-1',
        file: 'src/app.js',
        find: 'a * 1.1',
        replace: 'a',
        cmd: [
          'node',
          '-e',
          `${cmdPrefix}if (!require('fs').readFileSync('src/app.js', 'utf8').includes('1.1')) { process.stdout.write('tax is wrong'); process.exit(1); }`,
        ],
        expect: '^tax is wrong',
      },
    ],
  });

const putDemoMap = (dir, cmdPrefix) => {
  write(dir, 'src/app.js', 'module.exports = (a) => a * 1.1;\n');
  write(dir, 'test/demo.test.js', "test('works', () => {});\n");
  write(dir, 'sabotage/demo.json', demoMap(cmdPrefix));
};

describe('attest takes the git top folder as the project from any folder inside it', () => {
  let dir;
  let deep;
  const cleanup = [];

  beforeEach(() => {
    dir = realpathSync(gitRepo('attest-gate-root-'));
    write(dir, 'attest.json', '{}');
    write(dir, 'spec/features/demo.json', specOf('demo', 'works'));
    deep = join(dir, 'src', 'deep');
    mkdirSync(deep, { recursive: true });
  });

  afterEach(() => {
    for (const path of cleanup.splice(0))
      rmSync(path, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  it('every command run from a subfolder prints exactly what it prints from the top folder', () => {
    putDemoMap(dir);
    write(dir, 'attest.json', JSON.stringify({ requireJudge: ['demo'] }));
    write(
      dir,
      'spec/features/demo.json',
      specOf('demo', 'works', {
        cases: {
          'R:works': { sees: 'it works', tests: ['test/demo.test.js > works'] },
        },
      }),
    );
    write(
      dir,
      'notes/findings.json',
      JSON.stringify({
        side: 'for',
        findings: [
          {
            scenario: 'two phones save at once',
            missing: 'which save wins',
            axis: 'two-writers',
            severity: 'high',
            routeTo: 'fable',
          },
        ],
      }),
    );
    write(
      dir,
      join('.receipts', 'events', 'run.jsonl'),
      `${JSON.stringify({
        file: 'test/demo.test.js',
        names: ['works'],
        sha1: sha1(readFileSync(join(dir, 'test', 'demo.test.js'))),
        status: 'passed',
        failing: false,
        assertions: 1,
        layers: [],
      })}\n`,
    );
    git(dir, 'add', '-A');
    const judge = {
      top: from(dir, 'judge', '--json'),
      deep: from(deep, 'judge', '--json'),
    };
    let tasks;
    try {
      tasks = JSON.parse(judge.top.lines.join('\n')).tasks.map(
        ({ feature, id, state, tests }) => ({ feature, id, state, tests }),
      );
    } catch {
      tasks = judge.top.lines;
    }
    const expected = {
      'cases spec/features/demo.json': { status: 0, lines: idsOf('works') },
      'trace spec/features/demo.json': {
        status: 0,
        lines: [
          'demo: no intent block; save what was asked for under intent/demo/ and quote it',
        ],
      },
      'approve spec/features/demo.json': {
        status: 1,
        lines: [
          'NO INTENT demo: quote what was asked for in an intent block before approval',
        ],
      },
      'next --json': {
        status: 0,
        lines: [
          '{"schema":1,"enrolled":true,"steps":[{"id":"9406ebf5","feature":"demo","who":"agent","line":"run the whole test suite, then ask again","more":0}]}',
        ],
      },
      'findings notes/findings.json': {
        status: 0,
        lines: ['1 findings valid'],
      },
      'sabotage --check': {
        status: 0,
        lines: ['checked 1 case in 1 feature'],
      },
      collect: { status: 0, lines: ['collected 1 tests from 1 files'] },
      doctor: { status: 1, lines: ['NO VERSION tools/attest: run sync'] },
    };
    const seen = {};
    for (const command of Object.keys(expected)) {
      const args = command.split(' ');
      seen[command] = { top: from(dir, ...args), deep: from(deep, ...args) };
    }
    expect({
      judge: { status: judge.top.status, sameInSubfolder: judge.deep, tasks },
      seen,
      leftInSubfolder: readdirSync(deep),
    }).toEqual({
      judge: {
        status: 0,
        sameInSubfolder: judge.top,
        tasks: [
          {
            feature: 'demo',
            id: 'R:works',
            state: 'missing',
            tests: [
              {
                ref: 'test/demo.test.js > works',
                source: "test('works', () => {});",
              },
            ],
          },
        ],
      },
      seen: Object.fromEntries(
        Object.entries(expected).map(([command, out]) => [
          command,
          { top: out, deep: out },
        ]),
      ),
      leftInSubfolder: [],
    });
  });

  it('report from a subfolder writes its page under the top folder, and --out is a path from the top folder', () => {
    const page = from(deep, 'report', 'spec/features/demo.json');
    const out = from(
      deep,
      'report',
      'spec/features/demo.json',
      '--out',
      'out/demo.html',
    );
    expect({
      page,
      pageWritten: existsSync(join(dir, '.receipts', 'report', 'demo.html')),
      out,
      outWritten: existsSync(join(dir, 'out', 'demo.html')),
      leftInSubfolder: readdirSync(deep),
    }).toEqual({
      page: {
        status: 0,
        lines: [`wrote ${join('.receipts', 'report', 'demo.html')}`],
      },
      pageWritten: true,
      out: { status: 0, lines: ['wrote out/demo.html'] },
      outWritten: true,
      leftInSubfolder: [],
    });
  });

  it('sabotage --work from a subfolder makes its copies under that subfolder', () => {
    const notes = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-notes-')),
    );
    cleanup.push(notes);
    const log = join(notes, 'cwd.log');
    putDemoMap(
      dir,
      `require('fs').appendFileSync(${JSON.stringify(log)}, process.cwd() + '\\n'); `,
    );
    const out = from(deep, 'sabotage', '--work', 'tmp/w');
    const work = join(deep, 'tmp', 'w');
    const cwds = existsSync(log)
      ? readFileSync(log, 'utf8').split('\n').filter(Boolean)
      : [];
    expect({
      out,
      ran: cwds.length > 0,
      outsideTheWorkFolder: cwds.filter((c) => !c.startsWith(work + sep)),
    }).toEqual({
      out: { status: 0, lines: ['1 of 1 caught'] },
      ran: true,
      outsideTheWorkFolder: [],
    });
  });

  it('from a subfolder a spec path is read from the top folder, and a path that leaves the top folder is refused', () => {
    const leaving = {
      status: 1,
      lines: ['INVALID ../../spec/features/demo.json: outside the repo'],
    };
    expect({
      fromTop: from(deep, 'cases', 'spec/features/demo.json'),
      leavingFromDeep: from(deep, 'cases', '../../spec/features/demo.json'),
      leavingFromTop: from(dir, 'cases', '../../spec/features/demo.json'),
    }).toEqual({
      fromTop: { status: 0, lines: idsOf('works') },
      leavingFromDeep: leaving,
      leavingFromTop: leaving,
    });
  });

  it('docs/commands.md says the git top folder is the project and how file paths are read', () => {
    const lines = readFileSync(join(REPO, 'docs', 'commands.md'), 'utf8').split(
      '\n',
    );
    const start = lines.indexOf('## Rules for all commands');
    const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
    const rules = start === -1 ? [] : lines.slice(start + 1, end);
    const wanted = [
      '- attest treats the top folder of the git repository as the project, from any folder inside it. A package with its own attest.json passes `--root <folder>`. Outside a git repository the current folder is the project.',
      '- File paths you give a command, such as a spec or `--out`, are written from the top folder. `--work` and `--from` are read from the current folder.',
    ];
    expect({
      oldLine: lines.includes(
        '- `--root <dir>` runs the command on a different folder. The default is the current folder.',
      ),
      inRules: wanted.filter((l) => rules.includes(l)),
    }).toEqual({ oldLine: false, inRules: wanted });
  });

  it('the README runs the split-bill example with --root . and that command answers every sentence', () => {
    const lines = readFileSync(join(REPO, 'README.md'), 'utf8').split('\n');
    const at = lines.findIndex((l) =>
      l.startsWith(
        '[`examples/split-bill/`](https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill) is a small web app built with attest from start to end.',
      ),
    );
    const next = lines.slice(at + 1).find((l) => l.trim());
    const out = runCli(
      ['trace', 'spec/features/split-bill.json', '--root', '.'],
      { cli: '../../cli.mjs', cwd: join(REPO, 'examples', 'split-bill') },
    );
    expect({
      next,
      status: out.status,
      unanswered: out.lines.filter((l) => / -> NOTHING$/.test(l)),
    }).toEqual({
      next: 'Run its commands from `examples/split-bill` with `--root .`, for example `node ../../cli.mjs trace spec/features/split-bill.json --root .`.',
      status: 0,
      unanswered: [],
    });
  });

  it("gate from a subfolder prints the top folder's UNCOVERED lines and fails, never no specs", () => {
    expect({ top: from(dir, 'gate'), deep: from(deep, 'gate') }).toEqual({
      top: DEMO,
      deep: DEMO,
    });
  });

  it("gate --json from a subfolder prints the top folder's object byte for byte, never ok true", () => {
    const top = from(dir, 'gate', '--json');
    const deepOut = from(deep, 'gate', '--json');
    let body;
    try {
      body = JSON.parse(deepOut.lines.join('\n'));
    } catch {
      body = { notJson: deepOut.lines };
    }
    expect({
      sameAsTop: deepOut,
      ok: body.ok,
      first: body.problems?.[0],
    }).toEqual({
      sameAsTop: top,
      ok: false,
      first: {
        code: 'UNCOVERED',
        feature: 'demo',
        id: 'R:works',
        ref: null,
        line: 'UNCOVERED demo R:works',
      },
    });
    expect(top.status).toBe(1);
  });

  it("gate --merge from a subfolder fails with the top folder's lines, never NO SPECS", () => {
    expect({
      top: from(dir, 'gate', '--merge'),
      deep: from(deep, 'gate', '--merge'),
    }).toEqual({ top: DEMO, deep: DEMO });
  });

  it('gate --base from a subfolder names the removed case as the top folder does', () => {
    write(
      dir,
      'spec/features/demo.json',
      specOf('demo', 'works', {
        rules: [
          { id: 'works', ears: 'THE app SHALL works' },
          { id: 'keeps', ears: 'THE app SHALL keeps' },
        ],
      }),
    );
    write(deep, '.keep', '');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    write(dir, 'spec/features/demo.json', specOf('demo', 'keeps'));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'drop works');
    const weakened = {
      status: 1,
      lines: [
        ...uncovered('demo', 'keeps'),
        'WEAKENED demo R:works: case removed',
      ],
    };
    expect({
      top: from(dir, 'gate', '--base', 'HEAD~1'),
      deep: from(deep, 'gate', '--base', 'HEAD~1'),
    }).toEqual({ top: weakened, deep: weakened });
  });

  it('gate --root names the project itself, from the top folder or from inside the package', () => {
    const web = join(dir, 'packages', 'web');
    write(web, 'attest.json', '{}');
    write(web, 'spec/features/web.json', specOf('web', 'loads'));
    const WEB = { status: 1, lines: uncovered('web', 'loads') };
    expect({
      rootFromTop: from(dir, 'gate', '--root', 'packages/web'),
      rootDotFromPackage: from(web, 'gate', '--root', '.'),
      plainFromPackage: from(web, 'gate'),
      rootUpFromDeep: from(deep, 'gate', '--root', '../..'),
    }).toEqual({
      rootFromTop: WEB,
      rootDotFromPackage: WEB,
      plainFromPackage: DEMO,
      rootUpFromDeep: DEMO,
    });
  });

  it('gate --root naming a folder that does not exist prints NO FOLDER and the usage', () => {
    const refused = {
      status: 1,
      lines: ['NO FOLDER /no/such/folder', USAGE],
    };
    expect({
      deep: from(deep, 'gate', '--root', '/no/such/folder'),
      top: from(dir, 'gate', '--root', '/no/such/folder'),
    }).toEqual({ deep: refused, top: refused });
  });

  it('outside a git repository the current folder is the project, as today', () => {
    const lone = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-nogit-')),
    );
    cleanup.push(lone);
    expect({
      gate: from(lone, 'gate'),
      json: from(lone, 'gate', '--json'),
      merge: from(lone, 'gate', '--merge'),
      collect: from(lone, 'collect'),
      init: from(lone, 'init'),
    }).toEqual({
      gate: NO_SPECS,
      json: { status: 0, lines: ['{"ok":true,"problems":[],"specs":[]}'] },
      merge: NO_SPECS_MERGE,
      collect: {
        status: 1,
        lines: [`INVALID ${lone}: not a git repository`],
      },
      init: {
        status: 1,
        lines: ['attest init needs a git repository. Run git init first.'],
      },
    });
  });

  it("a subfolder of a folder with no git never reads the parent's attest.json or specs", () => {
    const parent = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-nogit-parent-')),
    );
    cleanup.push(parent);
    write(parent, 'attest.json', '{}');
    write(parent, 'spec/features/demo.json', specOf('demo', 'works'));
    const sub = join(parent, 'sub');
    mkdirSync(sub);
    expect({ sub: from(sub, 'gate'), parent: from(parent, 'gate') }).toEqual({
      sub: NO_SPECS,
      parent: DEMO,
    });
  });

  it('with git not on PATH, gate from a subfolder judges only that subfolder, as outside a repository', () => {
    const bin = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-bin-')),
    );
    cleanup.push(bin);
    symlinkSync(process.execPath, join(bin, 'node'));
    expect({
      withGit: from(deep, 'gate'),
      withoutGit: runCli(['gate'], {
        cwd: deep,
        env: { ...process.env, PATH: bin },
      }),
    }).toEqual({ withGit: DEMO, withoutGit: NO_SPECS });
  });

  it('with GIT_DIR and GIT_WORK_TREE set, as in a git hook, gate from a subfolder prints what the top folder prints', () => {
    const topJson = from(dir, 'gate', '--json');
    const inHook = (env) => {
      const options = { cwd: deep, env: { ...process.env, ...env } };
      return {
        gate: runCli(['gate'], options),
        json: runCli(['gate', '--json'], options),
      };
    };
    const same = { gate: DEMO, json: topJson };
    expect({
      absolute: inHook({ GIT_DIR: join(dir, '.git') }),
      relative: inHook({ GIT_DIR: '.git' }),
      workTree: inHook({ GIT_DIR: join(dir, '.git'), GIT_WORK_TREE: deep }),
    }).toEqual({ absolute: same, relative: same, workTree: same });
    expect(topJson.status).toBe(1);
  });

  it('when git refuses the repository as of dubious ownership, gate from a subfolder prints NO PROJECT and fails, and gate with --root judges the folder', () => {
    const bin = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-fakegit-')),
    );
    cleanup.push(bin);
    const said = `fatal: detected dubious ownership in repository at '${dir}'`;
    write(
      bin,
      'git',
      `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(said)} >&2\nexit 128\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    expect({
      plain: runCli(['gate'], { cwd: deep, env }),
      rooted: runCli(['gate', '--root', '.'], { cwd: deep, env }),
      leftInSubfolder: readdirSync(deep),
    }).toEqual({
      plain: {
        status: 1,
        lines: [
          `NO PROJECT: git could not name the top folder (${said}); fix that or pass --root <folder>`,
        ],
      },
      rooted: NO_SPECS,
      leftInSubfolder: [],
    });
  });

  it("gate run from inside the .git folder prints NO PROJECT with git's own first line and fails", () => {
    const inside = join(dir, '.git');
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    const said = spawnSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: inside,
      encoding: 'utf8',
      env,
    }).stderr.split('\n')[0];
    expect({
      gitRefused: said.startsWith('fatal: '),
      out: from(inside, 'gate'),
    }).toEqual({
      gitRefused: true,
      out: {
        status: 1,
        lines: [
          `NO PROJECT: git could not name the top folder (${said}); fix that or pass --root <folder>`,
        ],
      },
    });
  });

  it('a .git file pointing at a missing gitdir stops with NO PROJECT instead of judging nothing', () => {
    const top = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-gitfile-')),
    );
    cleanup.push(top);
    write(top, '.git', 'gitdir: /no/such/gitdir\n');
    write(top, 'attest.json', '{}');
    write(top, 'spec/features/demo.json', specOf('demo', 'works'));
    const sub = join(top, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    const env = { ...process.env, LC_ALL: 'C' };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    const said = spawnSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: top,
      encoding: 'utf8',
      env,
    }).stderr.split('\n')[0];
    const stopped = {
      status: 1,
      lines: [
        `NO PROJECT: git could not name the top folder (${said}); fix that or pass --root <folder>`,
      ],
    };
    expect({
      gitRefused: said.startsWith('fatal: '),
      notNoRepo: !said.includes('not a git repository (or any'),
      deep: from(sub, 'gate'),
      top: from(top, 'gate'),
      rooted: from(top, 'gate', '--root', '.'),
      leftInSubfolder: readdirSync(sub),
    }).toEqual({
      gitRefused: true,
      notNoRepo: true,
      deep: stopped,
      top: stopped,
      rooted: DEMO,
      leftInSubfolder: [],
    });
  });

  it('help, version, usage errors and run still work when git fails', () => {
    const bin = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-fakegit-')),
    );
    cleanup.push(bin);
    const said = `fatal: detected dubious ownership in repository at '${dir}'`;
    write(
      bin,
      'git',
      `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(said)} >&2\nexit 128\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const run = (...args) => runCli(args, { cwd: deep, env });
    const out = {
      helpLong: run('--help'),
      helpShort: run('-h'),
      helpRoot: run('--help', '--root', '.'),
      version: run('--version'),
      bogus: run('gate', '--bogus'),
      runTrue: run('run', '--', 'true'),
    };
    const help = { status: 0, lines: [USAGE] };
    expect(out).toEqual({
      helpLong: help,
      helpShort: help,
      helpRoot: help,
      version: { status: 0, lines: [`attest ${VERSION}`] },
      bogus: { status: 1, lines: ['UNKNOWN OPTION --bogus for gate', USAGE] },
      runTrue: {
        status: 1,
        lines: [
          'attest run supports swift test, pytest, python -m pytest and Gradle only',
        ],
      },
    });
    expect(
      Object.values(out)
        .flatMap(({ lines }) => lines)
        .filter((line) => line.includes('NO PROJECT')),
    ).toEqual([]);
  });

  it('with LANG set to another language, a folder outside any repository still judges itself', () => {
    const bin = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-lang-')),
    );
    cleanup.push(bin);
    const english =
      'fatal: not a git repository (or any of the parent directories): .git';
    const german =
      'Schwerwiegend: Kein Git-Repository (oder irgendeines der Elternverzeichnisse): .git';
    write(
      bin,
      'git',
      `#!/bin/sh\nif [ "$LC_ALL" = C ]; then printf '%s\\n' ${JSON.stringify(english)} >&2; else printf '%s\\n' ${JSON.stringify(german)} >&2; fi\nexit 128\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const lone = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-lone-')),
    );
    cleanup.push(lone);
    write(lone, 'attest.json', '{}');
    write(lone, 'spec/features/demo.json', specOf('demo', 'works'));
    expect(
      runCli(['gate'], {
        cwd: lone,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          LANG: 'de_DE.UTF-8',
          LC_ALL: 'de_DE.UTF-8',
          LANGUAGE: 'de',
        },
      }),
    ).toEqual(DEMO);
  });

  it('report with --out above the top folder writes the same file from a subfolder as from the top folder', () => {
    const parent = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-above-')),
    );
    cleanup.push(parent);
    const top = join(parent, 'repo');
    mkdirSync(top);
    git(top, 'init', '-q');
    write(top, 'attest.json', '{}');
    write(top, 'spec/features/demo.json', specOf('demo', 'works'));
    const sub = join(top, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    const page = join(parent, 'page.html');
    const args = ['report', 'spec/features/demo.json', '--out', '../page.html'];
    const fromSub = from(sub, ...args);
    const writtenFromSub = existsSync(page);
    rmSync(page, { force: true });
    const wrote = { status: 0, lines: ['wrote ../page.html'] };
    expect({
      fromSub,
      writtenFromSub,
      fromTop: from(top, ...args),
      writtenFromTop: existsSync(page),
    }).toEqual({
      fromSub: wrote,
      writtenFromSub: true,
      fromTop: wrote,
      writtenFromTop: true,
    });
  });

  it('a repository whose top folder name ends in a space gives the same gate lines from its subfolder as from its top', () => {
    const parent = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-gate-root-space-')),
    );
    cleanup.push(parent);
    const top = join(parent, 'repo ');
    mkdirSync(top);
    git(top, 'init', '-q');
    write(top, 'attest.json', '{}');
    write(top, 'spec/features/demo.json', specOf('demo', 'works'));
    const sub = join(top, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    expect({ top: from(top, 'gate'), sub: from(sub, 'gate') }).toEqual({
      top: DEMO,
      sub: DEMO,
    });
  });

  it('a proven spec stays proven from a subfolder, goes stale there the same way, and ignores receipts planted there', () => {
    const repo = gateRepo({ config: {} });
    cleanup.push(repo.dir);
    const top = realpathSync(repo.dir);
    const sub = join(top, 'src', 'deep');
    repo.put('src/deep/a.js', 'module.exports = 1;\n');
    repo.writeSpec(
      specOf('demo', 'works', {
        cases: provenBy(
          ['R:works', ...AXES.map((a) => `X:${a.id}`)],
          ['test/demo.test.js > works'],
        ),
      }),
      'demo.json',
    );
    repo.put(
      'test/demo.test.js',
      "test('works', () => {\n  expect(1).toBe(1);\n});\n",
      [{ title: 'works' }],
    );
    const proven = { status: 0, lines: ['demo: 8 cases covered, 0 waived'] };
    const both = () => ({ top: from(top, 'gate'), sub: from(sub, 'gate') });
    const before = both();
    write(
      sub,
      join('.receipts', 'receipts.json'),
      JSON.stringify({
        files: {
          'test/ghost.test.js': {
            sha1: 'x',
            tree: 'x',
            tests: [{ title: 'ghost', status: 'passed', assertions: 1 }],
          },
        },
      }),
    );
    const planted = both();
    write(top, 'src/deep/a.js', 'module.exports = 2;\n');
    const stale = {
      status: 1,
      lines: ['R:works', ...AXES.map((a) => `X:${a.id}`)].map(
        (id) => `NOT RUN demo ${id} test/demo.test.js > works: run npm test`,
      ),
    };
    expect({ before, planted, changed: both() }).toEqual({
      before: { top: proven, sub: proven },
      planted: { top: proven, sub: proven },
      changed: { top: stale, sub: stale },
    });
  });

  it('a broken attest.json in the top folder is named from a subfolder, and --help and --version print the same', () => {
    write(dir, 'attest.json', '{ not json');
    const broken = { status: 1, lines: ['INVALID attest.json: not JSON'] };
    const help = { status: 0, lines: [USAGE] };
    const version = { status: 0, lines: [`attest ${VERSION}`] };
    expect({
      gate: { top: from(dir, 'gate'), deep: from(deep, 'gate') },
      help: { top: from(dir, '--help'), deep: from(deep, '--help') },
      version: { top: from(dir, '--version'), deep: from(deep, '--version') },
    }).toEqual({
      gate: { top: broken, deep: broken },
      help: { top: help, deep: help },
      version: { top: version, deep: version },
    });
  });

  it('a partly set up top folder gets the same verdict from a subfolder: no specs yet, or specs with no attest.json', () => {
    rmSync(join(dir, 'spec'), { recursive: true });
    const noSpecs = {
      gate: { top: from(dir, 'gate'), deep: from(deep, 'gate') },
      merge: {
        top: from(dir, 'gate', '--merge'),
        deep: from(deep, 'gate', '--merge'),
      },
    };
    write(dir, 'spec/features/demo.json', specOf('demo', 'works'));
    rmSync(join(dir, 'attest.json'));
    const noConfig = { top: from(dir, 'gate'), deep: from(deep, 'gate') };
    expect({ noSpecs, noConfig }).toEqual({
      noSpecs: {
        gate: { top: NO_SPECS, deep: NO_SPECS },
        merge: { top: NO_SPECS_MERGE, deep: NO_SPECS_MERGE },
      },
      noConfig: { top: DEMO, deep: DEMO },
    });
  });

  it('an attest.json and specs planted in a subfolder are ignored unless --root names that subfolder', () => {
    write(deep, 'attest.json', '{}');
    mkdirSync(join(deep, 'spec', 'features'), { recursive: true });
    const topJson = from(dir, 'gate', '--json');
    const empty = {
      gate: from(deep, 'gate'),
      json: from(deep, 'gate', '--json'),
      named: from(dir, 'gate', '--root', 'src/deep'),
    };
    write(deep, 'spec/features/planted.json', specOf('planted', 'fakes'));
    expect({ empty, withPlantedSpec: from(deep, 'gate') }).toEqual({
      empty: { gate: DEMO, json: topJson, named: NO_SPECS },
      withPlantedSpec: DEMO,
    });
    expect(JSON.parse(topJson.lines[0]).ok).toBe(false);
  });

  it('gate prints the same from the top folder, a subfolder, a link to it, and with options before or after the command', () => {
    const link = `${dir}-link`;
    symlinkSync(deep, link);
    try {
      const topJson = from(dir, 'gate', '--json');
      expect({
        top: from(dir, 'gate'),
        deep: from(deep, 'gate'),
        link: from(link, 'gate'),
        optionFirst: from(deep, '--json', 'gate'),
        optionLast: from(link, 'gate', '--json'),
      }).toEqual({
        top: DEMO,
        deep: DEMO,
        link: DEMO,
        optionFirst: topJson,
        optionLast: topJson,
      });
    } finally {
      unlinkSync(link);
    }
  });

  it('a git worktree in another folder uses its own top folder, attest.json and specs', () => {
    write(deep, '.keep', '');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'demo');
    const tree = `${dir}-tree`;
    cleanup.push(tree);
    git(dir, 'worktree', 'add', '-q', '-b', 'tree', tree);
    rmSync(join(tree, 'spec', 'features', 'demo.json'));
    write(tree, 'spec/features/tree.json', specOf('tree', 'grows'));
    const treeDeep = join(tree, 'src', 'deep');
    const ownSpecs = { tree: from(treeDeep, 'gate'), main: from(deep, 'gate') };
    write(tree, 'attest.json', '{ not json');
    const ownConfig = {
      tree: from(treeDeep, 'gate'),
      main: from(deep, 'gate'),
    };
    expect({ ownSpecs, ownConfig }).toEqual({
      ownSpecs: {
        tree: { status: 1, lines: uncovered('tree', 'grows') },
        main: DEMO,
      },
      ownConfig: {
        tree: { status: 1, lines: ['INVALID attest.json: not JSON'] },
        main: DEMO,
      },
    });
  });

  it("a submodule uses its own top folder, so gate inside it judges only the submodule's specs", () => {
    const inner = realpathSync(gitRepo('attest-gate-root-inner-'));
    cleanup.push(inner);
    write(inner, 'attest.json', '{}');
    write(inner, 'spec/features/inner.json', specOf('inner', 'nests'));
    write(inner, 'src/deep/.keep', '');
    git(inner, 'add', '-A');
    git(inner, 'commit', '-q', '-m', 'inner');
    git(
      dir,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      '-q',
      inner,
      'mod',
    );
    expect(from(join(dir, 'mod', 'src', 'deep'), 'gate')).toEqual({
      status: 1,
      lines: uncovered('inner', 'nests'),
    });
  });
});

describe('a copy synced into tools/attest, used from a subfolder', () => {
  let source;
  let dir;
  let deep;

  beforeAll(() => {
    source = realpathSync(gitRepo('attest-gate-root-source-'));
    copyRuntime(source);
    git(source, 'add', '.');
    git(source, 'commit', '-q', '-m', 'attest');
    git(source, 'tag', '-a', 'v0.1.0', '-m', 'v0.1.0');
  });

  afterAll(() => rmSync(source, { recursive: true, force: true }));

  beforeEach(() => {
    dir = realpathSync(gitRepo('attest-gate-root-synced-'));
    write(dir, 'attest.json', '{}');
    write(dir, 'spec/features/demo.json', specOf('demo', 'works'));
    deep = join(dir, 'src', 'deep');
    mkdirSync(deep, { recursive: true });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('sync from a subfolder writes tools/attest in the top folder, reading --from from the working folder', () => {
    const other = realpathSync(gitRepo('attest-gate-root-other-'));
    try {
      const atTop = runCli(['sync', 'v0.1.0', '--from', source], {
        cwd: other,
      });
      const synced = from(
        deep,
        'sync',
        'v0.1.0',
        '--from',
        relative(deep, source),
      );
      expect({
        synced,
        version: existsSync(join(dir, 'tools', 'attest', 'VERSION')),
        doctor: from(deep, 'doctor'),
        leftInSubfolder: readdirSync(deep),
      }).toEqual({
        synced: atTop,
        version: true,
        doctor: {
          status: 0,
          lines: [
            'tools/attest matches v0.1.0',
            `MOVE TO PIN: a person runs npx -y github:pratikbodkhe/attest pin v${VERSION}`,
          ],
        },
        leftInSubfolder: [],
      });
      expect(atTop.status).toBe(0);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('the synced copy run as ../../tools/attest/cli.mjs from a subfolder judges the top folder', () => {
    const synced = runCli(['sync', 'v0.1.0', '--from', source], { cwd: dir });
    if (synced.status !== 0)
      throw new Error(`sync failed:\n${synced.lines.join('\n')}`);
    expect(
      runCli(['gate'], { cli: '../../tools/attest/cli.mjs', cwd: deep }),
    ).toEqual(DEMO);
  });
});
