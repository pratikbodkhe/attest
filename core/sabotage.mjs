import { spawn, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'path';
import { fileURLToPath } from 'url';
import { NOTHING_RAN as PYTEST_NOTHING_RAN } from './pytest.mjs';
import {
  canRunPytest,
  isNamed,
  isPytest,
  nameParts,
  pythonOf,
  pytestBaseline,
  pytestInvalid,
  pytestPackage,
  pytestTestCode,
  pytestVerdict,
} from './pytest-proof.mjs';
import receipts from './receipts.cjs';
import {
  NOTHING_RAN,
  inSupport,
  supportFiles,
  swiftPackage,
} from './swift.mjs';
import { carries, functionForm, marksIn, testTitles } from './ids.mjs';
import { testFilesWhere } from './spec.mjs';
import { testsNamed } from './proof.mjs';
import { inside, invalid, isObject, readJson } from './util.mjs';
import { isGradle, isJunitCase, isJunitTestCode } from './junit.mjs';

const KINDS = [
  'positive',
  'edge',
  'negative',
  'persistence',
  'failure',
  'database',
  'abuse',
  'config',
  'journey',
];
const KINDS_BY_TIER = { T1: 2, T2: 3, T3: 6, T4: 9 };
const FIELDS = ['impact', 'blastRadius', 'security', 'ui', 'devops'];
const JEST_TIMEOUT_MS = 300000;
const SWIFT_TIMEOUT_MS = 900000;
const EQUIVALENT_SHARE = 5;
const ALWAYS_SKIPPED = ['.git', 'node_modules'];
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A map ref names a test by its title as written, after any rows; a run names a table test by the title jest
 * prints. Which row a name picks is settled by the run, against the tests jest reports. */
function testExists(root, ref, { printed = false } = {}) {
  const [file, ...name] = ref.split(' > ');
  const path = join(root, file);
  if (!existsSync(path)) return false;
  if (!name.length) return /\.(ya?ml|sql)$/.test(file);
  if (['.swift', '.py', '.kt', '.java'].some((ext) => file.endsWith(ext)))
    return true;
  const titles = name.map((_, i) => name.slice(i).join(' > '));
  return testTitles(readFileSync(path, 'utf8')).some((t) =>
    titles.some(
      (title) =>
        t.title === title ||
        (printed &&
          t.table &&
          t.title.replace(/%[sdifjop#]/g, '').trim() &&
          new RegExp(
            `^${t.title
              .split(/%[sdifjop#]/)
              .map(escapeRegExp)
              .join('.+?')}$`,
          ).test(title)),
    ),
  );
}

/** Map errors and pending proofs for one feature, in the order a reader goes through the map. */
function checkMap(root, feature) {
  const errors = [];
  const pending = [];
  const ids = new Set();
  for (const req of feature.requirements ?? []) {
    ids.add(req.id);
    const where = `MAP: ${feature.feature} ${req.id}`;
    const missingFields = FIELDS.filter(
      (field) => !String(req[field] ?? '').trim(),
    );
    if (missingFields.length)
      errors.push(`${where}: missing ${missingFields.join(', ')}`);
    const required = KINDS.slice(0, KINDS_BY_TIER[req.tier] ?? KINDS.length);
    if (!(req.tier in KINDS_BY_TIER))
      errors.push(`${where}: tier must be T1, T2, T3 or T4`);
    const tests = req.tests ?? {};
    const missingKinds = required.filter(
      (kind) =>
        !tests[kind] || (Array.isArray(tests[kind]) && !tests[kind].length),
    );
    if (missingKinds.length)
      errors.push(`${where}: missing ${missingKinds.join(', ')}`);
    for (const kind of KINDS) {
      const proof = tests[kind];
      if (!proof) continue;
      if (Array.isArray(proof)) {
        for (const ref of proof)
          if (!testExists(root, ref))
            errors.push(`${where} ${kind}: test not found: ${ref}`);
      } else if (/^[A-Z]+-\d+$/.test(proof.pending ?? '')) {
        pending.push(
          `pending: ${feature.feature} ${req.id} ${kind} (${proof.pending})`,
        );
      } else {
        errors.push(
          `${where} ${kind}: needs a list of tests or { "pending": "<card>" }`,
        );
      }
    }
    if (!feature.cases.some((c) => c.requirement === req.id))
      errors.push(`${where}: no sabotage case`);
  }
  for (const c of feature.cases) {
    const why =
      c.mapError ??
      (feature.requirements &&
        !ids.has(c.requirement) &&
        `unknown requirement ${c.requirement}`);
    if (why) errors.push(`MAP: ${feature.feature} case ${c.name}: ${why}`);
  }
  return { errors, pending };
}

/** The real path of a file or, while it does not exist, of its nearest folder that does. */
function realTarget(path) {
  return existsSync(path)
    ? realpathSync(path)
    : join(realTarget(dirname(path)), basename(path));
}

// A test file is never the code a case breaks: breaking the test makes it fail without proving
// anything about the code it guards.
const TEST_FILE = /(^|\/)(__tests__|__mocks__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
function breaksATest(c, testFiles, guardRoots = []) {
  const file = (c.file ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  return (
    file === c.test ||
    testFiles.has(file) ||
    TEST_FILE.test(file) ||
    guardRoots.some(
      (r) => file === r || file.startsWith(`${r.replace(/\/$/, '')}/`),
    )
  );
}

function refusal(root, c, testFiles = new Set(), guardRoots = []) {
  const target = resolve(root, c.file ?? '');
  if (
    !c.file ||
    isAbsolute(c.file) ||
    !target.startsWith(root + sep) ||
    c.file.split(/[\\/]/).includes('node_modules')
  )
    return 'file is outside the repo';
  // The copy keeps links as links, so writing through one would reach the real file.
  if (realTarget(target) !== target) return 'file is a link';
  if (
    c.cmd !== undefined &&
    !(
      Array.isArray(c.cmd) &&
      c.cmd.length &&
      c.cmd.every((a) => typeof a === 'string')
    )
  ) {
    return 'cmd must be a list of arguments';
  }
  if (isPytest(c) && pytestTestCode(c.file)) return 'the break is in test code';
  if (breaksATest(c, testFiles, guardRoots))
    return 'file is a test: break the code it checks, not the test';
  if (isJunitCase(c)) {
    if (!isGradle(c.cmd ?? []))
      return 'a JUnit case needs a cmd that runs Gradle, such as ./gradlew test';
    if (!c.testName)
      return 'a JUnit case needs the name of the test that must fail';
    if (c.inPlace)
      return 'a JUnit case runs in the copy, so inPlace does not work';
    if (isJunitTestCode(c.file)) return 'the break is in test code';
  }
  if (c.cmd === undefined && !c.test) return 'needs a test or a cmd';
  if (c.cmd === undefined && !c.testName)
    return 'a jest case needs the name of the test that must fail';
  if (c.cmd !== undefined && !c.expect)
    return 'a cmd needs the message it must fail with';
  if (c.inPlace !== undefined && typeof c.inPlace !== 'boolean')
    return 'inPlace must be true or false';
  if (c.inPlace === true && c.cmd === undefined) return 'inPlace needs a cmd';
  if (
    c.inPlace === true &&
    (process.env.ATTEST_PLATFORM ?? process.platform) === 'win32'
  )
    return 'inPlace runs on macOS and Linux only';
  if (c.settleMs !== undefined) {
    if (c.inPlace !== true) return 'settleMs needs inPlace';
    if (!Number.isInteger(c.settleMs) || c.settleMs < 0)
      return 'settleMs must be a whole number of milliseconds';
  }
  return null;
}

// Whitespace is loose, so a formatter rewrapping the code keeps the case alive.
// In bytes (latin1), only ASCII whitespace is loose: 0xA0 and 0x85 are parts of characters.
function locate(text, c, bytes = false) {
  const space = bytes ? '[ \\t\\n\\r\\f\\v]+' : '\\s+';
  const pattern = c.find
    .split(new RegExp(space))
    .filter(Boolean)
    .map(escapeRegExp)
    .join(space);
  let from = 0;
  if (c.near) {
    from = text.indexOf(c.near);
    if (from === -1) return { missing: true };
  }
  const matches = [...text.slice(from).matchAll(new RegExp(pattern, 'g'))];
  if (!matches.length) return { missing: true };
  if (matches.length > 1 && !c.near) return { ambiguous: matches.length };
  return {
    start: from + matches[0].index,
    end: from + matches[0].index + matches[0][0].length,
  };
}

function anchorLine(c, found) {
  if (found.missing) return `ANCHOR MISSING: ${c.name} (${c.file})`;
  if (found.ambiguous)
    return `ANCHOR AMBIGUOUS: ${c.name} (${found.ambiguous} matches in ${c.file})`;
  return null;
}

const GRACE_MS = 3000;
const killGroup = (child, signal = 'SIGKILL') => {
  try {
    process.kill(-child.pid, signal);
  } catch {}
};

// SIGTERM first, so an attest run in the group kills its own swift group and removes its temporary folder;
// SIGKILL when the group has not exited after the grace.
const terminate = (child) =>
  new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const timer = setTimeout(done, GRACE_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      done();
    });
    killGroup(child, 'SIGTERM');
  }).then(() => killGroup(child));

// A variable set to undefined is taken out of the environment.
const withEnv = (env, changes) => {
  const next = { ...env, ...changes };
  for (const name of Object.keys(changes))
    if (changes[name] === undefined) delete next[name];
  return next;
};

// Input closed and its own process group, killed whole when it ends, times out or the run is stopped.
function runProcess(
  run,
  command,
  commandArgs,
  cwd,
  timeoutMs,
  gitEnv,
  drop = {},
) {
  return new Promise((resolveRun) => {
    const done = (result) => run.stopping || resolveRun(result);
    // Stopping, or another worker failed: no new test starts.
    if (run.stopping) return;
    if (run.halted)
      return resolveRun({ code: null, text: '', timedOut: false });
    const child = spawn(command, commandArgs, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: withEnv({ ...process.env, ...gitEnv }, drop),
    });
    run.active = child;
    let text = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    const timer = setTimeout(async () => {
      timedOut = true;
      await terminate(child);
      done({ code: null, text, timedOut });
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      killGroup(child);
      done({ code, text, timedOut });
    });
  });
}

const RUNNER_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const isSwift = (c) => !c.cmd && c.test?.endsWith('.swift');
const limitOf = (c) =>
  c.timeoutMs ?? (isSwift(c) ? SWIFT_TIMEOUT_MS : JEST_TIMEOUT_MS);

// attest run in the folder of the copy where pytest finds its config, with a receipts file holding only
// this run: the node id must have run exactly the named test, or every parameter set of the named function.
async function runPytestTest(run, c, copy) {
  rmSync(join(copy, '.receipts'), { recursive: true, force: true });
  const left = run.deadline - Date.now();
  if (left <= 0) return { passed: false, timedOut: true };
  const imports = join(dirname(copy), 'imports.json');
  rmSync(imports, { force: true });
  const parts = c.case ? [] : nameParts(c.testName);
  const r = await runProcess(
    run,
    process.execPath,
    [
      join(RUNNER_ROOT, 'cli.mjs'),
      'run',
      '--',
      run.python,
      '-m',
      'pytest',
      [join(copy, c.test), ...parts].join('::'),
      ...(c.case ? ['-k', functionForm(c.case)] : []),
    ],
    join(copy, c.pkg.dir),
    left,
    run.gitEnv,
    { PYTEST_ADDOPTS: undefined, ATTEST_RUN_IMPORTS: imports },
  );
  let files;
  try {
    files = JSON.parse(
      readFileSync(join(copy, '.receipts', 'receipts.json'), 'utf8'),
    ).files;
  } catch {}
  const found = files
    ? Object.entries(files).flatMap(([file, f]) =>
        f.tests.map((t) => ({ ...t, file })),
      )
    : r.text.includes(PYTEST_NOTHING_RAN)
      ? []
      : null;
  const ran = c.case ? found?.filter(isNamed(c, c.test)) : found;
  let imported;
  try {
    imported = JSON.parse(readFileSync(imports, 'utf8'));
  } catch {}
  let repoFile;
  try {
    repoFile = realpathSync(join(run.root, c.file));
  } catch {}
  const fileSkipped = !!files?.[c.test]?.skipped;
  const result = { ...r, ran, imported, repoFile, fileSkipped };
  return {
    ...result,
    passed:
      !r.timedOut &&
      pytestInvalid(c, result, '') === null &&
      ran.every((t) => t.outcome === 'passed'),
  };
}

// The tests in the receipts of a copy, or null when the run wrote none.
const testsRun = (copy) => {
  try {
    const { files } = JSON.parse(
      readFileSync(join(copy, '.receipts', 'receipts.json'), 'utf8'),
    );
    return Object.entries(files).flatMap(([file, f]) =>
      f.tests.map((t) => ({ ...t, file })),
    );
  } catch {
    return null;
  }
};

// attest run in the package folder of the copy, with a receipts file holding only this run: the filter
// must have run exactly one test function.
async function runSwiftTest(run, c, copy) {
  const dir = join(copy, c.pkg.dir);
  rmSync(join(copy, '.receipts'), { recursive: true, force: true });
  const left = run.deadline - Date.now();
  if (left <= 0) return { passed: false, timedOut: true };
  const r = await runProcess(
    run,
    process.execPath,
    [
      join(RUNNER_ROOT, 'cli.mjs'),
      'run',
      '--',
      'swift',
      'test',
      '--filter',
      c.pkg.filter,
    ],
    dir,
    left,
    run.gitEnv,
  );
  const ran = testsRun(copy) ?? (r.text.includes(NOTHING_RAN) ? [] : null);
  return {
    ...r,
    ran,
    passed: c.case
      ? swiftInvalid(c, { ran }, '') === null &&
        ran.every((t) => t.outcome === 'passed')
      : ran?.length === 1 && ran[0].outcome === 'passed',
  };
}

// attest run in the copy with the words of cmd, never a shell. Only the receipts of this run say whether the
// named test, or each scenario of it, ran: a command that fails proves nothing.
async function runJunitTest(run, c, copy) {
  rmSync(join(copy, '.receipts'), { recursive: true, force: true });
  // attest run finds the modules and the test files among the files git tracks, and the copy starts with none.
  spawnSync('git', ['update-index', '--add', '--remove', '-z', '--stdin'], {
    cwd: copy,
    input: receipts.treeFiles(run.root).join('\0'),
    env: { ...process.env, ...run.gitEnv },
  });
  const r = await runProcess(
    run,
    process.execPath,
    [join(RUNNER_ROOT, 'cli.mjs'), 'run', '--', ...c.cmd],
    copy,
    limitOf(c),
    run.gitEnv,
  );
  const ran = testsRun(copy)?.filter(isNamed(c, c.test)) ?? null;
  return {
    ...r,
    ran,
    passed:
      r.code === 0 && !!ran?.length && ran.every((t) => t.outcome === 'passed'),
  };
}

async function runTest(run, c, copy) {
  if (isJunitCase(c)) return runJunitTest(run, c, copy);
  if (isSwift(c)) return runSwiftTest(run, c, copy);
  if (isPytest(c)) return runPytestTest(run, c, copy);
  const timeoutMs = limitOf(c);
  if (c.cmd) {
    const r = await runProcess(
      run,
      c.cmd[0],
      c.cmd.slice(1),
      copy,
      timeoutMs,
      c.inPlace ? {} : run.gitEnv,
    );
    return { ...r, passed: r.code === 0 };
  }
  const jestBin = [
    join(run.root, 'node_modules', 'jest', 'bin', 'jest.js'),
    join(RUNNER_ROOT, 'node_modules', 'jest', 'bin', 'jest.js'),
  ].find(existsSync);
  const report = join(copy, '..', 'report.json');
  rmSync(report, { force: true });
  const jestArgs = [
    jestBin,
    '--runTestsByPath',
    c.test,
    '--json',
    '--outputFile',
    report,
    '--cacheDirectory',
    join(run.work, 'jest-cache'),
    '--watchman=false',
    ...(!c.runAll
      ? [
          `--testNamePattern=${escapeRegExp(c.testName).replaceAll(' > ', '(?: > | )')}`,
        ]
      : []),
  ];
  const r = await runProcess(
    run,
    process.execPath,
    jestArgs,
    copy,
    timeoutMs,
    run.gitEnv,
  );
  const json = existsSync(report)
    ? JSON.parse(readFileSync(report, 'utf8'))
    : null;
  const suite = json?.testResults?.[0];
  const ran =
    json &&
    !json.numRuntimeErrorTestSuites &&
    suite &&
    suite.assertionResults.length > 0;
  const failed = ran
    ? suite.assertionResults.filter((a) => a.status === 'failed')
    : [];
  const withId = c.case
    ? (suite?.assertionResults ?? []).filter((a) =>
        carries(c.case, c.test, a.title),
      )
    : [];
  return {
    ...r,
    passed:
      !!ran &&
      json.success &&
      (!c.case ||
        (withId.length > 0 && withId.every((a) => a.status === 'passed'))),
    ran,
    failed,
    results: suite?.assertionResults ?? [],
  };
}

// The tests that failed, named as the gate compares them: a title for jest, classes and name otherwise.
const failedNames = (c, r) =>
  r.failed
    ? r.failed
        .filter((a) => carries(c.case, c.test, a.title))
        .map((a) => a.title)
    : (r.ran ?? [])
        .filter((t) => t.outcome === 'failed')
        .map((t) => [...t.suites, t.name].join(' > '));

const label = (c) => (c.cmd ? c.cmd.join(' ') : `jest ${c.test}`);

// Only an expect, an assert or a screen query that found nothing is a failed assertion; a crash is not.
// Query misses and resolves/rejects failures keep no fields when jest writes them out, so they are known by
// their message, and a query miss also by the query in its stack.
const CRASH_IN_PROMISE =
  /Rejected to value: \[(Type|Reference|Syntax|Range)Error/;
const isAssertion = (a) =>
  a.failureDetails?.length > 0 &&
  a.failureDetails.every((d, i) => {
    const message = a.failureMessages?.[i] ?? '';
    return (
      d?.matcherResult ||
      d?.code === 'ERR_ASSERTION' ||
      (/^Error: expect\(/.test(message) && !CRASH_IN_PROMISE.test(message)) ||
      (/^Error: (Unable to find an? |Found multiple elements )/.test(message) &&
        /\bat \S*(get|find)(All)?By[A-Z]\w* \(/.test(message))
    );
  });

// Why a Swift case has no verdict yet, or null when exactly one test ran and it is the named one (by file,
// suite type names and function name): the filter is a regular expression over the id, so it can also match
// a test of another module.
function swiftInvalid(c, r, when) {
  if (!r.ran) return `swift test gave no result for the test ${when}`;
  if (c.case) {
    if (!r.ran.length) return 'the filter ran 0 tests';
    return r.ran.every(isNamed(c, c.test))
      ? null
      : 'the filter ran a test without the id';
  }
  const parts = c.testName.split(' > ');
  const [test] = r.ran;
  const named =
    test?.file === c.test &&
    test.name === parts.at(-1) &&
    test.suites.join(' > ') === parts.slice(0, -1).join(' > ');
  const count = r.ran.length === 1 && !named ? 0 : r.ran.length;
  return count === 1 ? null : `the filter ran ${count} tests`;
}

// Why a Kotlin or Java case has no verdict yet, or null when the named test ran.
function junitInvalid(c, r, when) {
  if (!r.ran) return `Gradle gave no result for the test ${when}`;
  return r.ran.length ? null : `Gradle ran no test named ${c.testName}`;
}

// The word kept for a baseline that did not pass, and the line that says why.
function baselineLine(c, r) {
  if (isPytest(c))
    return r.timedOut ? ['timeout', verdict(c, r)] : pytestBaseline(c, r);
  if (isJunitCase(c)) {
    if (r.timedOut) return ['timeout', verdict(c, r)];
    const why = junitInvalid(c, r, 'before the break');
    if (why) return ['invalid', `INVALID: ${c.name} (${why})`];
  }
  if (!isSwift(c))
    return [
      'baseline',
      `BASELINE FAILED: ${c.name} (${label(c)} fails before any change)`,
    ];
  if (r.timedOut) return ['timeout', verdict(c, r)];
  const why = swiftInvalid(c, r, 'before the break');
  return why
    ? ['invalid', `INVALID: ${c.name} (${why})`]
    : [
        'baseline',
        `BASELINE FAILED: ${c.name} (swift test: ${(r.ran.find((t) => t.outcome !== 'passed') ?? r.ran[0]).outcome} before any change)`,
      ];
}

function verdict(c, r) {
  if (r.timedOut) return `TIMEOUT: ${c.name} (after ${limitOf(c)} ms)`;
  if (isPytest(c)) return pytestVerdict(c, r, r.repoFile);
  if (isSwift(c)) {
    const why = swiftInvalid(c, r, 'with the break');
    if (why) return `INVALID: ${c.name} (${why})`;
    const other = r.ran.find(
      (t) =>
        t.outcome !== 'passed' &&
        !(t.outcome === 'failed' && t.failure === 'check'),
    );
    if (other)
      return `INVALID: ${c.name} (${
        other.outcome === 'failed'
          ? 'the test failed on something other than a failed #expect or #require'
          : 'swift test skipped the test with the break'
      })`;
    return r.ran.some((t) => t.outcome === 'failed') ? 'caught' : null;
  }
  if (isJunitCase(c)) {
    const why = junitInvalid(c, r, 'with the break');
    if (why) return `INVALID: ${c.name} (${why})`;
    const all = (outcome) => r.ran.every((t) => t.outcome === outcome);
    if (all('passed') && r.code === 0) return null;
    if (!r.ran.some((t) => t.outcome === 'failed'))
      return `INVALID: ${c.name} (${
        all('passed')
          ? 'the named test passed, but the Gradle run failed'
          : 'Gradle skipped the test with the break'
      })`;
  } else if (c.cmd && r.code === 0) return null;
  if (c.cmd) {
    return new RegExp(c.expect).test(r.text)
      ? 'caught'
      : `INVALID: ${c.name} (failed for another reason)`;
  }
  if (!r.ran) return `INVALID: ${c.name} (the test file did not run)`;
  const picked = c.case ? null : testsNamed(r.results, c.testName);
  if (picked?.length > 1) return `INVALID: ${c.name} (AMBIGUOUS TEST)`;
  if (picked?.length === 0)
    return `INVALID: ${c.name} (no test is named ${c.testName})`;
  if (picked && !['passed', 'failed'].includes(picked[0].status))
    return `INVALID: ${c.name} (the named test did not run)`;
  if (picked)
    c.picked = [...picked[0].ancestorTitles, picked[0].title].join(' > ');
  const named = r.failed.filter((a) =>
    c.case ? carries(c.case, c.test, a.title) : a === picked[0],
  );
  if (named.length)
    return named.every(isAssertion)
      ? 'caught'
      : `INVALID: ${c.name} (the test crashed instead of failing an assertion)`;
  if (r.failed.length)
    return `INVALID: ${c.name} (a different test failed: ${r.failed[0].title})`;
  return null;
}

function changedFiles(root, base) {
  const git = (...gitArgs) => {
    const r = spawnSync('git', gitArgs, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.status !== 0) return null;
    return r.stdout;
  };
  const diff = git(
    'diff',
    '--name-only',
    '--no-renames',
    '--end-of-options',
    base,
    '--',
  );
  const untracked = git('ls-files', '--others', '--exclude-standard');
  if (diff === null || untracked === null) return null;
  return new Set(
    [...diff.split('\n'), ...untracked.split('\n')]
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

// Copies a folder the way rsync -a did, with no rsync: links stay links, modes and times are kept,
// and skipped paths (relative, with / separators) are left out, even when the copy lies inside them.
// With no skip (a copy made from the first copy, where every file is readable) any error throws, so a
// full disk never leaves a worker with a partial copy.
function copyTree(from, to, skip, rel = '') {
  mkdirSync(to, { recursive: true });
  let names;
  try {
    names = readdirSync(from);
  } catch (error) {
    if (!skip) throw error;
    return false;
  }
  for (const name of names) {
    const path = rel ? `${rel}/${name}` : name;
    if (skip?.(path)) continue;
    const source = join(from, name);
    const target = join(to, name);
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
    else if (stat.isDirectory()) {
      if (!copyTree(source, target, skip, path)) continue;
    } else if (stat.isFile()) {
      try {
        copyFileSync(source, target);
      } catch (error) {
        if (!skip) throw error;
        continue;
      }
    } else continue;
    if (!stat.isSymbolicLink()) {
      chmodSync(target, stat.mode & 0o7777);
      utimesSync(target, stat.atime, stat.mtime);
    }
  }
  return true;
}

// A fresh run folder per worker, so two runs or two workers never share a copy, a git folder or a
// report. A copy after the first is made from the first, so every worker tests the same files.
function makeCopy(run, from) {
  const { root, work, config } = run;
  // Compared by real path: on macOS the temp folder is reached through a link (/var is
  // /private/var), and a work folder inside the repo must never be copied into itself.
  const inRepo = relative(root, realTarget(work));
  const skipped = [
    ...ALWAYS_SKIPPED,
    ...config.ignore,
    ...(inRepo && !inRepo.startsWith('..') && !isAbsolute(inRepo)
      ? [inRepo]
      : []),
  ];
  let copy;
  try {
    copy = join(mkdtempSync(join(work, 'run-')), 'copy');
    if (from) copyTree(from, copy, null);
    else
      copyTree(
        root,
        copy,
        (rel) =>
          /(^|\/)\.(build|swiftpm)$/.test(rel) ||
          /(^|\/)(__pycache__|\.pytest_cache|\.tox|\.nox)$/.test(rel) ||
          existsSync(join(root, rel, 'pyvenv.cfg')) ||
          skipped.some((s) => rel === s || rel.startsWith(`${s}/`)),
      );
  } catch (error) {
    if (copy) rmSync(dirname(copy), { recursive: true, force: true });
    throw new Error(`could not copy the repo: ${error.message}`);
  }
  return copy;
}

function startGit(root, copy) {
  // Attest receipts list files through git. The copy gets its own empty history through a .git
  // file, never the repo's, and no GIT_DIR in the environment, so a test that makes a repo of its
  // own elsewhere still talks to that repo.
  const init = spawnSync(
    'git',
    ['init', '-q', `--separate-git-dir=${join(dirname(copy), 'git')}`, copy],
    { encoding: 'utf8' },
  );
  if (init.status !== 0)
    throw new Error(
      `could not start git in the copy: ${init.error?.message ?? init.stderr}`,
    );
  const modules = join(root, 'node_modules');
  if (existsSync(modules) && !existsSync(join(copy, 'node_modules'))) {
    symlinkSync(realpathSync(modules), join(copy, 'node_modules'));
  }
}

// A case named by the id of a spec case runs the one test file of the spec that holds a mark of the id.
function caseWithTest(root, feature, c) {
  if (!('case' in c)) return c;
  if (typeof c.case !== 'string')
    return { ...c, mapError: 'case must be the id of a case' };
  if (c.test || c.testName)
    return { ...c, mapError: 'case cannot be used with test or testName' };
  const files = testFilesWhere(
    root,
    (_path, spec) => spec?.feature === feature,
  ).filter((file) => {
    const path = inside(root, file);
    return (
      path &&
      existsSync(path) &&
      marksIn(c.case, file, readFileSync(path, 'utf8')) > 0
    );
  });
  if (files.length === 1)
    return { ...c, test: files[0], testName: `[${c.case}]` };
  return {
    ...c,
    mapError: `${c.case} stands for ${files.length ? 'tests in more than one file' : 'no test'}`,
  };
}

const mapPaths = (root, config) => {
  const folder = join(root, config.mapsDir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => `${config.mapsDir}/${name}`);
};

function loadMap(root, path) {
  const map = readJson(root, path);
  if (
    !isObject(map) ||
    typeof map.feature !== 'string' ||
    !/\p{L}/u.test(map.feature) ||
    !Array.isArray(map.cases) ||
    !map.cases.every(isObject)
  )
    throw invalid(path, 'must be {"feature": "<name>", "cases": [...]}');
  return {
    path,
    ...map,
    cases: map.cases.map((c) => caseWithTest(root, map.feature, c)),
  };
}

const loadFeatures = (root, config, wanted) =>
  mapPaths(root, config)
    .map((path) => loadMap(root, path))
    .filter((feature) => !wanted || feature.feature === wanted);

const sha1Of = (root, rel) => {
  try {
    return createHash('sha1')
      .update(readFileSync(join(root, rel)))
      .digest('hex');
  } catch {
    return null;
  }
};

/**
 * What a sabotage verdict depends on: the case as written, the code it breaks and the test it
 * names. A verdict counts while these are unchanged, so sabotage --changed keeps earlier verdicts
 * for cases it did not need to run again.
 */
export function caseInputs(root, c, support) {
  const {
    feature,
    name,
    file,
    find,
    replace,
    near,
    test,
    testName,
    cmd,
    expect,
    runAll,
    case: caseId,
  } = c;
  if (isPytest(c)) {
    const pkg = pytestPackage({ root }, c);
    if (pkg.unreadable)
      throw Object.assign(new Error('unreadable'), {
        unreadable: pkg.unreadable,
      });
    support = pkg.support;
  }
  return createHash('sha1')
    .update(
      JSON.stringify({
        case: {
          feature,
          name,
          file,
          find,
          replace,
          near,
          test,
          testName,
          cmd,
          expect,
          runAll,
          case: caseId,
        },
        code: file ? sha1Of(root, file) : null,
        test: test ? sha1Of(root, test) : null,
        support: Array.isArray(support?.production)
          ? supportFiles(root, support).map((rel) => [rel, sha1Of(root, rel)])
          : Array.isArray(support?.files)
            ? support.files.map((rel) => [rel, sha1Of(root, rel)])
            : isSwift(c) || isPytest(c)
              ? null
              : undefined,
      }),
    )
    .digest('hex');
}

/** The inputs of a case, or the path of the unreadable folder or file of its Swift proof. */
export function inputsOf(root, c, support) {
  try {
    return { inputs: caseInputs(root, c, support) };
  } catch (error) {
    if (!error.unreadable) throw error;
    return { unreadable: error.unreadable };
  }
}

const orNone = (read) => {
  try {
    return read();
  } catch {
    return [];
  }
};

/** Every case in the sabotage maps, with its feature. A map that cannot be used proves nothing. */
export const mapCases = (root, config) =>
  orNone(() => mapPaths(root, config.sabotage)).flatMap((path) =>
    orNone(() => {
      const { feature, cases } = loadMap(root, path);
      return cases.map((c) => ({ ...c, feature }));
    }),
  );

/**
 * Runs the curated cases of every feature map and returns the verdict lines and the exit code.
 * Code decides each verdict; people or models write the cases and maps.
 */
export async function sabotage(root, config, opts = {}) {
  const run = {
    root,
    config: config.sabotage,
    work: resolve(opts.work ?? config.sabotage.workDir),
    active: null,
    restore: null,
    results: [],
    gitEnv: {},
  };
  const out = [];
  const say = (line) => out.push(line);
  const done = (code) => ({ lines: out, code });

  const features = loadFeatures(root, run.config, opts.feature);
  const cases = features.flatMap((feature) =>
    feature.cases
      .filter((c) => !opts.case || c.name === opts.case)
      .map((c) => ({
        ...c,
        feature: feature.feature,
        featurePath: feature.path,
      })),
  );

  for (const [name, wanted, found] of [
    ['--feature', opts.feature, features],
    ['--case', opts.case, cases],
  ])
    if (wanted && !found.length) {
      say(`NO MATCH: ${name} ${wanted}`);
      return done(1);
    }

  run.testFiles = new Set(cases.map((c) => c.test).filter(Boolean));
  run.guardRoots = config.guardRoots ?? [];
  const maps = features.map((feature) => checkMap(root, feature));
  const mapErrors = maps.flatMap((m) => m.errors);

  // Taken before swift package describe runs the project's Package.swift, so no project code, test or
  // command a case starts can read the key.
  run.key = receipts.signingKey({ consume: true });

  if (opts.check) {
    const problems = [...mapErrors];
    for (const c of cases) {
      if (c.mapError) continue;
      let why = refusal(root, c, run.testFiles, run.guardRoots);
      const pkg = !why && isSwift(c) ? swiftPackage(run, c) : null;
      why ??= pkg?.refused;
      if (why) {
        problems.push(`REFUSED: ${c.name} (${why})`);
        continue;
      }
      if (pkg?.invalid) {
        problems.push(`INVALID: ${c.name} (${pkg.invalid})`);
        continue;
      }
      const path = join(root, c.file);
      const line = existsSync(path)
        ? anchorLine(c, locate(readFileSync(path, 'utf8'), c))
        : `ANCHOR MISSING: ${c.name} (${c.file})`;
      if (line) problems.push(line);
      if (
        c.test &&
        !c.case &&
        !testExists(root, `${c.test} > ${c.testName}`, { printed: true })
      )
        problems.push(
          `MAP: ${c.feature} case ${c.name}: test not found: ${c.test} > ${c.testName}`,
        );
      const twins =
        c.test && existsSync(join(root, c.test))
          ? testTitles(readFileSync(join(root, c.test), 'utf8')).filter(
              (t) => t.title === c.testName,
            )
          : [];
      if (twins.length > 1)
        problems.push(
          `MAP: ${c.feature} case ${c.name}: test name matches ${twins.length} tests in ${c.test}`,
        );
    }
    for (const m of maps) m.pending.forEach(say);
    problems.forEach(say);
    if (!problems.length)
      say(
        `checked ${plural(cases.length, 'case')} in ${plural(features.length, 'feature')}`,
      );
    return done(problems.length ? 1 : 0);
  }

  try {
    mkdirSync(run.work, { recursive: true });
  } catch {
    throw invalid(run.work, 'the work folder cannot be made');
  }

  if (mapErrors.length) {
    mapErrors.forEach(say);
    return done(1);
  }

  let selected = cases;
  if (opts.shard) {
    const { part, parts } = opts.shard;
    const groups = [...new Set(cases.map(groupOf))];
    selected = cases.filter(
      (c) => groups.indexOf(groupOf(c)) % parts === part - 1,
    );
    run.share = new Set(selected.map(idOf));
  }
  if (opts.changed !== undefined) {
    const base = opts.changed === true ? run.config.base : opts.changed;
    const changed = changedFiles(root, base);
    if (!changed) {
      say(`CHANGED FAILED: git could not compare with ${base}`);
      return done(1);
    }
    let verdicts = [];
    try {
      verdicts = JSON.parse(
        readFileSync(join(root, '.receipts', 'sabotage.json'), 'utf8'),
      ).cases;
    } catch {}
    selected = selected.filter((c) => {
      if (isPytest(c)) {
        const last = verdicts.find(
          (r) => r.feature === c.feature && r.name === c.name,
        );
        const { support } = pytestPackage(run, c);
        return last
          ? inputsOf(root, c, last.support).inputs !== last.inputs
          : changed.has(c.file) ||
              changed.has(c.test) ||
              changed.has(c.featurePath) ||
              (support && support.files.some((rel) => changed.has(rel)));
      }
      if (!isSwift(c))
        return (
          changed.has(c.file) ||
          changed.has(c.test) ||
          changed.has(c.featurePath)
        );
      const last = verdicts.find(
        (r) => r.feature === c.feature && r.name === c.name,
      );
      return last
        ? inputsOf(root, c, last.support).inputs !== last.inputs
        : changed.has(c.file) ||
            changed.has(c.test) ||
            changed.has(c.featurePath) ||
            (() => {
              const { support } = swiftPackage(run, c);
              return (
                support &&
                [...changed].some((rel) => inSupport(root, support, rel))
              );
            })();
    });
    if (!selected.length) {
      say('nothing changed that a case covers');
      if (run.share) writeResults(run);
      return done(0);
    }
  }

  // Hashed before the copy is made, so an edit of the repository while the copy is made or a case runs
  // leaves the recorded inputs different from the current ones.
  for (const c of selected) {
    const allowed = !refusal(run.root, c, run.testFiles, run.guardRoots);
    c.pkg = !allowed
      ? null
      : isSwift(c)
        ? swiftPackage(run, c)
        : isPytest(c)
          ? pytestPackage(run, c)
          : null;
    const { inputs, unreadable } = inputsOf(run.root, c, c.pkg?.support);
    c.inputs = inputs;
    if (unreadable)
      c.pkg = {
        invalid: `a file of the proof cannot be read: ${unreadable}`,
      };
  }
  const workers = [];
  run.outcomes = [];
  run.runnable = new Map();
  const removeCopies = () => {
    for (const w of workers)
      rmSync(dirname(w.copy), { recursive: true, force: true, maxRetries: 3 });
  };
  const stop = async () => {
    run.stopping = true;
    await Promise.all(
      [run, ...workers].map((w) => w.active && terminate(w.active)),
    );
    const failed = run.restore?.();
    out.push(...finished(run.outcomes));
    if (failed) out.push(failed);
    removeCopies();
    if (out.length) writeSync(1, `${out.join('\n')}\n`);
    process.exit(1);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, stop);
  try {
    const groups = new Set(
      selected.filter((c) => c.inPlace !== true).map(groupOf),
    ).size;
    const count = Math.max(1, Math.min(run.config.workers, groups));
    for (let i = 0; i < count; i++) {
      const copy = makeCopy(run, workers[0]?.copy);
      workers.push(Object.assign(Object.create(run), { active: null, copy }));
      // A signal that came while a copy was made is handled here, before anything else starts; setImmediate would skip the poll phase that delivers it.
      await new Promise((next) => setTimeout(next, 0));
    }
    for (const w of workers) startGit(root, w.copy);
    // Outside git there is no tree, and the results can then never satisfy requireSabotage.
    try {
      run.tree = receipts.treeOf(root);
    } catch {
      run.tree = null;
    }
    run.python = pythonOf(root);
    const code = await runCases(run, selected, workers, say);
    writeResults(run);
    return done(code);
  } finally {
    for (const signal of signals) process.off(signal, stop);
    removeCopies();
  }
}

const idOf = (c) => JSON.stringify([c.feature, c.name]);

// Cases that share a baseline, and Swift cases of one package, run on one worker: the baseline runs
// once and the package builds in one copy.
const groupOf = (c) =>
  JSON.stringify(
    isSwift(c) && c.pkg?.dir !== undefined
      ? ['swift', c.pkg.dir]
      : [c.cmd, c.test, c.testName, c.runAll, c.inPlace === true],
  );

// The lines of the finished cases before the first unfinished one, in case order.
function finished(outcomes) {
  const lines = [];
  for (const o of outcomes) {
    if (!o) break;
    if (o.line) lines.push(o.line);
    if (o.stop) break;
  }
  return lines;
}

// What each case ended as, for the gate: requireSabotage asks for a caught case per spec rule.
function record(run, c, verdict) {
  run.results.push({
    feature: c.feature,
    name: c.name,
    test: c.test ?? null,
    testName: c.testName ?? null,
    cmd: c.cmd !== undefined,
    ...(c.case && { case: c.case, failed: c.failed }),
    ...(c.picked && { picked: c.picked }),
    verdict,
    support: c.pkg?.support,
    inputs: c.inputs,
    tree: run.tree,
    attest: receipts.stampOf(run.root),
  });
}

function writeResults(run) {
  const file = join(run.root, '.receipts', 'sabotage.json');
  let old;
  try {
    old = JSON.parse(readFileSync(file, 'utf8'));
  } catch {}
  // With a key, results it did not sign are dropped, never blessed.
  const kept =
    Array.isArray(old?.cases) &&
    (!run.key || receipts.signed(run.key, old, 'cases'))
      ? old.cases
      : [];
  const ran = new Set(run.results.map(idOf));
  const cases = [
    ...kept.filter(
      (r) => !ran.has(idOf(r)) && (run.share?.has(idOf(r)) ?? true),
    ),
    ...run.results,
  ];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify(
      run.key
        ? { cases, sig: receipts.signatureOf(run.key, cases) }
        : { cases },
    ),
  );
}

function gitRefusal(root, file) {
  const git = (...gitArgs) =>
    spawnSync('git', [...gitArgs, '--', `:(literal)${file}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const status = git('status', '--porcelain');
  if (status.status !== 0) return `${file} is not in a git repository`;
  if (status.stdout.trim()) return `${file} has uncommitted changes`;
  const listed = git('ls-files', '-v', '-z')
    .stdout.split('\0')
    .filter((entry) => entry.slice(2) === file);
  if (!listed.length) return `${file} is not tracked by git`;
  if (listed.some((entry) => /^[a-zS]/.test(entry)))
    return `${file} is marked assume-unchanged or skip-worktree`;
  return null;
}

const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A rename, so a dev server reading mid-restore sees the whole old or the whole new file.
// The wait lets a process the command left behind write again before the bytes are compared.
function restoreFile(path, bytes, mode) {
  const temp = join(dirname(path), `.${basename(path)}.attest-${process.pid}`);
  let created = false;
  try {
    writeFileSync(temp, bytes, { flag: 'wx' });
    created = true;
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch {
    if (created) rmSync(temp, { force: true });
    try {
      writeFileSync(path, bytes);
    } catch {}
  }
  sleep(500);
  return sameBytes(path, bytes);
}

const changedSince = (path, bytes) => {
  try {
    return !readFileSync(path).equals(bytes);
  } catch {
    return false;
  }
};

const sameBytes = (path, bytes) => {
  try {
    return readFileSync(path).equals(bytes);
  } catch {
    return false;
  }
};

// One case on one worker (ctx), or alone in the repository for an in-place case. It returns what the
// case printed and counted, so the lines come out in case order whichever worker ends first.
async function runCase(ctx, c, baselines) {
  const run = ctx;
  const one = (line, verdict, more = {}) => ({
    line,
    verdict,
    counted: 1,
    caught: 0,
    excused: 0,
    ...more,
  });
  let why = refusal(run.root, c, run.testFiles, run.guardRoots);
  why ??= c.pkg?.refused;
  if (why) return one(`REFUSED: ${c.name} (${why})`, 'refused');
  if (c.pkg?.invalid)
    return one(`INVALID: ${c.name} (${c.pkg.invalid})`, 'invalid');
  if (isPytest(c)) {
    if (!run.runnable.has(run.python))
      run.runnable.set(run.python, canRunPytest(run.python));
    if (!run.runnable.get(run.python))
      return one(
        `INVALID: ${c.name} (${run.python} cannot run pytest)`,
        'invalid',
      );
  }
  const inPlace = c.inPlace === true;
  if (inPlace) {
    const dirty = gitRefusal(run.root, c.file);
    if (dirty) return one(`INVALID: ${c.name} (${dirty})`);
  }
  const base = inPlace ? run.root : ctx.copy;
  const path = join(base, c.file);
  // Bytes are searched as latin1 so offsets are byte offsets and nothing is re-encoded.
  const enc = inPlace ? 'latin1' : 'utf8';
  const as = (text) => Buffer.from(text).toString(enc);
  const bytes = existsSync(path) ? readFileSync(path) : null;
  const mode = inPlace && bytes ? statSync(path).mode & 0o7777 : 0;
  const original = bytes === null ? null : bytes.toString(enc);
  const found =
    original === null
      ? { missing: true }
      : locate(
          original,
          { ...c, find: as(c.find), near: c.near && as(c.near) },
          inPlace,
        );
  const missing = anchorLine(c, found);
  if (missing) return one(missing, 'anchor');
  if (inPlace && statSync(path).nlink > 1)
    return one(`INVALID: ${c.name} (${c.file} has other hard links)`);
  const key = JSON.stringify([c.cmd, c.test, c.testName, c.runAll, inPlace]);
  // One limit for the baseline and both broken runs of a Swift case together, from when this case starts.
  ctx.deadline = Date.now() + limitOf(c);
  let baseline = baselines.get(key);
  if (!baseline) {
    baseline = await runTest(ctx, c, base);
    if (!((isSwift(c) || isPytest(c)) && baseline.timedOut))
      baselines.set(key, baseline);
  }
  if (!baseline.passed) {
    const [word, line] = baselineLine(c, baseline);
    return one(line, word);
  }
  if (
    inPlace &&
    (!sameBytes(path, bytes) || (statSync(path).mode & 0o7777) !== mode)
  )
    return one(`INVALID: ${c.name} (${c.file} changed while the baseline ran)`);
  const broken = Buffer.from(
    original.slice(0, found.start) + as(c.replace) + original.slice(found.end),
    enc,
  );
  const restore = () =>
    changedSince(path, broken)
      ? `INVALID: ${c.name} (${c.file} changed while the case ran${
          readFileSync(path).toString(enc).includes(as(c.replace))
            ? ` and still holds the break; compare with git diff -- ${c.file}`
            : ''
        })`
      : restoreFile(path, bytes, mode)
        ? null
        : `RESTORE FAILED: ${c.name} (${c.file} differs from the original)`;
  let result;
  let failure = null;
  try {
    writeFileSync(path, broken);
    if (inPlace) run.restore = restore;
    if (c.settleMs) await new Promise((r) => setTimeout(r, c.settleMs));
    const first = await runTest(ctx, c, base);
    result = verdict(c, first);
    // A flaky test fails at random; a real catch fails again on the same broken code.
    if (result === 'caught') {
      const second = await runTest(ctx, c, base);
      const again = verdict(c, second);
      if (again !== 'caught')
        result =
          again ??
          `FLAKY: ${c.name} (failed once, then passed on the same broken code)`;
      else {
        const both = failedNames(c, second);
        c.failed = failedNames(c, first).filter((name) => both.includes(name));
      }
    }
  } finally {
    if (inPlace) failure = restore();
    else writeFileSync(path, bytes);
    if (inPlace) run.restore = null;
  }
  if (failure) return one(failure, undefined, { stop: true });
  if (result === null && c.equivalent)
    return one(`equivalent: ${c.name} (${c.equivalent})`, 'equivalent', {
      counted: 0,
      excused: 1,
    });
  if (result === 'caught') return one(null, 'caught', { caught: 1 });
  return one(
    result ?? `SURVIVED: ${c.name}`,
    result === null ? 'survived' : result.split(':')[0].toLowerCase(),
  );
}

// Copy cases between in-place cases run on the workers, a group at a time per worker, groups handed
// out in order of their first case. An in-place case runs alone: after every case before it, and
// before any case after it.
async function runCases(run, selected, workers, say) {
  const baselines = new Map();
  const outcomes = run.outcomes;
  let i = 0;
  while (i < selected.length && !outcomes.some((o) => o?.stop)) {
    if (selected[i].inPlace === true) {
      outcomes[i] = await runCase(run, selected[i], baselines);
      i++;
      continue;
    }
    let end = i;
    while (end < selected.length && selected[end].inPlace !== true) end++;
    const groups = new Map();
    for (let k = i; k < end; k++) {
      const g = groupOf(selected[k]);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(k);
    }
    const queue = [...groups.values()];
    // An error ends the run with the error of the first failing case in case order, as one worker would:
    // cases before it still run, and the cases after it are stopped.
    let error = null;
    let at = Infinity;
    await Promise.all(
      workers.map(async (w) => {
        while (queue.length)
          for (const k of queue.shift()) {
            if (k > at) break;
            w.current = k;
            w.halted = false;
            try {
              outcomes[k] = await runCase(w, selected[k], baselines);
            } catch (thrown) {
              if (k < at) [at, error] = [k, thrown];
              await Promise.all(
                workers
                  .filter((o) => o !== w && o.current > at)
                  .map((o) => {
                    o.halted = true;
                    return o.active && terminate(o.active);
                  }),
              );
            }
          }
      }),
    );
    if (error) throw error;
    i = end;
  }
  let caught = 0;
  let counted = 0;
  let excused = 0;
  for (const [k, o] of outcomes.entries()) {
    if (!o) break;
    if (o.verdict) record(run, selected[k], o.verdict);
    if (o.line) say(o.line);
    caught += o.caught;
    counted += o.counted;
    excused += o.excused;
    if (o.stop) break;
  }
  say(`${caught} of ${counted} caught`);
  const tooMany = excused * EQUIVALENT_SHARE > selected.length;
  if (tooMany)
    say(
      `TOO MANY EQUIVALENT: ${excused} of ${selected.length} cases (at most 1 in ${EQUIVALENT_SHARE})`,
    );
  return caught === counted && !tooMany ? 0 : 1;
}
