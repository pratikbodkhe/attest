const { mkdirSync, rmSync, symlinkSync, unlinkSync } = require('fs');
const { join } = require('path');
const {
  USAGE,
  copyRuntime,
  gitRepo,
  runCli,
  write,
} = require('./support/repo');

describe('the command line refuses what it does not understand', () => {
  let dir;
  const run = (...args) => runCli(args, { cwd: dir });

  beforeEach(() => {
    dir = gitRepo('attest-cli-');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    [
      'a misspelt --merge',
      ['gate', '--mrege'],
      'UNKNOWN OPTION --mrege for gate',
    ],
    [
      'a misspelt --json',
      ['gate', '--merge', '--jsno'],
      'UNKNOWN OPTION --jsno for gate',
    ],
    [
      'an option of another command',
      ['gate', '--check'],
      'UNKNOWN OPTION --check for gate',
    ],
    ['an option with no command', ['--merge'], 'UNKNOWN OPTION --merge'],
  ])('refuses %s instead of running a weaker gate', (_label, args, line) => {
    expect(run(...args)).toEqual({ status: 1, lines: [line, USAGE] });
  });

  it('refuses an extra argument a command does not take', () => {
    expect(run('gate', 'extra')).toEqual({
      status: 1,
      lines: ['UNEXPECTED ARGUMENT extra', USAGE],
    });
    expect(run('cases', 'a.json', 'b.json')).toEqual({
      status: 1,
      lines: ['UNEXPECTED ARGUMENT b.json', USAGE],
    });
  });

  it('refuses an option that is missing its value rather than run with a default', () => {
    expect(run('sabotage', '--feature')).toEqual({
      status: 1,
      lines: ['MISSING VALUE --feature needs a value', USAGE],
    });
    expect(run('sabotage', '--case', '--check')).toEqual({
      status: 1,
      lines: ['MISSING VALUE --case needs a value', USAGE],
    });
  });

  it('reads --option=value as --option value', () => {
    const other = gitRepo('attest-cli-eq-');
    try {
      expect(
        runCli(['gate', '--merge', `--root=${dir}`], { cwd: other }),
      ).toEqual(runCli(['gate', '--merge', '--root', dir], { cwd: other }));
      expect(run('sabotage', '--feature=')).toEqual({
        status: 1,
        lines: ['MISSING VALUE --feature needs a value', USAGE],
      });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('refuses a --root folder that does not exist', () => {
    const missing = join(dir, 'nope');
    expect(run('gate', '--root', missing)).toEqual({
      status: 1,
      lines: [`NO FOLDER ${missing}`, USAGE],
    });
  });

  it('puts a refused option in the JSON object when the gate runs with --json', () => {
    const out = runCli(['gate', '--json', '--mrege'], { cwd: dir });
    expect({
      status: out.status,
      body: JSON.parse(out.lines.join('\n')),
    }).toEqual({
      status: 1,
      body: {
        ok: false,
        problems: [
          {
            code: 'USAGE',
            feature: null,
            id: null,
            ref: null,
            line: 'UNKNOWN OPTION --mrege for gate',
          },
        ],
        specs: [],
      },
    });
  });

  it('judges the same with options in any order and run from another folder', () => {
    const other = gitRepo('attest-cli-other-');
    try {
      const a = runCli(['gate', '--merge', '--json', '--root', dir], {
        cwd: other,
      });
      const b = runCli(['gate', '--root', dir, '--json', '--merge'], {
        cwd: other,
      });
      expect(a).toEqual(b);
      expect(
        JSON.parse(a.lines.join('\n')).problems.map((p) => p.code),
      ).toEqual(['NO SPECS']);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe('help, version and errors that say what went wrong', () => {
  let dir;

  beforeEach(() => {
    dir = gitRepo('attest-cli-');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('prints the usage and exits 0 for --help or -h, whatever else is given', () => {
    for (const args of [
      ['--help'],
      ['-h'],
      ['gate', '--help'],
      ['gate', '--mrege', '-h'],
    ])
      expect(runCli(args, { cwd: dir })).toEqual({ status: 0, lines: [USAGE] });
  });

  it('prints the version and exits 0', () => {
    expect(runCli(['--version'], { cwd: dir })).toEqual({
      status: 0,
      lines: [`attest ${require('../package.json').version}`],
    });
  });

  it('says a file named on the command line that does not exist is not found, never not JSON', () => {
    const notFound = {
      status: 1,
      lines: ['INVALID spec/features/nowhere.json: not found'],
    };
    expect(
      runCli(['approve', 'spec/features/nowhere.json', '--by', 'Sam'], {
        cwd: dir,
      }),
    ).toEqual(notFound);
    expect(
      runCli(['trace', 'spec/features/nowhere.json'], { cwd: dir }),
    ).toEqual(notFound);
    write(dir, 'spec/features/broken.json', '{ nope');
    expect(
      runCli(['trace', 'spec/features/broken.json'], { cwd: dir }),
    ).toEqual({
      status: 1,
      lines: ['INVALID spec/features/broken.json: not JSON'],
    });
  });

  it('prints the tag of a vendored copy, so a stale copy shows', () => {
    const vendored = join(dir, 'tools', 'attest');
    copyRuntime(vendored);
    write(vendored, 'VERSION', JSON.stringify({ tag: 'v9.9.9', files: {} }));
    expect(
      runCli(['--version'], { cli: join(vendored, 'cli.mjs'), cwd: dir }),
    ).toEqual({
      status: 0,
      lines: ['attest v9.9.9'],
    });
  });

  it('says what failed when an error names no file, never "undefined"', () => {
    write(dir, 'src/price.js', 'module.exports = (a) => a * 1.1;\n');
    write(dir, 'prices.sql', 'select 1;\n');
    write(
      dir,
      'sabotage/prices.json',
      JSON.stringify({
        feature: 'prices',
        requirements: [
          {
            id: 'P-1',
            requirement: 'Prices show tax',
            tier: 'T1',
            impact: 'i',
            blastRadius: 'b',
            security: 's',
            ui: 'u',
            devops: 'd',
            tests: { positive: ['prices.sql'], edge: ['prices.sql'] },
          },
        ],
        cases: [
          {
            name: 'tax is dropped',
            requirement: 'P-1',
            file: 'src/price.js',
            find: 'a * 1.1',
            replace: 'a',
            cmd: ['node', '-e', 'process.exit(1)'],
            expect: 'never',
          },
        ],
      }),
    );
    // A PATH holding node but no git, so the copy cannot start its git history.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, 'node'));
    const out = runCli(['sabotage', '--work', join(dir, 'work')], {
      cwd: dir,
      env: { ...process.env, PATH: bin },
    });
    expect(out.status).toBe(1);
    expect(out.lines.join('\n')).not.toMatch(/undefined/);
    expect(out.lines[0]).toMatch(
      /^FAILED sabotage: could not start git in the copy: .*ENOENT/,
    );
  });

  it('keeps a work folder inside the repo out of the copy, even when reached through a link', () => {
    write(dir, 'src/price.js', 'module.exports = (a) => a * 1.1;\n');
    write(dir, 'prices.sql', 'select 1;\n');
    write(
      dir,
      'sabotage/prices.json',
      JSON.stringify({
        feature: 'prices',
        requirements: [
          {
            id: 'P-1',
            requirement: 'Prices show tax',
            tier: 'T1',
            impact: 'i',
            blastRadius: 'b',
            security: 's',
            ui: 'u',
            devops: 'd',
            tests: { positive: ['prices.sql'], edge: ['prices.sql'] },
          },
        ],
        cases: [
          {
            name: 'tax is dropped',
            requirement: 'P-1',
            file: 'src/price.js',
            find: 'a * 1.1',
            replace: 'a',
            cmd: [
              'node',
              '-e',
              "if (!require('fs').readFileSync('src/price.js', 'utf8').includes('1.1')) { process.stdout.write('tax is wrong'); process.exit(1); }",
            ],
            expect: '^tax is wrong',
          },
        ],
      }),
    );
    // The repo reached through a link, as macOS reaches /var through /private/var.
    const link = `${dir}-link`;
    symlinkSync(dir, link);
    try {
      const out = runCli(['sabotage', '--work', join(link, 'work')], {
        cwd: dir,
      });
      expect(out.lines).toEqual(['caught: tax is dropped', '1 of 1 caught']);
    } finally {
      unlinkSync(link);
    }
  });
});
