import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'fs';
import { dirname, join } from 'path';
import receipts from './receipts.cjs';

// The machine ledger: one JSON line for each problem the gate first sees, each one a later run
// proves fixed, and each time an agent tries to stop. It holds codes, feature names and case ids
// only, so nothing a private repository says in words reaches it.
export const LEDGER = join('.receipts', 'ledger.jsonl');
const PLAIN_NAME = /^[A-Za-z0-9-]+$/;
const CASE_ID = /^[RFDWX]:[A-Za-z0-9-]+(?:[:@=+][A-Za-z0-9-]+)*$/;

// A run with one of these did not judge everything, so its silence about a problem proves nothing.
const PARTIAL = new Set([
  'NOT RUN',
  'NO RECEIPTS',
  'NO RECEIPT KEY',
  'UNSIGNED RECEIPTS',
  'INVALID',
  'BASE FAILED',
  'BASE UNREADABLE',
  'TAMPERED',
  'NO VERSION',
  'FAILED',
]);
// Only a run against the same base can tell that one of these is put right.
const AGAINST_BASE = new Set(['WEAKENED', 'NEW ACCEPTANCE', 'NEW APPROVAL']);
const NO_BASE = new Set(['BASE FAILED', 'BASE UNREADABLE']);
// A run without --merge looks for these too. A code missing here closes late and never falsely.
const PLAIN = new Set([
  ...AGAINST_BASE,
  ...NO_BASE,
  'STILL RED',
  'NO RECEIPTS',
  'UNSIGNED RECEIPTS',
  'INVALID',
  'TAMPERED',
  'NO VERSION',
  'FAILED',
  'UNCOVERED',
  'MISSING TEST',
  'AMBIGUOUS TEST',
  'NOT RUN',
  'FAILED TEST',
  'SKIPPED TEST',
  'NO ASSERTION',
  'WRONG LAYER',
  'NO SEES',
  'BAD WAIVER',
  'STALE',
  'TOO MANY WAIVERS',
  'NOT APPROVED',
  'CHANGED SINCE APPROVAL',
  'MISSING SOURCE',
  'QUOTE NOT FOUND',
  'UNQUOTED',
  'UNADDRESSED',
  'UNSOURCED',
  'UNKNOWN NAME',
  'FORGED RECEIPT',
]);
// Fixing these can take the spec or the case away, so they do not wait for either.
const OUTLIVES_SPEC = new Set([...AGAINST_BASE, 'DRAFT']);
// A plain run that says UNVERIFIED looks for none of these after it.
const BEHIND_UNVERIFIED = new Set([
  'WRONG LAYER',
  'STILL RED',
  'TOO MANY WAIVERS',
]);
const KNOWN = new Set([
  ...PARTIAL,
  ...PLAIN,
  ...OUTLIVES_SPEC,
  'UNVERIFIED',
  'NOT SABOTAGED',
  'NOT DONE',
  'NO SPECS',
  'PROVEN NOWHERE',
  'NOT JUDGED',
  'JUDGED PARTIAL',
  'JUDGED MISMATCH',
  'EVAL',
]);

const matching = (pattern, value) =>
  typeof value === 'string' && pattern.test(value) ? value : null;
export const named = ({ code, feature, id }) => ({
  code: KNOWN.has(code) ? code : 'OTHER',
  feature: matching(PLAIN_NAME, feature),
  id: matching(CASE_ID, id),
});
export const keyOf = ({ code, feature, id }) =>
  JSON.stringify([code, feature, id]);
const distinct = (problems) => [
  ...new Map(problems.map(named).map((p) => [keyOf(p), p])).values(),
];

export const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const openLines = (text) => {
  const open = new Map();
  for (const line of text.split('\n').map(parsed)) {
    if (!line || keyOf(named(line)) !== keyOf(line)) continue;
    if (line.kind === 'open' && !open.has(keyOf(line)))
      open.set(keyOf(line), line);
    if (line.kind === 'closed') open.delete(keyOf(line));
  }
  return open;
};

export const askGit = (root, ...args) =>
  spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 2000,
    killSignal: 'SIGKILL',
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
      ),
      LC_ALL: 'C',
    },
  });

// git reports a tracked file as not ignored, so this also refuses a ledger someone committed.
const staysLocal = (root) =>
  askGit(root, 'check-ignore', '-q', LEDGER).status === 0;

/** The text of the ledger file, or undefined when there is none. */
export const read = (file) => {
  let found;
  try {
    found = statSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!found.isFile()) throw new Error('not a regular file');
  return readFileSync(file, 'utf8');
};

const append = (root, linesAfter) => {
  if (process.env.ATTEST_LEDGER === 'off' || !staysLocal(root)) return;
  const file = join(root, LEDGER);
  const text = read(file) ?? '';
  const stamp = { at: new Date().toISOString(), attest: receipts.ATTEST };
  const lines = linesAfter(text).map(
    (line) => `${JSON.stringify({ ...stamp, ...line })}\n`,
  );
  if (!lines.length) return;
  mkdirSync(dirname(file), { recursive: true });
  // One write, on a line of its own, so a line a crash cut off never swallows this one.
  appendFileSync(
    file,
    `${text && !text.endsWith('\n') ? '\n' : ''}${lines.join('')}`,
  );
};

/** Records what a gate run said. `judgedIds` maps each feature to the case ids the run judged. */
export function recordGate(
  root,
  entries,
  { specs, judgedIds = new Map(), merge, base },
) {
  const seen = distinct(entries.filter((e) => e.code));
  const unverified = entries.filter((e) => !e.code && e.feature);
  // A ref name can be private, so only its hash is kept, to know the same base again.
  const baseMark =
    base && createHash('sha256').update(base).digest('hex').slice(0, 12);
  const marks = ({ code }) => ({
    merge: (merge && !PLAIN.has(code)) || undefined,
    base: AGAINST_BASE.has(code) ? baseMark : undefined,
  });
  const about = (line) => (p) =>
    line.feature
      ? p.feature === line.feature && (!line.id || p.id === line.id)
      : !p.feature && p.code === line.code;
  const stillReported = (line) =>
    seen.some(about(line)) ||
    (BEHIND_UNVERIFIED.has(line.code) && unverified.some(about(line)));
  const isDone = (feature) =>
    specs.some((s) => s.feature === feature && s.status === 'done');
  const looksFor = (line) => {
    if (line.merge && !merge) return false;
    if (line.base && line.base !== baseMark) return false;
    if (NO_BASE.has(line.code)) return !!base;
    if (line.code === 'STILL RED' && !merge && !isDone(line.feature))
      return false;
    if (!line.feature || OUTLIVES_SPEC.has(line.code)) return true;
    const ids = judgedIds.get(line.feature);
    return !!ids && (!line.id || line.code === 'STALE' || ids.has(line.id));
  };
  append(root, (text) => {
    const open = openLines(text);
    const fixed = seen.some((p) => PARTIAL.has(p.code))
      ? []
      : [...open.values()].filter((l) => looksFor(l) && !stillReported(l));
    return [
      ...seen
        .filter((p) => !open.has(keyOf(p)))
        .map((p) => ({ kind: 'open', ...p, ...marks(p) })),
      ...fixed.map((line) => ({ kind: 'closed', ...named(line) })),
    ];
  });
}

/** Records that an agent tried to stop: its outcome, the gate's problems, or checked: false. */
export function recordClaim(root, { outcome, problems, checked }) {
  append(root, () => [
    {
      kind: 'claim',
      outcome,
      problems: problems && distinct(problems),
      checked,
    },
  ]);
}
