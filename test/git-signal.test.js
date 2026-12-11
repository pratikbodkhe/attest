const { spawnSync } = require('child_process');
const {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { git, gitRepo, runCli, sha1, write } = require('./support/repo');

const A = 'test/a.spec.js';

// Found before any PATH change, so the fake git can hand every other command to the real one.
const REAL_GIT = spawnSync('which', ['git'], {
  encoding: 'utf8',
}).stdout.trim();

const withFakeGit = (bin) => ({
  ...process.env,
  PATH: `${bin}:${process.env.PATH}`,
});

// The fake git counts its own ls-files calls in a calls file and reads a mode word from a
// controls file. The kill goes to the shell itself ($$), so node sees the child die by the
// signal, exactly as it would for a real git interrupted mid-listing.
const fakeGitBin = (mode) => {
  const home = mkdtempSync(join(tmpdir(), 'attest-fake-git-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const calls = join(home, 'ls-files-calls');
  const controls = join(home, 'controls');
  writeFileSync(controls, mode);
  const script = [
    '#!/bin/sh',
    'if [ "$1" = "ls-files" ]; then',
    `  echo called >> '${calls}'`,
    `  case "$(cat '${controls}')" in`,
    '    die-INT-every) kill -s INT "$$" ;;',
    '    die-INT-once|die-TERM-once)',
    `      if [ ! -f '${controls}.died' ]; then`,
    `        echo 1 > '${controls}.died'`,
    `        case "$(cat '${controls}')" in`,
    '          die-INT-once) kill -s INT "$$" ;;',
    '          *) kill -s TERM "$$" ;;',
    '        esac',
    '      fi',
    '      ;;',
    '    exit128)',
    "      echo 'fatal: not a git repository' >&2",
    '      exit 128',
    '      ;;',
    '  esac',
    'fi',
    `exec '${REAL_GIT}' "$@"`,
    '',
  ].join('\n');
  writeFileSync(join(bin, 'git'), script);
  chmodSync(join(bin, 'git'), 0o755);
  return { bin, calls };
};

const callCount = (calls) =>
  existsSync(calls)
    ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).length
    : 0;

describe('a git killed by a signal while attest lists the files', () => {
  const dirs = [];
  const keep = (dir) => {
    dirs.push(dir);
    return dir;
  };
  const receiptsFile = (dir) => join(dir, '.receipts', 'receipts.json');
  const receiptsOf = (dir) =>
    JSON.parse(readFileSync(receiptsFile(dir), 'utf8'));

  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  const eventFor = () => ({
    file: A,
    names: ['a'],
    sha1: sha1(Buffer.from("it('a', () => {});\n")),
    status: 'passed',
    failing: false,
    assertions: 1,
    layers: [],
  });

  const makeRepo = () => {
    const dir = keep(realpathSync(gitRepo('attest-signal-')));
    write(dir, A, "it('a', () => {});\n");
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'a');
    write(
      dir,
      join('.receipts', 'events', 'run.jsonl'),
      `${JSON.stringify(eventFor())}\n`,
    );
    return dir;
  };

  it('a first git ls-files killed by SIGINT is started once more and the run is the same as with the real git', () => {
    const dir = makeRepo();
    const { bin } = fakeGitBin('die-INT-once');
    const retried = runCli(['collect', '--root', dir], {
      env: withFakeGit(bin),
    });
    const fresh = makeRepo();
    const real = runCli(['collect', '--root', fresh]);
    expect(retried).toEqual(real);
    expect(retried.status).toBe(0);
    expect(receiptsOf(dir).files[A].tests.map((t) => t.title)).toEqual(['a']);
  });

  it('a git killed by SIGINT on both starts prints git was stopped by SIGINT and writes no receipts', () => {
    const dir = makeRepo();
    const { bin } = fakeGitBin('die-INT-every');
    const out = runCli(['collect', '--root', dir], { env: withFakeGit(bin) });
    expect(out).toEqual({
      status: 1,
      lines: [`INVALID ${dir}: git was stopped by SIGINT`],
    });
    expect(existsSync(receiptsFile(dir))).toBe(false);
  });

  it('outside a git repository the line is still not a git repository', () => {
    const dir = keep(
      realpathSync(mkdtempSync(join(tmpdir(), 'attest-nogit-'))),
    );
    write(dir, A, "it('a', () => {});\n");
    write(
      dir,
      join('.receipts', 'events', 'run.jsonl'),
      `${JSON.stringify(eventFor())}\n`,
    );
    expect(runCli(['collect', '--root', dir])).toEqual({
      status: 1,
      lines: [`INVALID ${dir}: not a git repository`],
    });
  });

  it('a second collect with the real git after the retried run prints the same lines and keeps the same receipts', () => {
    const dir = makeRepo();
    const { bin } = fakeGitBin('die-INT-once');
    const retried = runCli(['collect', '--root', dir], {
      env: withFakeGit(bin),
    });
    const receiptsAfterRetry = readFileSync(receiptsFile(dir), 'utf8');
    const again = runCli(['collect', '--root', dir]);
    expect(again).toEqual(retried);
    expect(again.status).toBe(0);
    expect(readFileSync(receiptsFile(dir), 'utf8')).toBe(receiptsAfterRetry);
  });

  it('a git that exits 128 on ls-files is not a git repository and is started only once', () => {
    const dir = makeRepo();
    const fake = fakeGitBin('exit128');
    const out = runCli(['collect', '--root', dir], {
      env: withFakeGit(fake.bin),
    });
    expect(out).toEqual({
      status: 1,
      lines: [`INVALID ${dir}: not a git repository`],
    });
    expect(callCount(fake.calls)).toBe(1);
  });

  it('a first git ls-files killed by SIGTERM is started once more the same way', () => {
    const dir = makeRepo();
    const { bin } = fakeGitBin('die-TERM-once');
    const retried = runCli(['collect', '--root', dir], {
      env: withFakeGit(bin),
    });
    const fresh = makeRepo();
    const real = runCli(['collect', '--root', fresh]);
    expect(retried).toEqual(real);
    expect(retried.status).toBe(0);
  });

  it('the retried run lists test/a.spec.js with the same sha1 as the real git run', () => {
    const dir = makeRepo();
    const { bin } = fakeGitBin('die-INT-once');
    const fileSha = sha1(readFileSync(join(dir, A)));
    const retried = runCli(['collect', '--root', dir], {
      env: withFakeGit(bin),
    });
    expect(retried.status).toBe(0);
    const afterRetry = receiptsOf(dir).files[A];
    expect(afterRetry.tests.map((t) => t.title)).toEqual(['a']);
    expect(afterRetry.sha1).toBe(fileSha);
    const fresh = makeRepo();
    const real = runCli(['collect', '--root', fresh]);
    expect(real.status).toBe(0);
    expect(afterRetry.sha1).toBe(receiptsOf(fresh).files[A].sha1);
  });

  it('attest gate with the first git ls-files killed prints what it prints with the real git', () => {
    const dir = makeRepo();
    runCli(['collect', '--root', dir]);
    const fake = fakeGitBin('die-INT-once');
    const withKill = runCli(['gate', '--root', dir], {
      env: withFakeGit(fake.bin),
    });
    const withReal = runCli(['gate', '--root', dir]);
    const lsFilesCalls = callCount(fake.calls);
    expect({ withKill, withReal, lsFilesCalls }).toEqual({
      withKill: withReal,
      withReal,
      lsFilesCalls: 2,
    });
  });
});
