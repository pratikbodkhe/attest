import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative, resolve, sep } from 'path';
import { invalid, isFile } from './util.mjs';

const SHIPPED = /^(cli\.mjs|README\.md|LICENSE|docs\/reference\.md|(core|adapters|defaults|claude)\/)/;

export const DEFAULT_SOURCE = 'https://github.com/pratikbodkhe/attest.git';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const filesUnder = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .map((p) => p.split(sep).join('/'))
        .filter((p) => isFile(join(dir, p)))
        .sort()
    : [];

const put = (path, bytes) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
};

export function readVersion(dir) {
  if (!existsSync(join(dir, 'VERSION'))) return undefined;
  try {
    const version = JSON.parse(readFileSync(join(dir, 'VERSION'), 'utf8'));
    if (version?.files && typeof version.files === 'object') return version;
  } catch {}
  throw invalid('tools/attest/VERSION', 'malformed');
}

export function tampered(dir, root) {
  const { files, claude = {} } = readVersion(dir);
  const present = new Set(filesUnder(dir).filter((p) => p !== 'VERSION'));
  return [
    ...[...new Set([...Object.keys(files), ...present])]
      .filter(
        (p) =>
          !present.has(p) || sha256(readFileSync(join(dir, p))) !== files[p],
      )
      .map((p) => `tools/attest/${p}`),
    ...Object.entries(claude)
      .filter(
        ([target, hash]) =>
          !isFile(join(root, target)) ||
          sha256(readFileSync(join(root, target))) !== hash,
      )
      .map(([target]) => target),
  ].sort();
}

const agentTarget = (path) =>
  /^claude\/(skills|agents|hooks)\//.test(path)
    ? `.claude/${path.slice('claude/'.length)}`
    : undefined;

const owned = (root, target) =>
  ['skills', 'agents', 'hooks'].some((kind) =>
    resolve(root, target).startsWith(resolve(root, '.claude', kind) + sep),
  );

export function sync(root, tag, from) {
  const work = mkdtempSync(join(tmpdir(), 'attest-sync-'));
  const temps = [];
  const made = [];
  const mkdirs = (dir) => {
    const missing = [];
    for (let at = dir; !existsSync(at); at = dirname(at)) missing.unshift(at);
    for (const at of missing) {
      mkdirSync(at);
      made.push(at);
    }
  };
  try {
    const src = join(work, 'src');
    const run = (...args) => {
      const out = spawnSync('git', args, { cwd: src, encoding: 'utf8' });
      if (out.status !== 0) throw new Error(out.stderr.trim());
      return out.stdout;
    };
    const cloned = spawnSync(
      'git',
      ['clone', '--quiet', '--no-checkout', '--', from, src],
      { encoding: 'utf8' },
    );
    if (cloned.status !== 0) throw new Error(cloned.stderr.trim());
    const tagged = spawnSync(
      'git',
      ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`],
      { cwd: src, encoding: 'utf8' },
    );
    if (tagged.status !== 0) throw new Error(`no tag ${tag} in ${from}`);
    const commit = tagged.stdout.trim();
    run('checkout', '--quiet', '--detach', commit);
    const vendored = new Map();
    for (const entry of run('ls-tree', '-r', '-z', commit).split('\0')) {
      const [, mode, path] = /^(\d+) \w+ \w+\t([\s\S]*)$/.exec(entry) ?? [];
      if (!path || !SHIPPED.test(path)) continue;
      if (!['100644', '100755'].includes(mode))
        throw new Error(`${path} is not a regular file`);
      vendored.set(path, readFileSync(join(src, path)));
    }
    const agentFiles = new Map(
      [...vendored]
        .filter(([path]) => agentTarget(path))
        .map(([path, bytes]) => [agentTarget(path), bytes]),
    );

    const dir = join(root, 'tools', 'attest');
    let previous;
    try {
      previous = readVersion(dir);
    } catch {}
    const stale = Object.keys(previous?.claude ?? {}).filter(
      (target) =>
        owned(root, target) &&
        !agentFiles.has(target) &&
        isFile(join(root, target)),
    );
    for (const target of [...agentFiles.keys(), ...stale]) {
      const parts = target.split('/');
      let at = root;
      for (const [i, part] of parts.entries()) {
        at = join(at, part);
        const stat = lstatSync(at, { throwIfNoEntry: false });
        if (!stat) break;
        if (stat.isSymbolicLink())
          throw new Error(`${relative(root, at)} is a symlink`);
        if (i < parts.length - 1 && !stat.isDirectory())
          throw new Error(`${relative(root, at)} is not a folder`);
        // A file with no write bit is read-only on purpose, even for root, whom access() always lets write.
        if (i === parts.length - 1) {
          let writable = (stat.mode & 0o222) !== 0;
          try {
            accessSync(at, constants.W_OK);
          } catch {
            writable = false;
          }
          if (!writable) throw new Error(`${target} is read-only`);
        }
      }
    }

    const changes = new Map();
    const place = (target, bytes) => {
      const at = join(root, target);
      if (!existsSync(at)) changes.set(target, 'added');
      else if (Buffer.compare(readFileSync(at), bytes) !== 0)
        changes.set(target, 'changed');
    };
    for (const [path, bytes] of vendored) place(`tools/attest/${path}`, bytes);
    for (const path of filesUnder(dir))
      if (path !== 'VERSION' && !vendored.has(path))
        changes.set(`tools/attest/${path}`, 'removed');
    for (const [target, bytes] of agentFiles) place(target, bytes);
    for (const target of stale) changes.set(target, 'removed');

    mkdirs(join(root, 'tools'));
    const stage = mkdtempSync(join(root, 'tools', '.attest-staging-'));
    temps.push(stage);
    for (const [path, bytes] of vendored) put(join(stage, path), bytes);
    put(
      join(stage, 'VERSION'),
      `${JSON.stringify(
        {
          tag,
          commit,
          files: Object.fromEntries(
            [...vendored.keys()]
              .sort()
              .map((p) => [p, sha256(vendored.get(p))]),
          ),
          claude: Object.fromEntries(
            [...agentFiles.keys()]
              .sort()
              .map((p) => [p, sha256(agentFiles.get(p))]),
          ),
        },
        null,
        2,
      )}\n`,
    );
    const staged = [];
    for (const [target, bytes] of agentFiles) {
      const at = join(root, target);
      mkdirs(dirname(at));
      const temp = `${at}.attest-${process.pid}.tmp`;
      temps.push(temp);
      writeFileSync(temp, bytes, { flag: 'wx' });
      staged.push([temp, at]);
    }

    const old = `${stage}-old`;
    if (existsSync(dir)) renameSync(dir, old);
    renameSync(stage, dir);
    rmSync(old, { recursive: true, force: true });
    for (const [temp, at] of staged) renameSync(temp, at);
    for (const target of stale) {
      rmSync(join(root, target));
      try {
        rmdirSync(dirname(join(root, target)));
      } catch {}
    }
    return {
      lines: [
        ...[...changes]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([target, state]) => `${state} ${target}`),
        `synced attest ${tag} at ${commit}`,
      ],
    };
  } catch (error) {
    for (const temp of temps) rmSync(temp, { recursive: true, force: true });
    for (const at of made.reverse())
      try {
        rmdirSync(at);
      } catch {}
    return {
      failed: `SYNC FAILED: ${error.message.replaceAll(root + sep, '')}`,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
