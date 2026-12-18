// spec/features/npm-publish.json: attest installs from an npm tarball as attest-cli. Nothing here
// publishes: the tests pack the package locally and install that tarball with no network.
const { spawnSync } = require('child_process');
const {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { dirname, join, resolve, sep } = require('path');
const { REPO, git } = require('./support/repo');
const { cleanEnv, put, temp, upstream } = require('./support/plugin');

const pkgOf = (root) =>
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const VERSION = pkgOf(REPO).version;

const ROOT_FILES = ['package.json', 'README.md', 'LICENSE', 'cli.mjs'];
// git ls-files core adapters claude defaults at 39bb605, written out because a sabotage copy has no git.
const TRACKED = [
  'adapters/jest/reporter.cjs',
  'adapters/jest/setup.js',
  'adapters/pytest/attest_pytest_plugin.py',
  'claude/agents/test-architect.md',
  'claude/agents/test-judge.md',
  'claude/hooks/attest-guard.mjs',
  'claude/hooks/attest-stop.mjs',
  'claude/skills/spec-grill/SKILL.md',
  'claude/skills/work/SKILL.md',
  'core/adapter.mjs',
  'core/approval.mjs',
  'core/base.mjs',
  'core/collect.mjs',
  'core/config.mjs',
  'core/eval.mjs',
  'core/gate.mjs',
  'core/ids.mjs',
  'core/init.mjs',
  'core/intent.mjs',
  'core/join.mjs',
  'core/judge.mjs',
  'core/junit.mjs',
  'core/next.mjs',
  'core/pin.mjs',
  'core/proof.mjs',
  'core/pytest-proof.mjs',
  'core/pytest.mjs',
  'core/receipts.cjs',
  'core/report.mjs',
  'core/run.mjs',
  'core/sabotage.mjs',
  'core/spec.mjs',
  'core/swift.mjs',
  'core/util.mjs',
  'core/vendor.mjs',
  'defaults/hostile-axes.json',
];
const ALLOWED = [...ROOT_FILES, ...TRACKED].sort();

const AXES = [
  'unknown-state',
  'many-screens',
  'day-boundary',
  'two-writers',
  'not-stored',
  'offline-interrupted',
  'release-config',
];

const made = [];
const scratch = (prefix) => {
  const dir = temp(prefix);
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const cache = () => join(scratch('npm-publish-cache-'), 'npm');
const NPM_CACHE = cache();
const env = (extra = {}) =>
  cleanEnv({
    npm_config_cache: NPM_CACHE,
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    NODE_PATH: undefined,
    ...extra,
  });

const run = (cmd, args, { cwd, extra } = {}) => {
  const out = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: 180000,
    env: env(extra),
  });
  return {
    status: out.status,
    stdout: out.stdout ?? '',
    stderr: out.stderr ?? '',
  };
};

// Copies of the files the package is made of, from the working tree, so a variant can change one thing.
const copyPackage = (dest, { version, omit = [], files } = {}) => {
  for (const file of ALLOWED) {
    if (omit.some((prefix) => file.startsWith(prefix))) continue;
    mkdirSync(dirname(join(dest, file)), { recursive: true });
    cpSync(join(REPO, file), join(dest, file));
  }
  const pkg = pkgOf(dest);
  if (version) pkg.version = version;
  if (files) pkg.files = files;
  writeFileSync(
    join(dest, 'package.json'),
    `${JSON.stringify(pkg, null, 2)}\n`,
  );
  return dest;
};

const dryRun = (cwd) => {
  const out = run('npm', ['pack', '--dry-run', '--json'], { cwd });
  const [entry] = JSON.parse(out.stdout);
  return {
    filename: entry.filename,
    files: entry.files.map((f) => f.path).sort(),
  };
};

// The tarball npm pack makes, written under a scratch folder; the name is part of what the person sees.
const pack = (cwd, version) => {
  const dest = scratch('npm-publish-tgz-');
  const out = run('npm', ['pack', '--pack-destination', dest, '--json'], {
    cwd,
  });
  const [entry] = JSON.parse(out.stdout);
  expect(entry.filename).toBe(`attest-cli-${version}.tgz`);
  return join(dest, entry.filename);
};

let repoTarball;
const tarball = () => (repoTarball ??= pack(REPO, VERSION));

// What the person sees from npm pack: every way the package differs from the surface it promises.
const surfaceProblems = (pkg, packed) => {
  const problems = [];
  if (pkg.name !== 'attest-cli') problems.push(`NAME ${pkg.name}`);
  if ('private' in pkg) problems.push('PRIVATE "private" is set');
  if (JSON.stringify(pkg.bin) !== JSON.stringify({ attest: 'cli.mjs' }))
    problems.push(`BIN ${JSON.stringify(pkg.bin)}`);
  if (!Array.isArray(pkg.files) || pkg.files.length === 0)
    problems.push('FILES missing');
  for (const file of ALLOWED)
    if (!packed.includes(file)) problems.push(`MISSING ${file}`);
  for (const file of packed)
    if (!ALLOWED.includes(file))
      problems.push(
        /(^|\/)__pycache__\//.test(file) || file.endsWith('.pyc')
          ? `COMPILED ${file}`
          : `EXTRA ${file}`,
      );
  return problems;
};

// A consumer project: an empty git repository outside the attest repository, with the tarball installed.
const consumer = (tgz) => {
  const dir = scratch('npm-publish-consumer-');
  git(dir, 'init', '-q');
  writeFileSync(
    join(dir, 'package.json'),
    '{"name":"consumer","version":"1.0.0","private":true}\n',
  );
  const out = run(
    'npm',
    ['install', '--offline', '--no-audit', '--no-fund', tgz],
    { cwd: dir },
  );
  expect(out.stderr.split('\n').filter((l) => /ERR/.test(l))).toEqual([]);
  expect(out.status).toBe(0);
  return dir;
};

const npxAttest = (dir, args, { cwd = dir, extra } = {}) =>
  run('npx', ['-y', '--offline', 'attest', ...args], { cwd, extra });

const installedNames = (dir) =>
  readdirSync(join(dir, 'node_modules')).filter(
    (name) => !name.startsWith('.'),
  );

// A small project with one rule and one Jest test, and every hostile-axis case on the same test.
const TEST_FILE = 'greet.test.js';
const REF = `${TEST_FILE} > says hello`;
const PROVEN =
  "test('says hello', () => { expect('hello').toBe('hello'); });\n";
const EMPTY = "test('says hello', () => {});\n";

const smallProject = (dir, { written = false } = {}) => {
  if (!written) put(dir, 'attest.json', {});
  const cases = { 'R:hello': { sees: 'hello', tests: [REF] } };
  for (const axis of AXES) cases[`X:${axis}`] = { sees: 'hello', tests: [REF] };
  put(dir, 'spec/features/greet.json', {
    feature: 'greet',
    tier: 'T1',
    status: 'building',
    rules: [{ id: 'hello', ears: 'WHEN greeted THE app SHALL say hello' }],
    cases,
  });
  put(dir, TEST_FILE, PROVEN);
  put(dir, 'sub/.keep', '');
  put(
    dir,
    'jest.config.js',
    `module.exports = ${JSON.stringify({
      testEnvironment: 'node',
      testMatch: ['<rootDir>/*.test.js'],
      setupFilesAfterEnv: [
        '<rootDir>/node_modules/attest-cli/adapters/jest/setup.js',
      ],
      reporters: [
        'default',
        '<rootDir>/node_modules/attest-cli/adapters/jest/reporter.cjs',
      ],
    })};\n`,
  );
  put(dir, '.gitignore', 'node_modules/\n.receipts\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'small project');
};

// Jest from the attest repository's own node_modules, started by its file path.
const runJest = (dir) => {
  const out = run(
    process.execPath,
    [join(REPO, 'node_modules', 'jest', 'bin', 'jest.js'), '--ci'],
    { cwd: dir },
  );
  expect(out.status).toBe(0);
};

const gate = (dir, cwd = dir) => {
  const out = npxAttest(dir, ['gate', '--json'], { cwd });
  let body;
  try {
    body = JSON.parse(out.stdout);
  } catch {
    body = { notJson: `${out.stdout}${out.stderr}` };
  }
  return { status: out.status, body };
};

// The files cli.mjs reaches through import, import() and require with a relative path.
const importedBy = (entry) => {
  const seen = new Set();
  const walk = (file) => {
    const rel = file
      .slice(REPO.length + 1)
      .split(sep)
      .join('/');
    if (seen.has(rel)) return;
    seen.add(rel);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g,
    ))
      walk(resolve(dirname(file), match[1]));
  };
  walk(join(REPO, entry));
  return [...seen].sort();
};

test('package.json names attest-cli, installs the command attest, lists its files and is not private', () => {
  const pkg = pkgOf(REPO);
  expect(pkg.name).toBe('attest-cli');
  expect(pkg.bin).toEqual({ attest: 'cli.mjs' });
  expect(Array.isArray(pkg.files) && pkg.files.length > 0).toBe(true);
  expect('private' in pkg).toBe(false);
  expect(surfaceProblems(pkgOf(REPO), dryRun(REPO).files)).toEqual([]);
  expect(surfaceProblems({ ...pkg, private: true }, ALLOWED)).toEqual([
    'PRIVATE "private" is set',
  ]);
});

test('npm pack puts in exactly package.json, README, LICENSE, cli.mjs and the tracked files under core, adapters, claude and defaults', () => {
  const real = dryRun(REPO);
  expect(real.filename).toBe(`attest-cli-${VERSION}.tgz`);
  expect(real.files).toEqual(ALLOWED);
  expect(surfaceProblems(pkgOf(REPO), real.files)).toEqual([]);

  const planted = copyPackage(scratch('npm-publish-planted-'));
  mkdirSync(join(planted, 'adapters/pytest/__pycache__'), {
    recursive: true,
  });
  writeFileSync(
    join(planted, 'adapters/pytest/__pycache__/a.cpython-312.pyc'),
    'x',
  );
  writeFileSync(join(planted, 'core/stale.pyc'), 'x');
  expect(dryRun(planted).files).toEqual(ALLOWED);
});

test('every module the command line imports is in the tarball', () => {
  const packed = dryRun(REPO).files;
  const loaded = [...importedBy('cli.mjs'), 'defaults/hostile-axes.json'];
  expect(loaded.filter((file) => !packed.includes(file))).toEqual([]);
  expect(loaded.length).toBeGreaterThan(10);
});

test('the packed tarball installs offline into an empty folder and npx attest --version prints attest and the package version', () => {
  const dir = consumer(tarball());
  expect(dir.startsWith(REPO + sep)).toBe(false);
  expect(installedNames(dir)).toEqual(['attest-cli']);
  const out = npxAttest(dir, ['--version']);
  expect(out.stdout.trim()).toBe(`attest ${VERSION}`);
  expect(out.status).toBe(0);
});

test('npx run on the tarball itself prints the same version line, as npx attest-cli will', () => {
  const tgz = tarball();
  const out = run(
    'npx',
    ['-y', '--offline', `./${tgz.split(sep).pop()}`, '--version'],
    {
      cwd: dirname(tgz),
    },
  );
  expect(out.stdout.trim()).toBe(`attest ${VERSION}`);
  expect(out.status).toBe(0);
});

test('the installed attest passes the gate on a small project whose one case is proven', () => {
  const tag = `v${VERSION}`;
  const up = upstream([tag]);
  made.push(up.dir);
  const dir = consumer(tarball());
  expect(npxAttest(dir, ['init'], { extra: up.env }).status).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, 'attest.json'), 'utf8'))).toEqual({
    pin: { tag, commit: up.commits[tag] },
  });
  smallProject(dir, { written: true });
  runJest(dir);
  const out = gate(dir);
  expect(out.body).toEqual({
    ok: true,
    problems: [],
    specs: [
      {
        feature: 'greet',
        status: 'building',
        cases: 8,
        proven: 8,
        waived: 0,
      },
    ],
  });
  expect(out.status).toBe(0);
});

test('the installed attest fails the gate with NO ASSERTION when the test checks nothing', () => {
  const dir = consumer(tarball());
  smallProject(dir);
  writeFileSync(join(dir, TEST_FILE), EMPTY);
  runJest(dir);
  const out = gate(dir);
  expect(out.body.ok).toBe(false);
  expect(out.body.problems.map((p) => p.line)).toEqual([
    `NO ASSERTION greet R:hello ${REF}`,
    `NO ASSERTION greet X:unknown-state ${REF}`,
    `NO ASSERTION greet X:many-screens ${REF}`,
    `NO ASSERTION greet X:day-boundary ${REF}`,
    `NO ASSERTION greet X:two-writers ${REF}`,
    `NO ASSERTION greet X:not-stored ${REF}`,
    `NO ASSERTION greet X:offline-interrupted ${REF}`,
    `NO ASSERTION greet X:release-config ${REF}`,
  ]);
  expect(out.status).toBe(1);
});

const versions = (root) => {
  const marketplace = JSON.parse(
    readFileSync(join(root, '.claude-plugin/marketplace.json'), 'utf8'),
  );
  const entry = marketplace.plugins?.find((p) => p.name === 'attest');
  return [
    ['package.json', pkgOf(root).version],
    [
      '.claude-plugin/plugin.json',
      JSON.parse(readFileSync(join(root, '.claude-plugin/plugin.json'), 'utf8'))
        .version,
    ],
    ...[
      ['', marketplace.version],
      ['metadata ', marketplace.metadata?.version],
      ['plugin entry ', entry?.version],
    ]
      .filter(([, v]) => v !== undefined)
      .map(([where, v]) => [
        `.claude-plugin/marketplace.json ${where}`.trim(),
        v,
      ]),
  ];
};
const disagreement = (list) =>
  new Set(list.map(([, v]) => v)).size === 1
    ? []
    : list.map(([file, v]) => `${file} ${v}`);

test('package.json, the plugin manifest and any marketplace version carry one version, and a difference names each file and version', () => {
  expect(disagreement(versions(REPO))).toEqual([]);
  const copy = scratch('npm-publish-versions-');
  for (const file of [
    'package.json',
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
  ]) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(REPO, file), join(copy, file));
  }
  const pkg = pkgOf(copy);
  pkg.version = '0.5.1';
  writeFileSync(join(copy, 'package.json'), JSON.stringify(pkg));
  expect(disagreement(versions(copy))).toEqual([
    'package.json 0.5.1',
    `.claude-plugin/plugin.json ${VERSION}`,
  ]);
});

test("the installed attest init pins the release tag of its own version and that tag's commit", () => {
  const tag = `v${VERSION}`;
  const up = upstream([tag]);
  made.push(up.dir);
  const dir = consumer(tarball());
  const out = npxAttest(dir, ['init'], { extra: up.env });
  expect(out.status).toBe(0);
  expect(up.commits[tag]).toMatch(/^[0-9a-f]{40}$/);
  expect(JSON.parse(readFileSync(join(dir, 'attest.json'), 'utf8'))).toEqual({
    pin: { tag, commit: up.commits[tag] },
  });
});

test('the github pin lines in the README and getting started name the tag of the package version', () => {
  const pin = `npx github:pratikbodkhe/attest#v${VERSION} sync v${VERSION}`;
  for (const file of ['README.md', 'docs/getting-started.md']) {
    const lines = readFileSync(join(REPO, file), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    expect([file, lines.filter((l) => /^npx github:/.test(l))]).toEqual([
      file,
      [pin],
    ]);
  }
});

test('the README install section shows npx attest-cli init first, then the github pin command', () => {
  const lines = readFileSync(join(REPO, 'README.md'), 'utf8')
    .split('\n')
    .map((l) => l.trim());
  const commands = lines.flatMap((line, at) =>
    line.startsWith('npx ') ? [{ line, at }] : [],
  );
  const before = (at) => {
    let i = at - 1;
    while (i >= 0 && (lines[i] === '' || lines[i].startsWith('```'))) i--;
    return lines[i];
  };
  const [first, second] = commands;
  expect(first.line).toBe('npx attest-cli init');
  expect(before(first.at)).toBe(
    'attest is on npm as attest-cli, and the command it installs is attest. Run this from the repository root; it writes attest.json and .claude/settings.json:',
  );
  expect(second.line).toBe(
    `npx github:pratikbodkhe/attest#v${VERSION} sync v${VERSION}`,
  );
  expect(before(second.at)).toBe(
    'To commit a copy of attest into the repository instead, pinned to a release tag:',
  );
  const steps =
    'The steps below show a copy committed to `tools/attest/`. With the npm package, run `npm install --save-dev attest-cli`, then use `node_modules/attest-cli/` where a step says `tools/attest/`, and `npx attest` where it says `node tools/attest/cli.mjs`.';
  const close = lines.indexOf('```', first.at);
  let after = close + 1;
  while (lines[after] === '') after++;
  expect(lines[after].replace(/^(\d+\.\s+)/, '')).toBe(steps);
  expect(lines).toContain('/plugin marketplace add pratikbodkhe/attest');
  expect(lines).toContain('/plugin install attest@attest');
  expect(lines).toContain('Needs Claude Code 2.1.292 or newer.');
});

test('the installed attest prints the version of its own tarball, not another attest on PATH', () => {
  const pkgDir = copyPackage(scratch('npm-publish-v051-'), {
    version: '0.5.1',
  });
  const dir = consumer(pack(pkgDir, '0.5.1'));
  const bin = scratch('npm-publish-liar-');
  writeFileSync(join(bin, 'attest'), '#!/bin/sh\necho "attest 0.0.1"\n');
  chmodSync(join(bin, 'attest'), 0o755);
  const out = npxAttest(dir, ['--version'], {
    extra: { PATH: `${bin}:${process.env.PATH}` },
  });
  expect(out.stdout.trim()).toBe('attest 0.5.1');
  expect(out.status).toBe(0);
});

test('a files list that lets in spec, test or receipts fails with each extra path named', () => {
  const pkgDir = copyPackage(scratch('npm-publish-wide-'), {
    files: ['*'],
  });
  cpSync(
    join(REPO, 'spec/features/cli.json'),
    join(pkgDir, 'spec/features/cli.json'),
    {
      recursive: true,
    },
  );
  cpSync(join(REPO, 'test/cli.test.js'), join(pkgDir, 'test/cli.test.js'), {
    recursive: true,
  });
  const problems = surfaceProblems(pkgOf(pkgDir), dryRun(pkgDir).files);
  expect(problems).toContain('EXTRA spec/features/cli.json');
  expect(problems).toContain('EXTRA test/cli.test.js');
  expect(problems.filter((p) => !p.startsWith('EXTRA '))).toEqual([]);
});

test('a tarball without defaults fails the surface check and the installed gate', () => {
  const pkgDir = copyPackage(scratch('npm-publish-nodefaults-'), {
    omit: ['defaults/'],
  });
  expect(surfaceProblems(pkgOf(pkgDir), dryRun(pkgDir).files)).toEqual([
    'MISSING defaults/hostile-axes.json',
  ]);
  const dir = consumer(pack(pkgDir, VERSION));
  smallProject(dir);
  runJest(dir);
  const out = gate(dir);
  expect(out.body.ok).not.toBe(true);
  expect(out.status).toBe(1);
});

test("the attest that runs is the installed one inside the temp project, never the repository's cli.mjs", () => {
  const dir = consumer(tarball());
  expect(dir.startsWith(REPO + sep)).toBe(false);
  expect(env().NODE_PATH).toBeUndefined();
  expect(realpathSync(join(dir, 'node_modules/.bin/attest'))).toBe(
    realpathSync(join(dir, 'node_modules/attest-cli/cli.mjs')),
  );
  expect(realpathSync(join(dir, 'node_modules/attest-cli/cli.mjs'))).not.toBe(
    realpathSync(join(REPO, 'cli.mjs')),
  );
  expect(existsSync(join(dir, 'node_modules/attest'))).toBe(false);
  smallProject(dir);
  runJest(dir);
  const out = gate(dir);
  expect(out.body.ok).toBe(true);
  expect(out.status).toBe(0);
});

test('the installed attest answers the same from a subfolder of the project', () => {
  const dir = consumer(tarball());
  mkdirSync(join(dir, 'sub'));
  const top = npxAttest(dir, ['--version']);
  const sub = npxAttest(dir, ['--version'], { cwd: join(dir, 'sub') });
  expect([top.stdout.trim(), top.status]).toEqual([`attest ${VERSION}`, 0]);
  expect([sub.stdout.trim(), sub.status]).toEqual([`attest ${VERSION}`, 0]);
});

// The eval runner ships as its own package, attest-evals, packed from packages/attest-evals.
const EVALS = join(REPO, 'packages', 'attest-evals');
const NEEDS_EVALS =
  'attest eval needs the attest-evals package: npm install --save-dev attest-evals\n';
const packEvals = () => {
  const dest = scratch('npm-publish-evals-tgz-');
  const out = run('npm', ['pack', '--pack-destination', dest, '--json'], {
    cwd: EVALS,
  });
  const [entry] = JSON.parse(out.stdout);
  expect(entry.filename).toBe(`attest-evals-${VERSION}.tgz`);
  return join(dest, entry.filename);
};
// One of attest's own suites with its prompt, so attest eval --check has something to read.
const withSuite = (dir) => {
  cpSync(join(REPO, 'evals/test-judge'), join(dir, 'evals/test-judge'), {
    recursive: true,
  });
  mkdirSync(join(dir, 'claude/agents'), { recursive: true });
  cpSync(
    join(REPO, 'claude/agents/test-judge.md'),
    join(dir, 'claude/agents/test-judge.md'),
  );
  const suite = JSON.parse(
    readFileSync(join(REPO, 'evals/test-judge/suite.json'), 'utf8'),
  );
  const cases = readdirSync(join(REPO, 'evals/test-judge'), {
    withFileTypes: true,
  }).filter((e) => e.isDirectory()).length;
  return `test-judge: ready, cases ${cases}, removals ${suite.removals.length}\n`;
};
// Every file of the project outside node_modules and .git, with its bytes, so a write shows.
const filesOf = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .filter((f) => !/^(node_modules|\.git)\//.test(f))
    .sort()
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')]);

test('npm pack of attest-evals puts in exactly its package.json and run.mjs, at the version of attest', () => {
  const pkg = pkgOf(EVALS);
  expect({
    name: pkg.name,
    version: pkg.version,
    peer: pkg.peerDependencies,
    files: dryRun(EVALS).files,
  }).toEqual({
    name: 'attest-evals',
    version: VERSION,
    peer: { 'attest-cli': VERSION },
    files: ['package.json', 'run.mjs'],
  });
});

test('attest eval and attest eval --check from the tarball with no attest-evals installed print the install line, exit 1 and write nothing', () => {
  const dir = consumer(tarball());
  withSuite(dir);
  const before = filesOf(dir);
  const seen = [['eval', '--check'], ['eval']].map((args) => {
    const out = npxAttest(dir, args);
    return [out.stdout, out.status];
  });
  expect({ seen, files: filesOf(dir) }).toEqual({
    seen: [
      [NEEDS_EVALS, 1],
      [NEEDS_EVALS, 1],
    ],
    files: before,
  });
});

test("with the attest-evals tarball installed beside it, attest eval --check reads the suite as the repository does, and the project's own core folder is never loaded", () => {
  const dir = consumer(tarball());
  const ready = withSuite(dir);
  const out = run(
    'npm',
    ['install', '--offline', '--no-audit', '--no-fund', packEvals()],
    { cwd: dir },
  );
  expect(out.status).toBe(0);
  // The project's own core folder, where ../../core points from node_modules/attest-evals, is never loaded.
  mkdirSync(join(dir, 'core'), { recursive: true });
  for (const name of ['eval.mjs', 'config.mjs', 'spec.mjs', 'receipts.cjs'])
    writeFileSync(
      join(dir, 'core', name),
      "throw new Error('planted core loaded');\n",
    );
  const installed = npxAttest(dir, ['eval', '--check']);
  const fromRepo = run('node', [join(REPO, 'cli.mjs'), 'eval', '--check'], {
    cwd: dir,
  });
  expect([installed.stdout, installed.status]).toEqual([ready, 0]);
  expect([fromRepo.stdout, fromRepo.status]).toEqual([ready, 0]);
});

test('an attest installed in one folder, run on another project that holds its own attest-evals, never loads that one: it prints the install line, exits 1 and writes nothing', () => {
  const installed = consumer(tarball());
  const project = scratch('npm-publish-evaluated-');
  git(project, 'init', '-q');
  withSuite(project);
  mkdirSync(join(project, 'node_modules/attest-evals'), { recursive: true });
  writeFileSync(
    join(project, 'node_modules/attest-evals/package.json'),
    '{"name":"attest-evals","version":"0.0.0"}\n',
  );
  writeFileSync(
    join(project, 'node_modules/attest-evals/run.mjs'),
    "throw new Error('planted runner loaded');\n",
  );
  const before = filesOf(project);
  const out = run(
    'node',
    [join(installed, 'node_modules/attest-cli/cli.mjs'), 'eval', '--check'],
    { cwd: project },
  );
  expect({
    stdout: out.stdout,
    status: out.status,
    files: filesOf(project),
  }).toEqual({ stdout: NEEDS_EVALS, status: 1, files: before });
});
