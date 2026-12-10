// The Python environments pythonWith keeps must keep working after the checkout copy that first built one is
// deleted (a sabotage run builds in a copy), and an environment whose scripts point at a missing python is rebuilt.
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { basename, dirname, join } = require('path');
const { spawnSync } = require('child_process');
const { pythonWith, pyEnv } = require('./support/pytest');

const PACKAGES = ['pytest'];
const pytestVersion = (python) =>
  spawnSync(join(dirname(python), 'pytest'), ['--version'], {
    encoding: 'utf8',
    env: pyEnv({}, python),
  });

describe('a kept Python environment', () => {
  let scratch;
  let saved;
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'attest-pyenv-')));
    saved = process.env.ATTEST_PY_ENVS;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.ATTEST_PY_ENVS;
    else process.env.ATTEST_PY_ENVS = saved;
    rmSync(scratch, { recursive: true, force: true });
  });

  it('still runs its own pytest after the copy that first built it is deleted', () => {
    const shared = join(scratch, 'shared');
    const copy = join(scratch, 'copy');
    mkdirSync(shared);
    symlinkSync(shared, copy);
    process.env.ATTEST_PY_ENVS = join(copy, 'envs');
    const built = pythonWith({ packages: PACKAGES });
    expect(built.problem).toBeUndefined();
    const marker = join(
      shared,
      'envs',
      basename(dirname(dirname(built.python))),
      'kept',
    );
    writeFileSync(marker, '');
    unlinkSync(copy);

    process.env.ATTEST_PY_ENVS = join(shared, 'envs');
    const { python, problem } = pythonWith({ packages: PACKAGES });
    expect(problem).toBeUndefined();
    expect(existsSync(marker)).toBe(true);
    const out = pytestVersion(python);
    expect(out.status).toBe(0);
    expect(`${out.stdout}${out.stderr}`).toMatch(/^pytest \d+\.\d+/);
    expect(
      readFileSync(join(dirname(python), 'pytest'), 'utf8').split('\n')[0],
    ).toBe(`#!${python}`);
  });

  it('is rebuilt when its scripts point at a python that is gone', () => {
    process.env.ATTEST_PY_ENVS = join(scratch, 'envs');
    const first = pythonWith({ packages: PACKAGES });
    expect(first.problem).toBeUndefined();
    const script = join(dirname(first.python), 'pytest');
    writeFileSync(script, '#!/gone/bin/python\nraise SystemExit(1)\n');

    const { python, problem } = pythonWith({ packages: PACKAGES });
    expect(problem).toBeUndefined();
    const out = pytestVersion(python);
    expect(out.status).toBe(0);
    expect(`${out.stdout}${out.stderr}`).toMatch(/^pytest \d+\.\d+/);
  });
});
