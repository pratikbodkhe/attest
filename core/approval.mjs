import { createHash } from 'crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { intentProblems, requestOf, uncheckedNotes } from './intent.mjs';
import { waiverGap } from './proof.mjs';
import {
  cannotRead,
  filled,
  invalid,
  isObject,
  note,
  problem,
} from './util.mjs';

// A person approves what the spec says before tests and code are written against it. The approval
// keeps a fingerprint of what they approved, never a second copy of the text: one per quote, rule,
// fact, dependency, write and sees, plus the intent sources, the tier and one whole fingerprint.
// Tests, waivers and status are not part of it; they are how the spec gets proven, not what it
// promises. Any later change to what was approved is listed line by line, so the person re-approves
// knowing exactly what moved. Item fingerprints are cut to 12 characters to name what moved; the whole
// fingerprint is full length and decides. An approval saved by an earlier attest holds a full copy,
// which is fingerprinted when read.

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

const sha256 = (value) =>
  createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex');

/** The fingerprint of approved content: item hashes named as their change lines name them and cut to 12 characters, and one whole hash over the full ones. */
function digestOf(content) {
  const items = {};
  const add = (kind, list) => {
    for (const e of list ?? []) items[`${kind} ${e.id}`] = sha256(e);
  };
  add('quote', content.intent?.quotes);
  items.sources = sha256(content.intent?.sources);
  add('rule', content.rules);
  add('fact', content.facts);
  add('dependency', content.dependencies);
  add('write', content.writes);
  for (const [id, sees] of Object.entries(content.sees))
    items[`sees ${id}`] = sha256(sees);
  const whole = sha256([content.tier, Object.entries(items).sort()]);
  for (const name of Object.keys(items)) items[name] = items[name].slice(0, 12);
  return { v: 1, sha256: whole, tier: content.tier, items };
}

const wellFormed = ({ digest, by, at }) =>
  filled(by) &&
  filled(at) &&
  isObject(digest) &&
  digest.v === 1 &&
  /^[0-9a-f]{64}$/.test(digest.sha256) &&
  filled(digest.tier) &&
  isObject(digest.items) &&
  Object.keys(digest.items).length > 0 &&
  Object.values(digest.items).every(
    (h) => typeof h === 'string' && /^[0-9a-f]{12}$/.test(h),
  );

export function readApproval(root, feature) {
  const file = join(root, approvalPath(feature));
  if (!statSync(file, { throwIfNoEntry: false })) return undefined;
  try {
    const approval = JSON.parse(readFileSync(file, 'utf8'));
    // A full copy saved by an earlier attest is fingerprinted as it is read. A cut-off copy throws, and a
    // file that holds both shapes keeps no fingerprint, so both read as malformed.
    if (isObject(approval) && 'content' in approval)
      approval.digest =
        !('digest' in approval) && isObject(approval.content)
          ? digestOf(approval.content)
          : undefined;
    if (isObject(approval) && wellFormed(approval)) return approval;
  } catch (error) {
    if (cannotRead(root, error)) throw error;
  }
  throw invalid(approvalPath(feature), 'malformed');
}

/** What changed between the approved fingerprint and the spec's fingerprint now, one short phrase each. */
function changesSince(before, after) {
  const out = [];
  if (before.tier !== after.tier)
    out.push(`tier ${before.tier} -> ${after.tier}`);
  const named = (items, kind) =>
    Object.keys(items)
      .filter((name) => name.startsWith(`${kind} `))
      .map((name) => name.slice(kind.length + 1));
  const compare = (kind) => {
    const key = (id) => `${kind} ${id}`;
    const was = named(before.items, kind);
    const now = named(after.items, kind);
    for (const id of now)
      if (!was.includes(id)) out.push(`${kind} ${id} added`);
      else if (before.items[key(id)] !== after.items[key(id)])
        out.push(`${kind} ${id} changed`);
    for (const id of was)
      if (!now.includes(id)) out.push(`${kind} ${id} removed`);
  };
  compare('quote');
  if (before.items.sources !== after.items.sources)
    out.push('intent sources changed');
  compare('rule');
  compare('fact');
  compare('dependency');
  compare('write');
  const was = named(before.items, 'sees');
  const now = named(after.items, 'sees');
  for (const id of [...new Set([...was, ...now])].sort())
    if (!now.includes(id)) out.push(`what the person sees in ${id} removed`);
    else if (!was.includes(id)) out.push(`what the person sees in ${id} added`);
    else if (before.items[`sees ${id}`] !== after.items[`sees ${id}`])
      out.push(`what the person sees in ${id} changed`);
  if (!out.length && before.sha256 !== after.sha256)
    out.push('the approved spec changed');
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
  return changesSince(approval.digest, digestOf(approvedContent(spec))).map(
    (change) =>
      problem(
        'CHANGED SINCE APPROVAL',
        `CHANGED SINCE APPROVAL ${feature}: ${change}; ${approval.by} approved it on ${approval.at.slice(0, 10)}`,
        feature,
      ),
  );
}

/** The spec as the person reads it before approving: what was asked, what will be built, what they will see. */
export function summaryLines(root, spec) {
  const { wide } = requestOf(root, spec);
  const quotes = new Map((spec.intent?.quotes ?? []).map((q) => [q.id, q]));
  const from = (ids) =>
    (ids ?? []).map(
      (id) =>
        `      asked for in ${id}: "${quotes.get(id)?.text}"${wide.get(id) ?? ''}`,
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
  const list = (title, found) => {
    if (found.length) lines.push(title);
    for (const q of found)
      lines.push(`  ${q.id} "${q.text}"${wide.get(q.id) ?? ''}: ${q.out}`);
  };
  list(
    'Left out on purpose:',
    out.filter((q) => !q.background),
  );
  list(
    'Not part of the request:',
    out.filter((q) => q.background),
  );
  return lines;
}

/** What stops an approval in the cases: no words for what the person sees, or a waiver that names nothing. */
export function caseBlockers(spec, ids) {
  const blocking = [];
  for (const id of ids)
    if (!filled(spec.cases?.[id]?.sees))
      blocking.push(
        problem(
          'NO SEES',
          `NO SEES ${spec.feature} ${id}: say what the person sees before approval`,
          spec.feature,
          id,
        ),
      );
  for (const id of ids) {
    const waiver = spec.cases?.[id]?.waiver;
    const reason = waiver === undefined ? undefined : waiverGap(waiver);
    if (reason)
      blocking.push(
        problem(
          'BAD WAIVER',
          `BAD WAIVER ${spec.feature} ${id}: ${reason}`,
          spec.feature,
          id,
        ),
      );
  }
  return blocking;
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
  const blocking = [...intentProblems(root, spec), ...caseBlockers(spec, ids)];
  const summary = [
    ...summaryLines(root, spec).map(note),
    ...uncheckedNotes(root, spec),
  ];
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
    `${JSON.stringify({ feature: spec.feature, by, at, digest: digestOf(approvedContent(spec)) }, null, 2)}\n`,
  );
  return [
    note(
      `approved ${spec.feature} by ${by} on ${at.slice(0, 10)}; saved ${approvalPath(spec.feature)}`,
    ),
  ];
}
