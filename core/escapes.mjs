import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { branchPoints, git } from './base.mjs';
import { readSpec } from './spec.mjs';
import { filled } from './util.mjs';

// An escape is a case someone had to add to a spec that was already done: attest called the
// feature proven, and something was still missing. Git is the only witness, so nobody has to
// remember to report one.
const FOLDER = 'spec/features';
const isSpec = (path) => path.endsWith('.json') && !path.includes('/');

// The cases a spec asks for itself. The generated ids are left out: a new hostile question, or one
// more state in the combinations, renames many of them and adds nothing to this feature.
const casesOf = (spec) => {
  const sees = (id) => spec.cases?.[id]?.sees;
  const plain = (id, ears) => ({ id, kind: id[0], sees: sees(id), ears });
  return [
    ...(spec.rules ?? []).map((r) => plain(`R:${r.id}`, r.ears)),
    ...(spec.facts ?? []).flatMap((f) =>
      f.surfaces.flatMap((surface) =>
        f.states.map((state) => plain(`F:${f.id}@${surface}:${state}`)),
      ),
    ),
    ...(spec.dependencies ?? []).flatMap((d) =>
      d.states.map((state) => ({
        ...plain(`D:${d.id}=${state}`),
        dependency: d.id,
        states: [...d.states].sort().join(),
      })),
    ),
    ...(spec.writes ?? []).flatMap((w) =>
      w.failures.map((failure) => plain(`W:${w.id}:${failure}`)),
    ),
  ];
};

// Closest first, so a loose match never takes a removed case that fits another one better.
const addedCases = (old, now) => {
  const lacks = (cases, key) => (c) => !cases.some((o) => o[key] === c[key]);
  const same = (key) => (from, to) => filled(to[key]) && from[key] === to[key];
  const alike = [
    same('dependency'),
    (from, to) =>
      same('states')(from, to) &&
      lacks(now, 'dependency')(from) &&
      lacks(old, 'dependency')(to),
    ...[['sees', 'ears'], ['sees'], ['ears']].map(
      (keys) => (from, to) =>
        to.kind !== 'D' &&
        from.kind === to.kind &&
        keys.every((key) => same(key)(from, to)),
    ),
  ];
  const removed = old.filter(lacks(now, 'id'));
  let added = now.filter(lacks(old, 'id'));
  for (const isRenamed of alike)
    added = added.filter((to) => {
      const at = removed.findIndex((from) => isRenamed(from, to));
      if (at !== -1) removed.splice(at, 1);
      return at === -1;
    });
  return added.map((c) => c.id);
};

const specIn = (text, name) => {
  try {
    return readSpec(JSON.parse(text), name);
  } catch {
    return undefined;
  }
};

/** Follows every feature, by its name, through versions of the spec files given oldest first. */
function follow(versions) {
  const files = new Map();
  const features = new Map();
  const unreadable = new Map();
  let escapes = [];
  for (const { commit, date, changes } of versions) {
    const before = new Map(files);
    for (const { name, text } of changes) {
      const spec = text === undefined ? undefined : specIn(text, name);
      if (spec) files.set(name, spec);
      else if (text === undefined) files.delete(name);
      else unreadable.set(name, (unreadable.get(name) ?? 0) + 1);
    }
    const holding = (held, feature) =>
      [...held.values()].filter((spec) => spec.feature === feature);
    const stays = (feature) =>
      [...before].some(
        ([file, spec]) => spec.feature === feature && files.has(file),
      ) ||
      [...files].some(
        ([file, spec]) => spec.feature === feature && !before.has(file),
      );
    const left = new Set();
    const moves = changes.map(({ name }) => ({
      was: before.get(name)?.feature,
      now: files.get(name)?.feature,
    }));
    for (const feature of new Set(moves.flatMap((m) => [m.was, m.now]))) {
      const specs = holding(files, feature);
      if (!specs.length) continue;
      const renamed = moves
        .filter(
          ({ was, now }) =>
            was && now === feature && !holding(files, was).length,
        )
        .map(({ was }) => was);
      const past = [...new Set([feature, ...renamed])].filter((name) =>
        features.has(name),
      );
      const wasDone = past.some((name) => features.get(name).done);
      // A spec deleted earlier, or a draft that joins a done one, must not hide a new case.
      const kept = past.filter(
        (name) => !renamed.length || holding(before, name).length,
      );
      const joinsDone = kept.some(
        (name) => features.get(name).done && stays(name),
      );
      const old = kept
        .map((name) => features.get(name))
        .filter(({ done }) => done || !joinsDone)
        .flatMap((history) => history.cases);
      const cases = [
        ...new Map(specs.flatMap(casesOf).map((c) => [c.id, c])).values(),
      ];
      const added = wasDone ? addedCases(old, cases) : [];
      escapes = escapes.map((e) =>
        renamed.includes(e.feature) ? { ...e, feature } : e,
      );
      if (added.length)
        escapes.unshift({ feature, commit, date, cases: added });
      for (const name of renamed) left.add(name);
      features.set(feature, {
        done: wasDone || specs.some((spec) => spec.status === 'done'),
        cases,
      });
    }
    for (const name of left) features.delete(name);
  }
  return { features, unreadable, escapes };
}

const UNREAD = 'git could not read the history';
const must = (out) => {
  if (out.status !== 0) throw new Error(UNREAD);
  return out.stdout;
};

// These commands of git ignore the person's log and diff settings, which could hide a merge.
const FROM_PARENT = [
  'diff-tree',
  '--stdin',
  '--root',
  '-r',
  '-z',
  '--no-abbrev',
  '--no-renames',
  '--relative',
  '--',
  FOLDER,
];

const day = (seconds) => {
  const date = new Date(seconds * 1000);
  return (Number.isNaN(+date) ? new Date(0) : date).toISOString().slice(0, 10);
};

/** Every version of the specs on the first-parent line of a commit, oldest first. */
function history(root, commit) {
  const line = must(
    git(root, [
      'rev-list',
      '--first-parent',
      '--reverse',
      '--timestamp',
      '--parents',
      commit,
    ]),
  )
    .trim()
    .split('\n')
    .map((words) => words.split(' '));
  const dates = new Map(line.map(([seconds, id]) => [id, day(seconds)]));
  const words = must(
    git(root, FROM_PARENT, {
      input: line
        .map(([, ...ids]) => `${ids.slice(0, 2).join(' ')}\n`)
        .join(''),
    }),
  ).split('\0');
  const versions = [];
  for (let i = 0; i < words.length; i++) {
    if (dates.has(words[i]))
      versions.push({
        commit: words[i],
        date: dates.get(words[i]),
        changes: [],
      });
    else if (words[i].startsWith(':')) {
      const blob = words[i].split(' ')[3];
      const name = words[++i].slice(FOLDER.length + 1);
      if (isSpec(name))
        versions.at(-1).changes.push({ name, blob: /[^0]/.test(blob) && blob });
    }
  }
  const texts = blobs(
    root,
    versions.flatMap((v) => v.changes.map((c) => c.blob)).filter(Boolean),
  );
  for (const { changes } of versions)
    for (const change of changes) change.text = texts.get(change.blob);
  return versions;
}

const blobs = (root, ids) => {
  const out = must(
    git(root, ['cat-file', '--batch'], {
      input: Buffer.from(`${ids.join('\n')}\n`),
      encoding: 'buffer',
    }),
  );
  const texts = new Map();
  let at = 0;
  for (const id of ids) {
    const line = out.indexOf('\n', at);
    const size = Number(out.toString('utf8', at, line).split(' ')[2]);
    if (!Number.isInteger(size)) throw new Error(UNREAD);
    texts.set(id, out.toString('utf8', line + 1, line + 1 + size));
    at = line + size + 2;
  }
  return texts;
};

const textAt = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

const namesIn = (folder) => {
  try {
    return readdirSync(folder).filter(isSpec);
  } catch {
    return [];
  }
};

const workingTree = (root, versions) => {
  const folder = join(root, FOLDER);
  const names = namesIn(folder);
  const known = versions.flatMap((v) => v.changes.map((c) => c.name));
  return [...new Set([...known, ...names])].map((name) => ({
    name,
    text: names.includes(name) ? textAt(join(folder, name)) : undefined,
  }));
};

const byFeature = (escapes) =>
  [...new Set(escapes.map((e) => e.feature))].sort().map((name) => ({
    feature: name,
    escapes: escapes
      .filter((e) => e.feature === name)
      .map(({ commit, date, cases }) => ({ commit, date, cases })),
  }));

/** The escapes of every feature on the base branch from the day `since`, and those this change closes. */
export function countEscapes(root, base, since = '') {
  const not = (reason) => ({ counted: false, base, reason });
  const { repository, shallow, commit, points } = branchPoints(root, base);
  if (!repository) return not('this is not a git repository');
  if (shallow)
    return not(
      'this clone has no full history; fetch it with git fetch --unshallow',
    );
  if (!commit) return not(`git does not know ${base}`);
  if (points.length !== 1)
    return not(
      points.length
        ? `this branch left ${base} at more than one commit; merge ${base} into it`
        : `git finds no commit where this branch left ${base}`,
    );
  try {
    const merged = follow(history(root, commit));
    if (!merged.features.size && !merged.unreadable.size)
      return not(`${base} has no spec files in ${FOLDER}`);
    merged.escapes = merged.escapes.filter((e) => e.date >= since);
    const versions = history(root, points[0]);
    const here = follow([
      ...versions,
      { changes: workingTree(root, versions) },
    ]);
    return {
      counted: true,
      base,
      done: [...merged.features.values()].filter((f) => f.done).length,
      features: byFeature(merged.escapes),
      closes: byFeature(here.escapes.filter((e) => !e.commit)).map(
        ({ feature, escapes: [{ cases }] }) => ({ feature, cases }),
      ),
      unreadable: [...merged.unreadable]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([spec, versions]) => ({ spec, versions })),
    };
  } catch (error) {
    if (error.message !== UNREAD) throw error;
    return not(UNREAD);
  }
}

export const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const escapeLines = (found, since) =>
  !found.counted
    ? [`Escapes not counted: ${found.reason}`]
    : [
        ...found.closes.map(
          ({ feature, cases }) =>
            `This change closes an escape in ${feature}: ${cases.join(' ')}`,
        ),
        ...found.features.flatMap(({ feature, escapes }) => [
          `${feature}: ${count(escapes.length, 'escape', 'escapes')} since ${since ?? 'it was done'}`,
          ...escapes.map(
            ({ commit, date, cases }) =>
              `  ${commit.slice(0, 7)} ${date} ${cases.join(' ')}`,
          ),
        ]),
        ...found.unreadable.map(
          ({ spec, versions }) =>
            `${count(versions, 'version', 'versions')} of ${spec} could not be read`,
        ),
        `${found.features.length} of ${found.done} done features had escapes${since ? ` since ${since}` : ''}`,
      ];
