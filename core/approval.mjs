import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { intentProblems } from './intent.mjs';
import { filled, invalid, note, problem } from './util.mjs';

// A person approves what the spec says before tests and code are written against it. The approval
// keeps a copy of what they approved: the intent, the rules, facts, dependencies and writes, and
// what the person sees in each case. Tests, waivers and status are not part of it; they are how
// the spec gets proven, not what it promises. Any later change to what was approved is listed
// line by line, so the person re-approves knowing exactly what moved.

export const approvalPath = (feature) => `spec/approvals/${feature}.json`;

export const approvedContent = (spec) => ({
  feature: spec.feature,
  tier: spec.tier,
  intent: spec.intent ?? null,
  rules: spec.rules ?? [],
  facts: spec.facts ?? [],
  dependencies: spec.dependencies ?? [],
  writes: spec.writes ?? [],
  sees: Object.fromEntries(
    Object.entries(spec.cases ?? {})
      .filter(([, entry]) => filled(entry?.sees))
      .map(([id, entry]) => [id, entry.sees])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  ),
});

export function readApproval(root, feature) {
  const file = join(root, approvalPath(feature));
  if (!existsSync(file)) return undefined;
  try {
    const approval = JSON.parse(readFileSync(file, 'utf8'));
    if (approval?.content && filled(approval.by)) return approval;
  } catch {}
  throw invalid(approvalPath(feature), 'malformed');
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What changed between the approved content and the spec now, one short phrase each. */
export function changesSince(before, after) {
  const out = [];
  if (before.tier !== after.tier)
    out.push(`tier ${before.tier} -> ${after.tier}`);
  const byId = (list) => new Map((list ?? []).map((e) => [e.id, e]));
  const compare = (kind, a, b) => {
    const was = byId(a);
    const now = byId(b);
    for (const [id, e] of now)
      if (!was.has(id)) out.push(`${kind} ${id} added`);
      else if (!same(was.get(id), e)) out.push(`${kind} ${id} changed`);
    for (const id of was.keys())
      if (!now.has(id)) out.push(`${kind} ${id} removed`);
  };
  compare('quote', before.intent?.quotes, after.intent?.quotes);
  if (!same(before.intent?.sources, after.intent?.sources))
    out.push('intent sources changed');
  compare('rule', before.rules, after.rules);
  compare('fact', before.facts, after.facts);
  compare('dependency', before.dependencies, after.dependencies);
  compare('write', before.writes, after.writes);
  const ids = new Set([
    ...Object.keys(before.sees),
    ...Object.keys(after.sees),
  ]);
  for (const id of [...ids].sort())
    if (before.sees[id] !== after.sees[id])
      out.push(
        before.sees[id] === undefined
          ? `what the person sees in ${id} added`
          : after.sees[id] === undefined
            ? `what the person sees in ${id} removed`
            : `what the person sees in ${id} changed`,
      );
  return out;
}

/** Problems for a spec that has intent: not approved yet, or changed since it was approved. */
export function approvalProblems(root, spec) {
  const { feature } = spec;
  const approval = readApproval(root, feature);
  if (!approval)
    return [
      problem(
        'NOT APPROVED',
        `NOT APPROVED ${feature}: a person approves the spec before it is built; show it with attest approve spec/features/${feature}.json`,
        feature,
      ),
    ];
  return changesSince(approval.content, approvedContent(spec)).map((change) =>
    problem(
      'CHANGED SINCE APPROVAL',
      `CHANGED SINCE APPROVAL ${feature}: ${change}; ${approval.by} approved it on ${approval.at.slice(0, 10)}`,
      feature,
    ),
  );
}

/** The spec as the person reads it before approving: what was asked, what will be built, what they will see. */
export function summaryLines(spec) {
  const quotes = new Map((spec.intent?.quotes ?? []).map((q) => [q.id, q]));
  const from = (ids) =>
    (ids ?? []).map(
      (id) => `      asked for in ${id}: "${quotes.get(id)?.text}"`,
    );
  const lines = [
    `${spec.feature} (${spec.tier}, ${spec.status})${spec.intent ? `, from ${spec.intent.sources.join(', ')}` : ''}`,
    'What will be built:',
  ];
  for (const r of spec.rules ?? [])
    lines.push(`  ${r.id}: ${r.ears}`, ...from(r.from));
  for (const f of spec.facts ?? [])
    lines.push(
      `  ${f.id} shows ${f.states.join(' / ')} on ${f.surfaces.join(', ')}`,
      ...from(f.from),
    );
  for (const w of spec.writes ?? [])
    lines.push(
      `  ${w.id} saves to the ${w.store}; can fail: ${w.failures.join(', ')}`,
      ...from(w.from),
    );
  const sees = Object.entries(spec.cases ?? {}).filter(([, e]) =>
    filled(e?.sees),
  );
  if (sees.length) {
    lines.push('What the person sees:');
    for (const [id, e] of sees) lines.push(`  ${id}: ${e.sees}`);
  }
  const out = [...quotes.values()].filter((q) => q.out);
  if (out.length) {
    lines.push('Left out on purpose:');
    for (const q of out) lines.push(`  ${q.id} "${q.text}": ${q.out}`);
  }
  return lines;
}

/** attest approve: shows the spec, or records the approval when a person's name is given. */
export function approve(root, rel, spec, ids, by) {
  if (!spec.intent)
    return [
      problem(
        'NO INTENT',
        `NO INTENT ${spec.feature}: quote what was asked for in an intent block before approval`,
        spec.feature,
      ),
    ];
  const blocking = intentProblems(root, spec);
  const unseen = ids.filter((id) => !filled(spec.cases?.[id]?.sees));
  for (const id of unseen)
    blocking.push(
      problem(
        'NO SEES',
        `NO SEES ${spec.feature} ${id}: say what the person sees before approval`,
        spec.feature,
        id,
      ),
    );
  const summary = summaryLines(spec).map(note);
  if (blocking.length) return [...summary, ...blocking];
  if (!by)
    return [
      ...summary,
      note(
        `To approve, the person runs: attest approve ${rel} --by "<their name>"`,
      ),
    ];
  const file = join(root, approvalPath(spec.feature));
  mkdirSync(dirname(file), { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(
    file,
    `${JSON.stringify({ feature: spec.feature, by, at, content: approvedContent(spec) }, null, 2)}\n`,
  );
  return [
    note(
      `approved ${spec.feature} by ${by} on ${at.slice(0, 10)}; saved ${approvalPath(spec.feature)}`,
    ),
  ];
}
