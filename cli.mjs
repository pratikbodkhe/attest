#!/usr/bin/env node
import { spawnSync } from 'child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'fs';
import { dirname, join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';
import { approve } from './core/approval.mjs';
import { collect } from './core/collect.mjs';
import { intentProblems, traceLines } from './core/intent.mjs';
import {
  VERDICTS,
  judged as isJudged,
  judgeTasks,
  recordSameAgent,
  recordVerdict,
  sameAgentLines,
  taskLines,
} from './core/judge.mjs';
import { nextLines, nextSteps } from './core/next.mjs';
import { writeReport } from './core/report.mjs';
import { loadAxes, loadConfig } from './core/config.mjs';
import { gate } from './core/gate.mjs';
import { recordGate } from './core/ledger.mjs';
import { ledgerLines, readLedger } from './core/ledger-stats.mjs';
import { countEscapes, escapeLines } from './core/escapes.mjs';
import { KEY_VARS, evalCommand } from './core/eval-run.mjs';
import { sabotage } from './core/sabotage.mjs';
import { run } from './core/run.mjs';
import { linkedSpec } from './core/ids.mjs';
import { findings, generateIds, loadSpec } from './core/spec.mjs';
import { init, invalid as invalidConfig, releaseCommit } from './core/init.mjs';
import { join as joinParts } from './core/join.mjs';
import { pin } from './core/pin.mjs';
import {
  cannotRead,
  compareReleases,
  invalidProblem,
  isRelease,
  note,
  problem,
} from './core/util.mjs';
import { DEFAULT_SOURCE, readVersion, sync, tampered } from './core/vendor.mjs';

const USAGE =
  'usage: attest init | cases <spec> | gate [--merge] [--json] [--base <ref> [--accept-new]] | findings <file> | collect | sync <tag> [--from <repo>] | pin <tag> | join <folder>... | sabotage [--check | --changed [ref]] [--feature <name>] [--case <name>] [--shard <part>/<parts>] | eval [--suite <name>]... [--case <name>] [--check | --sabotage] [--changed] | doctor [--root dir] | trace <spec> | approve <spec> [--by <name>] | next [--json] | judge [--feature <name>] [--json] | judge <feature> <case> --verdict <match|partial|mismatch> --reason <text> | report <spec> [--out <file>] [--json] | run -- <test command> | stats [--base <ref>] [--since <day>] [--json] | --help | --version';

// Every option a command takes, and whether it is followed by a value. An option a command
// does not take is refused, so a typo such as --mrege can never quietly run a weaker gate.
const VALUE = 'value';
const OPTIONAL = 'optional';
const OPTIONS = {
  init: {},
  pin: {},
  cases: {},
  gate: {
    '--merge': false,
    '--json': false,
    '--base': VALUE,
    '--accept-new': false,
  },
  findings: {},
  collect: {},
  join: {},
  run: {},
  sync: { '--from': VALUE },
  sabotage: {
    '--check': false,
    '--changed': OPTIONAL,
    '--feature': VALUE,
    '--case': VALUE,
    '--shard': VALUE,
    '--work': VALUE,
  },
  eval: {
    '--suite': VALUE,
    '--case': VALUE,
    '--check': false,
    '--sabotage': false,
    '--changed': false,
  },
  doctor: {},
  trace: {},
  approve: { '--by': VALUE },
  next: { '--json': false },
  'same-agent': {},
  report: { '--out': VALUE, '--json': false },
  stats: { '--base': VALUE, '--since': VALUE, '--json': false },
  judge: {
    '--json': false,
    '--feature': VALUE,
    '--verdict': VALUE,
    '--reason': VALUE,
  },
};
const TARGETS = {
  join: Infinity,
  pin: 1,
  cases: 1,
  findings: 1,
  sync: 1,
  trace: 1,
  approve: 1,
  judge: 2,
  report: 1,
  'same-agent': 1,
};

// Options may come before the command, so the command is the first word that is not an option's value.
const TAKES_VALUE = new Set([
  '--root',
  ...Object.values(OPTIONS).flatMap((o) =>
    Object.keys(o).filter((k) => o[k] === VALUE),
  ),
]);
const commandAt = (argv) =>
  argv.findIndex((a, i) => !a.startsWith('-') && !TAKES_VALUE.has(argv[i - 1]));

// JavaScript reads 2026-02-30 as 2 March, so the day has to come back as it was given.
const isDay = (text) => {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(+date) && date.toISOString().slice(0, 10) === text;
};

function parseArgs(all) {
  // Everything after -- belongs to the command attest run wraps, and is never read as attest options.
  const dash = all.indexOf('--');
  const given = dash === -1 ? all : all.slice(0, dash);
  // --base=main is read as --base main.
  const argv = given.flatMap((a) =>
    a.startsWith('--') && a.includes('=')
      ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]
      : [a],
  );
  const at = commandAt(argv);
  const command = at === -1 ? undefined : argv[at];
  const known = { '--root': VALUE, ...(OPTIONS[command] ?? {}) };
  const options = {};
  // An option given more than once (eval --suite a --suite b) keeps every value here.
  const lists = {};
  const positional = [];
  let wrong;
  for (let i = 0; i < argv.length; i++) {
    if (i === at) continue;
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--version') return { version: true };
    if (!arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    if (!Object.hasOwn(known, arg)) {
      wrong ??= `UNKNOWN OPTION ${arg}${command ? ` for ${command}` : ''}`;
      continue;
    }
    const next = argv[i + 1];
    // A value may start with a dash (a path such as -repo), but never be another option.
    // An empty value (--feature=) is no value: it must never widen a command to everything.
    const hasValue =
      next !== undefined &&
      next !== '' &&
      (known[arg] === VALUE
        ? !Object.hasOwn(known, next) &&
          !['--help', '-h', '--version'].includes(next)
        : !next.startsWith('-'));
    if (known[arg] === VALUE && !hasValue) {
      wrong ??= `MISSING VALUE ${arg} needs a value`;
      continue;
    }
    options[arg] =
      known[arg] && hasValue && known[arg] !== false ? argv[++i] : true;
    (lists[arg] ??= []).push(options[arg]);
  }
  if (!wrong && positional.length > (TARGETS[command] ?? 0))
    wrong = `UNEXPECTED ARGUMENT ${positional[TARGETS[command] ?? 0]}`;
  if (command === 'eval' && !wrong) {
    if (options['--check'] && (options['--sabotage'] || options['--changed']))
      wrong = 'UNKNOWN OPTION --check with --sabotage or --changed';
    else if (options['--case'] && (lists['--suite'] ?? []).length !== 1)
      wrong = 'MISSING VALUE --case needs one --suite';
  }
  if (command === 'stats' && '--since' in options && !isDay(options['--since']))
    wrong ??= 'MISSING VALUE --since needs a day: YYYY-MM-DD';
  if (dash !== -1 && command !== 'run')
    wrong ??= `UNKNOWN OPTION --${command ? ` for ${command}` : ''}`;
  return {
    command,
    target: positional[0],
    positional,
    options,
    lists,
    wrong,
    rest: all.slice(dash + 1),
  };
}

const args = process.argv.slice(2);
const parsed = parseArgs(args);
const option = (name) =>
  typeof parsed.options?.[name] === 'string' ? parsed.options[name] : undefined;
const flag = (name) => parsed.options?.[name] !== undefined;
const { command, target } = parsed;
const [, part, parts] = (
  /^(\d+)\/(\d+)$/.exec(option('--shard') ?? '') ?? []
).map(Number);
const shard = part >= 1 && part <= parts ? { part, parts } : undefined;
// The proof card and scripts read this, so every cause of no count comes as JSON too.
const statsJson = () => flag('--json') && command === 'stats' && !parsed.wrong;
const notCounted = (reason) => ({
  ledger: { counted: false, reason },
  escapes: { counted: false, base: option('--base') ?? null, reason },
});
const statsText = (parts) =>
  JSON.stringify({ schema: 1, since: option('--since') ?? null, ...parts });
let root;
const clean = { ...process.env, LC_ALL: 'C' };
delete clean.GIT_DIR;
delete clean.GIT_WORK_TREE;
// attest eval takes the key variables only after this, so this git never sees them.
for (const name of KEY_VARS) delete clean[name];
const top =
  option('--root') ||
  parsed.help ||
  parsed.version ||
  parsed.wrong ||
  command === 'run'
    ? undefined
    : spawnSync('git', ['rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        env: clean,
      });
if (
  top &&
  top.status !== 0 &&
  top.error?.code !== 'ENOENT' &&
  !top.stderr?.includes('not a git repository (or any')
) {
  const line = `NO PROJECT: git could not name the top folder (${
    top.stderr?.split('\n')[0] || top.error?.message || 'git said nothing'
  }); fix that or pass --root <folder>`;
  console.log(statsJson() ? statsText(notCounted(line)) : line);
  process.exit(1);
}
try {
  root = realpathSync(
    resolve(
      option('--root') ??
        (top?.status === 0 ? top.stdout.replace(/\n$/, '') : process.cwd()),
    ),
  );
} catch {
  parsed.wrong ??= `NO FOLDER ${option('--root')}`;
}

const here = dirname(fileURLToPath(import.meta.url));
const NO_VERSION = 'NO VERSION tools/attest: run sync';
const versionOf = () => {
  try {
    const vendored = readVersion(here);
    if (vendored?.tag) return vendored.tag;
  } catch {}
  try {
    return JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
};
const tamperedProblems = (dir) =>
  tampered(dir, root).map((p) => problem('TAMPERED', `TAMPERED ${p}`));

let entries = [];
let nextResult;
let enrolled = true;
let judgeResult;
let reportResult;
let statsResult;
// Specs the judge looks at, skipping any that do not load (the gate names those).
const judgedSpecs = (ctx) => {
  const dir = join(root, 'spec', 'features');
  return (
    statSync(dir, { throwIfNoEntry: false })
      ? readdirSync(dir)
          .filter((n) => n.endsWith('.json'))
          .sort()
      : []
  )
    .flatMap((name) => {
      try {
        return [loadSpec(root, `spec/features/${name}`)];
      } catch {
        return [];
      }
    })
    .filter((spec) => isJudged(ctx.config, spec));
};
let specs = [];
let approved;
let judgedIds;
let failed = false;
let runCode;
try {
  if (parsed.help) {
    entries = [note(USAGE)];
  } else if (parsed.version) {
    entries = [note(`attest ${versionOf()}`)];
  } else if (parsed.wrong) {
    entries = [problem('USAGE', parsed.wrong), note(USAGE)];
  } else if (
    [
      'pin',
      'cases',
      'findings',
      'sync',
      'trace',
      'approve',
      'report',
      'same-agent',
    ].includes(command) &&
    !target
  ) {
    entries = [problem('USAGE', USAGE)];
  } else if (command === 'init') {
    let version;
    try {
      ({ version } = JSON.parse(
        readFileSync(join(here, 'package.json'), 'utf8'),
      ));
    } catch {}
    entries = init(root, String(version));
  } else if (command === 'pin') {
    entries = pin(root, target);
  } else if (command === 'cases') {
    const ctx = { root, config: loadConfig(root) };
    entries = generateIds(loadSpec(root, target), loadAxes(ctx)).map(note);
  } else if (command === 'findings') {
    const ctx = { root, config: loadConfig(root) };
    entries = findings(root, target, loadAxes(ctx)).map(note);
  } else if (command === 'gate') {
    const bad = readVersion(here)
      ? tamperedProblems(here)
      : here.endsWith(join('tools', 'attest'))
        ? [problem('NO VERSION', NO_VERSION)]
        : [];
    if (bad.length) entries = bad;
    else {
      ({ entries, specs, approved, judgedIds } = gate(
        { root, config: loadConfig(root) },
        flag('--merge'),
        option('--base'),
        { acceptNew: flag('--accept-new') },
      ));
      if (approved && !entries.some((e) => e.code))
        entries.push(
          note(
            `verified against ${approved} human-approved spec${approved === 1 ? '' : 's'}`,
          ),
        );
    }
  } else if (command === 'trace') {
    const spec = loadSpec(root, target);
    entries = intentProblems(root, spec).length
      ? [
          ...traceLines(root, spec)
            .slice(0, (spec.intent?.quotes ?? []).length)
            .map(note),
          ...intentProblems(root, spec),
        ]
      : traceLines(root, spec).map(note);
  } else if (command === 'approve') {
    const ctx = { root, config: loadConfig(root) };
    const spec = loadSpec(root, target);
    entries = approve(
      root,
      target,
      spec,
      generateIds(spec, loadAxes(ctx)),
      option('--by'),
    );
  } else if (command === 'judge') {
    const ctx = { root, config: loadConfig(root) };
    const specs = judgedSpecs(ctx);
    const linked = (spec) =>
      linkedSpec(ctx, spec, `spec/features/${spec.feature}.json`);
    if (target) {
      const spec = specs.find((s) => s.feature === target);
      entries = !spec
        ? [
            problem(
              'JUDGE REFUSED',
              `JUDGE REFUSED ${target}: no judged spec has this feature`,
            ),
          ]
        : !parsed.positional[1]
          ? [problem('USAGE', USAGE)]
          : recordVerdict(
              ctx,
              linked(spec).spec,
              parsed.positional[1],
              option('--verdict'),
              option('--reason'),
            );
    } else {
      const wanted = specs
        .filter(
          (s) => !option('--feature') || s.feature === option('--feature'),
        )
        .map(linked);
      judgeResult = wanted
        .flatMap(({ spec }) => judgeTasks(ctx, spec))
        .filter((t) => !VERDICTS.includes(t.state));
      entries = [
        ...wanted.flatMap(({ lines }) => lines.map((l) => l.line)),
        ...taskLines(judgeResult),
        ...wanted.flatMap(({ spec }) => sameAgentLines(root, spec.feature)),
      ].map(note);
    }
  } else if (command === 'stats') {
    const base = option('--base') ?? loadConfig(root).sabotage.base;
    const since = option('--since');
    const ledger = readLedger(root, since);
    const escapes = countEscapes(root, base, since);
    statsResult = { ledger, escapes };
    failed = !escapes.counted;
    entries = [
      ...ledgerLines(ledger, since),
      '',
      ...escapeLines(escapes, since),
    ].map(note);
  } else if (command === 'report') {
    const spec = loadSpec(root, target);
    const out = option('--out') ? resolve(root, option('--out')) : undefined;
    const { data, file } = writeReport(
      { root, config: loadConfig(root) },
      spec,
      out,
      target,
    );
    reportResult = data;
    entries = [note(`wrote ${relative(root, file) || file}`)];
  } else if (command === 'next') {
    enrolled =
      existsSync(join(root, 'attest.json')) ||
      existsSync(join(root, 'tools', 'attest'));
    if (!enrolled && flag('--json')) nextResult = [];
    else {
      let config;
      try {
        config = loadConfig(root);
      } catch (error) {
        if (error.message === 'cannot be read') throw error;
        entries = invalidConfig(error.message);
      }
      if (config) {
        nextResult = nextSteps({ root, config });
        entries = nextLines(nextResult).map(note);
      }
    }
  } else if (command === 'same-agent') {
    const step = nextSteps({ root, config: loadConfig(root) }).find(
      (s) => s.id === target && s.who === 'fresh-agent',
    );
    entries = step
      ? recordSameAgent(root, step)
      : [
          problem(
            'SAME AGENT REFUSED',
            `SAME AGENT REFUSED ${target}: attest next --json gives no fresh-agent step with this id now`,
          ),
        ];
  } else if (command === 'collect') {
    entries = collect(root, loadConfig(root)).map(note);
  } else if (command === 'join' && target) {
    entries = joinParts(root, parsed.positional);
  } else if (command === 'run') {
    const result = await run(parsed.rest);
    entries = result.lines.map(note);
    runCode = result.code;
  } else if (command === 'sync') {
    const { failed, lines } = sync(
      root,
      target,
      option('--from') ?? DEFAULT_SOURCE,
    );
    entries = failed ? [problem('SYNC FAILED', failed)] : lines.map(note);
  } else if (command === 'sabotage' && flag('--shard') && !shard) {
    entries = [
      problem(
        'BAD SHARD',
        `BAD SHARD ${option('--shard')}: give a part and a number of parts, such as 1/4`,
      ),
    ];
  } else if (command === 'sabotage') {
    const result = await sabotage(root, loadConfig(root), {
      check: flag('--check'),
      feature: option('--feature'),
      case: option('--case'),
      work: option('--work'),
      shard,
      changed: flag('--changed') ? (option('--changed') ?? true) : undefined,
    });
    entries = result.lines.map(note);
    failed = result.code !== 0;
  } else if (command === 'eval') {
    const result = await evalCommand(root, {
      suites: parsed.lists['--suite'] ?? [],
      case: option('--case'),
      check: flag('--check'),
      sabotage: flag('--sabotage'),
      changed: flag('--changed'),
    });
    entries = result.lines.map(note);
    failed = result.code !== 0;
  } else if (command === 'doctor') {
    const dir = join(root, 'tools', 'attest');
    const version = readVersion(dir);
    const bad = version ? tamperedProblems(dir) : undefined;
    const pinned = !version && loadConfig(root).pin;
    const points = pinned && releaseCommit(root, pinned.tag);
    entries = pinned
      ? points === null
        ? [note('could not check the pin: offline')]
        : !points
          ? [
              problem(
                'PIN MISMATCH',
                `PIN MISMATCH: ${pinned.tag} is not an attest release`,
              ),
            ]
          : points !== pinned.commit
            ? [
                problem(
                  'PIN MISMATCH',
                  `PIN MISMATCH: tag ${pinned.tag} points at ${points}, attest.json pins ${pinned.commit}`,
                ),
              ]
            : [note(`attest.json pins ${pinned.tag} (${pinned.commit})`)]
      : !version
        ? [problem('NO VERSION', NO_VERSION)]
        : bad.length
          ? bad
          : [
              note(`tools/attest matches ${version.tag}`),
              // attest pin needs attest.json, so a project without one is not told to move yet.
              ...(existsSync(join(root, 'attest.json'))
                ? [
                    note(
                      `MOVE TO PIN: a person runs npx -y github:pratikbodkhe/attest pin v${versionOf().replace(/^v/, '')}`,
                    ),
                  ]
                : []),
            ];
  } else {
    entries = [problem('USAGE', USAGE)];
  }
} catch (caught) {
  // A file attest could not read is named; anything else says what went wrong, never "undefined".
  const error = cannotRead(root, caught) ?? caught;
  entries = [
    error.invalidPath || target
      ? invalidProblem(error, target)
      : problem('FAILED', `FAILED ${command}: ${error.message}`),
  ];
}
const problems = entries.filter((e) => e.code);
if (command === 'gate' && !parsed.wrong)
  try {
    recordGate(root, entries, {
      specs,
      judgedIds,
      merge: flag('--merge'),
      base: option('--base'),
    });
  } catch (error) {
    console.error(
      `attest could not write .receipts/ledger.jsonl: ${error.message}`,
    );
  }
if (runCode !== undefined) process.exitCode = runCode;
else if (problems.length || failed) process.exitCode = 1;
if (command !== 'run' || entries.length)
  console.log(
    flag('--json') && command === 'gate'
      ? JSON.stringify({
          ok: !problems.length,
          problems,
          specs,
          approved: approved || undefined,
        })
      : flag('--json') && command === 'next' && nextResult
        ? JSON.stringify({ schema: 1, enrolled, steps: nextResult })
        : flag('--json') && command === 'report' && reportResult
          ? JSON.stringify(reportResult)
          : flag('--json') && command === 'judge' && judgeResult
            ? JSON.stringify({ tasks: judgeResult })
            : statsJson()
              ? statsText(
                  statsResult ??
                    notCounted(entries.map((e) => e.line).join('\n')),
                )
              : entries.map((e) => e.line).join('\n'),
  );

// The version this machine runs and the one CI runs, named on the error stream so the output and
// the exit code stay as they are. Only a person moves the pin, so the line gives their command.
if (command && !['init', 'pin'].includes(command) && !parsed.wrong) {
  let pinned;
  try {
    pinned = JSON.parse(readFileSync(join(root, 'attest.json'), 'utf8')).pin
      ?.tag;
  } catch {}
  const mine = `v${versionOf().replace(/^v/, '')}`;
  if (isRelease(pinned) && isRelease(mine) && mine !== pinned)
    console.error(
      `attest plugin is ${mine}, this repository pins ${pinned}. Your machine runs ${mine}, CI runs ${pinned}. To align, ${
        compareReleases(mine, pinned) > 0
          ? `a person runs: npx -y github:pratikbodkhe/attest pin ${mine}`
          : 'run: claude plugin update attest@attest'
      }`,
    );
}
