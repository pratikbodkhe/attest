import { join } from 'path';
import { count } from './escapes.mjs';
import { askGit, keyOf, LEDGER, named, parsed, read } from './ledger.mjs';

// What the machine ledger adds up to. These numbers are the developer's own: the ledger is a plain
// file on their machine, so nothing here may reach a number that CI or git vouches for.
const isTime = (at) =>
  typeof at === 'string' &&
  /^\d{4}-/.test(at) &&
  !Number.isNaN(Date.parse(at)) &&
  new Date(at).toISOString() === at;

const isUsable = (line) =>
  isTime(line?.at) &&
  (line.kind === 'claim'
    ? ['sent back', 'let stop'].includes(line.outcome)
    : ['open', 'closed'].includes(line.kind) &&
      keyOf(named(line)) === keyOf(line));

// The gate writes no ledger for these, so a file that is there anyway is out of date.
const whyNotWritten = (root) => {
  const silent = `git did not say whether it ignores ${LEDGER}`;
  const ignored = askGit(root, 'check-ignore', '-q', LEDGER);
  if (ignored.status === 0) return undefined;
  if (ignored.stderr?.includes('not a git repository'))
    return 'this is not a git repository';
  if (ignored.status !== 1) return silent;
  const tracked = askGit(root, 'ls-files', '--error-unmatch', LEDGER).status;
  if (tracked === 0)
    return `git tracks ${LEDGER}, run git rm --cached ${LEDGER}`;
  return tracked === 1
    ? `git does not ignore ${LEDGER}, add .receipts/ to .gitignore`
    : silent;
};

const usableLines = (text) => {
  const rows = text.split('\n');
  const lines = [];
  const unreadable = [];
  rows.forEach((row, at) => {
    if (!row.trim()) return;
    const line = parsed(row);
    // Only the last row has no newline after it: a write that was cut off.
    if (line === undefined && at === rows.length - 1) return;
    if (isUsable(line)) lines.push(line);
    else unreadable.push(at + 1);
  });
  return { lines, unreadable };
};

const refusalsOf = (lines) => {
  const refusals = [];
  const open = new Map();
  for (const line of lines) {
    const key = keyOf(line);
    if (line.kind === 'open' && !open.has(key)) {
      open.set(key, { code: line.code, at: line.at });
      refusals.push(open.get(key));
    }
    if (line.kind === 'closed' && open.has(key)) {
      const refusal = open.get(key);
      refusal.took = Math.max(0, Date.parse(line.at) - Date.parse(refusal.at));
      open.delete(key);
    }
  }
  return refusals;
};

const inSeconds = (ms) => Math.floor(ms / 1000);

const fixesOf = (refusals) => {
  const times = refusals
    .map((r) => r.took)
    .filter((took) => took !== undefined)
    .sort((a, b) => a - b);
  const middle = (times.length - 1) / 2;
  return {
    fixed: times.length,
    notSeenFixed: refusals.length - times.length,
    medianSeconds: times.length
      ? inSeconds((times[Math.floor(middle)] + times[Math.ceil(middle)]) / 2)
      : null,
    slowestSeconds: times.length ? inSeconds(times.at(-1)) : null,
  };
};

const byCode = (refusals) => {
  const counts = new Map();
  for (const { code } of refusals)
    counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts]
    .map(([code, n]) => ({ code, count: n }))
    .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : 1));
};

/** The claims, refusals and fixes in the machine ledger, from the start of the UTC day `since`. */
export function readLedger(root, since = '') {
  const not = (reason) => ({ counted: false, reason });
  const reason = whyNotWritten(root);
  if (reason) return not(reason);
  let text;
  try {
    text = read(join(root, LEDGER));
  } catch (error) {
    return not(`${LEDGER} could not be read (${error.code ?? error.message})`);
  }
  if (text === undefined)
    return not(
      process.env.ATTEST_LEDGER === 'off'
        ? 'ATTEST_LEDGER is off'
        : 'attest has not written one yet',
    );
  const { lines, unreadable } = usableLines(text);
  const isRecent = ({ at }) => at >= since;
  const stops = lines.filter((l) => l.kind === 'claim' && isRecent(l));
  const claims = stops.filter((l) => l.checked !== false);
  const refusals = refusalsOf(lines).filter(isRecent);
  return {
    counted: true,
    claims: {
      made: claims.length,
      sentBack: claims.filter((l) => l.outcome === 'sent back').length,
      notChecked: stops.length - claims.length,
    },
    refusals: byCode(refusals),
    fixes: fixesOf(refusals),
    unreadable,
  };
}

const duration = (seconds) => {
  const [size, unit, smaller, smallerUnit] =
    seconds < 60
      ? [1, 's']
      : seconds < 3600
        ? [60, 'min']
        : seconds < 86400
          ? [3600, 'h', 60, 'min']
          : [86400, 'd', 3600, 'h'];
  const rest = smaller ? Math.floor((seconds % size) / smaller) : 0;
  return `${Math.floor(seconds / size)} ${unit}${rest ? ` ${rest} ${smallerUnit}` : ''}`;
};

const fixLines = ({ fixed, notSeenFixed, medianSeconds, slowestSeconds }) => [
  fixed
    ? `${count(fixed, 'refusal', 'refusals')} fixed, median ${duration(medianSeconds)}, slowest ${duration(slowestSeconds)}`
    : 'No refusals fixed',
  ...(notSeenFixed
    ? [
        `${count(notSeenFixed, 'refusal', 'refusals')} not seen fixed yet (only a full gate run sees a fix)`,
      ]
    : []),
];

export const ledgerLines = (found, since) => {
  if (!found.counted) return [`No ledger: ${found.reason}`];
  const { claims, refusals, fixes, unreadable } = found;
  return [
    `Reported from this machine${since ? ` since ${since} UTC` : ''}, not verified`,
    claims.made
      ? `${claims.sentBack} of ${claims.made} done claims sent back`
      : 'No done claims',
    ...(claims.notChecked
      ? [`${count(claims.notChecked, 'stop', 'stops')} not checked`]
      : []),
    ...(refusals.length
      ? [
          'Refusals by gate code',
          ...refusals.map((r) => `  ${r.count} ${r.code}`),
          ...fixLines(fixes),
        ]
      : ['No refusals']),
    ...(unreadable.length
      ? [
          `${count(unreadable.length, 'line', 'lines')} of ${LEDGER} could not be read: ${unreadable.join(', ')}`,
        ]
      : []),
  ];
};
