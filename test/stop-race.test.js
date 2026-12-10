// A Ctrl-C that is already queued while attest reads the tree, or is about to print its line, must be
// handled before attest goes on, even when attest is busy for a moment afterwards.
const { spawnSync } = require('child_process');
const { mkdtempSync, realpathSync, rmSync, writeFileSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { pathToFileURL } = require('url');
const { REPO, git, write } = require('./support/repo');

const STOPPED_LINE = 'attest run: stopped. No receipts written.\n';

const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const driver = (
  call,
) => `import { readTree, finish, stopOnSignal } from ${JSON.stringify(
  pathToFileURL(join(REPO, 'core', 'adapter.mjs')).href,
)};
const top = process.argv[2];
stopOnSignal({ child: () => ({ pid: 2 ** 30 }), folders: [], written: () => false });
process.kill(process.pid, 'SIGINT');
const p = ${call};
const until = Date.now() + 20;
while (Date.now() < until);
await p;
process.stdout.write('USED\\n');
`;

const runDriver = (call) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'attest-stop-race-')));
  made.push(dir);
  const top = join(dir, 'project');
  write(top, 'src/a.js', 'one\n');
  git(top, 'init', '-q');
  git(top, 'add', '.');
  const script = join(dir, 'driver.mjs');
  writeFileSync(script, driver(call));
  const out = spawnSync(process.execPath, [script, top], { encoding: 'utf8' });
  return { stdout: out.stdout, status: out.status };
};

test('a Ctrl-C queued while attest reads the tree, or is about to print its line, stops the run with the stopped line and exit 130 even when attest is busy for 20 ms afterwards', () => {
  expect({
    readTree: runDriver('readTree(top)'),
    finish: runDriver('finish({ lines: [], code: 0 })'),
  }).toEqual({
    readTree: { stdout: STOPPED_LINE, status: 130 },
    finish: { stdout: STOPPED_LINE, status: 130 },
  });
});
