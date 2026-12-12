// spec/features/pin-bash.json: while attest.json holds a pin, no Bash command may change it.
// Every case runs the hook file as Claude Code does and compares the whole decision. The
// zero-change expectations are written out below, recorded once from the guard of git blob
// 2fd3d2600b107f741dc98ec51a4df5459f014578, so no run needs git history.
const {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { REPO, write } = require('./support/repo');
const { run, ALLOW, deny } = require('./support/guard');

jest.setTimeout(300000);

const COMMIT = 'a'.repeat(40);
const PIN = { tag: 'v0.5.0', commit: COMMIT };
const ALLOW_MAIN = { main: ['attest.json'] };

const roots = [];
const makeRoot = (attest) => {
  const root = mkdtempSync(join(tmpdir(), 'pin-bash-'));
  roots.push(root);
  write(
    root,
    'attest.json',
    typeof attest === 'string' ? attest : JSON.stringify(attest),
  );
  for (const file of ['src/a.js', '.github/ci.yml', 'vault/r.json', 'x.js'])
    write(root, file, '{}\n');
  symlinkSync('attest.json', join(root, 'l.json'));
  return root;
};
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const pinned = (extra = {}) =>
  makeRoot({ pin: PIN, protect: { allow: ALLOW_MAIN }, ...extra });

// ---------- reasons ----------
const SENTENCE =
  ' This command names it, and the guard cannot tell that it only reads it. To read it, use cat, head, tail, grep, rg, jq or git show.';
const pinReason = (who = 'this session') =>
  `attest guard: attest.json is where the attest pin lives, so ${who} may change it only with Edit or Write, which leave the pin to a person; a shell command could add or move the pin.`;
const P = deny(pinReason());
const N = deny(pinReason() + SENTENCE);
const PIN_MOVE =
  'Only a person changes the attest version. A person runs: npx -y github:pratikbodkhe/attest pin v0.6.0';

// Today's decisions, written out as the guard of blob 2fd3d26 gives them.
const TODAY_WRITE_MAIN = deny(
  'attest guard: attest.json is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.',
);
const TODAY_NAMED_MAIN = deny(
  'attest guard: attest.json is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json. This command names it, and the guard cannot tell that it only reads it. To read it, use cat, head, tail, grep, rg, jq or git show.',
);
const TODAY_WRITE_AGENT = deny(
  'attest guard: attest.json is protected, so the test-architect agent may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.',
);
const TODAY_NAMED_AGENT = deny(
  'attest guard: attest.json is protected, so the test-architect agent may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json. This command names it, and the guard cannot tell that it only reads it. To read it, use cat, head, tail, grep, rg, jq or git show.',
);
const TODAY_WRITE_AGENT_GITHUB = deny(
  'attest guard: .github/ is protected, so the test-architect agent may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.',
);
const TODAY_WRITE_GITHUB = deny(
  'attest guard: .github/ is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.',
);
const TODAY_WRITE_GITHUB_CI = deny(
  'attest guard: .github/ci.yml is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.',
);
const TODAY_WRITE_AGENT_GITHUB_CI = deny(
  'attest guard: .github/ci.yml is protected, so the test-architect agent may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.',
);
const TODAY_PIN_MOVE = deny(PIN_MOVE);
const TODAY_PIN_DROP = deny(PIN_MOVE.replace('v0.6.0', '<tag>'));

const bash = (root, command, opts = {}) =>
  run(
    root,
    { tool_name: 'Bash', tool_input: { command }, ...opts.input },
    opts,
  );
const seen = (root, table, opts) =>
  table.map(([line]) => [line, bash(root, line, opts)]);
const check = (root, table, opts) =>
  expect(seen(root, table, opts)).toEqual(table);
const rows = (want, ...lines) => lines.map((line) => [line, want]);

// ---------- the lines of R:pin-as-protected, shared with the plugin comparison ----------
const WRITES = rows(
  P,
  "echo '{}' > attest.json",
  "sed -i '' s/v0.5.0/v0.6.0/ attest.json",
  'cp /tmp/a.json attest.json',
  'mv /tmp/a.json attest.json',
  'tee attest.json < /tmp/a.json',
  'perl -pi -e s/v0.5/v0.6/ attest.json',
  'git checkout main -- attest.json',
  `node -e "require('fs').writeFileSync('attest.json','{}')"`,
  `jq '.pin={tag:"v0.1.0"}' attest.json > /tmp/a.json && mv /tmp/a.json attest.json`,
);
const NAMED = rows(
  N,
  'node x.js attest.json',
  'python3 x.py attest.json',
  "awk '{print}' attest.json",
  'cat attest.json | node x.js',
  `node -e "console.log(require('./attest.json').pin)"`,
);
const VOIDED = rows(
  N,
  'cat attest.json; timeout 5 true',
  'FOO=1 cat attest.json',
  'cat attest.json && true',
);
const ORDER = [
  [
    "attest pin v0.6.0 && echo '{}' > attest.json",
    deny(
      'Only a person changes the attest version. A person runs: npx -y github:pratikbodkhe/attest pin v0.6.0',
    ),
  ],
  ["echo x > .github/x; echo '{}' > attest.json", TODAY_WRITE_GITHUB],
  ["node x.js .github; echo '{}' > attest.json", P],
  ['node x.js .github attest.json', N],
];
const LEAVES_OUT = { pin: PIN, protect: { paths: ['vault/'] } };
const LEFT_OUT = [
  ["echo '{}' > attest.json", P],
  ['node x.js vault attest.json', N],
  ['cat attest.json', ALLOW],
];
const AGENT_LINES = (who) => [
  ["echo '{}' > attest.json", deny(pinReason(who))],
  ['node x.js attest.json', deny(pinReason(who) + SENTENCE)],
];

describe('R:pin-as-protected', () => {
  test('attest.json keeps its place among the protected paths, or comes first when they do not hold it', () => {
    const named = (path) =>
      deny(
        `attest guard: ${path} is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.${SENTENCE}`,
      );
    const held = makeRoot({
      pin: PIN,
      protect: {
        paths: ['vault/', 'attest.json', '.github/'],
        allow: ALLOW_MAIN,
      },
    });
    check(held, [
      ['node x.js vault attest.json', named('vault/')],
      ['node x.js attest.json .github', N],
      ['node x.js .github attest.json', N],
    ]);
    const missing = makeRoot({
      pin: PIN,
      protect: { paths: ['vault/', '.github/'] },
    });
    check(missing, [['node x.js vault attest.json', N]]);
  });

  test('with a pin and attest.json under protect.allow, a redirect, sed -i, cp, mv, tee, perl -i, git checkout or inline code that writes attest.json is denied with the pin reason', () => {
    check(pinned(), WRITES);
  });

  test('with a pin and attest.json under protect.allow, a script or interpreter that names attest.json is denied with the pin reason and the named sentence', () => {
    check(pinned(), NAMED);
  });

  test('a read on a line that a command voids is denied with the pin reason and the named sentence', () => {
    check(pinned(), VOIDED);
  });

  test("attest pin keeps its message, and a write to attest.json takes the write reason's place in the order of messages", () => {
    check(pinned(), ORDER);
  });

  test('the pin reason names this session and points to Edit or Write', () => {
    expect(bash(pinned(), "echo '{}' > attest.json")).toEqual({
      status: 0,
      output: {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason:
            'attest guard: attest.json is where the attest pin lives, so this session may change it only with Edit or Write, which leave the pin to a person; a shell command could add or move the pin.',
        },
      },
    });
    const beside = makeRoot({ protect: { allow: ALLOW_MAIN } });
    write(beside, 'tools/attest/VERSION', 'v0.5.0\n');
    check(beside, [["echo '{}' > attest.json", P]]);
  });

  test("a named agent's pin reason names that agent, as the vendored hook and as the plugin hook", () => {
    const root = pinned({
      protect: { allow: { 'test-architect': ['attest.json'] } },
    });
    const agent = { input: { agent_type: 'test-architect' } };
    const pluginRoot = pinned({
      protect: { allow: { 'attest:test-architect': ['attest.json'] } },
    });
    const pluginAgent = {
      input: { agent_type: 'attest:test-architect' },
      plugin: true,
    };
    expect({
      vendored: seen(root, AGENT_LINES('x'), agent),
      plugin: seen(pluginRoot, AGENT_LINES('x'), pluginAgent),
    }).toEqual({
      vendored: AGENT_LINES('the test-architect agent'),
      plugin: AGENT_LINES('the attest:test-architect agent'),
    });
  });

  test('the pin reason neither repeats the pin message nor tells the agent to list attest.json under protect.allow', () => {
    const reasons = [...WRITES, ...NAMED, ...VOIDED].map(
      ([line]) =>
        bash(pinned(), line).output?.hookSpecificOutput
          ?.permissionDecisionReason,
    );
    expect(reasons).toEqual(
      [...WRITES, ...NAMED, ...VOIDED].map(([, want]) =>
        want === P ? pinReason() : pinReason() + SENTENCE,
      ),
    );
    for (const reason of reasons) {
      expect(reason).not.toContain('Only a person changes the attest version');
      expect(reason).not.toContain('lists it under protect.allow');
    }
  });

  test('protect.paths that leaves attest.json out still guards it, and attest.json comes first', () => {
    check(makeRoot(LEAVES_OUT), LEFT_OUT);
  });
});

// ---------- R:zero-change: each expectation below is today's decision, written out ----------
const READ_LINES = rows(
  ALLOW,
  'cat attest.json',
  'jq .pin attest.json',
  'sed -n 1,20p attest.json',
  'git diff attest.json',
  'git show HEAD:attest.json',
  'git add attest.json',
  'git commit -m "move attest.json pin"',
  'cp attest.json /tmp/a.json',
  'cat attest.json && npm test',
  'npm test',
);

const READ_TEMPLATES = [
  'cat attest.json',
  'head -5 attest.json',
  'tail attest.json',
  'grep pin attest.json',
  'rg pin attest.json',
  'jq .pin attest.json',
  'ls attest.json',
  'wc -l attest.json',
  'stat attest.json',
  'sha256sum attest.json',
  'file attest.json',
  'diff attest.json x.js',
  'git show HEAD:attest.json',
  'git diff attest.json',
  'git status attest.json',
  'git add attest.json',
  'git log -- attest.json',
  'cp attest.json /tmp/a.json',
  'sed -n 1,5p attest.json',
  'echo attest.json',
];
const WRITE_TEMPLATES = [
  ["echo '{}' > attest.json", TODAY_WRITE_AGENT],
  ['sed -i s/a/b/ attest.json', TODAY_WRITE_AGENT],
  ['cp x.js attest.json', TODAY_WRITE_AGENT],
  ['mv x.js attest.json', TODAY_WRITE_AGENT],
  ['tee attest.json < x.js', TODAY_WRITE_AGENT],
  ['perl -pi -e s/a/b/ attest.json', TODAY_WRITE_AGENT],
  ['git checkout main -- attest.json', TODAY_WRITE_AGENT],
  ['node x.js attest.json', TODAY_NAMED_AGENT],
  ['python3 x.py attest.json', TODAY_NAMED_AGENT],
  ['rm attest.json', TODAY_WRITE_AGENT],
  ['truncate -s0 attest.json', TODAY_WRITE_AGENT],
  ['dd of=attest.json', TODAY_WRITE_AGENT],
  ["echo '{}' >> attest.json", TODAY_WRITE_AGENT],
  ['touch attest.json', TODAY_WRITE_AGENT],
  ['ln -sf x.js attest.json', TODAY_WRITE_AGENT],
  ['curl -o attest.json http://x', TODAY_WRITE_AGENT],
  ["echo '{}' > .github/x", TODAY_WRITE_AGENT_GITHUB],
  ['rm -rf .github', TODAY_WRITE_AGENT_GITHUB],
  ['cp x.js .github/ci.yml', TODAY_WRITE_AGENT_GITHUB],
  ['tee .github/ci.yml < x.js', TODAY_WRITE_AGENT_GITHUB],
];
const PREFIXES = ['', 'cd . && ', 'true; ', 'echo go && ', 'FOO=1 '];
const SUFFIXES = ['', ' && true', '; echo done', ' || true', ' 2>&1'];
const generate = (templates, prefixes = PREFIXES, suffixes = SUFFIXES) =>
  prefixes.flatMap((pre) =>
    suffixes.flatMap((post) =>
      templates.map((t) => {
        const [line, want] = Array.isArray(t) ? t : [t, ALLOW];
        return [`${pre}${line}${post}`, want];
      }),
    ),
  );

describe('R:zero-change', () => {
  test("with a pin, lines that only read attest.json get today's decision, byte for byte", () => {
    check(pinned(), READ_LINES);
  });

  test("without a pin, writes to attest.json under protect.allow get today's decision, byte for byte", () => {
    const root = makeRoot({ protect: { allow: ALLOW_MAIN } });
    check(root, [
      ...rows(P, "echo '{}' > attest.json", "sed -i '' s/v1/v2/ attest.json"),
      ...rows(N, 'node x.js attest.json'),
    ]);
  });

  test("where the acting agent's protect.allow leaves attest.json out, or the protected paths do, the decision is today's", () => {
    const other = pinned({
      protect: { allow: { 'test-architect': ['attest.json'] } },
    });
    check(other, [
      ["echo '{}' > attest.json", TODAY_WRITE_MAIN],
      ['node x.js attest.json', TODAY_NAMED_MAIN],
    ]);
    const agent = { input: { agent_type: 'test-architect' } };
    check(pinned(), [["echo '{}' > attest.json", TODAY_WRITE_AGENT]], agent);
    const free = makeRoot({ protect: { paths: ['vault/'] } });
    check(free, [
      ["echo '{}' > attest.json", P],
      ['node x.js attest.json', N],
    ]);
  });

  test("generated read-only lines with a pin, and generated writes from an agent protect.allow does not list, get today's decision, byte for byte", () => {
    const reads = generate(
      READ_TEMPLATES,
      ['', 'cd . && ', 'echo go && ', 'npm test && ', 'TMPDIR=/tmp '],
      ['', ' && echo ok', '; echo done', ' || echo no', ' 2>&1'],
    );
    const writes = generate(WRITE_TEMPLATES);
    expect(reads).toHaveLength(500);
    expect(writes).toHaveLength(500);
    check(pinned(), reads);
    check(makeRoot({ protect: { allow: ALLOW_MAIN } }), writes, {
      input: { agent_type: 'test-architect' },
    });
  });

  test("Edit, Write, MultiEdit and NotebookEdit of attest.json get today's decision, byte for byte", () => {
    const root = pinned();
    const edit = (file, old = 'a', now = 'b') => ({
      tool_name: 'Edit',
      tool_input: { file_path: file, old_string: old, new_string: now },
    });
    const put = (file, content = '{}') => ({
      tool_name: 'Write',
      tool_input: { file_path: file, content },
    });
    const multi = (file, old = 'a', now = 'b') => ({
      tool_name: 'MultiEdit',
      tool_input: {
        file_path: file,
        edits: [{ old_string: old, new_string: now }],
      },
    });
    const notebook = (file) => ({
      tool_name: 'NotebookEdit',
      tool_input: { notebook_path: file },
    });
    const allow = ['["attest.json"]', '["attest.json","x"]'];
    const tag = ['"tag":"v0.5.0"', '"tag":"v0.6.0"'];
    const dropped = JSON.stringify({ protect: { allow: ALLOW_MAIN } });
    const table = (main) => [
      [edit('src/a.js'), ALLOW],
      [
        edit('.github/ci.yml'),
        main ? TODAY_WRITE_GITHUB_CI : TODAY_WRITE_AGENT_GITHUB_CI,
      ],
      [edit('attest.json', ...allow), main ? ALLOW : TODAY_WRITE_AGENT],
      [put('attest.json', dropped), TODAY_PIN_DROP],
      [edit('attest.json', ...tag), TODAY_PIN_MOVE],
      [multi('attest.json', ...tag), TODAY_PIN_MOVE],
      [multi('attest.json', ...allow), main ? ALLOW : TODAY_WRITE_AGENT],
      [notebook('attest.json'), main ? ALLOW : TODAY_WRITE_AGENT],
    ];
    const got = [];
    const want = [];
    for (const agent of [undefined, 'test-architect'])
      for (const plugin of [false, true])
        for (const [event, expected] of table(!agent)) {
          got.push([
            event,
            agent,
            plugin,
            run(
              root,
              { ...event, ...(agent ? { agent_type: agent } : {}) },
              { plugin },
            ),
          ]);
          want.push([event, agent, plugin, expected]);
        }
    expect(got).toEqual(want);
  });
});

describe('R:pin-documented', () => {
  test('docs/trust.md says Bash cannot change attest.json with or without a pin, even where protect.allow lists it', () => {
    const doc = readFileSync(join(REPO, 'docs', 'trust.md'), 'utf8');
    const start = doc.indexOf('### attest-guard.mjs');
    const section = doc.slice(start, doc.indexOf('\n### ', start + 1));
    const lines = section.split('\n');
    expect({
      pinLine: lines.includes(
        "- With or without a pin in `attest.json`, no Bash command may change `attest.json`, whatever `protect` says. An agent that `protect.allow` lets change it does so with Edit, Write or MultiEdit, which refuse adding, moving or dropping the pin, so only a person's `attest pin` sets it. CI catches a pin moved to a changed copy or to an older release, not one moved to another real release, nor a first pin set to an old release.",
      ),
      rail: lines.includes(
        'The guard is a safety rail, not a sandbox. The gate and CI make the decision.',
      ),
    }).toEqual({ pinLine: true, rail: true });
  });
});

describe('X:stale-proof', () => {
  test('adding or removing the pin, or the protect.allow entry, applies to the very next command', () => {
    const root = makeRoot({ protect: { allow: ALLOW_MAIN } });
    const line = "sed -i '' s/a/b/ attest.json";
    const set = (attest) =>
      writeFileSync(join(root, 'attest.json'), JSON.stringify(attest));
    const steps = [];
    steps.push(bash(root, line));
    set({ pin: PIN, protect: { allow: ALLOW_MAIN } });
    steps.push(bash(root, line));
    set({ protect: { allow: ALLOW_MAIN } });
    steps.push(bash(root, line));
    set({ protect: { allow: { main: [] } } });
    steps.push(bash(root, line));
    expect(steps).toEqual([P, P, P, TODAY_WRITE_MAIN]);
  });

  test('with ATTEST_GUARD=off every line in this spec passes', () => {
    const off = { env: { ATTEST_GUARD: 'off' } };
    const all = [...WRITES, ...NAMED, ...VOIDED, ...ORDER];
    check(
      pinned(),
      all.map(([line]) => [line, ALLOW]),
      off,
    );
    check(
      makeRoot(LEAVES_OUT),
      LEFT_OUT.map(([line]) => [line, ALLOW]),
      off,
    );
  });
});

describe('X:hostile-input', () => {
  const LINE = "echo '{}' > attest.json";
  const attestWith = (pin) => ({ pin, protect: { allow: ALLOW_MAIN } });

  test('any value under the top-level pin key counts as a pin, and a PIN key or a nested pin does not', () => {
    const counts = [null, 'v0.5.0', [], {}].map((pin) =>
      bash(makeRoot(attestWith(pin)), LINE),
    );
    const noPin = [
      { PIN: PIN, protect: { allow: ALLOW_MAIN } },
      { x: { pin: PIN }, protect: { allow: ALLOW_MAIN } },
      { protect: { allow: ALLOW_MAIN } },
    ].map((attest) => bash(makeRoot(attest), LINE));
    expect({ counts, noPin }).toEqual({
      counts: [P, P, P, P],
      noPin: [P, P, P],
    });
  });

  test("a broken or empty attest.json keeps today's write reason", () => {
    expect(
      ['{"pin": ', '', 'not json', '[]', 'null', '7'].map((text) =>
        bash(makeRoot(text), LINE),
      ),
    ).toEqual(Array(6).fill(TODAY_WRITE_MAIN));
  });

  test("a protect.allow entry that is not the exact text attest.json in a list keeps today's write reason", () => {
    const got = ['attest.json', ['./attest.json'], ['ATTEST.JSON']].map(
      (main) =>
        bash(makeRoot({ pin: PIN, protect: { allow: { main } } }), LINE),
    );
    expect(got).toEqual([TODAY_WRITE_MAIN, TODAY_WRITE_MAIN, TODAY_WRITE_MAIN]);
  });

  test('a very long line that writes attest.json is denied within 5 seconds', () => {
    const line = `echo ${'a'.repeat(100000 - 30)} > attest.json`;
    const started = Date.now();
    const got = bash(pinned(), line);
    expect({ got, fast: Date.now() - started < 5000 }).toEqual({
      got: P,
      fast: true,
    });
  });
});

describe('X:partial-run', () => {
  test('a line cut after an operator or inside a heredoc is judged as written', () => {
    check(pinned(), [
      ["sed -i '' s/v1/v2/ attest.json &&", P],
      ["echo '{}' > attest.json |", P],
      ["node <<'EOF'\nrequire('fs').writeFileSync('attest.json','{}')", N],
    ]);
    check(makeRoot('{"protect": {"allow"'), [
      ["echo '{}' > attest.json", TODAY_WRITE_MAIN],
    ]);
  });
});

describe('X:elsewhere', () => {
  test('from a subfolder, in another letter case, with options in any order or through a link, a write to attest.json gets the pin reason', () => {
    const root = pinned();
    const from = { input: { cwd: join(root, 'src') } };
    check(root, [["echo '{}' > ../attest.json", P]], from);
    check(root, rows(P, 'sed s/v1/v2/ -i ATTEST.json'));
    check(root, rows(N, 'node x.js l.json'));
  });

  test('the vendored hook and the plugin hook decide every line the same way', () => {
    const table = [...WRITES, ...NAMED, ...VOIDED, ...ORDER.slice(1)];
    const root = pinned();
    expect({
      vendored: seen(root, table),
      plugin: seen(root, table, { plugin: true }),
    }).toEqual({ vendored: table, plugin: table });
  });
});
