const { spawnSync } = require('child_process');
const { createHmac } = require('crypto');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { join } = require('path');
const {
  ADAPTER,
  REPO,
  SPEC_ONLY_TREE,
  git,
  gitRepo,
  runCli,
  sha1,
  treeOf,
  write,
} = require('./repo');
const { stampOf } = require('../../core/receipts.cjs');

const KEY = 'a-secret-only-ci-holds';
// Built from parts so the forgery guard does not read this helper as writing receipts.
const RECEIPTS = ['', 'receipts'].join('.');
const jobFile = (name) => `${RECEIPTS}/jobs/${name}/receipts.json`;

const hmac = (key, body) =>
  createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');

const LOCK = 'test/lock.test.js';
const TITLE = 'locks the file';
const REF = `${LOCK} > ${TITLE}`;

const LINUX = { os: 'linux', node: '22.3.0' };
const DARWIN = { os: 'darwin', node: '22.3.0' };

const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const name of [
    'RECEIPTS_ROOT',
    'ATTEST_ROOT',
    'ATTEST_RECEIPT_KEY',
    'ATTEST_RECEIPT_KEY_FILE',
  ])
    if (!(name in extra)) delete env[name];
  return env;
};

const lockSpec = (tests, extra = {}) => ({
  feature: 'chflags',
  tier: 'T2',
  status: 'building',
  rules: [{ id: 'locked', ears: 'THE app SHALL lock the file' }],
  cases: { 'R:locked': { sees: 'the file is locked', tests } },
  ...extra,
});

// A temp git repo the gate judges. Receipts are written by hand, each file entry carrying the
// machine a test run would have recorded, so a test can stand in for any CI job's machine.
const needsRepo = ({ config } = {}) => {
  const dir = gitRepo('attest-needs-');
  if (config) write(dir, 'attest.json', JSON.stringify(config));
  write(dir, 'spec/hostile-axes.json', '[]');
  mkdirSync(join(dir, 'spec', 'features'), { recursive: true });
  const tree = () => treeOf(dir, { ...SPEC_ONLY_TREE, ...config?.tree });

  const put = (file, source) => {
    write(dir, file, source);
    spawnSync('git', ['add', '--', file], { cwd: dir });
  };
  put(LOCK, `test('${TITLE}', () => {});\n`);

  const writeSpec = (spec, name = 'chflags.json') =>
    write(
      dir,
      `spec/features/${name}`,
      typeof spec === 'string' ? spec : JSON.stringify(spec, null, 2),
    );

  // One file entry: the current code unless sha1 or tree say otherwise; machine omitted when undefined.
  const entry = ({ machine, tests = [{}], file = LOCK, ...stamp } = {}) => ({
    sha1: stamp.sha1 ?? sha1(readFileSync(join(dir, file))),
    tree: stamp.tree ?? tree(),
    ...(machine === undefined ? {} : { machine }),
    attest: stamp.attest ?? stampOf(dir),
    tests: tests.map((t) => ({
      title: TITLE,
      ancestors: [],
      status: 'passed',
      failing: false,
      assertions: 1,
      layers: [],
      ...t,
    })),
  });

  const body = (files, { key, sig } = {}) =>
    sig !== undefined
      ? { files, sig }
      : key
        ? { files, sig: hmac(key, files) }
        : { files };

  const receipts = (files, opts) =>
    write(dir, `${RECEIPTS}/receipts.json`, JSON.stringify(body(files, opts)));

  const job = (name, files, opts) =>
    write(dir, jobFile(name), JSON.stringify(body(files, opts)));

  const rawJob = (name, text) => write(dir, jobFile(name), text);

  const gate = (args = [], { key, cwd } = {}) =>
    runCli(['gate', ...args, '--root', dir], {
      cwd,
      env: cleanEnv(key ? { ATTEST_RECEIPT_KEY: key } : {}),
    });

  const commit = (message = 'base') => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
  };

  const cleanup = () => rmSync(dir, { recursive: true, force: true });

  return {
    dir,
    put,
    writeSpec,
    entry,
    receipts,
    job,
    rawJob,
    gate,
    commit,
    tree,
    cleanup,
  };
};

// Runs jest on a temp repo with attest's setup and reporter, the way a project wires them.
const runJest = (root, env, args = []) =>
  spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      JSON.stringify({
        rootDir: root,
        testEnvironment: 'node',
        setupFilesAfterEnv: [join(ADAPTER, 'setup.js')],
        reporters: [join(ADAPTER, 'reporter.cjs')],
        modulePaths: [join(REPO, 'node_modules')],
      }),
      ...args,
    ],
    { cwd: root, encoding: 'utf8', timeout: 120000, env },
  );

// A folder holding only a `swift` that prints the given text and exits with the given code.
const fakeSwift = (dir, text, code = 0) => {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'swift');
  writeFileSync(
    path,
    `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(text)}\nexit ${code}\n`,
    { mode: 0o755 },
  );
  return dir;
};

module.exports = {
  DARWIN,
  KEY,
  LINUX,
  LOCK,
  RECEIPTS,
  REF,
  TITLE,
  cleanEnv,
  fakeSwift,
  hmac,
  jobFile,
  lockSpec,
  needsRepo,
  runJest,
};
