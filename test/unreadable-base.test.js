const { spawnSync } = require('child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { git, gitRepo, gitWith, runCli, write } = require('./support/repo');

const NOSPECS = 'no specs in spec/features';
const AXES = [{ id: 'unknown-state', question: 'q' }];
const A = JSON.stringify({
  requireSabotage: ['T3'],
  recorders: ['test/a.test.js'],
});
const BROKEN = A.slice(0, -1);

describe("gate --base compares with the last readable attest.json when the base's is broken", () => {
  const dirs = [];
  let dir;
  const repo = () => {
    dir = gitRepo('attest-unreadable-');
    dirs.push(dir);
    return dir;
  };
  const commit = (message, files = {}, where = dir, date) => {
    const env = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {};
    for (const [file, body] of Object.entries(files))
      if (body === null) git(where, 'rm', '-q', file);
      else write(where, file, body);
    git(where, 'add', '-A');
    gitWith(env, where, 'commit', '-q', '-m', message);
    return git(where, 'rev-parse', 'HEAD').trim();
  };
  const run = (...args) => runCli(['gate', ...args], { cwd: dir });
  const seen = (...args) => {
    const out = run(...args);
    return { status: out.status, lines: out.lines };
  };
  const twelve = (sha) => sha.slice(0, 12);
  const note = (ref, why, sha) =>
    `base attest.json at ${ref} is ${why}; compared with attest.json at ${twelve(sha)}, the last commit where it was readable`;
  const put = (file, body) =>
    write(dir, file, typeof body === 'string' ? body : JSON.stringify(body));

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  const brokenAfterReadable = () => {
    repo();
    const a = commit('readable', { 'attest.json': A });
    commit('broken', { 'attest.json': BROKEN });
    return a;
  };

  it('a branch that fixes the base attest.json prints the note naming the last readable commit and passes', () => {
    const a = brokenAfterReadable();
    put('attest.json', A);
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [NOSPECS, note('main', 'not JSON', a)],
    });
  });

  it('a branch that also drops a requireSabotage entry is named WEAKENED and fails', () => {
    const a = brokenAfterReadable();
    put('attest.json', { requireSabotage: [], recorders: ['test/a.test.js'] });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        NOSPECS,
        note('main', 'not JSON', a),
        'WEAKENED attest.json: requireSabotage drops T3',
      ],
    });
  });

  it('a branch that also adds a recorder is named WEAKENED and fails', () => {
    const a = brokenAfterReadable();
    put('attest.json', {
      requireSabotage: ['T3'],
      recorders: ['test/a.test.js', 'test/b.test.js'],
    });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        NOSPECS,
        note('main', 'not JSON', a),
        'WEAKENED attest.json: recorders adds test/b.test.js',
      ],
    });
  });

  it('a base attest.json that is JSON but not an object says not an object', () => {
    repo();
    const a = commit('readable', { 'attest.json': A });
    commit('a list', { 'attest.json': '[]' });
    put('attest.json', A);
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [NOSPECS, note('main', 'not an object', a)],
    });
  });

  it("the base's sabotage maps are read from the folder the last readable attest.json names", () => {
    const map = (names) => ({
      feature: 'trust',
      requirements: [{ id: 'T-1' }],
      cases: names.map((name) => ({ name, requirement: 'T-1' })),
    });
    const config = JSON.stringify({ sabotage: { mapsDir: 'checks' } });
    repo();
    const a = commit('readable', {
      'attest.json': config,
      'checks/trust.json': JSON.stringify(map(['keeps one', 'keeps two'])),
    });
    commit('broken', { 'attest.json': config.slice(0, -1) });
    put('attest.json', config);
    put('checks/trust.json', map(['keeps one']));
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        NOSPECS,
        note('main', 'not JSON', a),
        'WEAKENED sabotage trust: case keeps two removed',
      ],
    });
  });

  it('under --json the fix branch is ok with no problems and the note is not among them', () => {
    brokenAfterReadable();
    put('attest.json', A);
    const out = run('--base', 'main', '--json');
    const body = JSON.parse(out.lines.join('\n'));
    expect({
      status: out.status,
      keys: Object.keys(body).sort(),
      ok: body.ok,
      problems: body.problems,
      mentionsBase: out.lines.join('\n').includes('base attest.json at'),
    }).toEqual({
      status: 0,
      keys: ['ok', 'problems', 'specs'],
      ok: true,
      problems: [],
      mentionsBase: false,
    });
  });

  const UNREADABLE =
    'BASE UNREADABLE attest.json at main: not JSON, and no earlier commit has a readable one. In a shallow clone, fetch the full history and run the gate again.';

  it("with no readable attest.json anywhere in the base's history the gate prints BASE UNREADABLE and fails", () => {
    repo();
    commit('broken from the start', { 'attest.json': '{"drafts":' });
    put('attest.json', {});
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOSPECS, UNREADABLE],
    });
  });

  it('with no readable attest.json the gate still names a removed spec case', () => {
    const spec = (rules) =>
      JSON.stringify({
        feature: 'prices',
        tier: 'T3',
        status: 'grilling',
        rules,
        cases: {},
      });
    const tax = { id: 'tax', ears: 'THE app SHALL add tax' };
    const round = { id: 'round', ears: 'THE app SHALL round to cents' };
    repo();
    commit('broken from the start', {
      'attest.json': '{"drafts":',
      'spec/hostile-axes.json': JSON.stringify(AXES),
      'spec/features/prices.json': spec([tax, round]),
    });
    put('attest.json', {});
    put('spec/features/prices.json', spec([tax]));
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        'prices: grilling, 2 cases, 2 without a test',
        UNREADABLE,
        'WEAKENED prices R:round: case removed',
      ],
    });
  });

  it('a shallow clone fails with BASE FAILED until its history is fetched', () => {
    const a = brokenAfterReadable();
    const parent = tmpdir();
    const shallow = mkdtempSync(join(parent, 'attest-unreadable-clone-'));
    dirs.push(shallow);
    const url = `file://${dir}`;
    expect(
      spawnSync('git', ['clone', '-q', '--depth', '1', url, shallow]).status,
    ).toBe(0);
    writeFileSync(join(shallow, 'attest.json'), A);
    dir = shallow;
    const before = seen('--base', 'main');
    expect(
      spawnSync('git', ['fetch', '-q', '--unshallow'], { cwd: dir }).status,
    ).toBe(0);
    expect({ before, after: seen('--base', 'main') }).toEqual({
      before: {
        status: 1,
        lines: [
          NOSPECS,
          'BASE FAILED main: git finds no commit where this branch left it; fetch the full history, never skip the check',
        ],
      },
      after: { status: 0, lines: [NOSPECS, note('main', 'not JSON', a)] },
    });
  });

  it('a readable base attest.json prints no line about an unreadable base', () => {
    repo();
    commit('readable', { 'attest.json': A });
    put('attest.json', { requireSabotage: [], recorders: ['test/a.test.js'] });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOSPECS, 'WEAKENED attest.json: requireSabotage drops T3'],
    });
    put('attest.json', A);
    expect(seen('--base', 'main')).toEqual({ status: 0, lines: [NOSPECS] });
  });

  it('a base with no attest.json compares against no settings, as before', () => {
    repo();
    commit('no config', { 'README.txt': 'x' });
    put('attest.json', { drafts: ['x'] });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOSPECS, 'WEAKENED attest.json: drafts adds x'],
    });
  });

  it('a base requireSabotage given as a string is not named unreadable and compares as before', () => {
    repo();
    commit('string', { 'attest.json': '{"requireSabotage": "T3"}' });
    put('attest.json', { requireSabotage: [], recorders: ['test/x.test.js'] });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOSPECS, 'WEAKENED attest.json: recorders adds test/x.test.js'],
    });
    const docs = readFileSync(
      join(__dirname, '..', 'docs', 'commands.md'),
      'utf8',
    );
    expect(docs.split('\n')).toContain(
      '- Only a base `attest.json` that is not JSON or not an object counts as unreadable. A setting with the wrong type at the base is compared as before.',
    );
  });

  it('the newest readable commit is used when several commits in a row are broken', () => {
    repo();
    commit('a', { 'attest.json': JSON.stringify({ recorders: [] }) });
    const b = commit('b', {
      'attest.json': JSON.stringify({ recorders: ['test/a.test.js'] }),
    });
    commit('c', { 'attest.json': '{' });
    commit('d', { 'attest.json': 'nope' });
    put('attest.json', { recorders: ['test/a.test.js'] });
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [NOSPECS, note('main', 'not JSON', b)],
    });
  });

  it("a base broken by a merge commit compares with the last readable attest.json on main's own line, not with a newer merged-in branch", () => {
    const X = JSON.stringify({
      requireSabotage: ['T3'],
      recorders: ['test/x.test.js'],
    });
    const xDate = '2020-05-01T00:00:00Z';
    repo();
    const a = commit('a', { 'attest.json': A }, dir, '2020-01-01T00:00:00Z');
    git(dir, 'checkout', '-q', '-b', 'side');
    const x = commit('x', { 'attest.json': X }, dir, xDate);
    git(dir, 'checkout', '-q', 'main');
    gitWith(
      {
        GIT_AUTHOR_DATE: '2020-04-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2020-04-01T00:00:00Z',
      },
      dir,
      'merge',
      '-q',
      '--no-ff',
      '--no-commit',
      'side',
    );
    commit(
      'merge writes a broken file',
      { 'attest.json': BROKEN },
      dir,
      '2020-04-01T00:00:00Z',
    );
    expect(git(dir, 'log', '-1', '--format=%cI', x)).toBe(
      '2020-05-01T00:00:00Z',
    );
    put('attest.json', X);
    const line = 'WEAKENED attest.json: recorders adds test/x.test.js';
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOSPECS, note('main', 'not JSON', a), line],
    });
    put('spec/weakened.json', {
      accepted: [{ line, why: 'a person looked at it' }],
    });
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 0,
      lines: [
        NOSPECS,
        note('main', 'not JSON', a),
        `accepted: ${line} (a person looked at it)`,
      ],
    });
  });

  it('once the base is readable again the gate compares against the base itself', () => {
    repo();
    commit('a', { 'attest.json': A });
    commit('c', { 'attest.json': BROKEN });
    commit('e', {
      'attest.json': JSON.stringify({
        recorders: ['test/a.test.js'],
        requireSabotage: ['T3', 'T4'],
      }),
    });
    put('attest.json', A);
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [NOSPECS, 'WEAKENED attest.json: requireSabotage drops T4'],
    });
  });

  it('an empty base attest.json says not JSON and null or a list says not an object', () => {
    repo();
    const a = commit('readable', { 'attest.json': A });
    const empty = commit('empty', { 'attest.json': '' });
    const nul = commit('null', { 'attest.json': 'null' });
    const list = commit('list', { 'attest.json': '[1]' });
    put('attest.json', A);
    expect([empty, nul, list].map((ref) => seen('--base', ref))).toEqual([
      { status: 0, lines: [NOSPECS, note(empty, 'not JSON', a)] },
      { status: 0, lines: [NOSPECS, note(nul, 'not an object', a)] },
      { status: 0, lines: [NOSPECS, note(list, 'not an object', a)] },
    ]);
  });

  it('a head attest.json that is not JSON prints only INVALID attest.json', () => {
    repo();
    commit('readable', { 'attest.json': A });
    commit('broken', { 'attest.json': BROKEN });
    put('attest.json', BROKEN);
    expect(run('--base', 'main')).toEqual({
      status: 1,
      lines: ['INVALID attest.json: not JSON'],
    });
  });

  it('a commit with no attest.json between the readable and the broken one is skipped', () => {
    repo();
    const a = commit('a', { 'attest.json': A });
    commit('b', { 'attest.json': null });
    commit('c', { 'attest.json': BROKEN });
    put('attest.json', { requireSabotage: [], recorders: ['test/a.test.js'] });
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: [
        NOSPECS,
        note('main', 'not JSON', a),
        'WEAKENED attest.json: requireSabotage drops T3',
      ],
    });
  });

  it('a loosening made by the commit that broke the base is still named, with or without --accept-new', () => {
    repo();
    const a = commit('a', { 'attest.json': A });
    commit('breaks and loosens', { 'attest.json': '{"requireSabotage": []' });
    put('attest.json', { requireSabotage: [], recorders: ['test/a.test.js'] });
    const line = 'WEAKENED attest.json: requireSabotage drops T3';
    const expected = {
      status: 1,
      lines: [NOSPECS, note('main', 'not JSON', a), line],
    };
    expect(seen('--base', 'main')).toEqual(expected);
    expect(seen('--base', 'main', '--accept-new')).toEqual(expected);
    put('spec/weakened.json', {
      accepted: [{ line, why: 'a person looked at it' }],
    });
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 0,
      lines: [
        NOSPECS,
        note('main', 'not JSON', a),
        `accepted: ${line} (a person looked at it)`,
      ],
    });
  });

  it('run from another folder with the base as a commit id prints the same lines', () => {
    repo();
    const a = commit('a', { 'attest.json': A });
    const b = commit('b', { 'attest.json': BROKEN });
    put('attest.json', { requireSabotage: [], recorders: ['test/a.test.js'] });
    const elsewhere = mkdtempSync(join(tmpdir(), 'attest-unreadable-away-'));
    dirs.push(elsewhere);
    const out = runCli(['gate', '--root', dir, '--base', b], {
      cwd: elsewhere,
    });
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [
        NOSPECS,
        note(b, 'not JSON', a),
        'WEAKENED attest.json: requireSabotage drops T3',
      ],
    });
  });
});
