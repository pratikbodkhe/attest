import { spawnSync } from 'child_process';
import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import receipts from './receipts.cjs';

export const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
export const refuse = (line) => ({ lines: [line], code: 1 });
export const unreadable = (reason) => refuse(`UNREADABLE RUN: ${reason}`);
export const notWritten = (failure) =>
  refuse(
    `attest run: could not write .receipts/receipts.json: ${failure.message}`,
  );

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// The folder a test file lives in must be this repository's own, not a submodule's and not outside. The key is
// the path git lists; letter case is remapped to git's spelling only when that spelling is the same real file
// on this disk (a disk that ignores case), never on a case-sensitive disk where it would be a different file.
export function keyOf(top, raw, cache, tracked) {
  if (!cache.has(raw)) {
    let key = null;
    try {
      const real = realpathSync.native(resolve(raw));
      const rel = relative(top, real);
      const owner = spawnSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: dirname(real),
        encoding: 'utf8',
      });
      if (
        rel &&
        !/^\.\.(?:[\\/]|$)/.test(rel) &&
        !isAbsolute(rel) &&
        owner.status === 0 &&
        realpathSync.native(owner.stdout.trim()) === top
      ) {
        key = rel.split(sep).join('/');
        if (tracked && !tracked.has(key)) {
          const spelling = tracked.get(key.toLowerCase());
          if (spelling) {
            try {
              if (realpathSync.native(join(top, spelling)) === real)
                key = spelling;
            } catch {}
          }
        }
      }
    } catch {}
    cache.set(raw, key);
  }
  return cache.get(raw);
}

// Every file in the tree as the content and change time it has now.
export const snapshot = (top) =>
  new Map(
    receipts.treeFiles(top).map((path) => {
      const full = join(top, path);
      return [
        path,
        `${receipts.sha1(readFileSync(full))} ${statSync(full, { bigint: true }).ctimeNs}`,
      ];
    }),
  );

// Installed before the tree is first read and kept until attest run ends. The tree is read and the receipts
// are written without yielding, so a signal then runs this only afterwards, when `written` says which line is true.
export function stopOnSignal({ child, folders, written, lead = '' }) {
  const stop = () => {
    try {
      process.kill(-child().pid, 'SIGKILL');
    } catch {}
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    writeSync(
      1,
      lead +
        (written()
          ? 'attest run: stopped after the receipts were written.\n'
          : 'attest run: stopped. No receipts written.\n'),
    );
    process.exit(130);
  };
  for (const signal of SIGNALS) process.on(signal, stop);
  return () => {
    for (const signal of SIGNALS) process.off(signal, stop);
  };
}

// Reads the tree, then lets a signal that arrived meanwhile be handled before the result is used.
// Two turns of the check phase: node has handled a queued signal by then, however long it was busy.
export async function readTree(top) {
  try {
    return snapshot(top);
  } finally {
    await new Promise((done) => setImmediate(() => setImmediate(done)));
  }
}

// A signal that arrived while the line was being chosen is handled before it is shown.
export async function finish(result, lead = '') {
  if (result.lines.length)
    process.stdout.write(`${lead}${result.lines.join('\n')}\n`);
  await new Promise((done) => setImmediate(() => setImmediate(done)));
  return { lines: [], code: result.code };
}

export const staleRun = (changed) =>
  refuse(
    `STALE RUN: ${changed} changed while the tests ran. Run attest run again.`,
  );

// The first path whose stamp differs between two snapshots.
export const firstChange = (before, after) =>
  [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .find((path) => before.get(path) !== after.get(path));

export const sliceStamps = (after) =>
  new Map([...after].map(([path, v]) => [path, v.slice(0, 40)]));

// Waits for the receipts lock without blocking the event loop, so a signal that arrives meanwhile is handled
// at once. The write that follows waits no longer for a lock that is still held.
export async function waitForLock(root) {
  const lock = join(root, '.receipts', '.lock');
  const giveUp = Date.now() + 10000;
  for (;;) {
    const held = statSync(lock, { throwIfNoEntry: false });
    if (!held || Date.now() - held.mtimeMs > 60000 || Date.now() > giveUp)
      return;
    await pause(50);
  }
}
