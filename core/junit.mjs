import { spawn, spawnSync } from 'child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'fs';
import { basename, dirname, join } from 'path';
import {
  finish,
  firstChange,
  notWritten,
  readTree,
  refuse,
  sliceStamps,
  staleRun,
  stopOnSignal,
  unreadable,
} from './adapter.mjs';
import receipts from './receipts.cjs';

const RESULTS = 'build/test-results';
const BUILD_FILES = ['build.gradle', 'build.gradle.kts'];
const SOURCE_FOLDERS = ['java', 'kotlin'];
const EXTENSIONS = ['kt', 'java'];
const OUTCOME_RANK = ['passed', 'skipped', 'failed'];
const OLD_BUILD_OPTIONS = ['-a', '--no-rebuild'];
const NO_REPORT =
  'attest run: Gradle wrote no JUnit XML report in this run. If its test task was UP-TO-DATE, run it again with --rerun.';

export const isGradle = (args) =>
  ['gradlew', 'gradle'].includes(basename(args[0] ?? ''));

export const isJunitCase = (c) =>
  EXTENSIONS.some((extension) => c.test?.endsWith(`.${extension}`));

// Gradle source sets for tests: test, testDebug, androidTest, sharedTest, testFixtures.
export const isJunitTestCode = (file) => {
  const parts = file.split('/');
  const at = parts.indexOf('src');
  return at !== -1 && (parts[at + 1] ?? '').toLowerCase().includes('test');
};

const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const MAX_CODE_POINT = 0x10ffff;

const decode = (text) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, entity) => {
    if (entity[0] !== '#') return ENTITIES[entity] ?? whole;
    const hex = entity[1] === 'x' || entity[1] === 'X';
    const point = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point > MAX_CODE_POINT ? whole : String.fromCodePoint(point);
  });

// A > inside a quoted attribute value does not end the tag.
function tagEnd(chunk) {
  let quote = null;
  for (let i = 0; i < chunk.length; i++) {
    const char = chunk[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return i;
  }
  return -1;
}

// XML text and attribute values cannot hold a raw <, so once comments and CDATA are gone every < opens a tag.
function readReport(text) {
  // One pass, so a comment marker inside CDATA does not start a comment.
  const markup = text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const cases = [];
  let suite = false;
  let open = null;
  for (const chunk of markup.split('<').slice(1)) {
    const end = tagEnd(chunk);
    if (end === -1) return { error: 'is not JUnit XML' };
    const head = chunk.slice(0, end);
    const name = head.split(/[\s/]/)[0];
    if (head.startsWith('/')) {
      if (head.slice(1).trim() === 'testcase') open = null;
      continue;
    }
    if (name === 'testsuite' || name === 'testsuites') suite = true;
    if (name === 'testcase') {
      const attributes = Object.fromEntries(
        [...head.matchAll(ATTRIBUTE)].map(([, key, double, single]) => [
          key,
          decode(double ?? single),
        ]),
      );
      if (!attributes.classname || !attributes.name)
        return { error: 'has a testcase without a classname or a name' };
      open = { ...attributes, outcome: 'passed' };
      cases.push(open);
      if (head.trimEnd().endsWith('/')) open = null;
    } else if (open && (name === 'failure' || name === 'error'))
      open.outcome = 'failed';
    else if (open && name === 'skipped' && open.outcome === 'passed')
      open.outcome = 'skipped';
  }
  return suite ? { cases } : { error: 'is not JUnit XML' };
}

// Every report file under the results folder of each module (a folder with a tracked Gradle build file), with its stamp.
function reportStamps(top, files) {
  const modules = [
    ...new Set(
      [...files]
        .filter((file) => BUILD_FILES.includes(basename(file)))
        .map((file) => dirname(file)),
    ),
  ];
  const found = new Map();
  const walk = (folder) => {
    let entries;
    try {
      entries = readdirSync(join(top, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.startsWith('TEST-') && entry.name.endsWith('.xml')) {
        const { ino, size, mtimeMs } = statSync(join(top, path));
        found.set(path, `${ino} ${size} ${mtimeMs}`);
      }
    }
  };
  for (const module of modules)
    walk(module === '.' ? RESULTS : `${module}/${RESULTS}`);
  return found;
}

const writtenSince = (before, after) =>
  [...after.keys()]
    .filter((path) => before.get(path) !== after.get(path))
    .sort();

// The test file of a class: <module>/src/<source set>/<java or kotlin>/<package path>/<outermost class>.<kt or java>.
function testFileOf(files, module, outer) {
  const matches = files.filter((file) => {
    if (!file.startsWith(`${module}src/`)) return false;
    const [, folder, ...rest] = file.slice(module.length + 4).split('/');
    const path = rest.join('/');
    return (
      SOURCE_FOLDERS.includes(folder) &&
      EXTENSIONS.some((extension) => path === `${outer}.${extension}`)
    );
  });
  return matches.length === 1 ? matches[0] : null;
}

const worse = (a, b) =>
  OUTCOME_RANK.indexOf(a) > OUTCOME_RANK.indexOf(b) ? a : b;

// One receipt per test case, keyed by its classes and name; a case in two reports keeps the worse outcome.
function receiptsOf(top, files, reports) {
  const fresh = {};
  const lost = new Set();
  const found = new Map();
  const fileOf = (report, classname) => {
    const module = report.slice(0, report.indexOf(RESULTS));
    const outer = classname.split('$')[0].split('.').join('/');
    const key = `${module}\n${outer}`;
    if (!found.has(key)) found.set(key, testFileOf(files, module, outer));
    return found.get(key);
  };
  for (const report of reports) {
    const { error, cases } = readReport(
      readFileSync(join(top, report), 'utf8'),
    );
    if (error) return { error: `${report} ${error}` };
    for (const { classname, name, outcome } of cases) {
      const file = fileOf(report, classname);
      if (!file) {
        lost.add(classname);
        continue;
      }
      const suites = classname.split('$');
      suites[0] = suites[0].split('.').at(-1);
      const test = {
        suites,
        name: name.endsWith('()') ? name.slice(0, -2) : name,
        outcome,
        assertions: null,
      };
      const tests = (fresh[file] ??= []);
      const same = tests.find(
        (t) =>
          t.name === test.name && t.suites.join('$') === test.suites.join('$'),
      );
      if (same) same.outcome = worse(same.outcome, outcome);
      else tests.push(test);
    }
  }
  return { fresh, lost: [...lost].sort() };
}

const ranEverything = (args) =>
  !args.some((a) => a === '--tests' || a.startsWith('--tests='));

export async function runGradle(args) {
  const old = args.find((a) => OLD_BUILD_OPTIONS.includes(a));
  if (old)
    return refuse(
      `attest run cannot use ${old}, because the tests could run a build of older code. Remove ${old}.`,
    );
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (git.status !== 0)
    return refuse('attest run needs a git repository. Run git init first.');
  const top = realpathSync.native(git.stdout.trim());
  // Taken before Gradle starts, so no test it runs can read the key.
  const key = receipts.signingKey({ consume: true });
  let child;
  let written = false;
  const off = stopOnSignal({
    child: () => child,
    folders: [],
    written: () => written,
  });
  const attempt = async () => {
    const before = await readTree(top);
    const stamps = reportStamps(top, before.keys());
    child = spawn(args[0], args.slice(1), {
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const code = await new Promise((done, fail) => {
      child.on('error', fail);
      child.on('close', (status) => done(status ?? 1));
    });
    let after;
    try {
      after = await readTree(top);
    } catch (failure) {
      return notWritten(failure);
    }
    const changed = firstChange(before, after);
    if (changed) return staleRun(changed);
    const files = [...after.keys()];
    const reports = writtenSince(stamps, reportStamps(top, files));
    if (!reports.length) return { lines: [NO_REPORT], code: code || 1 };
    const { error, fresh, lost } = receiptsOf(top, files, reports);
    if (error) return unreadable(error);
    const lostLines = lost.map(
      (classname) =>
        `attest run: no test file in a source set for ${classname}, so its tests get no receipt`,
    );
    if (!Object.keys(fresh).length)
      return { lines: lostLines, code: code || 1 };
    // A whole run reports every test of each file it ran, so a test missing from its report did not run.
    const full = ranEverything(args);
    try {
      const moved = receipts.mergeReceipts(top, fresh, key, {
        partial: true,
        after: sliceStamps(after),
        full,
        replace: full,
      });
      if (moved) return staleRun(moved);
    } catch (failure) {
      return notWritten(failure);
    }
    written = true;
    return { lines: lostLines, code };
  };
  try {
    return await finish(await attempt());
  } finally {
    off();
  }
}
