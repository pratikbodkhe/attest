const {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { git, gitRepo, runCli, write, REPO } = require('./support/repo');

const RECEIPTS = ['.re', 'ceipts/'].join('');
const AXES = [
  { id: 'unknown-state', question: 'q' },
  { id: 'two-writers', question: 'q' },
];

const spec = () => ({
  feature: 'prices',
  tier: 'T3',
  status: 'done',
  rules: [
    { id: 'tax', ears: 'THE app SHALL add tax' },
    { id: 'round', ears: 'THE app SHALL round to cents' },
  ],
  cases: {},
});

const map = () => ({
  feature: 'prices',
  requirements: [{ id: 'P-1' }, { id: 'P-2' }],
  cases: [
    { name: 'tax is dropped', requirement: 'P-1' },
    { name: 'rounding is dropped', requirement: 'P-2' },
  ],
});

const config = (requireSabotage) => ({
  recorders: ['test/a.js'],
  tree: { ignore: ['spec/', 'docs/', RECEIPTS, '*.md'] },
  ...(requireSabotage ? { requireSabotage: ['T3'] } : {}),
  signedReceipts: true,
});

const DROPS_T3 = 'WEAKENED attest.json: requireSabotage drops T3';
const TRUST =
  "gate --base reads the base from the repository's real history: it ignores git replace refs, grafts and GIT_ settings it inherits, so a branch cannot hand it a forged base.";

describe('gate --base reads the real history, never a forged one', () => {
  const dirs = [];
  let dir;

  const repo = () => {
    dir = gitRepo('attest-base-iso-');
    dirs.push(dir);
    return dir;
  };
  const put = (file, body) =>
    write(dir, file, typeof body === 'string' ? body : JSON.stringify(body));
  const commit = (message) => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
    return git(dir, 'rev-parse', 'HEAD').trim();
  };
  const branch = () => git(dir, 'checkout', '-q', '-b', 'work');
  const graftsFile = () => join(dir, '.git', 'info', 'grafts');
  // A commit whose tree holds an attest.json with no requireSabotage: what a branch
  // would want the gate to see as main.
  const forged = () =>
    git(
      dir,
      'commit-tree',
      git(dir, 'rev-parse', 'HEAD^{tree}').trim(),
      '-m',
      'F',
    );
  const clean = (out) => ({
    status: out.status,
    lines: out.lines.filter((l) => /^(WEAKENED|BASE FAILED)/.test(l)),
  });
  const seen = (...args) => clean(runCli(['gate', ...args], { cwd: dir }));
  const seenWith = (env, ...args) =>
    clean(
      runCli(['gate', ...args], { cwd: dir, env: { ...process.env, ...env } }),
    );
  const seed = (attest = config(true)) => {
    repo();
    put('attest.json', attest);
    put('spec/hostile-axes.json', AXES);
    put('spec/features/prices.json', spec());
    put('sabotage/prices.json', map());
    return commit('base');
  };
  const loosened = () => {
    const base = seed();
    branch();
    put('attest.json', config(false));
    commit('drop T3');
    return base;
  };

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  it('a replace ref that swaps the base commit for one with no requireSabotage changes nothing', () => {
    const base = loosened();
    git(dir, 'replace', base, forged());
    expect(seen('--base', 'main')).toEqual({ status: 1, lines: [DROPS_T3] });
  });

  it('deleting the replace ref leaves the same lines', () => {
    const base = loosened();
    git(dir, 'replace', base, forged());
    const withForged = seen('--base', 'main');
    git(dir, 'replace', '-d', base);
    const after = seen('--base', 'main');
    expect(withForged).toEqual(after);
    expect(after).toEqual({ status: 1, lines: [DROPS_T3] });
  });

  it('the forged base does not pass with --accept-new', () => {
    const base = loosened();
    git(dir, 'replace', base, forged());
    expect(seen('--base', 'main', '--accept-new')).toEqual({
      status: 1,
      lines: [DROPS_T3],
    });
  });

  it('a replace ref that swaps the base commit for one without an eval case does not hide the deleted case', () => {
    seed();
    put('evals/s/suite.json', {
      prompt: 'prompt.md',
      grader: 'planted-gap',
      model: 'm',
      runs: 5,
      pass: 4,
      timeoutSeconds: 60,
      maxCostUsd: 1,
      removals: [],
    });
    put('evals/s/one/case.json', { task: 't' });
    put('evals/s/two/case.json', { task: 't' });
    const base = commit('add eval cases');
    branch();
    rmSync(join(dir, 'evals', 's', 'two'), { recursive: true });
    commit('drop the case');
    git(dir, 'replace', base, forged());
    expect(seen('--base', 'main')).toEqual({
      status: 1,
      lines: ['WEAKENED evals s: case two removed'],
    });
  });

  it('run from another folder and with the base as a commit id the forged base changes nothing', () => {
    const base = loosened();
    git(dir, 'replace', base, forged());
    expect(
      clean(runCli(['gate', '--root', dir, '--base', base], { cwd: tmpdir() })),
    ).toEqual({
      status: 1,
      lines: [DROPS_T3],
    });
  });

  it('GIT_DIR pointing at another repository is ignored', () => {
    loosened();
    const other = gitRepo('attest-base-iso-other-');
    dirs.push(other);
    write(other, 'attest.json', JSON.stringify(config(false)));
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'base');
    expect(
      seenWith({ GIT_DIR: join(other, '.git') }, '--base', 'main'),
    ).toEqual({
      status: 1,
      lines: [DROPS_T3],
    });
  });

  it('GIT_REPLACE_REF_BASE naming a forged replace is ignored', () => {
    const base = loosened();
    git(dir, 'update-ref', `refs/forged/${base}`, forged());
    expect(
      seenWith({ GIT_REPLACE_REF_BASE: 'refs/forged/' }, '--base', 'main'),
    ).toEqual({
      status: 1,
      lines: [DROPS_T3],
    });
  });

  it('GIT_GRAFT_FILE naming a forged grafts file outside .git is ignored', () => {
    const a = seed(config(false));
    put('attest.json', config(true));
    commit('require T3');
    branch();
    put('attest.json', config(false));
    const b = commit('drop T3');
    const outside = mkdtempSync(join(tmpdir(), 'attest-graft-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'grafts'), `${b} ${a}\n`);
    expect(
      seenWith({ GIT_GRAFT_FILE: join(outside, 'grafts') }, '--base', 'main'),
    ).toEqual({
      status: 1,
      lines: [DROPS_T3],
    });
  });

  it('a grafts file that gives the branch an older parent changes nothing', () => {
    const a = seed(config(false));
    put('attest.json', config(true));
    commit('require T3');
    branch();
    put('attest.json', config(false));
    const b = commit('drop T3');
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(graftsFile(), `${b} ${a}\n`);
    expect(seen('--base', 'main')).toEqual({ status: 1, lines: [DROPS_T3] });
  });

  it('a branch that loosens nothing prints no WEAKENED line with the replace ref and grafts present', () => {
    const a = seed(config(false));
    branch();
    write(dir, 'note.txt', 'unrelated');
    const b = commit('note');
    git(dir, 'replace', a, forged());
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(graftsFile(), `${b} ${a}\n`);
    const forgedRun = seen('--base', 'main');
    git(dir, 'replace', '-d', a);
    rmSync(graftsFile());
    const plainRun = seen('--base', 'main');
    expect(forgedRun.lines).toEqual([]);
    expect(forgedRun.status).toEqual(plainRun.status);
  });

  it('docs/trust.md says the base is read from the real history', () => {
    expect(
      readFileSync(join(REPO, 'docs', 'trust.md'), 'utf8')
        .split('\n')
        .includes(TRUST),
    ).toBe(true);
  });
});
