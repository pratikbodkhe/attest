const { rmSync, writeFileSync } = require('fs');
const { join } = require('path');
const { git, gitRepo, runCli, write } = require('./support/repo');

const AXES = [
  { id: 'unknown-state', question: 'q' },
  { id: 'two-writers', question: 'q' },
];

const spec = (extra = {}) => ({
  feature: 'prices',
  tier: 'T3',
  status: 'grilling',
  rules: [
    { id: 'tax', ears: 'THE app SHALL add tax' },
    { id: 'round', ears: 'THE app SHALL round to cents' },
  ],
  cases: {},
  ...extra,
});

const map = (extra = {}) => ({
  feature: 'prices',
  requirements: [{ id: 'P-1' }, { id: 'P-2' }],
  cases: [
    { name: 'tax is dropped', requirement: 'P-1' },
    { name: 'rounding is dropped', requirement: 'P-2' },
  ],
  ...extra,
});

describe('gate --base names everything loosened since the base branch', () => {
  let dir;
  const put = (file, body) =>
    write(dir, file, typeof body === 'string' ? body : JSON.stringify(body));
  const run = (...args) => runCli(['gate', ...args], { cwd: dir });
  const weakened = (...args) =>
    run(...args).lines.filter((l) => /^(WEAKENED|BASE FAILED)/.test(l));

  beforeEach(() => {
    dir = gitRepo('attest-base-');
    put('attest.json', {
      recorders: ['test/a.js'],
      tree: { ignore: ['spec/', 'docs/', '.receipts/', '*.md'] },
      requireSabotage: ['T3'],
      signedReceipts: true,
    });
    put('spec/hostile-axes.json', AXES);
    put('spec/features/prices.json', spec({ status: 'done' }));
    put('spec/features/stock.json', spec({ feature: 'stock' }));
    put('sabotage/prices.json', map());
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('passes when nothing was loosened, and never flags a stronger spec', () => {
    put(
      'spec/features/prices.json',
      spec({
        status: 'done',
        tier: 'T4',
        rules: [...spec().rules, { id: 'fx', ears: 'THE app SHALL convert' }],
      }),
    );
    put(
      'sabotage/prices.json',
      map({ cases: [...map().cases, { name: 'new', requirement: 'P-1' }] }),
    );
    expect(weakened('--base', 'main')).toEqual([]);
  });

  it('names a status or tier lowered, a case removed, a new waiver and a spec deleted', () => {
    put(
      'spec/features/prices.json',
      spec({
        status: 'building',
        tier: 'T2',
        rules: [spec().rules[0]],
        cases: { 'R:tax': { waiver: { selector: 'src/a.ts#a', why: 'x' } } },
      }),
    );
    put('spec/hostile-axes.json', [AXES[0]]);
    git(dir, 'rm', '-q', 'spec/features/stock.json');
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED prices: status done -> building',
      'WEAKENED prices: tier T3 -> T2',
      'WEAKENED prices R:round: case removed',
      'WEAKENED prices X:two-writers: case removed',
      'WEAKENED prices R:tax: newly waived',
      'WEAKENED stock: spec removed',
    ]);
  });

  it('names each attest.json change that asks for less proof', () => {
    put('attest.json', {
      recorders: ['test/a.js', 'scripts/prep.js'],
      guardRoots: ['e2e'],
      tree: {
        ignore: ['spec/', 'docs/', '.receipts/', '*.md', 'src/'],
        extensions: ['ts'],
      },
      pathLayers: { 'test/db/': ['database'] },
      drafts: ['stock'],
    });
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED attest.json: drafts adds stock',
      'WEAKENED attest.json: recorders adds scripts/prep.js',
      'WEAKENED attest.json: guardRoots drops test',
      'WEAKENED attest.json: tree.ignore adds src/',
      'WEAKENED attest.json: tree.extensions narrows the tree to some file kinds',
      'WEAKENED attest.json: pathLayers grants database to test/db/',
      'WEAKENED attest.json: requireSabotage drops T3',
      'WEAKENED attest.json: signedReceipts is turned off',
    ]);
  });

  it('names a sabotage map, case or requirement removed, and a case newly excused', () => {
    put(
      'sabotage/prices.json',
      map({
        requirements: [{ id: 'P-1' }],
        cases: [
          { name: 'tax is dropped', requirement: 'P-1', equivalent: 'same' },
        ],
      }),
    );
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED sabotage prices: case tax is dropped newly excused as equivalent',
      'WEAKENED sabotage prices: case rounding is dropped removed',
      'WEAKENED sabotage prices: requirement P-2 removed',
    ]);
    rmSync(join(dir, 'sabotage', 'prices.json'));
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED sabotage prices: map removed',
    ]);
  });

  it('fails loudly when the base is unknown, instead of finding nothing loosened', () => {
    const out = run('--base', 'origin/nope');
    expect(out.status).toBe(1);
    expect(weakened('--base', 'origin/nope')).toEqual([
      'BASE FAILED origin/nope: git does not know it; fetch it, never skip the check',
    ]);
  });

  it('puts each weakening in the JSON object with its feature and case, and exits 1', () => {
    put(
      'spec/features/prices.json',
      spec({ status: 'done', rules: [spec().rules[0]] }),
    );
    const out = run('--base', 'main', '--json');
    const body = JSON.parse(out.lines.join('\n'));
    expect({
      status: out.status,
      problems: body.problems.filter((p) => p.code === 'WEAKENED'),
    }).toEqual({
      status: 1,
      problems: [
        {
          code: 'WEAKENED',
          feature: 'prices',
          id: 'R:round',
          ref: null,
          line: 'WEAKENED prices R:round: case removed',
        },
      ],
    });
  });

  it('reads a broken spec or map at either side without crashing, and judges the rest', () => {
    writeFileSync(join(dir, 'spec', 'features', 'stock.json'), '{ not json');
    put('sabotage/prices.json', map({ cases: [map().cases[0]] }));
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED sabotage prices: case rounding is dropped removed',
    ]);
  });

  it('matches specs by feature, so a renamed spec file is not removed, and names waivers in a new spec', () => {
    git(dir, 'mv', 'spec/features/stock.json', 'spec/features/inventory.json');
    put(
      'spec/features/basket.json',
      spec({
        feature: 'basket',
        cases: { 'R:tax': { waiver: { selector: 'src/a.ts#a', why: 'x' } } },
      }),
    );
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED basket R:tax: newly waived',
    ]);
  });

  it('names a rule rewritten, a promise changed and a test that no longer proves a case', () => {
    const withCases = spec({
      status: 'done',
      cases: {
        'R:tax': {
          sees: 'a $10.00 price shows $11.00',
          tests: ['t.test.js > adds tax', 't.test.js > rounds'],
        },
      },
    });
    put('spec/features/prices.json', withCases);
    git(dir, 'commit', '-qam', 'cases');
    const edited = JSON.parse(JSON.stringify(withCases));
    edited.rules[0].ears = 'THE app SHALL add some tax';
    edited.cases['R:tax'] = {
      sees: 'a price shows tax',
      tests: ['t.test.js > adds tax', 't.test.js > renders'],
    };
    put('spec/features/prices.json', edited);
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED prices R:tax: rule text changed',
      'WEAKENED prices R:tax: what the person sees changed',
      'WEAKENED prices R:tax: no longer proven by t.test.js > rounds',
    ]);
  });

  it('names a sabotage case edited in place and a proof turned into a pending card', () => {
    put(
      'sabotage/prices.json',
      map({
        requirements: [
          { id: 'P-1', tier: 'T1', tests: { positive: ['t.js > a'] } },
          { id: 'P-2' },
        ],
        cases: [
          {
            name: 'tax is dropped',
            requirement: 'P-1',
            find: 'a',
            replace: 'b',
            test: 't.js',
          },
          { name: 'rounding is dropped', requirement: 'P-2' },
        ],
      }),
    );
    git(dir, 'commit', '-qam', 'map');
    put(
      'sabotage/prices.json',
      map({
        requirements: [
          { id: 'P-1', tier: 'T1', tests: { positive: { pending: 'ABC-1' } } },
          { id: 'P-2' },
        ],
        cases: [
          {
            name: 'tax is dropped',
            requirement: 'P-1',
            find: 'a',
            replace: 'a',
            test: 'u.js',
          },
          { name: 'rounding is dropped', requirement: 'P-2' },
        ],
      }),
    );
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED sabotage prices: case tax is dropped changed (replace, test)',
      'WEAKENED sabotage prices: requirement P-1 positive proof is now pending',
    ]);
  });

  it('names layer rules that ask for less and guard settings that protect less, but not stricter ones', () => {
    put('attest.json', {
      recorders: ['test/a.js'],
      tree: { ignore: ['spec/', 'docs/', '.receipts/', '*.md'] },
      requireSabotage: ['T3'],
      signedReceipts: true,
      proofs: { screen: { layers: ['screen'], text: 'a screen test' } },
      needs: { rule: ['screen'], fact: { default: ['screen'] } },
      protect: { paths: ['attest.json', 'spec/'] },
    });
    git(dir, 'commit', '-qam', 'rules');
    put('attest.json', {
      recorders: ['test/a.js'],
      tree: { ignore: ['spec/', 'docs/', '.receipts/', '*.md'] },
      requireSabotage: ['T3'],
      signedReceipts: true,
      proofs: { screen: { layers: ['screen', 'unit'], text: 'a screen test' } },
      needs: { rule: ['screen'], fact: {}, dependency: ['screen'] },
      protect: {
        paths: ['attest.json'],
        allow: { 'test-architect': ['spec/'] },
      },
      sabotage: { ignore: ['src/'] },
    });
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED attest.json: needs drops fact.default:screen',
      'WEAKENED attest.json: proofs screen accepts unit',
      'WEAKENED attest.json: sabotage.ignore adds src/',
      'WEAKENED attest.json: protect.paths drops spec/',
      'WEAKENED attest.json: protect.allow lets test-architect change spec/',
    ]);
  });

  it('reads an axes file broken at the base as having no axes, instead of crashing', () => {
    writeFileSync(join(dir, 'spec', 'hostile-axes.json'), '{ broken');
    git(dir, 'commit', '-qam', 'broken axes');
    put('spec/hostile-axes.json', AXES);
    const out = run('--base', 'main');
    expect({
      failed: out.lines.filter((l) => l.startsWith('FAILED')),
      weakened: weakened('--base', 'main'),
    }).toEqual({
      failed: [],
      weakened: [],
    });
  });

  it('passes a weakening a person accepted line by line, and holds back a new acceptance until approved', () => {
    put('spec/features/prices.json', spec({ status: 'building' }));
    const line = 'WEAKENED prices: status done -> building';
    put('spec/weakened.json', {
      accepted: [{ line, why: 'reopened to add rounding' }],
    });
    const out = run('--base', 'main');
    expect(
      out.lines.filter((l) => /WEAKENED|accepted|ACCEPTANCE/.test(l)),
    ).toEqual([
      `accepted: ${line} (reopened to add rounding)`,
      `NEW ACCEPTANCE ${line}: reopened to add rounding; a person approves this by adding the attest-weakening-approved label`,
    ]);
    expect(
      run('--base', 'main', '--accept-new').lines.filter((l) =>
        /^(WEAKENED|NEW ACCEPTANCE)/.test(l),
      ),
    ).toEqual([]);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'accepted');
    expect(
      run('--base', 'main').lines.filter((l) =>
        /^(WEAKENED|NEW ACCEPTANCE)/.test(l),
      ),
    ).toEqual([]);
    put('spec/features/stock.json', spec({ feature: 'stock', tier: 'T1' }));
    expect(weakened('--base', 'main')).toEqual([
      'WEAKENED stock: tier T3 -> T1',
    ]);
  });

  it('refuses an acceptance file that is not a list of lines with reasons', () => {
    put('spec/weakened.json', { accepted: [{ line: 'WEAKENED x' }] });
    expect(run('--base', 'main').lines.at(-1)).toBe(
      'INVALID spec/weakened.json: must be {"accepted": [{"line", "why"}]}',
    );
  });
});
