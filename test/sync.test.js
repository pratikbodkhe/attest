const {
  appendFileSync,
  existsSync,
  readdirSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join, relative } = require('path');
const {
  RECORDER,
  REPO,
  copyRuntime,
  git,
  gitRepo,
  runCli,
  sha256,
  treeOf,
  write,
} = require('./support/repo');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');

const listFiles = (dir) => {
  if (!existsSync(dir)) return [];
  const found = [];
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(relative(dir, path).split('\\').join('/'));
    }
  };
  walk(dir);
  return found.sort();
};

const readOrGone = (path) =>
  existsSync(path) ? readFileSync(path, 'utf8') : 'gone';

// Every entry under a project except .git, with file bytes, modes and link targets, so a
// failed sync can be checked byte for byte.
const snapshot = (root) => {
  const found = {};
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (at === root && entry.name === '.git') continue;
      const path = join(at, entry.name);
      const rel = relative(root, path);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) found[rel] = `link ${readlinkSync(path)}`;
      else if (stat.isDirectory()) {
        found[rel] = `folder ${(stat.mode & 0o777).toString(8)}`;
        walk(path);
      } else
        found[rel] =
          `file ${(stat.mode & 0o777).toString(8)} ${sha256(readFileSync(path))}`;
    }
  };
  walk(root);
  return found;
};

const readVersion = (root) =>
  JSON.parse(readFileSync(join(root, 'tools', 'attest', 'VERSION'), 'utf8'));

const V1 = {
  'cli.mjs': '// attest cli v1\n',
  'core/old.mjs': 'export const old = 1;\n',
  'adapters/jest/setup.js': '// setup v1\n',
  'claude/skills/spec-grill/SKILL.md': '# spec-grill v1\n',
  'claude/agents/test-architect.md': '# test-architect v1\n',
  'README.md': '# attest\n',
  LICENSE: 'MIT License\n',
  'package.json': '{"name":"attest"}\n',
  'test/cli.test.js': "test('x', () => {});\n",
  'docs/design/contract.md': '# contract\n',
  'docs/reference.md': '# reference\n',
  'package-lock.json': '{"lockfileVersion":3}\n',
  'jest.config.js': 'module.exports = {};\n',
  'attest.json': '{ "guardRoots": [] }\n',
  '.github/workflows/test.yml': 'name: tests\n',
  '.nvmrc': '23.11.0\n',
  'spec/features/x.json': '{"feature":"x"}\n',
};

const V1_VENDORED = [
  'LICENSE',
  'README.md',
  'adapters/jest/setup.js',
  'claude/agents/test-architect.md',
  'claude/skills/spec-grill/SKILL.md',
  'cli.mjs',
  'core/old.mjs',
  'docs/reference.md',
];

const V2_CHANGES = {
  'cli.mjs': '// attest cli v2\n',
  'core/new.mjs': 'export const fresh = 2;\n',
  'claude/skills/spec-grill/SKILL.md': '# spec-grill v2\n',
  'claude/agents/reviewer.md': '# reviewer v2\n',
};

const V2_REMOVED = [
  'core/old.mjs',
  'claude/agents/test-architect.md',
  'core/after-tag.mjs',
];

const V1_SYNC_LINES = [
  'added .claude/agents/test-architect.md',
  'added .claude/skills/spec-grill/SKILL.md',
  'added tools/attest/LICENSE',
  'added tools/attest/README.md',
  'added tools/attest/adapters/jest/setup.js',
  'added tools/attest/claude/agents/test-architect.md',
  'added tools/attest/claude/skills/spec-grill/SKILL.md',
  'added tools/attest/cli.mjs',
  'added tools/attest/core/old.mjs',
  'added tools/attest/docs/reference.md',
];

const V2_UPGRADE_LINES = [
  'added .claude/agents/reviewer.md',
  'removed .claude/agents/test-architect.md',
  'changed .claude/skills/spec-grill/SKILL.md',
  'added tools/attest/claude/agents/reviewer.md',
  'removed tools/attest/claude/agents/test-architect.md',
  'changed tools/attest/claude/skills/spec-grill/SKILL.md',
  'changed tools/attest/cli.mjs',
  'added tools/attest/core/new.mjs',
  'removed tools/attest/core/old.mjs',
];

const commitV1 = (source) => {
  for (const [file, body] of Object.entries(V1)) write(source, file, body);
  git(source, 'add', '.');
  git(source, 'commit', '-q', '-m', 'v1');
  git(source, 'tag', '-a', 'v0.1.0', '-m', 'v0.1.0');
  return git(source, 'rev-parse', 'v0.1.0^{commit}');
};

const SKILL = ['.claude', 'skills', 'spec-grill', 'SKILL.md'];

const V2_VENDORED = [
  'LICENSE',
  'README.md',
  'adapters/jest/setup.js',
  'claude/agents/reviewer.md',
  'claude/skills/spec-grill/SKILL.md',
  'cli.mjs',
  'core/new.mjs',
  'docs/reference.md',
];

describe('syncing a tagged attest into a project', () => {
  let source;
  let target;
  let commits;

  const contentAt = (tag, file) =>
    tag === 'v0.1.0' ? V1[file] : (V2_CHANGES[file] ?? V1[file]);

  const expectedVersion = (tag, files) => ({
    tag,
    commit: commits[tag],
    files: Object.fromEntries(files.map((f) => [f, sha256(contentAt(tag, f))])),
    claude: Object.fromEntries(
      files
        .filter((f) => f.startsWith('claude/'))
        .map((f) => [`.${f}`, sha256(contentAt(tag, f))]),
    ),
  });

  const sync = (...args) =>
    runCli(['sync', ...args, '--from', source, '--root', target]);

  beforeAll(() => {
    source = gitRepo('attest-source-');
    for (const [file, body] of Object.entries(V1)) write(source, file, body);
    write(source, 'node_modules/left/index.js', 'module.exports = 1;\n');
    git(source, 'add', '.');
    git(source, 'add', '-f', 'node_modules/left/index.js');
    git(source, 'commit', '-q', '-m', 'v1');
    git(source, 'tag', '-a', 'v0.1.0', '-m', 'v0.1.0');
    write(source, 'core/after-tag.mjs', 'export const later = 1;\n');
    git(source, 'add', '.');
    git(source, 'commit', '-q', '-m', 'after the tag');
    for (const [file, body] of Object.entries(V2_CHANGES))
      write(source, file, body);
    for (const file of V2_REMOVED) rmSync(join(source, file));
    git(source, 'add', '-A');
    git(source, 'commit', '-q', '-m', 'v2');
    git(source, 'tag', '-a', 'v0.2.0', '-m', 'v0.2.0');
    git(source, 'branch', 'v3.0.0');
    git(source, 'rm', '-q', 'claude/agents/reviewer.md');
    git(source, 'commit', '-q', '-m', 'v3 drops the reviewer agent');
    git(source, 'tag', '-a', 'v0.3.0', '-m', 'v0.3.0');
    write(source, 'scratch.txt', 'never committed\n');
    commits = {
      'v0.1.0': git(source, 'rev-parse', 'v0.1.0^{commit}'),
      'v0.2.0': git(source, 'rev-parse', 'v0.2.0^{commit}'),
    };
  });

  afterAll(() => {
    if (source) rmSync(source, { recursive: true, force: true });
  });

  beforeEach(() => {
    target = gitRepo('attest-target-');
    write(target, '.claude/skills/own-skill/SKILL.md', '# mine\n');
  });

  afterEach(() => {
    if (target) rmSync(target, { recursive: true, force: true });
    target = undefined;
  });

  it('vendors exactly the tagged tree without tests, docs, git or node_modules, records every hash, and installs the skill and agent', () => {
    const out = sync('v0.1.0');
    expect({
      out,
      vendored: listFiles(join(target, 'tools', 'attest')),
      version: readVersion(target),
      claude: listFiles(join(target, '.claude')),
      skill: readFileSync(
        join(target, '.claude', 'skills', 'spec-grill', 'SKILL.md'),
        'utf8',
      ),
      agent: readFileSync(
        join(target, '.claude', 'agents', 'test-architect.md'),
        'utf8',
      ),
      own: readFileSync(
        join(target, '.claude', 'skills', 'own-skill', 'SKILL.md'),
        'utf8',
      ),
    }).toEqual({
      out: {
        status: 0,
        lines: [
          ...V1_SYNC_LINES,
          `synced attest v0.1.0 at ${commits['v0.1.0']}`,
        ],
      },
      vendored: [...V1_VENDORED, 'VERSION'].sort(),
      version: expectedVersion('v0.1.0', V1_VENDORED),
      claude: [
        'agents/test-architect.md',
        'skills/own-skill/SKILL.md',
        'skills/spec-grill/SKILL.md',
      ],
      skill: '# spec-grill v1\n',
      agent: '# test-architect v1\n',
      own: '# mine\n',
    });
  });

  it("upgrades to a newer tag, naming each file added, changed or removed, and leaves the project's own skills alone", () => {
    sync('v0.1.0');
    const out = sync('v0.2.0');
    expect({
      out,
      vendored: listFiles(join(target, 'tools', 'attest')),
      version: readVersion(target),
      claude: listFiles(join(target, '.claude')),
      skill: readFileSync(
        join(target, '.claude', 'skills', 'spec-grill', 'SKILL.md'),
        'utf8',
      ),
      cli: readFileSync(join(target, 'tools', 'attest', 'cli.mjs'), 'utf8'),
    }).toEqual({
      out: {
        status: 0,
        lines: [
          ...V2_UPGRADE_LINES,
          `synced attest v0.2.0 at ${commits['v0.2.0']}`,
        ],
      },
      vendored: [...V2_VENDORED, 'VERSION'].sort(),
      version: expectedVersion('v0.2.0', V2_VENDORED),
      claude: [
        'agents/reviewer.md',
        'skills/own-skill/SKILL.md',
        'skills/spec-grill/SKILL.md',
      ],
      skill: '# spec-grill v2\n',
      cli: '// attest cli v2\n',
    });
  });

  it('removes the package, config, CI and spec files an older copy vendored, naming each', () => {
    sync('v0.1.0');
    const dir = join(target, 'tools', 'attest');
    const versionFile = join(dir, 'VERSION');
    const version = JSON.parse(readFileSync(versionFile, 'utf8'));
    for (const file of [
      'package.json',
      'package-lock.json',
      'jest.config.js',
      'attest.json',
      '.github/workflows/test.yml',
      '.nvmrc',
      'spec/features/x.json',
    ]) {
      write(dir, file, V1[file]);
      version.files[file] = sha256(V1[file]);
    }
    writeFileSync(versionFile, JSON.stringify(version));
    const out = sync('v0.2.0');
    expect({
      out,
      vendored: listFiles(dir),
      version: readVersion(target),
    }).toEqual({
      out: {
        status: 0,
        lines: [
          'added .claude/agents/reviewer.md',
          'removed .claude/agents/test-architect.md',
          'changed .claude/skills/spec-grill/SKILL.md',
          'removed tools/attest/.github/workflows/test.yml',
          'removed tools/attest/.nvmrc',
          'removed tools/attest/attest.json',
          'added tools/attest/claude/agents/reviewer.md',
          'removed tools/attest/claude/agents/test-architect.md',
          'changed tools/attest/claude/skills/spec-grill/SKILL.md',
          'changed tools/attest/cli.mjs',
          'added tools/attest/core/new.mjs',
          'removed tools/attest/core/old.mjs',
          'removed tools/attest/jest.config.js',
          'removed tools/attest/package-lock.json',
          'removed tools/attest/package.json',
          'removed tools/attest/spec/features/x.json',
          `synced attest v0.2.0 at ${commits['v0.2.0']}`,
        ],
      },
      vendored: [...V2_VENDORED, 'VERSION'].sort(),
      version: expectedVersion('v0.2.0', V2_VENDORED),
    });
  });

  it('names no file when the same tag is synced again', () => {
    sync('v0.2.0');
    expect(sync('v0.2.0')).toEqual({
      status: 0,
      lines: [`synced attest v0.2.0 at ${commits['v0.2.0']}`],
    });
  });

  it('leaves the vendored copy as it was when the tag does not exist', () => {
    sync('v0.1.0');
    const before = readVersion(target);
    const out = sync('v9.9.9');
    expect({
      out,
      vendored: listFiles(join(target, 'tools', 'attest')),
      version: readVersion(target),
    }).toEqual({
      out: { status: 1, lines: [`SYNC FAILED: no tag v9.9.9 in ${source}`] },
      vendored: [...V1_VENDORED, 'VERSION'].sort(),
      version: before,
    });
  });

  it('never removes a file outside .claude/skills or .claude/agents, whatever the old VERSION lists', () => {
    sync('v0.1.0');
    write(target, 'precious.txt', 'keep me\n');
    write(target, '.claude/settings.json', '{}\n');
    const versionFile = join(target, 'tools', 'attest', 'VERSION');
    const version = JSON.parse(readFileSync(versionFile, 'utf8'));
    version.files['claude/skills/../../precious.txt'] = sha256('keep me\n');
    version.files['claude/agents/../settings.json'] = sha256('{}\n');
    version.claude = {
      ...version.claude,
      '.claude/skills/../../precious.txt': sha256('keep me\n'),
      '.claude/agents/../settings.json': sha256('{}\n'),
    };
    writeFileSync(versionFile, JSON.stringify(version));
    const out = sync('v0.2.0');
    expect({
      out,
      precious: readOrGone(join(target, 'precious.txt')),
      settings: readOrGone(join(target, '.claude', 'settings.json')),
    }).toEqual({
      out: {
        status: 0,
        lines: [
          ...V2_UPGRADE_LINES,
          `synced attest v0.2.0 at ${commits['v0.2.0']}`,
        ],
      },
      precious: 'keep me\n',
      settings: '{}\n',
    });
  });

  it('changes nothing when a step fails part way, and says why', () => {
    sync('v0.1.0');
    rmSync(join(target, '.claude', 'agents'), { recursive: true, force: true });
    write(target, '.claude/agents', 'a file where a folder should be\n');
    const before = snapshot(target);
    const out = sync('v0.2.0');
    expect({ out, unchanged: snapshot(target) }).toEqual({
      out: {
        status: 1,
        lines: ['SYNC FAILED: .claude/agents is not a folder'],
      },
      unchanged: before,
    });
  });

  it('refuses to replace a .claude copy the project made read-only, and changes nothing', () => {
    sync('v0.1.0');
    chmodSync(join(target, ...SKILL), 0o444);
    const before = snapshot(target);
    const out = sync('v0.2.0');
    expect({ out, unchanged: snapshot(target) }).toEqual({
      out: {
        status: 1,
        lines: ['SYNC FAILED: .claude/skills/spec-grill/SKILL.md is read-only'],
      },
      unchanged: before,
    });
  });

  it('never deletes a dropped agent through a symlinked .claude folder', () => {
    sync('v0.2.0');
    const outside = realpathSync(
      mkdtempSync(join(tmpdir(), 'attest-outside-')),
    );
    try {
      writeFileSync(join(outside, 'reviewer.md'), '# reviewer v2\n');
      rmSync(join(target, '.claude', 'agents'), {
        recursive: true,
        force: true,
      });
      symlinkSync(outside, join(target, '.claude', 'agents'));
      const before = snapshot(target);
      const out = sync('v0.3.0');
      expect({
        out,
        unchanged: snapshot(target),
        outside: readOrGone(join(outside, 'reviewer.md')),
      }).toEqual({
        out: { status: 1, lines: ['SYNC FAILED: .claude/agents is a symlink'] },
        unchanged: before,
        outside: '# reviewer v2\n',
      });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("never writes through a symlink in the project's .claude", () => {
    sync('v0.1.0');
    write(target, 'outside.md', 'not attest\n');
    rmSync(join(target, ...SKILL));
    symlinkSync(join(target, 'outside.md'), join(target, ...SKILL));
    const out = sync('v0.2.0');
    expect({
      out,
      outside: readFileSync(join(target, 'outside.md'), 'utf8'),
      version: readVersion(target),
    }).toEqual({
      out: {
        status: 1,
        lines: ['SYNC FAILED: .claude/skills/spec-grill/SKILL.md is a symlink'],
      },
      outside: 'not attest\n',
      version: expectedVersion('v0.1.0', V1_VENDORED),
    });
  });

  it("refuses a branch that only shares a tag's name", () => {
    const out = sync('v3.0.0');
    expect({
      out,
      vendored: listFiles(join(target, 'tools', 'attest')),
    }).toEqual({
      out: { status: 1, lines: [`SYNC FAILED: no tag v3.0.0 in ${source}`] },
      vendored: [],
    });
  });
});

describe('a source whose path starts with a dash', () => {
  let parent;
  let target;
  let commit;

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'attest-dash-')));
    mkdirSync(join(parent, '-attest-source'));
    git(join(parent, '-attest-source'), 'init', '-q');
    commit = commitV1(join(parent, '-attest-source'));
    target = gitRepo('attest-dash-target-');
  });

  afterAll(() => {
    if (parent) rmSync(parent, { recursive: true, force: true });
    if (target) rmSync(target, { recursive: true, force: true });
  });

  it('is read as a path, never as a git option', () => {
    expect(
      runCli(['sync', 'v0.1.0', '--from', '-attest-source', '--root', target], {
        cwd: parent,
      }),
    ).toEqual({
      status: 0,
      lines: [...V1_SYNC_LINES, `synced attest v0.1.0 at ${commit}`],
    });
  });
});

describe('a tag that holds more than regular files', () => {
  let source;
  let target;
  let commit;
  const sync = (tag) =>
    runCli(['sync', tag, '--from', source, '--root', target]);

  beforeAll(() => {
    source = gitRepo('attest-links-');
    commit = commitV1(source);
    symlinkSync('../../README.md', join(source, 'claude', 'skills', 'link.md'));
    git(source, 'add', '.');
    git(source, 'commit', '-q', '-m', 'a symlink');
    git(source, 'tag', '-a', 'v-link', '-m', 'v-link');
    git(source, 'rm', '-q', 'claude/skills/link.md');
    git(
      source,
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${commit},core/lib`,
    );
    git(source, 'commit', '-q', '-m', 'a submodule');
    git(source, 'tag', '-a', 'v-sub', '-m', 'v-sub');
  });

  afterAll(() => {
    if (source) rmSync(source, { recursive: true, force: true });
  });

  beforeEach(() => {
    target = gitRepo('attest-links-target-');
    sync('v0.1.0');
  });

  afterEach(() => {
    if (target) rmSync(target, { recursive: true, force: true });
  });

  it.each([
    ['a symlink', 'v-link', 'claude/skills/link.md'],
    ['a submodule', 'v-sub', 'core/lib'],
  ])(
    'refuses a tag holding %s and keeps the copy it had',
    (_label, tag, path) => {
      const out = sync(tag);
      expect({
        out,
        version: readVersion(target).commit,
        vendored: listFiles(join(target, 'tools', 'attest')),
      }).toEqual({
        out: {
          status: 1,
          lines: [`SYNC FAILED: ${path} is not a regular file`],
        },
        version: commit,
        vendored: [...V1_VENDORED, 'VERSION'].sort(),
      });
    },
  );
});

describe('a vendored copy that was edited by hand', () => {
  let source;
  let target;
  const vendoredCli = () => join(target, 'tools', 'attest', 'cli.mjs');
  const doctor = () => runCli(['doctor', '--root', target]);
  const vendoredGate = () =>
    runCli(['gate', '--root', target], { cli: vendoredCli(), cwd: target });

  beforeAll(() => {
    source = gitRepo('attest-real-source-');
    copyRuntime(source);
    git(source, 'add', '.');
    git(source, 'commit', '-q', '-m', 'attest');
    git(source, 'tag', '-a', 'v0.1.0', '-m', 'v0.1.0');
  });

  afterAll(() => {
    if (source) rmSync(source, { recursive: true, force: true });
  });

  beforeEach(() => {
    target = gitRepo('attest-vendored-');
    const synced = runCli([
      'sync',
      'v0.1.0',
      '--from',
      source,
      '--root',
      target,
    ]);
    if (synced.status !== 0)
      throw new Error(`sync failed:\n${synced.lines.join('\n')}`);
  });

  afterEach(() => {
    if (target) rmSync(target, { recursive: true, force: true });
    target = undefined;
  });

  it('passes the doctor and the vendored gate when nothing was touched', () => {
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: { status: 0, lines: ['tools/attest matches v0.1.0'] },
      gate: { status: 0, lines: ['no specs in spec/features'] },
    });
  });

  it('names an edited file, and the vendored gate refuses to judge any spec', () => {
    appendFileSync(vendoredCli(), '\n// edited by hand\n');
    write(target, 'spec/features/daily-recap.json', JSON.stringify(baseSpec()));
    const tampered = {
      status: 1,
      lines: ['TAMPERED tools/attest/cli.mjs'],
    };
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: tampered,
      gate: tampered,
    });
  });

  it('names a file added to the vendored copy', () => {
    write(
      target,
      'tools/attest/core/zz-added-by-hand.mjs',
      'export const x = 1;\n',
    );
    const tampered = {
      status: 1,
      lines: ['TAMPERED tools/attest/core/zz-added-by-hand.mjs'],
    };
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: tampered,
      gate: tampered,
    });
  });

  it('names a file deleted from the vendored copy', () => {
    rmSync(
      join(target, 'tools', 'attest', 'claude', 'agents', 'test-architect.md'),
    );
    const tampered = {
      status: 1,
      lines: ['TAMPERED tools/attest/claude/agents/test-architect.md'],
    };
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: tampered,
      gate: tampered,
    });
  });

  it("names an edited or deleted .claude copy that attest installed, and leaves the project's own alone", () => {
    appendFileSync(join(target, ...SKILL), '\nedited by hand\n');
    rmSync(join(target, '.claude', 'agents', 'test-architect.md'));
    write(target, '.claude/skills/own/SKILL.md', '# mine\n');
    const tampered = {
      status: 1,
      lines: [
        'TAMPERED .claude/agents/test-architect.md',
        'TAMPERED .claude/skills/spec-grill/SKILL.md',
      ],
    };
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: tampered,
      gate: tampered,
    });
  });

  it('installs the guard hooks into .claude/hooks, and names one edited by hand', () => {
    expect(
      ['attest-guard.mjs', 'attest-stop.mjs'].map(
        (name) =>
          readFileSync(join(target, '.claude', 'hooks', name), 'utf8') ===
          readFileSync(join(REPO, 'claude', 'hooks', name), 'utf8'),
      ),
    ).toEqual([true, true]);
    appendFileSync(
      join(target, '.claude', 'hooks', 'attest-guard.mjs'),
      '\nprocess.exit(0);\n',
    );
    const tampered = {
      status: 1,
      lines: ['TAMPERED .claude/hooks/attest-guard.mjs'],
    };
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: tampered,
      gate: tampered,
    });
  });

  it('refuses a VERSION that is not JSON, in the doctor and the vendored gate', () => {
    writeFileSync(join(target, 'tools', 'attest', 'VERSION'), '{"tag": ');
    const refused = {
      status: 1,
      lines: ['INVALID tools/attest/VERSION: malformed'],
    };
    expect({ doctor: doctor(), gate: vendoredGate() }).toEqual({
      doctor: refused,
      gate: refused,
    });
  });

  it('names every edited, added and deleted file at once, in path order', () => {
    appendFileSync(vendoredCli(), '\n// edited by hand\n');
    write(
      target,
      'tools/attest/core/zz-added-by-hand.mjs',
      'export const x = 1;\n',
    );
    rmSync(
      join(target, 'tools', 'attest', 'claude', 'agents', 'test-architect.md'),
    );
    expect(doctor()).toEqual({
      status: 1,
      lines: [
        'TAMPERED tools/attest/claude/agents/test-architect.md',
        'TAMPERED tools/attest/cli.mjs',
        'TAMPERED tools/attest/core/zz-added-by-hand.mjs',
      ],
    });
  });
});

describe('a vendored copy with no VERSION', () => {
  let target;

  afterEach(() => {
    if (target) rmSync(target, { recursive: true, force: true });
  });

  it('makes the vendored gate refuse to judge until it is synced', () => {
    target = gitRepo('attest-unversioned-');
    copyRuntime(join(target, 'tools', 'attest'));
    write(target, 'spec/features/daily-recap.json', JSON.stringify(baseSpec()));
    expect(
      runCli(['gate', '--root', target], {
        cli: join(target, 'tools', 'attest', 'cli.mjs'),
        cwd: target,
      }),
    ).toEqual({
      status: 1,
      lines: ['NO VERSION tools/attest: run sync'],
    });
  });
});

describe('tools/attest inside a project the gate judges', () => {
  const TITLE = 'last week shows';
  const UNIT = `home.test.ts > ${TITLE}`;
  const call = `globalThis.${RECORDER}('screen');\n`;
  let repo;

  afterEach(() => repo.cleanup());

  it('never walks tools/attest for forged receipts, even when the project guards tools', () => {
    repo = gateRepo({ config: { guardRoots: ['test', 'tools'] } });
    repo.put(
      'tools/attest/adapters/jest/setup.js',
      `${call}const dir = '.receipts/events';\n`,
    );
    repo.put('tools/helpers/fake.test.js', `test('x', () => {\n  ${call}});\n`);
    repo.writeSpec(baseSpec());
    expect(repo.run('gate')).toEqual({
      status: 1,
      lines: [
        'daily-recap: grilling, 11 cases, 11 without a test',
        'FORGED RECEIPT tools/helpers/fake.test.js',
      ],
    });
  });

  it('makes every receipt stale when a file in tools/attest changes, as an attest upgrade does', () => {
    repo = gateRepo();
    repo.put('tools/attest/core/gate.mjs', 'export const v = 1;\n');
    repo.put('home.test.ts', `test('${TITLE}', () => {});\n`, [
      { title: TITLE },
    ]);
    repo.writeSpec(
      baseSpec({
        tier: 'T1',
        status: 'building',
        cases: provenBy(ALL_IDS, [UNIT]),
      }),
    );
    const before = repo.run('gate');
    const treeBefore = treeOf(repo.dir);
    writeFileSync(
      join(repo.dir, 'tools', 'attest', 'core', 'gate.mjs'),
      'export const v = 2;\n',
    );
    expect({
      before,
      treeChanged: treeOf(repo.dir) !== treeBefore,
      after: repo.run('gate'),
    }).toEqual({
      before: { status: 0, lines: ['daily-recap: 11 cases covered, 0 waived'] },
      treeChanged: true,
      after: {
        status: 1,
        lines: ALL_IDS.map(
          (id) => `NOT RUN daily-recap ${id} ${UNIT}: run npm test`,
        ),
      },
    });
  });
});
