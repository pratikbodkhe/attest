import { spawnSync } from 'child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative, resolve } from 'path';
import { carries } from './ids.mjs';
import receipts from './receipts.cjs';

const CONFIG = ['pytest.ini', '.pytest.ini', 'pytest.toml', '.pytest.toml'];
const LOCKS = [
  'pyproject.toml',
  'tox.ini',
  'setup.cfg',
  'setup.py',
  'uv.lock',
  'poetry.lock',
  'Pipfile.lock',
];
const NOT_PROOF = [
  '.git',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.tox',
  '.nox',
  '.receipts',
];

/** Whether a case runs pytest tests: its test file is Python. */
export const isPytest = (c) => !c.cmd && c.test?.endsWith('.py');

/** Test code: conftest.py, test_*.py, *_test.py, or a file in or under a folder named tests or test. */
export const pytestTestCode = (file) => {
  const parts = file.replace(/\\/g, '/').toLowerCase().split('/');
  const name = parts.pop();
  return (
    name === 'conftest.py' ||
    /^test_.*\.py$/.test(name) ||
    /_test\.py$/.test(name) ||
    parts.some((part) => part === 'tests' || part === 'test')
  );
};

/** The classes and test of a testName, split on > outside brackets so a parameter id may hold it. */
export function nameParts(testName) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < testName.length; i++) {
    if (testName[i] === '[') depth++;
    else if (testName[i] === ']') depth = Math.max(0, depth - 1);
    else if (!depth && testName.startsWith(' > ', i)) {
      parts.push(testName.slice(from, i));
      from = i + 3;
    }
  }
  return [...parts, testName.slice(from)];
}

const readIf = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

// The config pytest itself would load from this folder.
const hasConfig = (dir) =>
  CONFIG.some((name) => existsSync(join(dir, name))) ||
  /^\s*\[tool\.pytest(?:\.ini_options)?\]/m.test(
    readIf(join(dir, 'pyproject.toml')),
  ) ||
  /^\s*\[pytest\]/m.test(readIf(join(dir, 'tox.ini'))) ||
  /^\s*\[tool:pytest\]/m.test(readIf(join(dir, 'setup.cfg')));

const unreadable = (root, path) =>
  Object.assign(new Error(`cannot read ${path}`), {
    unreadable: relative(root, path),
  });

/**
 * Where a pytest case runs and every file its proof depends on besides nothing else: the folder of the
 * nearest config above the test file, or the top; the file it breaks, the test file, the test code and
 * tests folders under that folder, and the config and lock files there and at the top. A folder or file
 * that cannot be read gives invalid.
 */
export function pytestPackage(run, c) {
  const { root } = run;
  let dir = dirname(c.test);
  while (dir !== '.' && !hasConfig(join(root, dir))) dir = dirname(dir);
  const { ignore } = receipts.readTree(root);
  const found = new Set([c.file, c.test].filter(Boolean));
  const add = (path) => {
    const rel = relative(root, path).split(/[\\/]/).join('/');
    if (!receipts.ignored(ignore, rel)) found.add(rel);
  };
  try {
    for (const base of new Set([resolve(root, dir), root])) {
      for (const name of [...CONFIG, ...LOCKS])
        if (existsSync(join(base, name))) add(join(base, name));
      for (const name of readdirSync(base))
        if (/^requirements.*\.txt$/.test(name)) add(join(base, name));
    }
    const walk = (path, inTests, chain) => {
      let real;
      let names;
      try {
        real = realpathSync(path);
        names = readdirSync(path).sort();
      } catch {
        throw unreadable(root, path);
      }
      if (chain.includes(real)) return;
      for (const entry of names) {
        if (NOT_PROOF.includes(entry)) continue;
        const full = join(path, entry);
        const stat = statSync(full, { throwIfNoEntry: false });
        if (!stat) continue;
        if (stat.isDirectory()) {
          if (existsSync(join(full, 'pyvenv.cfg'))) continue;
          walk(full, inTests || entry === 'tests' || entry === 'test', [
            ...chain,
            real,
          ]);
        } else if (
          stat.isFile() &&
          (inTests ||
            entry === 'conftest.py' ||
            /^test_.*\.py$/.test(entry) ||
            /_test\.py$/.test(entry))
        )
          add(full);
      }
    };
    walk(resolve(root, dir), false, []);
  } catch (error) {
    if (!error.unreadable) throw error;
    return {
      invalid: `a file of the proof cannot be read: ${error.unreadable}`,
      unreadable: error.unreadable,
    };
  }
  return { dir, support: { files: [...found].sort() } };
}

/** Whether a file, relative to the repository, is one a pytest case's proof depends on. */
export const inPytestSupport = (support, rel) => support.files.includes(rel);

/** The python a pytest case runs: the active virtual environment, then .venv or venv at the top, then python3. */
export function pythonOf(root) {
  if (process.env.VIRTUAL_ENV)
    return join(process.env.VIRTUAL_ENV, 'bin', 'python');
  for (const folder of ['.venv', 'venv']) {
    const python = join(root, folder, 'bin', 'python');
    if (existsSync(python)) return python;
  }
  return 'python3';
}

export const canRunPytest = (python) =>
  spawnSync(python, ['-I', '-c', 'import pytest'], {
    stdio: 'ignore',
    cwd: tmpdir(),
  }).status === 0;

/** Whether a test is the one a case names by its classes and name, or a parameter set of it. */
export const isNamed = (c, file) => {
  if (c.case) return (t) => t.file === file && carries(c.case, file, t.name);
  const parts = nameParts(c.testName);
  const suites = parts.slice(0, -1);
  const last = parts.at(-1);
  return (t) =>
    t.file === file &&
    t.suites.length === suites.length &&
    suites.every((s, i) => s === t.suites[i]) &&
    (t.name === last || t.name.startsWith(`${last}[`));
};

/** Why a pytest case has no verdict yet, or null when exactly the named test, or every parameter set of the named function, ran. */
export function pytestInvalid(c, r, when) {
  if (!r.ran) return `pytest gave no result for the test ${when}`;
  const named = isNamed(c, c.test);
  const others = r.ran
    .filter((t) => !named(t))
    .map((t) => t.id)
    .sort();
  if (others.length) return `pytest also ran ${others[0]}`;
  if (!r.ran.length) return `pytest ran no test named ${c.testName ?? c.case}`;
  return null;
}

export const OTHER_FAILURE =
  'the test failed on something other than a failed assert, pytest.raises or pytest.warns';

/** The verdict of a broken run: null when it passed, caught, or the INVALID line. */
export function pytestVerdict(c, r, repoFile) {
  if (r.imported?.includes(repoFile))
    return `INVALID: ${c.name} (pytest imported ${c.file} from the repository, not from the copy)`;
  if (r.fileSkipped)
    return `INVALID: ${c.name} (pytest skipped the test with the break)`;
  const why = pytestInvalid(c, r, 'with the break');
  if (why) return `INVALID: ${c.name} (${why})`;
  if (r.ran.some((t) => t.outcome === 'skipped'))
    return `INVALID: ${c.name} (pytest skipped the test with the break)`;
  const failed = r.ran.filter((t) => t.outcome === 'failed');
  if (!failed.length) return null;
  return failed.every((t) => t.failure === 'check')
    ? 'caught'
    : `INVALID: ${c.name} (${OTHER_FAILURE})`;
}

export const pytestBaseline = (c, r) => {
  const why = pytestInvalid(c, r, 'before the break');
  if (why) return ['invalid', `INVALID: ${c.name} (${why})`];
  const bad = r.ran.find((t) => t.outcome !== 'passed');
  return [
    'baseline',
    `BASELINE FAILED: ${c.name} (pytest: ${bad.outcome} before any change)`,
  ];
};
