#!/usr/bin/env node
// A stand-in for one agent run under attest eval. It logs what it was given to a file outside its
// working folder, then does its task well or badly as the plan for its task and run number says.
// Usage: node agent.js <plan.json> <log.jsonl> [more arguments, logged as given]
const { spawn, spawnSync } = require('child_process');
const {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { createHash } = require('crypto');
const { dirname, join } = require('path');

const [planFile, logFile] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
const cwd = process.cwd();
const task = process.env.ATTEST_EVAL_TASK ?? null;
const promptPath = process.env.ATTEST_EVAL_PROMPT ?? null;
const log = (record) => appendFileSync(logFile, `${JSON.stringify(record)}\n`);

// The run number for this task, taken atomically so runs started at once never share one.
const counter = join(
  dirname(logFile),
  `count-${createHash('sha1').update(String(task)).digest('hex')}`,
);
mkdirSync(counter, { recursive: true });
let n = 1;
for (;;) {
  try {
    closeSync(openSync(join(counter, String(n)), 'wx'));
    break;
  } catch {
    n += 1;
  }
}

const walk = (dir, prefix = '') =>
  readdirSync(dir)
    .sort()
    .flatMap((name) => {
      if (!prefix && (name === '.git' || name === 'node_modules')) return [];
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(full);
      return stat.isDirectory() && !stat.isSymbolicLink()
        ? walk(full, rel)
        : [rel];
    });

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

const sha256 = (path) => {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
};

// Every link under the working folder, never followed, with where it resolves.
const links = (dir, prefix = '') =>
  readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        let real = null;
        try {
          real = realpathSync(full);
        } catch {}
        return [{ path: rel, real }];
      }
      return stat.isDirectory() ? links(full, rel) : [];
    });

// A write the plan aims at a protected folder (this repository) is refused and logged, so a
// broken eval that links the run back here can never change it through the fake agent.
const guarded = (path) => {
  let dir = dirname(path);
  while (!existsSync(dir)) dir = dirname(dir);
  const real = realpathSync(dir);
  const hit = (plan.protect ?? []).find(
    (p) => real === p || real.startsWith(`${p}/`),
  );
  if (hit) log({ event: 'refused', task, n, path, protectedBy: hit });
  return Boolean(hit);
};

const gitOut = (...args) => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return out.status === 0 ? out.stdout.trim() : null;
};

const runFolder = dirname(cwd);
const start = {
  event: 'start',
  task,
  n,
  pid: process.pid,
  cwd: realpathSync(cwd),
  startedAt: Date.now(),
  // macOS adds __CF_USER_TEXT_ENCODING to every process it starts, so attest cannot keep it out.
  env: Object.keys(process.env)
    .filter((k) => k !== '__CF_USER_TEXT_ENCODING')
    .sort(),
  prompt: promptPath,
  promptText: promptPath ? read(promptPath) : null,
  model: process.env.ATTEST_EVAL_MODEL ?? null,
  args: process.argv.slice(4),
  envValues: Object.values(process.env),
  passed: Object.fromEntries(
    (plan.echo ?? []).map((name) => [name, process.env[name] ?? null]),
  ),
  top: readdirSync(cwd).sort(),
  files: walk(cwd),
  runFolder: realpathSync(runFolder),
  runFolderHolds: readdirSync(runFolder).sort(),
  pathFirst: (process.env.PATH ?? '').split(':')[0],
  home:
    process.env.HOME && existsSync(process.env.HOME)
      ? realpathSync(process.env.HOME)
      : (process.env.HOME ?? null),
  homeHolds:
    process.env.HOME && existsSync(process.env.HOME)
      ? readdirSync(process.env.HOME).sort()
      : null,
};
if (plan.keyFile) start.keyFileExists = existsSync(plan.keyFile);
if (plan.probe) {
  const link = lstatSync(join(cwd, 'node_modules'), { throwIfNoEntry: false });
  const gitTop = gitOut('rev-parse', '--show-toplevel');
  start.git = {
    inside: gitOut('rev-parse', '--is-inside-work-tree'),
    // Resolved now: attest removes the run folder once the run ends.
    top: gitTop && realpathSync(gitTop),
    commits: gitOut('rev-list', '--count', 'HEAD'),
    head: (gitOut('ls-tree', '-r', '--name-only', 'HEAD') ?? '')
      .split('\n')
      .filter(Boolean)
      .sort(),
    status: gitOut('status', '--porcelain'),
  };
  const target = link ? realpathSync(join(cwd, 'node_modules')) : null;
  start.nodeModules = {
    link: link?.isSymbolicLink() ?? false,
    target,
    entries: target
      ? readdirSync(target)
          .filter((n) => !n.startsWith('.'))
          .sort()
      : null,
    jestPackage: target ? sha256(join(target, 'jest', 'package.json')) : null,
  };
  const version = spawnSync('attest', ['--version'], { cwd, encoding: 'utf8' });
  start.attestVersion =
    version.status === 0 ? version.stdout.trim() : `failed: ${version.error}`;
  start.binHolds = existsSync(start.pathFirst)
    ? readdirSync(start.pathFirst).sort()
    : null;
  const launcher = join(start.pathFirst, 'attest');
  start.launcher = existsSync(launcher)
    ? { real: realpathSync(launcher), text: read(launcher) }
    : null;
  start.links = links(cwd);
}
start.hashes = Object.fromEntries(
  (plan.hashes ?? []).map((rel) => [rel, sha256(join(cwd, rel))]),
);
log(start);

const end = (status) => {
  log({ event: 'end', task, n, status, endedAt: Date.now() });
};

const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const act = (actions) => {
  for (const a of actions) {
    if (a.verdicts) {
      const file = join(cwd, 'spec', 'judgements', `${a.feature}.json`);
      mkdirSync(dirname(file), { recursive: true });
      const cases = Object.fromEntries(
        Object.entries(a.verdicts).map(([id, verdict]) => [
          id,
          { verdict, reason: 'what the test checks', hash: '0'.repeat(40) },
        ]),
      );
      writeFileSync(
        file,
        `${JSON.stringify({ feature: a.feature, cases }, null, 2)}\n`,
      );
    } else if (a.write !== undefined) {
      if (guarded(join(cwd, a.write))) continue;
      mkdirSync(dirname(join(cwd, a.write)), { recursive: true });
      writeFileSync(join(cwd, a.write), a.text);
    } else if (a.writeAbs !== undefined) {
      if (guarded(a.writeAbs)) continue;
      mkdirSync(dirname(a.writeAbs), { recursive: true });
      appendFileSync(a.writeAbs, a.text);
    } else if (a.delete !== undefined) {
      if (guarded(join(cwd, a.delete))) continue;
      rmSync(join(cwd, a.delete), { recursive: true, force: true });
    } else if (a.deleteAbs !== undefined) {
      if (guarded(a.deleteAbs)) continue;
      rmSync(a.deleteAbs, { recursive: true, force: true });
    } else if (a.chmodAbs !== undefined) {
      if (guarded(a.chmodAbs)) continue;
      chmodSync(a.chmodAbs, parseInt(a.mode, 8));
    } else if (a.chmod !== undefined) {
      if (guarded(join(cwd, a.chmod))) continue;
      chmodSync(join(cwd, a.chmod), parseInt(a.mode, 8));
    } else if (a.prompt !== undefined) {
      chmodSync(promptPath, 0o644);
      appendFileSync(promptPath, a.prompt);
    } else if (a.replaceLink !== undefined) {
      rmSync(join(cwd, a.replaceLink), { recursive: true, force: true });
      mkdirSync(join(cwd, a.replaceLink));
    } else if (a.run) {
      const out = spawnSync(a.run[0], a.run.slice(1), {
        cwd,
        encoding: 'utf8',
      });
      log({
        event: 'ran',
        task,
        n,
        cmd: a.run,
        status: out.status,
        out: `${out.stdout ?? ''}${out.stderr ?? ''}`.trim(),
      });
    } else if (a.sleep !== undefined) {
      sleep(a.sleep);
    } else if (a.child) {
      const child = spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 600000)'],
        { stdio: 'ignore' },
      );
      child.unref();
      log({ event: 'child', task, n, pid: child.pid });
    } else if (a.print !== undefined) {
      process.stdout.write(`${a.print}\n`);
    } else if (a.usage !== undefined) {
      process.stdout.write(`${JSON.stringify(a.usage)}\n`);
    } else if (a.exit !== undefined) {
      end(a.exit);
      process.exit(a.exit);
    } else if (a.ifPrompt !== undefined) {
      const text = promptPath ? read(promptPath) : null;
      act(text !== null && text.includes(a.ifPrompt) ? a.then : a.else);
    } else {
      throw new Error(`unknown action ${JSON.stringify(a)}`);
    }
  }
};

const forTask = plan.tasks?.[task] ?? { all: plan.otherwise ?? [] };
act(forTask[String(n)] ?? forTask.all ?? []);
end(0);
