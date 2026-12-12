const {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const REPO = join(__dirname, '..');
const STEP_NAME = 'The last released attest also judges this change';

const A = 'INVALID spec/approvals/alpha.json: malformed';
const A2 = 'INVALID spec/approvals/gamma.json: malformed';
const U =
  'UNKNOWN NAME requireSabotage alpha: no tier T1 to T4 and no spec has this feature, so it requires nothing';
const UBETA =
  'UNKNOWN NAME requireSabotage beta: no tier T1 to T4 and no spec has this feature, so it requires nothing';
const UJ =
  'UNKNOWN NAME requireJudge alpha: no tier T1 to T4 and no spec has this feature, so it requires nothing';
const S =
  'NOT JUDGED harness R:a: the case or its test changed since the verdict; run the test-judge agent';
const SV = 'NOT JUDGED harness R:a: no verdict yet; run the test-judge agent';
const NA =
  '::notice::attest v9.9.9 cannot read an approval saved by a newer attest; it cannot judge those specs';
const NC =
  '::notice::attest v9.9.9 cuts long tests before it compares a verdict; it cannot judge those cases';
const NK =
  '::notice::attest v9.9.9 predates a key this attest.json uses; it cannot judge this change';

// A released attest stub: prints what the recording says, then ends the way the scenario says.
const CLI = [
  "import { writeSync } from 'fs';",
  'const s = JSON.parse(process.env.FAKE);',
  "if (s.warn) process.emitWarning('old api', 'DeprecationWarning');",
  'for (const l of s.lines ?? []) writeSync(1, l + "\\n");',
  "if (s.crash) throw new Error('boom');",
  'if (s.errLine) writeSync(2, s.errLine + "\\n");',
  "if (s.signal) process.kill(process.pid, 'SIGTERM');",
  'process.exitCode = s.code ?? 1;',
].join('\n');

describe('the released attest step in CI', () => {
  const dirs = [];

  const stepText = () => {
    const workflow = yaml.safeLoad(
      readFileSync(join(REPO, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    for (const job of Object.values(workflow.jobs ?? {}))
      for (const step of job.steps ?? [])
        if (step.name === STEP_NAME && step.run) return step.run;
    throw new Error(`no step named ${STEP_NAME}`);
  };

  const release = (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'released-step-'));
    dirs.push(root);
    const repo = join(root, 'repo');
    const git = (...args) => {
      const res = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (res.status !== 0)
        throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
    };
    mkdirSync(repo, { recursive: true });
    git('init', '-q');
    git('config', 'user.name', 'Pratik');
    git('config', 'user.email', 'pratikbodkhe@users.noreply.github.com');
    writeFileSync(join(repo, 'cli.mjs'), CLI);
    mkdirSync(join(repo, 'core'), { recursive: true });
    writeFileSync(
      join(repo, 'core', 'judge.mjs'),
      scenario.cuts ? 'cut ... (7 more lines in file)' : 'whole',
    );
    git('add', '-A');
    git('commit', '-q', '-m', 'release');
    if (!scenario.noTag) git('tag', 'v9.9.9');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const runner = mkdtempSync(join(tmpdir(), 'released-step-runner-'));
    dirs.push(runner);
    const step = join(root, 'step.sh');
    writeFileSync(step, stepText());
    const res = spawnSync('bash', ['-e', step], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        RUNNER_TEMP: runner,
        FAKE: JSON.stringify(scenario),
      },
    });
    const out = (res.stdout ?? '').split('\n').filter((l) => l !== '');
    return {
      status: res.status,
      out,
      notices: out.filter((l) => l.startsWith('::notice::')),
      err: (res.stderr ?? '').split('\n').filter((l) => l !== ''),
    };
  };

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  it('an excused line beside an uncovered case fails with no notice', () => {
    const r = release({ lines: [A, U, 'UNCOVERED x R:y'], cuts: true });
    expect({ status: r.status, notices: r.notices, out: r.out }).toEqual({
      status: 1,
      notices: [],
      out: [A, U, 'UNCOVERED x R:y'],
    });
  });

  it('an unknown attest.json key passes with its notice', () => {
    const r = release({ lines: ['INVALID attest.json: unknown key ATTEST_X'] });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 0,
      notices: [NK],
    });
  });

  it('fingerprint approvals pass with one notice', () => {
    const r = release({ lines: [A, U], cuts: true });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 0,
      notices: [NA],
    });
  });

  it('a fingerprint approval with its requireJudge line passes with one notice', () => {
    const r = release({ lines: [A, UJ] });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 0,
      notices: [NA],
    });
  });

  it('stale verdicts from a cutting release pass with both notices', () => {
    const r = release({ lines: [A, U, S], cuts: true });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 0,
      notices: [NA, NC],
    });
  });

  it('a cutting release with only stale verdicts passes with only the cut notice', () => {
    const r = release({ lines: [S], cuts: true });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 0,
      notices: [NC],
    });
  });

  it('a stale verdict from a release that no longer cuts fails', () => {
    const r = release({ lines: [S] });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 1,
      notices: [],
    });
  });

  it('an excused line beside another problem fails: no verdict yet', () => {
    const r = release({ lines: [A, U, SV], cuts: true });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 1,
      notices: [],
    });
  });

  it('an excused line beside another problem fails: no spec for the name', () => {
    const r = release({ lines: [A, U, UBETA], cuts: true });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 1,
      notices: [],
    });
  });

  it('a release that crashes after excused lines fails and shows the crash', () => {
    const r = release({ lines: [A, A2], crash: true });
    expect({
      status: r.status,
      notices: r.notices,
      crashShown: r.err.includes('Error: boom'),
    }).toEqual({ status: 1, notices: [], crashShown: true });
  });

  it('a release stopped by a signal after excused lines ends with its status', () => {
    const r = release({ lines: [A, U], signal: true });
    expect({ status: r.status, notices: r.notices }).toEqual({
      status: 143,
      notices: [],
    });
  });

  it('a silent failure, or excused lines with an error line, fails', () => {
    const r = [
      release({ lines: [], code: 1 }),
      release({ lines: [A, U], errLine: 'something broke' }),
    ];
    expect(r.map(({ status, notices }) => ({ status, notices }))).toEqual([
      { status: 1, notices: [] },
      { status: 1, notices: [] },
    ]);
  });

  it('no tag passes with its line, a passing release passes with no notice, and Node warnings change neither', () => {
    const noTag = release({ noTag: true });
    const passing = release({
      lines: ['alpha: 3 cases covered, 0 waived'],
      code: 0,
      warn: true,
    });
    const warned = release({ lines: [A, U], warn: true, cuts: true });
    expect({
      noTag: { status: noTag.status, notices: noTag.notices, out: noTag.out },
      passing: {
        status: passing.status,
        notices: passing.notices,
        out: passing.out,
      },
      warned: { status: warned.status, notices: warned.notices },
    }).toEqual({
      noTag: { status: 0, notices: [], out: ['no released attest yet'] },
      passing: {
        status: 0,
        notices: [],
        out: ['alpha: 3 cases covered, 0 waived'],
      },
      warned: { status: 0, notices: [NA] },
    });
  });
});
