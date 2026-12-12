const { spawnSync } = require('child_process');
const { join } = require('path');
const { REPO } = require('./repo');

const GUARD = join(REPO, 'claude', 'hooks', 'attest-guard.mjs');

// Runs the hook file as Claude Code does: the event as JSON on standard input.
const run = (root, input, { env = {}, plugin = false } = {}) => {
  const base = { ...process.env, CLAUDE_PROJECT_DIR: root, ...env };
  delete base.ATTEST_GUARD;
  if (env.ATTEST_GUARD) base.ATTEST_GUARD = env.ATTEST_GUARD;
  const out = spawnSync(
    process.execPath,
    [GUARD, ...(plugin ? ['--plugin'] : [])],
    {
      input: JSON.stringify({ cwd: root, ...input }),
      encoding: 'utf8',
      env: base,
      timeout: 30000,
    },
  );
  return {
    status: out.status,
    output: out.stdout ? JSON.parse(out.stdout) : null,
  };
};

const ALLOW = { status: 0, output: null };
const deny = (reason) => ({
  status: 0,
  output: {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  },
});

module.exports = { GUARD, run, ALLOW, deny };
