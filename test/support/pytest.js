// Helpers for attest run against real pytest on the tiny projects in test/fixtures/pytest.
//
// The pytest the tests run is ATTEST_PYTHON (a python that can import pytest 8.0 or newer), or python3 on the
// PATH when it is not set; test/support/python.cjs builds one first when neither has pytest. Its folder goes first on the PATH, so `pytest`, `python` and `python3` in a command
// are that python's. Tests that need a plugin or another pytest build their own environment once with
// pythonWith (uv when it is on the PATH, else python -m venv and pip), under ATTEST_PY_ENVS. A python the
// machine cannot provide fails the test with the reason, never skips it.
const { spawn, spawnSync } = require('child_process');
const {
  chmodSync,
  cpSync,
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
const { dirname, join } = require('path');
const { CLI, git, sha1, write } = require('./repo');
const {
  COULD_NOT_WRITE,
  NEEDS_GIT,
  RECEIPTS_PATH,
  STOPPED,
  attestSaid,
  receiptsBytes,
  receiptsFile,
  receiptsOf,
  seedReceipts,
  staleRun,
  writeGateSpec,
} = require('./swift');

const FIXTURES = join(__dirname, '..', 'fixtures', 'pytest');
const PYTHON = process.env.ATTEST_PYTHON || 'python3';

const PYTEST_ONLY =
  'attest run supports swift test, pytest, python -m pytest and Gradle only';
const launcherFirst = (launcher) =>
  `${PYTEST_ONLY}. Put ${launcher} run before attest instead of after --.`;
const ownOption = (typed) =>
  `attest run sets the pytest plugin and assert counting itself. Remove ${typed}.`;
const needsRewrite = (typed) =>
  `attest run needs pytest to rewrite asserts so it can count them. Remove ${typed}.`;
const noRun = (typed) =>
  `attest run runs tests. Use pytest ${typed} without attest.`;
const neverEnds = (typed) =>
  `attest run cannot use ${typed}, because pytest would never end. Remove ${typed}.`;
const cannotRunWith = (option) =>
  `attest run cannot run with ${option} switched on. Remove it from the command, PYTEST_ADDOPTS or the pytest config.`;
const tempInside = (path) =>
  `attest run: the temporary folder ${path} is inside this repository. Set TMPDIR to a folder outside it.`;
const STOPPED_EARLY =
  'attest run: pytest stopped before any test ran. Its output above says why.';
const notFound = (command) =>
  `attest run: ${command} was not found. Install pytest or activate the environment that has it.`;
const couldNotCollect = (path) =>
  `attest run: pytest could not collect ${path}. Its output above says why.`;
const CUT_SHORT =
  'attest run: pytest stopped before the run ended. Its output above says why.';
const NOTHING_RAN = 'attest run: no pytest test ran';
const oldPytest = (version) =>
  `attest run needs pytest 8.0 or newer. This is pytest ${version}.`;
const INTERNAL_ERROR =
  'attest run: pytest hit an internal error. Its output above says why.';
const COUNTING_OFF =
  'attest run: pytest could not count asserts in this run (assertion rewriting is off), so each passing test needs a caught sabotage case.';
const STOPPED_AFTER = 'attest run: stopped after the receipts were written.';
const unreadable = (reason) => `UNREADABLE RUN: ${reason}`;
const outside = (nodeid, path) =>
  unreadable(`${nodeid} is in ${path}, which is outside this repository`);
const notRun = (feature, id, ref) =>
  `NOT RUN ${feature} ${id} ${ref}: run attest run -- pytest`;
const unverified = (feature, id, ref) =>
  `UNVERIFIED ${feature} ${id} ${ref}: passed, but nothing shows it fails when the code is broken. Add a sabotage case.`;
const skippedXfail = (feature, id, ref) =>
  `SKIPPED TEST ${feature} ${id} ${ref} (marked xfail)`;
const skippedFile = (feature, id, ref) =>
  `SKIPPED TEST ${feature} ${id} ${ref} (pytest skipped the whole file)`;
const failedTest = (feature, id, ref) => `FAILED TEST ${feature} ${id} ${ref}`;
const skippedTest = (feature, id, ref) =>
  `SKIPPED TEST ${feature} ${id} ${ref}`;
const missingTest = (feature, id, ref) =>
  `MISSING TEST ${feature} ${id} ${ref}`;

const lines = (text) => text.split('\n').filter((l) => l.trim());

// The pytest the tests need. A missing one fails the test with this message, never skips it.
const pytestReady = (python = PYTHON) => {
  const out = spawnSync(
    python,
    ['-c', 'import pytest, sys; print(pytest.__version__)'],
    { encoding: 'utf8' },
  );
  if (out.error) return `${python} cannot be started (${out.error.code})`;
  if (out.status !== 0)
    return `${python} cannot import pytest: ${out.stderr.trim()}`;
  const [major] = out.stdout.trim().split('.').map(Number);
  return major >= 8
    ? 'ok'
    : `the pytest fixture needs pytest 8.0 or newer, found ${out.stdout.trim()}`;
};

// For beforeAll: a missing pytest fails every test of the block, and the check never counts as one of a test's own checks.
const requirePytest = () => {
  const ready = pytestReady();
  if (ready !== 'ok') throw new Error(ready);
};

// False when the env's pytest script (an env without one has nothing to check) names a python that no longer exists.
const scriptsRun = (dir) => {
  try {
    const first = readFileSync(join(dir, 'bin', 'pytest'), 'utf8').split(
      '\n',
    )[0];
    return !first.startsWith('#!') || existsSync(first.slice(2).trim());
  } catch {
    return true;
  }
};

// A python with exactly these packages, built once per set and kept under ATTEST_PY_ENVS. Returns
// { python } or { problem } naming what could not be set up.
const pythonWith = ({ python: version = null, packages }) => {
  // Kept in this checkout, never a shared temp folder another user could plant, and outside node_modules: the
  // eval tests link it into their repos and fail a run that sees it change. A sabotage copy links node_modules, so
  // the link leads back to the checkout and its envs are used, not built again.
  const configured =
    process.env.ATTEST_PY_ENVS ||
    join(
      realpathSync(join(__dirname, '..', '..', 'node_modules')),
      '..',
      '.cache',
      'attest-py-envs',
    );
  mkdirSync(configured, { recursive: true });
  // Real path: a venv built through a link names the link in its shebangs.
  const root = realpathSync(configured);
  const dir = join(
    root,
    sha1(JSON.stringify({ version, packages })).slice(0, 12),
  );
  const bin = join(dir, 'bin', 'python');
  if (existsSync(join(dir, '.ready')) && scriptsRun(dir))
    return { python: bin };
  rmSync(dir, { recursive: true, force: true });
  const uv = spawnSync('uv', ['--version']).status === 0;
  if (!uv && version)
    return { problem: `uv is needed to get Python ${version}` };
  const steps = uv
    ? [
        ['uv', ['venv', '-q', ...(version ? ['-p', version] : []), dir]],
        ['uv', ['pip', 'install', '-q', '-p', bin, ...packages]],
      ]
    : [
        [PYTHON, ['-m', 'venv', dir]],
        [bin, ['-m', 'pip', 'install', '-q', ...packages]],
      ];
  for (const [command, args] of steps) {
    const out = spawnSync(command, args, {
      encoding: 'utf8',
      timeout: 600000,
    });
    if (out.status !== 0)
      return {
        problem: `could not set up a Python with ${packages.join(', ')}: ${`${out.stderr ?? ''}${out.error ?? ''}`.trim().split('\n').slice(-3).join(' ')}`,
      };
  }
  writeFileSync(join(dir, '.ready'), '');
  return { python: bin };
};

// A temp git repo holding fixture projects at the given folders plus extra files, committed so git tracks
// every file. .pytest_cache is ignored the way a Python project ignores it; __pycache__ is not, so any
// bytecode a run leaves shows up.
const pytestRepo = (projects = { '.': 'core' }, files = {}) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'attest-pytest-')));
  git(dir, 'init', '-q');
  write(dir, '.gitignore', '.pytest_cache/\n.venv/\n');
  for (const [at, name] of Object.entries(projects))
    cpSync(join(FIXTURES, name), join(dir, at), { recursive: true });
  for (const [file, source] of Object.entries(files)) write(dir, file, source);
  commit(dir);
  return dir;
};

// Writes files (null removes one) and commits them, so the tree attest stamps holds them.
const put = (dir, files) => {
  for (const [file, source] of Object.entries(files))
    if (source === null) rmSync(join(dir, file), { force: true });
    else write(dir, file, source);
  commit(dir);
};
const commit = (dir) => {
  git(dir, 'add', '-A');
  if (spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: dir }).status)
    git(dir, 'commit', '-q', '-m', 'fixture');
};

// FORCE_COLOR is set to 0 by the sabotage runner, and pytest colors its output whenever FORCE_COLOR is set at
// all, so the lines of pytest's output a test compares would carry color codes.
const ENV_DROP = [
  'ATTEST_RECEIPT_KEY',
  'ATTEST_RECEIPT_KEY_FILE',
  'FORCE_COLOR',
  'PY_COLORS',
  'PYTEST_ADDOPTS',
  'PYTEST_PLUGINS',
  'PYTHONPATH',
  'PYTHONOPTIMIZE',
  'PYTHONDONTWRITEBYTECODE',
  'PYTHONPYCACHEPREFIX',
  'VIRTUAL_ENV',
];
// The environment of a run: the pytest python first on the PATH, nothing of the outer shell's Python or color
// settings, then what the test sets (undefined removes a variable).
const pyEnv = (extra = {}, python = PYTHON) => {
  const env = { ...process.env };
  for (const name of ENV_DROP) delete env[name];
  const bin = python.includes('/') ? dirname(python) : null;
  if (bin) env.PATH = `${bin}:${process.env.PATH}`;
  for (const [name, value] of Object.entries(extra))
    if (value === undefined) delete env[name];
    else env[name] = value;
  return env;
};

const attestRun = (
  cwd,
  args,
  { env = {}, python, timeout = 300000, cliArgs = ['run', '--'], input } = {},
) => {
  const out = spawnSync('node', [CLI, ...cliArgs, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    input,
    env: pyEnv(env, python),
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
const attestRunAsync = (cwd, args, { env = {}, python } = {}) => {
  const child = spawn('node', [CLI, 'run', '--', ...args], {
    cwd,
    env: pyEnv(env, python),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let text = '';
  child.stdout.on('data', (c) => (text += c));
  child.stderr.on('data', (c) => (text += c));
  const done = new Promise((resolveDone) => {
    const settle = (status, signal) =>
      resolveDone({ status, signal, lines: lines(text) });
    child.on('close', settle);
    child.on('exit', (status, signal) =>
      setTimeout(() => settle(status, signal), 1000),
    );
  });
  return { child, done, text: () => text };
};

// One pytest receipt as the person reads it. A field the receipt does not have reads <absent>, so a
// missing field never passes for null.
const FIELDS = [
  'id',
  'suites',
  'name',
  'outcome',
  'failure',
  'xfail',
  'assertions',
];
const view = (t) =>
  Object.fromEntries(FIELDS.map((k) => [k, k in t ? t[k] : '<absent>']));
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const testsIn = (files, key) =>
  (files?.[key]?.tests ?? []).map(view).sort(byId);
// Receipts by name: [outcome, failure, xfail, assertions], for tables of many tests.
const outcomesIn = (files, key) =>
  Object.fromEntries(
    testsIn(files, key).map((t) => [
      t.name,
      [t.outcome, t.failure, t.xfail, t.assertions],
    ]),
  );

const tempEntries = (folder) =>
  readdirSync(folder)
    .sort()
    .map((name) => {
      const st = statSync(join(folder, name));
      return { name, dir: st.isDirectory(), mode: st.mode & 0o777 };
    });

// A fresh, empty system temporary folder for one run, outside every repository.
const scratchTemp = () =>
  realpathSync(mkdtempSync(join(tmpdir(), 'attest-pytest-tmp-')));

// A pytest that is not pytest: first on the PATH in its own temp folder, it records how attest called it,
// runs the real pytest with the same arguments, then finds the report the attest plugin wrote (the file
// that appeared in a folder of the system temporary folder named in its arguments or environment, other
// than the bytecode folder) and edits it the way the test asks. Used only for reports real pytest cannot
// write on purpose. The edits lean on this much of the report: it is JSON lines, every record has kind,
// and version 0; a test's records carry its node id as a string field; its first such record is its
// start; the last line is the end of the session.
const STAND_IN = `#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const cfg = JSON.parse(fs.readFileSync(process.env.STAND_IN_CONFIG, 'utf8'));
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify(entry) + '\\n');
const tmp = fs.realpathSync(os.tmpdir());
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const bytecode = process.env.PYTHONPYCACHEPREFIX && real(process.env.PYTHONPYCACHEPREFIX);
const named = [...Object.entries(process.env).filter(([k]) => k !== 'PYTHONPYCACHEPREFIX').map(([, v]) => v), ...args]
  .flatMap((v) => String(v).split(/[=:,]/))
  .filter((v) => v.startsWith('/'))
  .map(real)
  .filter((p) => p && p.startsWith(tmp + path.sep) && p !== bytecode && !(bytecode && p.startsWith(bytecode + path.sep)));
const folders = [...new Set(named.map((p) => (fs.statSync(p).isDirectory() ? p : path.dirname(p))))];
const filesIn = () => folders.flatMap((f) => { try { return fs.readdirSync(f).map((n) => path.join(f, n)); } catch { return []; } })
  .filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
const before = new Set(filesIn());
log({ argv: args, cwd: process.cwd(), env: Object.keys(process.env) });
const r = spawnSync(cfg.python, ['-m', 'pytest', ...args], { stdio: 'inherit' });
const report = filesIn().filter((p) => !before.has(p) || named.includes(p)).find((p) => {
  try { JSON.parse(fs.readFileSync(p, 'utf8').split('\\n')[0]); return true; } catch { return false; }
});
const text = report ? fs.readFileSync(report, 'utf8') : '';
const recs = text.split('\\n').filter(Boolean);
const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
const holds = (o, id) => o && Object.keys(o).find((k) => o[k] === id);
let out = recs.slice();
let note = {};
const firstOf = (id) => out.findIndex((l) => holds(parse(l), id));
for (const e of cfg.edits || []) {
  if (e.kind === 'tear') { const last = out.pop(); out.push(last.slice(0, Math.floor(last.length / 2))); note.tornLine = out.length; }
  if (e.kind === 'version') out = out.map((l) => { const o = parse(l); if (o && 'version' in o) { o.version = e.value; note.versioned = true; } return JSON.stringify(o); });
  if (e.kind === 'insert') { out.splice(e.at === 'before' ? firstOf(e.nodeid) : e.at - 1, 0, JSON.stringify(e.record)); }
  if (e.kind === 'insertAfter') { const i = firstOf(e.nodeid); out.splice(i + 1, 0, JSON.stringify(e.record)); note.insertedLine = i + 2; }
  if (e.kind === 'unknownFields') out = out.map((l) => JSON.stringify({ ...parse(l), zzzNotKnown: { nested: [1, 2] } }));
  if (e.kind === 'dropField' || e.kind === 'wrongType') {
    const i = firstOf(e.nodeid); const o = parse(out[i]); const k = holds(o, e.nodeid);
    if (e.kind === 'dropField') delete o[k]; else o[k] = 42;
    out[i] = JSON.stringify(o); note.fieldLine = i + 1; note.field = k;
  }
  if (e.kind === 'dropStart') { const i = firstOf(e.nodeid); out.splice(i, 1); }
  if (e.kind === 'dropLast') out.pop();
}
if (report && (cfg.edits || []).length) fs.writeFileSync(report, out.join('\\n') + ((cfg.edits || []).some((e) => e.kind === 'tear') ? '' : '\\n'));
log({ report: report || null, lines: recs.length, note, status: r.status });
process.exit(r.status === null ? 1 : r.status);
`;

const standInPytest = (config = {}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'attest-stand-in-')));
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin', 'pytest'), STAND_IN);
  chmodSync(join(home, 'bin', 'pytest'), 0o755);
  const configFile = join(home, 'config.json');
  const logFile = join(home, 'calls.jsonl');
  const set = (next) =>
    writeFileSync(configFile, JSON.stringify({ python: PYTHON, ...next }));
  set(config);
  return {
    home,
    set,
    env: {
      PATH: `${join(home, 'bin')}:${PYTHON.includes('/') ? `${dirname(PYTHON)}:` : ''}${process.env.PATH}`,
      STAND_IN_CONFIG: configFile,
      STAND_IN_LOG: logFile,
    },
    calls: () =>
      existsSync(logFile)
        ? lines(readFileSync(logFile, 'utf8')).map((l) => JSON.parse(l))
        : [],
    started() {
      return this.calls().filter((c) => c.argv);
    },
    reports() {
      return this.calls().filter((c) => 'report' in c);
    },
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
};

// Launchers that are not the real ones: one script per name in its own temp folder, put first on the PATH by
// env(). Each records the words it was called with, then runs the words after run the way uv run, poetry run,
// pipenv run, pdm run and hatch run do, and exits the way they exited. The one named in LAUNCHER_FAIL prints the
// line poetry prints for a command it cannot find instead, and exits 1.
const STAND_IN_LAUNCHER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.LAUNCHER_LOG, JSON.stringify({ launcher: name, argv: args, cwd: process.cwd() }) + '\\n');
if (process.env.LAUNCHER_FAIL === name) { console.error('Command not found: ' + args[1]); process.exit(1); }
if (args[0] !== 'run' || !args[1]) { console.error(name + ': expected run <command>'); process.exit(2); }
const r = spawnSync(args[1], args.slice(2), { stdio: 'inherit' });
if (r.error) { console.error(name + ': ' + args[1] + ' ' + r.error.code); process.exit(1); }
process.exit(r.status === null ? 1 : r.status);
`;
const standInLaunchers = (names) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'attest-launchers-')));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const name of names) {
    writeFileSync(join(bin, name), STAND_IN_LAUNCHER);
    chmodSync(join(bin, name), 0o755);
  }
  const logFile = join(home, 'calls.jsonl');
  return {
    env: (over = {}) => ({
      ...over,
      PATH: `${bin}:${over.PATH ?? process.env.PATH}`,
      LAUNCHER_LOG: logFile,
    }),
    calls: () =>
      existsSync(logFile)
        ? lines(readFileSync(logFile, 'utf8')).map((l) => JSON.parse(l))
        : [],
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
};

// What the person typed, with the options attest adds before it taken off the front.
const typedPart = (argv, typed) => argv.slice(argv.length - typed.length);
const attestOptionsBefore = (argv, typed) => {
  const own = argv.slice(0, argv.length - typed.length);
  const pair = (a, b) => own.some((x, i) => x === a && own[i + 1] === b);
  return (
    pair('-p', 'attest_pytest_plugin') &&
    pair('-o', 'enable_assertion_pass_hook=true')
  );
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return !spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
    })
      .stdout.trim()
      .startsWith('Z');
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
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Every __pycache__ folder under a folder, from it.
const pycacheUnder = (root) => {
  const found = [];
  const walk = (at) => {
    for (const entry of readdirSync(join(root, at), { withFileTypes: true })) {
      const rel = at ? `${at}/${entry.name}` : entry.name;
      if (
        !entry.isDirectory() ||
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        rel === '.cache/attest-py-envs'
      )
        continue;
      if (entry.name === '__pycache__') found.push(rel);
      else walk(rel);
    }
  };
  walk('');
  return found.sort();
};

// The real path of a path that may be gone: its nearest folder that still exists, resolved through links, with
// the rest of the path after it. The report folder is deleted when the run ends, before a test reads what leaked.
const realOrGone = (path) => {
  if (!path.startsWith('/')) return null;
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return null;
    const real = realOrGone(parent);
    return real && join(real, path.slice(parent.length + 1));
  }
};

// The variables of an environment whose value names a path in the system temporary folder other than the
// bytecode folder, existing or gone. A value is split on =, :, commas and whitespace, the ways options and
// lists name a path.
const namingTemp = (env, temp, bytecode) =>
  Object.entries(env)
    .filter(([name]) => name !== 'TMPDIR')
    .filter(([, value]) =>
      String(value)
        .split(/[=:,\s]/)
        .map(realOrGone)
        .some(
          (real) =>
            real &&
            real.startsWith(`${temp}/`) &&
            real !== bytecode &&
            !real.startsWith(`${bytecode}/`),
        ),
    )
    .map(([name]) => name);

const gitStatus = (dir) =>
  spawnSync('git', ['status', '--porcelain', '--ignored'], {
    cwd: dir,
    encoding: 'utf8',
  })
    .stdout.split('\n')
    .filter(Boolean);

module.exports = {
  COULD_NOT_WRITE,
  COUNTING_OFF,
  CUT_SHORT,
  FIXTURES,
  INTERNAL_ERROR,
  NEEDS_GIT,
  NOTHING_RAN,
  PYTEST_ONLY,
  PYTHON,
  RECEIPTS_PATH,
  STOPPED,
  STOPPED_AFTER,
  STOPPED_EARLY,
  alive,
  attest,
  attestOptionsBefore,
  attestRun,
  attestRunAsync,
  attestSaid,
  cannotRunWith,
  couldNotCollect,
  failedTest,
  gitStatus,
  launcherFirst,
  missingTest,
  namingTemp,
  needsRewrite,
  neverEnds,
  noRun,
  notFound,
  notRun,
  oldPytest,
  outcomesIn,
  outside,
  ownOption,
  pause,
  put,
  pyEnv,
  pycacheUnder,
  pytestReady,
  requirePytest,
  pytestRepo,
  pythonWith,
  receiptsBytes,
  receiptsFile,
  receiptsOf,
  scratchTemp,
  seedReceipts,
  skippedFile,
  skippedTest,
  skippedXfail,
  staleRun,
  standInLaunchers,
  standInPytest,
  tempEntries,
  tempInside,
  testsIn,
  typedPart,
  unreadable,
  unverified,
  until,
  view,
  writeGateSpec,
};
