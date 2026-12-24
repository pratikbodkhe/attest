import { readFileSync, statSync } from 'fs';
import { resolve, sep } from 'path';
import receipts from './receipts.cjs';

export const { cannotRead, invalid } = receipts;
export const inside = (root, path) => {
  const full = resolve(root, path);
  return full.startsWith(root + sep) ? full : undefined;
};
export const isFile = (path) =>
  statSync(path, { throwIfNoEntry: false })?.isFile();
export const readJson = (root, path) => {
  const full = inside(root, path);
  if (!full) throw invalid(path, 'outside the repo');
  let text;
  try {
    text = readFileSync(full, 'utf8');
  } catch (error) {
    throw (
      cannotRead(root, error) ??
      invalid(path, error.code === 'ENOENT' ? 'not found' : 'not JSON')
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw invalid(path, 'not JSON');
  }
};
export const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const filled = (value) =>
  typeof value === 'string' && value.trim() !== '';

// Release tags compare as three numbers, so v0.10.0 is newer than v0.9.0: below 0 when a is older.
export const compareReleases = (a, b) => {
  const [x, y] = [a, b].map((t) => t.replace(/^v/, '').split('.').map(Number));
  const at = x.findIndex((n, i) => n !== y[i]);
  return at === -1 ? 0 : x[at] - y[at];
};
export const isRelease = (tag) =>
  typeof tag === 'string' && /^v\d+\.\d+\.\d+$/.test(tag);

export const note = (line) => ({ line });
export const problem = (code, line, feature = null, id = null, ref = null) => ({
  code,
  feature,
  id,
  ref,
  line,
});
export const invalidProblem = (error, path) =>
  problem(
    'INVALID',
    `INVALID ${error.invalidPath ?? path}: ${error.invalidPath ? error.message : 'malformed'}`,
  );
