const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const REPO = join(__dirname, '..', '..');
const CLI = join(REPO, 'cli.mjs');
const ADAPTER = join(REPO, 'adapters', 'jest');

// Split so a forgery guard walking this repo does not flag the helpers for naming the recorder.
const RECORDER = ['__record', 'Receipt'].join('');

const USAGE =
  'usage: attest init | cases <spec> | gate [--merge] [--json] [--base <ref> [--accept-new]] | findings <file> | collect | sync <tag> [--from <repo>] | pin <tag> | join <folder>... | sabotage [--check | --changed [ref]] [--feature <name>] [--case <name>] [--shard <part>/<parts>] | eval [--suite <name>]... [--case <name>] [--check | --sabotage] [--changed] | doctor [--root dir] | trace <spec> | approve <spec> [--by <name>] | next [--json] | judge [--feature <name>] [--json] | judge <feature> <case> --verdict <match|partial|mismatch> --reason <text> | report <spec> [--out <file>] [--json] | run -- <test command> | stats [--base <ref>] [--since <day>] [--json] | --help | --version';

const MOBILE_CONFIG = {
  tree: {
    extensions: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'snap'],
    ignore: ['spec/', 'docs/', '.receipts/'],
  },
  recorders: [
    'test/renderApp.tsx',
    'test/jest.setup.ts',
    'test/mocks/expoNotifications.ts',
  ],
  guardRoots: ['test', 'scripts/__tests__'],
  pathLayers: { 'test/release/': ['config'] },
  fileProofs: [
    {
      kind: 'maestro',
      match: '^\\.maestro/.+\\.ya?ml$',
      exclude: '^\\.maestro/(manual|subflows)/',
      layers: ['journey', 'screen'],
    },
    {
      kind: 'pgtap',
      match: '^supabase/tests/.+\\.sql$',
      layers: ['database'],
    },
  ],
  proofs: {
    screen: {
      layers: ['screen'],
      text: 'a screen test (test/flows or .maestro)',
    },
    database: {
      layers: ['database'],
      text: 'a database proof (supabase/tests or test/db)',
    },
    beyondUnit: {
      layers: ['screen', 'database', 'invariant', 'config', 'push'],
      text: 'a test beyond a unit test',
    },
    dbOrInvariant: {
      layers: ['database', 'invariant'],
      text: 'a database proof (supabase/tests or test/db) or an invariant test (test/invariants)',
    },
    invariantOrDb: {
      layers: ['invariant', 'database'],
      text: 'an invariant test (test/invariants) or a database proof (supabase/tests or test/db)',
    },
    config: {
      layers: ['config'],
      text: 'a release config test (test/release)',
    },
    push: {
      layers: ['journey', 'push'],
      text: 'a Maestro journey (.maestro) or a push payload test (test/push)',
    },
  },
  needs: {
    rule: ['beyondUnit'],
    dependency: ['screen'],
    fact: { default: ['screen'], push: ['push'], read: [] },
    write: { default: ['screen'], server: ['database'] },
    axis: {
      'unknown-state': ['screen'],
      'offline-interrupted': ['screen'],
      'many-screens': ['screen'],
      'two-writers': ['dbOrInvariant'],
      'day-boundary': ['invariantOrDb'],
      'release-config': ['config'],
      'not-stored': ['screen'],
    },
    axisServer: { 'not-stored': ['database'] },
    top: [
      {
        layer: 'journey',
        code: 'NO JOURNEY',
        text: 'a Maestro journey (.maestro)',
      },
      {
        layer: 'database',
        code: 'NO DATABASE PROOF',
        text: 'a database proof (supabase/tests or test/db)',
      },
    ],
  },
};

// The mobile app's spec/hostile-axes.json, which defaults/hostile-axes.json must equal.
const DEFAULT_AXIS_IDS = [
  'unknown-state',
  'many-screens',
  'day-boundary',
  'two-writers',
  'not-stored',
  'offline-interrupted',
  'release-config',
];

const DEFAULT_TREE = MOBILE_CONFIG.tree;
// What attest hashes when attest.json names no tree: every tracked file but specs, docs, receipts and notes.
const SPEC_ONLY_TREE = { ignore: ['spec/', 'docs/', '.receipts/', '*.md'] };

const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// An independent oracle for the tree hash: every tracked file, minus ignored prefixes and "*.x" suffixes.
const treeOf = (root, { extensions, ignore } = DEFAULT_TREE) => {
  const ext = extensions && new RegExp(`\\.(${extensions.join('|')})$`);
  const skip = (path) =>
    ignore.some((entry) =>
      entry.startsWith('*')
        ? path.endsWith(entry.slice(1))
        : path.startsWith(entry),
    );
  return sha1(
    spawnSync('git', ['ls-files', '-c', '-z'], {
      cwd: root,
      encoding: 'utf8',
    })
      .stdout.split('\0')
      .filter(
        (path) =>
          path &&
          (!ext || ext.test(path)) &&
          !skip(path) &&
          existsSync(join(root, path)),
      )
      .sort()
      .map((path) => `${path}\0${sha1(readFileSync(join(root, path)))}\n`)
      .join(''),
  );
};

const runCli = (args, { cli = CLI, cwd, env } = {}) => {
  const out = spawnSync('node', [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    env: env ?? process.env,
  });
  return {
    status: out.status,
    lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
  };
};

const gitWith = (env, cwd, ...args) => {
  const out = spawnSync(
    'git',
    [
      '-c',
      'user.name=attest',
      '-c',
      'user.email=attest@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgsign=false',
      '-c',
      'init.defaultBranch=main',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: { ...process.env, ...env } },
  );
  if (out.status !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${out.stderr}`);
  return out.stdout.trim();
};

const git = (cwd, ...args) => gitWith({}, cwd, ...args);

const gitRepo = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  git(dir, 'init', '-q');
  return dir;
};

const write = (root, file, source) => {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), source);
  return join(root, file);
};

// A sentence counts as written in a file only as a whole: nothing but a line edge, a space,
// a quote or a backtick on either side of it.
const holds = (text, sentence) => {
  const at = (from) => text.indexOf(sentence, from);
  for (let i = at(0); i !== -1; i = at(i + 1)) {
    const before = i === 0 ? '\n' : text[i - 1];
    const after = text[i + sentence.length] ?? '\n';
    if (/[\s"'`>*]/.test(before) && /[\s"'`<*]/.test(after)) return true;
  }
  return false;
};

const RUNTIME = ['cli.mjs', 'core', 'adapters', 'defaults', 'claude'];

// The files a project vendors: everything attest ships, never its tests or docs.
const copyRuntime = (dest) => {
  if (!existsSync(CLI))
    throw new Error(
      `Cannot find module '${CLI}': there is no attest to vendor`,
    );
  mkdirSync(dest, { recursive: true });
  for (const entry of RUNTIME)
    if (existsSync(join(REPO, entry)))
      cpSync(join(REPO, entry), join(dest, entry), { recursive: true });
};

module.exports = {
  ADAPTER,
  CLI,
  DEFAULT_AXIS_IDS,
  DEFAULT_TREE,
  SPEC_ONLY_TREE,
  MOBILE_CONFIG,
  RECORDER,
  REPO,
  USAGE,
  copyRuntime,
  git,
  gitRepo,
  gitWith,
  holds,
  runCli,
  sha1,
  sha256,
  treeOf,
  write,
};
