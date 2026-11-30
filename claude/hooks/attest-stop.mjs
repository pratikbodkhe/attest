#!/usr/bin/env node
// attest stop: a Claude Code Stop (or SubagentStop) hook that keeps the agent working while it
// has steps of its own left (attest next): failing gate lines, cases to judge, sabotage to run,
// a spec to set done. It lets the agent stop when only the person's step is left, or when it
// already blocked once in a row (stop_hook_active), so it never loops.
import { spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';

// As a plugin the hook runs in every project, so it stands down unless the project has
// attest.json, and while a vendored attest in tools/attest/ has its own stop hook registered in
// the project's settings (.claude/ is protected, so an agent cannot fake that).
const plugin = process.argv.includes('--plugin');
if (plugin) {
  const at = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  let vendored = false;
  try {
    vendored =
      existsSync(join(at, 'tools', 'attest', 'cli.mjs')) &&
      JSON.stringify(
        JSON.parse(readFileSync(join(at, '.claude', 'settings.json'), 'utf8'))
          .hooks ?? {},
      ).includes('.claude/hooks/attest-stop.mjs');
  } catch {}
  if (!existsSync(join(at, 'attest.json')) || vendored) process.exit(0);
}

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {}
if (input.stop_hook_active || process.env.ATTEST_GUARD === 'off')
  process.exit(0);
// As a plugin, of all subagents only attest:test-architect is held; the rest stop at once.
if (plugin && input.agent_type && input.agent_type !== 'attest:test-architect')
  process.exit(0);

const root = resolve(
  process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd(),
);
// The plugin's own attest, the vendored attest, or attest's own repo; never some other cli.mjs
// that happens to be there.
const cli = [
  process.env.ATTEST_CLI,
  plugin ? fileURLToPath(new URL('../../cli.mjs', import.meta.url)) : null,
  join(root, 'tools', 'attest', 'cli.mjs'),
  existsSync(join(root, 'core', 'gate.mjs')) ? join(root, 'cli.mjs') : null,
].find((path) => path && existsSync(path));
if (!cli) process.exit(0);

const json = (args) => {
  const run = spawnSync(process.execPath, [cli, ...args, '--root', root], {
    encoding: 'utf8',
    timeout: 120000,
  });
  try {
    return JSON.parse(run.stdout);
  } catch {
    return undefined;
  }
};

// attest next decides: the agent stops when no step of its own is left, and a step that is the
// person's (approving a spec) is a reason to stop and ask, not to keep going.
const next = json(['next', '--json']);
if (!next) {
  // attest could not say what is next: block once, so the agent sees why rather than stop blind.
  process.stdout.write(
    JSON.stringify({
      decision: 'block',
      reason: `attest next did not answer (${cli}); run it, fix what it says, then stop again.`,
    }),
  );
  process.exit(0);
}
const mine = next.steps.filter((s) => s.who !== 'person');
if (!mine.length) process.exit(0);
const verdict = json(['gate', '--json']);
const lines = (verdict?.problems ?? []).map((p) => p.line);
const shown = lines.slice(0, 20);
if (lines.length > shown.length)
  shown.push(`... and ${lines.length - shown.length} more`);
const todo = mine.map(
  (s) => `- ${s.feature}: ${s.line}${s.more ? ` (and ${s.more} more)` : ''}`,
);
process.stdout.write(
  JSON.stringify({
    decision: 'block',
    reason: `${shown.length ? `The attest gate fails, so the work is not done:\n${shown.join('\n')}\n` : 'The work is not done yet.\n'}Next:\n${todo.join('\n')}\nDo these, then stop again. Never weaken a spec, waiver, test or attest.json to pass.`,
  }),
);
