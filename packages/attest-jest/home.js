const { existsSync, readFileSync, realpathSync } = require('fs');
const { homedir } = require('os');
const { delimiter, dirname, join } = require('path');

const isAttest = (dir) =>
  existsSync(join(dir, 'adapters', 'jest', 'reporter.cjs'));

// The attest this run uses, in this order: ATTEST_HOME (the CI step sets it to the pinned commit it
// fetched), the folder Claude Code installed the attest plugin in, an attest on PATH. Nothing is
// downloaded; undefined when this machine has none of them.
module.exports = () => {
  const home = process.env.ATTEST_HOME;
  if (home) {
    if (isAttest(home)) return home;
    throw new Error(
      `attest-jest: ATTEST_HOME is set to ${home} but attest is not there`,
    );
  }
  try {
    const installs = JSON.parse(
      readFileSync(
        join(homedir(), '.claude', 'plugins', 'installed_plugins.json'),
        'utf8',
      ),
    ).plugins['attest@attest'];
    const found = installs.find((i) => isAttest(i.installPath));
    if (found) return found.installPath;
  } catch {}
  for (const dir of (process.env.PATH ?? '').split(delimiter))
    try {
      const at = dirname(realpathSync(join(dir, 'attest')));
      if (isAttest(at)) return at;
    } catch {}
  return undefined;
};
