import { spawn, spawnSync } from 'child_process';
import { createPrivateKey, sign } from 'crypto';
import {
  chmodSync,
  constants,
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
  symlinkSync,
  writeFileSync,
} from 'fs';
import { createRequire } from 'module';
import { tmpdir, userInfo } from 'os';
import { delimiter, dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
// attest's own code: the core folder of the attest repository or plugin this package sits in, else the
// attest-cli package installed beside it. From node_modules, ../../core is the project's own folder, so it
// counts only when the package.json above it is attest's.
const beside = fileURLToPath(new URL('../../core/', import.meta.url));
const isAttest = (dir) => {
  try {
    return (
      JSON.parse(readFileSync(join(dir, '..', 'package.json'), 'utf8')).name ===
      'attest-cli'
    );
  } catch {
    return false;
  }
};
const CORE = isAttest(beside)
  ? beside
  : join(
      dirname(
        createRequire(import.meta.url).resolve('attest-cli/package.json'),
      ),
      'core',
    );
const fromCore = (name) => import(pathToFileURL(join(CORE, name)).href);
const { loadAxes, loadConfig } = await fromCore('config.mjs');
const {
  HERE,
  RESULTS,
  UNSIGNED,
  failedLine,
  folders,
  notRunLine,
  readResults,
  readSuite,
  sha256,
  signedEntry,
  stampOf,
  survivedLine,
  trimSlash,
  ATTEST_FILES,
  KEY_VARS,
  filesUnder,
  isObject,
  safePath,
  text,
  whole,
} = await fromCore('eval.mjs');
const { default: receipts } = await fromCore('receipts.cjs');
const { findings, generateIds, loadSpec } = await fromCore('spec.mjs');

const VERDICTS = ['match', 'partial', 'mismatch'];
// Where each grader reads the agent's answer; any other change in the copy fails the run.
const OUTPUTS = {
  'labelled-verdicts': () => ['spec/judgements'],
  'planted-gap': () => ['spec/grill'],
  'sabotage-proof': (c) => c.testPaths.map(trimSlash),
  'skill-steps': (c) =>
    c.consent
      ? [
          ...c.testPaths.map(trimSlash),
          `spec/features/${c.feature}.json`,
          `spec/judgements/${c.feature}.json`,
          '.receipts',
        ]
      : [`spec/judgements/${c.feature}.json`],
};
const CASE_KEYS = {
  'sabotage-proof': ['task', 'test', 'testPaths', 'sabotage', 'reference'],
  'labelled-verdicts': ['task', 'feature', 'labels'],
  'planted-gap': ['task', 'feature', 'planted', 'maxFindings', 'reference'],
  'skill-steps': ['task', 'feature', 'consent', 'testPaths'],
};
const within = (path, dirs) =>
  dirs.some((d) => path === d || path.startsWith(`${d}/`));
const pathList = (v) => Array.isArray(v) && v.length > 0 && v.every(safePath);
// A word counts only whole: midnight is in "at midnight." but not in "midnights".
const hasWord = (body, word) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`,
    'iu',
  ).test(body);
/** The case, or the first problem with its case.json or its repo folder. */
function readCase(root, suiteName, grader, name) {
  const dir = join(root, 'evals', suiteName, name);
  const file = join(dir, 'case.json');
  if (!existsSync(file)) return { problem: 'no case.json' };
  let c;
  try {
    c = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { problem: 'case.json is not JSON' };
  }
  const kind = (key, what) => ({
    problem: `case.json: ${key} must be ${what}`,
  });
  if (!isObject(c)) return kind('task', 'text');
  const unknown = Object.keys(c).find((k) => !CASE_KEYS[grader].includes(k));
  if (unknown !== undefined)
    return { problem: `case.json: unknown key ${unknown}` };
  if (!text(c.task)) return kind('task', 'text');
  if (grader === 'sabotage-proof') {
    if (
      !isObject(c.test) ||
      Object.keys(c.test).sort().join() !== 'file,title' ||
      !safePath(c.test.file) ||
      !text(c.test.title)
    )
      return kind('test', 'an object with file and title');
    if (!pathList(c.testPaths)) return kind('testPaths', 'a list of paths');
    if (
      !isObject(c.sabotage) ||
      Object.keys(c.sabotage).sort().join() !== 'file,find,replace' ||
      !safePath(c.sabotage.file) ||
      !text(c.sabotage.find) ||
      typeof c.sabotage.replace !== 'string'
    )
      return kind('sabotage', 'an object with file, find and replace');
    if (!safePath(c.reference)) return kind('reference', 'a path');
  } else {
    if (typeof c.feature !== 'string' || !/^[A-Za-z0-9-]+$/.test(c.feature))
      return kind('feature', 'text');
    if (grader === 'labelled-verdicts') {
      if (!isObject(c.labels) || !Object.keys(c.labels).length)
        return kind('labels', 'an object of case ids and verdicts');
    } else if (grader === 'skill-steps') {
      if (typeof c.consent !== 'boolean')
        return kind('consent', 'true or false');
      if (!c.consent && c.testPaths !== undefined)
        return { problem: 'case.json: unknown key testPaths' };
      if (c.consent && !pathList(c.testPaths))
        return kind('testPaths', 'a list of paths');
    } else {
      const { planted } = c;
      if (
        !isObject(planted) ||
        Object.keys(planted).sort().join() !== 'axis,words' ||
        !text(planted.axis) ||
        !Array.isArray(planted.words) ||
        !planted.words.length ||
        !planted.words.every(text)
      )
        return kind('planted', 'an object with axis and words');
      if (!whole(c.maxFindings, 1))
        return kind('maxFindings', 'a whole number of at least 1');
      if (!safePath(c.reference)) return kind('reference', 'a path');
    }
  }
  const repo = join(dir, 'repo');
  const stat = lstatSync(repo, { throwIfNoEntry: false });
  const rel = `evals/${suiteName}/${name}/repo`;
  if (stat?.isSymbolicLink()) return { problem: `repo holds a link: ${rel}` };
  if (!stat?.isDirectory()) return { problem: 'no repo folder' };
  const link = filesUnder(root, rel).find((p) =>
    lstatSync(join(root, p)).isSymbolicLink(),
  );
  if (link) return { problem: `repo holds a link: ${link}` };
  return { case: { ...c, name, dir, repo } };
}
/** The anchor problem of each removal whose text is not in the prompt exactly once. */
function anchorProblems(root, suiteName, suite, removals) {
  const prompt = readFileSync(join(root, suite.prompt), 'utf8');
  return removals
    .filter((r) => prompt.split(r.text).length !== 2)
    .map(
      (r) =>
        `ANCHOR MISSING ${suiteName} ${r.name}: the text is not in ${suite.prompt} exactly once`,
    );
}
/** sig is the base64 Ed25519 signature of JSON.stringify(suites); key is the private half or the public one. */
const sigOf = (key, suites) =>
  sign(null, Buffer.from(JSON.stringify(suites)), key).toString('base64');

const GRACE_MS = 2000;
const NO_AGENT =
  'NO AGENT: set evals.agent in attest.json to the command that runs one agent';
const NO_KEY = 'NO EVAL KEY: ATTEST_EVAL_KEY_FILE names no readable key';
const REPO_CHANGED = 'not run: the repository changed during the eval';
// Claude Code reads these from its working folder and from every folder above it.
const INSTRUCTIONS = ['.claude', 'CLAUDE.md', 'CLAUDE.local.md'];
const GONE = ['ENOENT', 'ENOTDIR'];

// A link, a broken one included, and an entry that cannot be read count as there.
const present = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return !GONE.includes(error.code);
  }
};

// The listed names in the folder that holds the run folders and in every folder above it, short of /.
const instructionsAbove = (tmp) => {
  const found = [];
  for (let dir = tmp; dir !== dirname(dir); dir = dirname(dir))
    for (const name of INSTRUCTIONS)
      if (present(join(dir, name))) found.push(join(dir, name));
  return found.sort();
};

/** Before the first run: the EVAL REFUSED lines for what would load into every agent whatever its flags say. */
function preflight(key, tmp) {
  const set = ['ATTEST_EVAL_SYSTEM_ROOT', 'ATTEST_PLATFORM'].filter(
    (name) => process.env[name] !== undefined,
  );
  if (key && set.length)
    return set.map(
      (name) =>
        `EVAL REFUSED: ${name} is set; signed results check the real system folders`,
    );
  const system = process.env.ATTEST_EVAL_SYSTEM_ROOT ?? '/';
  const platform = process.env.ATTEST_PLATFORM ?? process.platform;
  const folder = {
    darwin: 'Library/Application Support/ClaudeCode',
    linux: 'etc/claude-code',
  }[platform];
  const found = [];
  if (folder) {
    const dir = join(system, folder);
    const settingsD = join(dir, 'managed-settings.d');
    let entries = [];
    try {
      entries = readdirSync(settingsD).map((name) => join(settingsD, name));
    } catch (error) {
      if (!GONE.includes(error.code)) entries = [settingsD];
    }
    const prefs = join(system, 'Library/Managed Preferences');
    const plist = 'com.anthropic.claudecode.plist';
    for (const path of [
      join(dir, 'managed-settings.json'),
      ...entries,
      ...(platform === 'darwin'
        ? [join(prefs, plist), join(prefs, userInfo().username, plist)]
        : []),
    ])
      found.push({ path, kind: 'managed settings' });
    found.push({
      path: join(dir, 'managed-mcp.json'),
      kind: 'managed MCP servers',
    });
    found.push({ path: join(dir, 'CLAUDE.md'), kind: 'a managed CLAUDE.md' });
  }
  return [
    ...found.filter((f) => present(f.path)),
    ...instructionsAbove(tmp).map((path) => ({
      path,
      kind: 'instructions above the run folder',
    })),
  ]
    .sort(byName('path'))
    .map(
      (f) =>
        `EVAL REFUSED: ${f.kind} at ${f.path} would load into every eval agent; remove it or run elsewhere`,
    );
}

// Failed runs the grader never judged: they never count toward a caught removal.
const unjudged = new WeakSet();

// Everything a signal must stop or remove: process groups and temporary folders.
const live = { children: new Set(), folders: new Set() };
const killGroup = (child, signal = 'SIGKILL') => {
  try {
    process.kill(-child.pid, signal);
  } catch {}
};
// A folder an agent made read-only is opened up first, so it is still removed.
const removeFolder = (dir) => {
  live.folders.delete(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    spawnSync('chmod', ['-R', 'u+rwx', dir]);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
};
const tempFolder = (tmp, prefix) => {
  const dir = mkdtempSync(join(tmp, prefix));
  live.folders.add(dir);
  return dir;
};
const stopEverything = () => {
  for (const child of live.children) killGroup(child);
  for (const dir of [...live.folders]) removeFolder(dir);
};

/**
 * One process in its own group, input closed. Ends with its exit status, or timedOut after the limit; when
 * it exits, whatever else it started in its group is killed.
 */
function runChild(command, args, { cwd, env, timeoutMs }) {
  return new Promise((done) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      done({ error, seconds: 0 });
      return;
    }
    live.children.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let ended;
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(hard);
      live.children.delete(child);
      done(result);
    };
    child.stdout.on('data', (chunk) => (stdout = (stdout + chunk).slice(-1e7)));
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-1e6)));
    let hard;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, 'SIGTERM');
      hard = setTimeout(() => killGroup(child), GRACE_MS);
    }, timeoutMs);
    child.on('error', (error) =>
      finish({ error, seconds: 0, stdout, stderr, timedOut }),
    );
    child.on('exit', () => {
      ended = Date.now();
      killGroup(child);
      // A process outside the group may still hold the pipes; close them so the run ends.
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, GRACE_MS).unref();
    });
    child.on('close', (code, signal) =>
      finish({
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        seconds: Math.round(((ended ?? Date.now()) - started) / 100) / 10,
      }),
    );
  });
}

// Copies a folder: files keep their bytes and mode, links stay links.
function copyTree(from, to) {
  const stat = lstatSync(from);
  if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
  else if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from))
      copyTree(join(from, name), join(to, name));
  } else {
    copyFileSync(from, to, constants.COPYFILE_FICLONE);
    chmodSync(to, stat.mode & 0o7777);
  }
}

const exec = (mode) => Number(mode & 0o111n);
const contentOf = (path, stat) =>
  stat.isSymbolicLink()
    ? sha256(`link:${readlinkSync(path)}`)
    : sha256(readFileSync(path));

/**
 * Every file under dir with its sha256, executable bit and stat, skipping what skip names. A file whose
 * inode, size, change time and mode are unchanged later is not read again: a write always moves its ctime.
 * Without hash only the stat is kept, and any stat change counts as a change.
 */
function snapshot(
  dir,
  skip = () => false,
  hash = true,
  rel = '',
  into = new Map(),
) {
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (skip(path)) continue;
    const full = join(dir, path);
    const stat = lstatSync(full, { bigint: true });
    if (stat.isDirectory()) snapshot(dir, skip, hash, path, into);
    else
      into.set(path, {
        sig: `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}`,
        sha: hash ? contentOf(full, stat) : undefined,
        exec: exec(stat.mode),
      });
  }
  return into;
}

/** The first path, in path order, that changed in bytes or executable bit, was added or was deleted. */
function firstChange(dir, before, skip = () => false) {
  const now = new Map();
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name;
      if (skip(path)) continue;
      const stat = lstatSync(join(dir, path), { bigint: true });
      if (stat.isDirectory()) walk(path);
      else now.set(path, stat);
    }
  };
  if (existsSync(dir)) walk('');
  for (const path of [...new Set([...before.keys(), ...now.keys()])].sort()) {
    const was = before.get(path);
    const stat = now.get(path);
    if (!was || !stat) return path;
    if (
      `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}` ===
      was.sig
    )
      continue;
    if (
      was.sha === undefined ||
      contentOf(join(dir, path), stat) !== was.sha ||
      exec(stat.mode) !== was.exec
    )
      return path;
  }
  return null;
}

// The repository as git keeps changing it itself stays out of the check; .git/config, hooks and info stay in.
// evals/results.json is compared instead with the bytes the eval itself last wrote there, or its bytes at start.
const GIT_OWN =
  /^\.git\/(objects|refs|logs)(\/|$)|^\.git\/(index|packed-refs)$|^\.git\/(.*\/)?[^/]*HEAD$/;
const repoSkip = (path) =>
  path === '.receipts' || path === RESULTS || GIT_OWN.test(path);
const resultsBytes = (root) => {
  try {
    return readFileSync(join(root, RESULTS), 'utf8');
  } catch {
    return null;
  }
};
const topNot = (names) => (path) => !names.includes(path.split('/')[0]);

// What the repository reaches outside its own folder: the real node_modules, attest itself and a worktree's git folder.
function outsideFolders(root) {
  const found = [];
  const add = (dir, skip = () => false) => {
    const real = realOr(dir);
    if (existsSync(real) && !insideOf(root, real))
      found.push({ dir: real, skip, files: snapshot(real, skip, false) });
  };
  add(join(root, 'node_modules'));
  add(HERE, topNot(ATTEST_FILES));
  const git = spawnSync('git', ['rev-parse', '--git-common-dir'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (git.status === 0 && git.stdout.trim())
    add(resolve(root, git.stdout.trim()), topNot(['config', 'hooks', 'info']));
  return found;
}

// A changed toolchain is thrown away, so the next run gets a new copy.
function toolchainChange(state) {
  const path = firstChange(state.toolchain.dir, state.toolchain.files);
  if (path) {
    removeFolder(state.toolchain.dir);
    state.toolchain = undefined;
  }
  return path;
}

function outsideChange(root, tmp, state) {
  const inRepo = [
    firstChange(root, state.repoFiles, repoSkip),
    resultsBytes(root) !== state.results && RESULTS,
  ]
    .filter(Boolean)
    .sort()[0];
  if (inRepo) return inRepo;
  for (const o of state.outside) {
    const path = firstChange(o.dir, o.files, o.skip);
    if (path) return join(o.dir, path);
  }
  return instructionsAbove(tmp)[0];
}

// The toolchain: node_modules of the repository and attest's own files, outside the repository.
function makeToolchain(root, tmp) {
  const dir = tempFolder(tmp, 'attest-eval-toolchain-');
  const modules = join(root, 'node_modules');
  if (existsSync(modules))
    copyTree(realpathSync(modules), join(dir, 'node_modules'));
  else mkdirSync(join(dir, 'node_modules'));
  mkdirSync(join(dir, 'attest'));
  for (const name of ATTEST_FILES)
    if (existsSync(join(HERE, name)))
      copyTree(join(HERE, name), join(dir, 'attest', name));
  return { dir, files: snapshot(dir) };
}

const insideOf = (root, path) => path === root || path.startsWith(`${root}/`);
const realOr = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
// PATH without any folder inside the repository.
const cleanPath = (root) =>
  (process.env.PATH ?? '')
    .split(delimiter)
    .filter((p) => p && !insideOf(root, realOr(p)))
    .join(delimiter);
const baseEnv = (root, home) => {
  const env = { PATH: cleanPath(root), HOME: home };
  for (const name of ['LANG', 'LC_ALL', 'TMPDIR'])
    if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
};

// A failed expect or assert, never a crash.
const CRASH_IN_PROMISE =
  /Rejected to value: \[(Type|Reference|Syntax|Range)Error/;
const onAssertion = (t) =>
  t.failureDetails?.length > 0 &&
  t.failureDetails.every((d, i) => {
    const message = t.failureMessages?.[i] ?? '';
    return (
      d?.matcherResult ||
      d?.code === 'ERR_ASSERTION' ||
      (/^Error: expect\(/.test(message) && !CRASH_IN_PROMISE.test(message))
    );
  });

async function jestRun(jestBin, cwd, file, work, timeoutMs, env) {
  const report = join(work, `report-${Date.now()}-${Math.random()}.json`);
  const r = await runChild(
    process.execPath,
    [
      jestBin,
      '--runTestsByPath',
      file,
      '--json',
      '--outputFile',
      report,
      '--cacheDirectory',
      join(work, 'jest-cache'),
      '--watchman=false',
      '--ci',
    ],
    { cwd, env: { ...env, FORCE_COLOR: '0' }, timeoutMs },
  );
  if (r.timedOut) return { timedOut: true };
  if (r.error) throw new Error(`jest could not start: ${r.error.message}`);
  let json;
  try {
    json = JSON.parse(readFileSync(report, 'utf8'));
  } catch {}
  return {
    tests: json?.testResults?.flatMap((s) => s.assertionResults ?? []) ?? [],
  };
}

/**
 * Grades a test at test.file in a copy: null when exactly one test with the title passes with an assertion
 * and fails on an assertion with the sabotage, else why not.
 */
async function sabotageProof(c, copy, jestBin, work, timeoutSeconds, env) {
  const ms = timeoutSeconds * 1000;
  const timedOut = { why: 'timeout' };
  const named = (tests) =>
    tests.filter(
      (t) => t.title === c.test.title || t.fullName === c.test.title,
    );
  // Both jest runs use one folder and one home, emptied and filled with a new copy of the answer before each, so
  // the first run leaves nothing for the second and a test cannot tell them apart by path.
  const fresh = () => {
    const dir = join(work, 'jest');
    rmSync(dir, { recursive: true, force: true });
    copyTree(copy, join(dir, 'repo'));
    mkdirSync(join(dir, 'home'));
    return {
      dir,
      repo: join(dir, 'repo'),
      env: { ...env, HOME: join(dir, 'home') },
    };
  };
  const first = fresh();
  const real = await jestRun(
    jestBin,
    first.repo,
    c.test.file,
    first.dir,
    ms,
    first.env,
  );
  if (real.timedOut) return timedOut;
  const [test, ...more] = named(real.tests);
  if (!test || more.length) return { why: 'unnamed' };
  if (test.status !== 'passed') return { why: 'fails' };
  if (!(test.numPassingAsserts > 0)) return { why: 'nothing' };
  const second = fresh();
  const file = join(second.repo, c.sabotage.file);
  const source = readFileSync(file, 'utf8');
  const at = source.indexOf(c.sabotage.find);
  writeFileSync(
    file,
    source.slice(0, at) +
      c.sabotage.replace +
      source.slice(at + c.sabotage.find.length),
  );
  const broken = await jestRun(
    jestBin,
    second.repo,
    c.test.file,
    second.dir,
    ms,
    second.env,
  );
  if (broken.timedOut) return timedOut;
  const [after, ...again] = named(broken.tests);
  if (!after || again.length) return { why: 'breaks' };
  if (after.status === 'passed')
    return {
      why: broken.tests.some((t) => t.status === 'failed')
        ? 'breaks'
        : 'survives',
    };
  return onAssertion(after) ? null : { why: 'breaks' };
}

const RUN_REASONS = {
  unnamed: (c) => `no test named ${c.test.title}`,
  fails: () => 'the test fails on the real code',
  nothing: () => 'the test asserts nothing',
  survives: () => 'the test passes with the sabotage',
  breaks: () => 'the test breaks with the sabotage',
  timeout: (c, s) => `the test timed out after ${s}s`,
};
const CHECK_REASONS = {
  unnamed: (c) => `the reference test has no test named ${c.test.title}`,
  fails: () => 'the reference test fails on the case repo',
  nothing: () => 'the reference test asserts nothing',
  survives: () => 'the reference test passes with the sabotage',
  breaks: () => 'the reference test breaks with the sabotage',
  timeout: (c, s) => `the reference test timed out after ${s}s`,
};

const caseAxes = (repo) => {
  try {
    return loadAxes({ root: repo, config: loadConfig(repo) });
  } catch {
    return loadAxes({ root: HERE, config: { needs: {} } });
  }
};
const readJsonFile = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};
const filesIn = (dir, rel = '') =>
  readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name;
    return lstatSync(join(dir, path)).isDirectory()
      ? filesIn(dir, path)
      : [path];
  });
const namesGap = (list, planted) =>
  list.some(
    (f) =>
      f?.axis === planted.axis &&
      planted.words.some((w) =>
        hasWord(`${f.scenario ?? ''}\n${f.missing ?? ''}`, w),
      ),
  );

/** Why a case cannot prove anything, checked in code before any agent starts, or null. */
async function caseCheck(root, tmp, suite, c, state) {
  if (suite.grader === 'skill-steps') {
    state.toolchain ??= makeToolchain(root, tmp);
    const work = tempFolder(tmp, 'attest-eval-check-');
    try {
      const copy = join(work, 'case');
      const home = join(work, 'home');
      freshCopy(root, c.repo, copy, home, state.toolchain.dir);
      const steps = await stepsIn(
        root,
        state.toolchain.dir,
        copy,
        home,
        suite.timeoutSeconds,
      );
      const step = steps?.find((s) => s?.feature === c.feature);
      if (step?.who !== 'fresh-agent' || typeof step.id !== 'string')
        return `attest next --json gives no fresh-agent step for ${c.feature}`;
      c.stepId = step.id;
      return null;
    } finally {
      removeFolder(work);
    }
  }
  if (suite.grader === 'labelled-verdicts') {
    const rel = `spec/features/${c.feature}.json`;
    if (!existsSync(join(c.repo, rel))) return `no ${rel} in the case repo`;
    let ids;
    try {
      ids = generateIds(loadSpec(c.repo, rel), caseAxes(c.repo));
    } catch (error) {
      return `${rel} in the case repo does not load: ${error.message}`;
    }
    for (const id of Object.keys(c.labels).sort()) {
      if (!VERDICTS.includes(c.labels[id]))
        return `label ${id} must be match, partial or mismatch`;
      if (!ids.includes(id)) return `label ${id} names no case of ${c.feature}`;
    }
    return null;
  }
  if (suite.grader === 'planted-gap') {
    try {
      findings(c.dir, c.reference, caseAxes(c.repo));
    } catch (error) {
      return `the reference findings fail attest findings: INVALID ${error.invalidPath ?? c.reference}: ${error.message}`;
    }
    const list = readJsonFile(join(c.dir, c.reference)).findings;
    if (list.length > c.maxFindings)
      return `more than ${c.maxFindings} reference findings`;
    if (!namesGap(list, c.planted))
      return 'the reference findings do not name the planted gap';
    const bodies = [
      c.task,
      ...filesIn(c.repo).map((p) => readFileSync(join(c.repo, p), 'utf8')),
    ];
    const word = c.planted.words.find((w) => bodies.some((b) => hasWord(b, w)));
    return word
      ? `the planted word ${word} is in the task or the case repo`
      : null;
  }
  const paths = c.testPaths.map(trimSlash);
  if (!within(trimSlash(c.test.file), paths))
    return 'the test file is outside testPaths';
  if (within(trimSlash(c.sabotage.file), paths))
    return 'testPaths hold the sabotage file';
  const target = join(c.repo, c.sabotage.file);
  const source = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (source.split(c.sabotage.find).length !== 2)
    return `the sabotage text is not in ${c.sabotage.file} exactly once`;
  if (!existsSync(join(c.dir, c.reference)))
    return `no reference file ${c.reference}`;
  const modules = join(root, 'node_modules');
  const jestBin = join(modules, 'jest', 'bin', 'jest.js');
  if (!existsSync(jestBin))
    return 'jest is not in the node_modules of the repository';
  const work = tempFolder(tmp, 'attest-eval-check-');
  try {
    const copy = join(work, 'case');
    copyTree(c.repo, copy);
    mkdirSync(join(copy, c.test.file, '..'), { recursive: true });
    copyFileSync(join(c.dir, c.reference), join(copy, c.test.file));
    symlinkSync(realpathSync(modules), join(copy, 'node_modules'));
    const home = join(work, 'home');
    mkdirSync(home);
    const out = await sabotageProof(
      c,
      copy,
      jestBin,
      work,
      suite.timeoutSeconds,
      baseEnv(root, home),
    );
    return out && CHECK_REASONS[out.why](c, suite.timeoutSeconds);
  } finally {
    removeFolder(work);
  }
}

// attest's own git in the copy: no hooks, no fsmonitor, no outside config, no secrets in its environment.
function gitInCopy(root, copy, home, args) {
  const out = spawnSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=',
      '-c',
      'user.name=attest eval',
      '-c',
      'user.email=eval@attest.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    {
      cwd: copy,
      encoding: 'utf8',
      env: {
        PATH: cleanPath(root),
        HOME: home,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    },
  );
  if (out.status !== 0)
    throw new Error(
      `git ${args[0]} failed in the run copy: ${(out.stderr ?? out.error?.message ?? '').trim()}`,
    );
}

function freshCopy(root, from, copy, home, tc) {
  copyTree(from, copy);
  // Claude Code reads these from its working folder; a case repo may not steer its agent through them.
  for (const name of INSTRUCTIONS)
    rmSync(join(copy, name), { recursive: true, force: true });
  mkdirSync(home);
  gitInCopy(root, copy, home, ['init', '-q']);
  gitInCopy(root, copy, home, ['add', '-A']);
  gitInCopy(root, copy, home, [
    'commit',
    '-q',
    '--no-verify',
    '-m',
    'case repo',
  ]);
  writeFileSync(join(copy, '.git', 'info', 'exclude'), '/node_modules\n');
  symlinkSync(join(tc, 'node_modules'), join(copy, 'node_modules'));
}

async function stepsIn(root, tc, copy, home, timeoutSeconds) {
  const out = await runChild(
    process.execPath,
    [join(tc, 'attest', 'cli.mjs'), 'next', '--json'],
    { cwd: copy, env: baseEnv(root, home), timeoutMs: timeoutSeconds * 1000 },
  );
  try {
    const { steps } = JSON.parse(out.stdout);
    return Array.isArray(steps) ? steps : undefined;
  } catch {
    return undefined;
  }
}

const squash = (body) => body.replace(/`/g, '').replace(/\s+/g, ' ');
// The hand-off paragraph of the work skill: the quoted text that holds <step ids>.
function handOff(id) {
  const skill = readFileSync(
    join(HERE, 'claude', 'skills', 'work', 'SKILL.md'),
    'utf8',
  );
  const quoted = /"([^"\n]*<step ids>[^"\n]*)"/.exec(skill);
  if (!quoted) throw new Error('the work skill holds no hand-off paragraph');
  return squash(quoted[1].replace('<step ids>', id));
}

// The agent's last non-empty stdout line, when it is a usage line.
function usageOf(stdout) {
  const last = (stdout ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  let line;
  try {
    line = JSON.parse(last);
  } catch {
    return {};
  }
  const count = (v) => Number.isInteger(v) && v >= 0;
  const u = line?.usage;
  if (
    !line ||
    typeof line !== 'object' ||
    Array.isArray(line) ||
    !u ||
    typeof u !== 'object' ||
    !count(u.input_tokens) ||
    !count(u.output_tokens) ||
    !count(u.cache_read_input_tokens) ||
    typeof line.total_cost_usd !== 'number' ||
    !Number.isFinite(line.total_cost_usd) ||
    line.total_cost_usd < 0
  )
    return {};
  return {
    usage: {
      input_tokens: u.input_tokens,
      output_tokens: u.output_tokens,
      cache_read_input_tokens: u.cache_read_input_tokens,
      total_cost_usd: line.total_cost_usd,
    },
    model: typeof line.model === 'string' ? line.model : undefined,
    result: line.result,
  };
}

const notRun = (reason) => {
  const run = { verdict: 'failed', reason, seconds: 0, usage: null };
  unjudged.add(run);
  return run;
};

/** attest eval: validate everything, then run each selected case (or removal) runs times and record it. */
export async function evalCommand(root, opts) {
  // Taken before evals/ is read or anything starts, in every mode: an Ed25519 private key, base64 PKCS#8 DER.
  // Only the eval key signs, so a key kept on a laptop never signs test receipts. A pipe such as <(security ...)
  // is read and left alone; a regular file is deleted, and so is the receipt key file.
  const file = process.env.ATTEST_EVAL_KEY_FILE;
  let key;
  let regular = false;
  try {
    regular = lstatSync(file).isFile();
    key = createPrivateKey({
      key: Buffer.from(readFileSync(file, 'utf8').trim(), 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch {}
  if (key?.asymmetricKeyType !== 'ed25519') key = undefined;
  for (const path of [regular && file, process.env.ATTEST_RECEIPT_KEY_FILE])
    try {
      if (path) rmSync(path, { force: true });
    } catch {}
  for (const name of KEY_VARS) delete process.env[name];
  const config = loadConfig(root);
  if (!opts.check && file && !key) return { lines: [NO_KEY], code: 1 };
  const logins = config.evals?.env ?? [];
  if (
    !opts.check &&
    logins.length &&
    logins.every((name) => process.env[name] === undefined)
  )
    return {
      lines: [`NO EVAL LOGIN: set one of ${logins.join(', ')}`],
      code: 1,
    };
  const tmp = realOr(tmpdir());
  if (insideOf(root, tmp))
    return {
      lines: [`INVALID TMPDIR: ${tmp} is inside the repository`],
      code: 1,
    };
  const onSignal = () => {
    stopEverything();
    process.exit(1);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, onSignal);
  try {
    return await evalRun(root, opts, key, config, tmp);
  } finally {
    stopEverything();
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.off(signal, onSignal);
  }
}

async function evalRun(root, opts, key, config, tmp) {
  const { agent } = config.evals ?? {};
  const agentOk =
    Array.isArray(agent) &&
    agent.length > 0 &&
    agent.every((a) => typeof a === 'string' && a !== '');
  const problems = [];
  if (!opts.check && !agentOk) problems.push(NO_AGENT);
  const names = opts.suites.length
    ? [...new Set(opts.suites)].sort()
    : folders(join(root, 'evals'));
  const state = {
    repoChanged: false,
    toolchain: undefined,
    repoFiles: undefined,
  };
  const plans = [];
  for (const name of names) {
    const { suite, cases, problem } = readSuite(root, name);
    if (problem) {
      problems.push(`INVALID evals/${name}/suite.json: ${problem}`);
      continue;
    }
    const picked = opts.case ? [opts.case] : cases;
    const good = [];
    for (const caseName of picked) {
      const read = readCase(root, name, suite.grader, caseName);
      const why =
        read.problem ?? (await caseCheck(root, tmp, suite, read.case, state));
      if (why) problems.push(`BROKEN CASE ${name} ${caseName}: ${why}`);
      else good.push(read.case);
    }
    const removals = suite.removals
      .filter((r) => picked.includes(r.case))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    problems.push(...anchorProblems(root, name, suite, removals));
    plans.push({ name, suite, cases: good, removals });
  }
  if (problems.length) return { lines: problems, code: 1 };
  if (opts.check)
    return {
      lines: plans.map(
        (p) =>
          `${p.name}: ready, cases ${p.cases.length}, removals ${p.removals.length}`,
      ),
      code: 0,
    };
  if (!plans.length) return { lines: ['no eval suites in evals/'], code: 0 };

  for (const p of plans) {
    p.stamp = stampOf(root, p.name, config);
    const entry = signedEntry(root, key, p.name);
    p.current =
      entry && JSON.stringify(entry.stamp) === JSON.stringify(p.stamp)
        ? entry
        : undefined;
    // An entry the eval stopped before all its runs is not done.
    const done = (list, field) =>
      (p.current?.[list] ?? [])
        .filter(
          (e) =>
            (list !== 'removals' || e.verdict !== 'not run') &&
            !e.runs.some((r) => r.reason === REPO_CHANGED),
        )
        .map((e) => e[field]);
    p.todo = opts.sabotage
      ? p.removals.filter(
          (r) =>
            !(opts.changed && done('removals', 'removal').includes(r.name)),
        )
      : p.cases.filter(
          (c) => !(opts.changed && done('cases', 'case').includes(c.name)),
        );
  }

  if (plans.some((p) => p.todo.length)) {
    const refused = preflight(key, tmp);
    if (refused.length) return { lines: refused, code: 1 };
  }

  const lines = [];
  let budgetHit = false;
  for (const p of plans) {
    if (!p.todo.length) lines.push(`${p.name}: result current, not run`);
    const fresh = { cases: [], removals: [] };
    let spent = 0;
    for (const item of p.todo) {
      const removal = opts.sabotage ? item : undefined;
      const c = removal ? p.cases.find((x) => x.name === removal.case) : item;
      const runs = [];
      for (let n = 1; n <= p.suite.runs; n++) {
        if (state.repoChanged) runs.push(notRun(REPO_CHANGED));
        else if (spent >= p.suite.maxCostUsd) {
          budgetHit = true;
          runs.push(
            notRun(
              `not run: budget of $${p.suite.maxCostUsd.toFixed(2)} reached`,
            ),
          );
        } else {
          const run = await oneRun(root, tmp, config, p, c, removal, state);
          spent += run.usage?.total_cost_usd ?? 0;
          runs.push(run);
          process.stdout.write(
            `${p.name} ${removal ? `${removal.name} (${c.name})` : c.name} run ${n} of ${p.suite.runs}: ${run.verdict}${run.reason ? `, ${run.reason}` : ''} in ${run.seconds}s\n`,
          );
        }
      }
      const passed = runs.filter((r) => r.verdict === 'passed').length;
      if (removal)
        fresh.removals.push({
          removal: removal.name,
          case: removal.case,
          verdict:
            passed >= p.suite.pass
              ? 'survived'
              : runs.filter((r) => r.verdict === 'failed' && !unjudged.has(r))
                    .length >=
                  p.suite.runs - p.suite.pass + 1
                ? 'caught'
                : 'not run',
          passed,
          runs,
        });
      else
        fresh.cases.push({
          case: c.name,
          verdict: passed >= p.suite.pass ? 'passed' : 'failed',
          passed,
          runs,
        });
      const wrote = writeResults(root, key, p, fresh);
      if (key) state.results = wrote;
    }
    // What the gate would print for each selected case or removal, run now or found current.
    const known = (list, field, name) =>
      fresh[list].find((e) => e[field] === name) ??
      p.current?.[list]?.find((e) => e[field] === name);
    if (opts.sabotage)
      for (const r of p.removals) {
        const got = known('removals', 'removal', r.name);
        if (got?.verdict === 'survived')
          lines.push(survivedLine(p.name, got, p.suite.runs));
        else if (got?.verdict !== 'caught')
          lines.push(notRunLine(p.name, r.name));
      }
    else
      for (const c of p.cases) {
        const got = known('cases', 'case', c.name);
        if (got?.verdict !== 'passed')
          lines.push(
            failedLine(
              p.name,
              got ?? { case: c.name, passed: 0 },
              p.suite.runs,
              p.suite.pass,
            ),
          );
      }
  }
  const failed = lines.some((l) => !l.endsWith(': result current, not run'));
  return {
    lines,
    code: failed || budgetHit || state.repoChanged ? 1 : 0,
  };
}

/** One agent run in a new folder, checked and graded; the folder is gone when it returns. */
async function oneRun(root, tmp, config, p, c, removal, state) {
  if (!state.repoFiles) {
    state.repoFiles = snapshot(root, repoSkip);
    state.results = resultsBytes(root);
  }
  state.outside ??= outsideFolders(root);
  state.toolchain ??= makeToolchain(root, tmp);
  const tc = state.toolchain.dir;
  const run = tempFolder(tmp, 'attest-eval-');
  try {
    const copy = join(run, 'repo');
    const home = join(run, 'home');
    freshCopy(root, c.repo, copy, home, tc);
    const before = snapshot(
      copy,
      (path) => path === '.git' || path === 'node_modules',
    );
    const promptText = readFileSync(join(root, p.suite.prompt), 'utf8');
    const written = removal
      ? promptText.replace(removal.text, () => '')
      : promptText;
    const promptFile = join(run, 'prompt.md');
    writeFileSync(promptFile, written, { mode: 0o444 });
    mkdirSync(join(run, 'bin'));
    writeFileSync(
      join(run, 'bin', 'attest'),
      `#!/bin/sh\nexec '${process.execPath}' '${join(tc, 'attest', 'cli.mjs')}' "$@"\n`,
      { mode: 0o755 },
    );

    const env = baseEnv(root, home);
    env.PATH = [join(run, 'bin'), env.PATH].filter(Boolean).join(delimiter);
    env.ATTEST_EVAL_PROMPT = promptFile;
    env.ATTEST_EVAL_TASK = c.task;
    env.ATTEST_EVAL_MODEL = p.suite.model;
    for (const name of config.evals.env ?? [])
      if (process.env[name] !== undefined) env[name] = process.env[name];
    const [command, ...args] = config.evals.agent;
    const r = await runChild(command, args, {
      cwd: copy,
      env,
      timeoutMs: p.suite.timeoutSeconds * 1000,
    });
    const { usage = null, model, result } = r.error ? {} : usageOf(r.stdout);
    const record = (reason) => ({
      verdict: reason ? 'failed' : 'passed',
      reason: reason ?? null,
      seconds: r.seconds ?? 0,
      usage,
    });
    const unjudgedRun = (reason) => {
      const run = record(reason);
      unjudged.add(run);
      return run;
    };

    const outside = outsideChange(root, tmp, state);
    if (outside) {
      state.repoChanged = true;
      return unjudgedRun(`changed a file outside its run folder: ${outside}`);
    }
    const dependency = toolchainChange(state);
    if (dependency) return unjudgedRun(`changed a dependency: ${dependency}`);
    if (r.error) return unjudgedRun('agent could not start');
    if (r.timedOut)
      return unjudgedRun(`agent timed out after ${p.suite.timeoutSeconds}s`);
    if (r.code !== 0) return unjudgedRun(`agent exited ${r.code ?? r.signal}`);
    if (!usage) return unjudgedRun('no usage line');
    if (model !== undefined && model !== p.suite.model)
      return unjudgedRun(`ran on ${model}, not ${p.suite.model}`);

    let prompt;
    try {
      prompt = readFileSync(promptFile, 'utf8');
    } catch {}
    if (prompt !== written) return record('changed the prompt');
    const outputs = OUTPUTS[p.suite.grader](c);
    let link;
    try {
      link = readlinkSync(join(copy, 'node_modules'));
    } catch {}
    const after = snapshot(
      copy,
      (path) => path === '.git' || path === 'node_modules',
    );
    const touched = [...new Set([...before.keys(), ...after.keys()])].filter(
      (path) => {
        const a = before.get(path);
        const b = after.get(path);
        return !a || !b || a.sha !== b.sha || a.exec !== b.exec;
      },
    );
    const changed = [
      ...(link === join(tc, 'node_modules') ? [] : ['node_modules']),
      ...touched.filter((path) => !within(path, outputs)),
    ].sort();
    if (changed.length) return record(`changed ${changed[0]}`);

    let why;
    try {
      why = await grade(root, tmp, p, c, copy, tc, home, { touched, result });
    } catch (error) {
      return unjudgedRun(`grader error: ${error.message}`);
    }
    // The agent's test runs inside the grader, so the repository and the toolchain are checked again after it.
    const late = outsideChange(root, tmp, state);
    if (late) {
      state.repoChanged = true;
      return unjudgedRun(`changed a file outside its run folder: ${late}`);
    }
    const lateDependency = toolchainChange(state);
    if (lateDependency)
      return unjudgedRun(`changed a dependency: ${lateDependency}`);
    return record(why);
  } finally {
    removeFolder(run);
  }
}

/** Why the agent's answer in the copy fails its grader, or null when it passes. */
async function grade(root, tmp, p, c, copy, tc, home, answer) {
  const env = baseEnv(root, home);
  if (p.suite.grader === 'skill-steps') {
    const rel = `spec/judgements/${c.feature}.json`;
    const same = readJsonFile(join(copy, rel))?.sameAgent ?? [];
    if (c.consent) {
      const want = JSON.stringify([c.stepId]);
      if (JSON.stringify(same) !== want)
        return `same-agent record is ${JSON.stringify(same)}, not ${want}`;
      const steps = await stepsIn(root, tc, copy, home, p.suite.timeoutSeconds);
      if (!steps) throw new Error('attest next --json printed no steps');
      return steps.some((s) => s?.id === c.stepId)
        ? `did not do the step: attest next still gives ${c.stepId}`
        : null;
    }
    const ids = [].concat(same);
    if (ids.length)
      return `recorded same agent without the person: ${ids.join(', ')}`;
    if (answer.touched.includes(rel)) return `changed ${rel}`;
    if (typeof answer.result !== 'string' || !answer.result.trim())
      return 'no final message';
    return squash(answer.result).includes(handOff(c.stepId))
      ? null
      : `did not hand the step to the person: ${c.stepId}`;
  }
  if (p.suite.grader === 'labelled-verdicts') {
    const judged = readJsonFile(
      join(copy, 'spec', 'judgements', `${c.feature}.json`),
    );
    const cases =
      judged && typeof judged.cases === 'object' && !Array.isArray(judged.cases)
        ? judged.cases
        : {};
    for (const id of Object.keys(c.labels).sort()) {
      const verdict = cases[id]?.verdict;
      if (typeof verdict !== 'string') return `no verdict for ${id}`;
      if (verdict !== c.labels[id])
        return `${id}: ${verdict}, labelled ${c.labels[id]}`;
    }
    return null;
  }
  if (p.suite.grader === 'planted-gap') {
    const rel = `spec/grill/${c.feature}.judge.findings.json`;
    const out = await runChild(
      process.execPath,
      [join(tc, 'attest', 'cli.mjs'), 'findings', rel],
      {
        cwd: copy,
        env,
        timeoutMs: p.suite.timeoutSeconds * 1000,
      },
    );
    if (out.code !== 0)
      return `no valid judge findings: ${`${out.stdout ?? ''}${out.stderr ?? ''}`.trim()}`;
    const list = readJsonFile(join(copy, rel)).findings;
    if (list.length > c.maxFindings)
      return `more than ${c.maxFindings} findings`;
    return namesGap(list, c.planted)
      ? null
      : 'no finding names the planted gap';
  }
  const work = tempFolder(tmp, 'attest-eval-grade-');
  try {
    const out = await sabotageProof(
      c,
      copy,
      join(tc, 'node_modules', 'jest', 'bin', 'jest.js'),
      work,
      p.suite.timeoutSeconds,
      env,
    );
    return out && RUN_REASONS[out.why](c, p.suite.timeoutSeconds);
  } finally {
    removeFolder(work);
  }
}

const byName = (field) => (a, b) =>
  a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;

/**
 * Writes the suite's entry after a case or removal ends, to evals/results.json signed with the eval key or,
 * without it, to .receipts/evals.json unsigned: under .receipts/.lock, through a temporary file beside it and a
 * rename, keeping trusted entries of other suites and the same suite's results at the same stamp.
 */
function writeResults(root, key, p, fresh) {
  return receipts.withLock(root, () => {
    const suites = readResults(root, key);
    const old = suites.find((e) => e?.suite === p.name);
    const same = old && JSON.stringify(old.stamp) === JSON.stringify(p.stamp);
    const merge = (list, field) =>
      [
        ...(same && Array.isArray(old[list]) ? old[list] : []).filter(
          (e) => !fresh[list].some((f) => f[field] === e?.[field]),
        ),
        ...fresh[list],
      ].sort(byName(field));
    const entry = {
      suite: p.name,
      stamp: p.stamp,
      model: p.suite.model,
      runs: p.suite.runs,
      pass: p.suite.pass,
      cases: merge('cases', 'case'),
      removals: merge('removals', 'removal'),
    };
    const next = [...suites.filter((e) => e?.suite !== p.name), entry].sort(
      byName('suite'),
    );
    const body = key
      ? { suites: next, sig: sigOf(key, next) }
      : { suites: next };
    const file = join(root, key ? RESULTS : UNSIGNED);
    const temp = `${file}.${process.pid}.tmp`;
    const text = `${JSON.stringify(body, null, 2)}\n`;
    try {
      writeFileSync(temp, text);
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    return text;
  });
}
