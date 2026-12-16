// spec/features/guard-crash.json: a guard that breaks or cannot read its input stops the action.
const { spawnSync } = require('child_process');
const { mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { REPO, copyRuntime, git, gitRepo, write } = require('./support/repo');

jest.setTimeout(300000);

const GUARD = join(REPO, 'claude', 'hooks', 'attest-guard.mjs');
const STOP = join(REPO, 'claude', 'hooks', 'attest-stop.mjs');
const BROKEN_LINE = 'eval '.repeat(20000) + 'rm attest.json';
const BROKEN =
  'attest guard: the guard broke, so it stopped this action (it could not finish its check). A person can correct a wrong value under protect in attest.json, or start Claude with ATTEST_GUARD=off.';
const UNREAD =
  'attest guard: the guard broke, so it stopped this action (it could not read its input). A person can correct a wrong value under protect in attest.json, or start Claude with ATTEST_GUARD=off.';
const PROTECTED =
  'attest guard: attest.json is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.';

const roots = [];
const bare = () => {
  const root = mkdtempSync(join(tmpdir(), 'guard-crash-'));
  roots.push(root);
  write(root, 'src/app.js', '{}\n');
  return root;
};
const project = (attest) => {
  const root = bare();
  write(
    root,
    'attest.json',
    typeof attest === 'string' ? attest : JSON.stringify(attest),
  );
  return root;
};
const committed = (attest) => {
  const root = gitRepo('guard-crash-');
  roots.push(root);
  write(root, 'attest.json', attest);
  return root;
};
const synced = () => {
  const root = committed('{}');
  write(root, 'tools/attest/VERSION', 'v0.6.0\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  return root;
};
const vendored = () => {
  const root = committed('{}');
  copyRuntime(root);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  return root;
};
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const run = (script, root, text, { args = [], env = {} } = {}) => {
  const base = { ...process.env, CLAUDE_PROJECT_DIR: root, ...env };
  delete base.ATTEST_GUARD;
  if (env.ATTEST_GUARD) base.ATTEST_GUARD = env.ATTEST_GUARD;
  const out = spawnSync(process.execPath, [script, ...args], {
    input: text,
    env: base,
    encoding: 'utf8',
    timeout: 60000,
  });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
};
const call = (root, fields) => JSON.stringify({ cwd: root, ...fields });
const whole = ({ status, stdout }) => {
  try {
    return { status, output: stdout ? JSON.parse(stdout) : null };
  } catch {
    return { status, output: stdout };
  }
};
const stopped = (out) => ({ ...whole(out), stderr: out.stderr !== '' });
const quiet = ({ status, stdout }) => ({ status, stdout });
const edit = (file) => ({
  tool_name: 'Edit',
  tool_input: { file_path: file, old_string: 'a', new_string: 'b' },
});
const BASH = (command) => ({ tool_name: 'Bash', tool_input: { command } });

const deny = (reason) => ({
  status: 0,
  output: {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  },
});
const BROKE = { ...deny(BROKEN), stderr: true };
const ALLOW = { status: 0, output: null };
const SILENT = { status: 0, stdout: '' };

describe('a guard that breaks stops the action', () => {
  test('a wrong value under protect in attest.json stops the action and says what broke', () => {
    const paths = project({ protect: { paths: [1] } });
    const allow = project({
      protect: { paths: ['attest.json'], allow: { main: 5 } },
    });
    const plugin = { args: ['--plugin'] };
    const editHere = (root) =>
      stopped(run(GUARD, root, call(root, edit('src/app.js')), plugin));
    const readHere = (root) =>
      stopped(
        run(
          GUARD,
          root,
          call(root, {
            tool_name: 'Read',
            tool_input: { file_path: 'src/app.js' },
          }),
          plugin,
        ),
      );
    expect([
      ['protect.paths [1]', editHere(paths)],
      ['protect.allow {main: 5}', readHere(allow)],
    ]).toEqual([
      ['protect.paths [1]', BROKE],
      ['protect.allow {main: 5}', BROKE],
    ]);
  });

  test('a command line that breaks the parser is stopped, with and without --plugin', () => {
    const root = project({ protect: { paths: ['attest.json'] } });
    const text = call(root, BASH(BROKEN_LINE));
    expect({
      vendored: whole(run(GUARD, root, text)),
      plugin: whole(run(GUARD, root, text, { args: ['--plugin'] })),
    }).toEqual({ vendored: deny(BROKEN), plugin: deny(BROKEN) });
  });

  test('input the guard cannot read is stopped with one plain reason', () => {
    const root = project({ protect: { paths: ['attest.json'] } });
    const inputs = [
      '',
      'not json',
      '{"tool_name": "Edit", "tool_inp',
      'null',
      '[]',
      '"text"',
      '{}',
      '{"tool_name": 5}',
    ];
    expect(inputs.map((text) => [text, whole(run(GUARD, root, text))])).toEqual(
      inputs.map((text) => [text, deny(UNREAD)]),
    );
  });

  test('ATTEST_GUARD=off lets everything through, broken or not', () => {
    const healthy = project({ protect: { paths: ['attest.json'] } });
    const broken = project({ protect: { paths: [1] } });
    const off = { env: { ATTEST_GUARD: 'off' } };
    expect([
      ['not json', quiet(run(GUARD, healthy, 'not json', off))],
      [
        'protect.paths [1]',
        quiet(run(GUARD, broken, call(broken, edit('src/app.js')), off)),
      ],
      [
        'the parser-breaking line',
        quiet(run(GUARD, healthy, call(healthy, BASH(BROKEN_LINE)), off)),
      ],
    ]).toEqual([
      ['not json', SILENT],
      ['protect.paths [1]', SILENT],
      ['the parser-breaking line', SILENT],
    ]);
  });

  test('the plugin guard stays silent on unreadable input where it does not decide', () => {
    const plugin = { args: ['--plugin'] };
    expect({
      noAttest: quiet(run(GUARD, bare(), 'not json', plugin)),
      committedCopy: quiet(run(GUARD, synced(), 'not json', plugin)),
    }).toEqual({ noAttest: SILENT, committedCopy: SILENT });
  });

  test('the stop hook still lets the agent stop when it cannot read its input', () => {
    const root = vendored();
    expect(
      quiet(run(STOP, root, 'not json', { env: { XDG_CACHE_HOME: root } })),
    ).toEqual(SILENT);
  });

  test('the trust page says what a broken guard does and what it cannot stop', () => {
    const page = readFileSync(join(REPO, 'docs', 'trust.md'), 'utf8');
    expect(page).toContain(
      'A guard that breaks, cannot read its input, or takes longer than 10 seconds, stops the action. A person corrects `protect` in `attest.json`, or starts Claude with `ATTEST_GUARD=off`.',
    );
    expect(page).toContain(
      'Claude Code lets the action through when node cannot start the hook, or when the hook itself is killed.',
    );
    expect(page).toContain(
      'To stop the action then too, add `"onFailure": "block"` to the guard hook in the `.claude/settings.json` of the repository (Claude Code 2.1.295 or newer).',
    );
  });

  test('putting attest.json right brings the guard back on the next call', () => {
    const root = project({ protect: { paths: [1] } });
    const before = stopped(run(GUARD, root, call(root, edit('src/app.js'))));
    write(
      root,
      'attest.json',
      JSON.stringify({ protect: { paths: ['attest.json'] } }),
    );
    expect({
      before,
      after: whole(run(GUARD, root, call(root, edit('src/app.js')))),
      guarded: whole(run(GUARD, root, call(root, edit('attest.json')))),
    }).toEqual({
      before: BROKE,
      after: ALLOW,
      guarded: deny(PROTECTED),
    });
  });

  test('a working folder that is not text is stopped, and an attest.json that is not JSON keeps the default protected paths', () => {
    const root = project({ protect: { paths: ['attest.json'] } });
    const other = project('{ this is not json');
    expect({
      nameless: stopped(
        run(GUARD, root, call(root, { ...edit('src/app.js'), cwd: 5 })),
      ),
      passed: whole(run(GUARD, other, call(other, edit('src/app.js')))),
      guarded: whole(run(GUARD, other, call(other, edit('attest.json')))),
    }).toEqual({
      nameless: BROKE,
      passed: ALLOW,
      guarded: deny(PROTECTED),
    });
  });

  test('a short line made to use up memory or time is stopped', () => {
    const root = project({ protect: { paths: ['attest.json'] } });
    const capped = { env: { NODE_OPTIONS: '--max-old-space-size=512' } };
    const lines = [
      'rm attest.json; echo x' + '{a,b}'.repeat(30),
      'eval '.repeat(40) + 'rm attest.json',
      'rm attest.json; echo ' + '*'.repeat(40) + 'x',
    ];
    const runs = lines.map((line) => {
      const started = Date.now();
      const out = run(GUARD, root, call(root, BASH(line)), capped);
      return { line, out, ms: Date.now() - started };
    });
    expect(runs.map(({ line, out }) => [line, whole(out)])).toEqual(
      lines.map((line) => [line, deny(BROKEN)]),
    );
    expect(runs.map(({ ms }) => ms < 20000)).toEqual([true, true, true]);
    const few = 'rm attest.json; echo x' + '{a,b}'.repeat(5);
    expect(whole(run(GUARD, root, call(root, BASH(few)), capped))).toEqual(
      deny(PROTECTED),
    );
  });

  test('a broken guard stops a subagent and a session in a subfolder too', () => {
    const root = project({ protect: { paths: ['attest.json'] } });
    const at = (fields) =>
      whole(run(GUARD, root, call(root, { ...BASH(BROKEN_LINE), ...fields })));
    expect({
      subfolder: at({ cwd: join(root, 'src') }),
      subagent: at({ agent_type: 'test-architect' }),
    }).toEqual({ subfolder: deny(BROKEN), subagent: deny(BROKEN) });
  });
});
