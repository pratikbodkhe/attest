import { spawnSync } from 'child_process';
import { realpathSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, relative, resolve, sep } from 'path';
import { invalid, filled, inside, isFile, readJson } from './util.mjs';
import { isClassRef, isJestRef, isPytestRef } from './proof.mjs';

const TIERS = ['T1', 'T2', 'T3', 'T4'];
const EARS = /^(WHEN|IF|WHILE|WHERE|THE)\b/;
const NAME = /^[A-Za-z0-9-]+$/;
const V = '(?:0|[1-9]\\d*)(?:\\.(?:0|[1-9]\\d*)){0,2}';
const CONDITION = new RegExp(`^(?:darwin|linux|(node|swift) >= ${V})$`);

export const refOf = (t) => (typeof t === 'string' ? t : t?.test);

const refuse = (rel) => (reason) => {
  throw invalid(rel, reason);
};

/** A spec from its parsed text, checked without looking at any other file. */
export function readSpec(value, rel) {
  const spec = value ?? {};
  const bad = refuse(rel);
  for (const key of ['rules', 'facts', 'dependencies', 'writes'])
    if (spec[key] !== undefined && !Array.isArray(spec[key]))
      bad(`${key} must be a list`);
    else if (
      spec[key]?.some((e) => !e || typeof e !== 'object' || e.id === undefined)
    )
      bad(`${key} must hold objects with an id`);
  for (const [id, entry] of Object.entries(spec.cases ?? {})) {
    const { tests, waiver } = entry ?? {};
    if (tests !== undefined) normalizeTests(entry, id, bad);
    if (waiver?.selector !== undefined && typeof waiver.selector !== 'string')
      bad(`case ${id} waiver selector must be text`);
    if (waiver?.test !== undefined && typeof waiver.test !== 'string')
      bad(`case ${id} waiver test must be text`);
  }
  const plain = (value) => {
    if (typeof value !== 'string' || !NAME.test(value))
      bad(`${value} is not a plain name (letters, digits and dashes)`);
  };
  if (!filled(spec.feature)) bad('feature is missing');
  plain(spec.feature);
  if (!TIERS.includes(spec.tier)) bad('tier must be T1, T2, T3 or T4');
  if (!['grilling', 'building', 'done'].includes(spec.status))
    bad('status must be grilling, building or done');
  const states = ({ id, states }) => {
    if (!Array.isArray(states) || states.length < 2)
      bad(`${id} needs at least two states`);
    const named = new Set();
    for (const state of states) {
      plain(state);
      if (named.has(state)) bad(`${id} repeats ${state}`);
      named.add(state);
    }
  };
  for (const rule of spec.rules ?? []) {
    plain(rule.id);
    if (!EARS.test(rule.ears ?? ''))
      bad(
        `rule ${rule.id} is not in EARS form (start with WHEN, IF, WHILE, WHERE or THE)`,
      );
  }
  for (const fact of spec.facts ?? []) {
    plain(fact.id);
    if (!Array.isArray(fact.surfaces) || !fact.surfaces.length)
      bad(`fact ${fact.id} has no surfaces`);
    fact.surfaces.forEach((surface, i) => {
      plain(surface);
      if (fact.surfaces.indexOf(surface) !== i)
        bad(`fact ${fact.id} repeats surface ${surface}`);
    });
    if (
      fact.kind !== undefined &&
      !['screen', 'push', 'read'].includes(fact.kind)
    )
      bad(`fact ${fact.id} kind must be screen, push or read`);
    states(fact);
  }
  const deps = spec.dependencies ?? [];
  if (deps.length > 8) bad('more than 8 dependencies: split the feature');
  for (const dep of deps) {
    plain(dep.id);
    states(dep);
  }
  const combinations = deps.reduce((n, dep) => n * dep.states.length, 1);
  if (combinations > 20000)
    bad(`${combinations} combinations of dependency states: split the feature`);
  for (const write of spec.writes ?? []) {
    plain(write.id);
    if (!Array.isArray(write.failures) || !write.failures.length)
      bad(`write ${write.id} has no failures`);
    write.failures.forEach((failure, i) => {
      plain(failure);
      if (write.failures.indexOf(failure) !== i)
        bad(`write ${write.id} repeats failure ${failure}`);
    });
  }
  const seen = new Set();
  for (const { id } of [
    ...(spec.rules ?? []),
    ...(spec.facts ?? []),
    ...(spec.dependencies ?? []),
    ...(spec.writes ?? []),
  ]) {
    if (seen.has(id)) bad(`duplicate id ${id}`);
    seen.add(id);
  }
  for (const { id, store } of spec.writes ?? [])
    if (!['server', 'phone', 'device'].includes(store))
      bad(`write ${id} store must be server, phone or device`);
  checkIntentShape(spec, bad);
  return spec;
}

export function loadSpec(root, rel) {
  const spec = readSpec(readJson(root, rel), rel);
  const bad = refuse(rel);
  if (spec.testFiles !== undefined) {
    if (
      !Array.isArray(spec.testFiles) ||
      !spec.testFiles.length ||
      spec.testFiles.some((file) => typeof file !== 'string')
    )
      bad('testFiles must be a list of paths');
    const others = testFilesWhere(root, (name) => name !== rel);
    for (const [at, file] of spec.testFiles.entries()) {
      if (spec.testFiles.indexOf(file) !== at)
        bad(`testFiles ${file} is listed twice`);
      const path = inside(root, file);
      if (!path) bad(`testFiles ${file} is outside the repository`);
      if (!isFile(path)) bad(`testFiles ${file} is not a file`);
      if (others.includes(file))
        bad(`testFiles ${file} is in testFiles of another spec`);
    }
  }
  return spec;
}

/** The paths in testFiles of the specs that keep(path, spec) accepts; a spec that does not read is skipped. */
export function testFilesWhere(root, keep) {
  const dir = join(root, 'spec', 'features');
  if (!statSync(dir, { throwIfNoEntry: false })) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      const path = `spec/features/${name}`;
      try {
        const spec = readJson(root, path);
        return keep(path, spec) && Array.isArray(spec?.testFiles)
          ? spec.testFiles.filter((file) => typeof file === 'string')
          : [];
      } catch {
        return [];
      }
    });
}

// A test is text or {test, needs}.
function normalizeTests(entry, id, bad) {
  if (!Array.isArray(entry.tests))
    bad(`case ${id} tests must be text or {test, needs}`);
  entry.needs = Object.create(null);
  entry.tests = entry.tests.map((t) => {
    if (typeof t === 'string') return t;
    if (
      !t ||
      typeof t !== 'object' ||
      Object.keys(t).sort().join() !== 'needs,test' ||
      typeof t.test !== 'string' ||
      !Array.isArray(t.needs) ||
      !t.needs.length ||
      !t.needs.every((c) => typeof c === 'string')
    )
      bad(`case ${id} tests must be text or {test, needs}`);
    const kinds = new Set();
    for (const c of t.needs) {
      const match = CONDITION.exec(c);
      if (!match)
        bad(
          `case ${id} needs ${JSON.stringify(c)} is not a condition: use darwin, linux, node >= 22 or swift >= 6.4`,
        );
      const kind = match[1] ?? 'os';
      if (kinds.has(kind))
        bad(`case ${id} needs more than one condition on ${kind}`);
      kinds.add(kind);
    }
    if (!isJestRef(t.test))
      bad(
        `case ${id} needs works only on a test that leaves a receipt, and ${t.test} is a file`,
      );
    if (isClassRef(t.test))
      bad(
        `case ${id} needs does not work on a ${isPytestRef(t.test) ? 'pytest' : 'JUnit'} test yet, and ${t.test} is one`,
      );
    entry.needs[t.test] = t.needs;
    return t.test;
  });
}

// The intent block quotes what was asked for; rules, facts, writes and cases cite quotes by id.
function checkIntentShape(spec, bad) {
  const { intent } = spec;
  const cited = [
    ...(spec.rules ?? []).map((e) => [`rule ${e.id}`, e.from]),
    ...(spec.facts ?? []).map((e) => [`fact ${e.id}`, e.from]),
    ...(spec.writes ?? []).map((e) => [`write ${e.id}`, e.from]),
    ...Object.entries(spec.cases ?? {}).map(([id, e]) => [
      `case ${id}`,
      e?.from,
    ]),
  ];
  if (intent === undefined) {
    for (const [what, from] of cited)
      if (from !== undefined)
        bad(`${what} cites quotes but the spec has no intent`);
    return;
  }
  if (!intent || typeof intent !== 'object' || Array.isArray(intent))
    bad('intent must be an object');
  const sources = intent.sources ?? [];
  if (!Array.isArray(sources) || !sources.length || !sources.every(filled))
    bad('intent sources must be a list of paths');
  const quotes = intent.quotes ?? [];
  if (!Array.isArray(quotes)) bad('intent quotes must be a list');
  const ids = new Set();
  for (const q of quotes) {
    if (!q || typeof q !== 'object') bad('intent quotes must hold objects');
    if (!filled(q.id) || !NAME.test(q.id))
      bad(`quote ${q.id} needs a plain id`);
    if (ids.has(q.id)) bad(`quote ${q.id} listed twice`);
    ids.add(q.id);
    if (!filled(q.text)) bad(`quote ${q.id} has no text`);
    if (!sources.includes(q.source))
      bad(`quote ${q.id} source ${q.source} is not in intent sources`);
    if (q.out !== undefined && !filled(q.out))
      bad(`quote ${q.id} out must say why it is out of scope`);
    if (q.paraphrase !== undefined && typeof q.paraphrase !== 'boolean')
      bad(`quote ${q.id} paraphrase must be true or false`);
    if (q.background !== undefined && typeof q.background !== 'boolean')
      bad(`quote ${q.id} background must be true or false`);
    if (q.background && q.out === undefined)
      bad(`quote ${q.id} background needs an out reason`);
  }
  for (const [what, from] of cited) {
    if (from === undefined) continue;
    if (!Array.isArray(from) || !from.every((f) => typeof f === 'string'))
      bad(`${what} from must be a list of quote ids`);
    for (const id of from)
      if (!ids.has(id)) bad(`${what} cites ${id}, which is not a quote`);
  }
}

/** Greedy covering array: first row of the lexicographic product that covers the most uncovered t-tuples. */
function coveringRows(deps, t) {
  const rows = deps.reduce(
    (acc, dep) => acc.flatMap((row) => dep.states.map((s) => [...row, s])),
    [[]],
  );
  const combos = [];
  const pick = (start, chosen) => {
    if (chosen.length === t) return combos.push(chosen);
    for (let i = start; i < deps.length; i++) pick(i + 1, [...chosen, i]);
  };
  pick(0, []);
  const tuples = (row) =>
    combos.map((c) => c.map((i) => `${i}:${row[i]}`).join('|'));
  const uncovered = new Set(rows.flatMap(tuples));
  const chosen = [];
  while (uncovered.size) {
    let best;
    let bestCount = 0;
    for (const row of rows) {
      const count = tuples(row).filter((k) => uncovered.has(k)).length;
      if (count > bestCount) [best, bestCount] = [row, count];
    }
    tuples(best).forEach((k) => uncovered.delete(k));
    chosen.push(best);
  }
  return chosen;
}

export function generateIds(spec, axes) {
  const deps = spec.dependencies ?? [];
  const t = Math.min(['T3', 'T4'].includes(spec.tier) ? 3 : 2, deps.length);
  return [
    ...(spec.rules ?? []).map((r) => `R:${r.id}`),
    ...(spec.facts ?? []).flatMap((f) =>
      f.surfaces.flatMap((surface) =>
        f.states.map((s) => `F:${f.id}@${surface}:${s}`),
      ),
    ),
    ...(deps.length ? coveringRows(deps, t) : []).map(
      (row) => `D:${deps.map((d, i) => `${d.id}=${row[i]}`).join('+')}`,
    ),
    ...(spec.writes ?? []).flatMap((w) =>
      w.failures.map((f) => `W:${w.id}:${f}`),
    ),
    ...axes.map((a) => `X:${a.id}`),
  ];
}

export function findings(root, rel, axes) {
  const body = readJson(root, rel);
  const bad = (reason) => {
    throw invalid(rel, reason);
  };
  if (!['for', 'against', 'judge'].includes(body?.side))
    bad('side must be for, against or judge');
  if (!Array.isArray(body.findings)) bad('findings must be a list');
  const axisIds = axes.map((a) => a.id);
  body.findings.forEach((f, i) => {
    const at = `finding ${i + 1}`;
    if (!f || typeof f !== 'object') bad(`${at} is not an object`);
    if (!filled(f.scenario)) bad(`${at} has no scenario`);
    if (!filled(f.missing)) bad(`${at} has no missing decision`);
    if (!axisIds.includes(f.axis)) bad(`${at} names an unknown axis ${f.axis}`);
    if (!['high', 'medium', 'low'].includes(f.severity))
      bad(`${at} severity must be high, medium or low`);
    if (!['owner', 'fable'].includes(f.routeTo))
      bad(`${at} must route to owner or fable`);
  });
  return [`${body.findings.length} findings valid`, ...keepLocal(root, rel)];
}

const git = (cwd, ...args) =>
  spawnSync('git', args, { cwd, timeout: 30000 }).status;

// Grill notes stay on the machine that ran the grill: a self-ignoring spec/grill/.gitignore, created
// only if absent and never through a link, keeps them out of every commit.
function keepLocal(root, rel) {
  const parts = relative(root, resolve(root, rel)).split(sep);
  if (parts.length !== 3 || parts[0] !== 'spec' || parts[1] !== 'grill')
    return [];
  const folder = join(root, 'spec', 'grill');
  // root is a real path, so any link on the way to spec/grill makes these differ.
  if (realpathSync(folder) !== folder) return [];
  const path = parts.join('/');
  // Outside git, or when git cannot read its index, ls-files exits with neither 0 nor 1.
  const tracked = git(
    root,
    'ls-files',
    '--error-unmatch',
    '--',
    `:(literal)${path}`,
  );
  if (tracked !== 0 && tracked !== 1) return [];
  try {
    writeFileSync(join(folder, '.gitignore'), '*\n', { flag: 'wx' });
  } catch {}
  if (tracked === 0) {
    const quoted = /^[\w./-]+$/.test(rel)
      ? rel
      : `'${rel.replace(/'/g, "'\\''")}'`;
    return [
      `${rel} is in git; grill notes stay on this machine. Run: git rm --cached ${quoted}`,
    ];
  }
  return git(root, 'check-ignore', '-q', '--', path) === 1
    ? [
        `${rel} is not ignored by git; grill notes stay on this machine. Add spec/grill/ to .gitignore`,
      ]
    : [];
}
