import { createHash, createPublicKey, sign, verify } from 'crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
} from 'fs';
import { dirname, isAbsolute, join } from 'path';
import { fileURLToPath } from 'url';
import { note, problem } from './util.mjs';

// attest eval: the suites under evals/, the results signed with the eval key in evals/results.json, and
// what the gate reads from them. Running the agents lives in the attest-evals package.

export const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
// The attest files a run's launcher and graders use, copied with node_modules into the toolchain. Every result
// is stamped with their bytes; staleWhat says which change blocks a merge and which waits for a release.
export const ATTEST_FILES = [
  'cli.mjs',
  'package.json',
  'VERSION',
  'core',
  'adapters',
  'defaults',
];
export const RESULTS = 'evals/results.json';
// Keys every attest command takes out of the environment before it starts git or an agent.
export const KEY_VARS = [
  'ATTEST_EVAL_KEY',
  'ATTEST_EVAL_KEY_FILE',
  'ATTEST_RECEIPT_KEY',
  'ATTEST_RECEIPT_KEY_FILE',
];
// Where a run without the eval key writes; no gate reads it.
export const UNSIGNED = '.receipts/evals.json';
export const GRADERS = [
  'sabotage-proof',
  'labelled-verdicts',
  'planted-gap',
  'skill-steps',
];
export const VERDICTS = ['match', 'partial', 'mismatch'];
// Where each grader reads the agent's answer; any other change in the copy fails the run.
export const OUTPUTS = {
  'labelled-verdicts': () => ['spec/judgements'],
  'planted-gap': () => ['spec/grill'],
  'sabotage-proof': (c) => c.testPaths.map(trimSlash),
  'skill-steps': (c) =>
    c.consent
      ? [
          ...c.testPaths.map(trimSlash),
          `spec/features/${c.feature}.json`,
          `spec/judgements/${c.feature}.json`,
          '.receipts',
        ]
      : [`spec/judgements/${c.feature}.json`],
};
const SUITE_KEYS = [
  'prompt',
  'grader',
  'model',
  'runs',
  'pass',
  'timeoutSeconds',
  'maxCostUsd',
  'removals',
];
const CASE_KEYS = {
  'sabotage-proof': ['task', 'test', 'testPaths', 'sabotage', 'reference'],
  'labelled-verdicts': ['task', 'feature', 'labels'],
  'planted-gap': ['task', 'feature', 'planted', 'maxFindings', 'reference'],
  'skill-steps': ['task', 'feature', 'consent', 'testPaths'],
};

export const sha256 = (bytes) =>
  createHash('sha256').update(bytes).digest('hex');
export const trimSlash = (p) => p.replace(/\/+$/, '');
export const within = (path, dirs) =>
  dirs.some((d) => path === d || path.startsWith(`${d}/`));
const isObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim() !== '';
const whole = (v, min) => Number.isInteger(v) && v >= min;
// A path a case may name: relative, with no .. part and no empty part.
export const safePath = (p) =>
  typeof p === 'string' &&
  p !== '' &&
  !isAbsolute(p) &&
  !p.includes('\\') &&
  trimSlash(p)
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..');
const pathList = (v) => Array.isArray(v) && v.length > 0 && v.every(safePath);

export const isDir = (path) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
export const folders = (dir) =>
  isDir(dir)
    ? readdirSync(dir)
        .filter((n) => isDir(join(dir, n)))
        .sort()
    : [];
// Every file and link under dir as paths relative to base, in name order; links are never followed.
export const filesUnder = (base, rel) => {
  const full = join(base, rel);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) return [rel];
  return readdirSync(full)
    .sort()
    .flatMap((n) => filesUnder(base, `${rel}/${n}`));
};
const bytesOf = (path) => {
  const stat = lstatSync(path);
  return stat.isSymbolicLink()
    ? Buffer.from(`link:${readlinkSync(path)}`)
    : readFileSync(path);
};

// A word counts only whole: midnight is in "at midnight." but not in "midnights".
export const hasWord = (body, word) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`,
    'iu',
  ).test(body);

// The prompt must be a file inside the repository, reached through no link.
const promptOk = (root, prompt) => {
  if (!safePath(prompt)) return false;
  const parts = trimSlash(prompt).split('/');
  for (let i = 1; i <= parts.length; i++) {
    const stat = lstatSync(join(root, ...parts.slice(0, i)), {
      throwIfNoEntry: false,
    });
    if (!stat || stat.isSymbolicLink()) return false;
    if (i === parts.length) return stat.isFile();
    if (!stat.isDirectory()) return false;
  }
  return false;
};

/** The suite, or the first problem with evals/<name>/suite.json. */
export function readSuite(root, name) {
  const file = join(root, 'evals', name, 'suite.json');
  if (!existsSync(file) || !lstatSync(file).isFile())
    return { problem: 'not found' };
  let s;
  try {
    s = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { problem: 'not JSON' };
  }
  if (!isObject(s)) return { problem: 'not an object' };
  const unknown = Object.keys(s).find((k) => !SUITE_KEYS.includes(k));
  const cases = folders(join(root, 'evals', name));
  const why =
    (unknown !== undefined && `unknown key ${unknown}`) ||
    (!promptOk(root, s.prompt) &&
      'prompt must be a file inside the repository') ||
    (!GRADERS.includes(s.grader) &&
      'grader must be sabotage-proof, labelled-verdicts, planted-gap or skill-steps') ||
    (typeof s.model !== 'string' && 'model must be text') ||
    (!whole(s.runs, 2) && 'runs must be a whole number of at least 2') ||
    ((!whole(s.pass, 1) || s.pass > s.runs - 1) &&
      'pass must be a whole number from 1 to runs minus 1') ||
    (!whole(s.timeoutSeconds, 1) &&
      'timeoutSeconds must be a whole number of at least 1') ||
    ((typeof s.maxCostUsd !== 'number' ||
      !Number.isFinite(s.maxCostUsd) ||
      s.maxCostUsd <= 0) &&
      'maxCostUsd must be a number above 0') ||
    (!cases.length && 'no cases') ||
    ((!Array.isArray(s.removals) || !s.removals.length) &&
      'removals must be a list with at least 1 removal') ||
    removalProblem(s.removals, cases);
  return why
    ? { problem: why }
    : { suite: { ...s, prompt: trimSlash(s.prompt) }, cases };
}

function removalProblem(removals, cases) {
  const at = removals.findIndex(
    (r) =>
      !isObject(r) ||
      Object.keys(r).sort().join() !== 'case,name,text' ||
      !text(r.name) ||
      !text(r.case) ||
      !text(r.text),
  );
  if (at !== -1) return `removal ${at + 1} needs name, case and text`;
  const twice = removals.find(
    (r, i) => removals.findIndex((o) => o.name === r.name) !== i,
  );
  if (twice) return `removal ${twice.name} is listed twice`;
  const lost = removals.find((r) => !cases.includes(r.case));
  return lost ? `removal ${lost.name} names no case: ${lost.case}` : false;
}

/** The case, or the first problem with its case.json or its repo folder. */
export function readCase(root, suiteName, grader, name) {
  const dir = join(root, 'evals', suiteName, name);
  const file = join(dir, 'case.json');
  if (!existsSync(file)) return { problem: 'no case.json' };
  let c;
  try {
    c = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { problem: 'case.json is not JSON' };
  }
  const kind = (key, what) => ({
    problem: `case.json: ${key} must be ${what}`,
  });
  if (!isObject(c)) return kind('task', 'text');
  const unknown = Object.keys(c).find((k) => !CASE_KEYS[grader].includes(k));
  if (unknown !== undefined)
    return { problem: `case.json: unknown key ${unknown}` };
  if (!text(c.task)) return kind('task', 'text');
  if (grader === 'sabotage-proof') {
    if (
      !isObject(c.test) ||
      Object.keys(c.test).sort().join() !== 'file,title' ||
      !safePath(c.test.file) ||
      !text(c.test.title)
    )
      return kind('test', 'an object with file and title');
    if (!pathList(c.testPaths)) return kind('testPaths', 'a list of paths');
    if (
      !isObject(c.sabotage) ||
      Object.keys(c.sabotage).sort().join() !== 'file,find,replace' ||
      !safePath(c.sabotage.file) ||
      !text(c.sabotage.find) ||
      typeof c.sabotage.replace !== 'string'
    )
      return kind('sabotage', 'an object with file, find and replace');
    if (!safePath(c.reference)) return kind('reference', 'a path');
  } else {
    if (typeof c.feature !== 'string' || !/^[A-Za-z0-9-]+$/.test(c.feature))
      return kind('feature', 'text');
    if (grader === 'labelled-verdicts') {
      if (!isObject(c.labels) || !Object.keys(c.labels).length)
        return kind('labels', 'an object of case ids and verdicts');
    } else if (grader === 'skill-steps') {
      if (typeof c.consent !== 'boolean')
        return kind('consent', 'true or false');
      if (!c.consent && c.testPaths !== undefined)
        return { problem: 'case.json: unknown key testPaths' };
      if (c.consent && !pathList(c.testPaths))
        return kind('testPaths', 'a list of paths');
    } else {
      const { planted } = c;
      if (
        !isObject(planted) ||
        Object.keys(planted).sort().join() !== 'axis,words' ||
        !text(planted.axis) ||
        !Array.isArray(planted.words) ||
        !planted.words.length ||
        !planted.words.every(text)
      )
        return kind('planted', 'an object with axis and words');
      if (!whole(c.maxFindings, 1))
        return kind('maxFindings', 'a whole number of at least 1');
      if (!safePath(c.reference)) return kind('reference', 'a path');
    }
  }
  const repo = join(dir, 'repo');
  const stat = lstatSync(repo, { throwIfNoEntry: false });
  const rel = `evals/${suiteName}/${name}/repo`;
  if (stat?.isSymbolicLink()) return { problem: `repo holds a link: ${rel}` };
  if (!stat?.isDirectory()) return { problem: 'no repo folder' };
  const link = filesUnder(root, rel).find((p) =>
    lstatSync(join(root, p)).isSymbolicLink(),
  );
  if (link) return { problem: `repo holds a link: ${link}` };
  return { case: { ...c, name, dir, repo } };
}

/** The anchor problem of each removal whose text is not in the prompt exactly once. */
export function anchorProblems(root, suiteName, suite, removals) {
  const prompt = readFileSync(join(root, suite.prompt), 'utf8');
  return removals
    .filter((r) => prompt.split(r.text).length !== 2)
    .map(
      (r) =>
        `ANCHOR MISSING ${suiteName} ${r.name}: the text is not in ${suite.prompt} exactly once`,
    );
}

/** One sha256 per input of a suite, keys sorted. */
export function stampOf(root, name, config) {
  const stamp = {};
  let prompt;
  try {
    prompt = JSON.parse(
      readFileSync(join(root, 'evals', name, 'suite.json'), 'utf8'),
    )?.prompt;
  } catch {}
  if (promptOk(root, prompt)) {
    const rel = trimSlash(prompt);
    stamp[rel] = sha256(readFileSync(join(root, rel)));
  }
  for (const rel of filesUnder(root, `evals/${name}`))
    stamp[rel] = sha256(bytesOf(join(root, rel)));
  stamp['attest.json#evals'] = sha256(
    JSON.stringify([config.evals?.agent, config.evals?.env ?? []]),
  );
  // Every attest file a run uses, and the lock that decides its dependencies.
  for (const rel of [
    ...ATTEST_FILES,
    'packages/attest-evals',
    'package-lock.json',
  ].flatMap((n) => filesUnder(HERE, n)))
    if (!/(^|\/)(__pycache__|node_modules)\//.test(rel))
      stamp[`attest#${rel}`] = sha256(bytesOf(join(HERE, rel)));
  return Object.fromEntries(
    Object.entries(stamp).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

const RUN_VERDICTS = ['passed', 'failed'];
const runOk = (r) =>
  isObject(r) &&
  RUN_VERDICTS.includes(r.verdict) &&
  (r.reason === null || typeof r.reason === 'string');
const entryOk = (e) =>
  isObject(e) &&
  typeof e.suite === 'string' &&
  isObject(e.stamp) &&
  Object.values(e.stamp).every((v) => /^[0-9a-f]{64}$/.test(v)) &&
  typeof e.model === 'string' &&
  whole(e.runs, 2) &&
  whole(e.pass, 1) &&
  Array.isArray(e.cases) &&
  Array.isArray(e.removals) &&
  [...e.cases, ...e.removals].every(
    (c) =>
      isObject(c) &&
      whole(c.passed, 0) &&
      Array.isArray(c.runs) &&
      c.runs.length === e.runs &&
      c.runs.every(runOk),
  ) &&
  e.cases.every(
    (c) => typeof c.case === 'string' && RUN_VERDICTS.includes(c.verdict),
  ) &&
  e.removals.every(
    (r) =>
      typeof r.removal === 'string' &&
      typeof r.case === 'string' &&
      ['caught', 'survived', 'not run'].includes(r.verdict),
  );

/** sig is the base64 Ed25519 signature of JSON.stringify(suites); key is the private half or the public one. */
export const sigOf = (key, suites) =>
  sign(null, Buffer.from(JSON.stringify(suites)), key).toString('base64');
const verified = (key, body) => {
  try {
    return verify(
      null,
      Buffer.from(JSON.stringify(body.suites)),
      createPublicKey(key),
      Buffer.from(body.sig, 'base64'),
    );
  } catch {
    return false;
  }
};

/**
 * The suites that can be trusted: with the eval key, only those of evals/results.json whose sig verifies;
 * without one, only those of .receipts/evals.json carrying no sig. Anything else holds no suites.
 */
export function readResults(root, key) {
  let body;
  try {
    body = JSON.parse(
      readFileSync(join(root, key ? RESULTS : UNSIGNED), 'utf8'),
    );
  } catch {
    return [];
  }
  if (!isObject(body) || !Array.isArray(body.suites)) return [];
  if (key ? !verified(key, body) : body.sig !== undefined) return [];
  return body.suites;
}

/** The usable entry for a suite: trusted as readResults says and well shaped. */
export const signedEntry = (root, key, name) =>
  readResults(root, key).find((e) => e?.suite === name && entryOk(e));

const EVAL_CODE =
  /^attest#(core\/eval\.mjs$|packages\/attest-evals\/|defaults\/)/;
// What a changed stamp key means for the gate, or null for attest code that only a release needs a new run for.
// A release always changes the version, so no release passes the gate on an old run.
const staleWhat = (key) => {
  if (key === 'attest.json#evals') return 'evals in attest.json';
  if (!key.startsWith('attest#')) return key;
  if (EVAL_CODE.test(key)) return "attest's eval code";
  return ['attest#package.json', 'attest#VERSION'].includes(key)
    ? "attest's version"
    : null;
};

export const failedLine = (suite, c, runs, pass) =>
  `EVAL FAILED ${suite} ${c.case}: ${c.passed} of ${runs} runs passed (needs ${pass})`;
export const survivedLine = (suite, r, runs) =>
  `PROMPT SABOTAGE SURVIVED ${suite} ${r.removal}: ${r.passed} of ${runs} runs passed with the text removed`;
export const notRunLine = (suite, name) =>
  `PROMPT SABOTAGE NOT RUN ${suite} ${name}: run attest eval --sabotage --suite ${suite}`;

/** What the gate says about each suite requireEvals lists: a line per missing, stale or failed result. */
export function evalGateLines(root, config, merge) {
  // The gate holds only the public half, from attest.json; it reads no secret.
  const publicKey = config.evals?.publicKey;
  const key = publicKey !== undefined && {
    key: Buffer.from(String(publicKey), 'base64'),
    format: 'der',
    type: 'spki',
  };
  const say = (line) => (merge ? problem('EVAL', line) : note(line));
  const lines = [];
  for (const name of [...config.requireEvals].sort()) {
    if (!key) {
      lines.push(
        say(`NOT EVALUATED ${name}: attest.json names no evals.publicKey`),
      );
      continue;
    }
    const entry = signedEntry(root, key, name);
    if (!entry) {
      lines.push(
        say(
          `NOT EVALUATED ${name}: no signed eval result; run attest eval --suite ${name}`,
        ),
      );
      continue;
    }
    const now = stampOf(root, name, config);
    const changed = [
      ...new Set([...Object.keys(now), ...Object.keys(entry.stamp)]),
    ]
      .sort()
      .filter((k) => now[k] !== entry.stamp[k]);
    const stale = changed.map(staleWhat).find(Boolean);
    if (stale) {
      lines.push(
        say(
          `STALE EVAL ${name}: ${stale} changed since the eval ran; run attest eval --suite ${name}`,
        ),
      );
      continue;
    }
    if (changed.length)
      lines.push(
        note(
          `EVAL DUE ${name}: attest's code changed since the eval ran; run attest eval --suite ${name} before the next release`,
        ),
      );
    const { suite } = readSuite(root, name);
    for (const c of folders(join(root, 'evals', name))) {
      const got = entry.cases.find((e) => e.case === c);
      if (!got)
        lines.push(
          say(
            `NOT EVALUATED ${name} ${c}: no signed eval result; run attest eval --suite ${name} --case ${c}`,
          ),
        );
      else if (got.verdict !== 'passed')
        lines.push(say(failedLine(name, got, entry.runs, entry.pass)));
    }
    for (const r of [...(suite?.removals ?? [])].sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const got = entry.removals.find((e) => e.removal === r.name);
      if (got?.verdict === 'survived')
        lines.push(say(survivedLine(name, got, entry.runs)));
      else if (got?.verdict !== 'caught')
        lines.push(say(notRunLine(name, r.name)));
    }
  }
  return lines;
}

const parseJson = (body) => {
  try {
    return body === undefined ? undefined : JSON.parse(body);
  } catch {
    return undefined;
  }
};
const stable = (v) =>
  Array.isArray(v)
    ? `[${v.map(stable).join(',')}]`
    : isObject(v)
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);
// What a case asks of the agent's answer: everything in case.json but the task.
const answers = (c) =>
  isObject(c) ? stable({ ...c, task: undefined }) : stable(c);

/** gate --base: every eval loosening since the base commit, one WEAKENED line each. */
export function evalWeakenings(root, git, sha, before, after) {
  const show = (path) => {
    const out = git(root, ['show', `${sha}:${path}`]);
    return out.status === 0 ? out.stdout : undefined;
  };
  const foldersAt = (path) => {
    const out = git(root, ['ls-tree', `${sha}:${path}`]);
    return out.status === 0
      ? out.stdout
          .split('\n')
          .filter((l) => l.split(/\s+/)[1] === 'tree')
          .map((l) => l.slice(l.indexOf('\t') + 1))
          .sort()
      : [];
  };
  const readNow = (path) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), 'utf8')
      : undefined;
  const say = (what) => problem('WEAKENED', `WEAKENED ${what}`);
  const lines = [];
  const required = (c) =>
    Array.isArray(c?.requireEvals)
      ? c.requireEvals.filter((s) => typeof s === 'string')
      : [];
  for (const name of required(before))
    if (!required(after).includes(name))
      lines.push(say(`attest.json: requireEvals dropped ${name}`));
  if (
    before?.evals?.agent !== undefined &&
    stable(before.evals.agent) !== stable(after?.evals?.agent)
  )
    lines.push(say('attest.json: evals.agent changed'));
  // A new key pair signs whatever its holder likes, so adding, dropping or swapping the key is named.
  if (before?.evals?.publicKey !== after?.evals?.publicKey)
    lines.push(say('attest.json: evals.publicKey changed'));
  for (const name of foldersAt('evals')) {
    const was = parseJson(show(`evals/${name}/suite.json`));
    if (!isObject(was)) continue;
    const now = parseJson(readNow(`evals/${name}/suite.json`));
    const s = (what) => lines.push(say(`evals ${name}: ${what}`));
    if (!isObject(now)) {
      s('suite removed');
      continue;
    }
    const num = (v) => (typeof v === 'number' ? v : undefined);
    const [r0, r1, p0, p1] = [
      num(was.runs),
      num(now.runs),
      num(was.pass),
      num(now.pass),
    ];
    if (r0 !== undefined && (r1 === undefined || r1 < r0))
      s(`runs ${r0} to ${r1}`);
    if (p0 !== undefined && (p1 === undefined || p1 < p0))
      s(`pass ${p0} to ${p1}`);
    if (
      r0 !== undefined &&
      p0 !== undefined &&
      r1 !== undefined &&
      p1 !== undefined &&
      r1 - p1 > r0 - p0
    )
      s(`allowed failures ${r0 - p0} to ${r1 - p1}`);
    if (was.model !== now.model) s(`model ${was.model} to ${now.model}`);
    if (was.grader !== now.grader) s(`grader ${was.grader} to ${now.grader}`);
    for (const c of foldersAt(`evals/${name}`)) {
      const caseWas = show(`evals/${name}/${c}/case.json`);
      if (caseWas === undefined) continue;
      const caseNow = readNow(`evals/${name}/${c}/case.json`);
      if (caseNow === undefined) s(`case ${c} removed`);
      else if (answers(parseJson(caseWas)) !== answers(parseJson(caseNow)))
        s(`case ${c} answers changed`);
    }
    const removalsNow = Array.isArray(now.removals) ? now.removals : [];
    for (const r of Array.isArray(was.removals) ? was.removals : []) {
      const match = removalsNow.find((n) => n?.name === r?.name);
      if (!match) s(`removal ${r?.name} removed`);
      else if (match.case !== r.case || match.text !== r.text)
        s(`removal ${r.name} changed`);
    }
  }
  return lines;
}
