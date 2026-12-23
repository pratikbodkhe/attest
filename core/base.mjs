import { spawnSync } from 'child_process';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { devNull } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { isDeepStrictEqual } from 'util';
import { evalWeakenings } from './eval.mjs';
import { marksIn } from './ids.mjs';
import { generateIds, refOf } from './spec.mjs';
import {
  compareReleases,
  filled,
  invalid,
  isFile,
  isRelease,
  note,
  problem,
} from './util.mjs';

// gate --base <ref>: everything a model could loosen to make the gate pass is compared with the
// base branch, and each loosening is its own WEAKENED line. Code cannot tell a person from a
// model, so a weakening that is meant must be merged by a person who saw the line.

const STATUS = { grilling: 0, building: 1, done: 2 };
const TIER = { T1: 1, T2: 2, T3: 3, T4: 4 };
const DEFAULT_IGNORE = ['spec/', 'docs/', '.receipts/', '*.md'];
const DEFAULT_GUARD = ['test'];
const DEFAULT_PROTECT = [
  'attest.json',
  'tools/attest/',
  '.receipts/',
  '.github/',
  '.claude/',
];

// Only the repository's real history counts: no replace refs, no grafts, nothing inherited from GIT_ variables.
const CLEAN = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)),
  ),
  GIT_GRAFT_FILE: devNull,
};
export const git = (root, args, options) =>
  spawnSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    env: CLEAN,
    ...options,
  });

/** The commit a base names, and the commits where this branch left it: exactly one is usable. */
export const branchPoints = (root, base) => {
  const isShallow = git(root, ['rev-parse', '--is-shallow-repository']);
  const shallow = isShallow.stdout?.trim() === 'true';
  const commit = git(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    `${base}^{commit}`,
  ]).stdout?.trim();
  return {
    repository: isShallow.status === 0,
    shallow,
    commit,
    points:
      shallow || !commit
        ? []
        : git(root, ['merge-base', '--all', commit, 'HEAD'])
            .stdout.split('\n')
            .filter(Boolean),
  };
};

const parse = (text) => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
};

const unreadable = (text) => {
  try {
    JSON.parse(text);
  } catch {
    return 'not JSON';
  }
  return parse(text) ? undefined : 'not an object';
};

const list = (value, fallback = []) =>
  Array.isArray(value) ? value.filter((v) => typeof v === 'string') : fallback;
const added = (before, after) => after.filter((v) => !before.includes(v));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const defaultAxes = () =>
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        'defaults',
        'hostile-axes.json',
      ),
      'utf8',
    ),
  );

const axesFrom = (text) => {
  const axes = text === undefined ? defaultAxes() : JSON.parse(text);
  return Array.isArray(axes)
    ? axes.filter((a) => typeof a?.id === 'string')
    : [];
};

// Case ids of a spec, or none when it is too broken to list.
const idsOf = (spec, axes) => {
  try {
    return generateIds(spec, axes);
  } catch {
    return [];
  }
};

// needs and proofs as flat entries, so a dropped requirement and a widened proof are each named.
const flatNeeds = (needs) =>
  Object.entries(needs ?? {}).flatMap(([key, value]) =>
    Array.isArray(value)
      ? value.map(
          (v) => `${key}:${typeof v === 'string' ? v : JSON.stringify(v)}`,
        )
      : value && typeof value === 'object'
        ? Object.entries(value).flatMap(([sub, names]) =>
            list(names).map((n) => `${key}.${sub}:${n}`),
          )
        : [],
  );
const flatProofs = (proofs) =>
  Object.entries(proofs ?? {}).flatMap(([name, p]) =>
    list(p?.layers).map((layer) => `${name}:${layer}`),
  );

function configWeakenings(before, after) {
  const lines = [];
  const say = (what) =>
    lines.push(problem('WEAKENED', `WEAKENED attest.json: ${what}`));
  for (const name of added(list(before.drafts), list(after.drafts)))
    say(`drafts adds ${name}`);
  for (const path of added(list(before.recorders), list(after.recorders)))
    say(`recorders adds ${path}`);
  for (const root of added(
    list(after.guardRoots, DEFAULT_GUARD),
    list(before.guardRoots, DEFAULT_GUARD),
  ))
    say(`guardRoots drops ${root}`);
  const ignoreBefore = list(before.tree?.ignore, DEFAULT_IGNORE);
  for (const entry of added(
    ignoreBefore,
    list(after.tree?.ignore, DEFAULT_IGNORE),
  ))
    say(`tree.ignore adds ${entry}`);
  const extBefore = before.tree?.extensions;
  const extAfter = after.tree?.extensions;
  if (extAfter !== undefined && extBefore === undefined)
    say('tree.extensions narrows the tree to some file kinds');
  else if (extAfter !== undefined)
    for (const ext of added(list(extAfter), list(extBefore)))
      say(`tree.extensions drops ${ext}`);
  const layersBefore = before.pathLayers ?? {};
  for (const [prefix, layers] of Object.entries(after.pathLayers ?? {}))
    for (const layer of added(list(layersBefore[prefix]), list(layers)))
      say(`pathLayers grants ${layer} to ${prefix}`);
  const proofsBefore = (before.fileProofs ?? []).map((p) => JSON.stringify(p));
  for (const proof of after.fileProofs ?? [])
    if (!proofsBefore.includes(JSON.stringify(proof)))
      say(`fileProofs adds a ${proof?.kind} proof for ${proof?.match}`);
  for (const pattern of added(
    list(before.collectLayers),
    list(after.collectLayers),
  ))
    say(`collectLayers adds ${pattern}`);
  // A need dropped asks for less; a layer added to a proof's any-of list accepts more.
  for (const entry of added(flatNeeds(after.needs), flatNeeds(before.needs)))
    say(`needs drops ${entry}`);
  for (const entry of added(
    flatProofs(before.proofs),
    flatProofs(after.proofs),
  ))
    say(`proofs ${entry.replace(':', ' accepts ')}`);
  for (const entry of added(
    list(after.requireSabotage),
    list(before.requireSabotage),
  ))
    say(`requireSabotage drops ${entry}`);
  for (const entry of added(
    list(after.requireJudge),
    list(before.requireJudge),
  ))
    say(`requireJudge drops ${entry}`);
  if (isRelease(before.pin?.tag))
    if (!isRelease(after.pin?.tag)) say('removed');
    else if (compareReleases(after.pin.tag, before.pin.tag) < 0)
      lines.push(
        problem(
          'WEAKENED',
          `WEAKENED attest.json pin: ${before.pin.tag} -> ${after.pin.tag}`,
        ),
      );
  if (before.signedReceipts === true && after.signedReceipts !== true)
    say('signedReceipts is turned off');
  if (
    (before.sabotage?.mapsDir ?? 'sabotage') !==
    (after.sabotage?.mapsDir ?? 'sabotage')
  )
    say('sabotage.mapsDir moved');
  for (const path of added(
    list(before.sabotage?.ignore),
    list(after.sabotage?.ignore),
  ))
    say(`sabotage.ignore adds ${path}`);
  const guardedBefore = list(before.protect?.paths, DEFAULT_PROTECT);
  for (const path of added(
    list(after.protect?.paths, DEFAULT_PROTECT),
    guardedBefore,
  ))
    say(`protect.paths drops ${path}`);
  const allowBefore = before.protect?.allow ?? {};
  for (const [agent, paths] of Object.entries(after.protect?.allow ?? {}))
    for (const path of added(list(allowBefore[agent]), list(paths)))
      say(`protect.allow lets ${agent} change ${path}`);
  return lines;
}

function specWeakenings(
  feature,
  before,
  after,
  axesBefore,
  axesAfter,
  marks,
  ref,
) {
  const lines = [];
  const say = (what, id = null) =>
    lines.push(
      problem(
        'WEAKENED',
        `WEAKENED ${feature}${id ? ` ${id}` : ''}: ${what}`,
        feature,
        id,
      ),
    );
  if (!after) {
    say('spec removed');
    return lines;
  }
  // A spec that is new since the base has nothing to weaken, but a waiver in it is still new.
  if (before) {
    if (STATUS[after.status] < STATUS[before.status])
      say(`status ${before.status} -> ${after.status}`);
    if (TIER[after.tier] < TIER[before.tier])
      say(`tier ${before.tier} -> ${after.tier}`);
    const now = new Set(idsOf(after, axesAfter));
    for (const id of idsOf(before, axesBefore)) {
      const old = before.cases?.[id];
      if (!now.has(id)) say('case removed', id);
      else if (
        before.testFiles &&
        !old?.tests?.length &&
        !old?.waiver &&
        !after.cases?.[id]?.waiver
      ) {
        const listed = after.cases?.[id];
        const had = marks(before, id, true);
        const has = listed?.tests?.length || marks(after, id, false);
        if (has < had) say(`tests with the id: ${has}, at ${ref}: ${had}`, id);
      }
    }
    const rulesNow = new Map((after.rules ?? []).map((r) => [r?.id, r]));
    for (const r of before.rules ?? [])
      if (rulesNow.has(r?.id) && rulesNow.get(r.id).ears !== r.ears)
        say('rule text changed', `R:${r.id}`);
  }
  for (const [id, entry] of Object.entries(after.cases ?? {})) {
    const was = before?.cases?.[id];
    if (entry?.waiver && !was?.waiver) say('newly waived', id);
    if (!was) continue;
    if (filled(was.sees) && entry?.sees !== was.sees)
      say('what the person sees changed', id);
    const tests = (c) => (Array.isArray(c?.tests) ? c.tests : []);
    const refsNow = tests(entry).map(refOf);
    for (const ref of tests(was).map(refOf))
      if (typeof ref === 'string' && !refsNow.includes(ref))
        say(`no longer proven by ${ref}`, id);
    for (const t of tests(entry)) {
      const old = tests(was).find((w) => refOf(w) === refOf(t));
      if (old)
        for (const c of added(list(old.needs), list(t?.needs)))
          say(`${refOf(t)} now needs ${c}`, id);
    }
  }
  return lines;
}

const CASE_FIELDS = [
  'file',
  'find',
  'replace',
  'near',
  'test',
  'testName',
  'cmd',
  'expect',
  'runAll',
  'case',
];

function mapWeakenings(feature, before, after) {
  const lines = [];
  const say = (what) =>
    lines.push(
      problem('WEAKENED', `WEAKENED sabotage ${feature}: ${what}`, feature),
    );
  if (!after) {
    say('map removed');
    return lines;
  }
  const casesNow = new Map((after.cases ?? []).map((c) => [c?.name, c]));
  for (const c of before.cases ?? []) {
    const now = casesNow.get(c?.name);
    if (!now) say(`case ${c?.name} removed`);
    else {
      if (now.equivalent && !c.equivalent)
        say(`case ${c.name} newly excused as equivalent`);
      const moved = CASE_FIELDS.filter((f) => !same(c[f], now[f]));
      if (moved.length) say(`case ${c.name} changed (${moved.join(', ')})`);
    }
  }
  const requirementsNow = new Map(
    (after.requirements ?? []).map((r) => [r?.id, r]),
  );
  for (const r of before.requirements ?? []) {
    const now = requirementsNow.get(r?.id);
    if (!now) {
      say(`requirement ${r?.id} removed`);
      continue;
    }
    if (TIER[now.tier] < TIER[r.tier])
      say(`requirement ${r.id} tier ${r.tier} -> ${now.tier}`);
    for (const [kind, proof] of Object.entries(now.tests ?? {}))
      if (proof && !Array.isArray(proof) && Array.isArray(r.tests?.[kind]))
        say(`requirement ${r.id} ${kind} proof is now pending`);
  }
  return lines;
}

// Accepted weakenings: spec/weakened.json lists exact WEAKENED lines with why a person accepted
// them. An accepted line passes as a note. An entry that is new since the base is itself a
// change a person must approve: it fails as NEW ACCEPTANCE unless the run is told it was
// approved (--accept-new, which CI passes only while a person's label is on the pull request).
export const ACCEPTED_PATH = 'spec/weakened.json';

function acceptedFrom(text) {
  if (text === undefined) return [];
  const parsed = parse(text);
  if (
    !parsed ||
    !Array.isArray(parsed.accepted) ||
    !parsed.accepted.every((a) => filled(a?.line) && filled(a?.why))
  )
    throw invalid(ACCEPTED_PATH, 'must be {"accepted": [{"line", "why"}]}');
  return parsed.accepted;
}

/** WEAKENED lines for everything the working tree loosened since base, or BASE FAILED. */
export function weakenings(root, base, { acceptNew = false } = {}) {
  const { commit, points } = branchPoints(root, base);
  if (!commit)
    return [
      problem(
        'BASE FAILED',
        `BASE FAILED ${base}: git does not know it; fetch it, never skip the check`,
      ),
    ];
  if (points.length !== 1)
    return [
      problem(
        'BASE FAILED',
        points.length
          ? `BASE FAILED ${base}: this branch left it at more than one commit; merge ${base} into the branch, never skip the check`
          : `BASE FAILED ${base}: git finds no commit where this branch left it; fetch the full history, never skip the check`,
      ),
    ];
  const [sha] = points;
  const show = (path, at = sha) => {
    const out = git(root, ['show', `${at}:${path}`]);
    return out.status === 0 ? out.stdout : undefined;
  };
  const listAt = (folder) => {
    const out = git(root, ['ls-tree', '--name-only', `${sha}:${folder}`]);
    return out.status === 0
      ? out.stdout.split('\n').filter((n) => n.endsWith('.json'))
      : [];
  };
  const readNow = (path) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), 'utf8')
      : undefined;
  const listNow = (folder) =>
    existsSync(join(root, folder))
      ? readdirSync(join(root, folder)).filter((n) => n.endsWith('.json'))
      : [];

  const baseConfig = show('attest.json') ?? '{}';
  const configAfter = parse(readNow('attest.json') ?? '{}') ?? {};
  let configBefore = parse(baseConfig) ?? {};
  const broken = unreadable(baseConfig);
  const lead = [];
  if (broken) {
    const history = git(root, [
      'log',
      '--first-parent',
      '--format=%H',
      sha,
    ]).stdout.split('\n');
    const last = history.find((c) => c && parse(show('attest.json', c)));
    configBefore = last ? parse(show('attest.json', last)) : configAfter;
    lead.push(
      last
        ? note(
            `base attest.json at ${base} is ${broken}; compared with attest.json at ${last.slice(0, 12)}, the last commit where it was readable`,
          )
        : problem(
            'BASE UNREADABLE',
            `BASE UNREADABLE attest.json at ${base}: ${broken}, and no earlier commit has a readable one. In a shallow clone, fetch the full history and run the gate again.`,
          ),
    );
  }
  const lines = configWeakenings(configBefore, configAfter);

  // An axes file broken at either side lists no axis cases there, never crashes the check.
  const axesAt = (text) => {
    try {
      return axesFrom(text);
    } catch {
      return [];
    }
  };
  const axesBefore = axesAt(show('spec/hostile-axes.json'));
  const axesAfter = axesAt(readNow('spec/hostile-axes.json'));

  // Specs are matched by feature, so renaming a spec file is not reported as removing it.
  const byFeature = (names, read) => {
    const specs = new Map();
    let broken = false;
    for (const name of names) {
      const text = read(`spec/features/${name}`);
      const spec = parse(text);
      if (spec) specs.set(spec.feature ?? name, spec);
      else broken = true;
    }
    return { specs, broken };
  };
  const marks = (spec, id, atBase) =>
    list(spec.testFiles).reduce((total, file) => {
      const text = atBase
        ? show(file)
        : isFile(join(root, file)) && readNow(file);
      return total + (text ? marksIn(id, file, text) : 0);
    }, 0);
  const was = byFeature(listAt('spec/features'), show);
  const now = byFeature(listNow('spec/features'), readNow);
  for (const feature of new Set([...was.specs.keys(), ...now.specs.keys()])) {
    const after = now.specs.get(feature);
    // A spec that is broken now is named INVALID by the gate; it is not read as removed.
    if (!after && now.broken) continue;
    lines.push(
      ...specWeakenings(
        feature,
        was.specs.get(feature),
        after,
        axesBefore,
        axesAfter,
        marks,
        base,
      ),
    );
  }

  const mapsBefore = configBefore.sabotage?.mapsDir ?? 'sabotage';
  const mapsAfter = configAfter.sabotage?.mapsDir ?? 'sabotage';
  const nowMaps = listNow(mapsAfter)
    .map((n) => parse(readNow(`${mapsAfter}/${n}`)))
    .filter(Boolean);
  for (const name of listAt(mapsBefore)) {
    const before = parse(show(`${mapsBefore}/${name}`));
    if (!before) continue;
    const feature = before.feature ?? '?';
    lines.push(
      ...mapWeakenings(
        feature,
        before,
        nowMaps.find((m) => m.feature === feature),
      ),
    );
  }

  lines.push(...evalWeakenings(root, git, sha, configBefore, configAfter));

  const accepted = acceptedFrom(readNow(ACCEPTED_PATH));
  const acceptedBefore = new Set(
    (() => {
      try {
        return acceptedFrom(show(ACCEPTED_PATH)).map((a) => a.line);
      } catch {
        return [];
      }
    })(),
  );
  const why = new Map(accepted.map((a) => [a.line, a.why]));
  const out = lead;
  for (const entry of lines)
    out.push(
      why.has(entry.line)
        ? note(`accepted: ${entry.line} (${why.get(entry.line)})`)
        : entry,
    );
  for (const a of accepted)
    if (!acceptedBefore.has(a.line) && !acceptNew)
      out.push(
        problem(
          'NEW ACCEPTANCE',
          `NEW ACCEPTANCE ${a.line}: ${a.why}; a person approves this by adding the attest-weakening-approved label`,
        ),
      );
  // Anyone can write an approval file, so a new or changed one passes only under the same label.
  if (!acceptNew)
    for (const name of listNow('spec/approvals').sort()) {
      const path = `spec/approvals/${name}`;
      const was = show(path);
      const now = readNow(path);
      if (was === now) continue;
      try {
        if (
          was !== undefined &&
          isDeepStrictEqual(JSON.parse(was), JSON.parse(now))
        )
          continue;
      } catch {
        // Text that differs on a side that is not JSON is a change.
      }
      const file = name.slice(0, -'.json'.length);
      out.push(
        problem(
          'NEW APPROVAL',
          `NEW APPROVAL ${file}: ${path} ${was === undefined ? 'added' : 'changed'}; a person approves this by adding the attest-weakening-approved label`,
          file,
        ),
      );
    }
  return out;
}
