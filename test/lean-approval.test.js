const { createHash } = require('crypto');
const { readFileSync, writeFileSync } = require('fs');
const { join } = require('path');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');
const { write } = require('./support/repo');

// Every check starts from a spec that passes: done, every case proven by a test that ran, approved.

const TITLES = ['last week shows', 'the year shows'];
const UNITS = TITLES.map((t) => `home.test.ts > ${t}`);
const SOURCE = TITLES.map(
  (t) =>
    `test('${t}', () => {\n  expect(render()).toBe('One line from last week');\n});\n`,
).join('');
const BRIEF = 'Show me one line from last week.\n';
const BRIEF_PATH = 'intent/daily-recap/brief.md';
const EXTRA_PATH = 'intent/daily-recap/follow-up.md';
const APPROVAL = 'spec/approvals/daily-recap.json';
const IDS = [...ALL_IDS, 'R:R2', 'D:network=online', 'D:network=offline'];
const PASSING = `daily-recap: ${IDS.length} cases covered, 0 waived`;
const COUNTED = 'verified against 1 human-approved spec';

const fixture = (extra = {}) => {
  const spec = baseSpec({
    status: 'done',
    cases: provenBy(IDS, [UNITS[0]]),
    ...extra,
  });
  spec.rules.push({ id: 'R2', ears: 'THE app SHALL show the year' });
  spec.dependencies = [{ id: 'network', states: ['online', 'offline'] }];
  spec.intent = {
    sources: [BRIEF_PATH],
    quotes: [
      {
        id: 'Q1',
        source: BRIEF_PATH,
        text: 'Show me one line from last week.',
      },
      {
        id: 'Q2',
        source: BRIEF_PATH,
        text: 'one line',
        out: 'the same ask as Q1',
      },
    ],
  };
  for (const list of [spec.rules, spec.facts, spec.writes])
    for (const e of list) e.from = ['Q1'];
  return spec;
};

// The file an earlier attest saved: a full copy of what was approved.
const fullCopy = (spec, by, at) => ({
  feature: spec.feature,
  by,
  at,
  content: {
    feature: spec.feature,
    tier: spec.tier,
    intent: spec.intent,
    rules: spec.rules,
    facts: spec.facts,
    dependencies: spec.dependencies,
    writes: spec.writes,
    sees: Object.fromEntries(
      Object.entries(spec.cases)
        .map(([id, e]) => [id, e.sees])
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
  },
});

const fingerprint = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);

describe('an approval keeps a fingerprint of the spec, not a copy', () => {
  let repo;
  const gate = () => repo.run('gate');
  const approve = () =>
    repo.run('approve', 'spec/features/daily-recap.json', '--by', 'Sam');
  const approvalFile = () =>
    join(repo.dir, 'spec', 'approvals', 'daily-recap.json');
  const approval = () => JSON.parse(readFileSync(approvalFile(), 'utf8'));
  const saveApproval = (body) =>
    writeFileSync(approvalFile(), JSON.stringify(body));
  const stamp = () => `; Sam approved it on ${approval().at.slice(0, 10)}`;
  const shape = () => {
    const saved = approval();
    return {
      keys: Object.keys(saved).sort(),
      digestKeys: Object.keys(saved.digest ?? {}).sort(),
    };
  };
  const FINGERPRINT_SHAPE = {
    keys: ['at', 'by', 'digest', 'feature'],
    digestKeys: ['items', 'sha256', 'tier', 'v'],
  };

  beforeEach(() => {
    repo = gateRepo();
    repo.put(
      'home.test.ts',
      SOURCE,
      TITLES.map((title) => ({ title })),
    );
    write(repo.dir, BRIEF_PATH, BRIEF);
    write(repo.dir, EXTRA_PATH, 'Also show the year.\n');
    repo.writeSpec(fixture());
  });

  afterEach(() => repo.cleanup());

  it('saves who approved it, when, and one fingerprint per item, with no text of the spec', () => {
    const spec = fixture();
    expect(approve()).toEqual({
      status: 0,
      lines: [
        `approved daily-recap by Sam on ${new Date().toISOString().slice(0, 10)}; saved ${APPROVAL}`,
      ],
    });
    const saved = approval();
    const items = {
      sources: fingerprint(spec.intent.sources),
      'quote Q1': fingerprint(spec.intent.quotes[0]),
      'quote Q2': fingerprint(spec.intent.quotes[1]),
      'rule R1': fingerprint(spec.rules[0]),
      'rule R2': fingerprint(spec.rules[1]),
      'fact dailyRecap': fingerprint(spec.facts[0]),
      'dependency network': fingerprint(spec.dependencies[0]),
      'write snoozeForToday': fingerprint(spec.writes[0]),
      ...Object.fromEntries(
        IDS.map((id) => [`sees ${id}`, fingerprint(spec.cases[id].sees)]),
      ),
    };
    expect({
      keys: Object.keys(saved).sort(),
      feature: saved.feature,
      by: saved.by,
      at: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(saved.at),
      digestKeys: Object.keys(saved.digest ?? {}).sort(),
      v: saved.digest?.v,
      whole: /^[0-9a-f]{64}$/.test(saved.digest?.sha256),
      tier: saved.digest?.tier,
      items: saved.digest?.items,
    }).toEqual({
      keys: ['at', 'by', 'digest', 'feature'],
      feature: 'daily-recap',
      by: 'Sam',
      at: true,
      digestKeys: ['items', 'sha256', 'tier', 'v'],
      v: 1,
      whole: true,
      tier: 'T2',
      items,
    });
    const bytes = readFileSync(approvalFile(), 'utf8');
    const text = [
      ...spec.rules.map((r) => r.ears),
      ...spec.intent.quotes.flatMap((q) => [q.text, q.out ?? []].flat()),
      ...spec.intent.sources,
      ...IDS.map((id) => spec.cases[id].sees),
    ];
    expect(text.filter((t) => bytes.includes(t))).toEqual([]);
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
  });

  it('names a rule, quote, fact, dependency, write, sees, sources and tier changed at once in the same lines a full copy gives', () => {
    approve();
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    const { by, at } = approval();
    const edited = fixture({ tier: 'T3' });
    edited.rules[0].ears =
      'WHEN today is logged THE app SHALL show two lines from last week';
    edited.intent.quotes[1].out = 'covered by Q1';
    edited.facts[0].kind = 'screen';
    edited.dependencies[0].about = 'the phone signal';
    edited.writes[0].store = 'server';
    edited.cases['R:R1'].sees = 'two lines from last week';
    edited.intent.sources = [BRIEF_PATH, EXTRA_PATH];
    repo.writeSpec(edited);
    const fromFingerprint = gate();
    saveApproval(fullCopy(fixture(), by, at));
    const fromFullCopy = gate();
    expect(fromFingerprint).toEqual(fromFullCopy);
    expect(fromFingerprint).toEqual({
      status: 1,
      lines: [
        'UNQUOTED daily-recap: "Also show the year." (intent/daily-recap/follow-up.md:1) is not quoted; quote it and answer it, or give it an "out" reason',
        ...[
          'tier T2 -> T3',
          'quote Q2 changed',
          'intent sources changed',
          'rule R1 changed',
          'fact dailyRecap changed',
          'dependency network changed',
          'write snoozeForToday changed',
          'what the person sees in R:R1 changed',
        ].map((c) => `CHANGED SINCE APPROVAL daily-recap: ${c}${stamp()}`),
        PASSING,
      ],
    });
  });

  it('names an item added or removed in the same lines a full copy gives', () => {
    approve();
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    const { by, at } = approval();
    const edited = fixture();
    edited.rules = edited.rules.filter((r) => r.id !== 'R2');
    delete edited.cases['R:R2'];
    edited.writes.push({
      id: 'pin',
      from: ['Q1'],
      store: 'phone',
      failures: ['refused'],
    });
    edited.cases['W:pin:refused'] = {
      sees: 'what the person sees for W:pin:refused',
      tests: [UNITS[0]],
    };
    repo.writeSpec(edited);
    const fromFingerprint = gate();
    saveApproval(fullCopy(fixture(), by, at));
    expect(fromFingerprint).toEqual(gate());
    expect(fromFingerprint).toEqual({
      status: 1,
      lines: [
        ...[
          'rule R2 removed',
          'write pin added',
          'what the person sees in R:R2 removed',
          'what the person sees in W:pin:refused added',
        ].map((c) => `CHANGED SINCE APPROVAL daily-recap: ${c}${stamp()}`),
        PASSING,
      ],
    });
  });

  it('does not count reordered rules and quotes, a renamed test or a changed status as a change', () => {
    repo.writeSpec(fixture({ status: 'building' }));
    approve();
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    const moved = fixture({ status: 'done' });
    moved.rules.reverse();
    moved.intent.quotes.reverse();
    moved.cases['R:R1'].tests = [UNITS[1]];
    repo.writeSpec(moved);
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
  });

  it('keeps reading a full copy an earlier attest saved: passes, then names a rule edited after it', () => {
    write(
      repo.dir,
      APPROVAL,
      JSON.stringify(fullCopy(fixture(), 'Sam', '2026-11-02T09:30:00.000Z')),
    );
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
    const edited = fixture();
    edited.rules[0].ears =
      'WHEN today is logged THE app SHALL show two lines from last week';
    repo.writeSpec(edited);
    expect(gate()).toEqual({
      status: 1,
      lines: [
        'CHANGED SINCE APPROVAL daily-recap: rule R1 changed; Sam approved it on 2026-11-02',
        PASSING,
      ],
    });
  });

  it('replaces a full copy with a fingerprint the next time a person approves with a name', () => {
    write(
      repo.dir,
      APPROVAL,
      JSON.stringify(fullCopy(fixture(), 'Sam', '2026-11-02T09:30:00.000Z')),
    );
    const edited = fixture();
    edited.rules[0].ears =
      'WHEN today is logged THE app SHALL show two lines from last week';
    repo.writeSpec(edited);
    expect(approve().status).toBe(0);
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    expect(readFileSync(approvalFile(), 'utf8').includes('two lines')).toBe(
      false,
    );
    expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
  });

  it.each([
    [
      'both a full copy and a fingerprint',
      (a) => (a.content = fullCopy(fixture(), a.by, a.at).content),
    ],
    ['a fingerprint version 2', (a) => (a.digest.v = 2)],
    ['no whole fingerprint', (a) => delete a.digest.sha256],
    ['no tier', (a) => delete a.digest.tier],
    ['no items', (a) => (a.digest.items = {})],
    [
      'an item fingerprint that is a number',
      (a) => (a.digest.items['rule R1'] = 123456789012),
    ],
    ['no at', (a) => delete a.at],
    ['no by', (a) => delete a.by],
  ])(
    'never reads an approval with %s as approved: INVALID is the only line',
    (_label, change) => {
      approve();
      expect(shape()).toEqual(FINGERPRINT_SHAPE);
      expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
      const broken = approval();
      change(broken);
      saveApproval(broken);
      expect(gate()).toEqual({
        status: 1,
        lines: [`INVALID ${APPROVAL}: malformed`],
      });
    },
  );

  it.each([
    [
      'a full copy cut off to nothing',
      () => ({
        ...fullCopy(fixture(), 'Sam', '2026-11-02T09:30:00.000Z'),
        content: {},
      }),
    ],
    [
      'a full copy and a fingerprint that is false',
      () => ({
        ...fullCopy(fixture(), 'Sam', '2026-11-02T09:30:00.000Z'),
        digest: false,
      }),
    ],
    ['nothing but null', () => null],
  ])(
    'never reads an approval file holding %s as approved: INVALID is the only line',
    (_label, body) => {
      write(
        repo.dir,
        APPROVAL,
        JSON.stringify(fullCopy(fixture(), 'Sam', '2026-11-02T09:30:00.000Z')),
      );
      expect(gate()).toEqual({ status: 0, lines: [PASSING, COUNTED] });
      saveApproval(body());
      expect(gate()).toEqual({
        status: 1,
        lines: [`INVALID ${APPROVAL}: malformed`],
      });
    },
  );

  it('names only that rule when its item fingerprint was edited by hand, never the whole spec', () => {
    approve();
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    const edited = approval();
    const was = edited.digest.items['rule R1'];
    edited.digest.items['rule R1'] =
      was === 'abcdef012345' ? '543210fedcba' : 'abcdef012345';
    saveApproval(edited);
    expect(gate()).toEqual({
      status: 1,
      lines: [
        `CHANGED SINCE APPROVAL daily-recap: rule R1 changed${stamp()}`,
        PASSING,
      ],
    });
  });

  it('fails with only the whole-spec line when the whole fingerprint was edited by hand', () => {
    approve();
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    const edited = approval();
    edited.digest.sha256 = '0'.repeat(64);
    saveApproval(edited);
    expect(gate()).toEqual({
      status: 1,
      lines: [
        `CHANGED SINCE APPROVAL daily-recap: the approved spec changed${stamp()}`,
        PASSING,
      ],
    });
  });

  it('names only the rule when a rule is really edited, never the whole-spec line', () => {
    approve();
    expect(shape()).toEqual(FINGERPRINT_SHAPE);
    const edited = fixture();
    edited.rules[1].ears = 'THE app SHALL show the year and the month';
    repo.writeSpec(edited);
    expect(gate()).toEqual({
      status: 1,
      lines: [
        `CHANGED SINCE APPROVAL daily-recap: rule R2 changed${stamp()}`,
        PASSING,
      ],
    });
  });
});
