import { spawn, spawnSync } from 'child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'path';
import { fileURLToPath } from 'url';
import {
  finish,
  firstChange,
  keyOf,
  notWritten,
  readTree,
  refuse,
  sliceStamps,
  staleRun,
  stopOnSignal,
  unreadable,
  waitForLock,
} from './adapter.mjs';
import { canRunPytest } from './pytest-proof.mjs';
import receipts from './receipts.cjs';

const PLUGIN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'adapters',
  'pytest',
);
const LAUNCHERS = ['uv', 'poetry', 'pipenv', 'pdm', 'hatch'];
const NO_RUN = new Set([
  '--collect-only',
  '--co',
  '--fixtures',
  '--funcargs',
  '--fixtures-per-test',
  '--markers',
  '--setup-plan',
  '--setup-only',
  '-h',
  '--help',
  '-V',
  '--version',
]);
const OWN_PLUGIN = ['attest_pytest_plugin', 'no:attest_pytest_plugin'];
const OWN_INI = /^enable_assertion_pass_hook(?:=|$)/;
const base = (word) => word.split(/[\\/]/).pop();
export const PYTEST_ONLY =
  'attest run supports swift test, pytest and python -m pytest only';
export const NOTHING_RAN = 'attest run: no pytest test ran';
const STOPPED_EARLY =
  'attest run: pytest stopped before any test ran. Its output above says why.';
const CUT_SHORT =
  'attest run: pytest stopped before the run ended. Its output above says why.';
const INTERNAL_ERROR =
  'attest run: pytest hit an internal error. Its output above says why.';
const COUNTING_OFF =
  'attest run: pytest could not count asserts in this run (assertion rewriting is off), so each passing test needs a caught sabotage case.';

/** What a command that is not swift test says: the launcher hint when one was typed before pytest. */
export function unsupported(args) {
  const launcher = LAUNCHERS.includes(args[0]) && args[1] === 'run' && args[0];
  return launcher
    ? `${PYTEST_ONLY}. Put ${launcher} run before attest instead of after --.`
    : PYTEST_ONLY;
}

/** The command and its options when the words are pytest or python -m pytest, else null. */
export function pytestForm(args) {
  const launched = LAUNCHERS.includes(args[0]) && args[1] === 'run';
  const form = typedAlone(launched ? args.slice(2) : args);
  return form && launched
    ? {
        command: args[0],
        prefix: ['run', form.command, ...form.prefix],
        rest: form.rest,
      }
    : form;
}

function typedAlone(args) {
  const [first, ...rest] = args;
  if (first === undefined) return null;
  if (base(first) === 'pytest') return { command: first, prefix: [], rest };
  if (
    /^python(?:3(?:\.\d+)?)?$/.test(base(first)) &&
    rest[0] === '-m' &&
    rest[1] === 'pytest'
  )
    return { command: first, prefix: ['-m', 'pytest'], rest: rest.slice(2) };
  return null;
}

// The line for the first argument attest run cannot let through, as typed, or null.
function refusedArgument(rest) {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const next = rest[i + 1];
    const pair = (value) => `${a} ${value}`;
    if (a === '-p' && OWN_PLUGIN.includes(next)) return ownOption(pair(next));
    if (a.startsWith('-p') && OWN_PLUGIN.includes(a.slice(2)))
      return ownOption(a);
    if ((a === '-o' || a === '--override-ini') && OWN_INI.test(next ?? ''))
      return ownOption(pair(next));
    if (a.startsWith('--override-ini=') && OWN_INI.test(a.slice(15)))
      return ownOption(a);
    if (/^-o[^-]/.test(a) && OWN_INI.test(a.slice(2))) return ownOption(a);
    if (a === '--assert=plain') return needsRewrite(a);
    if (a === '--assert' && next === 'plain') return needsRewrite(pair(next));
    if (a === '-p' && next === 'no:assertion') return needsRewrite(pair(next));
    if (a === '-pno:assertion') return needsRewrite(a);
    if (NO_RUN.has(a))
      return `attest run runs tests. Use pytest ${a} without attest.`;
    if (a === '-f' || a === '--looponfail')
      return `attest run cannot use ${a}, because pytest would never end. Remove ${a}.`;
  }
  return null;
}
const ownOption = (typed) =>
  `attest run sets the pytest plugin and assert counting itself. Remove ${typed}.`;
const needsRewrite = (typed) =>
  `attest run needs pytest to rewrite asserts so it can count them. Remove ${typed}.`;

const STRING = (v) => typeof v === 'string';
const BOOL = (v) => typeof v === 'boolean';
const NULLABLE = (test) => (v) => v === null || test(v);
const ONE_OF =
  (...values) =>
  (v) =>
    values.includes(v);
const FIELDS = {
  refused: [
    ['reason', ONE_OF('option', 'old-pytest')],
    ['option', NULLABLE(STRING), true],
    ['pytest', NULLABLE(STRING), true],
  ],
  'session-start': [['pytest', STRING]],
  'test-start': [['nodeid', STRING]],
  'test-end': [['nodeid', STRING]],
  'test-abandoned': [['nodeid', STRING]],
  'test-report': [
    ['nodeid', STRING],
    ['when', STRING],
    ['outcome', STRING],
    ['xfail', BOOL],
    ['function', NULLABLE(BOOL)],
    ['file', NULLABLE(STRING)],
    ['classes', NULLABLE((v) => Array.isArray(v) && v.every(STRING))],
    ['name', NULLABLE(STRING)],
    ['printed', NULLABLE(STRING), true],
    ['failure', NULLABLE(ONE_OF('check', 'other'))],
    ['checks', NULLABLE(Number.isInteger)],
  ],
  'collect-error': [['path', STRING]],
  'file-skipped': [['path', STRING]],
  'cut-short': [],
  'session-end': [
    ['counting', BOOL],
    ['whole', BOOL],
    ['stopped', BOOL, true],
    ['continued', BOOL, true],
    ['imported', (v) => Array.isArray(v) && v.every(STRING), true],
  ],
};
const byBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Reads a version 0 report. The first reason in rule order wins: not JSON, version, unknown kind, missing
// field, ended without starting, never ended, ended without running; outside the repository and no end of
// session are judged once the files are known.
function readReport(text) {
  const first = [];
  const records = [];
  let sawStart = false;
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    const at = i + 1;
    let r;
    try {
      r = JSON.parse(raw);
    } catch {}
    if (r === null || typeof r !== 'object' || Array.isArray(r)) {
      first[0] ??= `line ${at} is not JSON`;
      return;
    }
    sawStart ||= r.kind === 'session-start';
    if (r.version !== 0) {
      first[1] ??= `unknown version ${r.version}`;
      return;
    }
    const fields = Object.hasOwn(FIELDS, r.kind) ? FIELDS[r.kind] : null;
    if (!fields) {
      first[2] ??= `unknown record kind ${r.kind} on line ${at}`;
      return;
    }
    const bad = fields.find(([name, ok, optional]) =>
      optional && !(name in r) ? false : !ok(r[name]),
    );
    if (bad) {
      first[3] ??= `line ${at} is missing ${bad[0]}`;
      return;
    }
    records.push(r);
  });
  const tests = new Map();
  const test = (id) => {
    if (!tests.has(id))
      tests.set(id, {
        open: 0,
        starts: 0,
        ends: 0,
        endsBeforeStart: 0,
        reports: [],
        abandoned: false,
        info: {},
      });
    return tests.get(id);
  };
  const out = {
    tests,
    collectErrors: [],
    skippedFiles: [],
    cutShort: false,
    refused: null,
    hasStart: sawStart,
    end: null,
  };
  for (const r of records) {
    if (r.kind === 'refused') out.refused ??= r;
    else if (r.kind === 'session-end') out.end = r;
    else if (r.kind === 'cut-short') out.cutShort = true;
    else if (r.kind === 'collect-error') out.collectErrors.push(r.path);
    else if (r.kind === 'file-skipped') out.skippedFiles.push(r.path);
    else if (r.kind === 'test-start') {
      const t = test(r.nodeid);
      t.open++;
      t.starts++;
    } else if (r.kind === 'test-end') {
      const t = test(r.nodeid);
      if (t.open) t.open--;
      else t.endsBeforeStart++;
      t.ends++;
    } else if (r.kind === 'test-abandoned') test(r.nodeid).abandoned = true;
    else if (r.kind === 'test-report') {
      const t = test(r.nodeid);
      t.reports.push(r);
      for (const field of ['function', 'file', 'classes', 'name', 'printed'])
        if (t.info[field] == null && r[field] != null) t.info[field] = r[field];
    }
  }
  const live = [...tests].filter(([, t]) => !t.abandoned);
  const ids = (pick) =>
    live
      .filter(([, t]) => pick(t))
      .map(([id]) => id)
      .sort(byBytes);
  const [unstarted] = ids((t) => t.endsBeforeStart > 0);
  if (unstarted) first[4] = `${unstarted} ended without starting`;
  const hung = ids((t) => t.open > 0);
  if (hung.length)
    first[5] = `these tests started and did not end: ${hung.join(', ')}`;
  const [idle] = ids(
    (t) =>
      t.info.function === true &&
      t.ends > 0 &&
      !t.reports.some(
        (r) =>
          r.when === 'call' ||
          r.outcome === 'skipped' ||
          r.xfail ||
          r.outcome === 'failed',
      ),
  );
  if (idle) first[6] = `${idle} ended without running`;
  out.error = first;
  return out;
}

// One receipt per pytest function that ran or was skipped, grouped by the path git lists for its file.
function receiptsOf(top, report, tracked) {
  const counting = report.end?.counting ?? false;
  const cache = new Map();
  const fresh = {};
  const outside = [];
  for (const [id, t] of report.tests) {
    if (t.abandoned || t.info.function !== true || !t.reports.length) continue;
    const key = keyOf(top, t.info.file ?? '', cache, tracked);
    if (!key) {
      outside.push([t.info.printed ?? id, t.info.file, id]);
      continue;
    }
    const bad = t.reports.filter(
      (r) => !r.xfail && r.outcome !== 'passed' && r.outcome !== 'skipped',
    );
    const xfail = !bad.length && t.reports.some((r) => r.xfail);
    const skipped =
      !bad.length && (xfail || t.reports.some((r) => r.outcome === 'skipped'));
    const checks = t.reports
      .filter((r) => r.when === 'call' && r.checks !== null)
      .map((r) => r.checks);
    (fresh[key] ??= []).push({
      id,
      suites: t.info.classes ?? [],
      name: t.info.name ?? id,
      outcome: bad.length ? 'failed' : skipped ? 'skipped' : 'passed',
      failure: bad.length
        ? bad.every(
            (r) =>
              r.when === 'call' &&
              r.outcome === 'failed' &&
              r.failure === 'check',
          )
          ? 'check'
          : 'other'
        : null,
      xfail,
      assertions:
        counting && !skipped && checks.length ? Math.min(...checks) : null,
    });
  }
  outside.sort((a, b) => byBytes(a[2], b[2]));
  return { fresh, outside: outside[0] };
}

// On a disk that ignores letter case pytest does not find a file typed with other case, so a path that
// differs from the file's own spelling only by case is typed the way the disk spells it.
function spelled(arg) {
  const [path, ...node] = arg.split('::');
  if (arg.startsWith('-') || !path) return arg;
  try {
    const real = realpathSync.native(resolve(path));
    const own = isAbsolute(path)
      ? real
      : relative(realpathSync.native(process.cwd()), real).split(sep).join('/');
    return own !== path &&
      own.toLowerCase() === path.replace(/^\.\//, '').toLowerCase()
      ? [own, ...node].join('::')
      : arg;
  } catch {
    return arg;
  }
}

// A bare pytest in an activated environment that has no pytest of its own would run another Python, which
// cannot see that environment's packages (the sabotage runner already uses the environment's python).
function inActiveEnvironment({ command, prefix }) {
  const env = process.env.VIRTUAL_ENV;
  if (
    !env ||
    prefix.length ||
    command.includes('/') ||
    base(command) !== 'pytest'
  )
    return { command, prefix };
  const python = join(env, 'bin', 'python');
  return existsSync(join(env, 'bin', 'pytest')) || !canRunPytest(python)
    ? { command, prefix }
    : { command: python, prefix: ['-m', 'pytest'] };
}

export async function runPytest(form) {
  // Taken before any python starts, so nothing it runs can read the key.
  const key = receipts.signingKey({ consume: true });
  const { command, prefix } = inActiveEnvironment(form);
  const typed = form.rest;
  const refused = refusedArgument(typed);
  if (refused) return refuse(refused);
  const rest = typed.map(spelled);
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (git.status !== 0)
    return refuse('attest run needs a git repository. Run git init first.');
  const top = realpathSync.native(git.stdout.trim());
  const temp = realpathSync.native(tmpdir());
  if (temp === top || temp.startsWith(top + sep))
    return refuse(
      `attest run: the temporary folder ${tmpdir()} is inside this repository. Set TMPDIR to a folder outside it.`,
    );
  // The sabotage runner asks where pytest imported the code from; the tests never see this variable.
  const importsFile = process.env.ATTEST_RUN_IMPORTS;
  delete process.env.ATTEST_RUN_IMPORTS;
  const reportDir = mkdtempSync(join(tmpdir(), 'attest-run-'));
  const bytecode = mkdtempSync(join(tmpdir(), 'attest-bytecode-'));
  let child;
  let written = false;
  const off = stopOnSignal({
    child: () => child,
    folders: [reportDir, bytecode],
    written: () => written,
    lead: '\n',
  });
  const attempt = async () => {
    const before = await readTree(top);
    const env = { ATTEST_PYTEST_REPORT: reportDir, ...process.env };
    env.ATTEST_PYTEST_REPORT = reportDir;
    env.PYTHONPATH = [PLUGIN_DIR, process.env.PYTHONPATH]
      .filter(Boolean)
      .join(delimiter);
    env.PYTHONPYCACHEPREFIX = bytecode;
    child = spawn(
      command,
      [
        ...prefix,
        '-p',
        'attest_pytest_plugin',
        '-o',
        'enable_assertion_pass_hook=true',
        '-o',
        `attest_top=${top}`,
        `--basetemp=${join(reportDir, 'basetemp')}`,
        ...rest,
      ],
      {
        detached: true,
        stdio: 'inherit',
        env,
      },
    );
    let notFound = false;
    const code = await new Promise((done) => {
      child.on('error', () => {
        notFound = true;
        done(127);
      });
      child.on('close', (status) => done(status ?? 1));
    });
    if (notFound)
      return {
        lines: [
          `attest run: ${form.command} was not found. Install pytest or activate the environment that has it.`,
        ],
        code: 127,
      };
    const file = join(reportDir, 'report.jsonl');
    const report = readReport(
      existsSync(file) ? readFileSync(file, 'utf8') : '',
    );
    if (importsFile)
      writeFileSync(importsFile, JSON.stringify(report.end?.imported ?? []));
    if (report.refused)
      return refuse(
        report.refused.reason === 'option'
          ? `attest run cannot run with ${report.refused.option} switched on. Remove it from the command, PYTEST_ADDOPTS or the pytest config.`
          : `attest run needs pytest 8.0 or newer. This is pytest ${report.refused.pytest}.`,
      );
    if (!report.hasStart) return { lines: [STOPPED_EARLY], code: code || 1 };
    let after;
    try {
      after = await readTree(top);
    } catch (failure) {
      return notWritten(failure);
    }
    const changed = firstChange(before, after);
    if (changed) return staleRun(changed);
    const tracked = new Map(
      [...after.keys()].map((path) => [path.toLowerCase(), path]),
    );
    const { fresh, outside } = receiptsOf(top, report, tracked);
    const reason =
      report.error.find(Boolean) ??
      (outside &&
        `${outside[0]} is in ${outside[1]}, which is outside this repository`) ??
      (report.end ? undefined : 'no end of session');
    if (reason) return unreadable(reason);
    if (code === 3) return { lines: [INTERNAL_ERROR], code: 3 };
    if (report.collectErrors.length) {
      const [first] = report.collectErrors
        .map((path) => relative(top, realTarget(path)).split(sep).join('/'))
        .sort(byBytes);
      return {
        lines: [
          `attest run: pytest could not collect ${first}. Its output above says why.`,
        ],
        // pytest ends 2 when a collection error interrupts the session, also under pytest-xdist.
        code: report.end?.continued ? code || 1 : code === 1 ? 2 : code || 1,
      };
    }
    if (report.cutShort) return { lines: [CUT_SHORT], code: code || 1 };
    const skipped = report.skippedFiles
      .map((path) => keyOf(top, path, new Map(), tracked))
      .filter((path) => path && !fresh[path]);
    const nothing = !Object.keys(fresh).length;
    if (nothing && !skipped.length)
      return { lines: [NOTHING_RAN], code: code || 1 };
    await waitForLock(top);
    try {
      const moved = receipts.mergeReceipts(top, fresh, key, {
        lockWait: 1000,
        partial: true,
        replace: report.end.whole,
        skipped,
        after: sliceStamps(after),
      });
      if (moved) return staleRun(moved);
    } catch (failure) {
      return notWritten(failure);
    }
    written = true;
    if (nothing) return { lines: [NOTHING_RAN], code: code || 1 };
    // pytest ends 2 for a session a plugin or --sw stopped; with a failed test the person's run failed.
    const failed = Object.values(fresh).some((tests) =>
      tests.some((t) => t.outcome === 'failed'),
    );
    return {
      lines: report.end.counting ? [] : [COUNTING_OFF],
      code: code === 2 && report.end.stopped && failed ? 1 : code,
    };
  };
  try {
    return await finish(await attempt(), '\n');
  } finally {
    off();
    rmSync(reportDir, { recursive: true, force: true });
    rmSync(bytecode, { recursive: true, force: true });
  }
}

const realTarget = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};
