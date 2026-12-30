import { createHash } from 'crypto';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { approvalProblems, caseBlockers } from './approval.mjs';
import { loadAxes } from './config.mjs';
import { gate } from './gate.mjs';
import { intentProblems } from './intent.mjs';
import { judged as isJudged, judgeTasks } from './judge.mjs';
import { isFailing, waiverGap } from './proof.mjs';
import { linkedSpec } from './ids.mjs';
import { generateIds, loadSpec } from './spec.mjs';

// attest next: the one thing to do next for each feature, worded as an instruction, and who does
// it. An agent works the agent steps; a fresh-agent step (writing or judging tests) goes to an
// agent that has not seen the code; a person step (approving a spec) means stop and ask. Code
// picks the step from the same checks the gate runs, so following next is following the gate.

// The id stays the same while the step does, so an agent can tell it made no progress.
const step = (feature, who, line, more = 0) => ({
  id: createHash('sha1')
    .update(JSON.stringify([feature, who, line]))
    .digest('hex')
    .slice(0, 8),
  feature,
  who,
  line,
  more,
});

// A gate problem turned into what to do about it.
function instruction(problem, sees) {
  const ref = problem.ref;
  const shows = sees(problem.id);
  switch (problem.code) {
    case 'UNCOVERED':
      return `write a test for ${problem.id} that checks what the person sees: ${shows}`;
    case 'NOT RUN':
    case 'NO RECEIPTS':
      return 'run the whole test suite, then ask again';
    case 'FAILED TEST':
      return `make ${ref} pass (${problem.id}: ${shows})`;
    case 'NO ASSERTION':
      return `make ${ref} assert what the person sees: ${shows}`;
    case 'SKIPPED TEST':
      return `un-skip ${ref}, or name a test that runs`;
    case 'MISSING TEST':
    case 'AMBIGUOUS TEST':
      return `${ref} is not one test jest ran: fix its name in the spec, or write it`;
    case 'STILL RED':
      return `implement ${problem.id} until ${ref} passes, then remove .failing`;
    case 'NO SEES':
      return `say what the person sees in ${problem.id}`;
    default:
      return problem.line;
  }
}

function intentStep(root, spec) {
  const [first, ...rest] = intentProblems(root, spec);
  if (!first) return undefined;
  const text = {
    'MISSING SOURCE': `save what the person asked for as ${first.line.match(/: (\S+) is not/)?.[1]}`,
    'QUOTE NOT FOUND': `quote ${first.id} exactly as the source says it`,
    UNQUOTED: first.line.replace(
      /^.*?: (".*") \((.*)\) is not quoted; .*$/,
      'quote $1 from $2 and answer it, or give it an "out" reason',
    ),
    UNADDRESSED: `answer ${first.id} with a rule, fact or write, or mark it out of scope with the reason`,
    UNSOURCED: `cite the quote ${first.id} comes from, or ask the person and save their answer under intent/${spec.feature}/`,
  }[first.code];
  return step(spec.feature, 'agent', text ?? first.line, rest.length);
}

function caseStep(spec, ids) {
  const [first, ...rest] = caseBlockers(spec, ids);
  if (!first) return undefined;
  return step(
    spec.feature,
    'agent',
    first.code === 'NO SEES'
      ? `say what the person sees in ${first.id}`
      : `fix the waiver of ${first.id}: ${waiverGap(spec.cases[first.id].waiver)}`,
    rest.filter(({ code }) => code === first.code).length,
  );
}

/** One step per feature, in feature order, plus a step for intent that has no spec yet. */
export function nextSteps(ctx) {
  const { root } = ctx;
  const steps = [];
  const specDir = join(root, 'spec', 'features');
  const names = statSync(specDir, { throwIfNoEntry: false })
    ? readdirSync(specDir)
        .filter((n) => n.endsWith('.json'))
        .sort()
    : [];
  const specs = [];
  for (const name of names) {
    try {
      specs.push({
        rel: `spec/features/${name}`,
        spec: loadSpec(root, `spec/features/${name}`),
      });
    } catch (error) {
      steps.push(
        step(
          name.replace(/\.json$/, ''),
          'agent',
          `fix spec/features/${name}: ${error.message}`,
        ),
      );
    }
  }
  const intentDir = join(root, 'intent');
  const features = new Set(specs.map(({ spec }) => spec.feature));
  const isFolder = (path) =>
    statSync(path, { throwIfNoEntry: false })?.isDirectory();
  if (isFolder(intentDir))
    for (const name of readdirSync(intentDir).sort())
      if (isFolder(join(intentDir, name)) && !features.has(name))
        steps.push(
          step(
            name,
            'agent',
            `write spec/features/${name}.json from intent/${name}/ with the spec-grill skill, quoting it in an intent block`,
          ),
        );
  if (!names.length && !steps.length)
    steps.push(
      step(
        null,
        'person',
        'no spec yet: ask the person what to build, save their words in intent/<feature>/request.md, then run attest next again',
      ),
    );

  const judged = gate(ctx, false).entries.filter((e) => e.code);
  const unsabotaged = ctx.config.requireSabotage.size
    ? gate(ctx, true).entries.filter((e) => e.code === 'NOT SABOTAGED')
    : [];
  // A spec that cannot be read already has its own step.
  const global = judged.find(
    (e) =>
      !e.feature &&
      e.code !== 'FORGED RECEIPT' &&
      !e.line.endsWith(': cannot be read'),
  );
  const axes = loadAxes(ctx);
  for (const { rel, spec } of specs) {
    const { feature } = spec;
    const ids = generateIds(spec, axes);
    const sees = (id) => spec.cases?.[id]?.sees ?? 'what the spec says';
    // A draft attest.json lists may stay unfinished; nothing is asked of it.
    if (spec.status === 'grilling' && ctx.config.drafts.has(feature)) continue;
    const grilling = spec.status === 'grilling';
    if (grilling && !spec.intent) {
      steps.push(
        step(
          feature,
          'agent',
          `save what the person asked for under intent/${feature}/ and quote it in an intent block`,
        ),
      );
      continue;
    }
    if (spec.intent) {
      let blocked =
        intentStep(root, spec) ?? (grilling ? caseStep(spec, ids) : undefined);
      const pending = blocked ? [] : approvalProblems(root, spec);
      if (pending.length) blocked = caseStep(spec, ids);
      if (blocked) {
        steps.push(blocked);
        continue;
      }
      if (pending.length) {
        const changed = pending.filter(
          (p) => p.code === 'CHANGED SINCE APPROVAL',
        );
        steps.push(
          step(
            feature,
            'person',
            changed.length
              ? `the spec changed since it was approved (${changed.map((p) => p.line.split(': ')[1].split(';')[0]).join(', ')}); show it with attest approve ${rel} and ask the person to approve again`
              : `show the person the spec with attest approve ${rel} and ask them to approve it`,
          ),
        );
        continue;
      }
      if (grilling) {
        steps.push(
          step(
            feature,
            'fresh-agent',
            'the person approved it: set status to building and write a failing test for each case (test-architect agent)',
          ),
        );
        continue;
      }
    }
    const own = judged.filter((e) => e.feature === feature);
    const first = global ?? own[0];
    if (first) {
      steps.push(
        step(
          feature,
          ['UNCOVERED', 'NO ASSERTION'].includes(first.code)
            ? 'fresh-agent'
            : 'agent',
          instruction(first, sees),
          Math.max(own.length - 1, 0),
        ),
      );
      continue;
    }
    const { spec: linked } = linkedSpec(ctx, spec, rel);
    // Tests written first are still marked failing: the feature is what is missing.
    const red = Object.entries(linked.cases ?? {}).flatMap(([id, entry]) =>
      (entry?.tests ?? [])
        .filter((ref) => isFailing(ctx, ref))
        .map((ref) => ({ id, ref })),
    );
    if (red.length) {
      steps.push(
        step(
          feature,
          'agent',
          `implement ${red[0].id} until ${red[0].ref} passes, then remove .failing from it`,
          red.length - 1,
        ),
      );
      continue;
    }
    // Every test passes and checks something; the judge says whether it checks the right thing.
    if (isJudged(ctx.config, spec)) {
      const tasks = judgeTasks(ctx, linked);
      const pending = tasks.filter(
        (t) => t.state === 'missing' || t.state === 'stale',
      );
      if (pending.length) {
        steps.push(
          step(
            feature,
            'fresh-agent',
            `run the test-judge agent: ${pending.length} case${pending.length === 1 ? '' : 's'} to judge (attest judge --feature ${feature})`,
          ),
        );
        continue;
      }
      const wrong = tasks.filter(
        (t) => t.state === 'partial' || t.state === 'mismatch',
      );
      if (wrong.length) {
        const [t] = wrong;
        steps.push(
          step(
            feature,
            'fresh-agent',
            `the judge says the test for ${t.id} ${t.state === 'partial' ? 'checks only part of' : 'does not check'} what the person sees (${t.reason}); strengthen the test, or if the spec is wrong, ask the person`,
            wrong.length - 1,
          ),
        );
        continue;
      }
    }
    const needSabotage = unsabotaged.filter((e) => e.feature === feature);
    if (needSabotage.length) {
      steps.push(
        step(
          feature,
          'agent',
          `run attest sabotage: ${needSabotage[0].id} needs a sabotage case caught on its current code and test; add one to the map if none names its tests`,
          needSabotage.length - 1,
        ),
      );
      continue;
    }
    if (spec.status === 'building')
      steps.push(
        step(feature, 'agent', 'every case is proven: set status to done'),
      );
  }
  return steps;
}

export function nextLines(steps) {
  if (!steps.length) return ['nothing to do: every spec is done and proven'];
  return steps.map(
    (s) =>
      `${s.feature === null ? '' : `${s.feature}: `}${s.who === 'person' ? 'ASK THE PERSON: ' : ''}${s.line}${s.more ? ` (and ${s.more} more)` : ''}`,
  );
}
