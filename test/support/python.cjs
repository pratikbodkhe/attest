// Jest globalSetup: with no ATTEST_PYTHON and no pytest in python3, build a Python with pytest once, before
// any worker starts, so a plain `npm test` runs the pytest tests on any machine that has uv or python3.
const { spawnSync } = require('child_process');

module.exports = () => {
  if (process.env.ATTEST_PYTHON) return;
  const ready =
    spawnSync('python3', ['-c', 'import pytest'], { stdio: 'ignore' })
      .status === 0;
  if (ready) return;
  const { pythonWith } = require('./pytest');
  const { python } = pythonWith({ packages: ['pytest'] });
  if (python) process.env.ATTEST_PYTHON = python;
};
