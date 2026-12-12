const {
  chmodSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} = require('fs');
const { join } = require('path');

const NEEDS_NON_ROOT = 'these tests need a non-root user';

const held = [];

const canOpen = (path) => {
  try {
    if (statSync(path).isDirectory()) readdirSync(path);
    else readFileSync(path);
    return true;
  } catch {
    return false;
  }
};

const unlockAll = () => {
  while (held.length) {
    const [path, mode] = held.pop();
    chmodSync(path, mode);
  }
};

// Puts the path at mode 000 and fails the test if this user can still open it (root can), because
// every check on an unreadable path would then pass without proving anything.
const lock = (root, relative) => {
  const path = join(root, relative);
  held.push([path, statSync(path).mode & 0o7777]);
  chmodSync(path, 0);
  if (canOpen(path)) {
    unlockAll();
    throw new Error(NEEDS_NON_ROOT);
  }
};

const withLocked = (root, relatives, body) => {
  try {
    for (const relative of [].concat(relatives)) lock(root, relative);
    return body();
  } finally {
    unlockAll();
  }
};

const WRONG_WORDS = [
  'EACCES',
  'EPERM',
  'permission denied',
  'FAILED',
  'NO RECEIPTS',
  'NOT APPROVED',
  'not found',
  'not JSON',
  'malformed',
  'run the whole test suite',
  'run npm test first',
  'Error:',
];

// What a person must never read for a path that cannot be opened: the system's error text, the full
// project path, a stack trace, or a claim that the thing is missing or broken.
const leaks = (lines, root) => {
  const text = lines.join('\n');
  const found = WRONG_WORDS.filter((word) =>
    text.toLowerCase().includes(word.toLowerCase()),
  );
  for (const full of new Set([root, realpathSync(root)]))
    if (text.includes(full)) found.push(`the full path ${full}`);
  if (/^\s+at .+[(/]/m.test(text)) found.push('a stack trace');
  return found;
};

module.exports = {
  NEEDS_NON_ROOT,
  canOpen,
  leaks,
  lock,
  unlockAll,
  withLocked,
};
