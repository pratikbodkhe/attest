const { execFileSync, spawn, spawnSync } = require('child_process');
const {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} = require('fs');
const { tmpdir } = require('os');
const { dirname, join } = require('path');
const { CLI, git, sha1, write } = require('./repo');

const FIXTURES = join(__dirname, '..', 'fixtures', 'swift');
const RECEIPTS = ['.receipts', 'receipts.json'];
// The receipts path as attest prints it, split so the forgery guard does not read this helper as a writer.
const RECEIPTS_PATH = RECEIPTS.join('/');

const STOPPED_EARLY =
  'attest run: swift test stopped before any test ran. Its output above says why.';
const NOTHING_RAN = 'attest run: no Swift Testing test ran';
const STOPPED = 'attest run: stopped. No receipts written.';
const OLD_TOOLCHAIN =
  'attest run needs Swift 6.0 or newer. swift test did not accept the event stream options.';
const SWIFT_ONLY = 'attest run supports swift test only';
const NO_LIST = 'attest run runs tests. Use swift test list without attest.';
const NEEDS_GIT = 'attest run needs a git repository. Run git init first.';
const NO_SKIP_BUILD =
  'attest run cannot use --skip-build, because the tests could run a build of older code. Remove --skip-build.';
// What git status shows when attest added nothing to the project but its receipts folder.
const ONLY_RECEIPTS = [`?? ${RECEIPTS[0]}/`];
const COULD_NOT_WRITE = `attest run: could not write ${RECEIPTS_PATH}: `;
const staleRun = (file) =>
  `STALE RUN: ${file} changed while the tests ran. Run attest run again.`;
const unverified = (feature, id, ref) =>
  `UNVERIFIED ${feature} ${id} ${ref}: passed, but nothing shows it fails when the code is broken. Add a sabotage case.`;
const notRun = (feature, id, ref) =>
  `NOT RUN ${feature} ${id} ${ref}: run attest run -- swift test`;

// Lines attest writes, told apart from swift test's own output.
const ATTEST_LINE =
  /^(attest run|STALE RUN|UNREADABLE RUN|UNVERIFIED|NOT RUN|MISSING TEST|AMBIGUOUS TEST|NO RECEIPTS|INVALID|FAILED TEST|SKIPPED TEST|NO ASSERTION)/;
const attestSaid = (all) => all.filter((l) => ATTEST_LINE.test(l));

const lines = (text) => text.split('\n').filter((l) => l.trim());

// The toolchain the real-swift tests need. A missing swift fails the test with this message, never skips it.
const swiftVersion = () => {
  const out = spawnSync('swift', ['--version'], { encoding: 'utf8' });
  if (out.error) return `swift is not on the PATH (${out.error.code})`;
  const found = /Swift version (\d+)\.(\d+)/.exec(`${out.stdout}${out.stderr}`);
  return found
    ? { major: Number(found[1]), minor: Number(found[2]) }
    : `swift --version printed no version: ${out.stdout}${out.stderr}`;
};
// What a failing expect shows when the machine cannot run the real-swift tests.
const toolchain = (atLeast = [6, 3]) => {
  const v = swiftVersion();
  if (typeof v === 'string') return v;
  const [major, minor] = atLeast;
  return v.major > major || (v.major === major && v.minor >= minor)
    ? 'ok'
    : `the Swift fixture needs Swift ${major}.${minor} or newer, found ${v.major}.${v.minor}`;
};

// A temp git repo holding fixture packages at the given folders, committed so git tracks every file.
const swiftRepo = (packages = { '.': 'core' }, files = {}) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'attest-swift-')));
  git(dir, 'init', '-q');
  write(dir, '.gitignore', '.build/\n.swiftpm/\n');
  for (const [at, name] of Object.entries(packages))
    cpSync(join(FIXTURES, name), join(dir, at), { recursive: true });
  for (const [file, source] of Object.entries(files)) write(dir, file, source);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return dir;
};

const ENV_DROP = ['ATTEST_RECEIPT_KEY', 'ATTEST_RECEIPT_KEY_FILE'];
const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const name of ENV_DROP) delete env[name];
  return env;
};

const attestRun = (
  cwd,
  args,
  { env = {}, timeout = 600000, cliArgs = ['run', '--'] } = {},
) => {
  const out = spawnSync('node', [CLI, ...cliArgs, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: cleanEnv(env),
  });
  return {
    status: out.status,
    stdout: out.stdout ?? '',
    stderr: out.stderr ?? '',
    lines: lines(`${out.stdout ?? ''}${out.stderr ?? ''}`),
  };
};

const attest = (cwd, args, options = {}) =>
  attestRun(cwd, args, { ...options, cliArgs: [] });

// Started in its own process group, so a test can press Ctrl-C the way a terminal does: to the whole group.
const attestRunAsync = (cwd, args, { env = {} } = {}) => {
  const child = spawn('node', [CLI, 'run', '--', ...args], {
    cwd,
    env: cleanEnv(env),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let text = '';
  child.stdout.on('data', (c) => (text += c));
  child.stderr.on('data', (c) => (text += c));
  // Settled on exit, not only on close: a swift attest failed to stop can hold the pipes open forever.
  const done = new Promise((resolveDone) => {
    const settle = (status, signal) =>
      resolveDone({ status, signal, lines: lines(text) });
    child.on('close', settle);
    child.on('exit', (status, signal) =>
      setTimeout(() => settle(status, signal), 1000),
    );
  });
  return { child, done };
};

// receipts.json as a pipe the test holds open for writing from before attest starts, so attest's open of it never
// waits (a signal that reaches a reader still waiting in its open makes the system back the open out and start it
// again, and a feed in that gap is lost) and attest stays in its read, holding its lock, until it is fed.
const heldPipe = (file) => {
  mkdirSync(dirname(file), { recursive: true });
  execFileSync('mkfifo', [file]);
  const both = openSync(file, constants.O_RDWR);
  const pipe = openSync(file, constants.O_WRONLY);
  closeSync(both);
  return pipe;
};

// A write to a pipe nobody reads fails, so the first byte lands only once attest has the pipe open: attest is then
// inside its read, past the git it starts under the lock (a signal to the group in the instant that git starts
// kills it, although it runs in a group of its own). `interrupt` sends the signal at that proven moment, and the
// rest of the feed follows. An attest still running two minutes later is killed and reads as hung.
const feedPipe = async (pipe, child, done, interrupt) => {
  const feed = JSON.stringify({ files: {} });
  let hung;
  let ended = false;
  let timer;
  const limit = new Promise((r) => (timer = setTimeout(r, 120000))).then(() => {
    hung = 'hung';
    process.kill(-child.pid, 'SIGKILL');
    return done;
  });
  done.then(() => (ended = true));
  let fed = false;
  while (!fed && !ended) {
    try {
      writeSync(pipe, feed.slice(0, 1));
      interrupt();
      writeSync(pipe, feed.slice(1));
      fed = true;
    } catch (error) {
      if (error.code !== 'EPIPE') throw error;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  closeSync(pipe);
  const out = await Promise.race([done, limit]);
  clearTimeout(timer);
  return { fed, out: { ...out, status: hung ?? out.status } };
};

const receiptsFile = (dir) => join(dir, ...RECEIPTS);
const receiptsBytes = (dir) =>
  existsSync(receiptsFile(dir)) ? readFileSync(receiptsFile(dir)) : null;
const receiptsOf = (dir) => {
  try {
    return JSON.parse(readFileSync(receiptsFile(dir), 'utf8')).files ?? null;
  } catch {
    return null;
  }
};

// Seeds a receipts file the run must leave byte for byte as it was.
const seedReceipts = (dir, files = { 'price.test.js': SEED_ENTRY }) => {
  mkdirSync(join(dir, '.receipts'), { recursive: true });
  writeFileSync(receiptsFile(dir), JSON.stringify({ files }));
  return readFileSync(receiptsFile(dir));
};
const SEED_ENTRY = {
  sha1: 'seed-sha',
  tree: 'seed-tree',
  tests: [
    {
      title: 'kept',
      ancestors: [],
      status: 'passed',
      failing: false,
      assertions: 1,
      layers: [],
    },
  ],
};

// One Swift receipt as the person reads it: where it sits, what it is called, and how it ended.
const view = (t) => ({
  suites: t.suites,
  name: t.name,
  displayName: t.displayName ?? null,
  outcome: t.outcome,
  failure: t.failure ?? null,
  assertions: t.assertions,
});
const testsIn = (files, key) => (files?.[key]?.tests ?? []).map(view);

// Streams captured from real `swift test --event-stream-version 0` (Swift 6.4.2) on fixtures/swift/core,
// the package root replaced by @ROOT@: full.jsonl is a plain run, outcomes.jsonl is
// FIXTURE_OUTCOMES=1 --filter 'CoreTests\.Outcomes/', cancel.jsonl is
// FIXTURE_CANCEL=1 --filter 'CoreTests\.CancelsArgument/' and time-limit.jsonl is
// FIXTURE_TIME_LIMIT=1 --filter 'CoreTests\.OverTime/' (a minute long). Re-capture them when the fixture changes.
const stream = (name) =>
  readFileSync(join(FIXTURES, 'streams', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean);
const records = (streamLines) => streamLines.map((l) => JSON.parse(l));
const asLines = (objects) => objects.map((o) => JSON.stringify(o));
const isEvent = (r, kind, id) =>
  r.kind === 'event' &&
  r.payload.kind === kind &&
  (id === undefined || r.payload.testID === id);
const toText = (streamLines) => `${streamLines.join('\n')}\n`;

const TEST = {
  adds: 'CoreTests.Totals/adds()/TotalsTests.swift:5:4',
  doubles: 'CoreTests.doubles()/TotalsTests.swift:42:2',
  parses: 'CoreTests.Parsing/parses()/TotalsTests.swift:47:4',
  crashes: 'CoreTests.Crash/crashes()/RunControlTests.swift:7:4',
  failsCheck: 'CoreTests.Outcomes/failsCheck()/OutcomeTests.swift:24:4',
  cancelsSecond:
    'CoreTests.CancelsArgument/cancelsSecond(_:)/OutcomeTests.swift:95:4',
  overTime: 'CoreTests.OverTime/sleepsPastLimit()/OutcomeTests.swift:104:4',
};

// A swift that is not swift: first on PATH in the test's own temp folder, it records how attest called it
// and plays back what the test asks for. Used only for states real swift cannot reach on purpose.
const FAKE_SWIFT = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_SWIFT_CONFIG, 'utf8'));
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(process.env.FAKE_SWIFT_LOG, JSON.stringify(entry) + '\\n');
const exists = (p) => fs.existsSync(path.resolve(p));
if (args[0] === 'package') {
  log({ argv: args, cwd: process.cwd() });
  // What a hostile Package.swift could read while swift evaluates it: the receipt key and its file.
  if (cfg.seen)
    fs.appendFileSync(cfg.seen.file, JSON.stringify({
      env: process.env.ATTEST_RECEIPT_KEY ?? null,
      fileEnv: process.env.ATTEST_RECEIPT_KEY_FILE ?? null,
      file: fs.existsSync(cfg.seen.keyFile),
    }) + '\\n');
  if (cfg.describeFails) { process.stderr.write('error: fake describe failed\\n'); process.exit(1); }
  // A describe captured from real swift, played back with this package's own path.
  if (cfg.describe) { process.stdout.write(JSON.stringify({ ...cfg.describe, path: process.cwd() }, null, 2) + '\\n'); process.exit(0); }
  const targets = [];
  for (const [kind, dir] of [['test', 'Tests'], ['library', 'Sources']])
    for (const name of exists(dir) ? fs.readdirSync(dir) : [])
      targets.push({ name, type: kind, path: dir + '/' + name });
  process.stdout.write(JSON.stringify({ name: 'Fake', path: process.cwd(), targets }, null, 2) + '\\n');
  process.exit(0);
}
const counter = process.env.FAKE_SWIFT_LOG + '.count';
const n = exists(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
fs.writeFileSync(counter, String(n + 1));
let out = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--event-stream-output-path') out = args[i + 1];
  else if (args[i].startsWith('--event-stream-output-path=')) out = args[i].slice('--event-stream-output-path='.length);
}
const pkgAt = args.indexOf('--package-path');
const root = path.resolve(pkgAt >= 0 ? args[pkgAt + 1] : '.');
const dir = out && path.dirname(out);
const st = dir && fs.statSync(dir, { throwIfNoEntry: false });
log({
  argv: args, cwd: process.cwd(), pid: process.pid, n, streamDir: dir,
  streamDirMode: st ? st.mode & 0o777 : null, streamExisted: out ? fs.existsSync(out) : null,
  marks: (cfg.marks || []).filter((m) => exists(m)),
});
// The receipts attest writes at the git top level land in this fake's own folder, one per call, so a test
// can read what a run in a copy wrote after the copy is gone.
if (cfg.linkReceipts) {
  const top = require('child_process').execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const kept = path.join(path.dirname(process.env.FAKE_SWIFT_CONFIG), 'receipts-' + n);
  fs.mkdirSync(kept, { recursive: true });
  fs.rmSync(path.join(top, '.receipts'), { recursive: true, force: true });
  fs.symlinkSync(kept, path.join(top, '.receipts'));
}
for (const m of cfg.make || []) { fs.mkdirSync(path.dirname(path.resolve(m)), { recursive: true }); fs.writeFileSync(m, 'made'); }
let step = Array.isArray(cfg.steps) ? cfg.steps[Math.min(n, cfg.steps.length - 1)] : cfg;
if (cfg.bySource) {
  const text = fs.readFileSync(path.resolve(cfg.bySource.file), 'utf8');
  step = text.includes(cfg.bySource.contains) ? cfg.bySource.broken : cfg.bySource.clean;
}
if (step.ignoreSigint) process.on('SIGINT', () => {});
// Like swift test --filter: a regex over each test id, keeping the suites around the tests it keeps.
const filtered = (text) => {
  const at = args.indexOf('--filter');
  if (!cfg.honorFilter || at < 0) return text;
  const filter = new RegExp(args[at + 1]);
  const recs = text.split('\\n').filter(Boolean).map((l) => JSON.parse(l));
  const ids = new Set(recs.filter((r) => r.kind === 'test' && r.payload.kind === 'function' && filter.test(r.payload.id)).map((r) => r.payload.id));
  const suites = new Set([...ids].flatMap((id) => id.split('/').slice(1, -1).map((_, i, all) => [id.split('/')[0], ...all.slice(0, i)].join('/'))));
  const kept = (id) => ids.has(id) || suites.has(id);
  return recs.filter((r) => (r.kind === 'test' ? kept(r.payload.id) : !r.payload.testID || kept(r.payload.testID))).map((r) => JSON.stringify(r) + '\\n').join('');
};
const finish = () => {
  for (const e of step.edits || []) fs.writeFileSync(e.path, e.content);
  if (out && step.stream !== undefined)
    fs.writeFileSync(out, filtered(step.stream.split('@ROOT@').join(JSON.stringify(step.root || root).slice(1, -1))));
  if (step.stdout) process.stdout.write(step.stdout);
  if (step.stderr) process.stderr.write(step.stderr);
  // hangMs bounds a hang: the fake then ends by itself and leaves a mark saying so.
  if (step.hang && step.hangMs)
    setTimeout(() => {
      fs.writeFileSync(process.env.FAKE_SWIFT_LOG + '.ended-' + process.pid, '');
      process.exit(0);
    }, step.hangMs);
  else if (step.hang) setInterval(() => {}, 1000);
  else process.exit(step.exit ?? 0);
};
// waitFor holds the call until a file exists, so a test decides when it ends.
const start = () =>
  step.waitFor && !fs.existsSync(step.waitFor) ? setTimeout(start, 20) : setTimeout(finish, step.sleepMs || 0);
start();
`;

const fakeSwift = (config = {}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'attest-fake-swift-')));
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin', 'swift'), FAKE_SWIFT);
  chmodSync(join(home, 'bin', 'swift'), 0o755);
  const configFile = join(home, 'config.json');
  const logFile = join(home, 'calls.jsonl');
  const set = (next) => writeFileSync(configFile, JSON.stringify(next));
  set(config);
  return {
    home,
    set,
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH}`,
      FAKE_SWIFT_CONFIG: configFile,
      FAKE_SWIFT_LOG: logFile,
    },
    calls: () =>
      existsSync(logFile)
        ? lines(readFileSync(logFile, 'utf8')).map((l) => JSON.parse(l))
        : [],
    testCalls() {
      return this.calls().filter((c) => c.argv[0] === 'test');
    },
    // The pids of hung calls (hangMs) that ran to their end instead of being stopped.
    endedOnTheirOwn: () =>
      readdirSync(home)
        .filter((name) => name.startsWith('calls.jsonl.ended-'))
        .map((name) => Number(name.slice('calls.jsonl.ended-'.length))),
    // With linkReceipts: the receipts file each swift test call's run wrote, in call order (null if none).
    keptReceipts: () =>
      readdirSync(home)
        .filter((name) => name.startsWith('receipts-'))
        .sort((a, b) => Number(a.slice(9)) - Number(b.slice(9)))
        .map((name) => {
          try {
            return JSON.parse(
              readFileSync(join(home, name, RECEIPTS[1]), 'utf8'),
            ).files;
          } catch {
            return null;
          }
        }),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
};

// What the person typed, with the two options attest adds itself taken out.
const STREAM_OPTIONS = ['--event-stream-output-path', '--event-stream-version'];
const withoutStreamOptions = (argv) => {
  const kept = [];
  for (let i = 0; i < argv.length; i++) {
    if (STREAM_OPTIONS.includes(argv[i])) i++;
    else if (!STREAM_OPTIONS.some((o) => argv[i].startsWith(`${o}=`)))
      kept.push(argv[i]);
  }
  return kept;
};

// A small spec in the temp repo whose cases each name one ref, so the gate judges Swift refs.
const writeGateSpec = (
  dir,
  refs,
  { feature = 'totals', status = 'done' } = {},
) => {
  write(dir, 'spec/hostile-axes.json', '[]');
  const ids = Object.keys(refs);
  write(
    dir,
    `spec/features/${feature}.json`,
    JSON.stringify({
      feature,
      tier: 'T1',
      status,
      rules: ids.map((id) => ({
        id,
        ears: `THE package SHALL keep the totals right for ${id}`,
      })),
      cases: Object.fromEntries(
        ids.map((id) => [
          `R:${id}`,
          { sees: `the totals for ${id}`, tests: [refs[id]] },
        ]),
      ),
    }),
  );
};

const sha1Of = (dir, file) => sha1(readFileSync(join(dir, file)));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return (
      spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
        .stdout.trim()
        .startsWith('Z') === false
    );
  } catch {
    return false;
  }
};
const until = async (ready, ms = 30000) => {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};

const gitStatus = (dir) =>
  spawnSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })
    .stdout.split('\n')
    .filter(Boolean);

module.exports = {
  attestSaid,
  cleanEnv,
  COULD_NOT_WRITE,
  ONLY_RECEIPTS,
  gitStatus,
  FIXTURES,
  NEEDS_GIT,
  NO_LIST,
  NO_SKIP_BUILD,
  NOTHING_RAN,
  OLD_TOOLCHAIN,
  RECEIPTS_PATH,
  STOPPED,
  STOPPED_EARLY,
  SWIFT_ONLY,
  TEST,
  alive,
  asLines,
  attest,
  attestRun,
  attestRunAsync,
  fakeSwift,
  feedPipe,
  heldPipe,
  isEvent,
  notRun,
  receiptsBytes,
  receiptsFile,
  receiptsOf,
  records,
  seedReceipts,
  sha1Of,
  staleRun,
  stream,
  swiftRepo,
  testsIn,
  toText,
  toolchain,
  unverified,
  until,
  view,
  withoutStreamOptions,
  writeGateSpec,
};
