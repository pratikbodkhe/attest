// Helpers for the tests of the Claude Code plugin, the pin and the portable skills. They drive the
// plugin the way Claude Code and CI do: hooks from the plugin's own manifest with the documented
// JSON on stdin, the CLI from a copy of the plugin at a chosen version, the CI step from the docs,
// and every attest lookup through git, redirected to a local stand-in for the attest repository.
const { spawn, spawnSync } = require('child_process');
const {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { createHash } = require('crypto');
const { tmpdir } = require('os');
const { dirname, join, relative, sep } = require('path');
const { REPO, git } = require('./repo');

const UPSTREAM = 'https://github.com/pratikbodkhe/attest';
const RECEIPTS = '.receipts';

const temp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const put = (root, file, source) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(
    join(root, file),
    typeof source === 'string'
      ? source
      : `${JSON.stringify(source, null, 2)}\n`,
  );
  return join(root, file);
};

// A git repository in a fresh temp folder, real path, with one commit so worktrees and stashes work.
const project = (prefix = 'attest-project-', files = {}) => {
  const dir = temp(prefix);
  git(dir, 'init', '-q');
  for (const [file, source] of Object.entries(files)) put(dir, file, source);
  put(dir, 'README.md', '# a project\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'start');
  return dir;
};

const commitAll = (dir, message = 'change') => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
};

// Every entry under a folder except .git, with bytes and link targets, to prove nothing changed.
const snapshot = (root) => {
  const found = {};
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (at === root && entry.name === '.git') continue;
      const path = join(at, entry.name);
      const rel = relative(root, path).split(sep).join('/');
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) found[rel] = `link ${readlinkSync(path)}`;
      else if (stat.isDirectory()) {
        found[rel] = 'folder';
        walk(path);
      } else
        found[rel] = createHash('sha256')
          .update(readFileSync(path))
          .digest('hex');
    }
  };
  walk(root);
  return found;
};

const status = (dir) =>
  spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: dir,
    encoding: 'utf8',
  })
    .stdout.split('\n')
    .filter(Boolean);

const shared = {};

// The environment of a child process: none of this suite's own attest settings leak in, git reads
// only the config the test gives it, and home and cache folders are the test's own.
const cleanEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const name of [
    'ATTEST_ROOT',
    'RECEIPTS_ROOT',
    'ATTEST_RECEIPT_KEY',
    'ATTEST_RECEIPT_KEY_FILE',
    'ATTEST_GUARD',
    'ATTEST_CLI',
    'ATTEST_HOME',
    'CLAUDE_PROJECT_DIR',
    'CLAUDE_PLUGIN_ROOT',
    'CLAUDE_PLUGIN_DATA',
    'GITHUB_BASE_REF',
    'GITHUB_ENV',
    'RUNNER_TEMP',
    'RUNNER_TOOL_CACHE',
    'XDG_CACHE_HOME',
    'JEST_WORKER_ID',
  ])
    delete env[name];
  shared.dir ??= temp('attest-shared-');
  const gitconfig = join(shared.dir, 'gitconfig');
  if (!existsSync(gitconfig)) writeFileSync(gitconfig, '');
  env.GIT_CONFIG_GLOBAL = gitconfig;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.HOME = join(shared.dir, 'home');
  mkdirSync(env.HOME, { recursive: true });
  env.XDG_CACHE_HOME = join(shared.dir, 'cache');
  for (const [name, value] of Object.entries(extra))
    if (value === undefined) delete env[name];
    else env[name] = value;
  return env;
};

const linesOf = (text) =>
  (text ?? '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean);

// The attest CLI of a plugin folder, run the way a person runs it.
const attest = (
  args,
  { plugin = REPO, cwd, env = {}, timeout = 60000 } = {},
) => {
  const out = spawnSync(process.execPath, [join(plugin, 'cli.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: cleanEnv(env),
  });
  return {
    status: out.status,
    stdout: out.stdout ?? '',
    stderr: out.stderr ?? '',
    out: linesOf(out.stdout),
    err: linesOf(out.stderr),
    lines: [...linesOf(out.stdout), ...linesOf(out.stderr)],
  };
};

// ---------- the plugin as Claude Code reads it ----------

const MANIFEST = join('.claude-plugin', 'plugin.json');
const MARKETPLACE = join('.claude-plugin', 'marketplace.json');

const manifest = (root = REPO) => {
  if (!existsSync(join(root, MANIFEST)))
    throw new Error(
      `the attest plugin has no manifest: ${MANIFEST} is missing in ${root}`,
    );
  return readJson(join(root, MANIFEST));
};

const marketplace = (root = REPO) => {
  if (!existsSync(join(root, MARKETPLACE)))
    throw new Error(
      `the repository is not a marketplace: ${MARKETPLACE} is missing`,
    );
  return readJson(join(root, MARKETPLACE));
};

const list = (value) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

// Agent files: the manifest's "agents" replaces the default agents/ scan.
const agentFiles = (root = REPO) => {
  const m = manifest(root);
  if (m.agents !== undefined) return list(m.agents).map((p) => join(root, p));
  const dir = join(root, 'agents');
  return existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .filter((p) => p.endsWith('.md'))
        .map((p) => join(dir, p))
    : [];
};

// Skill folders: skills/ is always scanned, and the manifest's "skills" adds folders.
const skillDirs = (root = REPO) => {
  const m = manifest(root);
  const found = new Set();
  for (const base of ['./skills/', ...list(m.skills)]) {
    const dir = join(root, base);
    if (!existsSync(dir)) continue;
    if (existsSync(join(dir, 'SKILL.md'))) found.add(realpathSync(dir));
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory() && existsSync(join(dir, entry.name, 'SKILL.md')))
        found.add(realpathSync(join(dir, entry.name)));
  }
  return [...found].sort();
};

// The frontmatter of a SKILL.md or agent file as flat key: value pairs, and the body after it.
const frontmatter = (file) => {
  const text = readFileSync(file, 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!match) return { keys: {}, body: text, order: [] };
  const keys = {};
  const order = [];
  for (const line of match[1].split('\n')) {
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (top) {
      keys[top[1]] = top[2].replace(/^["']|["']$/g, '');
      order.push(top[1]);
    }
  }
  return { keys, body: match[2], order };
};

// Every hook group the plugin declares: hooks/hooks.json, merged with the manifest's "hooks".
const hookGroups = (root = REPO) => {
  const m = manifest(root);
  const maps = [];
  if (existsSync(join(root, 'hooks', 'hooks.json')))
    maps.push(readJson(join(root, 'hooks', 'hooks.json')).hooks ?? {});
  for (const entry of list(m.hooks))
    maps.push(
      typeof entry === 'string'
        ? (readJson(join(root, entry)).hooks ?? {})
        : entry,
    );
  const groups = {};
  for (const map of maps)
    for (const [event, list_] of Object.entries(map))
      groups[event] = [...(groups[event] ?? []), ...list_];
  return groups;
};

const matches = (matcher, tool) => {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (tool === undefined) return true;
  if (/^[\w|]+$/.test(matcher)) return matcher.split('|').includes(tool);
  return new RegExp(`^(?:${matcher})$`).test(tool);
};

const hookCommands = (root, event, tool) =>
  (hookGroups(root)[event] ?? [])
    .filter((g) => matches(g.matcher, tool))
    .flatMap((g) => g.hooks ?? [])
    .filter((h) => h.type === 'command');

// What a hook shows: stdout JSON parsed, the decision it made, and the lines shown to the person.
// A hook that exits non-zero or writes to stderr reads as 'error', never as 'allow', so a crash
// cannot pass for a step the guard let through.
const reading = (out) => {
  let json = null;
  const stdout = out.stdout ?? '';
  const stderr = out.stderr ?? '';
  if (stdout.trim())
    try {
      json = JSON.parse(stdout);
    } catch {
      json = undefined;
    }
  const decision =
    out.status !== 0 || stderr !== ''
      ? 'error'
      : (json?.hookSpecificOutput?.permissionDecision ??
        (json?.decision === 'block' ? 'block' : 'allow'));
  return {
    status: out.status,
    stdout,
    stderr,
    json,
    decision,
    reason:
      json?.hookSpecificOutput?.permissionDecisionReason ??
      json?.reason ??
      null,
    shown: linesOf(json?.systemMessage),
    silent: stdout === '' && (out.stderr ?? '') === '' && out.status === 0,
  };
};

const SESSION = 'session-1';

// Runs the plugin's hook for an event the way Claude Code does: the command from the plugin's
// manifest, ${CLAUDE_PLUGIN_ROOT} filled in, shell form through sh -c, the event JSON on stdin.
const runHook = (
  event,
  input,
  {
    plugin = REPO,
    cwd,
    projectDir = cwd,
    env = {},
    session = SESSION,
    timeout = 120000,
  } = {},
) => {
  const tool = typeof input === 'object' ? input.tool_name : undefined;
  const commands = hookCommands(plugin, event, tool);
  if (commands.length !== 1)
    throw new Error(
      `the attest plugin declares ${commands.length} ${event} hooks${tool ? ` for ${tool}` : ''}, not one`,
    );
  const [hook] = commands;
  const fill = (s) =>
    s
      .replaceAll('${CLAUDE_PLUGIN_ROOT}', plugin)
      .replaceAll('${CLAUDE_PROJECT_DIR}', projectDir)
      .replaceAll('${CLAUDE_PLUGIN_DATA}', join(plugin, '..', 'data'));
  const stdin =
    typeof input === 'string'
      ? input
      : JSON.stringify({
          session_id: session,
          transcript_path: join(tmpdir(), `${session}.jsonl`),
          cwd,
          hook_event_name: event,
          ...input,
        });
  const childEnv = cleanEnv({
    CLAUDE_PLUGIN_ROOT: plugin,
    CLAUDE_PROJECT_DIR: projectDir,
    ...env,
  });
  const out = hook.args
    ? spawnSync(fill(hook.command), hook.args.map(fill), {
        cwd,
        input: stdin,
        encoding: 'utf8',
        env: childEnv,
        timeout,
      })
    : spawnSync('/bin/sh', ['-c', fill(hook.command)], {
        cwd,
        input: stdin,
        encoding: 'utf8',
        env: childEnv,
        timeout,
      });
  return reading(out);
};

const guard = (tool_name, tool_input, opts = {}) =>
  runHook('PreToolUse', { tool_name, tool_input, ...(opts.extra ?? {}) }, opts);
const edit = (file_path, opts = {}) =>
  guard(
    'Edit',
    { file_path, old_string: 'a', new_string: 'b', ...(opts.input ?? {}) },
    opts,
  );
const bash = (command, opts = {}) => guard('Bash', { command }, opts);
const stop = (opts = {}) =>
  runHook('Stop', { stop_hook_active: false, ...(opts.extra ?? {}) }, opts);
const subagentStop = (agent_type, opts = {}) =>
  runHook(
    'SubagentStop',
    {
      stop_hook_active: false,
      agent_id: `agent-${agent_type}`,
      agent_type,
      agent_transcript_path: join(tmpdir(), 'agent.jsonl'),
      last_assistant_message: 'done',
      ...(opts.extra ?? {}),
    },
    opts,
  );

// The generic deny of a protected path, as the guard words it today.
const protectedReason = (path, who = 'this session') =>
  `attest guard: ${path} is protected, so ${who} may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.`;

// ---------- a copy of the plugin at a chosen version ----------

const NOT_SHIPPED = new Set([
  '.git',
  '.claude',
  'node_modules',
  'test',
  RECEIPTS,
  'examples',
  'spec',
  'intent',
  'sabotage',
  'docs',
  'coverage',
]);

const setVersion = (dir, version) => {
  const edit_ = (file, change) => {
    if (!existsSync(join(dir, file))) return;
    const json = readJson(join(dir, file));
    change(json);
    writeFileSync(join(dir, file), `${JSON.stringify(json, null, 2)}\n`);
  };
  edit_('package.json', (j) => (j.version = version));
  edit_(MANIFEST, (j) => (j.version = version));
  edit_(MARKETPLACE, (j) => {
    if (j.version !== undefined) j.version = version;
    if (j.metadata?.version !== undefined) j.metadata.version = version;
    for (const p of j.plugins ?? [])
      if (p.version !== undefined) p.version = version;
  });
};

// A plugin install folder: everything attest ships, with its version set, and no node_modules,
// so anything it needs from a project must come from that project.
const pluginCopy = (version, { prefix = 'attest-plugin-' } = {}) => {
  const dir = temp(prefix);
  for (const entry of readdirSync(REPO))
    if (!NOT_SHIPPED.has(entry) && !entry.endsWith('.md'))
      cpSync(join(REPO, entry), join(dir, entry), { recursive: true });
  setVersion(dir, version);
  return dir;
};

const machineVersion = () => readJson(join(REPO, 'package.json')).version;

// ---------- a stand-in for github.com/pratikbodkhe/attest ----------

// A local attest repository with release tags, reached through git's url.insteadOf, so every
// lookup and fetch of https://github.com/pratikbodkhe/attest lands here and the network is never
// used. Each release holds which.txt naming it, and a package.json whose install scripts leave a
// marker, so a test sees which commit was fetched and whether anything ran inside it. Tags are
// annotated unless lightweight is set, as the real v0.4.0 is.
const upstream = (
  tags = ['v0.4.0', 'v0.5.0', 'v0.6.0'],
  { runtime = false, lightweight = false } = {},
) => {
  const dir = temp('attest-upstream-');
  const repo = join(dir, 'attest');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(repo, 'config', 'uploadpack.allowReachableSHA1InWant', 'true');
  git(repo, 'config', 'uploadpack.allowTipSHA1InWant', 'true');
  symlinkSync(repo, join(dir, 'attest.git'));
  const marker = join(dir, 'install-ran');
  const commits = {};
  for (const tag of tags) {
    if (runtime) {
      for (const entry of readdirSync(repo))
        if (entry !== '.git')
          rmSync(join(repo, entry), { recursive: true, force: true });
      const copy = pluginCopy(tag.slice(1));
      cpSync(copy, repo, { recursive: true });
      rmSync(copy, { recursive: true, force: true });
    }
    put(repo, 'which.txt', `${tag}\n`);
    if (!runtime)
      put(repo, 'package.json', {
        name: 'attest',
        version: tag.slice(1),
        scripts: {
          preinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')"`,
          postinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')"`,
        },
      });
    commits[tag] = commitAll(repo, `release ${tag}`);
    if (lightweight) git(repo, 'tag', tag);
    else git(repo, 'tag', '-a', tag, '-m', tag);
  }
  put(repo, 'which.txt', 'unreleased\n');
  const unreleased = commitAll(repo, 'work after the last release');
  const config = (target) => {
    const file = join(temp('attest-gitconfig-'), 'gitconfig');
    writeFileSync(
      file,
      `[url "file://${target}"]\n\tinsteadOf = ${UPSTREAM}\n[protocol "file"]\n\tallow = always\n`,
    );
    return { GIT_CONFIG_GLOBAL: file };
  };
  return {
    dir,
    repo,
    marker,
    commits,
    unreleased,
    // Lookups of the attest repository reach this stand-in.
    env: config(join(dir, 'attest')),
    // Lookups of the attest repository fail as they do with no network.
    offline: config(join(dir, 'no-network', 'attest')),
    moveTag: (tag, commit) =>
      git(repo, 'tag', '-f', '-a', tag, commit, '-m', `${tag} moved`),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
};

// ---------- the CI step, as the docs give it to paste ----------

const CI_MARK = '<!-- attest:ci-step -->';

const docFiles = () => [
  join(REPO, 'README.md'),
  ...readdirSync(join(REPO, 'docs'))
    .filter((n) => n.endsWith('.md'))
    .map((n) => join(REPO, 'docs', n)),
];

// The one bash block the docs mark as the CI step a project pastes into its workflow.
const ciStep = () => {
  const found = [];
  for (const file of docFiles()) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(
      /<!-- attest:ci-step -->\s*\n```(?:bash|sh)\n([\s\S]*?)\n```/g,
    ))
      found.push(m[1]);
  }
  if (found.length !== 1)
    throw new Error(
      `the docs mark ${found.length} CI steps with ${CI_MARK} followed by a bash block, not one`,
    );
  return found[0];
};

// Runs the CI step in a project the way GitHub Actions runs a run: block, and reads what it
// exported for later steps.
const runCiStep = (
  cwd,
  { env = {}, runnerTemp = temp('attest-runner-') } = {},
) => {
  const script = join(temp('attest-ci-script-'), 'step.sh');
  writeFileSync(script, `${ciStep()}\n`);
  const githubEnv = join(runnerTemp, 'github-env');
  writeFileSync(githubEnv, '');
  const out = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', script],
    {
      cwd,
      encoding: 'utf8',
      timeout: 120000,
      env: cleanEnv({
        RUNNER_TEMP: runnerTemp,
        RUNNER_TOOL_CACHE: join(runnerTemp, 'toolcache'),
        GITHUB_ENV: githubEnv,
        GITHUB_WORKSPACE: cwd,
        CI: 'true',
        GITHUB_ACTIONS: 'true',
        ...env,
      }),
    },
  );
  const exported = Object.fromEntries(
    readFileSync(githubEnv, 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  return {
    status: out.status,
    lines: [...linesOf(out.stdout), ...linesOf(out.stderr)],
    attestHome: exported.ATTEST_HOME,
    runnerTemp,
  };
};

// A bin folder that shadows a command with one that leaves a marker, to see whether it ran.
const spyBin = (name) => {
  const dir = temp(`attest-spy-${name}-`);
  const marker = join(dir, `${name}-ran`);
  writeFileSync(
    join(dir, name),
    `#!/bin/sh\necho "$@" >> "${marker}"\nexit 0\n`,
    {
      mode: 0o755,
    },
  );
  return { dir, marker };
};

// A git that serves another commit than the one asked for, like a copy of attest that claims to be
// the pinned commit. Only fetch is changed; every other git call is the real git.
const lyingGit = (asked, served) => {
  const real = spawnSync('sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).stdout.trim();
  const dir = temp('attest-lying-git-');
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh
for a in "$@"; do if [ "$a" = fetch ]; then is_fetch=1; fi; done
if [ -n "$is_fetch" ]; then
  out=""
  for a in "$@"; do if [ "$a" = "${asked}" ]; then out="$out ${served}"; else out="$out $a"; fi; done
  exec ${real} $out
fi
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
  return dir;
};

// A git whose fetch dies part way, like a download cut short or a rate limit.
const brokenFetchGit = () => {
  const real = spawnSync('sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).stdout.trim();
  const dir = temp('attest-broken-git-');
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh
for a in "$@"; do if [ "$a" = fetch ] || [ "$a" = clone ]; then echo "fatal: early EOF" >&2; exit 128; fi; done
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
  return dir;
};

// ---------- a project's own jest, with attest-jest from this repository ----------

// The folder in this repository that npm would publish as attest-jest.
const attestJestPackage = () => {
  const skip = new Set(['node_modules', '.git', 'test', RECEIPTS, 'coverage']);
  const found = [];
  const walk = (dir, depth) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || skip.has(entry.name)) continue;
      const pkg = join(dir, entry.name, 'package.json');
      if (existsSync(pkg) && readJson(pkg).name === 'attest-jest')
        found.push(join(dir, entry.name));
      if (depth < 3) walk(join(dir, entry.name), depth + 1);
    }
  };
  walk(REPO, 0);
  if (found.length !== 1)
    throw new Error(
      `this repository holds ${found.length} folders with a package.json named attest-jest, not one`,
    );
  return found[0];
};

// A project whose node_modules holds its own jest, expect and fast-check, and attest-jest as npm
// would install it, with the Jest config naming only attest-jest.
const jestProject = (dir, { config, attestJest = true } = {}) => {
  const modules = join(dir, 'node_modules');
  mkdirSync(modules, { recursive: true });
  for (const name of ['jest', 'expect', 'fast-check', '@jest'])
    if (!existsSync(join(modules, name)))
      symlinkSync(join(REPO, 'node_modules', name), join(modules, name));
  if (attestJest && !existsSync(join(modules, 'attest-jest')))
    cpSync(attestJestPackage(), join(modules, 'attest-jest'), {
      recursive: true,
    });
  put(
    dir,
    'jest.config.js',
    `module.exports = ${JSON.stringify(
      config ?? {
        testEnvironment: 'node',
        testMatch: ['<rootDir>/**/*.test.js'],
        testPathIgnorePatterns: ['/node_modules/'],
        setupFilesAfterEnv: ['attest-jest/setup'],
        reporters: ['default', 'attest-jest/reporter'],
      },
      null,
      2,
    )};\n`,
  );
  put(dir, '.gitignore', 'node_modules/\n');
  return dir;
};

const runJest = (cwd, { args = [], env = {}, timeout = 120000 } = {}) => {
  const out = spawnSync(
    process.execPath,
    [join(cwd, 'node_modules', 'jest', 'bin', 'jest.js'), '--ci', ...args],
    { cwd, encoding: 'utf8', timeout, env: cleanEnv(env) },
  );
  return {
    status: out.status,
    lines: [...linesOf(out.stdout), ...linesOf(out.stderr)],
    summary: /^Tests:.*$/m.exec(`${out.stdout}${out.stderr}`)?.[0]?.trim(),
  };
};

// Starts jest in watch mode and stops it once the receipts file exists or the time runs out.
const watchJest = (cwd, receiptsFile, { env = {}, waitMs = 60000 } = {}) =>
  new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [join(cwd, 'node_modules', 'jest', 'bin', 'jest.js'), '--watchAll'],
      { cwd, env: cleanEnv(env), stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const started = Date.now();
    const timer = setInterval(() => {
      if (existsSync(receiptsFile) || Date.now() - started > waitMs) {
        clearInterval(timer);
        child.kill('SIGKILL');
      }
    }, 250);
    child.on('exit', () => resolve(existsSync(receiptsFile)));
  });

const receiptsIn = (dir) => {
  const file = join(dir, RECEIPTS, 'receipts.json');
  return existsSync(file) ? readJson(file) : null;
};

module.exports = {
  CI_MARK,
  RECEIPTS,
  SESSION,
  UPSTREAM,
  agentFiles,
  attest,
  attestJestPackage,
  bash,
  brokenFetchGit,
  ciStep,
  cleanEnv,
  commitAll,
  docFiles,
  edit,
  frontmatter,
  guard,
  hookCommands,
  hookGroups,
  jestProject,
  linesOf,
  lyingGit,
  machineVersion,
  manifest,
  marketplace,
  pluginCopy,
  project,
  protectedReason,
  put,
  readJson,
  receiptsIn,
  runCiStep,
  runHook,
  runJest,
  setVersion,
  skillDirs,
  snapshot,
  spyBin,
  status,
  stop,
  subagentStop,
  temp,
  upstream,
  watchJest,
};
