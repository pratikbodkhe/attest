import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import receipts from './receipts.cjs';
import {
  filled,
  inside,
  invalidProblem,
  isFile,
  isObject,
  problem,
} from './util.mjs';

const STRINGS_AND_COMMENTS =
  /(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/.*/g;

const code = (path) =>
  readFileSync(path, 'utf8').replace(STRINGS_AND_COMMENTS, ' ');

const realSql = (text) => {
  const sql = text.replace(
    /'(?:[^']|'')*'|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|\/\*[\s\S]*?\*\/|--.*/g,
    (m) => (m[0] === "'" ? "''" : ''),
  );
  return (
    /\bplan\s*\(/i.test(sql) &&
    /\b(?:ok|is|isnt|throws_ok|lives_ok|results_eq|set_eq)\s*\(/i.test(sql)
  );
};

const CHECKS = { maestro: (text) => /^appId:/m.test(text), pgtap: realSql };

const matchProof = ({ root, config }, rel) =>
  config.fileProofs.find(
    (p) =>
      p.match.test(rel) &&
      !p.exclude?.test(rel) &&
      CHECKS[p.kind](readFileSync(join(root, rel), 'utf8')),
  );

function fileProblem(ctx, ref) {
  const path = inside(ctx.root, ref);
  if (!path) return 'outside';
  if (!isFile(path)) return 'missing';
  return matchProof(ctx, relative(ctx.root, path)) ? undefined : 'missing';
}

export const isJestRef = (ref) => ref.includes(' > ');
export const isSwiftRef = (ref) =>
  isJestRef(ref) && ref.split(' > ')[0].endsWith('.swift');
export const isPytestRef = (ref) =>
  isJestRef(ref) && ref.split(' > ')[0].endsWith('.py');
export const isJunitRef = (ref) =>
  isJestRef(ref) &&
  ['.kt', '.java'].some((ext) => ref.split(' > ')[0].endsWith(ext));
export const isClassRef = (ref) => isPytestRef(ref) || isJunitRef(ref);

// A pytest or JUnit ref names the classes from the outermost in and the test as the runner prints it, byte for
// byte; a test part without [ also names every parameter set of that function.
const classMatches = (title) => (t) => {
  const full = [...t.suites, t.name].join(' > ');
  return full === title || full.startsWith(`${title}[`);
};

// A Swift ref names every suite from the outermost in, each by its type name or display name, then the test
// by its function name or display name, byte for byte.
const swiftMatches = (parts) => (t) => {
  const suites = parts.slice(0, -1);
  return (
    t.suites.length === suites.length &&
    suites.every((p, i) => p === t.suites[i] || p === t.suiteNames[i]) &&
    [t.name, t.displayName].includes(parts.at(-1))
  );
};

// The tests a ref names in one receipt, a Swift test read with its outcome as its status.
const testsFor = (ref, tests) => {
  const name = ref.split(' > ').slice(1);
  if (isSwiftRef(ref))
    return tests
      .filter((t) => Array.isArray(t.suites) && Array.isArray(t.suiteNames))
      .filter(swiftMatches(name))
      .map((t) => ({ ...t, status: t.outcome, layers: [] }));
  return testsNamed(tests, name.join(' > '));
};

/** The jest tests a name picks: the one with that full name, row included, else every test with that title. */
export const testsNamed = (tests, name) => {
  const full = (t) =>
    [...(t.ancestors ?? t.ancestorTitles ?? []), t.title].join(' > ');
  const exact = tests.filter((t) => full(t) === name);
  return exact.length ? exact : tests.filter((t) => t.title === name);
};

// Swift Testing reports no passing checks, so a Swift pass needs no assertion count.
const assertsNothing = (ref, test) =>
  !isSwiftRef(ref) && !(test.assertions > 0);

export function lookup(ctx, ref) {
  const { root } = ctx;
  const [file, ...name] = ref.split(' > ');
  const path = inside(root, file);
  if (!path) return { problem: 'outside' };
  const receipt = ctx.receipts?.files?.[relative(root, path)];
  if (isClassRef(ref) && !isFile(path)) return { problem: 'missing' };
  ctx.tree ??= receipts.treeOf(root, ctx.config.tree);
  if (
    !receipt ||
    !isFile(path) ||
    receipt.sha1 !== receipts.sha1(readFileSync(path)) ||
    receipt.tree !== ctx.tree
  )
    return { problem: 'not-run' };
  const { machine } = receipt;
  if (isClassRef(ref)) {
    if (receipt.skipped)
      return {
        problem: 'skipped',
        test: { status: 'skipped' },
        note: ' (pytest skipped the whole file)',
        machine,
      };
    const matched = receipt.tests.filter(classMatches(name.join(' > ')));
    if (!matched.length) return { problem: 'missing' };
    if (matched.some((t) => t.stale)) return { problem: 'not-run' };
    const tests = matched.map((t) => ({ ...t, status: t.outcome, layers: [] }));
    const bad =
      tests.find((t) => t.status === 'failed') ??
      tests.find((t) => t.status !== 'passed');
    return bad
      ? {
          problem: 'skipped',
          test: bad,
          note: bad.xfail ? ' (marked xfail)' : '',
          machine,
        }
      : { test: tests[0], tests, machine };
  }
  const found = testsFor(ref, receipt.tests);
  if (!found.length) return { problem: 'missing' };
  if (found.length > 1) return { problem: 'ambiguous', count: found.length };
  const [test] = found;
  if (test.stale) return { problem: 'not-run' };
  if (test.status !== 'passed') return { problem: 'skipped', test, machine };
  if (assertsNothing(ref, test))
    return { problem: 'no-assertion', test, machine };
  return { test, machine };
}

const VERSION = /^\d+(\.\d+){0,2}/;

// Whether a recorded machine meets one needs condition: met, unmet, or unknown when it cannot say.
function verdict(machine, condition) {
  if (typeof machine?.os !== 'string') return 'unknown';
  const [kind, , wanted] = condition.split(' ');
  if (!wanted) return machine.os === kind ? 'met' : 'unmet';
  if (kind === 'swift' && machine.swift === null) return 'unmet';
  if (typeof machine[kind] !== 'string') return 'unknown';
  const have = VERSION.exec(machine[kind])?.[0].split('.');
  if (!have) return 'unknown';
  const want = wanted.split('.');
  for (let i = 0; i < 3; i++) {
    const [h, w] = [Number(have[i] ?? 0), Number(want[i] ?? 0)];
    if (h !== w) return h > w ? 'met' : 'unmet';
  }
  return 'met';
}

const facts = (machine, condition) => {
  const kind = condition.split(' ')[0];
  if (kind === 'darwin' || kind === 'linux')
    return `this run was on ${machine.os}`;
  return machine[kind] === null
    ? `this run had no ${kind}`
    : `this run had ${kind} ${machine[kind]}`;
};

export const wellFormed = (files) =>
  isObject(files) &&
  Object.values(files).every(
    (entry) =>
      isObject(entry) &&
      Array.isArray(entry.tests) &&
      entry.tests.every(
        (t) =>
          isObject(t) &&
          (t.ancestors === undefined || Array.isArray(t.ancestors)),
      ),
  );

export function loadJobs(ctx) {
  const { root, key } = ctx;
  const dir = join(root, '.receipts', 'jobs');
  const jobs = [];
  const problems = [];
  const names = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
    : [];
  for (const name of names) {
    const rel = `.receipts/jobs/${name}/receipts.json`;
    try {
      const parsed = JSON.parse(readFileSync(join(root, rel), 'utf8'));
      if (!wellFormed(parsed?.files)) throw new Error('malformed');
      if (key && !receipts.signed(key, parsed, 'files'))
        problems.push(
          problem(
            'UNSIGNED RECEIPTS',
            `UNSIGNED RECEIPTS ${rel}: not signed with the receipt key, so a test run did not write it`,
          ),
        );
      else jobs.push({ name, files: parsed.files });
    } catch {
      problems.push(invalidProblem(receipts.invalid(rel, 'malformed'), rel));
    }
  }
  return { jobs, problems };
}

// Every run that could hold a pass of a needs test: this run, then each job. A run that counts
// carries the test; one that does not says why.
function runsOf(ctx, ref, conditions) {
  const { root } = ctx;
  const [file] = ref.split(' > ');
  const rel = relative(root, inside(root, file));
  const now = receipts.sha1(readFileSync(join(root, rel)));
  return [{ name: 'this run', files: ctx.receipts.files }, ...ctx.jobs].map(
    ({ name: from, files }) => {
      const entry = files[rel];
      const run = (text, test) => ({ from, text, test });
      if (!entry) return run('not run');
      const { machine } = entry;
      if (typeof machine?.os !== 'string') return run('no machine recorded');
      const where = `${machine.os} node ${String(machine.node).split('.')[0]}`;
      if (entry.attest !== (ctx.stamp ??= receipts.stampOf(root)))
        return run(`${where}, another attest version`);
      if (entry.sha1 !== now || entry.tree !== ctx.tree)
        return run(`${where}, older code`);
      if (conditions.some((c) => verdict(machine, c) !== 'met'))
        return run(`${where}, needs not met`);
      const tests = Array.isArray(entry.tests) ? entry.tests : [];
      const found = testsFor(ref, tests);
      if (found.length !== 1 || found[0].stale) return run(`${where}, not run`);
      const [test] = found;
      if (test.status !== 'passed')
        return run(
          `${where}, ${test.status === 'failed' ? 'failed' : 'skipped'}`,
        );
      if (assertsNothing(ref, test)) return run(`${where}, no assertion`);
      return run(where, test);
    },
  );
}

// The test that proves a ref: this run's, or under --merge the one a run on a machine that
// meets every condition passed.
const provingTest = (ctx, ref, conditions) =>
  ctx.merge && conditions
    ? runsOf(ctx, ref, conditions).find((r) => r.test)?.test
    : lookup(ctx, ref).test;

export function layersOf(ctx, ref, conditions) {
  const { root, config } = ctx;
  if (!isJestRef(ref))
    return matchProof(ctx, relative(root, inside(root, ref))).layers;
  const layers = [...provingTest(ctx, ref, conditions).layers];
  const rel = relative(root, inside(root, ref.split(' > ')[0]));
  for (const [prefix, extra] of config.pathLayers)
    if (rel.startsWith(prefix)) layers.push(...extra);
  return layers.length ? layers : ['unit'];
}

const GUARDED = /__recordReceipt|\.receipts\//;

export function forgeries({ root, config, receipts: recorded }) {
  const found = new Set();
  const check = (rel) => {
    if (
      !config.recorders.has(rel) &&
      GUARDED.test(readFileSync(join(root, rel), 'utf8'))
    )
      found.add(rel);
  };
  const walk = (dir) => {
    if (relative(root, dir).split(sep).join('/') === 'tools/attest') return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name))
        check(relative(root, path).split(sep).join('/'));
    }
  };
  for (const top of config.guardRoots)
    if (existsSync(join(root, top))) walk(join(root, top));
  for (const rel of Object.keys(recorded?.files ?? {}))
    if (inside(root, rel) && isFile(join(root, rel))) check(rel);
  return [...found].sort();
}

const deep = (spec) => ['T3', 'T4'].includes(spec.tier);
const serverBacked = (spec) =>
  deep(spec) && (spec.writes ?? []).some((w) => w.store === 'server');

export function layerNeeds({ config: { needs, proofs } }, spec, id) {
  const pick = (names) => (names ?? []).map((name) => proofs[name]);
  const [kind, ...rest] = id.split(':');
  const key = rest.join(':');
  if (kind === 'R') return pick(needs.rule);
  if (kind === 'D') return pick(needs.dependency);
  if (kind === 'F') {
    const { kind: factKind = 'screen' } = spec.facts.find(
      (f) => f.id === key.split('@')[0],
    );
    const fact = needs.fact ?? {};
    return pick(fact[factKind] ?? fact.default);
  }
  const write = needs.write ?? {};
  if (kind === 'W')
    return [
      ...pick(write.default),
      ...(serverBacked(spec) &&
      spec.writes.find((w) => w.id === key.split(':')[0]).store === 'server'
        ? pick(write.server)
        : []),
    ];
  return [
    ...pick(needs.axis?.[key]),
    ...(serverBacked(spec) ? pick(needs.axisServer?.[key]) : []),
  ];
}

export function waiverGap(waiver) {
  if (!filled(waiver?.selector) && !filled(waiver?.test))
    return 'name a selector or a test';
  if (!filled(waiver.why)) return 'no why';
  return undefined;
}

export function waiverError(ctx, waiver) {
  const { root } = ctx;
  const gap = waiverGap(waiver);
  if (gap) return gap;
  if (waiver.selector) {
    const [file, name = ''] = waiver.selector.split('#');
    const path = inside(root, file);
    if (!path) return `${file} is outside the repo`;
    if (!isFile(path)) return `${file} does not exist`;
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return `${name} is not a name`;
    const exported = new RegExp(
      `export\\s+(?:default\\s+)?(?:const|let|function|async\\s+function|type|interface|enum|class)\\s+${name.replace(/\$/g, '\\$&')}(?![\\w$])`,
    );
    if (!exported.test(code(path))) return `${file} has no export ${name}`;
  }
  if (!waiver.test) return undefined;
  const [file] = waiver.test.split(' > ');
  const { problem, test } = isJestRef(waiver.test)
    ? lookup(ctx, waiver.test)
    : { problem: fileProblem(ctx, waiver.test) };
  if (problem === 'outside') return `${file} is outside the repo`;
  if (problem === 'not-run') return `${waiver.test} has not run: run npm test`;
  if (problem === 'missing' || problem === 'ambiguous')
    return `${waiver.test} does not exist`;
  if (problem === 'no-assertion') return `${waiver.test} checks nothing`;
  if (test && (test.status !== 'passed' || test.failing))
    return `${waiver.test} is not passing`;
  return undefined;
}

export const isFailing = (ctx, ref, conditions) =>
  isJestRef(ref) && provingTest(ctx, ref, conditions)?.failing;

export const notRunFix = (ref) => {
  if (isSwiftRef(ref)) return 'attest run -- swift test';
  if (isPytestRef(ref)) return 'attest run -- pytest';
  if (isJunitRef(ref)) return 'attest run -- ./gradlew test';
  return 'npm test';
};

export function refProblem(ctx, spec, id, ref) {
  const where = `${spec.feature} ${id} ${ref}`;
  const { problem, count, test, machine, note } = isJestRef(ref)
    ? lookup(ctx, ref)
    : { problem: fileProblem(ctx, ref) };
  const conditions = spec.cases[id].needs?.[ref];
  if (
    conditions &&
    (!problem || (problem === 'skipped' && test.status !== 'failed'))
  ) {
    const verdicts = conditions.map((c) => verdict(machine, c));
    const unmet = conditions.filter((_, i) => verdicts[i] === 'unmet');
    if (!ctx.merge && problem && unmet.length)
      return [
        'EXCUSED',
        `EXCUSED ${where}: needs ${unmet.join(' and ')}, ${unmet.map((c) => facts(machine, c)).join(' and ')}; gate --merge still needs a run where it passed`,
      ];
    if (
      ctx.merge &&
      (problem ? unmet.length : verdicts.some((v) => v !== 'met'))
    ) {
      const runs = runsOf(ctx, ref, conditions);
      if (!runs.some((r) => r.test))
        return [
          'PROVEN NOWHERE',
          `PROVEN NOWHERE ${where}: needs ${conditions.join(' and ')}, and no run on such a machine passed it (${runs.map((r) => `${r.from}: ${r.text}`).join('; ')})`,
        ];
      return undefined;
    }
  }
  const skip = test?.status === 'failed' ? 'FAILED TEST' : 'SKIPPED TEST';
  return {
    outside: ['MISSING TEST', `MISSING TEST ${where} is outside the repo`],
    missing: ['MISSING TEST', `MISSING TEST ${where}`],
    'not-run': ['NOT RUN', `NOT RUN ${where}: run ${notRunFix(ref)}`],
    ambiguous: [
      'AMBIGUOUS TEST',
      `AMBIGUOUS TEST ${where}: ${count} tests have this title`,
    ],
    skipped: [skip, `${skip} ${where}${note ?? ''}`],
    'no-assertion': ['NO ASSERTION', `NO ASSERTION ${where}`],
  }[problem];
}
