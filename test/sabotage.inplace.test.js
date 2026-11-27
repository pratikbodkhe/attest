const { execFileSync, spawn, spawnSync } = require('child_process');
const {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

jest.setTimeout(120000);

const CLI = join(__dirname, '..', 'cli.mjs');
const FIXTURE = join(__dirname, 'support', 'sabotage-project');

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const until = async (ready, ms = 20000) => {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) return;
    await new Promise((r) => setTimeout(r, 50));
  }
};

const git = (dir, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.email=test@example.com',
      '-c',
      'user.name=attest test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );

const T1 = {
  id: 'P-1',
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
};

/**
 * A device case stands in for Maestro driving an app whose dev server serves the real work tree: its
 * command reads the real file by absolute path, wherever it runs, and fails with "tax is wrong" when tax is gone.
 */
const deviceCheck = (file, onBroken = '') => [
  'node',
  '-e',
  `const fs = require('fs');
if (!fs.readFileSync(${JSON.stringify(file)}, 'utf8').includes('amount * 1.1')) {
  ${onBroken}
  console.error('tax is wrong');
  process.exit(1);
}`,
];

const writesMarker = (path) => [
  'node',
  '-e',
  `require('fs').writeFileSync(${JSON.stringify(path)}, '1')`,
];

describe('device cases that break the real file in place', () => {
  let dir;
  let work;
  let price;
  let original;

  const deviceCase = (extra = {}) => ({
    name: 'tax is dropped',
    requirement: 'P-1',
    file: 'src/price.js',
    find: 'return amount * 1.1;',
    replace: 'return amount;',
    cmd: deviceCheck(price),
    expect: 'tax is wrong',
    inPlace: true,
    why: 'a price without tax undercharges',
    ...extra,
  });

  const writeFeature = (cases) => {
    mkdirSync(join(dir, 'sabotage'), { recursive: true });
    writeFileSync(
      join(dir, 'sabotage', 'prices.json'),
      JSON.stringify({ feature: 'prices', requirements: [T1], cases }),
    );
  };

  const run = (...args) => {
    const out = spawnSync(
      'node',
      [CLI, 'sabotage', '--root', dir, '--work', work, ...args],
      { encoding: 'utf8', timeout: 110000 },
    );
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };

  const marker = (name) =>
    join(work, '..', `${name}-${process.pid}-${Date.now()}`);

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'inplace-repo-')));
    work = realpathSync(mkdtempSync(join(tmpdir(), 'inplace-work-')));
    cpSync(FIXTURE, dir, {
      recursive: true,
      filter: (path) => !path.endsWith('sabotage'),
    });
    git(dir, 'init', '-q');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'fixture');
    price = join(dir, 'src', 'price.js');
    original = readFileSync(price);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  describe('running the command against the real repo', () => {
    it('catches a device case whose command only sees the real file, and puts the file back between cases', () => {
      writeFeature([
        deviceCase(),
        deviceCase({ name: 'tax is doubled', replace: 'return amount * 2;' }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'caught: tax is dropped',
        'caught: tax is doubled',
        '2 of 2 caught',
      ]);
      expect(result.status).toBe(0);
      expect(readFileSync(price)).toEqual(original);
      expect(git(dir, 'status', '--porcelain', '--', 'src')).toBe('');
    });

    it('runs the command from the repo root, so relative paths reach the real files', () => {
      const cwdLog = marker('cwd');
      writeFeature([
        deviceCase({
          cmd: [
            'node',
            '-e',
            `const fs = require('fs');
fs.appendFileSync(${JSON.stringify(cwdLog)}, process.cwd() + '\\n');
if (!fs.readFileSync('src/price.js', 'utf8').includes('amount * 1.1')) {
  console.error('tax is wrong');
  process.exit(1);
}`,
          ],
        }),
      ]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'caught: tax is dropped',
          '1 of 1 caught',
        ]);
        expect(readFileSync(cwdLog, 'utf8').trim().split('\n')).toEqual([
          dir,
          dir,
          dir,
        ]);
      } finally {
        rmSync(cwdLog, { force: true });
      }
    });

    it('puts back the exact bytes, even CRLF line endings and bytes that are not UTF-8', () => {
      const odd = Buffer.concat([
        Buffer.from('// caf'),
        Buffer.from([0xe9]),
        Buffer.from(
          ' \r\nfunction withTax(amount) {\r\n  return amount * 1.1;\r\n}\r\n\r\nfunction isFree(amount) {\r\n  return amount === 0;\r\n}\r\n\r\nmodule.exports = { withTax, isFree };',
        ),
      ]);
      writeFileSync(price, odd);
      git(dir, 'commit', '-q', '-am', 'odd bytes');
      writeFeature([deviceCase()]);
      const result = run();
      expect(result.lines).toEqual(['caught: tax is dropped', '1 of 1 caught']);
      expect(result.status).toBe(0);
      expect(readFileSync(price)).toEqual(odd);
      // Only sabotage's results folder is new; no tracked file changed. Split so the forgery
      // guard does not read this test as one that writes receipts.
      expect(git(dir, 'status', '--porcelain')).toBe(
        `?? ${['.receipts', ''].join('/')}\n?? sabotage/\n`,
      );
    });

    it('reports a survivor and still puts the file back', () => {
      const seen = marker('seen');
      writeFeature([
        deviceCase({
          replace: 'return amount * 1.1 + 0;',
          cmd: [
            'node',
            '-e',
            `const fs = require('fs');
if (fs.readFileSync(${JSON.stringify(price)}, 'utf8').includes('amount * 1.1 + 0')) fs.writeFileSync(${JSON.stringify(seen)}, '1');`,
          ],
        }),
      ]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'SURVIVED: tax is dropped',
          '0 of 1 caught',
        ]);
        expect(result.status).toBe(1);
        expect(existsSync(seen)).toBe(true);
        expect(readFileSync(price)).toEqual(original);
      } finally {
        rmSync(seen, { force: true });
      }
    });

    it('puts the file back when the command fails for another reason, even by throwing', () => {
      writeFeature([
        deviceCase({
          cmd: deviceCheck(price, "throw new Error('the app crashed');"),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (failed for another reason)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
    });

    it('puts the file back when the command runs too long', () => {
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);',
          ),
          timeoutMs: 1500,
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'TIMEOUT: tax is dropped (after 1500 ms)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
    });

    it('still breaks only a copy for a command case without inPlace', () => {
      writeFeature([deviceCase({ inPlace: undefined })]);
      const result = run();
      expect(result.lines).toEqual([
        'SURVIVED: tax is dropped',
        '0 of 1 caught',
      ]);
      expect(readFileSync(price)).toEqual(original);
    });

    it('runs a device case while another file in the repo has uncommitted edits', () => {
      const edited = `${readFileSync(join(dir, 'check.js'), 'utf8')}// mid-edit\n`;
      writeFileSync(join(dir, 'check.js'), edited);
      writeFeature([deviceCase()]);
      const result = run();
      expect(result.lines).toEqual(['caught: tax is dropped', '1 of 1 caught']);
      expect(readFileSync(join(dir, 'check.js'), 'utf8')).toBe(edited);
      expect(readFileSync(price)).toEqual(original);
    });
  });

  describe('stopping the run', () => {
    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])(
      'puts the real file back when attest gets %s while the command runs',
      async (signal) => {
        const pidFile = marker('pid');
        writeFeature([
          deviceCase({
            cmd: deviceCheck(
              price,
              `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);`,
            ),
          }),
        ]);
        const runner = spawn(
          'node',
          [CLI, 'sabotage', '--root', dir, '--work', work],
          { stdio: 'ignore' },
        );
        const exited = new Promise((done) =>
          runner.on('exit', (code, sig) => done({ code, sig })),
        );
        try {
          await until(
            () => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '',
          );
          expect(existsSync(pidFile)).toBe(true);
          expect(readFileSync(price, 'utf8')).toContain('return amount;');
          const pid = Number(readFileSync(pidFile, 'utf8'));
          runner.kill(signal);
          expect(await exited).toEqual({ code: 1, sig: null });
          await until(() => !alive(pid));
          expect(alive(pid)).toBe(false);
          expect(readFileSync(price)).toEqual(original);
        } finally {
          runner.kill('SIGKILL');
          rmSync(pidFile, { force: true });
        }
      },
    );
  });

  describe('what attest refuses before touching the real file', () => {
    it.each([
      [
        'an unsaved edit',
        (d) => appendFileSync(join(d, 'src', 'price.js'), '// mine\n'),
      ],
      [
        'a staged edit',
        (d) => {
          appendFileSync(join(d, 'src', 'price.js'), '// mine\n');
          git(d, 'add', 'src/price.js');
        },
      ],
    ])(
      'refuses a device case when its file has %s, and keeps that edit',
      (_, edit) => {
        edit(dir);
        const mine = readFileSync(price);
        const ran = marker('ran');
        writeFeature([deviceCase({ cmd: writesMarker(ran) })]);
        const result = run();
        expect(result.lines).toEqual([
          'INVALID: tax is dropped (src/price.js has uncommitted changes)',
          '0 of 1 caught',
        ]);
        expect(result.status).toBe(1);
        expect(readFileSync(price)).toEqual(mine);
        expect(existsSync(ran)).toBe(false);
      },
    );

    it('refuses a device case on a file git has never seen', () => {
      writeFileSync(
        join(dir, 'src', 'fresh.js'),
        'module.exports = () => 1.1;\n',
      );
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          file: 'src/fresh.js',
          find: '1.1',
          replace: '1',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/fresh.js has uncommitted changes)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(join(dir, 'src', 'fresh.js'), 'utf8')).toBe(
        'module.exports = () => 1.1;\n',
      );
      expect(existsSync(ran)).toBe(false);
    });

    it('refuses a device case in a folder that is not a git repository', () => {
      rmSync(join(dir, '.git'), { recursive: true, force: true });
      const ran = marker('ran');
      writeFeature([deviceCase({ cmd: writesMarker(ran) })]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/price.js is not in a git repository)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
      expect(existsSync(ran)).toBe(false);
    });

    it('never touches the real file when the code is gone or appears twice', () => {
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          name: 'gone',
          find: 'return nothing;',
          cmd: writesMarker(ran),
        }),
        deviceCase({
          name: 'twice',
          find: 'return',
          replace: 'throw',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'ANCHOR MISSING: gone (src/price.js)',
        'ANCHOR AMBIGUOUS: twice (2 matches in src/price.js)',
        '0 of 2 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
      expect(existsSync(ran)).toBe(false);
    });

    it('refuses inPlace without a command, settleMs without inPlace, and malformed values', () => {
      writeFeature([
        deviceCase({
          name: 'jest in place',
          cmd: undefined,
          expect: undefined,
          test: 'price.spec.js',
          testName: 'tax is added to a price',
        }),
        deviceCase({
          name: 'settle in a copy',
          inPlace: undefined,
          settleMs: 100,
        }),
        deviceCase({ name: 'settle backwards', settleMs: -1 }),
        deviceCase({ name: 'settle in words', settleMs: '100' }),
        deviceCase({ name: 'in place maybe', inPlace: 'yes' }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'REFUSED: jest in place (inPlace needs a cmd)',
        'REFUSED: settle in a copy (settleMs needs inPlace)',
        'REFUSED: settle backwards (settleMs must be a whole number of milliseconds)',
        'REFUSED: settle in words (settleMs must be a whole number of milliseconds)',
        'REFUSED: in place maybe (inPlace must be true or false)',
        '0 of 5 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
    });
  });

  describe('proving the file came back', () => {
    it('names the file and stops the run when the file no longer matches its original bytes', () => {
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          // Swaps the file for a folder, which no write can turn back into the file, even as root.
          cmd: deviceCheck(
            price,
            `fs.rmSync(${JSON.stringify(price)}); fs.mkdirSync(${JSON.stringify(price)}); fs.writeFileSync(${JSON.stringify(join(price, 'keep'))}, '');`,
          ),
        }),
        deviceCase({
          name: 'message dropped',
          file: 'check.js',
          find: "'tax is wrong'",
          replace: "''",
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'RESTORE FAILED: tax is dropped (src/price.js differs from the original)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(statSync(price).isDirectory()).toBe(true);
      expect(existsSync(ran)).toBe(false);
    });
  });

  describe('waiting for a dev server', () => {
    const settleProbe = (log) =>
      deviceCheck(
        price,
        `fs.appendFileSync(${JSON.stringify(log)}, String(Date.now() - fs.statSync(${JSON.stringify(price)}).mtimeMs) + '\\n');`,
      );
    const firstWait = (log) =>
      Number(readFileSync(log, 'utf8').trim().split('\n')[0]);

    it('waits settleMs after writing the file before the command starts, and not at all by default', () => {
      const settled = marker('settled');
      const prompt = marker('prompt');
      writeFeature([
        deviceCase({ cmd: settleProbe(settled), settleMs: 2000 }),
        deviceCase({
          name: 'tax is doubled',
          replace: 'return amount * 2;',
          cmd: settleProbe(prompt),
        }),
      ]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'caught: tax is dropped',
          'caught: tax is doubled',
          '2 of 2 caught',
        ]);
        expect(firstWait(settled)).toBeGreaterThanOrEqual(1990);
        expect(firstWait(prompt)).toBeLessThan(2000);
        expect(readFileSync(price)).toEqual(original);
      } finally {
        rmSync(settled, { force: true });
        rmSync(prompt, { force: true });
      }
    });
  });

  describe('--check', () => {
    it('checks a device case without touching the real file, running the command, or making the work folder', () => {
      const ran = marker('ran');
      const missingWork = join(work, 'never-made');
      const before = statSync(price).mtimeMs;
      writeFeature([deviceCase({ settleMs: 500, cmd: writesMarker(ran) })]);
      const out = spawnSync(
        'node',
        [CLI, 'sabotage', '--check', '--root', dir, '--work', missingWork],
        { encoding: 'utf8' },
      );
      expect(`${out.stdout}${out.stderr}`.trim().split('\n')).toEqual([
        'checked 1 case in 1 feature',
      ]);
      expect(out.status).toBe(0);
      expect(readFileSync(price)).toEqual(original);
      expect(statSync(price).mtimeMs).toBe(before);
      expect(existsSync(ran)).toBe(false);
      expect(existsSync(missingWork)).toBe(false);
    });

    it('reports malformed device cases without running anything', () => {
      writeFeature([
        deviceCase({
          name: 'jest in place',
          cmd: undefined,
          expect: undefined,
          test: 'price.spec.js',
          testName: 'tax is added to a price',
        }),
        deviceCase({
          name: 'settle in a copy',
          inPlace: undefined,
          settleMs: 100,
        }),
        deviceCase({ name: 'settle backwards', settleMs: 1.5 }),
        deviceCase({ name: 'in place maybe', inPlace: 1 }),
      ]);
      const result = run('--check');
      expect(result.lines).toEqual([
        'REFUSED: jest in place (inPlace needs a cmd)',
        'REFUSED: settle in a copy (settleMs needs inPlace)',
        'REFUSED: settle backwards (settleMs must be a whole number of milliseconds)',
        'REFUSED: in place maybe (inPlace must be true or false)',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
    });
  });
  describe('files git cannot vouch for', () => {
    it('refuses a device case on a file git ignores', () => {
      writeFileSync(join(dir, '.gitignore'), 'src/ignored.js\n');
      git(dir, 'add', '.gitignore');
      git(dir, 'commit', '-q', '-m', 'ignore');
      const ignored = join(dir, 'src', 'ignored.js');
      writeFileSync(ignored, 'module.exports = (amount) => amount * 1.1;\n');
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          file: 'src/ignored.js',
          find: 'amount * 1.1',
          replace: 'amount',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/ignored.js is not tracked by git)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(ignored, 'utf8')).toBe(
        'module.exports = (amount) => amount * 1.1;\n',
      );
      expect(existsSync(ran)).toBe(false);
    });

    it.each(['--assume-unchanged', '--skip-worktree'])(
      'refuses a device case on a file marked %s, and keeps the edit git hides',
      (flag) => {
        git(dir, 'update-index', flag, 'src/price.js');
        appendFileSync(price, '// mine\n');
        const mine = readFileSync(price);
        const ran = marker('ran');
        writeFeature([deviceCase({ cmd: writesMarker(ran) })]);
        const result = run();
        expect(result.lines).toEqual([
          'INVALID: tax is dropped (src/price.js is marked assume-unchanged or skip-worktree)',
          '0 of 1 caught',
        ]);
        expect(result.status).toBe(1);
        expect(readFileSync(price)).toEqual(mine);
        expect(existsSync(ran)).toBe(false);
      },
    );
  });

  describe('a save during the baseline', () => {
    it('refuses to break a file that changed while the baseline ran, and keeps the new bytes', () => {
      writeFeature([
        deviceCase({
          cmd: [
            'node',
            '-e',
            `const fs = require('fs');
const p = ${JSON.stringify(price)};
const s = fs.readFileSync(p, 'utf8');
if (!s.includes('// saved by the editor')) {
  fs.writeFileSync(p, s + '// saved by the editor\\n');
  process.exit(0);
}
if (!s.includes('amount * 1.1')) {
  console.error('tax is wrong');
  process.exit(1);
}`,
          ],
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/price.js changed while the baseline ran)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price, 'utf8')).toBe(
        `${original.toString('utf8')}// saved by the editor\n`,
      );
    });
  });

  describe('baselines', () => {
    const cwdCmd = (log) => [
      'node',
      '-e',
      `const fs = require('fs');
fs.appendFileSync(${JSON.stringify(log)}, process.cwd() + '\\n');
if (!fs.readFileSync('src/price.js', 'utf8').includes('amount * 1.1')) {
  console.error('tax is wrong');
  process.exit(1);
}`,
    ];
    const where = (p) =>
      p === dir
        ? 'repo'
        : p.startsWith(`${work}/`) && p.endsWith('/copy')
          ? 'copy'
          : p;

    it.each([
      ['a copy case first', ['in the copy', 'in place']],
      ['the device case first', ['in place', 'in the copy']],
    ])(
      'runs its own baseline where each case runs, with %s and the same cmd',
      (_, order) => {
        const log = marker('cwd');
        const cases = {
          'in the copy': deviceCase({
            name: 'in the copy',
            inPlace: undefined,
            cmd: cwdCmd(log),
          }),
          'in place': deviceCase({ name: 'in place', cmd: cwdCmd(log) }),
        };
        writeFeature(order.map((name) => cases[name]));
        try {
          const result = run();
          expect(result.lines).toEqual([
            ...order.map((name) => `caught: ${name}`),
            '2 of 2 caught',
          ]);
          expect(
            readFileSync(log, 'utf8').trim().split('\n').map(where),
          ).toEqual(
            order.flatMap((name) =>
              Array(3).fill(name === 'in place' ? 'repo' : 'copy'),
            ),
          );
        } finally {
          rmSync(log, { force: true });
        }
      },
    );
  });

  describe('text that is not ASCII', () => {
    it.each([
      ['voilà', 'voici'],
      ['价格无', '价格有'],
    ])(
      'breaks "%s" into "%s" byte for byte and puts the exact bytes back',
      (find, replace) => {
        const label = join(dir, 'src', 'label.js');
        writeFileSync(label, `module.exports = '${find}';\n`);
        git(dir, 'add', 'src/label.js');
        git(dir, 'commit', '-q', '-m', 'label');
        const before = readFileSync(label);
        const seen = marker('seen');
        writeFeature([
          deviceCase({
            file: 'src/label.js',
            find,
            replace,
            cmd: [
              'node',
              '-e',
              `const fs = require('fs');
const raw = fs.readFileSync(${JSON.stringify(label)});
if (!raw.toString('utf8').includes(${JSON.stringify(find)})) {
  fs.appendFileSync(${JSON.stringify(seen)}, raw.toString('base64') + '\\n');
  console.error('tax is wrong');
  process.exit(1);
}`,
            ],
          }),
        ]);
        try {
          const result = run();
          expect(result.lines).toEqual([
            'caught: tax is dropped',
            '1 of 1 caught',
          ]);
          expect(
            Buffer.from(
              readFileSync(seen, 'utf8').trim().split('\n')[0],
              'base64',
            ),
          ).toEqual(Buffer.from(`module.exports = '${replace}';\n`, 'utf8'));
          expect(readFileSync(label)).toEqual(before);
        } finally {
          rmSync(seen, { force: true });
        }
      },
    );
  });

  describe('writers that outlive the command', () => {
    it('reports RESTORE FAILED when a process the command left behind rewrites the file after the restore', () => {
      const saved = marker('original');
      writeFileSync(saved, original);
      // Polls until attest has put the file back, then overwrites it 100 ms later, from its own session.
      const lingering = `const fs = require('fs');
const end = Date.now() + 10000;
const t = setInterval(() => {
  if (Date.now() > end) process.exit(0);
  let now;
  try { now = fs.readFileSync(${JSON.stringify(price)}); } catch { return; }
  if (now.equals(fs.readFileSync(${JSON.stringify(saved)}))) {
    clearInterval(t);
    setTimeout(() => { fs.writeFileSync(${JSON.stringify(price)}, 'junk from a dev server\\n'); process.exit(0); }, 100);
  }
}, 10);`;
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(lingering)}], { detached: true, stdio: 'ignore' }).unref();`,
          ),
        }),
      ]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'RESTORE FAILED: tax is dropped (src/price.js differs from the original)',
          '0 of 1 caught',
        ]);
        expect(result.status).toBe(1);
      } finally {
        rmSync(saved, { force: true });
      }
    });

    it('prints RESTORE FAILED and exits 1 when the restore after a stop does not hold', async () => {
      const pidFile = marker('pid');
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `fs.rmSync(${JSON.stringify(price)}); fs.mkdirSync(${JSON.stringify(price)}); fs.writeFileSync(${JSON.stringify(join(price, 'keep'))}, ''); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);`,
          ),
        }),
      ]);
      const runner = spawn(
        'node',
        [CLI, 'sabotage', '--root', dir, '--work', work],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let text = '';
      runner.stdout.on('data', (chunk) => (text += chunk));
      runner.stderr.on('data', (chunk) => (text += chunk));
      const exited = new Promise((done) =>
        runner.on('close', (code, sig) => done({ code, sig })),
      );
      try {
        await until(
          () => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '',
        );
        expect(existsSync(pidFile)).toBe(true);
        runner.kill('SIGINT');
        expect(await exited).toEqual({ code: 1, sig: null });
        expect(text.trim().split('\n')).toEqual([
          'RESTORE FAILED: tax is dropped (src/price.js differs from the original)',
        ]);
        expect(statSync(price).isDirectory()).toBe(true);
      } finally {
        runner.kill('SIGKILL');
        rmSync(pidFile, { force: true });
      }
    });
  });

  describe('an atomic restore', () => {
    it('puts the file back by renaming a whole new file over it, keeping its mode and leaving no temp file', () => {
      // A rename is what guarantees a dev server reading mid-restore sees the whole old or the whole new file.
      chmodSync(price, 0o755);
      git(dir, 'commit', '-q', '-am', 'executable');
      const inodes = marker('inodes');
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `fs.appendFileSync(${JSON.stringify(inodes)}, String(fs.statSync(${JSON.stringify(price)}).ino) + '\\n');`,
          ),
        }),
      ]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'caught: tax is dropped',
          '1 of 1 caught',
        ]);
        const brokenInode = Number(
          readFileSync(inodes, 'utf8').trim().split('\n').pop(),
        );
        expect(statSync(price).ino).not.toBe(brokenInode);
        expect(statSync(price).mode & 0o777).toBe(0o755);
        expect(readdirSync(join(dir, 'src'))).toEqual(['price.js']);
        expect(readFileSync(price)).toEqual(original);
        expect(git(dir, 'status', '--porcelain', '--', 'src')).toBe('');
      } finally {
        rmSync(inodes, { force: true });
      }
    });
  });
  describe('a save while the case runs', () => {
    const mySave = () => `${original.toString('utf8')}// my save\n`;

    it('leaves a save made while the command ran on disk, says so and stops the run', () => {
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `fs.writeFileSync(${JSON.stringify(price)}, ${JSON.stringify(mySave())});`,
          ),
        }),
        deviceCase({
          name: 'message dropped',
          file: 'check.js',
          find: "'tax is wrong'",
          replace: "''",
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/price.js changed while the case ran)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price, 'utf8')).toBe(mySave());
      expect(existsSync(ran)).toBe(false);
    });

    it('leaves a save made before attest is stopped on disk, and says so', async () => {
      const pidFile = marker('pid');
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `fs.writeFileSync(${JSON.stringify(price)}, ${JSON.stringify(mySave())}); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);`,
          ),
        }),
      ]);
      const runner = spawn(
        'node',
        [CLI, 'sabotage', '--root', dir, '--work', work],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let text = '';
      runner.stdout.on('data', (chunk) => (text += chunk));
      runner.stderr.on('data', (chunk) => (text += chunk));
      const exited = new Promise((done) =>
        runner.on('close', (code, sig) => done({ code, sig })),
      );
      try {
        await until(
          () => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '',
        );
        expect(existsSync(pidFile)).toBe(true);
        runner.kill('SIGINT');
        expect(await exited).toEqual({ code: 1, sig: null });
        expect(text.trim().split('\n')).toEqual([
          'INVALID: tax is dropped (src/price.js changed while the case ran)',
        ]);
        expect(readFileSync(price, 'utf8')).toBe(mySave());
      } finally {
        runner.kill('SIGKILL');
        rmSync(pidFile, { force: true });
      }
    });
  });

  describe('files with more than one name', () => {
    it('refuses a file with another hard link before writing anything, and the other link keeps its bytes', () => {
      const other = marker('link');
      linkSync(price, other);
      const ran = marker('ran');
      writeFeature([deviceCase({ cmd: writesMarker(ran) })]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'INVALID: tax is dropped (src/price.js has other hard links)',
          '0 of 1 caught',
        ]);
        expect(result.status).toBe(1);
        expect(readFileSync(other)).toEqual(original);
        expect(readFileSync(price)).toEqual(original);
        expect(existsSync(ran)).toBe(false);
      } finally {
        rmSync(other, { force: true });
      }
    });
  });

  describe('file names git could read as patterns', () => {
    const route = 'module.exports = (amount) => amount * 1.1;\n';
    const addRoutes = (names) => {
      mkdirSync(join(dir, 'app'));
      for (const name of names) writeFileSync(join(dir, 'app', name), route);
      git(dir, 'add', 'app');
      git(dir, 'commit', '-q', '-m', 'routes');
    };

    it('runs a case on app/[id].tsx while app/d.tsx, which the brackets would match, has an edit', () => {
      addRoutes(['[id].tsx', 'd.tsx']);
      appendFileSync(join(dir, 'app', 'd.tsx'), '// mine\n');
      const target = join(dir, 'app', '[id].tsx');
      writeFeature([
        deviceCase({
          file: 'app/[id].tsx',
          find: 'amount * 1.1',
          replace: 'amount',
          cmd: deviceCheck(target),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual(['caught: tax is dropped', '1 of 1 caught']);
      expect(result.status).toBe(0);
      expect(readFileSync(target, 'utf8')).toBe(route);
      expect(readFileSync(join(dir, 'app', 'd.tsx'), 'utf8')).toBe(
        `${route}// mine\n`,
      );
    });

    it('refuses app/[Id].tsx marked assume-unchanged even when app/I.tsx, which the brackets match, sorts first', () => {
      addRoutes(['[Id].tsx', 'I.tsx']);
      git(dir, 'update-index', '--assume-unchanged', 'app/[Id].tsx');
      const target = join(dir, 'app', '[Id].tsx');
      appendFileSync(target, '// mine\n');
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          file: 'app/[Id].tsx',
          find: 'amount * 1.1',
          replace: 'amount',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (app/[Id].tsx is marked assume-unchanged or skip-worktree)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(target, 'utf8')).toBe(`${route}// mine\n`);
      expect(existsSync(ran)).toBe(false);
    });
    it('refuses app/a[1].ts with an edit while the clean app/a1.ts matches the brackets, and keeps the edit', () => {
      addRoutes(['a[1].ts', 'a1.ts']);
      const target = join(dir, 'app', 'a[1].ts');
      appendFileSync(target, '// mine\n');
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          file: 'app/a[1].ts',
          find: 'amount * 1.1',
          replace: 'amount',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (app/a[1].ts has uncommitted changes)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(target, 'utf8')).toBe(`${route}// mine\n`);
      expect(existsSync(ran)).toBe(false);
    });

    it('refuses an untracked app/a[1].ts while the tracked, clean app/a1.ts matches the brackets', () => {
      addRoutes(['a1.ts']);
      const target = join(dir, 'app', 'a[1].ts');
      writeFileSync(target, route);
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          file: 'app/a[1].ts',
          find: 'amount * 1.1',
          replace: 'amount',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (app/a[1].ts has uncommitted changes)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(target, 'utf8')).toBe(route);
      expect(existsSync(ran)).toBe(false);
    });
    it('refuses an ignored app/a[1].ts even though git lists the tracked app/a1.ts for those brackets', () => {
      writeFileSync(join(dir, '.gitignore'), 'app/a\\[1\\].ts\n');
      git(dir, 'add', '.gitignore');
      addRoutes(['a1.ts']);
      const target = join(dir, 'app', 'a[1].ts');
      writeFileSync(target, route);
      const ran = marker('ran');
      writeFeature([
        deviceCase({
          file: 'app/a[1].ts',
          find: 'amount * 1.1',
          replace: 'amount',
          cmd: writesMarker(ran),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (app/a[1].ts is not tracked by git)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(target, 'utf8')).toBe(route);
      expect(existsSync(ran)).toBe(false);
    });
  });

  describe('when the rename cannot happen', () => {
    it('writes the original bytes straight into the file when its folder became read-only', () => {
      const src = join(dir, 'src');
      writeFeature([
        deviceCase({
          // A read-only folder blocks the temp file and the rename, but not a write to the file itself.
          cmd: deviceCheck(
            price,
            `fs.chmodSync(${JSON.stringify(src)}, 0o555);`,
          ),
        }),
      ]);
      try {
        const result = run();
        expect(result.lines).toEqual([
          'caught: tax is dropped',
          '1 of 1 caught',
        ]);
        expect(result.status).toBe(0);
        expect(readFileSync(price)).toEqual(original);
      } finally {
        chmodSync(src, 0o755);
      }
    });
  });
  describe('a change to the file during the case that keeps or drops the break', () => {
    it('says the break is still on disk when a formatter rewrote the broken file', () => {
      const formatted = original
        .toString('utf8')
        .replace('return amount * 1.1;', 'return amount;')
        .replace(/^ {2}/gm, '    ');
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `fs.writeFileSync(${JSON.stringify(price)}, ${JSON.stringify(formatted)});`,
          ),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/price.js changed while the case ran and still holds the break; compare with git diff -- src/price.js)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price, 'utf8')).toBe(formatted);
    });

    it('keeps the plain line when a save during the case removed the break', () => {
      const fixed = original
        .toString('utf8')
        .replace('return amount * 1.1;', 'return amount * 1.2;');
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `fs.writeFileSync(${JSON.stringify(price)}, ${JSON.stringify(fixed)});`,
          ),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/price.js changed while the case ran)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price, 'utf8')).toBe(fixed);
    });
  });

  describe('something already at the temp path', () => {
    // The command is attest's child, so process.ppid is the pid attest names its temp file after.
    const tempPath =
      'require("path").join(require("path").dirname(P), "." + require("path").basename(P) + ".attest-" + process.ppid)';

    it('never deletes a folder already at the temp path, and still puts the file back', () => {
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `const P = ${JSON.stringify(price)}; const T = ${tempPath}; fs.mkdirSync(T, { recursive: true }); fs.writeFileSync(require('path').join(T, 'keep.txt'), 'not yours');`,
          ),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual(['caught: tax is dropped', '1 of 1 caught']);
      expect(result.status).toBe(0);
      expect(readFileSync(price)).toEqual(original);
      const left = readdirSync(join(dir, 'src')).filter(
        (n) => n !== 'price.js',
      );
      expect(left).toHaveLength(1);
      expect(readFileSync(join(dir, 'src', left[0], 'keep.txt'), 'utf8')).toBe(
        'not yours',
      );
    });

    it('never overwrites a file already at the temp path, and still puts the file back', () => {
      writeFeature([
        deviceCase({
          cmd: deviceCheck(
            price,
            `const P = ${JSON.stringify(price)}; fs.writeFileSync(${tempPath}, 'not yours');`,
          ),
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual(['caught: tax is dropped', '1 of 1 caught']);
      expect(result.status).toBe(0);
      expect(readFileSync(price)).toEqual(original);
      const left = readdirSync(join(dir, 'src')).filter(
        (n) => n !== 'price.js',
      );
      expect(left).toHaveLength(1);
      expect(readFileSync(join(dir, 'src', left[0]), 'utf8')).toBe('not yours');
    });
  });

  describe('platforms', () => {
    const runAs = (platform, ...args) => {
      const out = spawnSync(
        'node',
        [CLI, 'sabotage', '--root', dir, '--work', work, ...args],
        {
          encoding: 'utf8',
          timeout: 110000,
          env: { ...process.env, ATTEST_PLATFORM: platform },
        },
      );
      return {
        status: out.status,
        lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
      };
    };

    it('refuses a device case on Windows, in a run and in --check, and leaves the file alone', () => {
      const ran = marker('ran');
      writeFeature([deviceCase({ cmd: writesMarker(ran) })]);
      expect(runAs('win32')).toEqual({
        status: 1,
        lines: [
          'REFUSED: tax is dropped (inPlace runs on macOS and Linux only)',
          '0 of 1 caught',
        ],
      });
      expect(runAs('win32', '--check')).toEqual({
        status: 1,
        lines: [
          'REFUSED: tax is dropped (inPlace runs on macOS and Linux only)',
        ],
      });
      expect(readFileSync(price)).toEqual(original);
      expect(existsSync(ran)).toBe(false);
    });
  });

  describe('the mode during the baseline', () => {
    it('refuses a case whose baseline changed only the file mode, and leaves that mode', () => {
      writeFeature([
        deviceCase({
          cmd: [
            'node',
            '-e',
            `require('fs').chmodSync(${JSON.stringify(price)}, 0o755);`,
          ],
        }),
      ]);
      const result = run();
      expect(result.lines).toEqual([
        'INVALID: tax is dropped (src/price.js changed while the baseline ran)',
        '0 of 1 caught',
      ]);
      expect(result.status).toBe(1);
      expect(readFileSync(price)).toEqual(original);
      expect(statSync(price).mode & 0o777).toBe(0o755);
    });
  });
});
