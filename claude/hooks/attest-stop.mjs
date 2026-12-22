#!/usr/bin/env node
// attest stop: a Claude Code Stop (or SubagentStop) hook that keeps the agent working while it
// has steps of its own left (attest next): failing gate lines, cases to judge, sabotage to run,
// a spec to set done. It lets the agent stop when only the person's step is left, or when it
// already blocked once in a row (stop_hook_active), so it never loops.
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

// As a plugin the hook runs in every project, so it stands down unless the project has
// attest.json, and while a vendored attest decides there: tools/attest/ holds a synced copy (its
// VERSION), or has its own stop hook registered in the project's settings. Either must also be in
// the last commit, so a copy an agent dropped in and never committed leaves the plugin on.
const plugin = process.argv.includes('--plugin');
if (plugin) {
  const at = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  if (!existsSync(join(at, 'attest.json'))) process.exit(0);
  const onDisk = (file) => existsSync(join(at, 'tools', 'attest', file));
  const committed =
    onDisk('VERSION') || onDisk('cli.mjs')
      ? (spawnSync(
          'git',
          [
            '-C',
            at,
            'ls-tree',
            '--name-only',
            'HEAD',
            'tools/attest/VERSION',
            'tools/attest/cli.mjs',
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        ).stdout ?? '')
      : '';
  const vendor = (file) =>
    onDisk(file) && committed.split('\n').includes(`tools/attest/${file}`);
  let vendored = vendor('VERSION');
  try {
    vendored ||=
      vendor('cli.mjs') &&
      JSON.stringify(
        JSON.parse(readFileSync(join(at, '.claude', 'settings.json'), 'utf8'))
          .hooks ?? {},
      ).includes('.claude/hooks/attest-stop.mjs');
  } catch {}
  if (vendored) process.exit(0);
}

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {}
if (process.env.ATTEST_GUARD === 'off') process.exit(0);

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

// The ledger is the found attest's own. An older attest has none, and no ledger trouble may change
// the answer: a hook that breaks here would let the agent stop unchecked.
const claim = async (outcome, detail) => {
  try {
    const ledger = join(dirname(realpathSync(cli)), 'core', 'ledger.mjs');
    const { recordClaim } = await import(pathToFileURL(ledger));
    recordClaim(root, { outcome, ...detail });
  } catch {}
};
const run = (args, timeout = 120000) =>
  spawnSync(process.execPath, [cli, ...args, '--root', root], {
    encoding: 'utf8',
    timeout,
  });
// When the agent may stop, the gate runs only so the ledger shows what was fixed.
const recordFixes = () => {
  if (process.env.ATTEST_LEDGER !== 'off') run(['gate', '--json'], 10000);
};
if (input.stop_hook_active) {
  recordFixes();
  await claim('let stop', { checked: false });
  process.exit(0);
}
const json = (out) => {
  try {
    return JSON.parse(out.stdout);
  } catch {
    return undefined;
  }
};

// What the person should see once in a session, not at every stop: a difference between the attest
// this machine runs and the pin (attest names it on its error stream), and an attest.json that is
// not JSON. The memory is working state, so it lives in the user's cache folder, keyed by the git
// top-level and the session, and never in the project.
const once = (lines) => {
  if (!lines.length) return lines;
  const top =
    spawnSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf8',
    }).stdout?.trim() || root;
  const key = createHash('sha256')
    .update(`${top}\n${input.session_id ?? ''}`)
    .digest('hex');
  const cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  for (const dir of [join(cache, 'attest'), join(tmpdir(), 'attest')])
    try {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `stop-${key}.json`);
      let seen = [];
      try {
        seen = JSON.parse(readFileSync(file, 'utf8'));
      } catch {}
      const fresh = lines.filter((line) => !seen.includes(line));
      writeFileSync(file, JSON.stringify([...seen, ...fresh]));
      return fresh;
    } catch {}
  return lines;
};

// attest next decides: the agent stops when no step of its own is left, and a step that is the
// person's (approving a spec) is a reason to stop and ask, not to keep going.
const asked = run(['next', '--json']);
const next = json(asked);
const notes = (asked.stderr ?? '')
  .split('\n')
  .filter((line) => line.startsWith('attest plugin is '));
try {
  JSON.parse(readFileSync(join(root, 'attest.json'), 'utf8'));
} catch (error) {
  if (error instanceof SyntaxError)
    notes.push('INVALID attest.json: not JSON. A person must fix it.');
}
const shownOnce = once(notes);
const answer = (decision = {}) => {
  const out = shownOnce.length
    ? { ...decision, systemMessage: shownOnce.join('\n') }
    : decision;
  if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
  process.exit(0);
};
if (!next) {
  // attest could not say what is next: block once, so the agent sees why rather than stop blind.
  await claim('sent back', { checked: false });
  answer({
    decision: 'block',
    reason: `attest next did not answer (${cli}); run it, fix what it says, then stop again.`,
  });
}
const mine = next.steps.filter((s) => s.who !== 'person');
if (!mine.length) {
  recordFixes();
  await claim('let stop');
  answer();
}
const verdict = json(run(['gate', '--json']));
await claim(
  'sent back',
  verdict ? { problems: verdict.problems } : { checked: false },
);
const lines = (verdict?.problems ?? []).map((p) => p.line);
const shown = lines.slice(0, 20);
if (lines.length > shown.length)
  shown.push(`... and ${lines.length - shown.length} more`);
const todo = mine.map(
  (s) => `- ${s.feature}: ${s.line}${s.more ? ` (and ${s.more} more)` : ''}`,
);
answer({
  decision: 'block',
  reason: `${shown.length ? `The attest gate fails, so the work is not done:\n${shown.join('\n')}\n` : 'The work is not done yet.\n'}Next:\n${todo.join('\n')}\nDo these, then stop again. Never weaken a spec, waiver, test or attest.json to pass.`,
});
