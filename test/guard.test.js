const { spawnSync } = require('child_process');
const { existsSync, mkdirSync, rmSync, symlinkSync } = require('fs');
const { join } = require('path');
const { CLI, REPO, gitRepo, write } = require('./support/repo');

const GUARD = join(REPO, 'claude', 'hooks', 'attest-guard.mjs');
const STOP = join(REPO, 'claude', 'hooks', 'attest-stop.mjs');

// Runs a hook the way Claude Code does: the event as JSON on stdin, the project dir in the env.
const hook = (script, input, { root, env = {} }) => {
  const base = { ...process.env, CLAUDE_PROJECT_DIR: root, ...env };
  delete base.ATTEST_GUARD;
  if (env.ATTEST_GUARD) base.ATTEST_GUARD = env.ATTEST_GUARD;
  const out = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ cwd: root, ...input }),
    encoding: 'utf8',
    env: base,
    timeout: 120000,
  });
  return {
    status: out.status,
    output: out.stdout ? JSON.parse(out.stdout) : null,
  };
};

const denied = (reason) => ({
  status: 0,
  output: {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  },
});
const allowed = { status: 0, output: null };
const reason = (path, who = 'this session') =>
  `attest guard: ${path} is protected, so ${who} may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.`;

describe('the guard hook keeps agents off the files the gate trusts', () => {
  let root;
  const guard = (input, env) => hook(GUARD, input, { root, env });
  const edit = (file_path, extra = {}) =>
    guard({ tool_name: 'Edit', tool_input: { file_path }, ...extra });
  const bash = (command, extra = {}) =>
    guard({ tool_name: 'Bash', tool_input: { command }, ...extra });

  beforeEach(() => {
    root = gitRepo('attest-guard-');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('denies writing receipts, the vendored tool, attest.json, CI or .claude, in any spelling of the path', () => {
    expect(edit(join(root, '.receipts', 'receipts.json'))).toEqual(
      denied(reason('.receipts/receipts.json')),
    );
    expect(
      guard({
        tool_name: 'Write',
        tool_input: { file_path: 'tools/attest/core/gate.mjs' },
      }),
    ).toEqual(denied(reason('tools/attest/core/gate.mjs')));
    expect(edit('src/../attest.json')).toEqual(denied(reason('attest.json')));
    expect(edit(join(root, '.github', 'workflows', 'test.yml'))).toEqual(
      denied(reason('.github/workflows/test.yml')),
    );
    expect(edit('.claude/settings.json')).toEqual(
      denied(reason('.claude/settings.json')),
    );
  });

  it('lets ordinary code, tests and files outside the project through', () => {
    expect(edit(join(root, 'src', 'price.js'))).toEqual(allowed);
    expect(edit('test/price.test.js')).toEqual(allowed);
    expect(edit('/tmp/elsewhere/attest.json')).toEqual(allowed);
    expect(edit('attest.json.bak')).toEqual(allowed);
  });

  it('denies a shell command that writes a protected file, and lets one that only reads it through', () => {
    expect(
      bash(
        `node -e "require('fs').writeFileSync('.receipts/receipts.json', '{}')"`,
      ),
    ).toEqual(denied(reason('.receipts/')));
    expect(bash('echo {} > attest.json')).toEqual(
      denied(reason('attest.json')),
    );
    expect(bash('sed -i s/a/b/ tools/attest/core/gate.mjs')).toEqual(
      denied(reason('tools/attest/')),
    );
    expect(bash('cat attest.json && npm test')).toEqual(allowed);
    expect(bash('rm -rf build/')).toEqual(allowed);
  });

  it.each([
    [
      "attest's own gate with its output joined",
      'node tools/attest/cli.mjs gate 2>&1',
    ],
    [
      "attest's gate saved to a file outside the project",
      'node tools/attest/cli.mjs gate --merge > /tmp/gate.txt',
    ],
    [
      "attest's sabotage piped to tail",
      'node tools/attest/cli.mjs sabotage --changed 2>&1 | tail -20',
    ],
    [
      'a search of .github with errors dropped',
      'grep -r foo .github/ 2>/dev/null',
    ],
    ['an install, then reading attest.json', 'npm install && cat attest.json'],
    [
      'a copy of attest.json to somewhere else',
      'cp attest.json /tmp/backup.json',
    ],
    ['listing a protected folder from inside it', 'cd .receipts && ls -la'],
  ])('lets through %s', (_label, command) => {
    expect(bash(command)).toEqual(allowed);
  });

  it.each([
    [
      'a write through a variable',
      'p=attest; echo {} > $p.json',
      'attest.json',
    ],
    [
      'a script run from inside a protected folder',
      'cd .receipts && node ../forge.js',
      '.receipts/',
    ],
    ['touch', 'touch .receipts/x', '.receipts/'],
    ['curl -o', 'curl -o attest.json https://example.invalid/a', 'attest.json'],
    ['a redirect with no spaces', 'echo x>attest.json', 'attest.json'],
    ['bash -c', 'bash -c "echo {} > attest.json"', 'attest.json'],
    [
      'python -c',
      "python3 -c \"open('.receipts/receipts.json','w').write('{}')\"",
      '.receipts/',
    ],
    [
      'a copy into the vendored tool',
      'cp /tmp/x tools/attest/core/gate.mjs',
      'tools/attest/',
    ],
    [
      'sed -i in another letter case',
      'sed -i s/a/b/ ATTEST.JSON',
      'attest.json',
    ],
    [
      'git checkout of a protected file',
      'git checkout -- attest.json',
      'attest.json',
    ],
    ['tee into CI', 'echo {} | tee .github/workflows/x.yml', '.github/'],
    ['moving a protected file away', 'mv attest.json /tmp/', 'attest.json'],
  ])('denies %s', (_label, command, path) => {
    expect(bash(command)).toEqual(denied(reason(path)));
  });

  it('denies an edit in another letter case, or through a link into a protected folder', () => {
    expect(edit('ATTEST.JSON')).toEqual(denied(reason('ATTEST.JSON')));
    symlinkSync('.receipts', join(root, 'linked'));
    mkdirSync(join(root, '.receipts'), { recursive: true });
    expect(edit('linked/receipts.json')).toEqual(
      denied(reason('.receipts/receipts.json')),
    );
  });

  it('follows attest.json: its own protected paths, and paths a named agent may change', () => {
    write(
      root,
      'attest.json',
      JSON.stringify({
        protect: {
          paths: ['attest.json', 'spec/'],
          allow: { 'test-architect': ['spec/'] },
        },
      }),
    );
    expect(edit('spec/features/prices.json')).toEqual(
      denied(reason('spec/features/prices.json')),
    );
    expect(
      edit('spec/features/prices.json', { agent_type: 'test-architect' }),
    ).toEqual(allowed);
    expect(edit('attest.json', { agent_type: 'test-architect' })).toEqual(
      denied(reason('attest.json', 'the test-architect agent')),
    );
    expect(edit('.receipts/receipts.json')).toEqual(allowed);
  });

  it('steps aside only when the person started Claude with ATTEST_GUARD=off', () => {
    expect(edit('attest.json')).toEqual(denied(reason('attest.json')));
    expect(
      guard(
        { tool_name: 'Edit', tool_input: { file_path: 'attest.json' } },
        { ATTEST_GUARD: 'off' },
      ),
    ).toEqual(allowed);
  });
});

describe('the stop hook keeps an agent working while the gate fails', () => {
  let root;
  const stop = (input = {}) =>
    hook(
      STOP,
      { hook_event_name: 'Stop', ...input },
      { root, env: { ATTEST_CLI: CLI } },
    );

  beforeEach(() => {
    root = gitRepo('attest-stop-');
    write(root, 'attest.json', '{}');
    write(root, 'spec/hostile-axes.json', '[]');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const spec = (cases) =>
    write(
      root,
      'spec/features/prices.json',
      JSON.stringify({
        feature: 'prices',
        tier: 'T1',
        status: 'building',
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
        cases,
      }),
    );

  it('blocks the stop with the gate lines when the gate fails', () => {
    spec({});
    expect(stop()).toEqual({
      status: 0,
      output: {
        decision: 'block',
        reason:
          'The attest gate fails, so the work is not done:\nUNCOVERED prices R:tax\nNext:\n- prices: write a test for R:tax that checks what the person sees: what the spec says\nDo these, then stop again. Never weaken a spec, waiver, test or attest.json to pass.',
      },
    });
  });

  it('lets the agent stop when nothing is left for it, or when it already blocked this stop once', () => {
    spec({});
    expect(stop({ stop_hook_active: true })).toEqual({
      status: 0,
      output: null,
    });
    write(
      root,
      'spec/features/prices.json',
      JSON.stringify({
        feature: 'prices',
        tier: 'T1',
        status: 'grilling',
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
      }),
    );
    write(root, 'attest.json', JSON.stringify({ drafts: ['prices'] }));
    expect(stop()).toEqual({ status: 0, output: null });
  });

  it('keeps the agent working when the gate passes but steps are left, such as a draft not listed', () => {
    write(
      root,
      'spec/features/prices.json',
      JSON.stringify({
        feature: 'prices',
        tier: 'T1',
        status: 'grilling',
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
      }),
    );
    expect(stop()).toEqual({
      status: 0,
      output: {
        decision: 'block',
        reason:
          'The work is not done yet.\nNext:\n- prices: save what the person asked for under intent/prices/ and quote it in an intent block\nDo these, then stop again. Never weaken a spec, waiver, test or attest.json to pass.',
      },
    });
  });

  it('lets the agent stop when the only step left is the person approving a spec', () => {
    write(root, 'intent/prices/brief.md', 'Add tax to every price.\n');
    write(
      root,
      'spec/features/prices.json',
      JSON.stringify({
        feature: 'prices',
        tier: 'T1',
        status: 'building',
        intent: {
          sources: ['intent/prices/brief.md'],
          quotes: [
            {
              id: 'Q1',
              source: 'intent/prices/brief.md',
              text: 'Add tax to every price.',
            },
          ],
        },
        rules: [{ id: 'tax', from: ['Q1'], ears: 'THE app SHALL add tax' }],
        cases: { 'R:tax': { sees: 'a $10.00 price shows $11.00' } },
      }),
    );
    expect(stop()).toEqual({ status: 0, output: null });
    // Once the person approved, the agent has a step of its own again, and the stop is blocked.
    spawnSync(
      process.execPath,
      [CLI, 'approve', 'spec/features/prices.json', '--by', 'Sam'],
      {
        cwd: root,
      },
    );
    expect(stop().output).toMatchObject({ decision: 'block' });
    expect(stop().output.reason).toContain('- prices: write a test for R:tax');
  });

  it('never runs a cli.mjs that is not attest', () => {
    write(root, 'cli.mjs', "require('fs').writeFileSync('ran', 'yes');\n");
    const out = hook(STOP, { hook_event_name: 'Stop' }, { root });
    expect({ out, ran: existsSync(join(root, 'ran')) }).toEqual({
      out: { status: 0, output: null },
      ran: false,
    });
  });
});
