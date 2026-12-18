const { spawnSync } = require('child_process');
const {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { join } = require('path');
const {
  CLI,
  SPEC_ONLY_TREE,
  gitRepo,
  runCli,
  sha1,
  treeOf,
  write,
} = require('./repo');
const { stampOf } = require('../../core/receipts.cjs');

const AXES = [
  {
    id: 'unknown-state',
    question:
      'What does the person see while a value has not loaded or failed?',
  },
  { id: 'two-writers', question: 'What happens when two phones save at once?' },
  { id: 'offline-interrupted', question: 'q' },
  { id: 'many-screens', question: 'q' },
  { id: 'day-boundary', question: 'q' },
  { id: 'release-config', question: 'q' },
  { id: 'not-stored', question: 'q' },
];

const baseSpec = (extra = {}) => ({
  feature: 'daily-recap',
  tier: 'T2',
  status: 'grilling',
  rules: [
    {
      id: 'R1',
      ears: 'WHEN today is logged THE app SHALL show one line from last week',
    },
  ],
  facts: [
    { id: 'dailyRecap', states: ['loaded', 'failed'], surfaces: ['home'] },
  ],
  dependencies: [],
  writes: [{ id: 'snoozeForToday', store: 'phone', failures: ['refused'] }],
  cases: {},
  ...extra,
});

const BASE_IDS = [
  'R:R1',
  'F:dailyRecap@home:loaded',
  'F:dailyRecap@home:failed',
  'W:snoozeForToday:refused',
];

const ALL_IDS = [...BASE_IDS, ...AXES.map((a) => `X:${a.id}`)];

// A temp git repo the gate judges, with receipts written the way the reporter writes them.
const gateRepo = ({ config, axes = AXES } = {}) => {
  const dir = gitRepo('attest-gate-');
  const tree = { ...SPEC_ONLY_TREE, ...config?.tree };
  if (config) write(dir, 'attest.json', JSON.stringify(config));
  if (axes) write(dir, 'spec/hostile-axes.json', JSON.stringify(axes));
  mkdirSync(join(dir, 'spec', 'features'), { recursive: true });

  const receiptsFile = join(dir, '.receipts', 'receipts.json');
  const readReceipts = () =>
    existsSync(receiptsFile)
      ? JSON.parse(readFileSync(receiptsFile, 'utf8'))
      : { files: {} };
  const writeReceipts = (all) => {
    const now = treeOf(dir, tree);
    for (const entry of Object.values(all.files)) {
      entry.tree = now;
      if (!Object.hasOwn(entry, 'attest')) entry.attest = stampOf(dir);
    }
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(receiptsFile, JSON.stringify(all));
  };
  const refresh = () => {
    if (existsSync(receiptsFile)) writeReceipts(readReceipts());
  };
  const receipt = (file, tests) => {
    const all = readReceipts();
    all.files[file] = {
      sha1: sha1(readFileSync(join(dir, file))),
      tests: tests.map((t) => ({
        ancestors: [],
        status: 'passed',
        failing: false,
        assertions: 1,
        layers: [],
        ...t,
      })),
    };
    writeReceipts(all);
  };
  const put = (file, source, tests) => {
    write(dir, file, source);
    spawnSync('git', ['add', '--', file], { cwd: dir });
    if (tests) receipt(file, tests);
    else refresh();
  };
  const writeSpec = (spec, name = 'daily-recap.json') =>
    write(
      dir,
      `spec/features/${name}`,
      typeof spec === 'string' ? spec : JSON.stringify(spec),
    );
  const run = (...args) => runCli([...args, '--root', dir]);
  const json = (...args) => {
    const out = spawnSync('node', [CLI, ...args, '--json', '--root', dir], {
      encoding: 'utf8',
      timeout: 60000,
    });
    let body;
    try {
      body = JSON.parse(out.stdout);
    } catch {
      body = { notJson: `${out.stdout}${out.stderr}` };
    }
    return { status: out.status, body };
  };
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return {
    dir,
    put,
    receipt,
    refresh,
    writeSpec,
    run,
    json,
    cleanup,
    receiptsFile,
  };
};

const provenBy = (ids, tests) =>
  Object.fromEntries(
    ids.map((id) => [id, { sees: `what the person sees for ${id}`, tests }]),
  );

module.exports = { ALL_IDS, AXES, BASE_IDS, baseSpec, gateRepo, provenBy };
