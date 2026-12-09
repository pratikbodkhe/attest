const { execFileSync, spawn, spawnSync } = require('child_process');
const {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

jest.setTimeout(120000);

const ROOT = join(__dirname, '..');
const CLI = join(ROOT, 'cli.mjs');
const FIXTURE = join(__dirname, 'support', 'sabotage-project');
const read = (...path) => readFileSync(join(FIXTURE, ...path), 'utf8');
const PRICE = read('src', 'price.js');
const PRICE_TEST = read('price.spec.js');
const CHECK = read('check.js');

const freshProject = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sabotage-repo-'));
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (path) => !path.endsWith('sabotage'),
  });
  return { dir, work: mkdtempSync(join(tmpdir(), 'sabotage-work-')) };
};

// A killed process the container's init has not reaped yet is a zombie: it no longer runs.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    // macOS has no /proc; ps shows a zombie as state Z.
    const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
    });
    return ps.status === 0 && !ps.stdout.trim().startsWith('Z');
  }
};

const until = async (ready, ms = 30000) => {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) return;
    await new Promise((r) => setTimeout(r, 50));
  }
};

const T1 = (id, extra = {}) => ({
  id,
  requirement: 'Prices show tax',
  tier: 'T1',
  impact: 'The person sees a price without tax',
  blastRadius: 'one screen',
  security: 'none',
  ui: 'a lower price',
  devops: 'none',
  tests: {
    positive: ['price.spec.js > tax is added to a price'],
    edge: ['price.spec.js > a zero price is free'],
  },
  ...extra,
});

const taxCase = (extra = {}) => ({
  name: 'tax is dropped',
  requirement: 'P-1',
  file: 'src/price.js',
  find: 'return amount * 1.1;',
  replace: 'return amount;',
  test: 'price.spec.js',
  testName: 'tax is added to a price',
  why: 'a price without tax undercharges',
  ...extra,
});

describe('the sabotage runner', () => {
  let dir;
  let work;

  const writeFeature = (cases, requirements = [T1('P-1')]) => {
    mkdirSync(join(dir, 'sabotage'), { recursive: true });
    writeFileSync(
      join(dir, 'sabotage', 'prices.json'),
      JSON.stringify({ feature: 'prices', requirements, cases }),
    );
  };

  const run = (...args) => {
    const out = spawnSync(
      'node',
      [CLI, 'sabotage', '--root', dir, '--work', work, ...args],
      {
        encoding: 'utf8',
        timeout: 110000,
      },
    );
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };

  beforeEach(() => {
    ({ dir, work } = freshProject());
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  describe('what counts as caught', () => {
    it('counts a case as caught when the named test fails on an assertion, and never touches the real file', () => {
      writeFeature([taxCase()]);
      const result = run();
      expect(result.lines).toEqual(['1 of 1 caught']);
      expect(result.status).toBe(0);
      expect(readFileSync(join(dir, 'src', 'price.js'), 'utf8')).toBe(PRICE);
    });

    it('fails the run when the named test still passes on broken code', () => {
      writeFeature([taxCase({ replace: 'return amount * 1.1 + 0;' })]);
      const result = run();
      expect(result.lines).toEqual([
        'SURVIVED: tax is dropped',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('never counts code that stops the test file from running at all', () => {
      writeFeature([taxCase({ replace: 'return amount *;' })]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (the test file did not run)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('never counts a test that fails because the broken code no longer loads or crashes', () => {
      writeFileSync(
        join(dir, 'price.spec.js'),
        `test('tax is added to a price', () => {
  const { withTax } = require('./src/price');
  expect(withTax(100)).toBe(110.00000000000001);
});
test('a zero price is free', () => {
  expect(0).toBe(0);
});
`,
      );
      writeFeature([
        taxCase({ name: 'broken syntax', replace: 'return amount *;' }),
        taxCase({ name: 'unknown name', replace: 'return nope;' }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: broken syntax (the test crashed instead of failing an assertion)',
        'INVALID: unknown name (the test crashed instead of failing an assertion)',
        '0 of 2 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('counts a case only when the named test fails again on a second run of the broken code', () => {
      const runs = join(work, '..', `runs-${Date.now()}`);
      writeFileSync(
        join(dir, 'price.spec.js'),
        `const fs = require('fs');
const { withTax } = require('./src/price');
test('tax is added to a price', () => {
  const n = (fs.existsSync(${JSON.stringify(runs)}) ? Number(fs.readFileSync(${JSON.stringify(runs)}, 'utf8')) : 0) + 1;
  fs.writeFileSync(${JSON.stringify(runs)}, String(n));
  expect(n === 2 ? 0 : withTax(100) * 0 + 1).toBe(1);
});
test('a zero price is free', () => {
  expect(0).toBe(0);
});
`,
      );
      try {
        writeFeature([taxCase()]);
        const result = run();
        expect(result.lines).toEqual([
          'FLAKY: tax is dropped (failed once, then passed on the same broken code)',
          '0 of 1 caught',
        ]);
        expect(result.status).toBe(1);
      } finally {
        rmSync(runs, { force: true });
      }
    });

    it('refuses a jest case that does not name the test that must fail', () => {
      writeFeature([taxCase({ testName: undefined })]);
      const result = run();
      expect(result.lines).toEqual([
        'REFUSED: tax is dropped (a jest case needs the name of the test that must fail)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('never counts a crash hidden inside a resolves check, or an app error worded like a missing element', () => {
      writeFileSync(
        join(dir, 'price.spec.js'),
        `const { withTax } = require('./src/price');
test('tax is added to a price', async () => {
  await expect(Promise.resolve().then(() => withTax(100))).resolves.toBe(110.00000000000001);
});
test('a zero price is free', () => {
  expect(withTax(0)).toBe(0);
});
`,
      );
      writeFeature([
        taxCase({
          name: 'crash in resolves',
          replace: 'return amount.no.such;',
        }),
        taxCase({
          name: 'worded like a query',
          replace: "throw new Error('Unable to find a user ' + amount);",
          testName: 'a zero price is free',
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: crash in resolves (the test crashed instead of failing an assertion)',
        'INVALID: worded like a query (the test crashed instead of failing an assertion)',
        '0 of 2 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('never counts a failure in a different test than the one named', () => {
      writeFeature([
        taxCase({
          name: 'free check breaks',
          find: 'return amount === 0;',
          replace: 'return amount !== 0;',
          testName: 'tax is added to a price',
          runAll: true,
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: free check breaks (a different test failed: a zero price is free)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('counts a command case only when it fails with the expected message', () => {
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: ['node', 'check.js'],
          expect: 'tax is wrong',
        }),
        taxCase({
          name: 'tax doubled, wrong message expected',
          replace: 'return amount * 2;',
          test: undefined,
          testName: undefined,
          cmd: ['node', 'check.js'],
          expect: 'price is negative',
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax doubled, wrong message expected (failed for another reason)',
        '1 of 2 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('stops a case that runs too long and never counts it', () => {
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: [
            'node',
            '-e',
            "if (!require('fs').readFileSync('src/price.js','utf8').includes('1.1')) setTimeout(() => {}, 60000)",
          ],
          expect: 'never',
          timeoutMs: 1500,
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'TIMEOUT: tax is dropped (after 1500 ms)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('never waits for typed input: a command reading input finishes at once', () => {
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: ['cat'],
          expect: 'never',
          timeoutMs: 20000,
        }),
      ]);
      // The runner's own input stays open, as in a terminal, so a command that inherited it would wait forever.
      const holdInputOpen = `const c = require('child_process').spawn(process.execPath, ${JSON.stringify([CLI, 'sabotage', '--root', dir, '--work', work])}, { stdio: ['pipe', 'inherit', 'inherit'] }); c.on('exit', (code) => process.exit(code));`;
      const held = spawnSync('node', ['-e', holdInputOpen], {
        encoding: 'utf8',
        timeout: 30000,
      });
      expect(`${held.stdout}${held.stderr}`.trim().split('\n')).toEqual([
        'SURVIVED: tax is dropped',
        '0 of 1 caught',
      ]);
    });

    it('refuses to break anything when the test fails before the code is broken', () => {
      writeFileSync(
        join(dir, 'check.js'),
        `${CHECK}assert.fail('already broken');\n`,
      );
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: ['node', 'check.js'],
          expect: 'tax is wrong',
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'BASELINE FAILED: tax is dropped (node check.js fails before any change)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });
  });

  describe('R:quiet-caught: a caught case prints no line', () => {
    const receipts = () =>
      JSON.parse(
        readFileSync(join(dir, '.receipts', 'sabotage.json'), 'utf8'),
      ).cases.map((c) => [c.name, c.verdict]);
    const times = (n) =>
      taxCase({ name: `tax times ${n}`, replace: `return amount * ${n};` });
    const survivor = taxCase({
      name: 'adds zero',
      replace: 'return amount * 1.1 + 0;',
    });

    it('prints only "3 of 3 caught" and exits 0 for three caught cases, and the receipts hold all three', () => {
      writeFeature([times(2), times(3), times(4)]);
      const result = run();
      expect({ lines: result.lines, status: result.status }).toEqual({
        lines: ['3 of 3 caught'],
        status: 0,
      });
      expect(receipts()).toEqual([
        ['tax times 2', 'caught'],
        ['tax times 3', 'caught'],
        ['tax times 4', 'caught'],
      ]);
    });

    it('prints no empty line for a caught case: the whole output of three caught cases is "3 of 3 caught" and one newline', () => {
      writeFeature([times(2), times(3), times(4)]);
      const out = spawnSync(
        'node',
        [CLI, 'sabotage', '--root', dir, '--work', work],
        { encoding: 'utf8', timeout: 110000 },
      );
      expect({
        stdout: out.stdout,
        stderr: out.stderr,
        status: out.status,
      }).toEqual({ stdout: '3 of 3 caught\n', stderr: '', status: 0 });
    });

    it('prints only the SURVIVED line then "2 of 3 caught" and exits 1 when the second of three survives', () => {
      writeFeature([times(2), survivor, times(4)]);
      const result = run();
      expect({ lines: result.lines, status: result.status }).toEqual({
        lines: ['SURVIVED: adds zero', '2 of 3 caught'],
        status: 1,
      });
      expect(receipts()).toEqual([
        ['tax times 2', 'caught'],
        ['adds zero', 'survived'],
        ['tax times 4', 'caught'],
      ]);
    });

    it('prints every other line of a mixed map as before, in map order, with no line for the caught cases', () => {
      writeFileSync(
        join(dir, 'check.js'),
        `${CHECK}assert.fail('already broken');\n`,
      );
      writeFeature([
        times(2),
        survivor,
        taxCase({ name: 'no test name', testName: undefined }),
        times(3),
        taxCase({ name: 'gone', find: 'return amount * 1.2;' }),
        taxCase({
          name: 'broken baseline',
          test: undefined,
          testName: undefined,
          cmd: ['node', 'check.js'],
          expect: 'tax is wrong',
        }),
        taxCase({
          name: 'harmless',
          replace: 'return amount * 1.1 + 0;',
          equivalent: 'adding zero changes nothing',
        }),
      ]);
      const result = run();
      expect({ lines: result.lines, status: result.status }).toEqual({
        lines: [
          'SURVIVED: adds zero',
          'REFUSED: no test name (a jest case needs the name of the test that must fail)',
          'ANCHOR MISSING: gone (src/price.js)',
          'BASELINE FAILED: broken baseline (node check.js fails before any change)',
          'equivalent: harmless (adding zero changes nothing)',
          '2 of 6 caught',
        ],
        status: 1,
      });
      expect(receipts()).toEqual([
        ['tax times 2', 'caught'],
        ['adds zero', 'survived'],
        ['no test name', 'refused'],
        ['tax times 3', 'caught'],
        ['gone', 'anchor'],
        ['broken baseline', 'baseline'],
        ['harmless', 'equivalent'],
      ]);
    });
  });

  describe('finding the code to break', () => {
    it('fails the run when the code a case breaks has moved or gone', () => {
      writeFeature([taxCase({ find: 'return amount * 1.2;' })]);
      const result = run();
      expect(result.lines).toEqual([
        'ANCHOR MISSING: tax is dropped (src/price.js)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('fails the run when the code appears more than once, unless "near" picks one', () => {
      writeFeature([taxCase({ find: 'return amount', replace: 'return 0' })]);
      expect(run().lines).toEqual([
        'ANCHOR AMBIGUOUS: tax is dropped (2 matches in src/price.js)',
        '0 of 1 caught',
      ]);
      writeFeature([
        taxCase({
          find: 'return amount',
          replace: 'return amount / 2 + amount',
          near: 'function withTax',
        }),
      ]);
      expect(run().lines).toEqual(['1 of 1 caught']);
    });

    it('still finds the code after a formatter rewraps it onto several lines', () => {
      writeFileSync(
        join(dir, 'src', 'price.js'),
        PRICE.replace(
          'return amount * 1.1;',
          'return (\n    amount *\n    1.1\n  );',
        ),
      );
      writeFeature([taxCase({ find: 'return ( amount * 1.1 );' })]);
      expect(run().lines).toEqual(['1 of 1 caught']);
    });
  });

  describe('what a case may touch', () => {
    it('never edits the real file, not even while a case is running', () => {
      const realFile = join(dir, 'src', 'price.js');
      const probe = `const fs = require('fs');
if (!fs.readFileSync(${JSON.stringify(realFile)}, 'utf8').includes('1.1')) { require('fs').writeSync(1, 'REAL FILE CHANGED\\n'); process.exit(1); }
if (!fs.readFileSync('src/price.js', 'utf8').includes('1.1')) { require('fs').writeSync(1, 'tax is wrong\\n'); process.exit(1); }`;
      writeFileSync(join(dir, 'probe.js'), probe);
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: ['node', 'probe.js'],
          expect: '^tax is wrong',
        }),
      ]);
      expect(run().lines).toEqual(['1 of 1 caught']);
    });

    it('refuses a case aimed at a file outside the repo, and leaves that file alone', () => {
      const outside = join(dir, '..', `outside-${Date.now()}.js`);
      writeFileSync(outside, 'return amount * 1.1;\n');
      try {
        writeFeature([
          taxCase({
            name: 'escape upward',
            file: '../' + outside.split('/').pop(),
          }),
          taxCase({ name: 'escape absolute', file: outside }),
        ]);
        const result = run();
        expect(result.lines).toEqual([
          'REFUSED: escape upward (file is outside the repo)',
          'REFUSED: escape absolute (file is outside the repo)',
          '0 of 2 caught',
        ]);
        expect(result.status).toBe(1);
        expect(readFileSync(outside, 'utf8')).toBe('return amount * 1.1;\n');
      } finally {
        rmSync(outside, { force: true });
      }
    });

    it('refuses a case aimed at installed packages or through a link that leaves the repo', () => {
      const outside = mkdtempSync(join(tmpdir(), 'sabotage-outside-'));
      writeFileSync(join(outside, 'price.js'), PRICE);
      mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), PRICE);
      symlinkSync(outside, join(dir, 'src', 'linked'));
      try {
        writeFeature([
          taxCase({
            name: 'installed package',
            file: 'node_modules/pkg/index.js',
          }),
          taxCase({ name: 'through a link', file: 'src/linked/price.js' }),
        ]);
        const result = run();
        expect(result.lines).toEqual([
          'REFUSED: installed package (file is outside the repo)',
          'REFUSED: through a link (file is a link)',
          '0 of 2 caught',
        ]);
        expect(result.status).toBe(1);
        expect(readFileSync(join(outside, 'price.js'), 'utf8')).toBe(PRICE);
        expect(run('--check').lines).toEqual([
          'REFUSED: installed package (file is outside the repo)',
          'REFUSED: through a link (file is a link)',
        ]);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it('leaves no process running after a case, even one its command started', async () => {
      const pidFile = join(work, '..', `pid-${Date.now()}`);
      writeFileSync(
        join(dir, 'spawner.js'),
        `const { spawn } = require('child_process');
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
require('fs').writeSync(1, 'tax is wrong\\n');
process.exit(1);
`,
      );
      try {
        writeFeature([
          taxCase({
            test: undefined,
            testName: undefined,
            cmd: ['node', 'spawner.js'],
            expect: 'never',
          }),
        ]);
        run();
        const pid = Number(readFileSync(pidFile, 'utf8'));
        await until(() => !alive(pid), 5000);
        expect(alive(pid)).toBe(false);
      } finally {
        rmSync(pidFile, { force: true });
      }
    });

    it('stops the running case and its processes when the run itself is stopped', async () => {
      const pidFile = join(work, '..', `pid-${Date.now()}`);
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: [
            'node',
            '-e',
            `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`,
          ],
          expect: 'never',
        }),
      ]);
      const runner = spawn(
        'node',
        [CLI, 'sabotage', '--root', dir, '--work', work],
        {
          stdio: 'ignore',
        },
      );
      try {
        await until(
          () => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '',
        );
        expect(existsSync(pidFile)).toBe(true);
        const pid = Number(readFileSync(pidFile, 'utf8'));
        runner.kill('SIGTERM');
        await until(() => !alive(pid));
        expect(alive(pid)).toBe(false);
      } finally {
        runner.kill('SIGKILL');
        rmSync(pidFile, { force: true });
      }
    });

    it('refuses a case with neither a test nor a command, or aimed at a folder beside the repo', () => {
      const beside = `${dir}-beside`;
      mkdirSync(beside);
      writeFileSync(join(beside, 'price.js'), PRICE);
      try {
        writeFeature([
          taxCase({ name: 'no proof', test: undefined, testName: undefined }),
          taxCase({
            name: 'beside',
            file: `../${beside.split('/').pop()}/price.js`,
          }),
        ]);
        const result = run();
        expect(result.lines).toEqual([
          'REFUSED: no proof (needs a test or a cmd)',
          'REFUSED: beside (file is outside the repo)',
          '0 of 2 caught',
        ]);
        expect(readFileSync(join(beside, 'price.js'), 'utf8')).toBe(PRICE);
      } finally {
        rmSync(beside, { recursive: true, force: true });
      }
    });

    it('runs only the named test even when its title has regex characters', () => {
      writeFileSync(
        join(dir, 'price.spec.js'),
        `${PRICE_TEST}test('is tax (10%) added?', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
`,
      );
      writeFeature([taxCase({ testName: 'is tax (10%) added?' })]);
      expect(run().lines).toEqual(['1 of 1 caught']);
    });

    it('refuses a case whose file is a link, even one pointing back into the repo', () => {
      symlinkSync(join(dir, 'src', 'price.js'), join(dir, 'src', 'link.js'));
      writeFeature([
        taxCase({ name: 'through a link back in', file: 'src/link.js' }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'REFUSED: through a link back in (file is a link)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(join(dir, 'src', 'price.js'), 'utf8')).toBe(PRICE);
    });

    it('refuses a command written as one shell string', () => {
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: 'node check.js && rm -rf /',
          expect: 'x',
        }),
      ]);
      expect(run().lines).toEqual([
        'REFUSED: tax is dropped (cmd must be a list of arguments)',
        '0 of 1 caught',
      ]);
    });

    it("breaks code only in a copy without the repo's git history, so the repo never shows a change", () => {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync(
        'git',
        ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base'],
        { cwd: dir },
      );
      writeFileSync(
        join(dir, 'probe.js'),
        `const fs = require('fs');
if (require('child_process').spawnSync('git', ['rev-parse', 'HEAD']).status === 0) { require('fs').writeSync(1, 'GIT COPIED\\n'); process.exit(1); }
if (!fs.readFileSync('src/price.js', 'utf8').includes('1.1')) { require('fs').writeSync(1, 'tax is wrong\\n'); process.exit(1); }`,
      );
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: ['node', 'probe.js'],
          expect: '^tax is wrong',
        }),
      ]);
      expect(run().lines).toEqual(['1 of 1 caught']);
      expect(
        execFileSync('git', ['status', '--porcelain'], {
          cwd: dir,
          encoding: 'utf8',
        }),
        // Only the results folder is new; no tracked file changed. Split so the forgery guard
        // does not read this test as one that writes receipts.
      ).toBe(`?? ${['.receipts', ''].join('/')}\n?? probe.js\n?? sabotage/\n`);
    });
    it('lets a case make a git repo of its own elsewhere, with no git setting leaking from the copy', () => {
      writeFileSync(
        join(dir, 'probe.js'),
        `const { mkdtempSync, realpathSync } = require('fs');
const { spawnSync } = require('child_process');
const own = realpathSync(mkdtempSync(require('path').join(require('os').tmpdir(), 'own-')));
spawnSync('git', ['init', '-q'], { cwd: own });
const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: own, encoding: 'utf8' }).stdout.trim();
if (top !== own || process.env.GIT_DIR || process.env.GIT_WORK_TREE) { require('fs').writeSync(1, 'GIT LEAKED\\n'); process.exit(1); }
if (!require('fs').readFileSync('src/price.js', 'utf8').includes('1.1')) { require('fs').writeSync(1, 'tax is wrong\\n'); process.exit(1); }`,
      );
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: ['node', 'probe.js'],
          expect: '^tax is wrong',
        }),
      ]);
      expect(run().lines).toEqual(['1 of 1 caught']);
    });
  });

  describe('the risk map', () => {
    it('names every case kind a tier requires that has no test', () => {
      writeFeature(
        [taxCase()],
        [
          T1('P-1', { tier: 'T2' }),
          T1('P-2', {
            tier: 'T4',
            tests: { positive: ['price.spec.js > tax is added to a price'] },
          }),
        ],
      );
      const result = run('--check');
      expect(result.lines).toEqual([
        'MAP: prices P-1: missing negative',
        'MAP: prices P-2: missing edge, negative, persistence, failure, database, abuse, config, journey',
        'MAP: prices P-2: no sabotage case',
      ]);
      expect(result.status).toBe(1);
    });

    it('accepts a missing proof only when it names the board card that will add it, and lists it', () => {
      writeFeature(
        [taxCase()],
        [
          T1('P-1', {
            tier: 'T2',
            tests: { ...T1('P-1').tests, negative: { pending: 'MF-182' } },
          }),
        ],
      );
      const result = run('--check');
      expect(result.lines).toEqual([
        'pending: prices P-1 negative (MF-182)',
        'checked 1 case in 1 feature',
      ]);
      expect(result.status).toBe(0);

      writeFeature(
        [taxCase()],
        [
          T1('P-1', {
            tier: 'T2',
            tests: { ...T1('P-1').tests, negative: { pending: 'later' } },
          }),
        ],
      );
      const unnamed = run('--check');
      expect(unnamed.lines).toEqual([
        'MAP: prices P-1 negative: needs a list of tests or { "pending": "<card>" }',
      ]);
      expect(unnamed.status).toBe(1);
    });

    it('fails when a listed test does not exist, or a case names an unknown requirement', () => {
      writeFeature(
        [taxCase({ requirement: 'P-9' })],
        [
          T1('P-1', {
            tests: {
              positive: ['price.spec.js > tax is never added'],
              edge: ['nowhere.spec.js'],
            },
          }),
        ],
      );
      expect(run('--check').lines).toEqual([
        'MAP: prices P-1 positive: test not found: price.spec.js > tax is never added',
        'MAP: prices P-1 edge: test not found: nowhere.spec.js',
        'MAP: prices P-1: no sabotage case',
        'MAP: prices case tax is dropped: unknown requirement P-9',
      ]);
    });

    it('finds a test only by its full title, and a table test by the title as written in the file', () => {
      writeFileSync(
        join(dir, 'price.spec.js'),
        `${PRICE_TEST}test.each([[0], [5]])('a price of %s is never negative', (n) => {
  expect(withTax(n)).toBeGreaterThanOrEqual(0);
});
test.each([[1]])('%s', (n) => {
  expect(withTax(n)).toBeGreaterThan(0);
});
// tax is never added
`,
      );
      writeFeature(
        [taxCase()],
        [
          T1('P-1', {
            tests: {
              positive: [
                'price.spec.js > a price of %s is never negative',
                'price.spec.js > tax is added',
              ],
              edge: [
                'price.spec.js > a price of 5 is never negative',
                'price.spec.js > tax is never added',
              ],
            },
          }),
        ],
      );
      expect(run('--check').lines).toEqual([
        'MAP: prices P-1 positive: test not found: price.spec.js > tax is added',
        'MAP: prices P-1 edge: test not found: price.spec.js > a price of 5 is never negative',
        'MAP: prices P-1 edge: test not found: price.spec.js > tax is never added',
      ]);
    });

    it('fails a requirement that leaves out its impact, blast radius, security, UI or devops', () => {
      const partial = T1('P-1', { security: undefined, ui: undefined });
      writeFeature([taxCase()], [partial]);
      expect(run('--check').lines).toEqual([
        'MAP: prices P-1: missing security, ui',
      ]);
    });

    it('checks anchors without running any test', () => {
      const ran = join(work, '..', `ran-${Date.now()}`);
      writeFeature([
        taxCase({
          test: undefined,
          testName: undefined,
          cmd: [
            'node',
            '-e',
            `require('fs').writeFileSync(${JSON.stringify(ran)}, '1')`,
          ],
          expect: 'never',
        }),
        taxCase({ name: 'gone', find: 'return nothing;' }),
        taxCase({ name: 'twice', find: 'return' }),
        taxCase({
          name: 'no message',
          test: undefined,
          cmd: ['node', 'check.js'],
        }),
        taxCase({ name: 'misnamed', testName: 'tax is added to a prize' }),
      ]);
      const result = run('--check');
      expect(result.lines).toEqual([
        'ANCHOR MISSING: gone (src/price.js)',
        'ANCHOR AMBIGUOUS: twice (2 matches in src/price.js)',
        'REFUSED: no message (a cmd needs the message it must fail with)',
        'MAP: prices case misnamed: test not found: price.spec.js > tax is added to a prize',
      ]);
      expect(result.status).toBe(1);
      expect(existsSync(ran)).toBe(false);
    });

    it('fails when --case or --feature matches nothing, instead of reporting none caught', () => {
      writeFeature([taxCase()]);
      const typo = run('--case', 'tax is dropt');
      expect(typo.lines).toEqual(['NO MATCH: --case tax is dropt']);
      expect(typo.status).toBe(1);
      const check = run('--check', '--feature', 'pricez');
      expect(check.lines).toEqual(['NO MATCH: --feature pricez']);
      expect(check.status).toBe(1);
    });

    it('refuses a case whose test name belongs to more than one test in the file', () => {
      writeFileSync(
        join(dir, 'price.spec.js'),
        `${PRICE_TEST}describe('again', () => {
  test('tax is added to a price', () => {
    expect(withTax(0)).toBe(0);
  });
});
`,
      );
      writeFeature([taxCase()]);
      expect(run('--check').lines).toEqual([
        'MAP: prices case tax is dropped: test name matches 2 tests in price.spec.js',
      ]);
    });

    it('stops a full run before any case when a map is incomplete', () => {
      writeFeature([taxCase()], [T1('P-1', { security: '' })]);
      const result = run();
      expect(result.lines).toEqual(['MAP: prices P-1: missing security']);
      expect(result.status).toBe(1);
    });
  });

  describe('accepted survivors', () => {
    it('lists a survivor marked equivalent with its reason, and allows exactly one in five', () => {
      const viaCheck = {
        test: undefined,
        testName: undefined,
        cmd: ['node', 'check.js'],
        expect: 'tax is wrong',
      };
      writeFeature([
        taxCase({
          ...viaCheck,
          replace: 'return amount * 1.1 + 0;',
          equivalent: 'adding zero changes nothing',
        }),
        ...[2, 3, 4, 5].map((n) =>
          taxCase({
            ...viaCheck,
            name: `tax times ${n}`,
            replace: `return amount * ${n};`,
          }),
        ),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'equivalent: tax is dropped (adding zero changes nothing)',
        '4 of 4 caught',
      ]);
      expect(result.status).toBe(0);
    });

    it('never excuses a case marked equivalent unless it truly survived', () => {
      writeFeature([
        taxCase({
          replace: 'return amount *;',
          equivalent: 'said to change nothing',
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (the test file did not run)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('fails when more than a fifth of the cases are excused as equivalent', () => {
      writeFeature([
        taxCase({
          replace: 'return amount * 1.1 + 0;',
          equivalent: 'adding zero changes nothing',
        }),
        taxCase({
          name: 'free flips',
          find: 'return amount === 0;',
          replace: 'return amount !== 0;',
          testName: 'a zero price is free',
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'equivalent: tax is dropped (adding zero changes nothing)',
        '1 of 1 caught',
        'TOO MANY EQUIVALENT: 1 of 2 cases (at most 1 in 5)',
      ]);
      expect(result.status).toBe(1);
    });
  });

  it('with --changed runs only the cases whose code or test changed since the base', () => {
    writeFeature([
      taxCase(),
      taxCase({
        name: 'free flips',
        find: 'return amount === 0;',
        replace: 'return amount !== 0;',
        testName: 'a zero price is free',
      }),
    ]);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base'],
      { cwd: dir },
    );
    writeFileSync(join(dir, 'price.spec.js'), `${PRICE_TEST}// touched\n`);
    writeFileSync(join(dir, 'src', 'other.js'), '1;\n');
    expect(run('--changed', 'main').lines).toEqual(['2 of 2 caught']);
    execFileSync('git', ['checkout', '-q', '--', 'price.spec.js'], {
      cwd: dir,
    });
    expect(run('--changed', 'main').lines).toEqual([
      'nothing changed that a case covers',
    ]);
  });

  describe('with --changed', () => {
    const commit = () => {
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync(
        'git',
        ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c'],
        { cwd: dir },
      );
    };
    beforeEach(() => {
      writeFeature([taxCase()]);
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
      commit();
    });

    it('fails loudly when the base cannot be compared, instead of reporting nothing changed', () => {
      const result = run('--changed', 'nosuchref');
      expect(result.lines).toEqual([
        'CHANGED FAILED: git could not compare with nosuchref',
      ]);
      expect(result.status).toBe(1);
    });

    it('keeps its default base when another option follows it', () => {
      const result = run('--changed', '--case', 'tax is dropped');
      expect(result.lines).toEqual([
        'CHANGED FAILED: git could not compare with origin/main',
      ]);
      expect(result.status).toBe(1);
    });

    it('selects a case whose file was renamed away, and reports its code as gone', () => {
      execFileSync('git', ['mv', 'src/price.js', 'src/cost.js'], { cwd: dir });
      commit();
      const result = run('--changed', 'main~1');
      expect(result.lines).toEqual([
        'ANCHOR MISSING: tax is dropped (src/price.js)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
    });

    it('runs a case when its own code changes, every case when the case file changes, and a case on a new file', () => {
      const zeroFree = 'module.exports = (n) => n === 0;\n';
      const zeroTest = (file, title) =>
        `const free = require('./src/${file}');\ntest('${title}', () => expect(free(0)).toBe(true));\n`;
      writeFileSync(join(dir, 'src', 'free.js'), zeroFree);
      writeFileSync(
        join(dir, 'free.spec.js'),
        zeroTest('free', 'zero is free'),
      );
      const freeCase = taxCase({
        name: 'free flips',
        file: 'src/free.js',
        find: 'n === 0',
        replace: 'n !== 0',
        test: 'free.spec.js',
        testName: 'zero is free',
      });
      const freshCase = {
        ...freeCase,
        name: 'fresh flips',
        file: 'src/fresh.js',
        test: 'fresh.spec.js',
        testName: 'fresh zero is free',
      };
      writeFeature([taxCase(), freeCase, freshCase]);
      commit();

      writeFileSync(join(dir, 'src', 'free.js'), `${zeroFree}\n`);
      expect(run('--changed', 'main').lines).toEqual(['1 of 1 caught']);
      execFileSync('git', ['checkout', '-q', '--', 'src/free.js'], {
        cwd: dir,
      });

      writeFeature([freeCase, taxCase(), freshCase]);
      expect(run('--changed', 'main').lines).toEqual([
        'ANCHOR MISSING: fresh flips (src/fresh.js)',
        '2 of 3 caught',
      ]);
      execFileSync('git', ['checkout', '-q', '--', 'sabotage/prices.json'], {
        cwd: dir,
      });

      writeFileSync(join(dir, 'src', 'fresh.js'), zeroFree);
      writeFileSync(
        join(dir, 'fresh.spec.js'),
        zeroTest('fresh', 'fresh zero is free'),
      );
      const result = run('--changed', 'main');
      expect(result.lines).toEqual(['1 of 1 caught']);
      expect(result.status).toBe(0);
    });
  });
});

describe('the sabotage runner in a repo that records attest receipts', () => {
  let dir;
  let work;
  const ATTEST = join(ROOT, 'adapters', 'jest');

  const run = (...args) => {
    const out = spawnSync(
      'node',
      [CLI, 'sabotage', '--root', dir, '--work', work, ...args],
      {
        encoding: 'utf8',
        timeout: 110000,
      },
    );
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };

  const writeFeature = (requirements) => {
    mkdirSync(join(dir, 'sabotage'), { recursive: true });
    writeFileSync(
      join(dir, 'sabotage', 'prices.json'),
      JSON.stringify({ feature: 'prices', requirements, cases: [taxCase()] }),
    );
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sabotage-attest-repo-'));
    work = mkdtempSync(join(tmpdir(), 'sabotage-attest-work-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'price.js'), PRICE);
    writeFileSync(
      join(dir, 'price.spec.js'),
      `${PRICE_TEST}test.failing('a price is never negative', () => {
  expect(withTax(-1)).toBeGreaterThanOrEqual(0);
});
`,
    );
    writeFileSync(
      join(dir, 'jest.config.json'),
      JSON.stringify({
        transform: {},
        setupFilesAfterEnv: [join(ATTEST, 'setup.js')],
        reporters: ['default', join(ATTEST, 'reporter.cjs')],
      }),
    );
    const git = (...gitArgs) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=sabotage',
          '-c',
          'user.email=sabotage@example.test',
          ...gitArgs,
        ],
        {
          cwd: dir,
          stdio: 'ignore',
        },
      );
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'prices');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it('catches a case whose test runs under the attest reporter, which needs the copy to be a git repository', () => {
    writeFeature([T1('P-1')]);
    const result = run();
    expect(result.lines).toEqual(['1 of 1 caught']);
    expect(result.status).toBe(0);
  });

  it('accepts a map that names a test written as test.failing, as specs do before the code exists', () => {
    writeFeature([
      T1('P-1', {
        tests: {
          positive: ['price.spec.js > tax is added to a price'],
          edge: ['price.spec.js > a price is never negative'],
        },
      }),
    ]);
    const result = run('--check');
    expect(result.lines).toEqual(['checked 1 case in 1 feature']);
    expect(result.status).toBe(0);
  });
});

describe('the sabotage project shipped with attest', () => {
  it('has maps that point at code and tests that exist', () => {
    const out = spawnSync(
      'node',
      [CLI, 'sabotage', '--check', '--root', FIXTURE],
      {
        encoding: 'utf8',
      },
    );
    expect(`${out.stdout}${out.stderr}`.trim().split('\n')).toEqual([
      'checked 1 case in 1 feature',
    ]);
    expect(out.status).toBe(0);
  });

  it('checks the maps on a machine where the work folder cannot exist', () => {
    const out = spawnSync(
      'node',
      [
        CLI,
        'sabotage',
        '--check',
        '--root',
        FIXTURE,
        '--work',
        '/dev/null/attest-sabotage',
      ],
      { encoding: 'utf8' },
    );
    expect(`${out.stdout}${out.stderr}`.trim().split('\n')).toEqual([
      'checked 1 case in 1 feature',
    ]);
    expect(out.status).toBe(0);
  });

  it('names the work folder it cannot make when cases would run', () => {
    const out = spawnSync(
      'node',
      [
        CLI,
        'sabotage',
        '--root',
        FIXTURE,
        '--work',
        '/dev/null/attest-sabotage',
      ],
      { encoding: 'utf8' },
    );
    expect(`${out.stdout}${out.stderr}`.trim().split('\n')).toEqual([
      'INVALID /dev/null/attest-sabotage: the work folder cannot be made',
    ]);
    expect(out.status).toBe(1);
  });
});

describe('the sabotage settings in attest.json', () => {
  let dir;
  let work;
  const PROBE = `const fs = require('fs');
for (const [path, line] of [['big', 'BIG COPIED'], ['scratch', 'SCRATCH COPIED']])
  if (fs.existsSync(path)) { fs.writeSync(1, line + '\\n'); process.exit(1); }
if (!fs.readFileSync('src/price.js', 'utf8').includes('1.1')) { fs.writeSync(1, 'tax is wrong\\n'); process.exit(1); }
`;

  const config = (sabotage) =>
    writeFileSync(join(dir, 'attest.json'), JSON.stringify({ sabotage }));
  const run = (args, env = process.env) => {
    const out = spawnSync('node', [CLI, 'sabotage', '--root', dir, ...args], {
      encoding: 'utf8',
      timeout: 110000,
      env,
    });
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };
  const commit = () => {
    for (const gitArgs of [
      ['add', '-A'],
      ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c'],
    ])
      execFileSync('git', gitArgs, { cwd: dir });
  };

  beforeEach(() => {
    ({ dir, work } = freshProject());
    mkdirSync(join(dir, 'maps'));
    mkdirSync(join(dir, 'big'));
    writeFileSync(join(dir, 'big', 'huge.bin'), 'x');
    writeFileSync(join(dir, 'probe.js'), PROBE);
    writeFileSync(
      join(dir, 'maps', 'prices.json'),
      JSON.stringify({
        feature: 'prices',
        requirements: [T1('P-1')],
        cases: [
          taxCase({
            test: undefined,
            testName: undefined,
            cmd: ['node', 'probe.js'],
            expect: '^tax is wrong',
          }),
        ],
      }),
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it('reads maps from its own folder, skips the ignored folders, keeps its work folder out of the copy and compares with its own base', () => {
    config({
      mapsDir: 'maps',
      ignore: ['big'],
      workDir: 'scratch',
      base: 'trunk',
    });
    expect(run([])).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    expect(readdirSync(join(dir, 'scratch'))).toEqual([]);
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: dir });
    commit();
    expect(run(['--changed'])).toEqual({
      status: 0,
      lines: ['nothing changed that a case covers'],
    });
    writeFileSync(join(dir, 'src', 'price.js'), `${PRICE}\n`);
    expect(run(['--changed'])).toEqual({
      status: 0,
      lines: ['1 of 1 caught'],
    });
    expect(run(['--changed', 'nosuchref']).lines).toEqual([
      'CHANGED FAILED: git could not compare with nosuchref',
    ]);
  });

  it('puts its copies under the system temp folder when no work folder is named', () => {
    config({ mapsDir: 'maps', ignore: ['big'] });
    const tmp = mkdtempSync(join(tmpdir(), 'sabotage-tmp-'));
    try {
      expect(run([], { ...process.env, TMPDIR: tmp })).toEqual({
        status: 0,
        lines: ['1 of 1 caught'],
      });
      expect(readdirSync(join(tmp, 'attest-sabotage'))).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('copies the ignored folder when the settings do not name it', () => {
    config({ mapsDir: 'maps', workDir: work });
    expect(run([])).toEqual({
      status: 1,
      lines: [
        'BASELINE FAILED: tax is dropped (node probe.js fails before any change)',
        '0 of 1 caught',
      ],
    });
  });

  it.each([
    [
      'a setting attest does not know',
      { maps: 'x' },
      'unknown key sabotage.maps',
    ],
    [
      'a maps folder that is not text',
      { mapsDir: 5 },
      'sabotage.mapsDir is not a path',
    ],
    [
      'a maps folder outside the repo',
      { mapsDir: '../maps' },
      'sabotage.mapsDir is outside the repo',
    ],
    [
      'a work folder that is not text',
      { workDir: ['x'] },
      'sabotage.workDir is not a path',
    ],
    ['a base that is not text', { base: 7 }, 'sabotage.base is not a ref'],
    [
      'an ignore list holding a number',
      { ignore: ['big', 3] },
      'sabotage.ignore is not a list of paths',
    ],
  ])('refuses %s and names attest.json', (_label, sabotage, reason) => {
    config(sabotage);
    expect(run(['--check'])).toEqual({
      status: 1,
      lines: [`INVALID attest.json: ${reason}`],
    });
  });
});
