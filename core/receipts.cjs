const { spawnSync } = require('child_process');
const {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} = require('crypto');
const {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('fs');
const { join } = require('path');

// The tree is every file git tracks (staged files included), minus ignored prefixes and
// suffix patterns such as "*.md". Untracked files never count, so build output such as
// coverage/ cannot make proof stale, and SQL, YAML or Python changes always do.
// A project may still name extensions in attest.json to narrow the tree to those kinds.
const DEFAULT_TREE = {
  ignore: ['spec/', 'docs/', '.receipts/', '*.md'],
};

const invalid = (path, reason) =>
  Object.assign(new Error(reason), { invalidPath: path });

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

const treeOf = (root, { extensions, ignore } = readTree(root)) => {
  const ext = extensions && new RegExp(`\\.(${extensions.join('|')})$`);
  const listed = spawnSync('git', ['ls-files', '-c', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  if (listed.error?.code === 'ENOENT')
    throw invalid(root, 'git is not installed or not on the PATH');
  if (listed.status !== 0) throw invalid(root, 'not a git repository');
  return sha1(
    [...new Set(listed.stdout.split('\0'))]
      .filter(
        (path) =>
          path &&
          (!ext || ext.test(path)) &&
          !ignored(ignore, path) &&
          isFile(join(root, path)),
      )
      .sort()
      .map((path) => `${path}\0${sha1(readFileSync(join(root, path)))}\n`)
      .join(''),
  );
};

const isFile = (path) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const loadReceipts = (root) => {
  const file = join(root, '.receipts', 'receipts.json');
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.files && typeof parsed.files === 'object') return parsed;
  } catch {}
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

const mergeReceipts = (root, fresh, key) => {
  const dir = join(root, '.receipts');
  const file = join(dir, 'receipts.json');
  const tree = treeOf(root);
  const old = loadReceipts(root);
  // A signer never blesses entries it did not sign itself: an unsigned or forged file starts over.
  const files = !key || signed(key, old, 'files') ? (old?.files ?? {}) : {};
  for (const [name, tests] of Object.entries(fresh))
    files[name] = { sha1: sha1(readFileSync(join(root, name))), tree, tests };
  mkdirSync(dir, { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(
      temp,
      JSON.stringify(key ? { files, sig: signatureOf(key, files) } : { files }),
    );
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

module.exports = {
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
  treeOf,
};
