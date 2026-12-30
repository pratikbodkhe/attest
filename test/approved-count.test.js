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
const NO_COUNT_KEYS = ['ok', 'problems', 'specs'];
const ALPHA = 'alpha: 11 cases covered, 0 waived';
const BETA = 'beta: 11 cases covered, 0 waived';
const BETA_GRILLING = 'beta: grilling, 11 cases, 0 without a test';
const NOT_APPROVED = (feature) =>
  `NOT APPROVED ${feature}: a person approves the spec before it is built; show it with attest approve spec/features/${feature}.json`;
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
const json = (repo, order) => {
  const now = rawJson(repo, CLI, order);
  return { ...now, body: JSON.parse(now.stdout) };
};

const counts = (lines) => lines.filter((l) => l.startsWith('verified against'));

const expectCounted = (repo, lines) =>
  expect(gate(repo)).toEqual({ status: 0, lines });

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
    expectCounted(repo, [ALPHA, BETA, TWO]);
    expect(json(repo).body.approved).toBe(2);
    edit(repo, 'alpha', (s) => {
      s.status = 'done';
    });
    expectCounted(repo, [ALPHA, BETA, TWO]);
    expect(json(repo).body.approved).toBe(2);

    const one = repoWith(['alpha']);
    expectCounted(one, [ALPHA, ONE]);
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
    expect(gate(grilling)).toEqual({
      status: 0,
      lines: [ALPHA, BETA_GRILLING, ONE],
    });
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
    expect(now).toEqual({ status: 1, lines: ['UNCOVERED alpha R:R1'] });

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
    expect(merged).toEqual({
      status: 1,
      lines: [
        'draft: grilling, 11 cases, 0 without a test',
        'DRAFT draft: a merge needs every spec done, or still grilling and listed in drafts in attest.json',
      ],
    });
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
    expect(now).toEqual({
      status: 1,
      lines: [ALPHA, NOT_APPROVED('beta'), BETA],
    });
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
    expect(noneJson.stdout).toBe(
      `${JSON.stringify({
        ok: false,
        problems: [
          {
            code: 'NOT APPROVED',
            feature: 'alpha',
            id: null,
            ref: null,
            line: NOT_APPROVED('alpha'),
          },
        ],
        specs: [
          {
            feature: 'alpha',
            status: 'building',
            cases: 11,
            proven: 11,
            waived: 0,
          },
        ],
      })}\n`,
    );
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
    const at = JSON.parse(
      readFileSync(join(repo.dir, approvalFile('alpha')), 'utf8'),
    ).at;
    const spec = (feature) => ({
      feature,
      status: 'building',
      cases: 11,
      proven: 11,
      waived: 0,
    });
    const asks = (id, text, quotes = []) => ({
      id,
      asks: text,
      quotes,
      sees: `what the person sees for ${id}`,
      waiver: null,
      tests: [
        {
          ref: 'home.test.ts > last week shows',
          ok: true,
          status: 'passed, 1 check',
          evidence: [],
        },
      ],
      judge: { state: 'missing', reason: null },
      problems: [],
    });
    const Q = ['Show me one line from last week.'];
    const report = {
      feature: 'alpha',
      status: 'building',
      sources: ['intent/alpha/brief.md'],
      request: { quoted: 1, total: 1, unread: [] },
      out: [],
      background: [],
      approval: { by: 'Sam', at },
      problems: [],
      cases: [
        asks(
          'R:R1',
          'WHEN today is logged THE app SHALL show one line from last week',
          Q,
        ),
        asks(
          'F:dailyRecap@home:loaded',
          'dailyRecap in the loaded state on home',
          Q,
        ),
        asks(
          'F:dailyRecap@home:failed',
          'dailyRecap in the failed state on home',
          Q,
        ),
        asks(
          'W:snoozeForToday:refused',
          'saving snoozeForToday fails with refused',
          Q,
        ),
        asks(
          'X:unknown-state',
          'What does the person see while a value has not loaded or failed?',
        ),
        asks('X:two-writers', 'What happens when two phones save at once?'),
        asks('X:offline-interrupted', 'q'),
        asks('X:many-screens', 'q'),
        asks('X:day-boundary', 'q'),
        asks('X:release-config', 'q'),
        asks('X:not-stored', 'q'),
      ],
    };
    const judge = (feature) => ({
      id: { alpha: 'fbdd740a', beta: '339ecc9e' }[feature],
      feature,
      who: 'fresh-agent',
      line: `run the test-judge agent: 11 cases to judge (attest judge --feature ${feature})`,
      more: 0,
    });
    const out = (...args) => {
      const r = spawnSync('node', [CLI, ...args, '--root', repo.dir], {
        encoding: 'utf8',
      });
      return { status: r.status, stdout: r.stdout };
    };
    const withoutCount = () => {
      const body = JSON.parse(out('gate', '--json').stdout);
      delete body.approved;
      return `${JSON.stringify(body)}\n`;
    };

    expect(gate(repo)).toEqual({ status: 0, lines: [ALPHA, BETA, TWO] });
    expect(withoutCount()).toBe(
      `${JSON.stringify({ ok: true, problems: [], specs: [spec('alpha'), spec('beta')] })}\n`,
    );
    expect(out('report', specFile('alpha'), '--json')).toEqual({
      status: 0,
      stdout: `${JSON.stringify(report)}\n`,
    });
    writeFileSync(join(repo.dir, 'attest.json'), '{}\n');
    expect(out('next', '--json')).toEqual({
      status: 0,
      stdout: `${JSON.stringify({ schema: 1, enrolled: true, steps: [judge('alpha'), judge('beta')] })}\n`,
    });

    edit(repo, 'beta', SHOWS_TWO);
    const changed = `CHANGED SINCE APPROVAL beta: rule R1 changed; Sam approved it on ${at.slice(0, 10)}`;
    expect(gate(repo)).toEqual({ status: 1, lines: [ALPHA, changed, BETA] });
    expect(withoutCount()).toBe(
      `${JSON.stringify({
        ok: false,
        problems: [
          {
            code: 'CHANGED SINCE APPROVAL',
            feature: 'beta',
            id: null,
            ref: null,
            line: changed,
          },
        ],
        specs: [spec('alpha'), spec('beta')],
      })}\n`,
    );
    expect(out('report', specFile('alpha'), '--json').stdout).toBe(
      `${JSON.stringify(report)}\n`,
    );
    expect(out('next', '--json').stdout).toBe(
      `${JSON.stringify({
        schema: 1,
        enrolled: true,
        steps: [
          judge('alpha'),
          {
            id: 'ad0a8927',
            feature: 'beta',
            who: 'person',
            line: 'the spec changed since it was approved (rule R1 changed); show it with attest approve spec/features/beta.json and ask the person to approve again',
            more: 0,
          },
        ],
      })}\n`,
    );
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
    expect(now).toEqual({
      status: 1,
      lines: ['NO RECEIPTS: run npm test first'],
    });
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
