const { spawnSync } = require('child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');
const { CLI, REPO, runCli, write } = require('./support/repo');

const TITLE = 'last week shows';
const UNIT = `home.test.ts > ${TITLE}`;
const SOURCE = `test('${TITLE}', () => {\n  expect(render()).toBe('One line from last week');\n});\n`;
const BRIEF = 'Show me one line from last week.\n';
const BASE_COMMIT = '39f49145c9a840d960ef025ea8f96e81196c681c';
const NO_COUNT_KEYS = ['ok', 'problems', 'specs'];
const ONE = 'verified against 1 human-approved spec';
const TWO = 'verified against 2 human-approved specs';
const DOC_LINE =
  'verified against <N> human-approved specs: how many specs match an approval on file, shown when at least one does. attest records the name given to attest approve and cannot tell who typed it.';
const A_FINGERPRINT = {
  v: 1,
  tier: 'T2',
  sha256: 'a'.repeat(64),
  items: { 'rule R1': 'a'.repeat(12) },
};

// The attest as it was before this change: what main holds, run on the same repo.
let before;
beforeAll(() => {
  const dir = mkdtempSync(
    join(process.env.TMPDIR ?? tmpdir(), 'attest-before-'),
  );
  const found = spawnSync(
    'git',
    ['cat-file', '-e', `${BASE_COMMIT}^{commit}`],
    {
      cwd: REPO,
    },
  );
  if (found.status !== 0)
    throw new Error(`the attest of commit ${BASE_COMMIT} is missing`);
  const archive = spawnSync(
    'git',
    [
      'archive',
      BASE_COMMIT,
      'cli.mjs',
      'core',
      'adapters',
      'defaults',
      'claude',
      'package.json',
    ],
    { cwd: REPO, maxBuffer: 1 << 28 },
  );
  if (archive.status !== 0) throw new Error(`git archive: ${archive.stderr}`);
  const untar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout });
  if (untar.status !== 0) throw new Error(`tar: ${untar.stderr}`);
  before = { dir, cli: join(dir, 'cli.mjs') };
});
afterAll(() => rmSync(before.dir, { recursive: true, force: true }));

const spec = (feature, extra = {}) => {
  const brief = `intent/${feature}/brief.md`;
  const s = baseSpec({
    feature,
    status: 'building',
    cases: provenBy(ALL_IDS, [UNIT]),
    intent: {
      sources: [brief],
      quotes: [
        { id: 'Q1', source: brief, text: 'Show me one line from last week.' },
      ],
    },
    ...extra,
  });
  for (const list of [s.rules, s.facts, s.writes])
    for (const e of list) if (s.intent) e.from = ['Q1'];
  return s;
};

const specFile = (feature) => `spec/features/${feature}.json`;
const approvalFile = (feature) => `spec/approvals/${feature}.json`;

// A repo whose tests ran, with each named feature a building spec with intent.
const repoWith = (features, { approved = features } = {}) => {
  const repo = gateRepo();
  repo.put('home.test.ts', SOURCE, [{ title: TITLE }]);
  for (const f of features) {
    write(repo.dir, `intent/${f}/brief.md`, BRIEF);
    repo.writeSpec(spec(f), `${f}.json`);
  }
  for (const f of approved)
    expect(repo.run('approve', specFile(f), '--by', 'Sam').status).toBe(0);
  return repo;
};

const rawJson = (repo, cli, order) => {
  const args =
    order === 'flag-last'
      ? [cli, 'gate', '--root', repo.dir, '--json']
      : [cli, 'gate', '--json', '--root', repo.dir];
  const out = spawnSync('node', args, { encoding: 'utf8' });
  return { status: out.status, stdout: out.stdout };
};

const gate = (repo, ...flags) => runCli(['gate', ...flags, '--root', repo.dir]);
const gateBefore = (repo, ...flags) =>
  runCli(['gate', ...flags, '--root', repo.dir], { cli: before.cli });

const json = (repo, order) => {
  const now = rawJson(repo, CLI, order);
  return { ...now, body: JSON.parse(now.stdout) };
};

const counts = (lines) => lines.filter((l) => l.startsWith('verified against'));

// What the gate printed before, with the new last line the only difference.
const expectCounted = (repo, line) => {
  const now = gate(repo);
  const old = gateBefore(repo);
  expect(old.status).toBe(0);
  expect(now).toEqual({ status: 0, lines: [...old.lines, line] });
};

const edit = (repo, feature, change) => {
  const s = spec(feature);
  change(s);
  repo.writeSpec(s, `${feature}.json`);
};
const SHOWS_TWO = (s) => {
  s.rules[0].ears =
    'WHEN today is logged THE app SHALL show two lines from last week';
};
const SHOWS_ONE = () => {};

describe('the gate says how many specs match an approval on file', () => {
  let repo;
  afterEach(() => repo?.cleanup());

  it('R:count-line: a passing gate ends with how many specs match an approval, in the right plural, on every kind of repo', () => {
    repo = repoWith(['alpha', 'beta']);
    expectCounted(repo, TWO);
    expect(json(repo).body.approved).toBe(2);
    edit(repo, 'alpha', (s) => {
      s.status = 'done';
    });
    expectCounted(repo, TWO);
    expect(json(repo).body.approved).toBe(2);

    const one = repoWith(['alpha']);
    expectCounted(one, ONE);
    one.cleanup();

    const done = gateRepo();
    done.put('home.test.ts', SOURCE, [{ title: TITLE }]);
    done.writeSpec(
      spec('plain', { status: 'done', intent: undefined }),
      'plain.json',
    );
    expect(gate(done)).toEqual({
      status: 0,
      lines: ['plain: 11 cases covered, 0 waived'],
    });
    done.cleanup();

    const empty = gateRepo();
    rmSync(join(empty.dir, 'spec', 'features'), { recursive: true });
    expect(gate(empty)).toEqual({
      status: 0,
      lines: ['no specs in spec/features'],
    });
    empty.cleanup();

    const grilling = repoWith(['alpha', 'beta']);
    edit(grilling, 'beta', (s) => {
      s.status = 'grilling';
    });
    const now = gate(grilling);
    const old = gateBefore(grilling);
    expect(now.status).toBe(0);
    expect(now.lines.slice(-1)).toEqual([ONE]);
    expect(now.lines.slice(0, -1)).toEqual(old.lines);
    expect(
      now.lines.filter((l) =>
        /^beta: grilling, \d+ cases, \d+ without a test$/.test(l),
      ),
    ).toHaveLength(1);
    expect(json(grilling).body.approved).toBe(1);
    grilling.cleanup();

    const all = readFileSync(join(REPO, 'docs', 'commands.md'), 'utf8');
    const from = all.indexOf('\n## Gate lines');
    expect(from).toBeGreaterThan(-1);
    const rest = all.slice(from + 1);
    const next = rest.indexOf('\n## ', 3);
    const section = (next === -1 ? rest : rest.slice(0, next)).split('\n');
    expect(section.filter((l) => l.includes(DOC_LINE))).toHaveLength(1);
  });

  it('R:no-line-on-fail: a gate with a problem prints no verified against line, whatever else it counts', () => {
    repo = repoWith(['alpha'], { approved: [] });
    const s = spec('alpha');
    delete s.cases['R:R1'].tests;
    repo.writeSpec(s, 'alpha.json');
    expect(repo.run('approve', specFile('alpha'), '--by', 'Sam').status).toBe(
      0,
    );
    const now = gate(repo);
    expect(now.status).toBe(1);
    expect(
      now.lines.filter((l) => l.startsWith('UNCOVERED alpha R:R1')),
    ).toHaveLength(1);
    expect(counts(now.lines)).toEqual([]);
    expect(now).toEqual(gateBefore(repo));

    const merge = gateRepo();
    merge.put('home.test.ts', SOURCE, [{ title: TITLE }]);
    merge.writeSpec(
      spec('draft', { status: 'grilling', intent: undefined }),
      'draft.json',
    );
    const merged = gate(merge, '--merge');
    expect(merged.status).toBe(1);
    expect(
      merged.lines.filter((l) => l.startsWith('DRAFT draft')),
    ).toHaveLength(1);
    expect(counts(merged.lines)).toEqual([]);
    expect(merged).toEqual(gateBefore(merge, '--merge'));
    merge.cleanup();
  });

  it('R:json-field: gate --json ends with approved, the same count as the text line, on a failing run too', () => {
    repo = repoWith(['alpha', 'beta']);
    const pass = json(repo);
    expect(Object.keys(pass.body)).toEqual([
      'ok',
      'problems',
      'specs',
      'approved',
    ]);
    expect(pass.body.ok).toBe(true);
    expect(pass.body.approved).toBe(2);
    expect(pass.stdout.trim().endsWith('"approved":2}')).toBe(true);
    expect(pass.stdout).not.toContain('verified against');

    edit(repo, 'beta', SHOWS_TWO);
    const fail = json(repo);
    expect(Object.keys(fail.body)).toEqual([
      'ok',
      'problems',
      'specs',
      'approved',
    ]);
    expect(fail.status).toBe(1);
    expect(fail.body.ok).toBe(false);
    expect(fail.body.approved).toBe(1);
    expect(counts(fail.body.problems.map((p) => p.line))).toEqual([]);
    expect(fail.stdout).not.toContain('verified against');

    const unapproved = repoWith(['alpha', 'beta'], { approved: ['alpha'] });
    const now = gate(unapproved);
    expect(now.status).toBe(1);
    expect(
      now.lines.filter(
        (l) =>
          l ===
          'NOT APPROVED beta: a person approves the spec before it is built; show it with attest approve spec/features/beta.json',
      ),
    ).toHaveLength(1);
    expect(counts(now.lines)).toEqual([]);
    expect(now).toEqual(gateBefore(unapproved));
    const body = json(unapproved);
    expect(Object.keys(body.body)).toEqual([
      'ok',
      'problems',
      'specs',
      'approved',
    ]);
    expect(body.body.approved).toBe(1);
    unapproved.cleanup();

    const none = repoWith(['alpha'], { approved: [] });
    const noneJson = json(none);
    expect(Object.keys(noneJson.body)).toEqual(NO_COUNT_KEYS);
    expect(noneJson.stdout).not.toContain('approved"');
    expect(noneJson.stdout).toBe(rawJson(none, before.cli).stdout);
    none.cleanup();

    const refused = JSON.parse(
      spawnSync(
        'node',
        [CLI, 'gate', '--json', '--mrege', '--root', repo.dir],
        {
          encoding: 'utf8',
        },
      ).stdout,
    );
    expect(refused.problems.map((p) => p.line)).toEqual([
      'UNKNOWN OPTION --mrege for gate',
    ]);
    expect(Object.keys(refused)).toEqual(NO_COUNT_KEYS);
  });

  it('R:lines-unchanged: every other line, gate --json without approved, report --json and next --json print what they printed before', () => {
    repo = repoWith(['alpha', 'beta']);
    const same = (args) => {
      const a = spawnSync('node', [CLI, ...args, '--root', repo.dir], {
        encoding: 'utf8',
      });
      const b = spawnSync('node', [before.cli, ...args, '--root', repo.dir], {
        encoding: 'utf8',
      });
      expect({ status: a.status, stdout: a.stdout }).toEqual({
        status: b.status,
        stdout: b.stdout,
      });
    };
    const check = () => {
      const now = gate(repo);
      const old = gateBefore(repo);
      expect(now.status).toBe(old.status);
      expect(now.lines).toEqual(
        old.status === 0 ? [...old.lines, TWO] : old.lines,
      );
      const rest = JSON.parse(rawJson(repo, CLI).stdout);
      delete rest.approved;
      expect(`${JSON.stringify(rest)}\n`).toBe(
        rawJson(repo, before.cli).stdout,
      );
      same(['report', specFile('alpha'), '--json']);
      same(['next', '--json']);
    };
    check();
    edit(repo, 'beta', SHOWS_TWO);
    check();
  });

  it('X:stale-proof: an edited approved rule lowers the count and drops the line; putting the text back restores both', () => {
    repo = repoWith(['alpha', 'beta']);
    expect(json(repo).body.approved).toBe(2);
    edit(repo, 'beta', SHOWS_TWO);
    expect(json(repo).body.approved).toBe(1);
    expect(counts(gate(repo).lines)).toEqual([]);
    edit(repo, 'beta', SHOWS_ONE);
    expect(json(repo).body.approved).toBe(2);
    expect(gate(repo).lines.slice(-1)).toEqual([TWO]);
  });

  it('X:hostile-input: an approval holding only null is INVALID and not counted; an approval with no spec is never counted', () => {
    repo = repoWith(['alpha', 'beta']);
    write(repo.dir, approvalFile('beta'), 'null');
    const bad = gate(repo);
    expect(bad.status).toBe(1);
    expect(
      bad.lines.filter(
        (l) => l === `INVALID ${approvalFile('beta')}: malformed`,
      ),
    ).toHaveLength(1);
    expect(counts(bad.lines)).toEqual([]);
    expect(json(repo).body.approved).toBe(1);

    const orphan = gateRepo();
    orphan.put('home.test.ts', SOURCE, [{ title: TITLE }]);
    write(
      orphan.dir,
      approvalFile('ghost'),
      JSON.stringify({
        feature: 'ghost',
        by: 'Sam',
        at: '2026-12-01T00:00:00.000Z',
        digest: A_FINGERPRINT,
      }),
    );
    expect(gate(orphan)).toEqual({
      status: 0,
      lines: ['no specs in spec/features'],
    });
    expect(Object.keys(json(orphan).body)).toEqual(NO_COUNT_KEYS);
    orphan.cleanup();
  });

  it('X:partial-run: with no test run yet the gate says NO RECEIPTS but still counts the approval in --json; a cut-off approval is not counted', () => {
    repo = repoWith(['alpha']);
    rmSync(repo.receiptsFile);
    const now = gate(repo);
    expect(now.status).toBe(1);
    expect(
      now.lines.filter((l) => l === 'NO RECEIPTS: run npm test first'),
    ).toHaveLength(1);
    expect(counts(now.lines)).toEqual([]);
    expect(now).toEqual(gateBefore(repo));
    expect(json(repo).body.approved).toBe(1);

    const file = join(repo.dir, approvalFile('alpha'));
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    saved.digest.items = {};
    writeFileSync(file, JSON.stringify(saved));
    const cut = gate(repo);
    expect(
      cut.lines.filter(
        (l) => l === `INVALID ${approvalFile('alpha')}: malformed`,
      ),
    ).toHaveLength(1);
    expect(counts(cut.lines)).toEqual([]);
    expect(Object.keys(json(repo).body)).toEqual(NO_COUNT_KEYS);
  });

  it('X:faked-proof: a hand-edited fingerprint and a hand-written approval on a spec with no intent are not counted', () => {
    repo = repoWith(['alpha', 'beta']);
    const file = join(repo.dir, approvalFile('beta'));
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    saved.digest.sha256 = 'f'.repeat(64);
    writeFileSync(file, JSON.stringify(saved));
    const bad = gate(repo);
    expect(bad.status).toBe(1);
    expect(
      bad.lines.filter(
        (l) =>
          l ===
          `CHANGED SINCE APPROVAL beta: the approved spec changed; Sam approved it on ${saved.at.slice(0, 10)}`,
      ),
    ).toHaveLength(1);
    expect(counts(bad.lines)).toEqual([]);
    expect(json(repo).body.approved).toBe(1);

    const plain = gateRepo();
    plain.put('home.test.ts', SOURCE, [{ title: TITLE }]);
    plain.writeSpec(
      spec('plain', { status: 'done', intent: undefined }),
      'plain.json',
    );
    write(
      plain.dir,
      approvalFile('plain'),
      JSON.stringify({
        feature: 'plain',
        by: 'Sam',
        at: '2026-12-01T00:00:00.000Z',
        digest: A_FINGERPRINT,
      }),
    );
    expect(gate(plain)).toEqual({
      status: 0,
      lines: ['plain: 11 cases covered, 0 waived'],
    });
    expect(Object.keys(json(plain).body)).toEqual(NO_COUNT_KEYS);
    plain.cleanup();
  });

  it('X:elsewhere: --root from another folder, with --json in either place, gives the same line and count', () => {
    repo = repoWith(['alpha', 'beta']);
    const elsewhere = mkdtempSync(
      join(process.env.TMPDIR ?? tmpdir(), 'attest-elsewhere-'),
    );
    try {
      const inside = runCli(['gate'], { cwd: repo.dir });
      const outside = runCli(['gate', '--root', repo.dir], { cwd: elsewhere });
      expect(outside.lines.slice(-1)).toEqual([TWO]);
      expect(outside).toEqual(inside);
      for (const order of ['flag-first', 'flag-last']) {
        const args =
          order === 'flag-first'
            ? [CLI, 'gate', '--json', '--root', repo.dir]
            : [CLI, 'gate', '--root', repo.dir, '--json'];
        const out = spawnSync('node', args, {
          cwd: elsewhere,
          encoding: 'utf8',
        });
        expect(JSON.parse(out.stdout).approved).toBe(2);
        expect(out.stdout).toBe(rawJson(repo, CLI, order).stdout);
      }
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
