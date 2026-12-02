import { spawn, spawnSync } from 'child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import receipts from './receipts.cjs';

const STREAM_OPTIONS = [
  '--event-stream-output-path',
  '--event-stream-version',
  '--experimental-event-stream-output',
  '--experimental-event-stream-version',
];
const OLD_TOOLCHAIN_ERROR =
  /unknown option[^\n]*--event-stream-(?:output-path|version)/i;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const TEST_EVENTS = [
  'testStarted',
  'testEnded',
  'testSkipped',
  'testCancelled',
  'testCaseCancelled',
  'issueRecorded',
];
// valueAttached and the test case records carry nothing a receipt needs.
const EVENTS = new Set([
  ...TEST_EVENTS,
  'runStarted',
  'runEnded',
  'valueAttached',
  'testCaseStarted',
  'testCaseEnded',
]);
export const NOTHING_RAN = 'attest run: no Swift Testing test ran';
const STOPPED_EARLY =
  'attest run: swift test stopped before any test ran. Its output above says why.';
const refuse = (line) => ({ lines: [line], code: 1 });
const unreadable = (reason) => refuse(`UNREADABLE RUN: ${reason}`);

// Reads a version 0 event stream. The first reason in rule order wins: not JSON, version, unknown kind,
// missing field, ended without starting, never ended, no end of run.
function readStream(text) {
  const first = [];
  const tests = new Map();
  const events = [];
  let lastRun;
  let hasStart = false;
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    const at = i + 1;
    let r;
    try {
      r = JSON.parse(raw);
    } catch {}
    if (r === null || typeof r !== 'object') {
      first[0] ??= `line ${at} is not JSON`;
      return;
    }
    if (r.version !== 0) {
      first[1] ??= `unknown version ${r.version}`;
      return;
    }
    if (r.kind !== 'event' && r.kind !== 'test') {
      first[2] ??= `unknown record kind ${r.kind} on line ${at}`;
      return;
    }
    const p = r.payload;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      first[3] ??= `line ${at} is missing payload`;
      return;
    }
    if (
      !(r.kind === 'event' ? EVENTS : new Set(['function', 'suite'])).has(
        p.kind,
      )
    ) {
      first[2] ??= `unknown record kind ${p.kind} on line ${at}`;
      return;
    }
    const need = (ok, field) => {
      if (!ok) first[3] ??= `line ${at} is missing ${field}`;
      return ok;
    };
    if (r.kind === 'test') {
      const file = p.sourceLocation?._filePath;
      if (
        need(typeof p.id === 'string', 'id') &&
        need(typeof p.name === 'string', 'name') &&
        need(
          p.displayName === undefined || typeof p.displayName === 'string',
          'displayName',
        ) &&
        need(p.kind === 'suite' || typeof file === 'string', '_filePath')
      )
        tests.set(p.id, {
          kind: p.kind,
          name: p.name,
          displayName: p.displayName ?? null,
          file,
        });
    } else if (p.kind === 'runStarted' || p.kind === 'runEnded') {
      lastRun = p.kind;
      hasStart ||= p.kind === 'runStarted';
    } else if (
      TEST_EVENTS.includes(p.kind) &&
      need(typeof p.testID === 'string', 'testID') &&
      (p.kind !== 'issueRecorded' ||
        (need(p.issue && typeof p.issue === 'object', 'issue') &&
          need(typeof p.issue.isKnown === 'boolean', 'isKnown')))
    )
      events.push({
        kind: p.kind,
        id: p.testID,
        issue: p.issue,
        check:
          !!p.issue?._expression ||
          (typeof p.messages?.[0]?.text === 'string' &&
            p.messages[0].text.startsWith('Expectation failed: ')),
      });
  });
  const open = new Map();
  const state = new Map();
  for (const e of events) {
    // An event for a test the stream never listed gets no receipt, which the gate prints as MISSING TEST once its file has receipts.
    if (tests.get(e.id)?.kind !== 'function') continue;
    const s = state.get(e.id) ?? { started: false, skipped: false, issues: [] };
    state.set(e.id, s);
    if (e.kind === 'testStarted') {
      s.started = true;
      open.set(e.id, (open.get(e.id) ?? 0) + 1);
    } else if (e.kind === 'testEnded') {
      if (open.get(e.id)) open.set(e.id, open.get(e.id) - 1);
      else first[4] ??= `${e.id} ended without starting`;
    } else if (e.kind === 'issueRecorded') {
      if (!e.issue.isKnown) s.issues.push(e);
    } else s.skipped = true;
  }
  const hung = [...open].filter(([, n]) => n > 0).map(([id]) => id);
  if (hung.length)
    first[5] = `these tests started and did not end: ${hung.join(', ')}`;
  if (lastRun !== 'runEnded') first[6] = 'no end of run';
  return { hasStart, error: first.find(Boolean), tests, state };
}

// The folder a test file lives in must be this repository's own, not a submodule's and not outside.
function keyOf(top, raw, cache) {
  if (!cache.has(raw)) {
    let key = null;
    try {
      const real = realpathSync(resolve(raw));
      const rel = relative(top, real);
      const owner = spawnSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: dirname(real),
        encoding: 'utf8',
      });
      if (
        rel &&
        !/^\.\.(?:[\\/]|$)/.test(rel) &&
        !isAbsolute(rel) &&
        owner.status === 0 &&
        realpathSync(owner.stdout.trim()) === top
      )
        key = rel.split(sep).join('/');
    } catch {}
    cache.set(raw, key);
  }
  return cache.get(raw);
}

// One receipt per test function that started or was skipped; suites get none.
function receiptsOf(top, { tests, state }) {
  const cache = new Map();
  const fresh = {};
  for (const [id, s] of state) {
    if (!s.started && !s.skipped) continue;
    const test = tests.get(id);
    const key = keyOf(top, test.file, cache);
    if (!key)
      return {
        error: `${id} is in ${test.file}, which is outside this repository`,
      };
    const suites = [...tests]
      .filter(([sid, t]) => t.kind === 'suite' && id.startsWith(`${sid}/`))
      .sort((a, b) => a[0].length - b[0].length)
      .map(([, t]) => t);
    const failed = s.issues.length > 0;
    (fresh[key] ??= []).push({
      id,
      suites: suites.map((t) => t.name),
      suiteNames: suites.map((t) => t.displayName),
      name: test.name,
      displayName: test.displayName,
      outcome: failed ? 'failed' : s.skipped ? 'skipped' : 'passed',
      failure: failed
        ? s.issues.every((issue) => issue.check)
          ? 'check'
          : 'other'
        : null,
      assertions: null,
    });
  }
  return { fresh };
}

// Every file in the tree as the content and change time it has now.
const snapshot = (top) =>
  new Map(
    receipts.treeFiles(top).map((path) => {
      const full = join(top, path);
      return [
        path,
        `${receipts.sha1(readFileSync(full))} ${statSync(full, { bigint: true }).ctimeNs}`,
      ];
    }),
  );

const ranEverything = (args) =>
  !args.some((a) => /^(?:--filter|--skip|-s|--specifier)(?:=|$)/.test(a));

export async function run(args) {
  if (args[0] !== 'swift' || args[1] !== 'test')
    return refuse('attest run supports swift test only');
  if (args[2] === 'list' || args.includes('--list-tests'))
    return refuse('attest run runs tests. Use swift test list without attest.');
  const typed = args.find((a) =>
    STREAM_OPTIONS.some((option) => a.startsWith(option)),
  );
  if (typed)
    return refuse(`attest run sets the event stream itself. Remove ${typed}.`);
  if (args.includes('--skip-build'))
    return refuse(
      'attest run cannot use --skip-build, because the tests could run a build of older code. Remove --skip-build.',
    );
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (git.status !== 0)
    return refuse('attest run needs a git repository. Run git init first.');
  const top = realpathSync(git.stdout.trim());
  const temp = realpathSync(tmpdir());
  if (temp === top || temp.startsWith(top + sep))
    return refuse(
      `attest run: the temporary folder ${tmpdir()} is inside this repository. Set TMPDIR to a folder outside it.`,
    );
  // Taken before swift test starts, so no test it runs can read the key.
  const key = receipts.signingKey({ consume: true });
  const folder = mkdtempSync(join(tmpdir(), 'attest-run-'));
  const file = join(folder, 'events.jsonl');
  let child;
  let written = false;
  // Installed before the tree is first read and kept until attest run ends. The tree is read and the receipts
  // are written without yielding, so a signal then runs this only afterwards, when `written` says which line is true.
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
    rmSync(folder, { recursive: true, force: true });
    writeSync(
      1,
      written
        ? 'attest run: stopped after the receipts were written.\n'
        : 'attest run: stopped. No receipts written.\n',
    );
    process.exit(130);
  };
  for (const signal of SIGNALS) process.on(signal, stop);
  const read = async () => {
    try {
      return snapshot(top);
    } finally {
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    }
  };
  const attempt = async () => {
    const before = await read();
    let errors = '';
    child = spawn(
      args[0],
      [
        ...args.slice(1),
        '--event-stream-output-path',
        file,
        '--event-stream-version',
        '0',
      ],
      { detached: true, stdio: ['ignore', 'inherit', 'pipe'] },
    );
    const code = await new Promise((done, fail) => {
      child.on('error', fail);
      child.stderr.on('data', (chunk) => {
        process.stderr.write(chunk);
        errors = (errors + chunk).slice(-20000);
      });
      child.on('close', (status) => done(status ?? 1));
    });
    const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (code !== 0 && text === null && OLD_TOOLCHAIN_ERROR.test(errors))
      return refuse(
        'attest run needs Swift 6.0 or newer. swift test did not accept the event stream options.',
      );
    const stream = readStream(text ?? '');
    if (!stream.hasStart) return { lines: [STOPPED_EARLY], code: code || 1 };
    const after = await read();
    const staleRun = (changed) =>
      refuse(
        `STALE RUN: ${changed} changed while the tests ran. Run attest run again.`,
      );
    const changed = [...new Set([...before.keys(), ...after.keys()])]
      .sort()
      .find((path) => before.get(path) !== after.get(path));
    if (changed) return staleRun(changed);
    if (stream.error) return unreadable(stream.error);
    const { error, fresh } = receiptsOf(top, stream);
    if (error) return unreadable(error);
    if (!Object.keys(fresh).length)
      return { lines: [NOTHING_RAN], code: code || 1 };
    try {
      const moved = receipts.mergeReceipts(top, fresh, key, {
        partial: true,
        after: new Map([...after].map(([path, v]) => [path, v.slice(0, 40)])),
        full: ranEverything(args),
      });
      if (moved) return staleRun(moved);
    } catch (failure) {
      return refuse(
        `attest run: could not write .receipts/receipts.json: ${failure.message}`,
      );
    }
    written = true;
    return { lines: [], code };
  };
  try {
    const result = await attempt();
    // A signal that arrived while the line was being chosen is handled before it is shown.
    if (result.lines.length)
      process.stdout.write(`${result.lines.join('\n')}\n`);
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    return { lines: [], code: result.code };
  } finally {
    for (const signal of SIGNALS) process.off(signal, stop);
    rmSync(folder, { recursive: true, force: true });
  }
}

// The targets of the package at <root>/<dir>, from swift package describe (no build), with its scratch
// folder outside the repository so nothing is created in the project.
function describePackage(root, dir) {
  const scratch = mkdtempSync(join(tmpdir(), 'attest-describe-'));
  const out = spawnSync(
    'swift',
    ['package', '--scratch-path', scratch, 'describe', '--type', 'json'],
    { cwd: join(root, dir), encoding: 'utf8', maxBuffer: 1 << 26 },
  );
  rmSync(scratch, { recursive: true, force: true });
  try {
    return out.status === 0
      ? JSON.parse(out.stdout).targets.map((t) => ({
          name: t.name,
          module: t.c99name ?? t.name,
          folder: join(root, dir, t.path),
          test: t.type === 'test',
          product: (t.product_memberships ?? []).length > 0,
          deps: t.target_dependencies ?? [],
        }))
      : null;
  } catch {
    return null;
  }
}

const inFolder = (folder, path) =>
  !/^\.\.(?:[\\/]|$)/.test(relative(folder, path));

// A production target is neither a test target nor a test-support target: no product, with dependents, all
// of them test targets or test-support targets.
function productionFolders(targets) {
  const memo = new Map();
  const support = (t) => {
    if (!memo.has(t.name)) {
      const users = targets.filter((u) => u.deps.includes(t.name));
      memo.set(
        t.name,
        !t.test &&
          !t.product &&
          users.length > 0 &&
          users.every((u) => u.test || support(u)),
      );
    }
    return memo.get(t.name);
  };
  return targets.filter((t) => !t.test && !support(t)).map((t) => t.folder);
}

/**
 * Where a Swift sabotage case runs: the folder of the nearest Package.swift above its test file, and the
 * --filter that selects exactly its test. A break inside a test target is refused. support names the package
 * folder and the folders of its production targets, which is all the gate needs to list the files the
 * case's proof depends on.
 */
export function swiftPackage(run, c) {
  const { root } = run;
  let dir = dirname(relative(root, resolve(root, c.test)));
  while (!existsSync(join(root, dir, 'Package.swift'))) {
    if (dir === '.') return { refused: `no Package.swift above ${c.test}` };
    dir = dirname(dir);
  }
  run.packages ??= new Map();
  if (!run.packages.has(dir)) run.packages.set(dir, describePackage(root, dir));
  const targets = run.packages.get(dir);
  if (!targets) return { invalid: 'swift package describe failed' };
  const tests = targets.filter((t) => t.test);
  if (tests.some((t) => inFolder(t.folder, resolve(root, c.file))))
    return { refused: 'the break is in test code' };
  const target = tests.find((t) => inFolder(t.folder, resolve(root, c.test)));
  if (!target) return { invalid: 'the test file is in no test target' };
  const production = productionFolders(targets);
  const id = `${target.module}.${c.testName.split(' > ').join('/')}`;
  return {
    dir,
    filter: `^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`,
    support: {
      dir,
      production: production.map((folder) => relative(root, folder) || '.'),
      other: targets
        .map((t) => t.folder)
        .filter((folder) => !production.includes(folder))
        .map((folder) => relative(root, folder) || '.'),
    },
  };
}

const NOT_PROOF = ['.build', '.swiftpm', '.git'];

// The deepest target folder that holds the path decides; a tie goes to the target that is not production.
const ownedByProduction = (root, { production, other = [] }, path) =>
  [
    ...other.map((folder) => [resolve(root, folder), false]),
    ...production.map((folder) => [resolve(root, folder), true]),
  ].reduce(
    (best, [folder, isProduction]) =>
      inFolder(folder, path) && (!best || folder.length > best[0].length)
        ? [folder, isProduction]
        : best,
    null,
  )?.[1];

/** Whether a file, relative to the repository, is in the proof of the Swift cases of a package. */
export const inSupport = (root, support, rel) =>
  inFolder(support.dir, rel) &&
  !receipts.ignored(receipts.readTree(root).ignore, rel) &&
  !ownedByProduction(root, support, resolve(root, rel)) &&
  !rel.split(/[\\/]/).some((name) => NOT_PROOF.includes(name));

/**
 * Every file, relative to the repository, that a Swift case's proof depends on besides the code it breaks:
 * every file on disk under the package folder (links followed to what they point at), except the files
 * whose deepest target folder is a production folder, and the paths the tree ignores (spec/, docs/,
 * .receipts/, *.md by default). A folder or file that cannot be read throws an error whose unreadable is its
 * path from the repository.
 */
export function supportFiles(root, support) {
  const { dir } = support;
  const { ignore } = receipts.readTree(root);
  const inProduction = (path) => ownedByProduction(root, support, path);
  const found = [];
  const fail = (path) => {
    throw Object.assign(new Error(`cannot read ${path}`), {
      unreadable: relative(root, path),
    });
  };
  const walk = (path, chain) => {
    let real;
    let names;
    try {
      real = realpathSync(path);
      names = readdirSync(path).sort();
    } catch {
      fail(path);
    }
    if (chain.includes(real)) return;
    for (const entry of names) {
      if (NOT_PROOF.includes(entry)) continue;
      const full = join(path, entry);
      let stat;
      try {
        stat = statSync(full, { throwIfNoEntry: false });
        if (stat?.isFile()) accessSync(full, constants.R_OK);
      } catch {
        fail(full);
      }
      if (!stat) continue;
      if (stat.isDirectory()) {
        if (
          inProduction(full) &&
          !(support.other ?? []).some((folder) =>
            inFolder(full, resolve(root, folder)),
          )
        )
          continue;
        walk(full, [...chain, real]);
      } else if (
        stat.isFile() &&
        !inProduction(full) &&
        !receipts.ignored(ignore, relative(root, full))
      )
        found.push(relative(root, full));
    }
  };
  walk(resolve(root, dir), []);
  return found.sort();
}
