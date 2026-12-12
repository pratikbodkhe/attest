const { execFileSync, spawn, spawnSync } = require('child_process');
const { createHmac } = require('crypto');
const {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, dirname, join, relative, sep } = require('path');

jest.setTimeout(120000);

const CLI = join(__dirname, '..', 'cli.mjs');
const {
  asLines,
  fakeSwift,
  isEvent,
  records,
  stream,
  swiftRepo,
  toText,
} = require('./support/swift');
const GOOD = "module.exports = 'good';\n";
const BAD = "module.exports = 'bad';\n";
// What the fake swift plays back: the full run, and the full run with a failed #expect on adds() and
// doubles(), as test/swift-sabotage.test.js builds them from real captures.
const CLEAN = { stream: toText(stream('full')) };
const BROKEN = (() => {
  const issue = records(stream('outcomes')).find((r) =>
    isEvent(
      r,
      'issueRecorded',
      'CoreTests.Outcomes/failsCheck()/OutcomeTests.swift:24:4',
    ),
  );
  const all = records(stream('full'));
  for (const id of [
    'CoreTests.Totals/adds()/TotalsTests.swift:5:4',
    'CoreTests.doubles()/TotalsTests.swift:42:2',
  ]) {
    const ended = all.findIndex((r) => isEvent(r, 'testEnded', id));
    all.splice(ended, 0, {
      ...issue,
      payload: { ...issue.payload, testID: id },
    });
  }
  return { stream: toText(asLines(all)), exit: 1 };
})();
const SWIFT_LIMIT_MS = 60000;
const SHORT_LIMIT_MS = 20000;
// Loaded into the sabotage command (NODE_OPTIONS --require): its clock stands still and moves forward by a set
// amount the moment a file appears, so the test decides how much time has passed for a case's limit and no
// machine is too slow or too fast for it. Each move is noted with the real time it was first seen.
const CLOCK = `const fs = require('fs');
if (process.argv[2] === 'sabotage') {
  const real = Date.now.bind(Date);
  const base = real();
  const moves = JSON.parse(process.env.TEST_CLOCK_MOVES);
  const seen = new Set();
  Date.now = () => {
    let now = base;
    for (const move of moves) {
      if (!seen.has(move.file) && fs.existsSync(move.file)) {
        seen.add(move.file);
        fs.appendFileSync(process.env.TEST_CLOCK_LOG, JSON.stringify({ ...move, at: real() }) + '\\n');
        fs.writeFileSync(move.file + '.seen', '');
      }
      if (seen.has(move.file)) now += move.ms;
    }
    return now;
  };
}
`;
// Slow cases sleep SLOW_MS: two at once stay under PARALLEL_CAP_MS, one at a time take 2 x SLOW_MS or more.
const SLOW_MS = 3000;
const PARALLEL_CAP_MS = 5000;
const WORKERS_INVALID =
  'INVALID attest.json: sabotage.workers is not a whole number from 1 to 8';

// Each case command is this script: it logs when it starts and ends, where it ran and how many run
// folders sit beside its copy, to a log outside the repo, so overlap, copies and barriers are read
// from what actually ran.
const PROBE = `const fs = require('fs');
const path = require('path');
const o = JSON.parse(process.argv[2]);
const log = (event, extra) =>
  fs.appendFileSync(o.log, JSON.stringify({ event, label: o.label, pid: process.pid, t: Date.now(), ...extra }) + '\\n');
const broken = (o.files || []).some((f) => fs.readFileSync(f, 'utf8').includes("'bad'"));
let runs = null;
try {
  runs = fs.readdirSync(path.join(process.cwd(), '..', '..')).filter((n) => n.startsWith('run-')).length;
} catch {}
const key =
  'ATTEST_RECEIPT_KEY' in process.env ||
  'ATTEST_RECEIPT_KEY_FILE' in process.env ||
  fs.existsSync('key.txt') ||
  (o.keyFile ? fs.existsSync(o.keyFile) : false);
const tryRead = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};
log('start', {
  cwd: process.cwd(),
  broken,
  runs,
  key,
  gitFile: tryRead(() => fs.readFileSync('.git', 'utf8').trim()),
  modules: tryRead(() => (fs.lstatSync('node_modules').isSymbolicLink() ? fs.readlinkSync('node_modules') : 'not a link')),
});
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const end = (code, message) => {
  log('end', {});
  if (message) console.error(message);
  process.exit(code);
};
if (broken) {
  if (o.brokenSleepMs) sleep(o.brokenSleepMs);
  if (o.lock) {
    fs.chmodSync(o.lock.file, 0o444);
    fs.chmodSync(o.lock.dir, 0o555);
  }
  if (o.hostile) fs.writeFileSync(o.hostile, ${JSON.stringify(BAD)});
  if (o.rewrite) fs.writeFileSync(o.rewrite, "module.exports = 'other';\\n");
  if (o.flaky) {
    const n = (fs.existsSync(o.flaky) ? Number(fs.readFileSync(o.flaky, 'utf8')) : 0) + 1;
    fs.writeFileSync(o.flaky, String(n));
    if (n >= 2) end(0);
  }
  end(1, 'probe saw a break');
}
if (o.counter) fs.appendFileSync(o.counter, 'baseline\\n');
if (o.failAlways) end(1, 'probe fails before any change');
if (o.waitFor) {
  const until = Date.now() + 300000;
  while (!fs.existsSync(o.waitFor) && Date.now() < until) sleep(20);
}
sleep(o.sleepMs || 0);
if (o.check && fs.readFileSync(o.check, 'utf8').includes("'bad'"))
  end(1, 'the break of the other case reached this copy');
end(0);
`;

const REQUIREMENT = {
  id: 'P-1',
  requirement: 'The probe notices a break',
  tier: 'T1',
  impact: 'A broken value ships',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a wrong value',
  devops: 'none',
  tests: {
    positive: ['checks.spec.js > probe passes'],
    edge: ['checks.spec.js > probe edge'],
  },
};

// A killed process the container's init has not reaped yet is a zombie: it no longer runs.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
    });
    return ps.status === 0 && !ps.stdout.trim().startsWith('Z');
  }
};

const until = async (ready, ms = 20000) => {
  const end = Date.now() + ms;
  while (!ready() && Date.now() < end)
    await new Promise((r) => setTimeout(r, 50));
};

const git = (dir, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.email=test@example.com',
      '-c',
      'user.name=attest test',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );

const cleanEnv = () => {
  const env = { ...process.env };
  delete env.ATTEST_RECEIPT_KEY;
  delete env.ATTEST_RECEIPT_KEY_FILE;
  return env;
};

describe('sabotage runs its cases on two workers', () => {
  let dir;
  let work;
  let outside;
  let log;
  const children = new Set();

  const make = (prefix) =>
    realpathSync(mkdtempSync(join(tmpdir(), `workers-${prefix}-`)));

  const setWorkers = (workers) => {
    rmSync(join(dir, 'attest.json'), { force: true });
    if (workers !== undefined)
      writeFileSync(
        join(dir, 'attest.json'),
        JSON.stringify({ sabotage: { workers } }),
      );
  };

  const writeMap = (cases) => {
    mkdirSync(join(dir, 'sabotage'), { recursive: true });
    writeFileSync(
      join(dir, 'sabotage', 'work.json'),
      JSON.stringify({
        feature: 'work',
        requirements: [REQUIREMENT],
        cases,
      }),
    );
  };

  const probe = (o) => [
    'node',
    'probe.js',
    JSON.stringify({ log, sleepMs: 0, ...o }),
  ];

  const probeCase = (name, file, o = {}, extra = {}) => ({
    name,
    requirement: 'P-1',
    file,
    find: "'good'",
    replace: "'bad'",
    cmd: probe({ label: name, files: [file], ...o }),
    expect: 'probe saw a break',
    why: 'the probe must notice a bad value',
    ...extra,
  });

  const filler = (count = 6000) => {
    for (let d = 0; d < count / 100; d++) {
      mkdirSync(join(dir, 'filler', `d${d}`), { recursive: true });
      for (let f = 0; f < 100; f++)
        writeFileSync(
          join(dir, 'filler', `d${d}`, `f${f}.txt`),
          'x'.repeat(200),
        );
    }
  };

  const commitAll = () => {
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'add', '-A', '--', '.', ':(exclude)attest.json');
    git(dir, 'commit', '-qm', 'base');
  };

  const runCli = (
    args = [],
    { env = cleanEnv(), cwd = outside, workDir = work, watch, root = dir } = {},
  ) =>
    new Promise((resolve) => {
      const started = Date.now();
      const child = spawn(
        process.execPath,
        [CLI, 'sabotage', '--root', root, '--work', workDir, ...args],
        { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      children.add(child);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      const ticker = watch && setInterval(() => watch(child), 5);
      const guard = setTimeout(() => child.kill('SIGKILL'), 100000);
      child.on('close', (status, signal) => {
        clearInterval(ticker);
        clearTimeout(guard);
        children.delete(child);
        resolve({ status, signal, stdout, stderr, ms: Date.now() - started });
      });
    });

  const readLog = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];

  // One entry per command run: who ran, where, from when to when.
  const runsOf = () => {
    const byPid = new Map();
    for (const e of readLog()) {
      const r = byPid.get(e.pid) ?? { pid: e.pid };
      if (e.event === 'start')
        Object.assign(r, {
          label: e.label,
          cwd: e.cwd,
          start: e.t,
          broken: e.broken,
          runs: e.runs,
          key: e.key,
          gitFile: e.gitFile,
          modules: e.modules,
        });
      else r.end = e.t;
      byPid.set(e.pid, r);
    }
    return [...byPid.values()].sort((a, b) => a.start - b.start);
  };

  const of = (runs, label) => runs.filter((r) => r.label === label);
  const cwdsOf = (runs, label) => [
    ...new Set(of(runs, label).map((r) => r.cwd)),
  ];
  const overlap = (a, b) => a.start < b.end && b.start < a.end;
  const anyOverlap = (as, bs) => as.some((a) => bs.some((b) => overlap(a, b)));
  const clashesInOneCopy = (runs) =>
    runs.flatMap((a, i) =>
      runs
        .slice(i + 1)
        .filter((b) => a.cwd === b.cwd && overlap(a, b))
        .map((b) => [a.label, b.label]),
    );
  const shapeOf = (cwd) => {
    const parts = relative(work, cwd).split(sep);
    return [
      /^run-[A-Za-z0-9]{6}$/.test(parts[0]) ? 'run-*' : parts[0],
      ...parts.slice(1),
    ];
  };
  const resetLog = () => rmSync(log, { force: true });

  beforeEach(() => {
    dir = make('repo');
    work = make('work');
    outside = make('outside');
    log = join(outside, 'probe.log');
    mkdirSync(join(dir, 'src'));
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'p'])
      writeFileSync(join(dir, 'src', `${name}.js`), GOOD);
    writeFileSync(join(dir, 'probe.js'), PROBE);
    writeFileSync(
      join(dir, 'checks.spec.js'),
      "test('probe passes', () => {});\ntest('probe edge', () => {});\n",
    );
    writeFileSync(join(dir, 'jest.config.json'), '{ "transform": {} }\n');
  });

  afterEach(() => {
    if (existsSync(join(dir, 'src'))) chmodSync(join(dir, 'src'), 0o755);
    for (const child of children) child.kill('SIGKILL');
    for (const r of runsOf()) if (alive(r.pid)) process.kill(r.pid, 'SIGKILL');
    for (const path of [dir, work, outside])
      rmSync(path, { recursive: true, force: true });
  });

  const twoSlow = () => [
    probeCase('first slow', 'src/a.js', { sleepMs: SLOW_MS }),
    probeCase('second slow', 'src/b.js', { sleepMs: SLOW_MS }),
  ];
  const TWO_SLOW_LINES = '2 of 2 caught\n';

  const mixedMap = () => {
    const failing = probeCase('fails first', 'src/d.js', { failAlways: true });
    return {
      cases: [
        probeCase('caught one', 'src/a.js', { sleepMs: 300 }),
        probeCase('survives', 'src/b.js', { files: [] }),
        probeCase('outside', '../outside.js'),
        probeCase('moved', 'src/c.js', {}, { find: "'gone'" }),
        failing,
        probeCase(
          'too slow',
          'src/f.js',
          { brokenSleepMs: 10000 },
          { timeoutMs: 1000 },
        ),
        probeCase(
          'same either way',
          'src/e.js',
          { files: [] },
          { equivalent: 'the value is never read' },
        ),
        probeCase(
          'also the same',
          'src/p.js',
          { files: [] },
          { equivalent: 'the value is only logged' },
        ),
      ],
      stdout: [
        'SURVIVED: survives',
        'REFUSED: outside (file is outside the repo)',
        'ANCHOR MISSING: moved (src/c.js)',
        `BASELINE FAILED: fails first (${failing.cmd.join(' ')} fails before any change)`,
        'TIMEOUT: too slow (after 1000 ms)',
        'equivalent: same either way (the value is never read)',
        'equivalent: also the same (the value is only logged)',
        '1 of 6 caught',
        'TOO MANY EQUIVALENT: 2 of 8 cases (at most 1 in 5)',
        '',
      ].join('\n'),
    };
  };

  it('prints the same lines in the same order with one worker and with two', async () => {
    const { cases, stdout } = mixedMap();
    writeMap(cases);
    setWorkers(1);
    const one = await runCli();
    setWorkers(2);
    const two = await runCli();
    expect({
      status: one.status,
      stdout: one.stdout,
      stderr: one.stderr,
    }).toEqual({
      status: 1,
      stdout,
      stderr: '',
    });
    expect({
      status: two.status,
      stdout: two.stdout,
      stderr: two.stderr,
    }).toEqual({
      status: 1,
      stdout,
      stderr: '',
    });
  });

  it('keeps map order when a later case finishes before an earlier one', async () => {
    writeMap([
      probeCase('slow first', 'src/a.js', { sleepMs: 2000 }),
      probeCase('quick second', 'src/b.js'),
    ]);
    setWorkers(2);
    const result = await runCli();
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: '2 of 2 caught\n',
    });
    const runs = runsOf();
    const lastEnd = (label) => Math.max(...of(runs, label).map((r) => r.end));
    expect(lastEnd('quick second') < lastEnd('slow first')).toBe(true);
  });

  it('runs two slow cases at once, each in a copy of its own', async () => {
    writeMap(twoSlow());
    mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
    setWorkers(2);
    const two = await runCli();
    expect({ status: two.status, stdout: two.stdout }).toEqual({
      status: 0,
      stdout: TWO_SLOW_LINES,
    });
    expect(two.ms).toBeLessThan(PARALLEL_CAP_MS);
    const runs = runsOf();
    const first = cwdsOf(runs, 'first slow');
    const second = cwdsOf(runs, 'second slow');
    expect([first.length, second.length]).toEqual([1, 1]);
    expect(first[0] === second[0]).toBe(false);
    expect([shapeOf(first[0]), shapeOf(second[0])]).toEqual([
      ['run-*', 'copy'],
      ['run-*', 'copy'],
    ]);
    expect(anyOverlap(of(runs, 'first slow'), of(runs, 'second slow'))).toBe(
      true,
    );
    expect(clashesInOneCopy(runs)).toEqual([]);
    // Each copy has its own git folder in its own run folder, and its own link to the repo's
    // node_modules.
    const modules = realpathSync(join(dir, 'node_modules'));
    expect(
      [first[0], second[0]].map((cwd) => {
        const [r] = runs.filter((x) => x.cwd === cwd);
        return {
          git: r.gitFile === `gitdir: ${join(dirname(cwd), 'git')}`,
          modules: r.modules === modules,
        };
      }),
    ).toEqual([
      { git: true, modules: true },
      { git: true, modules: true },
    ]);
    expect(readdirSync(work)).toEqual([]);

    resetLog();
    setWorkers(1);
    const one = await runCli();
    expect(one.stdout).toBe(two.stdout);
    expect(one.status).toBe(0);
    expect(one.ms).toBeGreaterThanOrEqual(2 * SLOW_MS);

    // Two jest cases at once: each writes its report in its own run folder.
    const reports = join(outside, 'reports.jsonl');
    const reportTest = (title, file) => `test('${title}', async () => {
  const fs = require('fs');
  const at = process.argv.indexOf('--outputFile');
  fs.appendFileSync(${JSON.stringify(reports)}, JSON.stringify({ title: '${title}', cwd: process.cwd(), report: process.argv[at + 1] }) + '\\n');
  await new Promise((r) => setTimeout(r, 1000));
  expect(require('./${file}')).toBe('good');
});
`;
    writeFileSync(
      join(dir, 'reports.spec.js'),
      reportTest('reports one', 'src/c.js') +
        reportTest('reports two', 'src/d.js'),
    );
    const jestCase = (name, file, testName) => ({
      name,
      requirement: 'P-1',
      file,
      find: "'good'",
      replace: "'bad'",
      test: 'reports.spec.js',
      testName,
      why: 'the value must be good',
    });
    writeMap([
      jestCase('report one', 'src/c.js', 'reports one'),
      jestCase('report two', 'src/d.js', 'reports two'),
    ]);
    setWorkers(2);
    const jest2 = await runCli();
    expect({ status: jest2.status, stdout: jest2.stdout }).toEqual({
      status: 0,
      stdout: '2 of 2 caught\n',
    });
    const written = readFileSync(reports, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const reportOf = (title) => [
      ...new Set(
        written
          .filter((w) => w.title === title)
          .map((w) =>
            [w.report === join(dirname(w.cwd), 'report.json'), w.report].join(
              ' ',
            ),
          ),
      ),
    ];
    const [one1, two1] = [reportOf('reports one'), reportOf('reports two')];
    expect([one1.length, two1.length, one1[0] === two1[0]]).toEqual([
      1,
      1,
      false,
    ]);
    expect([one1[0].split(' ')[0], two1[0].split(' ')[0]]).toEqual([
      'true',
      'true',
    ]);
  });

  it('a case never sees the break of the case running beside it', async () => {
    writeMap([
      probeCase('writes into its copy', 'src/a.js', { hostile: 'src/b.js' }),
      probeCase('reads the other file', 'src/b.js', {
        sleepMs: 3000,
        check: 'src/b.js',
      }),
    ]);
    setWorkers(2);
    const result = await runCli();
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: '2 of 2 caught\n',
    });
    const runs = runsOf();
    const [readerBaseline] = of(runs, 'reads the other file').filter(
      (r) => !r.broken,
    );
    const hostileWrites = of(runs, 'writes into its copy').filter(
      (r) => r.broken,
    );
    expect(
      hostileWrites.some(
        (w) => w.start > readerBaseline.start && w.start < readerBaseline.end,
      ),
    ).toBe(true);
    expect(
      cwdsOf(runs, 'writes into its copy')[0] ===
        cwdsOf(runs, 'reads the other file')[0],
    ).toBe(false);
  });

  it('uses two workers when attest.json does not say', async () => {
    writeMap(twoSlow());
    setWorkers(undefined);
    const result = await runCli();
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: TWO_SLOW_LINES,
    });
    expect(result.ms).toBeLessThan(PARALLEL_CAP_MS);
    const runs = runsOf();
    expect(
      cwdsOf(runs, 'first slow')[0] === cwdsOf(runs, 'second slow')[0],
    ).toBe(false);
  });

  it('sabotage.workers 1 runs one case at a time', async () => {
    writeMap(twoSlow());
    setWorkers(1);
    const result = await runCli();
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: TWO_SLOW_LINES,
    });
    expect(result.ms).toBeGreaterThanOrEqual(2 * SLOW_MS);
    const runs = runsOf();
    expect(new Set(runs.map((r) => r.cwd)).size).toBe(1);
    expect(anyOverlap(of(runs, 'first slow'), of(runs, 'second slow'))).toBe(
      false,
    );
    expect([...new Set(runs.map((r) => r.runs))]).toEqual([1]);
  });

  it('refuses a workers value that is not a whole number from 1 to 8', async () => {
    writeMap(twoSlow());
    const seen = [];
    for (const workers of [0, 9, 1.5, '2', null])
      for (const args of [
        [],
        ['--feature', 'nobody'],
        ['--check'],
        ['--changed'],
      ]) {
        setWorkers(workers);
        const result = await runCli(args);
        seen.push({
          workers,
          args,
          status: result.status,
          stdout: result.stdout,
          work: readdirSync(work),
          ran: existsSync(log),
        });
      }
    expect(seen).toEqual(
      [0, 9, 1.5, '2', null].flatMap((workers) =>
        [[], ['--feature', 'nobody'], ['--check'], ['--changed']].map(
          (args) => ({
            workers,
            args,
            status: 1,
            stdout: `${WORKERS_INVALID}\n`,
            work: [],
            ran: false,
          }),
        ),
      ),
    );
  });

  it('accepts and uses any whole number of workers from 1 to 8', async () => {
    writeMap([
      ...twoSlow(),
      probeCase('third slow', 'src/c.js', { sleepMs: SLOW_MS }),
    ]);
    const lines = '3 of 3 caught\n';

    setWorkers(3);
    const three = await runCli();
    expect({ status: three.status, stdout: three.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
    expect(three.ms).toBeLessThan(PARALLEL_CAP_MS);
    let runs = runsOf();
    expect(new Set(runs.map((r) => r.cwd)).size).toBe(3);
    expect([...new Set(runs.map((r) => r.runs))]).toEqual([3]);

    resetLog();
    setWorkers(8);
    const eight = await runCli();
    runs = runsOf();
    expect([...new Set(runs.map((r) => r.runs))]).toEqual([3]);

    resetLog();
    setWorkers(1);
    const one = await runCli();
    expect({ status: one.status, stdout: one.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
    expect({ status: eight.status, stdout: eight.stdout }).toEqual({
      status: one.status,
      stdout: one.stdout,
    });
  });

  it('runs a shared baseline once', async () => {
    const counter = join(outside, 'baselines.txt');
    const shared = probe({
      label: 'shared',
      files: ['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js', 'src/e.js'],
      counter,
      sleepMs: 500,
    });
    const sharing = (name, file, extra) => ({
      ...probeCase(name, file, {}, extra),
      cmd: shared,
    });
    // Back to back, so a second worker would reach the shared baseline while the first still runs it.
    // The same command with another test name or with runAll is a baseline and a group of its own.
    writeMap([
      sharing('shared one', 'src/a.js'),
      sharing('shared two', 'src/b.js'),
      sharing('shared three', 'src/c.js'),
      sharing('other name', 'src/d.js', { testName: 'another test' }),
      sharing('run all', 'src/e.js', { runAll: true }),
      probeCase('apart', 'src/f.js', { sleepMs: 500 }),
    ]);
    const lines = '6 of 6 caught\n';
    const counts = [];
    for (const workers of [1, 2]) {
      rmSync(counter, { force: true });
      resetLog();
      setWorkers(workers);
      const result = await runCli();
      const runs = runsOf();
      counts.push({
        workers,
        status: result.status,
        stdout: result.stdout,
        baselines: existsSync(counter) ? readFileSync(counter, 'utf8') : '',
        sharedCopies: cwdsOf(runs, 'shared').length,
        copies: new Set(runs.map((r) => r.cwd)).size,
      });
    }
    expect(counts).toEqual([
      {
        workers: 1,
        status: 0,
        stdout: lines,
        baselines: 'baseline\nbaseline\nbaseline\n',
        sharedCopies: 1,
        copies: 1,
      },
      {
        workers: 2,
        status: 0,
        stdout: lines,
        baselines: 'baseline\nbaseline\nbaseline\n',
        sharedCopies: 2,
        copies: 2,
      },
    ]);
  });

  it('keeps cases of one group on one worker', async () => {
    const groupX = probe({
      label: 'group x',
      files: ['src/a.js', 'src/b.js', 'src/c.js'],
      sleepMs: 300,
    });
    const groupY = probe({
      label: 'group y',
      files: ['src/d.js', 'src/e.js'],
      sleepMs: 300,
    });
    const inGroup = (name, file, cmd) => ({ ...probeCase(name, file), cmd });
    // The cases of x come first, so a second worker free for work would take one of them if the
    // group were split.
    writeMap([
      inGroup('x one', 'src/a.js', groupX),
      inGroup('x two', 'src/b.js', groupX),
      inGroup('x three', 'src/c.js', groupX),
      inGroup('y one', 'src/d.js', groupY),
      inGroup('y two', 'src/e.js', groupY),
    ]);
    const lines = '5 of 5 caught\n';
    setWorkers(1);
    const one = await runCli();
    expect({ status: one.status, stdout: one.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
    resetLog();
    setWorkers(2);
    const result = await runCli();
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
    const runs = runsOf();
    const x = cwdsOf(runs, 'group x');
    const y = cwdsOf(runs, 'group y');
    expect([x.length, y.length]).toEqual([1, 1]);
    expect(x[0] === y[0]).toBe(false);
    expect(anyOverlap(of(runs, 'group x'), of(runs, 'group y'))).toBe(true);
    expect(clashesInOneCopy(runs)).toEqual([]);
  });

  it('runs an in-place case with nothing beside it', async () => {
    writeMap([
      probeCase('before', 'src/a.js', { sleepMs: 1500 }),
      probeCase('in place', 'src/p.js', { sleepMs: 1000 }, { inPlace: true }),
      probeCase('after', 'src/b.js', { sleepMs: 1500 }),
      probeCase('right after', 'src/c.js'),
    ]);
    setWorkers(2);
    commitAll();
    const result = await runCli();
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: '4 of 4 caught\n',
    });
    const runs = runsOf();
    const first = (label) => Math.min(...of(runs, label).map((r) => r.start));
    const last = (label) => Math.max(...of(runs, label).map((r) => r.end));
    expect({
      inPlaceWaitedForBefore: first('in place') >= last('before'),
      afterWaitedForInPlace: first('after') >= last('in place'),
      rightAfterWaitedForInPlace: first('right after') >= last('in place'),
    }).toEqual({
      inPlaceWaitedForBefore: true,
      afterWaitedForInPlace: true,
      rightAfterWaitedForInPlace: true,
    });
    expect(readFileSync(join(dir, 'src', 'p.js'), 'utf8')).toBe(GOOD);
  });

  it('stops at a failed restore and prints nothing for later cases', async () => {
    // Two real ways a restore fails: the command leaves the file changed, or it locks the file and its
    // folder so attest cannot write it back (as any user but root).
    const variants = {
      changed: {
        probe: { rewrite: 'src/p.js' },
        line: 'INVALID: in place (src/p.js changed while the case ran)',
      },
      locked: {
        probe: { lock: { dir: 'src', file: 'src/p.js' } },
        line: 'RESTORE FAILED: in place (src/p.js differs from the original)',
      },
    };
    const mapOf = (variant) => [
      probeCase('first', 'src/a.js'),
      probeCase('in place', 'src/p.js', variants[variant].probe, {
        inPlace: true,
      }),
      probeCase('later', 'src/b.js'),
      probeCase('latest', 'src/c.js'),
    ];
    writeMap(mapOf('changed'));
    commitAll();
    const seen = [];
    for (const variant of Object.keys(variants))
      for (const workers of [2, 1]) {
        chmodSync(join(dir, 'src'), 0o755);
        chmodSync(join(dir, 'src', 'p.js'), 0o644);
        git(dir, 'checkout', '-q', '--', 'src/p.js');
        rmSync(join(dir, '.receipts'), { recursive: true, force: true });
        resetLog();
        writeMap(mapOf(variant));
        setWorkers(workers);
        const result = await runCli();
        const file = join(dir, '.receipts', 'sabotage.json');
        seen.push({
          variant,
          workers,
          status: result.status,
          stdout: result.stdout,
          saved: existsSync(file)
            ? JSON.parse(readFileSync(file, 'utf8')).cases.map((c) => [
                c.feature,
                c.name,
                c.verdict,
              ])
            : null,
          // A later case would run against a repository that may still hold the break: none may start.
          started: [...new Set(runsOf().map((r) => r.label))].sort(),
        });
      }
    chmodSync(join(dir, 'src'), 0o755);
    expect(seen).toEqual(
      Object.keys(variants).flatMap((variant) =>
        [2, 1].map((workers) => ({
          variant,
          workers,
          status: 1,
          stdout: `${variants[variant].line}\n1 of 2 caught\n`,
          saved: [['work', 'first', 'caught']],
          started: ['first', 'in place'],
        })),
      ),
    );
  });

  it('R:quiet-caught: a run stopped with Ctrl-C after one caught case and one survivor prints only the SURVIVED line and exits 1', async () => {
    writeMap([
      probeCase('quick one', 'src/a.js'),
      probeCase('quiet survivor', 'src/b.js', { files: [] }),
      probeCase('slow two', 'src/c.js', { sleepMs: 60000 }),
    ]);
    setWorkers(1);
    let stopped = false;
    const result = await runCli([], {
      watch: (child) => {
        if (stopped) return;
        if (runsOf().some((r) => r.label === 'slow two' && !r.broken)) {
          stopped = true;
          child.kill('SIGINT');
        }
      },
    });
    expect({
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
    }).toEqual({
      status: 1,
      signal: null,
      stdout: 'SURVIVED: quiet survivor\n',
    });
    expect(existsSync(join(dir, '.receipts', 'sabotage.json'))).toBe(false);
  });

  it('R:quiet-caught: a run stopped with Ctrl-C after one caught case prints nothing and exits 1', async () => {
    writeMap([
      probeCase('quick one', 'src/a.js'),
      probeCase('slow two', 'src/b.js', { sleepMs: 60000 }),
    ]);
    setWorkers(1);
    let stopped = false;
    const result = await runCli([], {
      watch: (child) => {
        if (stopped) return;
        if (runsOf().some((r) => r.label === 'slow two' && !r.broken)) {
          stopped = true;
          child.kill('SIGINT');
        }
      },
    });
    expect({
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
    }).toEqual({ status: 1, signal: null, stdout: '' });
    expect(existsSync(join(dir, '.receipts', 'sabotage.json'))).toBe(false);
  });

  it('Ctrl-C stops both workers, removes both copies and exits 1', async () => {
    writeMap([
      probeCase('quick one', 'src/a.js'),
      probeCase('slow two', 'src/b.js', { sleepMs: 60000 }),
      probeCase('quick three', 'src/c.js'),
      probeCase('slow four', 'src/d.js', { sleepMs: 60000 }),
    ]);
    setWorkers(undefined);
    mkdirSync(join(dir, '.receipts'));
    const before =
      '{"cases":[{"feature":"work","name":"old","verdict":"caught"}]}';
    writeFileSync(join(dir, '.receipts', 'sabotage.json'), before);
    let stoppedWith = null;
    const giveUp = Date.now() + 15000;
    const result = await runCli([], {
      watch: (child) => {
        if (stoppedWith) return;
        const slow = runsOf()
          .filter((r) => r.label.startsWith('slow') && !r.broken)
          .map((r) => r.label);
        if (slow.length === 2 || Date.now() > giveUp) {
          stoppedWith = slow;
          child.kill('SIGINT');
        }
      },
    });
    expect(stoppedWith).toEqual(['slow two', 'slow four']);
    expect({
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
    }).toEqual({ status: 1, signal: null, stdout: '' });
    const pids = runsOf()
      .filter((r) => r.label.startsWith('slow'))
      .map((r) => r.pid);
    await until(() => !pids.some(alive));
    expect(pids.filter(alive)).toEqual([]);
    expect(readdirSync(work)).toEqual([]);
    expect(readFileSync(join(dir, '.receipts', 'sabotage.json'), 'utf8')).toBe(
      before,
    );

    // Stopped while an in-place case holds its break in the real file: the file is put back.
    writeMap([
      probeCase('quick one', 'src/a.js'),
      probeCase(
        'in place',
        'src/p.js',
        { brokenSleepMs: 60000 },
        { inPlace: true },
      ),
      probeCase('later', 'src/b.js'),
    ]);
    commitAll();
    resetLog();
    let brokenAtStop = null;
    const inPlace = await runCli([], {
      watch: (child) => {
        if (brokenAtStop !== null) return;
        if (of(runsOf(), 'in place').some((r) => r.broken)) {
          brokenAtStop = readFileSync(join(dir, 'src', 'p.js'), 'utf8');
          child.kill('SIGINT');
        }
      },
    });
    expect(brokenAtStop).toBe(BAD);
    expect({
      status: inPlace.status,
      signal: inPlace.signal,
      stdout: inPlace.stdout,
    }).toEqual({ status: 1, signal: null, stdout: '' });
    expect(readFileSync(join(dir, 'src', 'p.js'), 'utf8')).toBe(GOOD);
    const inPlacePids = of(runsOf(), 'in place').map((r) => r.pid);
    await until(() => !inPlacePids.some(alive));
    expect(inPlacePids.filter(alive)).toEqual([]);
    expect(readdirSync(work)).toEqual([]);
    expect(readFileSync(join(dir, '.receipts', 'sabotage.json'), 'utf8')).toBe(
      before,
    );
  });

  it('Ctrl-C while the copies are made leaves nothing behind', async () => {
    filler();
    writeMap(twoSlow());
    setWorkers(undefined);
    // After the copies sabotage starts git in each one. This git, first on the PATH, notes each such start, so
    // the note shows a run that went on past the copies, however fast its cases are stopped afterwards.
    const bin = join(outside, 'bin');
    const gitStarts = join(outside, 'git-starts.log');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" init "*) echo "$*" >> "$GIT_STARTS" ;; esac\nexec ${JSON.stringify(execFileSync('which', ['git'], { encoding: 'utf8' }).trim())} "$@"\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const entries = (path) =>
      existsSync(path)
        ? readdirSync(path, { recursive: true, withFileTypes: true }).length
        : 0;
    let sent = false;
    const result = await runCli([], {
      env: {
        ...cleanEnv(),
        PATH: `${bin}:${process.env.PATH}`,
        GIT_STARTS: gitStarts,
      },
      watch: (child) => {
        if (sent) return;
        if (!readdirSync(work).some((n) => existsSync(join(work, n, 'copy'))))
          return;
        // Sabotage is frozen while the test looks, so what it sees cannot change before the signal is sent: the
        // signal goes out only while the last copy is proven unfinished (the second copy still smaller than the first).
        child.kill('SIGSTOP');
        while (
          !execFileSync('ps', ['-o', 'state=', '-p', String(child.pid)], {
            encoding: 'utf8',
          }).startsWith('T')
        );
        const copies = readdirSync(work).map((n) =>
          entries(join(work, n, 'copy')),
        );
        sent =
          copies.length === 2 && copies[0] === copies[1]
            ? 'the copies were finished before the test could send Ctrl-C'
            : true;
        if (sent === true) child.kill('SIGINT');
        child.kill('SIGCONT');
      },
    });
    expect(sent).toBe(true);
    expect({
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      gitStarts: existsSync(gitStarts) ? readFileSync(gitStarts, 'utf8') : '',
    }).toEqual({ status: 1, signal: null, stdout: '', gitStarts: '' });
    expect(readdirSync(work)).toEqual([]);
    expect(existsSync(log)).toBe(false);
  });

  it('a copy that cannot be made stops the run before any case', async () => {
    // The copy path is longer than the repo path, so a folder deep in the repo has a copy path past the
    // platform's path limit (1024 bytes on macOS, 4096 on Linux, read from getconf): the copy fails for
    // real, with no test hook.
    const limit =
      Number(
        spawnSync('getconf', ['PATH_MAX', '/'], { encoding: 'utf8' }).stdout,
      ) || { darwin: 1024, linux: 4096 }[process.platform];
    const deep = ['deep'];
    const length = () => Buffer.byteLength(join(dir, ...deep));
    while (length() + 101 < limit - 8) deep.push('a'.repeat(100));
    deep.push('b'.repeat(limit - 8 - length() - 1));
    mkdirSync(join(dir, ...deep), { recursive: true });
    const longWork = join(work, 'w'.repeat(200));
    mkdirSync(longWork);
    writeMap(twoSlow());
    setWorkers(undefined);
    const result = await runCli([], { workDir: longWork });
    const failedAt = deep
      .map(
        (_, k) =>
          `${longWork}/run-XXXXXX/copy/${deep.slice(0, k + 1).join('/')}`,
      )
      .find((p) => Buffer.byteLength(p) >= limit);
    expect({
      status: result.status,
      stdout: result.stdout.replace(
        /\/run-[A-Za-z0-9]{6}\/copy\//g,
        '/run-XXXXXX/copy/',
      ),
    }).toEqual({
      status: 1,
      stdout: `FAILED sabotage: could not copy the repo: ENAMETOOLONG: name too long, mkdir '${failedAt}'\n`,
    });
    expect(existsSync(log)).toBe(false);
    expect(readdirSync(longWork)).toEqual([]);
  });

  it('writes the same results file with one worker and with two', async () => {
    const { cases, stdout } = mixedMap();
    writeMap(cases);
    const env = { ...cleanEnv(), ATTEST_RECEIPT_KEY: 'results-key' };
    const file = join(dir, '.receipts', 'sabotage.json');
    const results = [];
    for (const workers of [1, 2]) {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      setWorkers(workers);
      const result = await runCli([], { env });
      results.push({
        workers,
        stdout: result.stdout,
        file: existsSync(file) ? readFileSync(file, 'utf8') : null,
      });
    }
    expect(results.map((r) => [r.workers, r.stdout])).toEqual([
      [1, stdout],
      [2, stdout],
    ]);
    expect(results[1].file).toBe(results[0].file);
    const saved = JSON.parse(results[1].file);
    expect(saved.cases.map((c) => [c.name, c.verdict])).toEqual([
      ['caught one', 'caught'],
      ['survives', 'survived'],
      ['outside', 'refused'],
      ['moved', 'anchor'],
      ['fails first', 'baseline'],
      ['too slow', 'timeout'],
      ['same either way', 'equivalent'],
      ['also the same', 'equivalent'],
    ]);
    expect(saved.sig).toBe(
      createHmac('sha256', 'results-key')
        .update(JSON.stringify(saved.cases))
        .digest('hex'),
    );
  });

  it('--changed picks the same cases with two workers', async () => {
    writeMap([
      probeCase('unchanged', 'src/a.js'),
      probeCase('code changed', 'src/b.js', { sleepMs: 500 }),
      probeCase('also changed', 'src/c.js', { sleepMs: 500 }),
    ]);
    commitAll();
    writeFileSync(join(dir, 'src', 'b.js'), `${GOOD}// touched\n`);
    writeFileSync(join(dir, 'src', 'c.js'), `${GOOD}// touched\n`);
    const file = join(dir, '.receipts', 'sabotage.json');
    const runs = [];
    for (const workers of [1, 2]) {
      rmSync(join(dir, '.receipts'), { recursive: true, force: true });
      setWorkers(workers);
      const result = await runCli(['--changed', 'main']);
      runs.push({
        status: result.status,
        stdout: result.stdout,
        results: existsSync(file) ? readFileSync(file, 'utf8') : null,
      });
    }
    expect(runs[0].stdout).toBe('2 of 2 caught\n');
    expect(runs[1]).toEqual(runs[0]);
    expect(JSON.parse(runs[1].results).cases.map((c) => c.name)).toEqual([
      'code changed',
      'also changed',
    ]);
  });

  it('a flaky test is FLAKY on two workers too', async () => {
    const counter = join(outside, 'flaky-runs.txt');
    writeMap([
      probeCase('flaky', 'src/a.js', { flaky: counter }),
      probeCase('steady', 'src/b.js', { sleepMs: 1000 }),
    ]);
    const seen = [];
    for (const workers of [1, 2]) {
      rmSync(counter, { force: true });
      resetLog();
      setWorkers(workers);
      const result = await runCli();
      seen.push({
        workers,
        status: result.status,
        stdout: result.stdout,
        copies: new Set(runsOf().map((r) => r.cwd)).size,
      });
    }
    const stdout =
      'FLAKY: flaky (failed once, then passed on the same broken code)\n1 of 2 caught\n';
    expect(seen).toEqual([
      { workers: 1, status: 1, stdout, copies: 1 },
      { workers: 2, status: 1, stdout, copies: 2 },
    ]);
  });

  it('reads the key once before any copy and signs the results', async () => {
    const keyFile = join(dir, 'key.txt');
    writeFileSync(keyFile, 'signing-key\n');
    writeMap([
      probeCase('first', 'src/a.js', { keyFile, sleepMs: 500 }),
      probeCase('second', 'src/b.js', { keyFile, sleepMs: 500 }),
    ]);
    setWorkers(undefined);
    const result = await runCli([], {
      env: { ...cleanEnv(), ATTEST_RECEIPT_KEY_FILE: keyFile },
    });
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: '2 of 2 caught\n',
    });
    const runs = runsOf();
    expect(new Set(runs.map((r) => r.cwd)).size).toBe(2);
    expect(runs.filter((r) => r.key).map((r) => r.label)).toEqual([]);
    expect(existsSync(keyFile)).toBe(false);
    const saved = JSON.parse(
      readFileSync(join(dir, '.receipts', 'sabotage.json'), 'utf8'),
    );
    expect(saved.cases.map((c) => [c.name, c.verdict])).toEqual([
      ['first', 'caught'],
      ['second', 'caught'],
    ]);
    expect(saved.sig).toBe(
      createHmac('sha256', 'signing-key')
        .update(JSON.stringify(saved.cases))
        .digest('hex'),
    );
  });

  it('run with --root from another folder makes and removes both copies under the work folder', async () => {
    const elsewhere = join(outside, 'elsewhere');
    const otherWork = join(outside, 'other-work');
    mkdirSync(elsewhere);
    mkdirSync(otherWork);
    writeMap([
      probeCase('first', 'src/a.js', { sleepMs: 1000 }),
      probeCase('second', 'src/b.js', { sleepMs: 1000 }),
    ]);
    setWorkers(undefined);
    const two = await runCli([], { cwd: elsewhere, workDir: otherWork });
    const lines = '2 of 2 caught\n';
    expect({ status: two.status, stdout: two.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
    const runs = runsOf();
    const copies = [...new Set(runs.map((r) => r.cwd))];
    expect(
      copies.map((cwd) => [
        dirname(dirname(cwd)) === otherWork,
        /^run-[A-Za-z0-9]{6}$/.test(basename(dirname(cwd))),
        basename(cwd),
      ]),
    ).toEqual([
      [true, true, 'copy'],
      [true, true, 'copy'],
    ]);
    expect(readdirSync(otherWork)).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(readdirSync(work)).toEqual([]);

    resetLog();
    setWorkers(1);
    const one = await runCli([], { cwd: elsewhere, workDir: otherWork });
    expect({ status: one.status, stdout: one.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
  });

  it('every worker tests the same files', async () => {
    filler();
    writeMap([
      probeCase('first', 'src/a.js', { sleepMs: 500 }),
      probeCase('second', 'src/b.js', { sleepMs: 500 }),
    ]);
    setWorkers(undefined);
    const repoFile = join(dir, 'src', 'b.js');
    let edited = false;
    const two = await runCli([], {
      watch: () => {
        if (edited) return;
        for (const name of readdirSync(work)) {
          const copied = join(work, name, 'copy', 'src', 'b.js');
          if (existsSync(copied) && readFileSync(copied, 'utf8') === GOOD) {
            writeFileSync(repoFile, "module.exports = 'edited';\n");
            edited = true;
            return;
          }
        }
      },
    });
    const lines = '2 of 2 caught\n';
    expect(edited).toBe(true);
    expect({ status: two.status, stdout: two.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
    expect(new Set(runsOf().map((r) => r.cwd)).size).toBe(2);

    writeFileSync(repoFile, GOOD);
    setWorkers(1);
    const one = await runCli();
    expect({ status: one.status, stdout: one.stdout }).toEqual({
      status: 0,
      stdout: lines,
    });
  });

  it("a case's time limit starts when the case starts", async () => {
    // limited two waits for a worker longer than its whole limit: limited one is held until that much time has
    // passed since it started, and long work is held until limited two has started, so limited two finds no
    // other worker. A limit counted from the start of the run has then run out before limited two starts.
    const LIMIT_MS = 8000;
    const waited = join(outside, 'waited-a-limit');
    const secondStarted = join(outside, 'limited-two-started');
    writeMap([
      probeCase('long work', 'src/a.js', { waitFor: secondStarted }),
      probeCase(
        'limited one',
        'src/b.js',
        { waitFor: waited },
        { timeoutMs: 120000 },
      ),
      probeCase('limited two', 'src/c.js', {}, { timeoutMs: LIMIT_MS }),
    ]);
    setWorkers(2);
    const result = await runCli([], {
      watch: () => {
        const runs = runsOf();
        const [one] = of(runs, 'limited one');
        if (one && Date.now() - one.start > LIMIT_MS + 500)
          writeFileSync(waited, '');
        if (of(runs, 'limited two').length) writeFileSync(secondStarted, '');
      },
    });
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: '3 of 3 caught\n',
    });
    const runs = runsOf();
    const first = (label) => Math.min(...of(runs, label).map((r) => r.start));
    const last = (label) => Math.max(...of(runs, label).map((r) => r.end));
    expect({
      secondWaitedForAWorker:
        first('limited two') >= last('limited one') &&
        first('limited two') - first('limited one') > LIMIT_MS,
      ranBesideTheLongWork: anyOverlap(
        of(runs, 'long work'),
        of(runs, 'limited one'),
      ),
    }).toEqual({ secondWaitedForAWorker: true, ranBesideTheLongWork: true });

    // A Swift case's limit is one budget for its baseline and both broken runs. Two Swift cases of one
    // package run one after the other on one worker. When the first ends, sabotage's clock moves on by more
    // than one limit; the other worker then starts a case with a short limit while the second Swift case is
    // held in its second run, and the clock moves on by more than that short limit. A budget set once per
    // worker, or one shared by the workers, times the second Swift case out.
    const fake = fakeSwift();
    const swiftDir = swiftRepo({ '.': 'core' });
    try {
      writeFileSync(join(swiftDir, 'probe.js'), PROBE);
      writeFileSync(
        join(swiftDir, 'checks.spec.js'),
        "test('probe passes', () => {});\ntest('probe edge', () => {});\n",
      );
      for (const name of ['a', 'b'])
        writeFileSync(join(swiftDir, `${name}.js`), GOOD);
      const swiftCase = (name, find, replace, testName) => ({
        name,
        requirement: 'P-1',
        file: 'Sources/Core/Totals.swift',
        find,
        replace,
        test: 'Tests/CoreTests/TotalsTests.swift',
        testName,
        timeoutMs: SWIFT_LIMIT_MS,
        why: 'a wrong total',
      });
      // quick start ends as soon as the first Swift case has ended, so short limit starts during the
      // second Swift case whatever the speed of the machine.
      const ended = (i) => join(outside, `swift-run-${i}`);
      const shortStarted = join(outside, 'short-limit-started');
      const clockLog = join(outside, 'clock.log');
      writeFileSync(join(outside, 'clock.js'), CLOCK);
      mkdirSync(join(swiftDir, 'sabotage'));
      writeFileSync(
        join(swiftDir, 'sabotage', 'work.json'),
        JSON.stringify({
          feature: 'work',
          requirements: [REQUIREMENT],
          cases: [
            swiftCase('adds is broken', 'a + b', 'a - b', 'Totals > adds()'),
            probeCase('quick start', 'a.js', { waitFor: ended(2) }),
            swiftCase('doubling is broken', 'a * 2', 'a * 3', 'doubles()'),
            probeCase(
              'short limit',
              'b.js',
              { counter: shortStarted },
              { timeoutMs: SHORT_LIMIT_MS },
            ),
          ],
        }),
      );
      writeFileSync(
        join(swiftDir, 'attest.json'),
        JSON.stringify({ sabotage: { workers: 2 } }),
      );
      fake.set({
        honorFilter: true,
        steps: [CLEAN, BROKEN, BROKEN, CLEAN, BROKEN, BROKEN].map(
          (step, i) => ({
            ...step,
            waitFor: i === 4 ? `${shortStarted}.seen` : undefined,
            edits: [{ path: ended(i), content: '' }],
          }),
        ),
      });
      resetLog();
      const swift = await runCli([], {
        root: swiftDir,
        env: {
          ...cleanEnv(),
          ...fake.env,
          NODE_OPTIONS: `--require ${join(outside, 'clock.js')}`,
          TEST_CLOCK_MOVES: JSON.stringify([
            { file: ended(2), ms: SWIFT_LIMIT_MS + 1 },
            { file: shortStarted, ms: SHORT_LIMIT_MS + 1 },
          ]),
          TEST_CLOCK_LOG: clockLog,
        },
      });
      const calls = fake.testCalls();
      expect({
        status: swift.status,
        stdout: swift.stdout,
        swiftTestRuns: calls.length,
        swiftInOneCopy: new Set(calls.map((c) => c.cwd)).size,
      }).toEqual({
        status: 0,
        stdout: '4 of 4 caught\n',
        swiftTestRuns: 6,
        swiftInOneCopy: 1,
      });
      // The arrangement only proves something when the clock moved on by more than one limit between the
      // two Swift cases, and by more than the short limit after the short-limit case started, before the
      // last run of the second Swift case.
      const end = [0, 1, 2, 3, 4, 5].map((i) => statSync(ended(i)).mtimeMs);
      const [shortLimit] = of(runsOf(), 'short limit');
      const moved = readFileSync(clockLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect({
        bothOutlastOneLimit:
          moved[0].file === ended(2) &&
          moved[0].ms > SWIFT_LIMIT_MS &&
          moved[0].at <= end[3],
        shortLimitBesideSecondSwiftCase:
          shortLimit.start > end[2] &&
          shortLimit.start < end[4] &&
          moved[1].file === shortStarted &&
          moved[1].ms > SHORT_LIMIT_MS &&
          moved[1].at <= end[4],
      }).toEqual({
        bothOutlastOneLimit: true,
        shortLimitBesideSecondSwiftCase: true,
      });
    } finally {
      fake.cleanup();
      rmSync(swiftDir, { recursive: true, force: true });
    }
  }, 300000);

  it('an error in one worker stops the other and leaves nothing behind', async () => {
    // jest cannot write its report over a folder, and attest then fails reading that report: a real
    // error inside a case run, with no hook in attest.
    writeFileSync(
      join(dir, 'boom.spec.js'),
      `const fs = require('fs');
const path = require('path');
test('writes its report', async () => {
  const end = Date.now() + 4000;
  const started = () => fs.existsSync(${JSON.stringify(log)}) && fs.readFileSync(${JSON.stringify(log)}, 'utf8').includes('"label":"slow"');
  while (!started() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  fs.mkdirSync(path.join(__dirname, '..', 'report.json'));
  expect(require('./src/f.js')).toBe('good');
}, 20000);
`,
    );
    writeMap([
      {
        name: 'report is a folder',
        requirement: 'P-1',
        file: 'src/f.js',
        find: "'good'",
        replace: "'bad'",
        test: 'boom.spec.js',
        testName: 'writes its report',
        why: 'the value must be good',
      },
      probeCase('slow', 'src/a.js', { sleepMs: 60000 }),
    ]);
    mkdirSync(join(dir, '.receipts'));
    const before =
      '{"cases":[{"feature":"work","name":"old","verdict":"caught"}]}';
    writeFileSync(join(dir, '.receipts', 'sabotage.json'), before);
    const failedLine =
      'FAILED sabotage: EISDIR: illegal operation on a directory, read\n';

    setWorkers(undefined);
    const two = await runCli();
    expect({ status: two.status, stdout: two.stdout }).toEqual({
      status: 1,
      stdout: failedLine,
    });
    const slow = of(runsOf(), 'slow');
    expect(slow.length).toBe(1);
    await until(() => !alive(slow[0].pid));
    expect(alive(slow[0].pid)).toBe(false);
    expect(two.ms).toBeLessThan(30000);
    expect(readdirSync(work).filter((n) => n.startsWith('run-'))).toEqual([]);
    expect(readFileSync(join(dir, '.receipts', 'sabotage.json'), 'utf8')).toBe(
      before,
    );

    resetLog();
    setWorkers(1);
    const one = await runCli();
    expect({ status: one.status, stdout: one.stdout }).toEqual({
      status: 1,
      stdout: failedLine,
    });

    // Two cases that both make attest throw, with different lines. The earlier case in map order
    // throws later in time: the run still ends with its error, as one worker does.
    writeFileSync(
      join(dir, 'late.spec.js'),
      `const fs = require('fs');
const path = require('path');
test('turns its report into a folder late', async () => {
  await new Promise((r) => setTimeout(r, 2500));
  fs.mkdirSync(path.join(__dirname, '..', 'report.json'));
  expect(require('./src/e.js')).toBe('good');
}, 20000);
`,
    );
    writeFileSync(
      join(dir, 'early.spec.js'),
      `const fs = require('fs');
const path = require('path');
test('locks its report early', () => {
  const report = path.join(__dirname, '..', 'report.json');
  fs.writeFileSync(report, '');
  fs.chmodSync(report, 0);
  expect(require('./src/d.js')).toBe('good');
});
`,
    );
    const jestCase = (name, file, test, testName) => ({
      name,
      requirement: 'P-1',
      file,
      find: "'good'",
      replace: "'bad'",
      test,
      testName,
      why: 'the value must be good',
    });
    writeMap([
      jestCase(
        'folder comes late',
        'src/e.js',
        'late.spec.js',
        'turns its report into a folder late',
      ),
      jestCase(
        'locked comes early',
        'src/d.js',
        'early.spec.js',
        'locks its report early',
      ),
    ]);
    const both = [];
    for (const workers of [1, 2]) {
      setWorkers(workers);
      const result = await runCli();
      both.push({
        workers,
        status: result.status,
        stdout: result.stdout,
        runFolders: readdirSync(work).filter((n) => n.startsWith('run-')),
      });
    }
    expect(both).toEqual(
      [1, 2].map((workers) => ({
        workers,
        status: 1,
        stdout: failedLine,
        runFolders: [],
      })),
    );
    expect(readFileSync(join(dir, '.receipts', 'sabotage.json'), 'utf8')).toBe(
      before,
    );
  });
});
