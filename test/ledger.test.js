const { spawn, spawnSync } = require('child_process');
const {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { createHash } = require('crypto');
const { gateRepo } = require('./support/gateRepo');
const {
  CLI,
  REPO,
  SPEC_ONLY_TREE,
  copyRuntime,
  git,
  sha1,
  treeOf,
  write,
} = require('./support/repo');

const baseMark = (ref) =>
  createHash('sha256').update(ref).digest('hex').slice(0, 12);

const runtimeHashes = (dir) => {
  const walk = (at, base) =>
    readdirSync(at, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(at, entry.name), `${base}${entry.name}/`)
        : entry.name === 'VERSION'
          ? []
          : [
              [
                `${base}${entry.name}`,
                createHash('sha256')
                  .update(readFileSync(join(at, entry.name)))
                  .digest('hex'),
              ],
            ],
    );
  return Object.fromEntries(walk(dir, ''));
};

const STOP = join(REPO, 'claude', 'hooks', 'attest-stop.mjs');
const VERSION = JSON.parse(
  readFileSync(join(REPO, 'package.json'), 'utf8'),
).version;
const FEATURE = 'prices';
const HOME = 'home.test.ts';
const OTHER = 'other.test.js';
const SPEC = `spec/features/${FEATURE}.json`;
const AT = '2026-12-22T00:00:00.000Z';
const IGNORE = ['.receipts', '/'].join('');
const LEDGER_REL = ['.receipts', 'ledger.jsonl'].join('/');
const FILE = 'ledger.jsonl';
const BRIEF = 'Add tax and the total to every price.';
const TAX = { id: 'tax', ears: 'THE app SHALL add tax' };
const TOTAL = { id: 'total', ears: 'THE app SHALL add the total' };
const FEE = { id: 'fee', ears: 'THE app SHALL add the fee' };

const made = [];
const cache = { dir: undefined };

const temp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const cacheDir = () => {
  if (!cache.dir || !existsSync(cache.dir))
    cache.dir = temp('attest-ledger-cache-');
  return cache.dir;
};

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const fresh = ({ config, axes = [] } = {}) => {
  const repo = gateRepo(config === undefined ? { axes } : { axes, config });
  write(repo.dir, '.gitignore', `${IGNORE}\n`);
  made.push(repo.dir);
  return repo;
};

const loose = () => {
  const dir = temp('attest-ledger-loose-');
  mkdirSync(join(dir, 'spec', 'features'), { recursive: true });
  write(dir, 'spec/hostile-axes.json', '[]');
  return {
    dir,
    writeSpec: (spec, name) => write(dir, `spec/features/${name}`, spec),
  };
};

const specOf = ({
  status = 'building',
  rules = [TAX],
  cases = {},
  ...rest
} = {}) => ({
  feature: FEATURE,
  tier: 'T1',
  status,
  rules,
  cases,
  ...rest,
});

const seen = (id) => `the person sees ${id}`;
const withTests = (id, ...tests) => ({ sees: seen(id), tests });
const quoted = (spec) => ({
  ...spec,
  intent: {
    sources: ['intent/prices/brief.md'],
    quotes: [{ id: 'Q1', source: 'intent/prices/brief.md', text: BRIEF }],
  },
  rules: spec.rules.map((rule) => ({ ...rule, from: ['Q1'] })),
});

const source = (title) =>
  `test('${title}', () => {\n  expect(1).toBe(1);\n});\n`;
const ok = (title) => ({ title });
const bad = (title) => ({ title, status: 'failed', failing: true });
const skipped = (title) => ({ title, status: 'skipped' });

const ledgerPath = (dir) => join(dir, '.receipts', FILE);
const rawLedger = (dir) => {
  const path = ledgerPath(dir);
  return statSync(path, { throwIfNoEntry: false })?.isFile()
    ? readFileSync(path, 'utf8')
    : '';
};
const lineCount = (dir) =>
  rawLedger(dir)
    .split('\n')
    .filter((text) => text.trim() !== '').length;
const ledgerLines = (dir) =>
  rawLedger(dir)
    .split('\n')
    .filter((text) => text.trim() !== '')
    .map((text) => JSON.parse(text));

const restOf = ({ at, attest, ...rest }) => rest;
const entry = (kind, code, feature, id, extra = {}) => ({
  kind,
  code,
  feature,
  id,
  ...extra,
});
const stored = (item) => ({ at: AT, attest: VERSION, ...item });

const writeReceipt = (repo, file, tests) => {
  const path = join(repo.dir, '.receipts', 'receipts.json');
  const all = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : { files: {} };
  all.files[file] = {
    sha1: sha1(readFileSync(join(repo.dir, file))),
    tree: treeOf(repo.dir, SPEC_ONLY_TREE),
    attest: VERSION,
    tests: tests.map((test) => ({
      ancestors: [],
      status: 'passed',
      failing: false,
      assertions: 1,
      layers: [],
      ...test,
    })),
  };
  mkdirSync(join(repo.dir, '.receipts'), { recursive: true });
  writeFileSync(path, JSON.stringify(all));
};

const ranAll = (repo, runs) => {
  for (const { file, source: text } of runs) {
    write(repo.dir, file, text);
    git(repo.dir, 'add', '--', file);
  }
  for (const { file, tests } of runs) writeReceipt(repo, file, tests);
};

const ranOne = (repo, file, text, tests) =>
  ranAll(repo, [{ file, source: text, tests }]);

const commit = (dir, message = 'base') => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', message);
};

const cliEnv = (extra = {}) => ({
  ...process.env,
  ATTEST_LEDGER: undefined,
  ATTEST_GUARD: undefined,
  ...extra,
});

const command = (args, { cwd, env } = {}) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    env: env ?? cliEnv(),
  });

const gateWith = (repo, flags, env) => {
  const raw = rawLedger(repo.dir);
  const before = lineCount(repo.dir);
  const from = new Date().toISOString();
  const out = command(['gate', ...flags, '--root', repo.dir], { env });
  return {
    ...out,
    raw,
    before,
    from,
    to: new Date().toISOString(),
    printed: out.stdout.split('\n').filter((text) => text.trim() !== ''),
  };
};

const gateRun = (repo, ...flags) => gateWith(repo, flags, cliEnv());
const gateOff = (repo, ...flags) =>
  gateWith(repo, flags, cliEnv({ ATTEST_LEDGER: 'off' }));
const attest = (repo, ...args) => command([...args, '--root', repo.dir]);

const stopRun = (
  repo,
  { input = {}, env = {}, script = STOP, args = [] } = {},
) => {
  const raw = rawLedger(repo.dir);
  const before = lineCount(repo.dir);
  const from = new Date().toISOString();
  const out = spawnSync(process.execPath, [script, ...args], {
    input: JSON.stringify({ hook_event_name: 'Stop', cwd: repo.dir, ...input }),
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...cliEnv({
        ATTEST_CLI: CLI,
        CLAUDE_PROJECT_DIR: repo.dir,
        XDG_CACHE_HOME: cacheDir(),
      }),
      ...env,
    },
  });
  return {
    ...out,
    raw,
    before,
    from,
    to: new Date().toISOString(),
    output: out.stdout ? JSON.parse(out.stdout) : null,
  };
};

const expectLedger = (dir, run, expected) => {
  const lines = ledgerLines(dir);
  expect(lines.map(restOf)).toEqual(expected);
  for (const line of lines) expect(line.attest).toBe(VERSION);
  for (const line of lines.slice(run.before)) {
    expect(line.at).toBe(new Date(line.at).toISOString());
    expect(line.at >= run.from).toBe(true);
    expect(line.at <= run.to).toBe(true);
  }
};

const expectUnchanged = (dir, raw) => expect(rawLedger(dir)).toBe(raw);

const SHAPE = {
  open: ['at', 'attest', 'code', 'feature', 'id', 'kind'],
  closed: ['at', 'attest', 'code', 'feature', 'id', 'kind'],
  claim: ['at', 'attest', 'kind', 'outcome'],
};

const expectLineShape = (line) => {
  const allowed = (keys) =>
    Object.keys(line).every((key) => keys.includes(key));
  const has = (keys) => keys.every((key) => key in line);
  if (line.kind === 'closed')
    expect(Object.keys(line).sort()).toEqual(SHAPE.closed);
  else if (line.kind === 'open') {
    expect(allowed([...SHAPE.open, 'merge', 'base'])).toBe(true);
    expect(has(SHAPE.open)).toBe(true);
  } else if (line.kind === 'claim') {
    expect(allowed([...SHAPE.claim, 'problems', 'checked'])).toBe(true);
    expect(has(SHAPE.claim)).toBe(true);
  }
};

describe('the ledger records every refusal, fix and done claim', () => {
  it('[R:open] a new problem gets one open line, merge and base marked, and a repeat run writes nothing', () => {
    const repo = fresh();
    ranAll(repo, [
      {
        file: HOME,
        source: source('a passing test'),
        tests: [ok('a passing test')],
      },
    ]);
    repo.writeSpec(specOf({ rules: [TAX, TOTAL], cases: {} }));

    const first = gateRun(repo);
    expect(first.status).toBe(1);
    expect(first.printed).toEqual([
      'UNCOVERED prices R:tax',
      'UNCOVERED prices R:total',
    ]);
    const openTax = entry('open', 'UNCOVERED', FEATURE, 'R:tax');
    const openTotal = entry('open', 'UNCOVERED', FEATURE, 'R:total');
    expectLedger(repo.dir, first, [openTax, openTotal]);

    const rawFirst = rawLedger(repo.dir);
    const again = gateRun(repo);
    expect(again.printed).toEqual(first.printed);
    expectUnchanged(repo.dir, rawFirst);

    const doubled = fresh();
    ranAll(doubled, [
      {
        file: HOME,
        source: source('one and two'),
        tests: [bad('one'), bad('two')],
      },
    ]);
    doubled.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: {
          'R:total': withTests('R:total', `${HOME} > one`, `${HOME} > two`),
        },
      }),
    );
    const twoTests = gateRun(doubled);
    expect(twoTests.status).toBe(1);
    expect(twoTests.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > one`,
      `FAILED TEST prices R:total ${HOME} > two`,
    ]);
    const openFailed = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    expectLedger(doubled.dir, twoTests, [openFailed]);

    const merged = gateRun(repo, '--merge');
    expect(merged.status).toBe(1);
    expect(merged.printed).toEqual([
      'UNCOVERED prices R:tax',
      'UNCOVERED prices R:total',
      'NOT DONE prices: a merge needs every spec done or still grilling',
    ]);
    expectLedger(repo.dir, merged, [
      openTax,
      openTotal,
      entry('open', 'NOT DONE', FEATURE, null, { merge: true }),
    ]);

    const base = fresh();
    base.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    write(base.dir, HOME, source('tax'));
    commit(base.dir);
    ranAll(base, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    base.writeSpec(
      specOf({
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax to every price' }],
        cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
      }),
    );
    const weakened = gateRun(base, '--base', 'main');
    expect(weakened.status).toBe(1);
    expect(weakened.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      'WEAKENED prices R:tax: rule text changed',
    ]);
    expectLedger(base.dir, weakened, [
      entry('open', 'WEAKENED', FEATURE, 'R:tax', { base: baseMark('main') }),
    ]);
  });

  it('[R:closed] a fixed problem gets its closed line on a full run, and only when nothing of that feature, case or code is left', () => {
    const repo = fresh();
    ranAll(repo, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
    ]);
    let current = specOf({
      rules: [TAX, TOTAL],
      cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
    });
    repo.writeSpec(current, 'prices.json');

    const openTax = entry('open', 'UNCOVERED', FEATURE, 'R:tax');
    const openFailed = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    const closedFailed = entry('closed', 'FAILED TEST', FEATURE, 'R:total');
    const closedTax = entry('closed', 'UNCOVERED', FEATURE, 'R:tax');

    const first = gateRun(repo);
    expect(first.status).toBe(1);
    expect(first.printed).toEqual([
      'UNCOVERED prices R:tax',
      `FAILED TEST prices R:total ${HOME} > total`,
    ]);
    expectLedger(repo.dir, first, [openTax, openFailed]);

    ranOne(repo, HOME, source('total'), [ok('total')]);
    const fixed = gateRun(repo);
    expect(fixed.printed).toEqual(['UNCOVERED prices R:tax']);
    expectLedger(repo.dir, fixed, [openTax, openFailed, closedFailed]);

    current = {
      ...current,
      cases: { ...current.cases, 'R:tax': withTests('R:tax', `${HOME} > tax`) },
    };
    repo.writeSpec(current, 'prices.json');
    ranOne(repo, HOME, source('total and tax'), [ok('total'), ok('tax')]);
    const covered = gateRun(repo);
    expect(covered.status).toBe(0);
    expect(covered.printed).toEqual(['prices: 2 cases covered, 0 waived']);
    expectLedger(repo.dir, covered, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
    ]);

    const rawCovered = rawLedger(repo.dir);
    const quiet = gateRun(repo);
    expect(quiet.printed).toEqual(covered.printed);
    expectUnchanged(repo.dir, rawCovered);

    ranOne(repo, HOME, source('total and tax'), [bad('total'), ok('tax')]);
    const red = gateRun(repo);
    expect(red.printed).toEqual([`FAILED TEST prices R:total ${HOME} > total`]);
    expectLedger(repo.dir, red, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
    ]);

    ranOne(repo, HOME, source('total and tax'), [skipped('total'), ok('tax')]);
    const skip = gateRun(repo);
    expect(skip.printed).toEqual([
      `SKIPPED TEST prices R:total ${HOME} > total`,
    ]);
    const openSkipped = entry('open', 'SKIPPED TEST', FEATURE, 'R:total');
    expectLedger(repo.dir, skip, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
      openSkipped,
    ]);

    write(repo.dir, 'intent/prices/brief.md', `${BRIEF}\n`);
    current = quoted(current);
    repo.writeSpec(current, 'prices.json');
    const notApproved = gateRun(repo);
    expect(notApproved.printed).toEqual([
      'NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json',
      `SKIPPED TEST prices R:total ${HOME} > total`,
    ]);
    const openApproval = entry('open', 'NOT APPROVED', FEATURE, null);
    expectLedger(repo.dir, notApproved, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
      openSkipped,
      openApproval,
    ]);

    expect(attest(repo, 'approve', SPEC, '--by', 'Sam').status).toBe(0);
    const rawApproved = rawLedger(repo.dir);
    const approved = gateRun(repo);
    expect(approved.printed).toEqual([
      `SKIPPED TEST prices R:total ${HOME} > total`,
    ]);
    expectUnchanged(repo.dir, rawApproved);

    ranOne(repo, HOME, source('total and tax'), [ok('total'), ok('tax')]);
    const allPass = gateRun(repo);
    expect(allPass.status).toBe(0);
    expect(allPass.printed).toEqual([
      'prices: 2 cases covered, 0 waived',
      'verified against 1 human-approved spec',
    ]);
    const closedSkipped = entry('closed', 'SKIPPED TEST', FEATURE, 'R:total');
    const closedApproval = entry('closed', 'NOT APPROVED', FEATURE, null);
    expectLedger(repo.dir, allPass, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
      openSkipped,
      openApproval,
      closedFailed,
      closedSkipped,
      closedApproval,
    ]);

    write(repo.dir, 'attest.json', JSON.stringify({ requireJudge: ['ghost'] }));
    const unknown = gateRun(repo);
    expect(unknown.printed).toEqual([
      'prices: 2 cases covered, 0 waived',
      'UNKNOWN NAME requireJudge ghost: no tier T1 to T4 and no spec has this feature, so it requires nothing',
    ]);
    const openUnknown = entry('open', 'UNKNOWN NAME', null, null);
    expectLedger(repo.dir, unknown, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
      openSkipped,
      openApproval,
      closedFailed,
      closedSkipped,
      closedApproval,
      openUnknown,
    ]);

    ranOne(repo, HOME, source('total and tax'), [bad('total'), ok('tax')]);
    const redAgain = gateRun(repo);
    expect(redAgain.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > total`,
      'UNKNOWN NAME requireJudge ghost: no tier T1 to T4 and no spec has this feature, so it requires nothing',
    ]);
    expectLedger(repo.dir, redAgain, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
      openSkipped,
      openApproval,
      closedFailed,
      closedSkipped,
      closedApproval,
      openUnknown,
      openFailed,
    ]);

    write(repo.dir, 'attest.json', '{}');
    const known = gateRun(repo);
    expect(known.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > total`,
    ]);
    expectLedger(repo.dir, known, [
      openTax,
      openFailed,
      closedFailed,
      closedTax,
      openFailed,
      openSkipped,
      openApproval,
      closedFailed,
      closedSkipped,
      closedApproval,
      openUnknown,
      openFailed,
      entry('closed', 'UNKNOWN NAME', null, null),
    ]);

    const doc = readFileSync(join(REPO, 'docs', 'commands.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## The ledger'));
    for (const sentence of [
      `\`gate\` and the stop hook keep a record in \`${LEDGER_REL}\`, one JSON object on each line.`,
      'It shows what attest refused, when each problem was fixed, and how often an agent said it was done too early.',
      'A full run no longer reports a problem on that case, or on that feature when the line names no case.',
      '`ATTEST_LEDGER=off` stops all writes.',
      `If you delete \`${IGNORE}\`, you delete the ledger too.`,
    ])
      expect(section).toContain(sentence);
  });

  it('[R:not-full] a run that could not judge everything closes nothing, and a typo writes nothing', () => {
    const partial = fresh();
    ranAll(partial, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
      { file: OTHER, source: source('other'), tests: [ok('other')] },
    ]);
    partial.writeSpec(
      specOf({
        rules: [TOTAL, { id: 'other', ears: 'THE app SHALL add other' }],
        cases: {
          'R:total': withTests('R:total', `${HOME} > total`),
          'R:other': withTests('R:other', `${OTHER} > other`),
        },
      }),
    );
    const openFailed = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    const openNotRun = entry('open', 'NOT RUN', FEATURE, 'R:other');

    const first = gateRun(partial);
    expect(first.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > total`,
    ]);
    expectLedger(partial.dir, first, [openFailed]);

    write(partial.dir, OTHER, source('other, edited'));
    git(partial.dir, 'add', '--', OTHER);
    ranOne(partial, HOME, source('total'), [ok('total')]);
    const partialRun = gateRun(partial);
    expect(partialRun.status).toBe(1);
    expect(partialRun.printed).toEqual([
      `NOT RUN prices R:other ${OTHER} > other: run npm test`,
    ]);
    expectLedger(partial.dir, partialRun, [openFailed, openNotRun]);

    ranOne(partial, OTHER, source('other, edited'), [ok('other')]);
    const full = gateRun(partial);
    expect(full.status).toBe(0);
    expect(full.printed).toEqual(['prices: 2 cases covered, 0 waived']);
    expectLedger(partial.dir, full, [
      openFailed,
      openNotRun,
      entry('closed', 'FAILED TEST', FEATURE, 'R:total'),
      entry('closed', 'NOT RUN', FEATURE, 'R:other'),
    ]);

    const invalid = fresh();
    ranAll(invalid, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
    ]);
    invalid.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    gateRun(invalid);
    ranOne(invalid, HOME, source('total'), [ok('total')]);
    write(invalid.dir, 'spec/features/broken.json', 'not json');
    const broken = gateRun(invalid);
    expect(broken.status).toBe(1);
    expect(broken.printed).toEqual([
      'INVALID spec/features/broken.json: not JSON',
      'prices: 1 cases covered, 0 waived',
    ]);
    const openInvalid = entry('open', 'INVALID', null, null);
    expectLedger(invalid.dir, broken, [openFailed, openInvalid]);
    rmSync(join(invalid.dir, 'spec', 'features', 'broken.json'));
    const healed = gateRun(invalid);
    expect(healed.status).toBe(0);
    expectLedger(invalid.dir, healed, [
      openFailed,
      openInvalid,
      entry('closed', 'FAILED TEST', FEATURE, 'R:total'),
      entry('closed', 'INVALID', null, null),
    ]);

    const merged = fresh();
    ranAll(merged, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    const passing = specOf({
      cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
    });
    merged.writeSpec(passing);
    const mergeRun = gateRun(merged, '--merge');
    expect(mergeRun.status).toBe(1);
    expect(mergeRun.printed).toEqual([
      'NOT DONE prices: a merge needs every spec done or still grilling',
    ]);
    const openNotDone = entry('open', 'NOT DONE', FEATURE, null, {
      merge: true,
    });
    expectLedger(merged.dir, mergeRun, [openNotDone]);

    const rawMerged = rawLedger(merged.dir);
    const plain = gateRun(merged);
    expect(plain.status).toBe(0);
    expect(plain.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectUnchanged(merged.dir, rawMerged);
    const again = gateRun(merged, '--merge');
    expect(again.printed).toEqual(mergeRun.printed);
    expectUnchanged(merged.dir, rawMerged);
    merged.writeSpec({ ...passing, status: 'done' });
    const doneMerge = gateRun(merged, '--merge');
    expect(doneMerge.status).toBe(0);
    expectLedger(merged.dir, doneMerge, [
      openNotDone,
      entry('closed', 'NOT DONE', FEATURE, null),
    ]);

    const base = fresh();
    base.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    write(base.dir, HOME, source('tax'));
    commit(base.dir);
    ranAll(base, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    const stable = specOf({
      cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
    });
    base.writeSpec({
      ...stable,
      rules: [{ id: 'tax', ears: 'THE app SHALL add tax to every price' }],
    });
    const opened = gateRun(base, '--base', 'main');
    expect(opened.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      'WEAKENED prices R:tax: rule text changed',
    ]);
    const openWeakened = entry('open', 'WEAKENED', FEATURE, 'R:tax', {
      base: baseMark('main'),
    });
    expectLedger(base.dir, opened, [openWeakened]);

    const rawBase = rawLedger(base.dir);
    const plainBase = gateRun(base);
    expect(plainBase.status).toBe(0);
    expectUnchanged(base.dir, rawBase);
    const unknownRef = gateRun(base, '--base', 'nope');
    expect(unknownRef.status).toBe(1);
    expect(unknownRef.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      'BASE FAILED nope: git does not know it; fetch it, never skip the check',
    ]);
    const openBase = entry('open', 'BASE FAILED', null, null);
    expectLedger(base.dir, unknownRef, [openWeakened, openBase]);
    base.writeSpec(stable);
    const undone = gateRun(base, '--base', 'main');
    expect(undone.status).toBe(0);
    expect(undone.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(base.dir, undone, [
      openWeakened,
      openBase,
      entry('closed', 'WEAKENED', FEATURE, 'R:tax'),
      entry('closed', 'BASE FAILED', null, null),
    ]);

    const grilling = fresh();
    ranAll(grilling, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    grilling.writeSpec(specOf({ rules: [TAX], cases: {} }));
    commit(grilling.dir);
    const uncovered = gateRun(grilling);
    expect(uncovered.printed).toEqual(['UNCOVERED prices R:tax']);
    const openTax = entry('open', 'UNCOVERED', FEATURE, 'R:tax');
    expectLedger(grilling.dir, uncovered, [openTax]);
    const rawGrilling = rawLedger(grilling.dir);
    grilling.writeSpec(specOf({ status: 'grilling', rules: [TAX], cases: {} }));
    const grill = gateRun(grilling);
    expect(grill.status).toBe(0);
    expect(grill.printed).toEqual([
      'prices: grilling, 1 cases, 1 without a test',
    ]);
    expectUnchanged(grilling.dir, rawGrilling);
    rmSync(join(grilling.dir, 'spec', 'features'), { recursive: true });
    const gone = gateRun(grilling);
    expect(gone.printed).toEqual(['no specs in spec/features']);
    expectUnchanged(grilling.dir, rawGrilling);
    const goneBase = gateRun(grilling, '--base', 'main');
    const openRemoved = entry('open', 'WEAKENED', FEATURE, null, {
      base: baseMark('main'),
    });
    expectLedger(grilling.dir, goneBase, [openTax, openRemoved]);

    const openedByBase = fresh();
    ranAll(openedByBase, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    openedByBase.writeSpec(specOf({ rules: [TAX], cases: {} }));
    commit(openedByBase.dir);
    const viaBase = gateRun(openedByBase, '--base', 'main');
    expect(viaBase.printed).toEqual(['UNCOVERED prices R:tax']);
    const openTaxBase = entry('open', 'UNCOVERED', FEATURE, 'R:tax');
    expectLedger(openedByBase.dir, viaBase, [openTaxBase]);
    openedByBase.writeSpec(
      specOf({ status: 'grilling', rules: [TAX], cases: {} }),
    );
    const grillBase = gateRun(openedByBase, '--base', 'main');
    expect(grillBase.printed).toEqual([
      'prices: grilling, 1 cases, 1 without a test',
      'WEAKENED prices: status building -> grilling',
    ]);
    expectLedger(openedByBase.dir, grillBase, [
      openTaxBase,
      entry('open', 'WEAKENED', FEATURE, null, { base: baseMark('main') }),
    ]);

    const removed = fresh();
    ranAll(removed, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    removed.writeSpec(specOf({ rules: [TAX], cases: {} }));
    expectLedger(removed.dir, gateRun(removed), [openTax]);
    const rawRemoved = rawLedger(removed.dir);
    removed.writeSpec(specOf({ rules: [], cases: {} }));
    const noRule = gateRun(removed);
    expect(noRule.status).toBe(0);
    expect(noRule.printed).toEqual(['prices: 0 cases covered, 0 waived']);
    expectUnchanged(removed.dir, rawRemoved);

    const accepted = fresh();
    accepted.writeSpec(
      specOf({
        rules: [TAX, TOTAL],
        cases: {
          'R:tax': withTests('R:tax', `${HOME} > tax`),
          'R:total': withTests('R:total', `${HOME} > tax`),
        },
      }),
    );
    write(accepted.dir, HOME, source('tax'));
    commit(accepted.dir);
    ranAll(accepted, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    accepted.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > tax`) },
      }),
    );
    const caseGone = gateRun(accepted, '--base', 'main');
    expect(caseGone.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      'WEAKENED prices R:tax: case removed',
    ]);
    const openCase = entry('open', 'WEAKENED', FEATURE, 'R:tax', {
      base: baseMark('main'),
    });
    expectLedger(accepted.dir, caseGone, [openCase]);

    const WHY = 'the case moved to a new spec';
    write(
      accepted.dir,
      'spec/weakened.json',
      JSON.stringify({
        accepted: [{ line: 'WEAKENED prices R:tax: case removed', why: WHY }],
      }),
    );
    const stillNew = gateRun(accepted, '--base', 'main');
    expect(stillNew.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      `accepted: WEAKENED prices R:tax: case removed (${WHY})`,
      `NEW ACCEPTANCE WEAKENED prices R:tax: case removed: ${WHY}; a person approves this by adding the attest-weakening-approved label`,
    ]);
    const openAcceptance = entry('open', 'NEW ACCEPTANCE', null, null, {
      base: baseMark('main'),
    });
    expectLedger(accepted.dir, stillNew, [
      openCase,
      openAcceptance,
      entry('closed', 'WEAKENED', FEATURE, 'R:tax'),
    ]);
    const rawAcceptance = rawLedger(accepted.dir);
    const approveRun = gateRun(accepted, '--base', 'main', '--accept-new');
    expect(approveRun.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      `accepted: WEAKENED prices R:tax: case removed (${WHY})`,
    ]);
    expectLedger(accepted.dir, approveRun, [
      openCase,
      openAcceptance,
      entry('closed', 'WEAKENED', FEATURE, 'R:tax'),
      entry('closed', 'NEW ACCEPTANCE', null, null),
    ]);

    const typo = fresh();
    ranAll(typo, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
    ]);
    typo.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    gateRun(typo);
    ranOne(typo, HOME, source('total'), [ok('total')]);
    const rawTypo = rawLedger(typo.dir);
    const mistyped = gateRun(typo, '--mrege');
    expect(mistyped.status).toBe(1);
    expect(mistyped.printed[0]).toBe('UNKNOWN OPTION --mrege for gate');
    expectUnchanged(typo.dir, rawTypo);
  });

  it('[R:claim] a stop is sent back with the problems it was shown, or let stop, one claim line each time', () => {
    const blocked = fresh({ config: {} });
    blocked.writeSpec(
      specOf({
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
        cases: {},
      }),
    );
    const first = stopRun(blocked);
    expect(first.output).toEqual({
      decision: 'block',
      reason:
        'The attest gate fails, so the work is not done:\nUNCOVERED prices R:tax\nNext:\n- prices: write a test for R:tax that checks what the person sees: what the spec says\nDo these, then stop again. Never weaken a spec, waiver, test or attest.json to pass.',
    });
    expectLedger(blocked.dir, first, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      {
        kind: 'claim',
        outcome: 'sent back',
        problems: [{ code: 'UNCOVERED', feature: FEATURE, id: 'R:tax' }],
      },
    ]);

    const repeated = stopRun(blocked, { input: { stop_hook_active: true } });
    expect(repeated.stdout).toBe('');
    expectLedger(blocked.dir, repeated, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      {
        kind: 'claim',
        outcome: 'sent back',
        problems: [{ code: 'UNCOVERED', feature: FEATURE, id: 'R:tax' }],
      },
      { kind: 'claim', outcome: 'let stop', checked: false },
    ]);

    const empty = fresh({ config: {} });
    const nothing = stopRun(empty);
    expect(nothing.stdout).toBe('');
    expectLedger(empty.dir, nothing, [{ kind: 'claim', outcome: 'let stop' }]);

    const waiting = fresh({ config: {} });
    write(waiting.dir, 'intent/prices/brief.md', `${BRIEF}\n`);
    waiting.writeSpec(
      quoted(
        specOf({
          cases: { 'R:tax': { sees: seen('R:tax') } },
        }),
      ),
    );
    const ask = stopRun(waiting);
    expect(ask.stdout).toBe('');
    expectLedger(waiting.dir, ask, [
      entry('open', 'NOT APPROVED', FEATURE, null),
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      { kind: 'claim', outcome: 'let stop' },
    ]);

    const grilling = fresh({ config: {} });
    grilling.writeSpec(specOf({ status: 'grilling', rules: [TAX] }));
    const stepLeft = stopRun(grilling);
    expect(stepLeft.output.decision).toBe('block');
    expect(stepLeft.output.reason).toContain('The work is not done yet.');
    expectLedger(grilling.dir, stepLeft, [
      { kind: 'claim', outcome: 'sent back', problems: [] },
    ]);

    const guarded = fresh({ config: {} });
    guarded.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const guardOff = stopRun(guarded, { env: { ATTEST_GUARD: 'off' } });
    expect(guardOff.stdout).toBe('');
    expect(existsSync(ledgerPath(guarded.dir))).toBe(false);

    const unenrolled = fresh();
    const notEnrolled = stopRun(unenrolled, { args: ['--plugin'] });
    expect(notEnrolled.stdout).toBe('');
    expect(existsSync(ledgerPath(unenrolled.dir))).toBe(false);

    const plugin = fresh({ config: {} });
    const one = stopRun(plugin, { args: ['--plugin'] });
    const two = stopRun(plugin, { args: ['--plugin'] });
    expect(one.stdout).toBe('');
    expect(two.stdout).toBe('');
    expectLedger(plugin.dir, two, [
      { kind: 'claim', outcome: 'let stop' },
      { kind: 'claim', outcome: 'let stop' },
    ]);

    const vendored = fresh({ config: {} });
    copyRuntime(join(vendored.dir, 'tools', 'attest'));
    write(
      vendored.dir,
      'tools/attest/package.json',
      readFileSync(join(REPO, 'package.json')),
    );
    write(
      vendored.dir,
      'tools/attest/VERSION',
      JSON.stringify({ tag: `v${VERSION}`, files: {} }),
    );
    mkdirSync(join(vendored.dir, '.claude', 'hooks'), { recursive: true });
    cpSync(STOP, join(vendored.dir, '.claude', 'hooks', 'attest-stop.mjs'));
    commit(vendored.dir);
    const silent = stopRun(vendored, { args: ['--plugin'] });
    expect(silent.stdout).toBe('');
    expect(existsSync(ledgerPath(vendored.dir))).toBe(false);
    const copied = stopRun(vendored, {
      script: join(vendored.dir, '.claude', 'hooks', 'attest-stop.mjs'),
      env: { ATTEST_CLI: undefined },
    });
    expect(copied.stdout).toBe('');
    expectLedger(vendored.dir, copied, [
      entry('open', 'TAMPERED', null, null),
      { kind: 'claim', outcome: 'let stop' },
    ]);

    const broken = fresh();
    write(broken.dir, 'attest.json', '{ not json');
    const block = stopRun(broken);
    expect(block.output.decision).toBe('block');
    expect(block.output.reason.startsWith('attest next did not answer (')).toBe(
      true,
    );
    expectLedger(broken.dir, block, [
      { kind: 'claim', outcome: 'sent back', checked: false },
    ]);
  });

  it('[R:names-only] the ledger holds codes, feature names and case ids only, never a test title, path or sentence', () => {
    const TITLE = 'sums the tax on a receipt';
    const SENTENCE = 'R:this case key is a sentence';
    const named = fresh();
    write(named.dir, 'test/prices.test.js', source('not linked to any id'));
    write(named.dir, OTHER, source(TITLE));
    const base = {
      feature: FEATURE,
      tier: 'T1',
      status: 'building',
      rules: [TAX, TOTAL],
      testFiles: ['test/prices.test.js'],
      cases: {
        'R:total': withTests('R:total', `${OTHER} > ${TITLE}`),
        [SENTENCE]: { sees: seen(SENTENCE) },
      },
    };
    named.writeSpec(base);
    write(named.dir, 'attest.json', '{}');
    commit(named.dir);
    ranAll(named, [
      { file: OTHER, source: source(TITLE), tests: [bad(TITLE)] },
    ]);
    write(named.dir, 'spec/approvals/prices.json', '{}');
    named.writeSpec({
      ...base,
      rules: [
        { id: 'tax', ears: 'THE app SHALL add tax to every price' },
        TOTAL,
      ],
    });

    const notRun = entry('open', 'NOT RUN', FEATURE, null);
    const openFailed = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    const openStale = entry('open', 'STALE', FEATURE, null);
    const openWeakened = entry('open', 'WEAKENED', FEATURE, 'R:tax', {
      base: baseMark('main'),
    });
    const openApproval = entry('open', 'NEW APPROVAL', FEATURE, null, {
      base: baseMark('main'),
    });

    const first = gateRun(named, '--base', 'main');
    expect(first.status).toBe(1);
    expect(first.printed).toEqual([
      'NOT RUN prices test/prices.test.js: run npm test',
      `FAILED TEST prices R:total ${OTHER} > ${TITLE}`,
      `STALE prices ${SENTENCE} is not a case of this spec`,
      'WEAKENED prices R:tax: rule text changed',
      'NEW APPROVAL prices: spec/approvals/prices.json added; a person approves this by adding the attest-weakening-approved label',
    ]);
    expectLedger(named.dir, first, [
      notRun,
      openFailed,
      openStale,
      openWeakened,
      openApproval,
    ]);

    const rawNamed = rawLedger(named.dir);
    const repeated = gateRun(named, '--base', 'main');
    expect(repeated.printed).toEqual(first.printed);
    expectUnchanged(named.dir, rawNamed);

    const claim = stopRun(named);
    expectLedger(named.dir, claim, [
      notRun,
      openFailed,
      openStale,
      openWeakened,
      openApproval,
      {
        kind: 'claim',
        outcome: 'sent back',
        problems: [
          { code: 'NOT RUN', feature: FEATURE, id: null },
          { code: 'FAILED TEST', feature: FEATURE, id: 'R:total' },
          { code: 'STALE', feature: FEATURE, id: null },
        ],
      },
    ]);

    const forbidden = [
      TITLE,
      OTHER,
      'test/prices.test.js',
      'this case key is a sentence',
      TOTAL.ears,
      'the person sees',
      'spec/approvals/prices.json',
      'WEAKENED prices R:tax',
    ];
    for (const line of ledgerLines(named.dir)) {
      expectLineShape(line);
      const text = JSON.stringify(line);
      for (const part of forbidden) expect(text.includes(part)).toBe(false);
    }
    for (const line of ledgerLines(named.dir))
      if (line.kind === 'open' && line.code === 'NEW APPROVAL') {
        expect(line.feature).toBe(FEATURE);
        expect(line.id).toBe(null);
      }

    const slash = fresh();
    ranAll(slash, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    slash.writeSpec(
      specOf({
        rules: [TAX],
        cases: { 'prices.test.js': { sees: seen('prices.test.js') } },
      }),
    );
    const staleKey = gateRun(slash);
    expect(staleKey.printed).toEqual([
      'UNCOVERED prices R:tax',
      'STALE prices prices.test.js is not a case of this spec',
    ]);
    expectLedger(slash.dir, staleKey, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      entry('open', 'STALE', FEATURE, null),
    ]);
    const rawSlash = rawLedger(slash.dir);
    const staleAgain = gateRun(slash);
    expect(staleAgain.printed).toEqual(staleKey.printed);
    expectUnchanged(slash.dir, rawSlash);
  });

  it('[R:off] with the ledger off, the gate and the hook say the same and write nothing', () => {
    const onGate = fresh();
    onGate.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const offGate = fresh();
    offGate.writeSpec(specOf({ rules: [TAX], cases: {} }));

    const on = gateRun(onGate);
    expect(on.status).toBe(1);
    expect(on.printed).toEqual(['UNCOVERED prices R:tax']);
    expectLedger(onGate.dir, on, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
    ]);
    const off = gateOff(offGate);
    expect({ status: off.status, stdout: off.stdout }).toEqual({
      status: on.status,
      stdout: on.stdout,
    });
    expect(existsSync(join(offGate.dir, '.receipts'))).toBe(false);

    const onStop = fresh({ config: {} });
    onStop.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const offStop = fresh({ config: {} });
    offStop.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const blocked = stopRun(onStop);
    expect(blocked.output.decision).toBe('block');
    const silent = stopRun(offStop, { env: { ATTEST_LEDGER: 'off' } });
    expect(silent.stdout).toBe(blocked.stdout);
    expect(existsSync(join(offStop.dir, '.receipts'))).toBe(false);

    const kept = fresh({ config: {} });
    kept.writeSpec(specOf({ rules: [TAX], cases: {} }));
    gateRun(kept);
    const rawKept = rawLedger(kept.dir);
    expect(rawKept).not.toBe('');
    const keptGate = gateOff(kept);
    expect(keptGate.printed).toEqual(['UNCOVERED prices R:tax']);
    expectUnchanged(kept.dir, rawKept);
    stopRun(kept, { env: { ATTEST_LEDGER: 'off' } });
    expectUnchanged(kept.dir, rawKept);
  });

  it('[R:never-committed] the ledger appears only where git ignores it, and a tracked or unignored file is left alone', () => {
    const plain = gateRepo({ axes: [] });
    made.push(plain.dir);
    plain.writeSpec(specOf({ rules: [TAX], cases: {} }));
    write(plain.dir, 'attest.json', '{}');
    commit(plain.dir);
    const gate = gateRun(plain);
    expect(gate.status).toBe(1);
    expect(gate.printed).toEqual(['UNCOVERED prices R:tax']);
    expect(gate.stderr).toBe('');
    const hook = stopRun(plain);
    expect(hook.output.decision).toBe('block');
    expect(hook.stderr).toBe('');
    expect(existsSync(ledgerPath(plain.dir))).toBe(false);
    expect(git(plain.dir, 'status', '--porcelain')).toBe('');

    const tracked = fresh();
    tracked.writeSpec(specOf({ rules: [TAX, TOTAL], cases: {} }));
    ranAll(tracked, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    writeFileSync(
      ledgerPath(tracked.dir),
      `${JSON.stringify(stored(entry('open', 'UNCOVERED', FEATURE, 'R:tax')))}\n`,
    );
    git(tracked.dir, 'add', '-f', '--', LEDGER_REL);
    expect(git(tracked.dir, 'ls-files', '--', LEDGER_REL)).toBe(LEDGER_REL);
    const rawTracked = rawLedger(tracked.dir);
    const trackedRun = gateRun(tracked);
    expect(trackedRun.status).toBe(1);
    expect(trackedRun.stderr).toBe('');
    expectUnchanged(tracked.dir, rawTracked);

    const folder = loose();
    folder.writeSpec(
      JSON.stringify(specOf({ rules: [TAX], cases: {} })),
      'prices.json',
    );
    const noGit = gateWith({ dir: folder.dir }, [], cliEnv());
    expect(noGit.printed).toEqual(['UNCOVERED prices R:tax']);
    expect(noGit.stderr).toBe('');
    expect(existsSync(join(folder.dir, '.receipts'))).toBe(false);

    const elsewhere = gateRepo({ axes: [] });
    made.push(elsewhere.dir);
    const project = fresh();
    project.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const hooked = gateWith(project, [], {
      ...cliEnv(),
      GIT_DIR: join(elsewhere.dir, '.git'),
      GIT_WORK_TREE: elsewhere.dir,
    });
    expect(hooked.stderr).toBe('');
    expectLedger(project.dir, hooked, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
    ]);
    expect(existsSync(ledgerPath(elsewhere.dir))).toBe(false);
  });

  it('[R:unchanged] the gate, next, trace, report and the hook say the same with the ledger on, off, or impossible to write', () => {
    const passing = fresh({ config: {} });
    ranAll(passing, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    passing.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    const failing = fresh({ config: {} });
    ranAll(failing, [
      { file: HOME, source: source('tax'), tests: [bad('tax')] },
    ]);
    failing.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );

    const captured = (args, env) => {
      const out = command(args, { env });
      return { status: out.status, stdout: out.stdout };
    };
    const ways = (repo) => {
      const commands = [
        ['gate', '--root', repo.dir],
        ['gate', '--json', '--root', repo.dir],
        ['gate', '--merge', '--root', repo.dir],
        ['next', '--json', '--root', repo.dir],
      ];
      const on = commands.map((args) => captured(args, cliEnv()));
      const off = commands.map((args) =>
        captured(args, cliEnv({ ATTEST_LEDGER: 'off' })),
      );
      const path = ledgerPath(repo.dir);
      rmSync(path, { force: true });
      mkdirSync(path, { recursive: true });
      const folder = commands.map((args) => captured(args, cliEnv()));
      expect(off).toEqual(on);
      expect(folder).toEqual(on);
      return { on, path };
    };

    ways(passing);
    const judged = ways(failing);
    expect(judged.on[0].status).toBe(1);

    const written = command(['gate', '--root', failing.dir], {
      env: cliEnv(),
    });
    expect(written.stderr.split('\n').filter(Boolean)).toHaveLength(1);
    expect(
      written.stderr
        .trim()
        .startsWith(`attest could not write ${LEDGER_REL}: `),
    ).toBe(true);
    const asJson = command(['gate', '--json', '--root', failing.dir], {
      env: cliEnv(),
    });
    expect(() => JSON.parse(asJson.stdout)).not.toThrow();

    rmSync(judged.path, { recursive: true, force: true });
    gateRun(failing);
    const onAnswer = stopRun(failing).stdout;
    expect(onAnswer).not.toBe('');
    const offAnswer = stopRun(failing, {
      env: { ATTEST_LEDGER: 'off' },
    }).stdout;
    expect(offAnswer).toBe(onAnswer);
    rmSync(judged.path, { force: true });
    mkdirSync(judged.path, { recursive: true });
    const folderAnswer = stopRun(failing).stdout;
    expect(folderAnswer).toBe(onAnswer);

    rmSync(judged.path, { recursive: true, force: true });
    gateRun(failing);
    const rawSeeded = rawLedger(failing.dir);
    expect(rawSeeded).not.toBe('');
    for (const args of [
      ['next', '--json'],
      ['trace', SPEC],
      ['report', SPEC],
    ])
      attest(failing, ...args);
    expectUnchanged(failing.dir, rawSeeded);

    const normal = stopRun(failing);
    const rawNormal = rawLedger(failing.dir);
    // An older attest: the same commands, with no core/ledger.mjs beside its cli.mjs.
    const older = temp('attest-ledger-older-');
    write(older, 'cli.mjs', `await import(${JSON.stringify(CLI)});\n`);
    const bare = stopRun(failing, {
      env: { ATTEST_CLI: join(older, 'cli.mjs') },
    });
    expect(bare.stdout).toBe(normal.stdout);
    expectUnchanged(failing.dir, rawNormal);
  });

  it('[R:unreadable] a torn last line and junk lines are kept, and the gate still knows what is open around them', () => {
    const torn = fresh();
    ranAll(torn, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    torn.writeSpec(specOf({ rules: [TAX], cases: {} }));
    gateRun(torn);
    const firstRow = rawLedger(torn.dir).split('\n')[0];
    const cut = '{"at":"2026-12-22T0';
    appendFileSync(ledgerPath(torn.dir), cut);
    torn.writeSpec(specOf({ rules: [TAX, TOTAL], cases: {} }));
    const healed = gateRun(torn);
    expect(healed.status).toBe(1);
    expect(healed.printed).toEqual([
      'UNCOVERED prices R:tax',
      'UNCOVERED prices R:total',
    ]);
    const rows = rawLedger(torn.dir).split('\n');
    expect(rows.filter((text) => text.trim() !== '')).toHaveLength(3);
    expect(rows[0]).toBe(firstRow);
    expect(rows[1]).toBe(cut);
    const added = JSON.parse(rows[2]);
    expect(restOf(added)).toEqual(
      entry('open', 'UNCOVERED', FEATURE, 'R:total'),
    );
    expect(added.at).toBe(new Date(added.at).toISOString());
    expect(added.at >= healed.from).toBe(true);
    expect(added.at <= healed.to).toBe(true);

    const junk = fresh();
    ranAll(junk, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    junk.writeSpec(specOf({ rules: [TAX, TOTAL, FEE], cases: {} }));
    const clean = gateOff(junk);
    expect(clean.status).toBe(1);
    const kept = [
      JSON.stringify(stored(entry('open', 'UNCOVERED', FEATURE, 'R:tax'))),
      'this line is not json',
      'null',
      '7',
      JSON.stringify(stored(entry('open', 'UNCOVERED', FEATURE, 'R:total'))),
    ];
    writeFileSync(ledgerPath(junk.dir), `${kept.join('\n')}\n`);
    const after = gateRun(junk);
    expect({ status: after.status, stdout: after.stdout }).toEqual({
      status: clean.status,
      stdout: clean.stdout,
    });
    const rowsAfter = rawLedger(junk.dir).split('\n');
    expect(rowsAfter.filter((text) => text.trim() !== '')).toHaveLength(
      kept.length + 1,
    );
    expect(rowsAfter.slice(0, kept.length)).toEqual(kept);
    const onlyNew = JSON.parse(rowsAfter[kept.length]);
    expect(restOf(onlyNew)).toEqual(
      entry('open', 'UNCOVERED', FEATURE, 'R:fee'),
    );
  });

  it('[X:stale-proof] an edited file with no test run opens NOT RUN and never closes the older refusal', () => {
    const repo = fresh();
    ranAll(repo, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
      { file: 'src/total.ts', source: 'export const total = 1;\n', tests: [] },
    ]);
    repo.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const first = gateRun(repo);
    expect(first.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > total`,
    ]);
    const openFailed = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    expectLedger(repo.dir, first, [openFailed]);

    write(repo.dir, 'src/total.ts', 'export const total = 2;\n');
    git(repo.dir, 'add', '--', 'src/total.ts');
    const stale = gateRun(repo);
    expect(stale.status).toBe(1);
    expect(stale.printed).toEqual([
      `NOT RUN prices R:total ${HOME} > total: run npm test`,
    ]);
    expectLedger(repo.dir, stale, [
      openFailed,
      entry('open', 'NOT RUN', FEATURE, 'R:total'),
    ]);
  });

  it('[X:hostile-input] wrong types, an unknown kind and a claim with no outcome are ignored, and a bad feature name is INVALID', () => {
    const hostile = fresh();
    ranAll(hostile, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    hostile.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const clean = gateOff(hostile);
    expect(clean.printed).toEqual(['UNCOVERED prices R:tax']);

    const typed = {
      kind: 'open',
      code: 7,
      feature: { name: FEATURE },
      id: ['R:tax'],
    };
    const unknownKind = {
      kind: 'opened',
      code: 'UNCOVERED',
      feature: FEATURE,
      id: 'R:tax',
    };
    const noOutcome = { kind: 'claim' };
    writeFileSync(
      ledgerPath(hostile.dir),
      `${[typed, unknownKind, noOutcome]
        .map((item) => JSON.stringify(stored(item)))
        .join('\n')}\n`,
    );
    const after = gateRun(hostile);
    expect({ status: after.status, stdout: after.stdout }).toEqual({
      status: clean.status,
      stdout: clean.stdout,
    });
    const rows = rawLedger(hostile.dir)
      .split('\n')
      .filter((text) => text.trim() !== '');
    expect(rows).toHaveLength(4);
    expect(rows.slice(0, 3).map((text) => JSON.parse(text))).toEqual([
      stored(typed),
      stored(unknownKind),
      stored(noOutcome),
    ]);
    const added = JSON.parse(rows[3]);
    expect(restOf(added)).toEqual(entry('open', 'UNCOVERED', FEATURE, 'R:tax'));

    const bad = fresh();
    ranAll(bad, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    bad.writeSpec(
      {
        feature: 'not a name',
        tier: 'T1',
        status: 'building',
        rules: [],
        cases: {},
      },
      'bad.json',
    );
    const invalid = gateRun(bad);
    expect(invalid.status).toBe(1);
    expect(invalid.printed).toEqual([
      'INVALID spec/features/bad.json: not a name is not a plain name (letters, digits and dashes)',
    ]);
    expectLedger(bad.dir, invalid, [entry('open', 'INVALID', null, null)]);
  });

  it('[X:partial-run] one test file run closes nothing, both files run closes both', () => {
    const repo = fresh();
    ranAll(repo, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
      { file: OTHER, source: source('other'), tests: [bad('other')] },
    ]);
    repo.writeSpec(
      specOf({
        rules: [TOTAL, { id: 'other', ears: 'THE app SHALL add other' }],
        cases: {
          'R:total': withTests('R:total', `${HOME} > total`),
          'R:other': withTests('R:other', `${OTHER} > other`),
        },
      }),
    );
    const first = gateRun(repo);
    expect(first.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > total`,
      `FAILED TEST prices R:other ${OTHER} > other`,
    ]);
    const failedTotal = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    const failedOther = entry('open', 'FAILED TEST', FEATURE, 'R:other');
    expectLedger(repo.dir, first, [failedTotal, failedOther]);

    write(repo.dir, OTHER, source('other, fixed'));
    git(repo.dir, 'add', '--', OTHER);
    ranOne(repo, HOME, source('total, fixed'), [ok('total')]);
    const oneFile = gateRun(repo);
    expect(oneFile.status).toBe(1);
    expect(oneFile.printed).toEqual([
      `NOT RUN prices R:other ${OTHER} > other: run npm test`,
    ]);
    const notRunOther = entry('open', 'NOT RUN', FEATURE, 'R:other');
    expectLedger(repo.dir, oneFile, [failedTotal, failedOther, notRunOther]);

    ranOne(repo, OTHER, source('other, fixed'), [ok('other')]);
    const both = gateRun(repo);
    expect(both.status).toBe(0);
    expect(both.printed).toEqual(['prices: 2 cases covered, 0 waived']);
    expectLedger(repo.dir, both, [
      failedTotal,
      failedOther,
      notRunOther,
      entry('closed', 'FAILED TEST', FEATURE, 'R:total'),
      entry('closed', 'FAILED TEST', FEATURE, 'R:other'),
      entry('closed', 'NOT RUN', FEATURE, 'R:other'),
    ]);
  });

  it('[X:faked-proof] a hand-written closed line cannot make a gate pass', () => {
    const repo = fresh();
    ranAll(repo, [
      { file: HOME, source: source('total'), tests: [bad('total')] },
    ]);
    repo.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const honest = gateOff(repo);
    expect(honest.status).toBe(1);
    expect(honest.printed).toEqual([
      `FAILED TEST prices R:total ${HOME} > total`,
    ]);

    const forged = entry('closed', 'FAILED TEST', FEATURE, 'R:total');
    writeFileSync(ledgerPath(repo.dir), `${JSON.stringify(stored(forged))}\n`);
    const after = gateRun(repo);
    expect({ status: after.status, stdout: after.stdout }).toEqual({
      status: honest.status,
      stdout: honest.stdout,
    });
    expectLedger(repo.dir, after, [
      forged,
      entry('open', 'FAILED TEST', FEATURE, 'R:total'),
    ]);
  });

  it('[X:elsewhere] the ledger lands at the top of the repo from anywhere, and two runs at once leave whole lines', async () => {
    const repo = fresh();
    ranAll(repo, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    repo.writeSpec(specOf({ rules: [TAX, TOTAL], cases: {} }));
    const elsewhere = temp('attest-ledger-elsewhere-');
    const outside = command(['gate', '--root', repo.dir], { cwd: elsewhere });
    expect(outside.status).toBe(1);
    expect(existsSync(ledgerPath(repo.dir))).toBe(true);
    expect(existsSync(join(elsewhere, '.receipts'))).toBe(false);
    const rawOutside = rawLedger(repo.dir);
    expect(rawOutside).not.toBe('');

    const inside = join(repo.dir, 'sub');
    mkdirSync(inside);
    const inner = command(['gate'], { cwd: inside });
    expect(inner.status).toBe(1);
    expect(existsSync(join(inside, '.receipts'))).toBe(false);
    expectUnchanged(repo.dir, rawOutside);

    const race = fresh();
    ranAll(race, [
      { file: HOME, source: source('unrelated'), tests: [ok('unrelated')] },
    ]);
    race.writeSpec(specOf({ rules: [TAX, TOTAL], cases: {} }));
    const started = (dir) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [CLI, 'gate', '--root', dir], {
          env: cliEnv(),
          stdio: ['ignore', 'ignore', 'ignore'],
        });
        child.on('close', (code) => resolve(code));
      });
    await Promise.all([started(race.dir), started(race.dir)]);
    const rows = rawLedger(race.dir)
      .split('\n')
      .filter((text) => text.trim() !== '');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(() => JSON.parse(row)).not.toThrow();
    const opens = rows
      .map((row) => JSON.parse(row))
      .filter((line) => line.kind === 'open');
    expect(
      opens.some(
        (line) =>
          line.code === 'UNCOVERED' &&
          line.feature === FEATURE &&
          line.id === 'R:tax',
      ),
    ).toBe(true);
    expect(
      opens.some(
        (line) =>
          line.code === 'UNCOVERED' &&
          line.feature === FEATURE &&
          line.id === 'R:total',
      ),
    ).toBe(true);
  });

  it('[R:open] a problem is marked only when some runs cannot see it', () => {
    const merged = fresh();
    merged.writeSpec(specOf({ rules: [TAX, TOTAL], cases: {} }));
    const mergeRun = gateRun(merged, '--merge');
    expect(mergeRun.status).toBe(1);
    expect(mergeRun.printed).toEqual([
      'UNCOVERED prices R:tax',
      'UNCOVERED prices R:total',
      'NOT DONE prices: a merge needs every spec done or still grilling',
    ]);
    expectLedger(merged.dir, mergeRun, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      entry('open', 'UNCOVERED', FEATURE, 'R:total'),
      entry('open', 'NOT DONE', FEATURE, null, { merge: true }),
    ]);

    const based = fresh();
    based.writeSpec(specOf({ rules: [TAX], cases: {} }));
    commit(based.dir);
    const baseRun = gateRun(based, '--base', 'main');
    expect(baseRun.printed).toEqual(['UNCOVERED prices R:tax']);
    expectLedger(based.dir, baseRun, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
    ]);

    const done = fresh();
    ranAll(done, [
      {
        file: HOME,
        source: source('total'),
        tests: [{ title: 'total', failing: true }],
      },
    ]);
    done.writeSpec(
      specOf({
        status: 'done',
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const still = gateRun(done);
    expect(still.status).toBe(1);
    expect(still.printed).toEqual([`STILL RED prices R:total ${HOME} > total`]);
    expectLedger(done.dir, still, [
      entry('open', 'STILL RED', FEATURE, 'R:total'),
    ]);

    const both = fresh();
    both.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    write(both.dir, HOME, source('tax'));
    commit(both.dir);
    ranAll(both, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    both.writeSpec(
      specOf({
        rules: [{ id: 'tax', ears: 'THE app SHALL add tax to every price' }],
        cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
      }),
    );
    const bothRun = gateRun(both, '--merge', '--base', 'main');
    expect(bothRun.status).toBe(1);
    expect(bothRun.printed).toEqual([
      'NOT DONE prices: a merge needs every spec done or still grilling',
      'WEAKENED prices R:tax: rule text changed',
    ]);
    expectLedger(both.dir, bothRun, [
      entry('open', 'NOT DONE', FEATURE, null, { merge: true }),
      entry('open', 'WEAKENED', FEATURE, 'R:tax', { base: baseMark('main') }),
    ]);

    const brokenMerge = fresh();
    ranAll(brokenMerge, [
      { file: HOME, source: source('total'), tests: [ok('total')] },
    ]);
    brokenMerge.writeSpec(
      specOf({
        status: 'done',
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    write(brokenMerge.dir, 'spec/features/broken.json', 'not json');
    const invalidRun = gateRun(brokenMerge, '--merge');
    expect(invalidRun.status).toBe(1);
    expect(invalidRun.printed).toEqual([
      'INVALID spec/features/broken.json: not JSON',
      'prices: 1 cases covered, 0 waived',
    ]);
    expectLedger(brokenMerge.dir, invalidRun, [
      entry('open', 'INVALID', null, null),
    ]);

    const receiptsMerge = fresh();
    receiptsMerge.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const receiptsRun = gateRun(receiptsMerge, '--merge');
    expect(receiptsRun.status).toBe(1);
    expect(receiptsRun.printed).toEqual(['NO RECEIPTS: run npm test first']);
    expectLedger(receiptsMerge.dir, receiptsRun, [
      entry('open', 'NO RECEIPTS', null, null),
    ]);
  });

  it('[R:not-full] a problem waits for a run that looks for it', () => {
    const sabotaged = fresh({ config: { requireSabotage: ['T2'] } });
    ranAll(sabotaged, [
      { file: HOME, source: source('total'), tests: [ok('total')] },
    ]);
    sabotaged.writeSpec(
      specOf({
        tier: 'T2',
        status: 'done',
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const mergeRun = gateRun(sabotaged, '--merge');
    expect(mergeRun.status).toBe(1);
    expect(mergeRun.printed).toEqual([
      'NOT SABOTAGED prices R:total: no sabotage case caught on the current code and test names one of its tests; run attest sabotage',
    ]);
    const openSabotage = entry('open', 'NOT SABOTAGED', FEATURE, 'R:total', {
      merge: true,
    });
    expectLedger(sabotaged.dir, mergeRun, [openSabotage]);

    const rawSabotage = rawLedger(sabotaged.dir);
    const plain = gateRun(sabotaged);
    expect(plain.status).toBe(0);
    expect(plain.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectUnchanged(sabotaged.dir, rawSabotage);

    writeFileSync(
      join(sabotaged.dir, '.receipts', 'sabotage.json'),
      JSON.stringify({
        cases: [
          {
            verdict: 'caught',
            test: HOME,
            testName: 'total',
            attest: VERSION,
          },
        ],
      }),
    );
    const caught = gateRun(sabotaged, '--merge');
    expect(caught.status).toBe(0);
    expect(caught.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(sabotaged.dir, caught, [
      openSabotage,
      entry('closed', 'NOT SABOTAGED', FEATURE, 'R:total'),
    ]);

    const byMerge = fresh();
    byMerge.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const merged = gateRun(byMerge, '--merge');
    expect(merged.printed).toEqual([
      'UNCOVERED prices R:tax',
      'NOT DONE prices: a merge needs every spec done or still grilling',
    ]);
    const openTax = entry('open', 'UNCOVERED', FEATURE, 'R:tax');
    const openNotDone = entry('open', 'NOT DONE', FEATURE, null, {
      merge: true,
    });
    expectLedger(byMerge.dir, merged, [openTax, openNotDone]);
    ranAll(byMerge, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    byMerge.writeSpec(
      specOf({
        status: 'done',
        cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
      }),
    );
    const healed = gateRun(byMerge);
    expect(healed.status).toBe(0);
    expect(healed.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(byMerge.dir, healed, [
      openTax,
      openNotDone,
      entry('closed', 'UNCOVERED', FEATURE, 'R:tax'),
    ]);

    const based = fresh();
    based.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    write(based.dir, HOME, source('tax'));
    commit(based.dir);
    ranAll(based, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    const stable = specOf({
      cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
    });
    based.writeSpec({
      ...stable,
      rules: [{ id: 'tax', ears: 'THE app SHALL add tax to every price' }],
    });
    const opened = gateRun(based, '--base', 'main');
    expect(opened.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      'WEAKENED prices R:tax: rule text changed',
    ]);
    expectLedger(based.dir, opened, [
      entry('open', 'WEAKENED', FEATURE, 'R:tax', { base: baseMark('main') }),
    ]);
    const rawBased = rawLedger(based.dir);
    const head = gateRun(based, '--base', 'HEAD');
    expect(head.printed).toEqual(opened.printed);
    expectUnchanged(based.dir, rawBased);
    git(based.dir, 'checkout', '-q', '-b', 'work');
    commit(based.dir, 'reword the rule');
    const elsewhere = gateRun(based, '--base', 'HEAD');
    expect(elsewhere.status).toBe(0);
    expect(elsewhere.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectUnchanged(based.dir, rawBased);

    const stale = fresh();
    stale.writeSpec(
      specOf({ rules: [], cases: { 'R:old': { sees: seen('R:old') } } }),
    );
    const staleRun = gateRun(stale);
    expect(staleRun.printed).toEqual([
      'STALE prices R:old is not a case of this spec',
    ]);
    const openStale = entry('open', 'STALE', FEATURE, 'R:old');
    expectLedger(stale.dir, staleRun, [openStale]);
    stale.writeSpec(specOf({ rules: [], cases: {} }));
    const gone = gateRun(stale);
    expect(gone.status).toBe(0);
    expect(gone.printed).toEqual(['prices: 0 cases covered, 0 waived']);
    expectLedger(stale.dir, gone, [
      openStale,
      entry('closed', 'STALE', FEATURE, 'R:old'),
    ]);

    const red = fresh();
    ranAll(red, [
      {
        file: HOME,
        source: source('total'),
        tests: [{ title: 'total', failing: true }],
      },
    ]);
    const doneSpec = specOf({
      status: 'done',
      rules: [TOTAL],
      cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
    });
    red.writeSpec(doneSpec);
    const redRun = gateRun(red);
    expect(redRun.printed).toEqual([
      `STILL RED prices R:total ${HOME} > total`,
    ]);
    const openRed = entry('open', 'STILL RED', FEATURE, 'R:total');
    expectLedger(red.dir, redRun, [openRed]);
    const rawRed = rawLedger(red.dir);
    red.writeSpec({ ...doneSpec, status: 'building' });
    const building = gateRun(red);
    expect(building.status).toBe(0);
    expect(building.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectUnchanged(red.dir, rawRed);
    ranOne(red, HOME, source('total'), [ok('total')]);
    red.writeSpec(doneSpec);
    const plainGreen = gateRun(red);
    expect(plainGreen.status).toBe(0);
    expect(plainGreen.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(red.dir, plainGreen, [
      openRed,
      entry('closed', 'STILL RED', FEATURE, 'R:total'),
    ]);

    const mergedRed = fresh();
    ranAll(mergedRed, [
      {
        file: HOME,
        source: source('total'),
        tests: [{ title: 'total', failing: true }],
      },
    ]);
    mergedRed.writeSpec(doneSpec);
    const mergeRed = gateRun(mergedRed, '--merge');
    expect(mergeRed.printed).toEqual([
      `STILL RED prices R:total ${HOME} > total`,
    ]);
    const openMergedRed = entry('open', 'STILL RED', FEATURE, 'R:total');
    expectLedger(mergedRed.dir, mergeRed, [openMergedRed]);
    ranOne(mergedRed, HOME, source('total'), [ok('total')]);
    const mergeGreen = gateRun(mergedRed, '--merge');
    expect(mergeGreen.status).toBe(0);
    expect(mergeGreen.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(mergedRed.dir, mergeGreen, [
      openMergedRed,
      entry('closed', 'STILL RED', FEATURE, 'R:total'),
    ]);

    const lostBase = fresh();
    lostBase.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    write(lostBase.dir, HOME, source('tax'));
    commit(lostBase.dir);
    ranAll(lostBase, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    const lost = gateRun(lostBase, '--base', 'nope');
    expect(lost.status).toBe(1);
    expect(lost.printed).toEqual([
      'prices: 1 cases covered, 0 waived',
      'BASE FAILED nope: git does not know it; fetch it, never skip the check',
    ]);
    const openLost = entry('open', 'BASE FAILED', null, null);
    expectLedger(lostBase.dir, lost, [openLost]);
    const rawLost = rawLedger(lostBase.dir);
    const lostPlain = gateRun(lostBase);
    expect(lostPlain.status).toBe(0);
    expectUnchanged(lostBase.dir, rawLost);
    const found = gateRun(lostBase, '--base', 'main');
    expect(found.status).toBe(0);
    expect(found.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(lostBase.dir, found, [
      openLost,
      entry('closed', 'BASE FAILED', null, null),
    ]);

    const notDoneBase = fresh();
    const mergeBaseSpec = specOf({
      cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
    });
    notDoneBase.writeSpec(mergeBaseSpec);
    write(notDoneBase.dir, HOME, source('tax'));
    commit(notDoneBase.dir);
    ranAll(notDoneBase, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    const mergeBase = gateRun(notDoneBase, '--merge', '--base', 'main');
    expect(mergeBase.status).toBe(1);
    expect(mergeBase.printed).toEqual([
      'NOT DONE prices: a merge needs every spec done or still grilling',
    ]);
    const openMergeBase = entry('open', 'NOT DONE', FEATURE, null, {
      merge: true,
    });
    expectLedger(notDoneBase.dir, mergeBase, [openMergeBase]);
    notDoneBase.writeSpec({ ...mergeBaseSpec, status: 'done' });
    const mergeDone = gateRun(notDoneBase, '--merge');
    expect(mergeDone.status).toBe(0);
    expect(mergeDone.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(notDoneBase.dir, mergeDone, [
      openMergeBase,
      entry('closed', 'NOT DONE', FEATURE, null),
    ]);

    const invalidFirst = fresh();
    ranAll(invalidFirst, [
      { file: HOME, source: source('total'), tests: [ok('total')] },
    ]);
    invalidFirst.writeSpec(
      specOf({
        status: 'done',
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    write(invalidFirst.dir, 'spec/features/broken.json', 'not json');
    const invalidByMerge = gateRun(invalidFirst, '--merge');
    expect(invalidByMerge.status).toBe(1);
    expect(invalidByMerge.printed).toEqual([
      'INVALID spec/features/broken.json: not JSON',
      'prices: 1 cases covered, 0 waived',
    ]);
    const openInvalid = entry('open', 'INVALID', null, null);
    expectLedger(invalidFirst.dir, invalidByMerge, [openInvalid]);
    rmSync(join(invalidFirst.dir, 'spec', 'features', 'broken.json'));
    const invalidGone = gateRun(invalidFirst);
    expect(invalidGone.status).toBe(0);
    expect(invalidGone.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(invalidFirst.dir, invalidGone, [
      openInvalid,
      entry('closed', 'INVALID', null, null),
    ]);

    const noReceiptsFirst = fresh();
    noReceiptsFirst.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const receiptsByMerge = gateRun(noReceiptsFirst, '--merge');
    expect(receiptsByMerge.status).toBe(1);
    expect(receiptsByMerge.printed).toEqual([
      'NO RECEIPTS: run npm test first',
    ]);
    const openNoReceipts = entry('open', 'NO RECEIPTS', null, null);
    expectLedger(noReceiptsFirst.dir, receiptsByMerge, [openNoReceipts]);
    ranAll(noReceiptsFirst, [
      { file: HOME, source: source('total'), tests: [ok('total')] },
    ]);
    const receiptsGone = gateRun(noReceiptsFirst);
    expect(receiptsGone.status).toBe(0);
    expect(receiptsGone.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(noReceiptsFirst.dir, receiptsGone, [
      openNoReceipts,
      entry('closed', 'NO RECEIPTS', null, null),
    ]);

    const grilling = fresh();
    grilling.writeSpec(specOf({ status: 'grilling', rules: [TAX], cases: {} }));
    const draft = gateRun(grilling, '--merge');
    expect(draft.status).toBe(1);
    expect(draft.printed).toEqual([
      'prices: grilling, 1 cases, 1 without a test',
      'DRAFT prices: a merge needs every spec done, or still grilling and listed in drafts in attest.json',
    ]);
    const openDraft = entry('open', 'DRAFT', FEATURE, null, { merge: true });
    expectLedger(grilling.dir, draft, [openDraft]);
    write(grilling.dir, 'attest.json', JSON.stringify({ drafts: ['prices'] }));
    const accepted = gateRun(grilling, '--merge');
    expect(accepted.status).toBe(0);
    expect(accepted.printed).toEqual([
      'prices: grilling, 1 cases, 1 without a test',
    ]);
    expectLedger(grilling.dir, accepted, [
      openDraft,
      entry('closed', 'DRAFT', FEATURE, null),
    ]);
  });

  it('[R:not-full] a test this machine excused does not close its problem', () => {
    const repo = fresh();
    ranAll(repo, [
      { file: HOME, source: source('total'), tests: [skipped('total')] },
    ]);
    const receiptsFile = join(repo.dir, '.receipts', 'receipts.json');
    const all = JSON.parse(readFileSync(receiptsFile, 'utf8'));
    all.files[HOME].machine = { os: 'linux', node: '22.3.0' };
    writeFileSync(receiptsFile, JSON.stringify(all));
    repo.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: {
          'R:total': withTests('R:total', {
            test: `${HOME} > total`,
            needs: ['darwin'],
          }),
        },
      }),
    );
    const open = stored(entry('open', 'FAILED TEST', FEATURE, 'R:total'));
    writeFileSync(ledgerPath(repo.dir), `${JSON.stringify(open)}\n`);
    const raw = rawLedger(repo.dir);
    const excused = gateRun(repo);
    expect(excused.printed).toEqual([
      `EXCUSED prices R:total ${HOME} > total: needs darwin, this run was on linux; gate --merge still needs a run where it passed`,
      'prices: 1 cases covered, 0 waived',
    ]);
    expect(excused.status).toBe(0);
    expectUnchanged(repo.dir, raw);
    expect(ledgerLines(repo.dir)).toEqual([open]);
  });

  it('[R:off] with the ledger off, a stop does not wait for a gate that nobody needs', () => {
    const repo = fresh({ config: {} });
    const wrapper = temp('attest-ledger-off-');
    write(
      wrapper,
      'cli.mjs',
      `import { appendFileSync } from 'fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(wrapper, 'asked.txt'))}, args[0] + '\\n');
if (args[0] === 'next')
  process.stdout.write(JSON.stringify({ schema: 1, enrolled: true, steps: [] }));
`,
    );
    symlinkSync(join(REPO, 'core'), join(wrapper, 'core'), 'dir');
    const asked = (ledger, input) => {
      writeFileSync(join(wrapper, 'asked.txt'), '');
      const out = stopRun(repo, {
        input,
        env: { ATTEST_CLI: join(wrapper, 'cli.mjs'), ATTEST_LEDGER: ledger },
      });
      expect({ status: out.status, stdout: out.stdout }).toEqual({
        status: 0,
        stdout: '',
      });
      return readFileSync(join(wrapper, 'asked.txt'), 'utf8');
    };
    const again = { stop_hook_active: true };
    expect({
      on: asked(undefined, {}),
      onAgain: asked(undefined, again),
      off: asked('off', {}),
      offAgain: asked('off', again),
    }).toEqual({
      on: 'next\ngate\n',
      onAgain: 'gate\n',
      off: 'next\n',
      offAgain: '',
    });
  });

  it('[R:not-full] a case called UNVERIFIED closes nothing', () => {
    const SWIFT = 'Tests/app.swift';
    const REF = `${SWIFT} > LockApp > adds tax`;
    const repo = fresh();
    ranAll(repo, [
      {
        file: SWIFT,
        source:
          '@Suite struct LockApp { @Test("adds tax") func addsTax() {} }\n',
        tests: [
          {
            suites: ['LockApp'],
            suiteNames: ['LockApp'],
            name: 'addsTax()',
            displayName: 'adds tax',
            outcome: 'passed',
            assertions: undefined,
          },
        ],
      },
    ]);
    repo.writeSpec(
      specOf({
        tier: 'T1',
        status: 'done',
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', REF) },
      }),
    );
    const wrongLayer = entry('open', 'WRONG LAYER', FEATURE, 'R:total');
    const stillRed = entry('open', 'STILL RED', FEATURE, 'R:total');
    const tooMany = entry('open', 'TOO MANY WAIVERS', FEATURE, null);
    const failedTest = entry('open', 'FAILED TEST', FEATURE, 'R:total');
    writeFileSync(
      ledgerPath(repo.dir),
      `${[wrongLayer, stillRed, tooMany, failedTest]
        .map((line) => JSON.stringify(stored(line)))
        .join('\n')}\n`,
    );
    const unverified = gateRun(repo);
    expect(unverified.status).toBe(0);
    expect(unverified.printed).toEqual([
      `UNVERIFIED prices R:total ${REF}: passed, but nothing shows it fails when the code is broken. Add a sabotage case.`,
    ]);
    expectLedger(repo.dir, unverified, [
      wrongLayer,
      stillRed,
      tooMany,
      failedTest,
      entry('closed', 'FAILED TEST', FEATURE, 'R:total'),
    ]);

    ranAll(repo, [
      { file: HOME, source: source('total'), tests: [ok('total')] },
    ]);
    repo.writeSpec(
      specOf({
        tier: 'T1',
        status: 'done',
        rules: [TOTAL],
        cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
      }),
    );
    const proven = gateRun(repo);
    expect(proven.status).toBe(0);
    expect(proven.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectLedger(repo.dir, proven, [
      wrongLayer,
      stillRed,
      tooMany,
      failedTest,
      entry('closed', 'FAILED TEST', FEATURE, 'R:total'),
      entry('closed', 'WRONG LAYER', FEATURE, 'R:total'),
      entry('closed', 'STILL RED', FEATURE, 'R:total'),
      entry('closed', 'TOO MANY WAIVERS', FEATURE, null),
    ]);
  });

  it('[R:not-full] a run with no trusted receipts or a changed attest closes nothing', () => {
    const seeds = [
      entry('open', 'FAILED TEST', FEATURE, 'R:total'),
      entry('open', 'FORGED RECEIPT', null, null),
    ];
    const seeded = (extra = {}) => {
      const repo = fresh();
      ranAll(repo, [
        { file: HOME, source: source('total'), tests: [ok('total')] },
      ]);
      repo.writeSpec(
        specOf({
          tier: extra.tier ?? 'T1',
          rules: [TOTAL],
          cases: { 'R:total': withTests('R:total', `${HOME} > total`) },
        }),
      );
      if (extra.config)
        write(repo.dir, 'attest.json', JSON.stringify(extra.config));
      writeFileSync(
        ledgerPath(repo.dir),
        seeds.map((line) => `${JSON.stringify(stored(line))}\n`).join(''),
      );
      return repo;
    };
    const noClosed = (repo) => {
      expect(
        ledgerLines(repo.dir).filter((line) => line.kind === 'closed'),
      ).toEqual([]);
      expect(ledgerLines(repo.dir).slice(0, 2)).toEqual(seeds.map(stored));
    };
    const vendoredGate = (repo) => {
      const out = spawnSync(
        process.execPath,
        [
          join(repo.dir, 'tools', 'attest', 'cli.mjs'),
          'gate',
          '--root',
          repo.dir,
        ],
        { encoding: 'utf8', timeout: 120000, env: cliEnv() },
      );
      return {
        ...out,
        printed: out.stdout.split('\n').filter((text) => text.trim() !== ''),
      };
    };

    const control = seeded();
    const fixed = gateRun(control);
    expect(fixed.status).toBe(0);
    expectLedger(control.dir, fixed, [
      ...seeds,
      entry('closed', 'FAILED TEST', FEATURE, 'R:total'),
      entry('closed', 'FORGED RECEIPT', null, null),
    ]);

    const noReceipts = seeded();
    rmSync(join(noReceipts.dir, '.receipts', 'receipts.json'));
    const without = gateRun(noReceipts);
    expect(without.status).toBe(1);
    expect(without.printed).toEqual(['NO RECEIPTS: run npm test first']);
    noClosed(noReceipts);

    const noKey = seeded();
    write(noKey.dir, 'attest.json', JSON.stringify({ signedReceipts: true }));
    const keyless = gateWith(noKey, ['--merge'], {
      ...cliEnv(),
      ATTEST_RECEIPT_KEY: undefined,
    });
    expect(keyless.status).toBe(1);
    expect(keyless.printed).toEqual([
      'NO RECEIPT KEY: attest.json asks for signed receipts; set ATTEST_RECEIPT_KEY',
    ]);
    noClosed(noKey);

    const unsigned = seeded();
    const unsignedRun = gateWith(unsigned, [], {
      ...cliEnv(),
      ATTEST_RECEIPT_KEY: 'a-secret-only-ci-holds',
    });
    expect(unsignedRun.status).toBe(1);
    expect(unsignedRun.printed).toEqual([
      `UNSIGNED RECEIPTS ${IGNORE}receipts.json: not signed with the receipt key, so a test run did not write it`,
    ]);
    noClosed(unsigned);

    const tampered = seeded();
    const vendored = join(tampered.dir, 'tools', 'attest');
    copyRuntime(vendored);
    write(
      tampered.dir,
      'tools/attest/package.json',
      readFileSync(join(REPO, 'package.json')),
    );
    write(
      tampered.dir,
      'tools/attest/VERSION',
      JSON.stringify({ tag: `v${VERSION}`, files: runtimeHashes(vendored) }),
    );
    appendFileSync(join(vendored, 'cli.mjs'), '\n// edited by hand\n');
    const tamperedRun = vendoredGate(tampered);
    expect(tamperedRun.status).toBe(1);
    expect(tamperedRun.printed).toEqual(['TAMPERED tools/attest/cli.mjs']);
    noClosed(tampered);

    const noVersion = seeded();
    copyRuntime(join(noVersion.dir, 'tools', 'attest'));
    const versionRun = vendoredGate(noVersion);
    expect(versionRun.status).toBe(1);
    expect(versionRun.printed).toEqual(['NO VERSION tools/attest: run sync']);
    noClosed(noVersion);

    const failed = seeded({ tier: 'T4', config: { tree: { extensions: 7 } } });
    const failedRun = gateRun(failed);
    expect(failedRun.status).toBe(1);
    expect(failedRun.printed).toEqual([
      'FAILED gate: extensions.join is not a function',
    ]);
    noClosed(failed);
  });

  it('[R:claim] the stop after a block records what the agent fixed', () => {
    const repo = fresh({ config: {} });
    repo.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const blocked = stopRun(repo);
    expect(blocked.output.decision).toBe('block');
    const openTax = entry('open', 'UNCOVERED', FEATURE, 'R:tax');
    const sentBack = {
      kind: 'claim',
      outcome: 'sent back',
      problems: [{ code: 'UNCOVERED', feature: FEATURE, id: 'R:tax' }],
    };
    expectLedger(repo.dir, blocked, [openTax, sentBack]);

    ranAll(repo, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    repo.writeSpec(
      specOf({
        status: 'done',
        cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
      }),
    );
    const repeated = stopRun(repo, { input: { stop_hook_active: true } });
    expect(repeated.stdout).toBe('');
    expectLedger(repo.dir, repeated, [
      openTax,
      sentBack,
      entry('closed', 'UNCOVERED', FEATURE, 'R:tax'),
      { kind: 'claim', outcome: 'let stop', checked: false },
    ]);

    const later = stopRun(repo);
    expect(later.stdout).toBe('');
    expectLedger(repo.dir, later, [
      openTax,
      sentBack,
      entry('closed', 'UNCOVERED', FEATURE, 'R:tax'),
      { kind: 'claim', outcome: 'let stop', checked: false },
      { kind: 'claim', outcome: 'let stop' },
    ]);

    const failing = fresh({ config: {} });
    failing.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const unchecked = stopRun(failing, {
      input: { stop_hook_active: true },
    });
    expect(unchecked.stdout).toBe('');
    expectLedger(failing.dir, unchecked, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      { kind: 'claim', outcome: 'let stop', checked: false },
    ]);

    const silent = fresh({ config: {} });
    silent.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const wrapper = temp('attest-ledger-silent-');
    write(wrapper, 'cli.mjs', 'process.exit(0);\n');
    symlinkSync(join(REPO, 'core'), join(wrapper, 'core'), 'dir');
    const noJson = stopRun(silent, {
      input: { stop_hook_active: true },
      env: { ATTEST_CLI: join(wrapper, 'cli.mjs') },
    });
    expect(noJson.stdout).toBe('');
    expectLedger(silent.dir, noJson, [
      { kind: 'claim', outcome: 'let stop', checked: false },
    ]);
  });

  it('[R:claim] a claim names each case once, and says when the gate gave no answer', () => {
    const twice = fresh({ config: {} });
    ranAll(twice, [
      {
        file: HOME,
        source: source('one and two'),
        tests: [bad('one'), bad('two')],
      },
    ]);
    twice.writeSpec(
      specOf({
        rules: [TOTAL],
        cases: {
          'R:total': withTests('R:total', `${HOME} > one`, `${HOME} > two`),
        },
      }),
    );
    const claimed = stopRun(twice);
    expect(claimed.output.decision).toBe('block');
    expectLedger(twice.dir, claimed, [
      entry('open', 'FAILED TEST', FEATURE, 'R:total'),
      {
        kind: 'claim',
        outcome: 'sent back',
        problems: [{ code: 'FAILED TEST', feature: FEATURE, id: 'R:total' }],
      },
    ]);

    const wrapped = fresh({ config: {} });
    const wrapper = temp('attest-ledger-wrapper-');
    write(
      wrapper,
      'cli.mjs',
      `const args = process.argv.slice(2);
if (args.includes('next'))
  process.stdout.write(JSON.stringify({ schema: 1, enrolled: true, steps: [{ id: 'one', feature: 'prices', who: 'agent', line: 'finish the work', more: 0 }] }));
process.exit(0);
`,
    );
    symlinkSync(join(REPO, 'core'), join(wrapper, 'core'), 'dir');
    const unanswered = stopRun(wrapped, {
      env: { ATTEST_CLI: join(wrapper, 'cli.mjs') },
    });
    expect(unanswered.output.decision).toBe('block');
    expectLedger(wrapped.dir, unanswered, [
      { kind: 'claim', outcome: 'sent back', checked: false },
    ]);
  });

  it('[R:names-only] a code attest does not define is written as OTHER', () => {
    const named = fresh({
      config: {
        needs: {
          top: [
            {
              layer: 'e2e',
              code: 'Acme merger src/billing/secret.ts',
              text: 'x',
            },
          ],
        },
      },
    });
    named.writeSpec(specOf({ tier: 'T4', rules: [TAX], cases: {} }));
    const first = gateRun(named);
    expect(first.status).toBe(1);
    expect(first.printed).toEqual([
      'UNCOVERED prices R:tax',
      'Acme merger src/billing/secret.ts prices: a T4 feature needs x',
    ]);
    expectLedger(named.dir, first, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      entry('open', 'OTHER', FEATURE, null),
    ]);
    const raw = rawLedger(named.dir);
    const again = gateRun(named);
    expect(again.printed).toEqual(first.printed);
    expectUnchanged(named.dir, raw);
    expect(raw.includes('Acme')).toBe(false);
    expect(raw.includes('billing')).toBe(false);

    const numeric = fresh({
      config: { needs: { top: [{ layer: 'e2e', code: 7, text: 'x' }] } },
    });
    numeric.writeSpec(specOf({ tier: 'T4', rules: [TAX], cases: {} }));
    const numbered = gateRun(numeric);
    expect(numbered.printed).toEqual([
      'UNCOVERED prices R:tax',
      '7 prices: a T4 feature needs x',
    ]);
    expectLedger(numeric.dir, numbered, [
      entry('open', 'UNCOVERED', FEATURE, 'R:tax'),
      entry('open', 'OTHER', FEATURE, null),
    ]);
  });

  it('[R:unchanged] nothing to record writes nothing', () => {
    const passing = fresh();
    ranAll(passing, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    passing.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    const quiet = gateRun(passing);
    expect(quiet.status).toBe(0);
    expect(quiet.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expect(existsSync(ledgerPath(passing.dir))).toBe(false);

    const cut = fresh();
    cut.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const first = gateRun(cut);
    expect(first.printed).toEqual(['UNCOVERED prices R:tax']);
    appendFileSync(ledgerPath(cut.dir), '{"at":"2026-12-22T0');
    const raw = rawLedger(cut.dir);
    const again = gateRun(cut);
    expect(again.status).toBe(first.status);
    expect(again.printed).toEqual(first.printed);
    expectUnchanged(cut.dir, raw);
  });

  it('[R:unchanged] a slow git and a named pipe never hold up an answer', () => {
    const timed = (run) => {
      const from = Date.now();
      const out = run();
      return { ...out, elapsed: Date.now() - from };
    };

    const fifo = fresh({ config: {} });
    fifo.writeSpec(specOf({ rules: [TAX], cases: {} }));
    mkdirSync(join(fifo.dir, '.receipts'), { recursive: true });
    expect(spawnSync('mkfifo', [ledgerPath(fifo.dir)]).status).toBe(0);
    const offGate = gateOff(fifo);
    const onGate = timed(() => gateRun(fifo));
    expect({ status: onGate.status, stdout: onGate.stdout }).toEqual({
      status: offGate.status,
      stdout: offGate.stdout,
    });
    expect(onGate.elapsed).toBeLessThan(10000);
    const offFirst = stopRun(fifo, { env: { ATTEST_LEDGER: 'off' } });
    const onFirst = timed(() => stopRun(fifo));
    expect(onFirst.stdout).toBe(offFirst.stdout);
    expect(onFirst.elapsed).toBeLessThan(10000);
    const offSecond = stopRun(fifo, {
      env: { ATTEST_LEDGER: 'off' },
      input: { stop_hook_active: true },
    });
    const onSecond = timed(() =>
      stopRun(fifo, { input: { stop_hook_active: true } }),
    );
    expect(onSecond.stdout).toBe(offSecond.stdout);
    expect(onSecond.elapsed).toBeLessThan(10000);

    const real = spawnSync('which', ['git'], {
      encoding: 'utf8',
    }).stdout.trim();
    const bin = temp('attest-ledger-bin-');
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "check-ignore" ]; then exec sleep 60; fi
done
exec ${real} "$@"
`,
      { mode: 0o755 },
    );
    const slowPath = `${bin}:${process.env.PATH}`;
    const slow = fresh({ config: {} });
    slow.writeSpec(specOf({ rules: [TAX], cases: {} }));
    const slowOff = gateWith(slow, [], {
      ...cliEnv(),
      PATH: slowPath,
      ATTEST_LEDGER: 'off',
    });
    const slowOn = timed(() =>
      gateWith(slow, [], { ...cliEnv(), PATH: slowPath }),
    );
    expect({ status: slowOn.status, stdout: slowOn.stdout }).toEqual({
      status: slowOff.status,
      stdout: slowOff.stdout,
    });
    expect(slowOn.elapsed).toBeLessThan(10000);
    const slowOffStop = stopRun(slow, {
      env: { ATTEST_LEDGER: 'off', PATH: slowPath },
      input: { stop_hook_active: true },
    });
    const slowStop = timed(() =>
      stopRun(slow, {
        env: { PATH: slowPath },
        input: { stop_hook_active: true },
      }),
    );
    expect(slowStop.stdout).toBe(slowOffStop.stdout);
    expect(slowStop.elapsed).toBeLessThan(10000);
    expect(existsSync(ledgerPath(slow.dir))).toBe(false);

    const frozen = temp('attest-ledger-frozen-');
    writeFileSync(join(frozen, 'git'), '#!/bin/sh\nsleep 60\n', {
      mode: 0o755,
    });
    const withReceipts = fresh({ config: {} });
    ranAll(withReceipts, [
      { file: HOME, source: source('tax'), tests: [ok('tax')] },
    ]);
    withReceipts.writeSpec(
      specOf({
        status: 'done',
        cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) },
      }),
    );
    const frozenStop = timed(() =>
      stopRun(withReceipts, {
        env: { PATH: `${frozen}:${process.env.PATH}` },
        input: { stop_hook_active: true },
      }),
    );
    expect(frozenStop.status).toBe(0);
    expect(frozenStop.stdout).toBe('');
    expect(frozenStop.elapsed).toBeLessThan(20000);
  }, 60000);

  it('[X:hostile-input] a damaged line is never closed', () => {
    const repo = fresh();
    ranAll(repo, [{ file: HOME, source: source('tax'), tests: [ok('tax')] }]);
    repo.writeSpec(
      specOf({ cases: { 'R:tax': withTests('R:tax', `${HOME} > tax`) } }),
    );
    const damaged = stored({
      kind: 'open',
      code: 'FAILED TEST',
      feature: null,
      id: ['R:tax'],
    });
    writeFileSync(ledgerPath(repo.dir), `${JSON.stringify(damaged)}\n`);
    const raw = rawLedger(repo.dir);
    const pass = gateRun(repo);
    expect(pass.status).toBe(0);
    expect(pass.printed).toEqual(['prices: 1 cases covered, 0 waived']);
    expectUnchanged(repo.dir, raw);
    expect(ledgerLines(repo.dir)).toEqual([damaged]);
  });
});
