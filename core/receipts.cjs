const { spawnSync } = require('child_process');
const {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} = require('crypto');
const {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('fs');
const { isAbsolute, join, relative, sep } = require('path');

// The tree is every file git tracks (staged files included), minus ignored prefixes and
// suffix patterns such as "*.md". Untracked files never count, so build output such as
// coverage/ cannot make proof stale, and SQL, YAML or Python changes always do.
// A project may still name extensions in attest.json to narrow the tree to those kinds.
const DEFAULT_TREE = {
  ignore: ['spec/', 'docs/', '.receipts/', '*.md'],
};

const invalid = (path, reason) =>
  Object.assign(new Error(reason), { invalidPath: path });

// The attest this code belongs to: the tag of a vendored copy, else the package version. Proof
// written by another version does not count, since what a check means can change between them.
const ATTEST = (() => {
  const at = join(__dirname, '..');
  try {
    return JSON.parse(readFileSync(join(at, 'VERSION'), 'utf8')).tag.replace(
      /^v/,
      '',
    );
  } catch {}
  try {
    return JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
})();
// What wrote a receipt or a sabotage result: this attest's version and the commit attest.json
// pins, so a new version or a moved pin makes the proof NOT RUN even when the tree leaves
// attest.json out. Receipts keep theirs beside receipts.json, so that file keeps its shape.
const stampOf = (root) => {
  let pinned;
  try {
    pinned = JSON.parse(readFileSync(join(root, 'attest.json'), 'utf8')).pin
      ?.commit;
  } catch {}
  return pinned ? `${ATTEST} ${pinned}` : ATTEST;
};
const WRITERS = 'attest-versions.json';
const writersOf = (root) => {
  try {
    return JSON.parse(readFileSync(join(root, '.receipts', WRITERS), 'utf8'));
  } catch {
    return {};
  }
};

// A refused path inside the project is named by its outermost folder or file this user cannot open.
const cannotRead = (root, error) => {
  if (!['EACCES', 'EPERM'].includes(error?.code) || !error.path) return;
  const rel = relative(root, error.path);
  if (!rel || isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel)) return;
  const parts = rel.split(sep);
  for (let i = 1; i <= parts.length; i++) {
    const path = join(root, ...parts.slice(0, i));
    try {
      accessSync(
        path,
        statSync(path).isDirectory()
          ? constants.R_OK | constants.X_OK
          : constants.R_OK,
      );
    } catch (failure) {
      if (failure.code === 'ENOENT') return;
      return invalid(parts.slice(0, i).join('/'), 'cannot be read');
    }
  }
};

const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');

const readTree = (root) => {
  try {
    const { tree } = JSON.parse(
      readFileSync(join(root, 'attest.json'), 'utf8'),
    );
    return { ...DEFAULT_TREE, ...tree };
  } catch {
    return DEFAULT_TREE;
  }
};

const ignored = (ignore, path) =>
  ignore.some((entry) =>
    entry.startsWith('*')
      ? path.endsWith(entry.slice(1))
      : path.startsWith(entry),
  );

const treeFiles = (root, { extensions, ignore } = readTree(root)) => {
  const ext = extensions && new RegExp(`\\.(${extensions.join('|')})$`);
  // Its own process group: a Ctrl-C at the terminal during the receipts write must not kill git mid-write.
  const list = () =>
    spawnSync('git', ['ls-files', '-c', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      detached: true,
    });
  // A Ctrl-C in the instant git starts can still reach it before it leaves the group.
  let listed = list();
  if (listed.signal) listed = list();
  if (listed.error?.code === 'ENOENT')
    throw invalid(root, 'git is not installed or not on the PATH');
  if (listed.signal) throw invalid(root, `git was stopped by ${listed.signal}`);
  if (listed.status !== 0) throw invalid(root, 'not a git repository');
  return [...new Set(listed.stdout.split('\0'))]
    .filter(
      (path) =>
        path &&
        (!ext || ext.test(path)) &&
        !ignored(ignore, path) &&
        isFile(join(root, path)),
    )
    .sort();
};

const shas = (root, config) =>
  new Map(
    treeFiles(root, config).map((path) => [
      path,
      sha1(readFileSync(join(root, path))),
    ]),
  );

const hashOf = (map) =>
  sha1([...map].map(([path, sum]) => `${path}\0${sum}\n`).join(''));

const treeOf = (root, config) => hashOf(shas(root, config));

const isFile = (path) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const loadReceipts = (root) => {
  const file = join(root, '.receipts', 'receipts.json');
  if (!statSync(file, { throwIfNoEntry: false })) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.files && typeof parsed.files === 'object') return parsed;
  } catch (error) {
    if (cannotRead(root, error)) throw error;
  }
  throw invalid('.receipts/receipts.json', 'malformed');
};

const readEvents = (dir, accept = () => true) => {
  const events = [];
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : [])
    if (accept(name)) {
      if (!statSync(join(dir, name)).isFile())
        throw invalid(`.receipts/events/${name}`, 'not a file');
      for (const line of readFileSync(join(dir, name), 'utf8').split('\n'))
        try {
          const event = JSON.parse(line);
          if (event && typeof event === 'object') events.push(event);
        } catch {}
    }
  return events;
};

// Receipts and sabotage results can carry an HMAC that only a holder of the key can make. The key
// comes from ATTEST_RECEIPT_KEY_FILE (preferred) or ATTEST_RECEIPT_KEY. A signer that runs next to
// test code (the jest reporter, sabotage) consumes it: reads it once, deletes the file and both
// variables, so tests started afterwards cannot read it and sign a forged file themselves.
const KEY_ENV = 'ATTEST_RECEIPT_KEY';
const KEY_FILE_ENV = 'ATTEST_RECEIPT_KEY_FILE';

const signingKey = ({ consume = false } = {}) => {
  let key = process.env[KEY_ENV] || undefined;
  const file = process.env[KEY_FILE_ENV];
  // The file is deleted whenever a signer takes the key, even if the variable carried it too.
  if (file && existsSync(file)) {
    key ??= readFileSync(file, 'utf8').trim() || undefined;
    if (consume) rmSync(file, { force: true });
  }
  if (consume) {
    delete process.env[KEY_ENV];
    delete process.env[KEY_FILE_ENV];
  }
  return key;
};

const signatureOf = (key, body) =>
  createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');

const signed = (key, record, field) => {
  if (typeof record?.sig !== 'string') return false;
  const want = Buffer.from(signatureOf(key, record[field]));
  const got = Buffer.from(record.sig);
  return want.length === got.length && timingSafeEqual(want, got);
};

// Where a test ran, so the gate judges a needs condition by the machine that ran the test.
// swift is probed only when a spec names a swift condition: null means no swift, no key means
// swift did not answer.
const machineOf = (root) => {
  const machine = { os: process.platform, node: process.versions.node };
  const specs = join(root, 'spec', 'features');
  const wanted = (
    existsSync(specs) ? readdirSync(specs, { withFileTypes: true }) : []
  ).some(
    (d) =>
      d.isFile() &&
      d.name.endsWith('.json') &&
      readFileSync(join(specs, d.name), 'utf8').includes('"swift >='),
  );
  if (!wanted) return machine;
  const probe = spawnSync('swift', ['--version'], {
    timeout: 10000,
    encoding: 'utf8',
  });
  if (probe.error?.code === 'ENOENT') return { ...machine, swift: null };
  const version =
    probe.status === 0 &&
    /Swift version (\d+(?:\.\d+){0,2})/.exec(probe.stdout + probe.stderr)?.[1];
  return version ? { ...machine, swift: version } : machine;
};

const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Of the commands that find the same old lock, one makes the claim file named after that lock and removes
// the lock; the others find the claim made and keep waiting, and a claim older than 10 seconds is abandoned. The lock is removed only while it is still the
// one that was found old, so a command that comes late cannot remove a lock another has made since.
const takeOver = (dir, lock, held) => {
  const claim = join(dir, `.lock.takeover-${held.ino}-${held.mtimeMs}`);
  try {
    writeFileSync(claim, '', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const made = statSync(claim, { throwIfNoEntry: false });
    if (made && Date.now() - made.mtimeMs > 10000)
      rmSync(claim, { force: true });
    else sleep(50);
    return;
  }
  try {
    const now = statSync(lock, { throwIfNoEntry: false });
    if (now?.ino === held.ino && now.mtimeMs === held.mtimeMs)
      rmSync(lock, { force: true });
  } finally {
    rmSync(claim, { force: true });
  }
};

// Every writer of receipts.json holds .receipts/.lock: created exclusively, waited for up to 10 seconds,
// taken over when older than 60 seconds, removed after the write. The lock holds an owner token, and only
// its owner removes it.
const withLock = (root, write, wait = 10000) => {
  const dir = join(root, '.receipts');
  const lock = join(dir, '.lock');
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
  mkdirSync(dir, { recursive: true });
  const giveUp = Date.now() + wait;
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: 'wx' });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const held = statSync(lock, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs > 60000 && Date.now() <= giveUp)
        takeOver(dir, lock, held);
      else if (Date.now() > giveUp)
        throw Object.assign(
          new Error('another attest command holds .receipts/.lock'),
          { lockHeld: true },
        );
      else sleep(50);
    }
  }
  // A signal during the write is held until it ends (the write cannot be interrupted midway anyway), so
  // the default kill never leaves the lock behind.
  const hold = () => {};
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, hold);
  try {
    return write(dir);
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.off(signal, hold);
    try {
      if (readFileSync(lock, 'utf8') === token) rmSync(lock, { force: true });
    } catch {}
  }
};

// A partial merge (a Swift run) replaces only the tests it ran. A Swift test is the same test across runs by
// its suites and function name, never by the position in its id, and all fresh receipts with one key replace
// all kept ones with that key. Kept tests whose test file or tree changed, or that ran on another machine, stay in the file marked stale, which
// the gate reads as not run, unless the run ran every test (`full`): then none of them is left, nor any kept receipt already marked stale in a
// file it ran, since a test that did not run in it is gone. With `after`, the stamps come from the snapshot taken when the tests ended,
// and the first path that differs now is returned: nothing is written.
const swiftKey = (t) => JSON.stringify([t.suites, t.name]);

const mergeReceipts = (
  root,
  fresh,
  key,
  {
    partial = false,
    after,
    full = false,
    replace = false,
    skipped = [],
    lockWait,
  } = {},
) => {
  const machine = machineOf(root);
  return withLock(
    root,
    (dir) => {
      const now = shas(root);
      if (after) {
        const changed = [...new Set([...after.keys(), ...now.keys()])]
          .sort()
          .find((path) => after.get(path) !== now.get(path));
        if (changed) return changed;
      }
      const tree = hashOf(after ?? now);
      const old = loadReceipts(root);
      // A signer never blesses entries it did not sign itself: an unsigned or forged file starts over.
      const files = !key || signed(key, old, 'files') ? (old?.files ?? {}) : {};
      const shaOf = (name) =>
        after?.get(name) ?? sha1(readFileSync(join(root, name)));
      const stale = new Set();
      if (partial)
        for (const [name, entry] of Object.entries(files)) {
          const gone = !isFile(join(root, name));
          if (gone && !fresh[name]) delete files[name];
          else if (
            gone ||
            entry.tree !== tree ||
            entry.sha1 !== shaOf(name) ||
            (entry.machine &&
              ['os', 'node', 'swift'].some(
                (k) => entry.machine[k] !== machine[k],
              ))
          )
            stale.add(name);
        }
      for (const [name, tests] of Object.entries(fresh)) {
        const ran = new Set(tests.map(swiftKey));
        files[name] = {
          sha1: shaOf(name),
          tree: tree,
          machine,
          tests: partial
            ? [
                ...(replace || (full && stale.has(name))
                  ? []
                  : (files[name]?.tests ?? [])
                )
                  .filter((t) => !ran.has(swiftKey(t)) && !(full && t.stale))
                  .map((t) => (stale.has(name) ? { ...t, stale: true } : t)),
                ...tests,
              ]
            : tests,
        };
      }
      // A file pytest skipped as a whole has no tests, and its stamp says so in place of the earlier receipts.
      for (const name of skipped)
        files[name] = {
          sha1: shaOf(name),
          tree: tree,
          machine,
          tests: [],
          skipped: true,
        };
      const writers = writersOf(root);
      for (const name of [...Object.keys(fresh), ...skipped])
        writers[name] = stampOf(root);
      const temp = join(dir, `receipts.json.${process.pid}.tmp`);
      try {
        writeFileSync(
          temp,
          JSON.stringify(
            key ? { files, sig: signatureOf(key, files) } : { files },
          ),
        );
        renameSync(temp, join(dir, 'receipts.json'));
        // Stamped only after the receipts landed, so a failed write never marks old receipts current.
        writeFileSync(temp, JSON.stringify(writers));
        renameSync(temp, join(dir, WRITERS));
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
    lockWait,
  );
};

module.exports = {
  stampOf,
  writersOf,
  cannotRead,
  signatureOf,
  signed,
  signingKey,
  DEFAULT_TREE,
  ignored,
  invalid,
  loadReceipts,
  mergeReceipts,
  readEvents,
  readTree,
  sha1,
  treeFiles,
  treeOf,
  withLock,
};
