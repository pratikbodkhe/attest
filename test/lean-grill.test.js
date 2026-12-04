const {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { git, gitRepo, runCli, write } = require('./support/repo');

const VALID = JSON.stringify({
  side: 'for',
  findings: [
    {
      axis: 'stale-proof',
      scenario: 's',
      missing: 'm',
      severity: 'low',
      routeTo: 'fable',
    },
  ],
});
const GATE_EXPECTED = {
  gate: { status: 1, lines: ['NO RECEIPTS: run npm test first'] },
  next: { status: 0, lines: ['f: run the whole test suite, then ask again'] },
  base: { status: 1, lines: ['NO RECEIPTS: run npm test first'] },
};
const NOTE = 'plan.for.findings.json';
const FILE = `spec/grill/${NOTE}`;
const VALID_LINE = '1 findings valid';
const NOT_IGNORED = (file) =>
  `${file} is not ignored by git; grill notes stay on this machine. Add spec/grill/ to .gitignore`;
const IN_GIT = (file, quoted = file) =>
  `${file} is in git; grill notes stay on this machine. Run: git rm --cached ${quoted}`;

describe('grill notes stay on the machine that ran the grill', () => {
  let dir;
  const outside = [];
  const put = (file, body) => write(dir, file, body);
  const check = (file = FILE, cwd = dir, extra = []) =>
    runCli(['findings', file, ...extra], { cwd });
  const outsideDir = () => {
    const out = mkdtempSync(join(tmpdir(), 'attest-grill-out-'));
    outside.push(out);
    return out;
  };
  const porcelain = () => git(dir, 'status', '--porcelain', '--', 'spec/grill');

  beforeEach(() => {
    dir = gitRepo('attest-grill-');
    put(
      'spec/hostile-axes.json',
      JSON.stringify([{ id: 'stale-proof', question: 'q' }]),
    );
    put('attest.json', JSON.stringify({ recorders: ['test/a.js'] }));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    while (outside.length)
      rmSync(outside.pop(), { recursive: true, force: true });
  });

  it('makes git ignore spec/grill the first time a valid findings file is checked, and prints only the validity line', () => {
    put(FILE, VALID);

    expect(check()).toEqual({ status: 0, lines: [VALID_LINE] });
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      '*\n',
    );
    expect(porcelain()).toBe('');
  });

  it('a second check writes nothing and prints the same line', () => {
    put(FILE, VALID);
    check();
    const first = lstatSync(join(dir, 'spec/grill/.gitignore'));

    expect(check()).toEqual({ status: 0, lines: [VALID_LINE] });
    const again = lstatSync(join(dir, 'spec/grill/.gitignore'));
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      '*\n',
    );
    expect(again.mtimeMs).toBe(first.mtimeMs);
    expect(porcelain()).toBe('');
  });

  it('leaves an existing spec/grill/.gitignore with other lines as it was and prints the not-ignored line', () => {
    put(FILE, VALID);
    put('spec/grill/.gitignore', 'notes.txt\n');

    expect(check()).toEqual({
      status: 0,
      lines: [VALID_LINE, NOT_IGNORED(FILE)],
    });
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      'notes.txt\n',
    );
  });

  it('never follows a link at spec/grill/.gitignore: the link and its target stay as they were', () => {
    const out = outsideDir();
    writeFileSync(join(out, 'target'), 'keep\n');
    put(FILE, VALID);
    symlinkSync(join(out, 'target'), join(dir, 'spec/grill/.gitignore'));

    expect(check()).toEqual({
      status: 0,
      lines: [VALID_LINE, NOT_IGNORED(FILE)],
    });
    expect(lstatSync(join(dir, 'spec/grill/.gitignore')).isSymbolicLink()).toBe(
      true,
    );
    expect(readlinkSync(join(dir, 'spec/grill/.gitignore'))).toBe(
      join(out, 'target'),
    );
    expect(readFileSync(join(out, 'target'), 'utf8')).toBe('keep\n');
    expect(readdirSync(out)).toEqual(['target']);
  });

  it('writes nothing when spec/grill is a link to a folder outside the repo', () => {
    const out = outsideDir();
    writeFileSync(join(out, NOTE), VALID);
    mkdirSync(join(dir, 'spec'), { recursive: true });
    symlinkSync(out, join(dir, 'spec/grill'));

    expect(check()).toEqual({ status: 0, lines: [VALID_LINE] });
    expect(readdirSync(out)).toEqual([NOTE]);
    expect(readFileSync(join(out, NOTE), 'utf8')).toBe(VALID);
    expect(lstatSync(join(dir, 'spec/grill')).isSymbolicLink()).toBe(true);
  });

  it('writes no .gitignore when the findings file is invalid', () => {
    put(FILE, '{"side":"x","findings":[]}');

    expect(check()).toEqual({
      status: 1,
      lines: [`INVALID ${FILE}: side must be for, against or judge`],
    });
    expect(existsSync(join(dir, 'spec/grill/.gitignore'))).toBe(false);
    expect(readdirSync(join(dir, 'spec/grill'))).toEqual([NOTE]);
  });

  (process.getuid?.() === 0 ? it.skip : it)(
    'in a read-only spec/grill prints the validity line, then the not-ignored line, exit 0',
    () => {
      put(FILE, VALID);
      chmodSync(join(dir, 'spec/grill'), 0o555);
      try {
        expect(check()).toEqual({
          status: 0,
          lines: [VALID_LINE, NOT_IGNORED(FILE)],
        });
        expect(existsSync(join(dir, 'spec/grill/.gitignore'))).toBe(false);
        expect(readdirSync(join(dir, 'spec/grill'))).toEqual([NOTE]);
      } finally {
        chmodSync(join(dir, 'spec/grill'), 0o755);
      }
    },
  );

  it('an invalid findings file in spec/grill prints the same INVALID line as anywhere else, exit 1', () => {
    const bad = '{"side":"x","findings":[]}';
    put(FILE, bad);
    put('elsewhere/bad.json', bad);

    const inside = check();
    const anywhere = check('elsewhere/bad.json');
    expect(inside).toEqual({
      status: 1,
      lines: [`INVALID ${FILE}: side must be for, against or judge`],
    });
    expect(anywhere).toEqual({
      status: 1,
      lines: ['INVALID elsewhere/bad.json: side must be for, against or judge'],
    });
  });

  it('a committed findings file prints the validity line, then the git rm --cached line, exit 0', () => {
    put(FILE, VALID);
    git(dir, 'add', '-f', FILE);
    git(dir, 'commit', '-q', '-m', 'notes');

    expect(check()).toEqual({ status: 0, lines: [VALID_LINE, IN_GIT(FILE)] });
  });

  it('a staged findings file prints the git rm --cached line too', () => {
    put(FILE, VALID);
    put('spec/grill/.gitignore', '*\n');
    git(dir, 'add', '-f', FILE);

    expect(check()).toEqual({ status: 0, lines: [VALID_LINE, IN_GIT(FILE)] });
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      '*\n',
    );
  });

  it('quotes a path with a space in the git rm --cached command', () => {
    const spaced = 'spec/grill/a b.json';
    put(spaced, VALID);
    git(dir, 'add', '-f', spaced);

    expect(check(spaced)).toEqual({
      status: 0,
      lines: [VALID_LINE, IN_GIT(spaced, `'${spaced}'`)],
    });
  });

  it('a findings file outside spec/grill, in a subfolder of it, or outside git prints only the validity line and writes nothing', () => {
    put('plan.for.findings.json', VALID);
    put('spec/grill/old/plan.for.findings.json', VALID);
    put('spec/notes/plan.json', VALID);
    put('docs/grill/plan.json', VALID);
    const bare = outsideDir();
    writeFileSync(join(bare, NOTE), VALID);
    mkdirSync(join(bare, 'spec/grill'), { recursive: true });
    writeFileSync(join(bare, FILE), VALID);

    expect(check('plan.for.findings.json')).toEqual({
      status: 0,
      lines: [VALID_LINE],
    });
    expect(check('spec/grill/old/plan.for.findings.json')).toEqual({
      status: 0,
      lines: [VALID_LINE],
    });
    expect(check('spec/notes/plan.json')).toEqual({
      status: 0,
      lines: [VALID_LINE],
    });
    expect(check('docs/grill/plan.json')).toEqual({
      status: 0,
      lines: [VALID_LINE],
    });
    put('spec/hostile-axes.json', JSON.stringify([{ id: 'stale-proof' }]));
    writeFileSync(
      join(bare, 'spec/hostile-axes.json'),
      JSON.stringify([{ id: 'stale-proof', question: 'q' }]),
    );
    expect(check(FILE, bare)).toEqual({ status: 0, lines: [VALID_LINE] });

    expect(existsSync(join(dir, 'spec/grill/.gitignore'))).toBe(false);
    expect(existsSync(join(dir, 'spec/grill/old/.gitignore'))).toBe(false);
    expect(existsSync(join(dir, 'spec/notes/.gitignore'))).toBe(false);
    expect(existsSync(join(dir, 'docs/grill/.gitignore'))).toBe(false);
    expect(existsSync(join(dir, '.gitignore'))).toBe(false);
    expect(existsSync(join(bare, 'spec/grill/.gitignore'))).toBe(false);
    expect(readdirSync(join(bare, 'spec/grill'))).toEqual([NOTE]);
  });

  it('run with --root from another folder, makes the same .gitignore and prints the same line', () => {
    put(FILE, VALID);
    const away = outsideDir();

    expect(check(FILE, away, ['--root', dir])).toEqual({
      status: 0,
      lines: [VALID_LINE],
    });
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      '*\n',
    );
    expect(readdirSync(away)).toEqual([]);
    expect(porcelain()).toBe('');
  });

  it('leaves a folder or a dangling link at spec/grill/.gitignore as it was and prints the not-ignored line', () => {
    const out = outsideDir();
    const missing = join(out, 'missing');
    put(FILE, VALID);
    put('spec/grill/.gitignore/keep.txt', 'keep\n');

    expect(check()).toEqual({
      status: 0,
      lines: [VALID_LINE, NOT_IGNORED(FILE)],
    });
    expect(lstatSync(join(dir, 'spec/grill/.gitignore')).isDirectory()).toBe(
      true,
    );
    expect(readdirSync(join(dir, 'spec/grill/.gitignore'))).toEqual([
      'keep.txt',
    ]);
    expect(
      readFileSync(join(dir, 'spec/grill/.gitignore/keep.txt'), 'utf8'),
    ).toBe('keep\n');

    rmSync(join(dir, 'spec/grill/.gitignore'), { recursive: true });
    symlinkSync(missing, join(dir, 'spec/grill/.gitignore'));
    expect(check()).toEqual({
      status: 0,
      lines: [VALID_LINE, NOT_IGNORED(FILE)],
    });
    expect(readlinkSync(join(dir, 'spec/grill/.gitignore'))).toBe(missing);
    expect(existsSync(missing)).toBe(false);
    expect(readdirSync(out)).toEqual([]);
  });

  it('with git missing or a broken git index prints only the validity line and writes nothing', () => {
    put(FILE, VALID);
    const bin = outsideDir();
    symlinkSync(process.execPath, join(bin, 'node'));

    expect(
      runCli(['findings', FILE], { cwd: dir, env: { PATH: bin } }),
    ).toEqual({ status: 0, lines: [VALID_LINE] });
    expect(existsSync(join(dir, 'spec/grill/.gitignore'))).toBe(false);

    writeFileSync(join(dir, '.git/index'), 'garbage');
    expect(check()).toEqual({ status: 0, lines: [VALID_LINE] });
    expect(existsSync(join(dir, 'spec/grill/.gitignore'))).toBe(false);
  });

  it('a path given as ./spec/grill/... is treated the same and printed as given', () => {
    const tracked = './spec/grill/kept.for.findings.json';
    put(`./${FILE}`, VALID);
    put(tracked, VALID);
    git(dir, 'add', '-f', tracked);
    git(dir, 'commit', '-q', '-m', 'kept');

    expect(check(tracked)).toEqual({
      status: 0,
      lines: [VALID_LINE, IN_GIT(tracked)],
    });
    rmSync(join(dir, 'spec/grill/.gitignore'), { force: true });
    expect(check(`./${FILE}`)).toEqual({ status: 0, lines: [VALID_LINE] });
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      '*\n',
    );
  });

  it('quotes a path with a single quote in the git rm --cached command', () => {
    const quoted = "spec/grill/a'b.json";
    put(quoted, VALID);
    git(dir, 'add', '-f', quoted);

    expect(check(quoted)).toEqual({
      status: 0,
      lines: [VALID_LINE, IN_GIT(quoted, `'spec/grill/a'\\''b.json'`)],
    });
  });

  it('an invalid findings file that is in git prints only the INVALID line, exit 1', () => {
    put(FILE, '{"side":"x","findings":[]}');
    git(dir, 'add', '-f', FILE);
    git(dir, 'commit', '-q', '-m', 'bad notes');

    expect(check()).toEqual({
      status: 1,
      lines: [`INVALID ${FILE}: side must be for, against or judge`],
    });
  });

  it('treats pattern characters in a note name as plain characters, never as a pattern', () => {
    const real = 'spec/grill/ab.for.findings.json';
    const odd = 'spec/grill/a[b].for.findings.json';
    put(real, VALID);
    git(dir, 'add', '-f', real);
    git(dir, 'commit', '-q', '-m', 'ab');
    put(odd, VALID);
    put('spec/grill/.gitignore', 'other\n');

    expect(check(odd)).toEqual({
      status: 0,
      lines: [VALID_LINE, NOT_IGNORED(odd)],
    });
    expect(readFileSync(join(dir, 'spec/grill/.gitignore'), 'utf8')).toBe(
      'other\n',
    );
  });

  it('gate, next and gate --base print the same with or without grill notes', () => {
    put(
      'spec/features/f.json',
      JSON.stringify({
        feature: 'f',
        tier: 'T1',
        status: 'building',
        rules: [{ id: 'r', ears: 'THE app SHALL x' }],
        cases: {
          'R:r': { sees: 'x', tests: ['test/a.js > does x'] },
          'X:stale-proof': { sees: 'y', tests: ['test/a.js > does x'] },
        },
      }),
    );
    put('test/a.js', 'x');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'feature');
    const all = () => ({
      gate: runCli(['gate'], { cwd: dir }),
      next: runCli(['next'], { cwd: dir }),
      base: runCli(['gate', '--base', 'HEAD'], { cwd: dir }),
    });
    const expected = GATE_EXPECTED;
    put('spec/grill/a.for.findings.json', VALID);
    put('spec/grill/b.against.findings.json', VALID);
    git(dir, 'add', '-f', 'spec/grill');
    git(dir, 'commit', '-q', '-m', 'notes');
    expect(all()).toEqual(expected);

    git(dir, 'rm', '-q', '-r', 'spec/grill');
    expect(all()).toEqual(expected);
    git(dir, 'commit', '-q', '-m', 'drop notes');
    expect(all()).toEqual(expected);
  });
});
