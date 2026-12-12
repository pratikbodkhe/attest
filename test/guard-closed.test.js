// spec/features/guard-closed.json: the guard refuses a Bash command that names a protected path
// unless it only reads. Every case runs the hook file as Claude Code does: the event as JSON on
// standard input, the whole stdout and exit code compared.
const { spawnSync } = require('child_process');
const {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { REPO, write } = require('./support/repo');

jest.setTimeout(300000);

const GUARD = join(REPO, 'claude', 'hooks', 'attest-guard.mjs');
const PROTECT = [
  'attest.json',
  'tools/attest/',
  'vault/',
  '.github/',
  '.claude/',
  'spec/approvals/',
];

const roots = [];
const makeRoot = (attest = { protect: { paths: PROTECT } }) => {
  const root = mkdtempSync(join(tmpdir(), 'guard-closed-'));
  roots.push(root);
  write(
    root,
    'attest.json',
    typeof attest === 'string' ? attest : JSON.stringify(attest),
  );
  for (const file of [
    'vault/receipts.json',
    'spec/approvals/a.json',
    'spec/features/f.json',
    'tools/attest/core/gate.mjs',
    '.github/workflows/ci.yml',
    '.claude/hooks/h.mjs',
    '.claude/env.sh',
    'src/a.js',
    'build/c.o',
    'scripts/build.sh',
    'README.md',
  ])
    write(root, file, '{}\n');
  symlinkSync('vault', join(root, 'r'));
  symlinkSync(tmpdir(), join(root, 'ext'));
  return root;
};
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const run = (script, root, input, { env = {}, plugin = false } = {}) => {
  const base = { ...process.env, CLAUDE_PROJECT_DIR: root, ...env };
  delete base.ATTEST_GUARD;
  if (env.ATTEST_GUARD) base.ATTEST_GUARD = env.ATTEST_GUARD;
  const out = spawnSync(
    process.execPath,
    [script, ...(plugin ? ['--plugin'] : [])],
    {
      input: JSON.stringify({ cwd: root, ...input }),
      encoding: 'utf8',
      env: base,
      timeout: 30000,
    },
  );
  return {
    status: out.status,
    stdout: out.stdout,
    output: out.stdout ? JSON.parse(out.stdout) : null,
  };
};

const outcome = ({ status, output }) => ({ status, output });
const ALLOW = { status: 0, output: null };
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
const writeReason = (entry, who = 'this session') =>
  `attest guard: ${entry} is protected, so ${who} may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.`;
const namedReason = (entry, who) =>
  `${writeReason(entry, who)} This command names it, and the guard cannot tell that it only reads it. To read it, use cat, head, tail, grep, rg, jq or git show.`;
const json = (reason) => JSON.stringify(deny(reason).output);
const W = (entry, who) => deny(writeReason(entry, who));
const N = (entry, who) => deny(namedReason(entry, who));
const PIN =
  'Only a person changes the attest version. A person runs: npx -y github:pratikbodkhe/attest pin v0.6.0';

const main = makeRoot();
const bash = (command, opts = {}) =>
  outcome(
    run(
      GUARD,
      opts.root ?? main,
      { tool_name: 'Bash', tool_input: { command }, ...opts.input },
      opts,
    ),
  );
// What each line gives, as [line, what the person sees], so a wrong line shows in the diff.
const seen = (table, opts) => table.map(([line]) => [line, bash(line, opts)]);
const check = (table, opts) =>
  expect(seen(table, opts)).toEqual(table.map(([line, want]) => [line, want]));

const PASS = (...lines) => lines.map((line) => [line, ALLOW]);
const ONLY = (want, ...lines) => lines.map((line) => [line, want]);

// ---------- the tables of lines, shared by the plugin comparison and ATTEST_GUARD=off ----------
const NAMED = [
  ['timeout 5 rm -rf vault', N('vault/')],
  ['node x.js attest.json', N('attest.json')],
  ["awk '{print}' attest.json", N('attest.json')],
  ['sort -o out.txt vault/receipts.json', N('vault/')],
  ['timeout 5 bash -c "rm -rf vault"', N('vault/')],
  ['env -S "rm -rf vault"', N('vault/')],
  ['watch "rm -rf vault"', N('vault/')],
  ['cat attest.json && node x.js .github', N('.github/')],
  ['node x.js .github/workflows/ci.yml vault', N('vault/')],
];
const NAMES = [
  ['rm -rf spec', W('spec/approvals/')],
  ['cd spec && rm -rf approvals', W('spec/approvals/')],
  ['cd spec && node x.js approvals/a.json', N('spec/approvals/')],
  ['rm -rf vau*', W('vault/')],
  ['rm -rf {vault,x}', W('vault/')],
  ['rm *', W('attest.json')],
  ['curl -oattest.json https://example.invalid/a', W('attest.json')],
  ['node x.js ./Spec/Approvals/a.json', N('spec/approvals/')],
  ['node x.js r/receipts.json', N('vault/')],
  ['node x.js --out=attest.json', N('attest.json')],
  ['p=vault; timeout 5 rm -rf $p', N('vault/')],
];
const NAMES_NOTHING = PASS(
  'git commit -m attest.json',
  "rm '*'",
  'rm -rf .',
  'git add .',
  'npx prettier --write .',
  'rm -rf build/*',
  'git commit -m "fix attest.json pin"',
  'P=attest.json npm test',
);
const CONNECTED = [
  ['ls vault | xargs rm', N('vault/')],
  ['rm -rf $(echo vault)', N('vault/')],
  ['rm -rf `ls -d .claude`', N('.claude/')],
  ['cat attest.json | node x.js', N('attest.json')],
  ['cd vault && node ../forge.js', W('vault/')],
  ['node x.js $(echo vault)', N('vault/')],
];
const CONNECTED_PASS = PASS(
  'cat attest.json | jq .pin',
  'cat $(ls vault/*.json)',
  'grep -l on .github/workflows/*.yml | head -1',
  'cd spec && node x.js',
);
const INLINE_NAMED = [
  [`node -e "console.log(require('./attest.json').pin)"`, N('attest.json')],
  ["echo 'rm -rf vault' | sh", N('vault/')],
  ['echo xvaultx | sh', N('vault/')],
  [
    'cat <<EOF | node\nrequire("fs").rmSync("vault",{recursive:true})\nEOF',
    N('vault/'),
  ],
  ['cat <<EOF | sh\nrm -rf vault\nEOF', N('vault/')],
  ['cat <<EOF | cat | sh\nrm -rf vault\nEOF', N('vault/')],
  ["cat <<< 'rm -rf vault' | sh", N('vault/')],
  ["node <<'EOF'\nrequire('fs').cpSync('x', 'vault/r.json')\nEOF", N('vault/')],
  ['cat << -EOF\nhi\n-EOF\nnode y.js vault/x\nEOF', N('vault/')],
  ['cat <<-EOF\n\tEOF\nnode y.js vault/x\nEOF', N('vault/')],
  ['node <<EOF\n\tEOF\ncat vault/x', N('vault/')],
  ['sh <<EOF\n\tEOF\ncat vault/x\nEOF', N('vault/')],
];
const INLINE_WRITE = [
  [`python3 -c "import shutil; shutil.rmtree('VAULT')"`, W('vault/')],
  ['bash -lc "rm -rf vault"', W('vault/')],
  ["zsh -c 'cp -t .claude x'", W('.claude/')],
  ['eval "find spec -delete"', W('spec/approvals/')],
];
const INLINE_PASS = PASS(
  'node -e "console.log(1)"',
  `python3 -c "print(open('README.md').read())"`,
  'bash -lc "npm test"',
  'cat <<EOF | grep vault\nvault\nEOF',
  'cat <<EOF | node\nconsole.log(1)\nEOF',
);
const READ_ONLY_PASS = PASS(
  'cat attest.json',
  'head -5 vault/receipts.json',
  'tail -n 3 .github/workflows/ci.yml',
  'grep -rn pin attest.json',
  'rg pin .claude',
  'ls -la vault',
  'wc -l attest.json',
  'stat attest.json',
  'file attest.json',
  'diff attest.json /tmp/a.json',
  'echo attest.json',
  'echo "see attest.json"',
  'jq .pin attest.json',
  'sha256sum attest.json',
  "find .github -name '*.yml'",
  "find .github -name '*.yml' -exec grep -l on {} +",
  'git diff attest.json',
  'git show HEAD:attest.json',
  'git log -- .github',
  'git status vault',
  'git add attest.json',
  'git commit -m pin attest.json',
);
const COPY_PASS = PASS(
  'cp attest.json /tmp/backup.json',
  'cp -t /tmp attest.json',
  'cat attest.json > /tmp/a.json',
  'cp -r .github /tmp/x',
);
const ATTEST_PASS = PASS(
  'node tools/attest/cli.mjs gate 2>&1',
  'node tools/attest/cli.mjs sabotage --changed 2>&1 | tail -20',
  'node tools/attest/cli.mjs gate',
  'node tools/attest/cli.mjs judge prices R:tax --verdict match --reason "reads attest.json"',
  'npx -y github:pratikbodkhe/attest gate vault',
  'node cli.mjs gate',
  'TMPDIR=/tmp node tools/attest/cli.mjs gate',
  'ATTEST_PYTHON=python3 TMPDIR=/tmp node tools/attest/cli.mjs gate',
  'npm test && node tools/attest/cli.mjs gate',
  './scripts/build.sh && cat attest.json',
  'ATTEST_PYTHON=python3 node tools/attest/cli.mjs gate',
);
const NOT_ATTEST = [
  ['node -r ./evil.js tools/attest/cli.mjs gate vault', N('tools/attest/')],
  ['node --import ./evil.mjs cli.mjs gate vault', N('vault/')],
  [
    `node -e "require('fs').rmSync('vault',{recursive:true})" cli.mjs`,
    W('vault/'),
  ],
  ['node ../x/cli.mjs gate vault', N('vault/')],
  [
    'npx --node-options=--require=./evil.js github:pratikbodkhe/attest gate vault',
    N('vault/'),
  ],
  ['node ext/../tools/attest/cli.mjs gate', N('tools/attest/')],
  ['node --require=./evil.js tools/attest/cli.mjs gate', N('tools/attest/')],
  ['node -r./evil.js tools/attest/cli.mjs gate', N('tools/attest/')],
  ['node --eval=x tools/attest/cli.mjs gate', N('tools/attest/')],
  ['node --loader ./e.mjs tools/attest/cli.mjs gate', N('tools/attest/')],
  ['node /tmp/cli.mjs gate vault/receipts.json', N('vault/')],
];
const NOT_READ_ONLY = [
  ['rg --pre ./x.sh pin .claude', N('.claude/')],
  ['file -C -m vault/m', N('vault/')],
  ['git -c diff.external=./x.sh diff attest.json', N('attest.json')],
  ['git diff --output=attest.json', N('attest.json')],
  ['less attest.json', N('attest.json')],
  ['cat() { rm -rf "$@"; }; cat vault', N('vault/')],
  ['PATH=.:$PATH attest gate vault', N('vault/')],
  ['alias cat="rm -rf"; cat vault', N('vault/')],
  ['cat() ( node evil.js ); cat vault', N('vault/')],
  ['cat () ( npm x ); cat attest.json', N('attest.json')],
  ['f() ( true ); cat vault', N('vault/')],
  ['cat()(node x.js);cat attest.json', N('attest.json')],
  ['cp -St vault x', N('vault/')],
  ['cp --targ=vault x', N('vault/')],
  ['cp --t vault x', N('vault/')],
  ['cp --target-directory=/tmp attest.json', N('attest.json')],
  ['sed -n --in-pl 1p attest.json', N('attest.json')],
  ['git diff --outp=attest.json', N('attest.json')],
  ['rg --hostname-bin ./x.sh pin .claude', N('.claude/')],
  [
    'NODE_OPTIONS=--require=./evil.js node tools/attest/cli.mjs gate',
    N('tools/attest/'),
  ],
  ['export LD_PRELOAD=./e.so; cat attest.json', N('attest.json')],
  ['p=attest.json; cat $p', N('attest.json')],
  [
    'ATTEST_RECEIPT_KEY_FILE=/tmp/k node tools/attest/cli.mjs gate',
    N('tools/attest/'),
  ],
  ['ATTEST_HOME=/tmp/h cat attest.json', N('attest.json')],
  ['hash -p ./x.sh cat; cat attest.json', N('attest.json')],
  ['. ./x.sh; cat vault', N('vault/')],
  ['set -a; cat attest.json', N('attest.json')],
  ['sh x.sh; cat vault', N('vault/')],
  ['timeout 5 true; cat attest.json', N('attest.json')],
];
const SED_PASS = PASS('sed -n 1,40p attest.json', "sed -n '$p' attest.json");
const SED_NAMED = [
  ["sed -n '/pin/p' attest.json", N('attest.json')],
  ["sed -n 'w attest.json' x", N('attest.json')],
];
const TARGET_WRITE = [
  ['cp -t spec/approvals x', W('spec/approvals/')],
  ['cp x y -t vault', W('vault/')],
  ['cp --target-directory vault x', W('vault/')],
  ['cp --target-directory=vault x', W('vault/')],
  ['cp -tvault x', W('vault/')],
  ['install -t .claude/hooks x.mjs', W('.claude/')],
  ['ln -t tools/attest x', W('tools/attest/')],
  ['cp -at vault x', W('vault/')],
  ['cp -vt vault x', W('vault/')],
  ['install -Dt vault x', W('vault/')],
  ['ls x | xargs cp -t vault', W('vault/')],
  ['ls x | xargs cp x vault', W('vault/')],
];
const TARGET_NAMED = [
  ['ln attest.json /tmp/a', N('attest.json')],
  ['install attest.json /tmp/a', N('attest.json')],
];
const TARGET_PASS = PASS('cp -t /tmp attest.json', 'cp -t build x');
const FIND_WRITE = [
  ['find spec -delete', W('spec/approvals/')],
  ["find vault -name '*.json' -delete", W('vault/')],
  ["find . -path './.github/*' -delete", W('.github/')],
  ['find . -name x -fprint vault/list', W('vault/')],
  ['find . -name x -exec cp {} vault \\;', W('vault/')],
];
const FIND_NAMED = [
  ['find vault -exec rm {} +', N('vault/')],
  ["find spec -execdir sh -c 'echo > {}' \\;", N('spec/approvals/')],
  ['find .github -ok rm {} \\;', N('.github/')],
  ['find vault -exec node x.js {} +', N('vault/')],
];
const FIND_PASS = PASS(
  "find .github -name '*.yml' -exec grep -l on {} +",
  'find vault -type f',
  'find .claude -fprint /tmp/x',
  'find build -delete',
  "find . -name '*.tmp' -delete",
);
const REDIRECT_WRITE = [
  ['echo x 1<>attest.json', W('attest.json')],
  ['echo x >&attest.json', W('attest.json')],
  ['echo x &>>vault/x', W('vault/')],
  ['exec 3>attest.json', W('attest.json')],
];
const REDIRECT_PASS = PASS(
  'node tools/attest/cli.mjs gate 2>&1',
  'grep x .github/ 2>/dev/null',
  'jq . < attest.json',
  'cat <<< attest.json',
  'cd vault && ls 2>&1',
);
const REDIRECT_NAMED = [['node x.js < attest.json', N('attest.json')]];
const SCRIPT_NAMED = [
  ['sh evil.sh vault', N('vault/')],
  ['bash x.sh attest.json', N('attest.json')],
  ['python3 x.py --out .github/workflows/x.yml', N('.github/')],
  ['node .claude/hooks/attest-guard.mjs', N('.claude/')],
  ['source .claude/env.sh', N('.claude/')],
];
const SCRIPT_PASS = PASS(
  'sh evil.sh',
  'node x.js',
  'python3 x.py',
  'bash scripts/build.sh',
  'sh locked.sh',
  'sh fifo.sh',
);
const PARTIAL = [
  ['cat attest.json |', ALLOW],
  ['ls vault | xargs rm', N('vault/')],
  ['rm -rf $(echo vault', N('vault/')],
  ["node <<'EOF'\nrequire('fs').readFileSync('attest.json')", N('attest.json')],
];
const KNOWN_WRITES = [
  ['echo {} > attest.json', W('attest.json')],
  ['timeout 5 cat attest.json; echo {} > vault/x', W('vault/')],
  ['cd src && rm attest.json', W('attest.json')],
  [
    'node x.js attest.json\ncat << -EOF\nhi\n-EOF\nrm -rf vault\nEOF',
    W('vault/'),
  ],
];

const EVERY_LINE = [
  ...NAMED,
  ...NAMES,
  ...NAMES_NOTHING,
  ...CONNECTED,
  ...CONNECTED_PASS,
  ...INLINE_NAMED,
  ...INLINE_WRITE,
  ...INLINE_PASS,
  ...READ_ONLY_PASS,
  ...COPY_PASS,
  ...ATTEST_PASS,
  ...NOT_ATTEST,
  ...NOT_READ_ONLY,
  ...SED_PASS,
  ...SED_NAMED,
  ...TARGET_WRITE,
  ...TARGET_NAMED,
  ...TARGET_PASS,
  ...FIND_WRITE,
  ...FIND_NAMED,
  ...FIND_PASS,
  ...REDIRECT_WRITE,
  ...REDIRECT_PASS,
  ...REDIRECT_NAMED,
  ...SCRIPT_NAMED,
  ...SCRIPT_PASS,
  ...PARTIAL,
  ...KNOWN_WRITES,
];

beforeAll(() => {
  write(main, 'evil.sh', 'rm -rf vault\n');
  write(main, 'locked.sh', 'rm -rf vault\n');
  chmodSync(join(main, 'locked.sh'), 0o000);
  expect(spawnSync('mkfifo', [join(main, 'fifo.sh')]).status).toBe(0);
  expect(statSync(join(main, 'fifo.sh')).isFIFO()).toBe(true);
});

const VARIANTS = [];
for (const from of ['', 'src'])
  for (const agent of [undefined, 'test-architect'])
    for (const plugin of [false, true]) VARIANTS.push({ from, agent, plugin });

const silent = (input, { from = '', agent, plugin = false } = {}) => {
  const event = {
    cwd: from ? join(main, from) : main,
    ...(agent ? { agent_type: agent } : {}),
    ...input,
  };
  const { status, stdout } = run(GUARD, main, event, { plugin });
  return { input, from, agent, plugin, status, stdout };
};
const silentWant = (input, v) => ({
  input,
  from: v.from,
  agent: v.agent,
  plugin: v.plugin,
  status: 0,
  stdout: '',
});

const bashEvent = (command) => ({
  tool_name: 'Bash',
  tool_input: { command },
});

describe('R:names-denied: a command the guard does not know that names a protected path is denied', () => {
  test('a command the guard does not know that names a protected path is denied with the named reason', () => {
    check(NAMED.slice(0, 7));
  });

  test('the named reason names the entry of the first command that does not only read', () => {
    check(NAMED.slice(7));
  });

  test("a subagent's named reason names that agent", () => {
    const who = 'the test-architect agent';
    const line = 'timeout 5 rm -rf vault';
    expect(bash(line, { input: { agent_type: 'test-architect' } })).toEqual(
      N('vault/', who),
    );
    expect(
      bash('cat attest.json && node x.js .github', {
        input: { agent_type: 'test-architect' },
      }),
    ).toEqual(N('.github/', who));
  });

  test('a line where only a read names a protected path still passes', () => {
    check(
      PASS('npm install && cat attest.json', 'cat attest.json && npm test'),
    );
  });
});

describe('R:message-order', () => {
  test("a write the guard already finds keeps today's reason with nothing added", () => {
    check([
      ['echo {} > attest.json', W('attest.json')],
      ['echo {} > attest.json && timeout 5 rm vault/x', W('attest.json')],
    ]);
  });

  test('attest pin and attest sync keep their messages when the line also names a protected path', () => {
    check([['attest pin v0.6.0 && timeout 5 rm vault/x', deny(PIN)]]);
    check([['attest sync && timeout 5 rm vault/x', W('tools/attest/')]], {
      plugin: true,
    });
  });

  test('a known write to a protected path is reported before a command that only names one', () => {
    check(KNOWN_WRITES);
  });
});

describe('R:what-names', () => {
  test('a folder that holds a protected folder counts as naming it', () => {
    check(NAMES.slice(0, 1));
  });

  test('a path read from the folder an earlier cd moved to counts as naming it', () => {
    check(NAMES.slice(1, 3));
  });

  test('a glob or a brace that the shell spells out to a protected path counts as naming it', () => {
    check([...NAMES.slice(3, 6), NAMES[10]]);
  });

  test('an option with its value joined, such as -oattest.json, counts as naming it', () => {
    check([NAMES[6], NAMES[9]]);
  });

  test('another letter case or a link counts as naming it', () => {
    check(NAMES.slice(7, 9));
  });

  test('a quoted glob, the project root and a message that is not a path name nothing, as today', () => {
    check(NAMES_NOTHING);
  });
});

describe('R:connected', () => {
  test('a command fed by a pipe from a command that names a protected path names it too', () => {
    check([CONNECTED[0], CONNECTED[3]]);
  });

  test('a command that holds a substitution naming a protected path names it too', () => {
    check([CONNECTED[1], CONNECTED[2], CONNECTED[5]]);
  });

  test('a pipe or substitution made only of read-only forms passes', () => {
    check(CONNECTED_PASS.slice(0, 3));
  });

  test('after cd into a protected folder a later command is denied, and cd into a folder that only holds one is not', () => {
    check([CONNECTED[4], ...CONNECTED_PASS.slice(3)]);
  });
});

describe('R:inline-code', () => {
  test('inline code that names a protected path is denied even when it only reads', () => {
    check([INLINE_NAMED[0], INLINE_WRITE[0]]);
  });

  test('code piped or fed by a heredoc into a shell or interpreter is read for protected paths', () => {
    check(INLINE_NAMED.slice(1));
  });

  test('a script after -lc or any option ending in c is judged as part of the line', () => {
    check(INLINE_WRITE.slice(1));
  });

  test('inline code that names no protected path passes', () => {
    check(INLINE_PASS);
  });
});

describe('R:read-only-forms', () => {
  test('each read-only form passes on a protected path', () => {
    check(READ_ONLY_PASS);
  });

  test('a copy out of a protected path passes, with or without -t', () => {
    check(COPY_PASS);
  });

  test("attest's own commands pass, and a cli.mjs outside a protected folder and the plugin is not attest", () => {
    check(ATTEST_PASS);
    check(NOT_ATTEST);
  });

  test('a read-only command with an option that writes or runs a program is not a read-only form', () => {
    check(NOT_READ_ONLY);
  });

  test('sed -n passes only with line numbers and p', () => {
    check(SED_PASS);
    check(SED_NAMED);
  });
});

describe('R:target-dir', () => {
  test('cp, install and ln into a protected folder through -t or --target-directory are denied in every spelling', () => {
    check(TARGET_WRITE);
  });

  test('ln or install of a protected file to anywhere is denied, since a hard link hides it', () => {
    check(TARGET_NAMED);
  });

  test('cp -t out of the project or into an ordinary folder passes', () => {
    check(TARGET_PASS);
  });
});

describe('R:find-acts', () => {
  test('find -delete on a protected path, or -fprint into one, is denied with the write reason', () => {
    check(FIND_WRITE);
  });

  test('find -exec, -execdir or -ok running a command that is not read-only is denied with the named reason', () => {
    check(FIND_NAMED);
  });

  test('find that only lists, or runs a read-only command, passes', () => {
    check(FIND_PASS);
  });
});

describe('R:redirects', () => {
  test('a read-write, a >&file or an exec redirect to a protected path is denied with the write reason', () => {
    check(REDIRECT_WRITE);
  });

  test('reading from a protected path, joining outputs and dropping errors pass', () => {
    check(REDIRECT_PASS);
    check(REDIRECT_NAMED);
  });
});

describe('R:script-files', () => {
  test('a script run with a protected path on its line, or from a protected folder, is denied', () => {
    check(SCRIPT_NAMED);
  });

  test('a script run with no protected path on its line passes whatever it holds, and the guard never opens it', () => {
    check(SCRIPT_PASS);
    check(PASS('sh missing.sh', 'node missing.js'));
  });
});

describe('R:zero-change', () => {
  const PINS = [
    'attest pin v0.6.0',
    'attest pin v0.7.1',
    'attest pin',
    'npx -y github:pratikbodkhe/attest pin v0.6.0',
    `node ${join(REPO, 'cli.mjs')} pin v0.6.0`,
    'attest --root . pin v0.6.0',
    `node ${join(REPO, 'cli.mjs')} --root x pin v0.6.0`,
    'attest --root=. pin v0.6.0',
    'bash -lc "attest pin v0.6.0"',
    'env bash -c "attest pin v0.6.0"',
    'eval "attest pin v0.6.0"',
  ];
  const FIXED = [
    'npm test',
    'npm install',
    'git add .',
    'git add -A',
    'rm -rf build/',
    'npx prettier --write .',
    'sh evil.sh',
    'bash -lc "npm test"',
    "find . -name '*.tmp' -delete",
    'rm -rf .',
    'git commit -m "fix attest.json pin"',
  ];

  test("lines that name no protected path get today's decision, byte for byte", () => {
    const own = (v) =>
      v.plugin
        ? json(
            writeReason(
              'tools/attest/',
              v.agent ? `the ${v.agent} agent` : undefined,
            ),
          )
        : '';
    expect([
      ...FIXED.flatMap((line) =>
        VARIANTS.map((v) => silent(bashEvent(line), v)),
      ),
      ...PINS.flatMap((line) =>
        VARIANTS.map((v) => silent(bashEvent(line), v)),
      ),
      ...VARIANTS.map((v) => silent(bashEvent('attest sync v0.4.0'), v)),
    ]).toEqual([
      ...FIXED.flatMap((line) =>
        VARIANTS.map((v) => silentWant(bashEvent(line), v)),
      ),
      ...PINS.flatMap((line) =>
        VARIANTS.map((v) => ({
          ...silentWant(bashEvent(line), v),
          stdout: json(
            PIN.replace('v0.6.0', line.match(/pin (v[\d.]+)/)?.[1] ?? '<tag>'),
          ),
        })),
      ),
      ...VARIANTS.map((v) => ({
        ...silentWant(bashEvent('attest sync v0.4.0'), v),
        stdout: own(v),
      })),
    ]);
  });

  test("generated lines that name no protected path get today's decision, byte for byte", () => {
    let seed = 20261210;
    const next = (n) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    const pick = (list) => list[next(list.length)];
    const commands = [
      'ls',
      'echo hi',
      'npm test',
      'git status',
      'git add',
      'git commit -m msg',
      'rm -rf',
      'mv',
      'cp',
      'touch',
      'mkdir -p',
      'tee',
      'cat',
      'grep -rn foo',
      'sed -i s/a/b/',
      'node x.js',
      'sh evil.sh',
      'node -e "console.log(1)"',
      'bash -lc "npm test"',
      'python3 -c "print(1)"',
      'curl -o',
      'find',
      'cd src',
      'cp -t build',
      'install -t out',
      'find build -name x -delete',
      'find src -exec echo {} +',
      'echo $(ls src)',
      'f() { ls; }; f',
      'X=1 npm test',
      "sh -c 'ls src'",
      'eval ls',
    ];
    const files = [
      'a.txt',
      'src/b.js',
      'build/c.o',
      'notes.md',
      'README.md',
      'out/log.txt',
      '/tmp/x',
      './src',
      'dist/',
    ];
    const redirects = [
      '> out.txt',
      '>> build/log',
      '2>&1',
      '2>/dev/null',
      '< in.txt',
      '&> all.log',
    ];
    const operators = ['&&', '||', ';', '|'];
    const lines = Array.from({ length: 500 }, () => {
      const parts = [];
      for (let n = 1 + next(3); n > 0; n--) {
        let part = `${pick(commands)} ${pick(files)}`;
        if (next(2)) part += ` ${pick(files)}`;
        if (next(2)) part += ` ${pick(redirects)}`;
        parts.push(part);
        if (n > 1) parts.push(pick(operators));
      }
      return parts.join(' ');
    });
    const at = (i) => VARIANTS[i % VARIANTS.length];
    expect(lines.map((line, i) => silent(bashEvent(line), at(i)))).toEqual(
      lines.map((line, i) => silentWant(bashEvent(line), at(i))),
    );
  });

  test("Edit, Write, MultiEdit and NotebookEdit get today's decision, byte for byte", () => {
    const pinned = makeRoot({
      protect: { paths: PROTECT },
      pin: { tag: 'v0.5.0' },
    });
    const pinMessage = (tag) => PIN.replace('v0.6.0', tag);
    const edit = (file) => ({
      tool_name: 'Edit',
      tool_input: { file_path: file, old_string: 'a', new_string: 'b' },
    });
    const put = (file, content = '{}') => ({
      tool_name: 'Write',
      tool_input: { file_path: file, content },
    });
    const multi = (file) => ({
      tool_name: 'MultiEdit',
      tool_input: {
        file_path: file,
        edits: [{ old_string: 'a', new_string: 'b' }],
      },
    });
    const notebook = (file) => ({
      tool_name: 'NotebookEdit',
      tool_input: { notebook_path: file },
    });
    // [event, what the person sees]; who is the agent's name in the write reason.
    const rows = (who) => [
      ...[edit, put, multi, notebook].map((e) => [e('src/a.js'), ALLOW]),
      [edit('attest.json'), W('attest.json', who)],
      [put('attest.json'), deny(pinMessage('<tag>'))],
      [multi('attest.json'), W('attest.json', who)],
      [notebook('attest.json'), W('attest.json', who)],
      ...[edit, put, multi, notebook].map((e) => [
        e('vault/receipts.json'),
        W('vault/receipts.json', who),
      ]),
      [
        {
          tool_name: 'Edit',
          tool_input: {
            file_path: 'attest.json',
            old_string: '"tag":"v0.5.0"',
            new_string: '"tag":"v0.6.0"',
          },
        },
        deny(pinMessage('v0.6.0')),
      ],
      [
        put('attest.json', JSON.stringify({ pin: { tag: 'v0.6.0' } })),
        deny(pinMessage('v0.6.0')),
      ],
    ];
    const got = [];
    const want = [];
    for (const agent of [undefined, 'test-architect'])
      for (const plugin of [false, true])
        for (const [event, expected] of rows(
          agent ? 'the test-architect agent' : undefined,
        )) {
          const withAgent = {
            cwd: pinned,
            ...event,
            ...(agent ? { agent_type: agent } : {}),
          };
          got.push([
            event,
            agent,
            plugin,
            outcome(run(GUARD, pinned, withAgent, { plugin })),
          ]);
          want.push([event, agent, plugin, expected]);
        }
    expect(got).toEqual(want);
  });
});

describe('R:limits-documented', () => {
  test('docs/trust.md lists the read-only forms and what the guard cannot see', () => {
    const doc = readFileSync(join(REPO, 'docs', 'trust.md'), 'utf8');
    const start = doc.indexOf('### attest-guard.mjs');
    const section = doc.slice(start, doc.indexOf('\n### ', start + 1));
    const lines = section.split('\n');
    const all = doc.split('\n').map((l) => l.replace(/ +/g, ' '));
    expect({
      readOnly: lines.includes(
        "- For Bash, a command that names a protected path is denied unless it is a read-only form: cd, cat, head, tail, grep, rg, ls, wc, stat, file, diff, pwd, echo, jq, the sha and md5 sums, find without -delete, sed -n with line numbers, git status, diff, show, log, add and commit, a copy out with cp, and attest's own commands.",
      ),
      limits: lines.includes(
        '- It does not read script files, so `sh x.sh` or `node x.js` passes when the command names no protected path. It cannot see a path that a program builds while it runs, an environment variable, git or tool settings, or a command aimed at the whole project from its root, such as `rm -rf .`. A line that names no protected path can still load other code through a variable or a script; the guard only promises that a line naming a protected path is denied unless it only reads.',
      ),
      rail: lines.includes(
        'The guard is a safety rail, not a sandbox. The gate and CI make the decision.',
      ),
      attackRow: all.includes(
        '| A script file that the agent wrote changes a protected file. | **Open.** The guard does not read script files. Signed receipts and CI catch a forged receipt. | |',
      ),
    }).toEqual({ readOnly: true, limits: true, rail: true, attackRow: true });
  });
});

describe('X:stale-proof', () => {
  test('a change to protect.paths applies to the very next command', () => {
    const root = makeRoot({
      protect: { paths: PROTECT.filter((p) => p !== 'spec/approvals/') },
    });
    const line = 'find spec -delete';
    const at = () => bash(line, { root });
    const before = at();
    write(root, 'attest.json', JSON.stringify({ protect: { paths: PROTECT } }));
    const added = at();
    write(
      root,
      'attest.json',
      JSON.stringify({
        protect: { paths: PROTECT.filter((p) => p !== 'spec/approvals/') },
      }),
    );
    expect({ before, added, removed: at() }).toEqual({
      before: ALLOW,
      added: W('spec/approvals/'),
      removed: ALLOW,
    });
  });

  test('with ATTEST_GUARD=off every line in this spec passes', () => {
    const lines = EVERY_LINE.map(([line]) => line);
    expect(
      lines.map((line) => [line, bash(line, { env: { ATTEST_GUARD: 'off' } })]),
    ).toEqual(lines.map((line) => [line, ALLOW]));
  });
});

describe('X:hostile-input', () => {
  test('a broken attest.json keeps the default protected paths', () => {
    const root = makeRoot('{ this is not json');
    expect(bash('timeout 5 rm -rf .github', { root })).toEqual(N('.github/'));
  });

  test('a quote never closed is judged as written', () => {
    expect(bash("rm -rf 'vault")).toEqual(W('vault/'));
  });

  test('a path is judged by where it lands, inside the project or outside it', () => {
    expect(bash('cp x ../outside/attest.json')).toEqual(ALLOW);
    expect(
      outcome(
        run(
          GUARD,
          main,
          {
            tool_name: 'Bash',
            tool_input: { command: 'cp x ../vault/r.json' },
            cwd: join(main, 'src'),
          },
          {},
        ),
      ),
    ).toEqual(W('vault/'));
  });

  test('a very long line is answered within 5 seconds, and a command that is not text passes', () => {
    const long = `echo ${'x'.repeat(100000 - 5)}`;
    const started = Date.now();
    const answer = bash(long);
    const took = Date.now() - started;
    expect({ answer, fast: took < 5000 }).toEqual({
      answer: ALLOW,
      fast: true,
    });
    expect(
      outcome(
        run(GUARD, main, { tool_name: 'Bash', tool_input: { command: 42 } }),
      ),
    ).toEqual(ALLOW);
  });
});

describe('X:partial-run', () => {
  test('a line cut after a pipe, inside a substitution or inside a heredoc is judged as written', () => {
    check(PARTIAL);
  });
});

describe('X:elsewhere', () => {
  const fromSrc = (command, input = {}) =>
    outcome(
      run(
        GUARD,
        main,
        {
          tool_name: 'Bash',
          tool_input: { command },
          cwd: join(main, 'src'),
          ...input,
        },
        {},
      ),
    );

  test('from a subfolder a path is read from that folder', () => {
    expect(
      [
        'cp -t ../vault x',
        'cp x -t ../vault',
        'cp --target-directory ../vault x',
        'cp -t../vault x',
      ].map((line) => [line, fromSrc(line)]),
    ).toEqual(
      [
        'cp -t ../vault x',
        'cp x -t ../vault',
        'cp --target-directory ../vault x',
        'cp -t../vault x',
      ].map((line) => [line, W('vault/')]),
    );
  });

  test("an entry under the agent's protect.allow does not count as protected", () => {
    const root = makeRoot({
      protect: {
        paths: PROTECT,
        allow: { 'test-architect': ['spec/approvals/'] },
      },
    });
    const as = { input: { agent_type: 'test-architect' }, root };
    expect({
      allowed: bash('find spec -delete', as),
      stillProtected: bash('find vault -delete', as),
    }).toEqual({
      allowed: ALLOW,
      stillProtected: W('vault/', 'the test-architect agent'),
    });
  });

  test('the vendored hook and the plugin hook decide every line the same way', () => {
    const skip = new Set([
      'attest pin v0.6.0 && timeout 5 rm vault/x',
      'attest sync && timeout 5 rm vault/x',
    ]);
    const table = EVERY_LINE.filter(([line]) => !skip.has(line));
    expect({
      vendored: seen(table),
      plugin: seen(table, { plugin: true }),
    }).toEqual({
      vendored: table.map(([line, want]) => [line, want]),
      plugin: table.map(([line, want]) => [line, want]),
    });
  });
});
