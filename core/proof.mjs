import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import receipts from './receipts.cjs';
import { filled, inside, isFile } from './util.mjs';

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

// A pytest ref names the classes from the outermost in and the test as pytest prints it, byte for byte; a
// test part without [ also names every parameter set of that function.
const pytestMatches = (title) => (t) => {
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

export function lookup(ctx, ref) {
  const { root } = ctx;
  const [file, ...name] = ref.split(' > ');
  const title = name.join(' > ');
  const path = inside(root, file);
  if (!path) return { problem: 'outside' };
  const receipt = ctx.receipts?.files?.[relative(root, path)];
  if (isPytestRef(ref) && !isFile(path)) return { problem: 'missing' };
  ctx.tree ??= receipts.treeOf(root, ctx.config.tree);
  ctx.codeTree ??= receipts.codeTreeOf(root, ctx.config.tree);
  if (
    !receipt ||
    !isFile(path) ||
    receipt.sha1 !== receipts.sha1(readFileSync(path)) ||
    receipt.tree !== (isPytestRef(ref) ? ctx.codeTree : ctx.tree)
  )
    return { problem: 'not-run' };
  if (isSwiftRef(ref)) {
    const swift = receipt.tests.filter(swiftMatches(name));
    if (!swift.length) return { problem: 'missing' };
    if (swift.length > 1) return { problem: 'ambiguous', count: swift.length };
    if (swift[0].stale) return { problem: 'not-run' };
    const test = { ...swift[0], status: swift[0].outcome, layers: [] };
    return test.status === 'passed' ? { test } : { problem: 'skipped', test };
  }
  if (isPytestRef(ref)) {
    if (receipt.skipped)
      return {
        problem: 'skipped',
        test: { status: 'skipped' },
        note: ' (pytest skipped the whole file)',
      };
    const matched = receipt.tests.filter(pytestMatches(title));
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
        }
      : { test: tests[0], tests };
  }
  const full = (t) => [...(t.ancestors ?? []), t.title].join(' > ');
  const exact = receipt.tests.filter((t) => full(t) === title);
  const found = exact.length
    ? exact
    : receipt.tests.filter((t) => t.title === title);
  if (!found.length) return { problem: 'missing' };
  if (found.length > 1) return { problem: 'ambiguous', count: found.length };
  const [test] = found;
  if (test.status !== 'passed') return { problem: 'skipped', test };
  if (test.assertions === 0) return { problem: 'no-assertion', test };
  return { test };
}

export function layersOf(ctx, ref) {
  const { root, config } = ctx;
  if (!isJestRef(ref))
    return matchProof(ctx, relative(root, inside(root, ref))).layers;
  const { test } = lookup(ctx, ref);
  const layers = [...test.layers];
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

export function waiverError(ctx, waiver) {
  const { root } = ctx;
  if (!waiver.selector && !waiver.test) return 'name a selector or a test';
  if (!filled(waiver.why)) return 'no why';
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

export const isFailing = (ctx, ref) =>
  isJestRef(ref) && lookup(ctx, ref).test?.failing;

export function refProblem(ctx, spec, id, ref) {
  const where = `${spec.feature} ${id} ${ref}`;
  const { problem, count, test, note } = isJestRef(ref)
    ? lookup(ctx, ref)
    : { problem: fileProblem(ctx, ref) };
  const skip = test?.status === 'failed' ? 'FAILED TEST' : 'SKIPPED TEST';
  return {
    outside: ['MISSING TEST', `MISSING TEST ${where} is outside the repo`],
    missing: ['MISSING TEST', `MISSING TEST ${where}`],
    'not-run': [
      'NOT RUN',
      `NOT RUN ${where}: ${isSwiftRef(ref) ? 'run attest run -- swift test' : isPytestRef(ref) ? 'run attest run -- pytest' : 'run npm test'}`,
    ],
    ambiguous: [
      'AMBIGUOUS TEST',
      `AMBIGUOUS TEST ${where}: ${count} tests have this title`,
    ],
    skipped: [skip, `${skip} ${where}${note ?? ''}`],
    'no-assertion': ['NO ASSERTION', `NO ASSERTION ${where}`],
  }[problem];
}
