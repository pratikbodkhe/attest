import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { approvalProblems } from './approval.mjs';
import { weakenings } from './base.mjs';
import { evalGateLines } from './eval.mjs';
import { linkTests, unlinked } from './ids.mjs';
import { intentProblems } from './intent.mjs';
import { judgeProblems } from './judge.mjs';
import { loadAxes } from './config.mjs';
import receipts from './receipts.cjs';
import {
  forgeries,
  isFailing,
  isClassRef,
  isJestRef,
  isJunitRef,
  isSwiftRef,
  layerNeeds,
  layersOf,
  loadJobs,
  lookup,
  refProblem,
  waiverError,
} from './proof.mjs';
import { inputsOf, mapCases } from './sabotage.mjs';
import { generateIds, loadSpec } from './spec.mjs';
import { cannotRead, filled, invalidProblem, note, problem } from './util.mjs';

const WASTE_SHARE = 0.4;

const hasProof = (entry) => entry?.waiver || entry?.tests?.length;

// requireSabotage: a rule is proven to notice broken code only by a sabotage case that was caught
// at the current tree and names one of the rule's tests.
const sabotageWanted = (ctx, spec) =>
  ctx.config.requireSabotage.has(spec.tier) ||
  ctx.config.requireSabotage.has(spec.feature);

// The names a sabotage case may use for a pytest or JUnit test: with its classes from the outermost in, a
// parameter set by its id in brackets or every set of its function without.
const classNames = (t) => [
  [...t.suites, t.name].join(' > '),
  [...t.suites, t.name.replace(/\[[\s\S]*$/, '')].join(' > '),
];

// A JUnit test has no runner of its own in sabotage, so its proof is a command case, such as a Gradle run.
const caughtNamed = (ctx, file, accepted, byCommand = false, row) =>
  ctx.sabotage.some(
    (r) =>
      r.verdict === 'caught' &&
      !!r.cmd === byCommand &&
      r.test === file &&
      accepted.includes(r.testName) &&
      (!row || !r.picked || r.picked === row) &&
      ctx.sabotageInputs.get(r) === r.inputs,
  );

// Outside JUnit, a command case may name a test, but only a jest case shows that test failing on broken code.
const caughtFor = (ctx, refs) =>
  refs.some((ref) => {
    const [file, ...names] = ref.split(' > ');
    // A Swift, pytest or JUnit ref is matched however it spells the test: by its file, classes and name.
    const { test, tests } =
      isSwiftRef(ref) || isClassRef(ref) ? lookup(ctx, ref) : {};
    const accepted = isClassRef(ref)
      ? (tests ?? []).flatMap(classNames)
      : test
        ? [[...test.suites, test.name].join(' > ')]
        : [names.at(-1), names.join(' '), names.join(' > ')];
    // A ref with its describe titles or row counts only a break that picked that very test.
    const row = !test && !tests && names.length > 1 && names.join(' > ');
    return caughtNamed(ctx, file, accepted, isJunitRef(ref), row);
  });

// A passing Swift test is proven by a caught case; a passing pytest or JUnit test by a check it counted or a
// caught case that names it or its function. A ref naming a function is proven only when every parameter set is.
const unproven = (ctx, ref) => {
  if (isSwiftRef(ref)) return !caughtFor(ctx, [ref]);
  if (!isClassRef(ref)) return false;
  const [file] = ref.split(' > ');
  return lookup(ctx, ref).tests.some(
    (t) =>
      !(t.assertions > 0) &&
      !caughtNamed(ctx, file, classNames(t), isJunitRef(ref)),
  );
};

// Proof counts only from this attest version and this pin; proof with no stamp is NOT RUN too.
const fromThisAttest = (ctx, stamp) => {
  ctx.stamp ??= receipts.stampOf(ctx.root);
  return stamp === ctx.stamp;
};

function loadSabotage(ctx) {
  let results;
  try {
    results = JSON.parse(
      readFileSync(join(ctx.root, '.receipts', 'sabotage.json'), 'utf8'),
    );
  } catch {
    return [];
  }
  if (!Array.isArray(results?.cases)) return [];
  if (ctx.key && !receipts.signed(ctx.key, results, 'cases')) return [];
  return results.cases.filter((r) => fromThisAttest(ctx, r?.attest));
}

// notRun: NOT RUN lines that start the lines; ids with no listed proof stay silent then.
function gateSpec(ctx, spec, ids, merge, notRun = []) {
  const { feature } = spec;
  const cases = spec.cases ?? {};
  const waived = ids.filter((id) => cases[id]?.waiver).length;
  if (spec.status === 'grilling') {
    const open = ids.filter((id) => !hasProof(cases[id])).length;
    return {
      entries: [
        note(
          `${feature}: grilling, ${ids.length} cases, ${open} without a test`,
        ),
      ],
      proven: 0,
      waived,
    };
  }
  const lines = [...notRun];
  const excused = [];
  const proven = new Set();
  let provenCases = 0;
  for (const id of ids) {
    const entry = cases[id];
    const start = lines.length;
    if (!hasProof(entry)) {
      if (!notRun.length)
        lines.push(
          problem(
            'UNCOVERED',
            spec.testFiles
              ? `UNCOVERED ${feature} ${id}: no test in testFiles carries the id`
              : `UNCOVERED ${feature} ${id}`,
            feature,
            id,
          ),
        );
    } else if (entry.waiver) {
      const reason = waiverError(ctx, entry.waiver);
      if (reason)
        lines.push(
          problem(
            'BAD WAIVER',
            `BAD WAIVER ${feature} ${id}: ${reason}`,
            feature,
            id,
          ),
        );
    } else {
      const before = lines.length;
      const skipped = new Set();
      for (const ref of entry.tests) {
        const found = refProblem(ctx, spec, id, ref);
        if (found?.[0] === 'EXCUSED') {
          excused.push({ ...note(found[1]), excused: id });
          skipped.add(ref);
        } else if (found)
          lines.push(problem(found[0], found[1], feature, id, ref));
        else if (unproven(ctx, ref)) {
          // Swift Testing and JUnit report no passing checks, so only a caught sabotage case proves a passing test.
          const line = `UNVERIFIED ${feature} ${id} ${ref}: passed, but nothing shows it fails when the code is broken. Add a sabotage case.`;
          lines.push(
            merge
              ? problem('UNVERIFIED', line, feature, id, ref)
              : { ...note(line), feature, id, ref },
          );
        }
      }
      if (!filled(entry.sees))
        lines.push(problem('NO SEES', `NO SEES ${feature} ${id}`, feature, id));
      if (lines.length === before) {
        const live = entry.tests.filter((ref) => !skipped.has(ref));
        const layers = new Set(
          live.flatMap((ref) => layersOf(ctx, ref, entry.needs?.[ref])),
        );
        layers.forEach((l) => proven.add(l));
        if (spec.tier !== 'T1' && !skipped.size)
          for (const { layers: any, text } of layerNeeds(ctx, spec, id))
            if (!any.some((l) => layers.has(l)))
              lines.push(
                problem(
                  'WRONG LAYER',
                  `WRONG LAYER ${feature} ${id}: needs ${text}`,
                  feature,
                  id,
                ),
              );
        const red =
          (spec.status === 'done' || merge) &&
          live.find((ref) => isFailing(ctx, ref, entry.needs?.[ref]));
        if (red)
          lines.push(
            problem(
              'STILL RED',
              `STILL RED ${feature} ${id} ${red}`,
              feature,
              id,
              red,
            ),
          );
        if (
          id.startsWith('R:') &&
          merge &&
          sabotageWanted(ctx, spec) &&
          !caughtFor(ctx, entry.tests)
        )
          lines.push(
            problem(
              'NOT SABOTAGED',
              `NOT SABOTAGED ${feature} ${id}: no sabotage case caught on the current code and test names one of its tests; run attest sabotage`,
              feature,
              id,
            ),
          );
      }
      if (lines.length === start) provenCases++;
    }
  }
  if (spec.tier === 'T4')
    for (const top of ctx.config.needs.top ?? []) {
      const { layer, code, text } =
        typeof top === 'string'
          ? {
              layer: top,
              code: `NO ${top.toUpperCase()}`,
              text: `a ${top} test`,
            }
          : top;
      if (!proven.has(layer)) {
        lines.push(
          problem(
            code,
            `${code} ${feature}: a T4 feature needs ${text}`,
            feature,
          ),
        );
      }
    }
  for (const id of Object.keys(cases))
    if (!ids.includes(id))
      lines.push(
        problem(
          'STALE',
          `STALE ${feature} ${id} is not a case of this spec`,
          feature,
          id,
        ),
      );
  if (lines.length)
    return { entries: [...lines, ...excused], proven: provenCases, waived };
  if (waived / ids.length > WASTE_SHARE)
    return {
      entries: [
        problem(
          'TOO MANY WAIVERS',
          `TOO MANY WAIVERS ${feature}: ${waived} of ${ids.length} cases waived (over ${Math.round(WASTE_SHARE * 100)}%)`,
          feature,
        ),
        ...excused,
      ],
      proven: provenCases,
      waived,
    };
  return {
    entries:
      merge && spec.status === 'building'
        ? []
        : [
            ...excused,
            note(
              `${feature}: ${ids.length - waived} cases covered, ${waived} waived`,
            ),
          ],
    proven: provenCases,
    waived,
  };
}

export function gate(ctx, merge, base, { acceptNew = false } = {}) {
  const { root } = ctx;
  const dir = join(root, 'spec', 'features');
  const names = statSync(dir, { throwIfNoEntry: false })
    ? readdirSync(dir)
        .filter((n) => n.endsWith('.json'))
        .sort()
    : [];
  const entries = [];
  const specs = [];
  const judgedIds = new Map();
  let approved = 0;
  const approval = (spec) => {
    const found = approvalProblems(root, spec);
    if (!found.length) approved++;
    return found;
  };
  if (!names.length)
    entries.push(
      merge
        ? problem(
            'NO SPECS',
            'NO SPECS: a merge needs at least one spec in spec/features',
          )
        : note('no specs in spec/features'),
    );
  let noReceipts = false;
  ctx.receipts = receipts.loadReceipts(root);
  // With a receipt key, only receipts signed with it count; a merge that asks for signed
  // receipts fails outright without the key, so a CI that lost its secret cannot pass quietly.
  const key = receipts.signingKey();
  ctx.key = key;
  ctx.merge = merge;
  if (merge && ctx.config.signedReceipts && !key)
    return {
      entries: [
        problem(
          'NO RECEIPT KEY',
          'NO RECEIPT KEY: attest.json asks for signed receipts; set ATTEST_RECEIPT_KEY',
        ),
      ],
      specs,
    };
  if (key && ctx.receipts && !receipts.signed(key, ctx.receipts, 'files'))
    return {
      entries: [
        problem(
          'UNSIGNED RECEIPTS',
          'UNSIGNED RECEIPTS .receipts/receipts.json: not signed with the receipt key, so a test run did not write it',
        ),
      ],
      specs,
    };
  if (ctx.receipts) {
    ctx.tree = receipts.treeOf(root, ctx.config.tree);
    for (const [name, entry] of Object.entries(ctx.receipts.files))
      if (!fromThisAttest(ctx, entry?.attest)) delete ctx.receipts.files[name];
  }
  const jobs = merge ? loadJobs(ctx) : { jobs: [], problems: [] };
  ctx.jobs = jobs.jobs;
  // A case named by an id proves only the tests that failed with it.
  ctx.sabotage = loadSabotage(ctx).flatMap((r) =>
    r.case ? (r.failed ?? []).map((testName) => ({ ...r, testName })) : r,
  );
  // A verdict counts while the case, its code and its test are as they were when it ran.
  const mapped = new Map(
    ctx.sabotage.length
      ? mapCases(root, ctx.config).map((c) => [
          JSON.stringify([c.feature, c.name]),
          c,
        ])
      : [],
  );
  ctx.sabotageInputs = new Map(
    ctx.sabotage.map((r) => {
      const c = mapped.get(JSON.stringify([r.feature, r.name]));
      return [r, c && inputsOf(root, c, r.support).inputs];
    }),
  );
  for (const name of names) {
    try {
      const rel = `spec/features/${name}`;
      const spec = loadSpec(root, rel);
      const early = spec.testFiles && generateIds(spec, loadAxes(ctx));
      const refs = Object.values(spec.cases ?? {}).flatMap((c) => [
        ...(c?.tests ?? []),
        c?.waiver?.test ?? '',
      ]);
      const needsLink = unlinked(spec, early ?? []).length > 0;
      if (
        spec.status !== 'grilling' &&
        !ctx.receipts &&
        (needsLink ||
          refs.some(
            (ref) => isJestRef(ref) && !isSwiftRef(ref) && !isClassRef(ref),
          ))
      ) {
        if (!noReceipts)
          entries.push(
            problem('NO RECEIPTS', 'NO RECEIPTS: run npm test first'),
          );
        noReceipts = true;
        // Whether the spec traces to its request and was approved needs no test run.
        if (spec.intent)
          entries.push(...intentProblems(root, spec), ...approval(spec));
        continue;
      }
      const ids = early ?? generateIds(spec, loadAxes(ctx));
      const linked =
        spec.status === 'grilling'
          ? { spec, lines: [] }
          : linkTests(ctx, spec, ids, rel);
      const judged = gateSpec(ctx, linked.spec, ids, merge, linked.lines);
      const excused = judged.entries.map((e) => e.excused);
      if (spec.status !== 'grilling')
        judgedIds.set(
          spec.feature,
          new Set(ids.filter((id) => !excused.includes(id))),
        );
      // A spec with intent is built only after a person approved it, and keeps tracing to it.
      if (spec.intent && spec.status !== 'grilling')
        entries.push(...intentProblems(root, spec), ...approval(spec));
      entries.push(...judged.entries);
      if (merge && spec.status !== 'grilling')
        entries.push(...judgeProblems(ctx, linked.spec));
      specs.push({
        feature: spec.feature,
        status: spec.status,
        cases: ids.length,
        proven: judged.proven,
        waived: judged.waived,
      });
      // A spec still being grilled has no proof. A merge lets one through only when
      // attest.json names it as a draft, so leaving a spec unfinished is a visible change.
      if (
        merge &&
        spec.status === 'grilling' &&
        !ctx.config.drafts.has(spec.feature)
      )
        entries.push(
          problem(
            'DRAFT',
            `DRAFT ${spec.feature}: a merge needs every spec done, or still grilling and listed in drafts in attest.json`,
            spec.feature,
          ),
        );
      if (merge && spec.status === 'building')
        entries.push(
          problem(
            'NOT DONE',
            `NOT DONE ${spec.feature}: a merge needs every spec done or still grilling`,
            spec.feature,
          ),
        );
    } catch (caught) {
      const error = cannotRead(root, caught) ?? caught;
      if (
        error.message === 'cannot be read' &&
        error.invalidPath !== `spec/features/${name}`
      )
        throw error;
      entries.push(invalidProblem(error, `spec/features/${name}`));
    }
  }
  // A name that matches no tier and no spec would quietly require nothing.
  const known = new Set([
    'T1',
    'T2',
    'T3',
    'T4',
    ...specs.map((s) => s.feature),
  ]);
  for (const key of ['requireSabotage', 'requireJudge'])
    for (const name of ctx.config[key])
      if (!known.has(name))
        entries.push(
          problem(
            'UNKNOWN NAME',
            `UNKNOWN NAME ${key} ${name}: no tier T1 to T4 and no spec has this feature, so it requires nothing`,
          ),
        );
  entries.push(...jobs.problems);
  entries.push(...evalGateLines(root, ctx.config, merge));
  for (const rel of forgeries(ctx))
    entries.push(problem('FORGED RECEIPT', `FORGED RECEIPT ${rel}`));
  if (base) entries.push(...weakenings(root, base, { acceptNew }));
  return { entries, specs, approved, judgedIds };
}
