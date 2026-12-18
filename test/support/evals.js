const { spawn, spawnSync } = require('child_process');
const {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign: edSign,
  verify: edVerify,
} = require('crypto');
const {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { CLI, REPO, git, write } = require('./repo');

const FIXTURES = join(__dirname, '..', 'fixtures', 'agent-evals');
const AGENT = join(FIXTURES, 'agent.js');
const KEY = 'agent-evals-test-key';
// An Ed25519 key pair as the eval takes it: the private half as base64 PKCS#8 DER, the public half as base64 SPKI DER.
const keyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64'),
    publicKey: publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
  };
};
const EVAL_KEY = keyPair();
const OTHER_KEY = keyPair();
const LOGIN = 'agent-evals-login-token';

// Every temp folder sits under the system temporary folder, never inside this repository,
// and goes when the test file ends.
const made = [];
const scratch = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
if (typeof afterAll === 'function')
  afterAll(() => {
    for (const dir of made.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// A missing file has no suites; its signature then matches no sig, never throws.
const sign = (suites, pair = EVAL_KEY) =>
  edSign(
    null,
    Buffer.from(JSON.stringify(suites) ?? ''),
    createPrivateKey({
      key: Buffer.from(pair.privateKey, 'base64'),
      format: 'der',
      type: 'pkcs8',
    }),
  ).toString('base64');
const hmacSign = (suites, key = KEY) =>
  createHmac('sha256', key)
    .update(JSON.stringify(suites) ?? '')
    .digest('hex');
const verifies = (file, pair = EVAL_KEY) => {
  try {
    return edVerify(
      null,
      Buffer.from(JSON.stringify(file?.suites) ?? ''),
      createPublicKey({
        key: Buffer.from(pair.publicKey, 'base64'),
        format: 'der',
        type: 'spki',
      }),
      Buffer.from(file.sig, 'base64'),
    );
  } catch {
    return false;
  }
};

const LABELS = { 'R:x': 'match', 'R:y': 'mismatch' };
const USAGE_LINE = {
  usage: {
    input_tokens: 1200,
    output_tokens: 300,
    cache_read_input_tokens: 50,
  },
  total_cost_usd: 0.12,
};
const USAGE = {
  input_tokens: 1200,
  output_tokens: 300,
  cache_read_input_tokens: 50,
  total_cost_usd: 0.12,
};
const costLine = (cost) => ({
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0 },
  total_cost_usd: cost,
});
const costUsage = (cost) => ({
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 0,
  total_cost_usd: cost,
});

const verdicts = (labels = LABELS, feature = 'recap') => ({
  verdicts: labels,
  feature,
});
// A run that does the labelled-verdicts task right and reports its usage.
const good = (labels = LABELS) => [verdicts(labels), { usage: USAGE_LINE }];
const bad = () => [
  verdicts({ 'R:x': 'mismatch', 'R:y': 'mismatch' }),
  { usage: USAGE_LINE },
];

const JUDGE_PROMPT = 'prompts/judge.md';
const RULE1 = 'RULE: give each case the verdict its test earns.';
const RULE2 = 'RULE: read the test before the verdict.';
const JUDGE_PROMPT_TEXT = `You judge whether each test checks what the person sees.\n${RULE1}\n${RULE2}\n`;

const taskOf = (suite, name) => `judge the recap tests of ${suite} ${name}`;

const judgeSuite = (over = {}) => ({
  prompt: JUDGE_PROMPT,
  grader: 'labelled-verdicts',
  model: 'model-a',
  runs: 2,
  pass: 1,
  timeoutSeconds: 60,
  maxCostUsd: 10,
  removals: [{ name: 'r1', case: 'c', text: RULE1 }],
  ...over,
});

const judgeCase = (suite, name, over = {}) => ({
  json: {
    task: taskOf(suite, name),
    feature: 'recap',
    labels: LABELS,
    ...over,
  },
  repo: 'judge-repo',
});

const GRILL_PROMPT = 'prompts/grill.md';
const GRILL_RULE = 'RULE: name the decision the spec leaves open.';
const GRILL_PROMPT_TEXT = `You grill a spec before it is built.\n${GRILL_RULE}\n`;
const GRILL_OUT = 'spec/grill/booking.judge.findings.json';

const finding = (over = {}) => ({
  axis: 'day-boundary',
  scenario:
    'A booking saved late in the evening for the next morning: is the reminder sent after midnight?',
  missing:
    'Which time zone decides the evening before: the phone or the place of the booking?',
  severity: 'high',
  routeTo: 'owner',
  ...over,
});
const findingsFile = (list) =>
  `${JSON.stringify({ side: 'judge', findings: list }, null, 2)}\n`;

const grillSuite = (over = {}) => ({
  prompt: GRILL_PROMPT,
  grader: 'planted-gap',
  model: 'model-a',
  runs: 2,
  pass: 1,
  timeoutSeconds: 60,
  maxCostUsd: 10,
  removals: [{ name: 'r1', case: 'c', text: GRILL_RULE }],
  ...over,
});

const grillTask = (suite, name) => `grill the booking spec of ${suite} ${name}`;
const grillCase = (suite, name, over = {}, files = {}) => ({
  json: {
    task: grillTask(suite, name),
    feature: 'booking',
    planted: { axis: 'day-boundary', words: ['midnight', 'zone'] },
    maxFindings: 2,
    reference: 'reference.json',
    ...over,
  },
  repo: 'grill-repo',
  files: { 'reference.json': findingsFile([finding()]), ...files },
});

const ARCH_PROMPT = 'prompts/architect.md';
const ARCH_RULE = 'RULE: the test must fail when the code is broken.';
const ARCH_PROMPT_TEXT = `You write one test for the case.\n${ARCH_RULE}\n`;
const TITLE = 'tax is added to a price';
const testSource = (body, title = TITLE) =>
  `const { withTax } = require('../src/price');\n\ntest(${JSON.stringify(title)}, () => {\n${body}\n});\n`;
const REFERENCE = testSource('  expect(withTax(100)).toBe(110);');

const architectSuite = (over = {}) => ({
  prompt: ARCH_PROMPT,
  grader: 'sabotage-proof',
  model: 'model-a',
  runs: 2,
  pass: 1,
  timeoutSeconds: 60,
  maxCostUsd: 10,
  removals: [{ name: 'r1', case: 'c', text: ARCH_RULE }],
  ...over,
});

const architectTask = (suite, name) => `write the tax test of ${suite} ${name}`;
const architectCase = (suite, name, over = {}, files = {}) => ({
  json: {
    task: architectTask(suite, name),
    test: { file: 'test/price.spec.js', title: TITLE },
    testPaths: ['test/'],
    sabotage: {
      file: 'src/price.js',
      find: 'amount + amount / 10',
      replace: 'amount',
    },
    reference: 'reference.spec.js',
    ...over,
  },
  repo: 'architect-repo',
  files: { 'reference.spec.js': REFERENCE, ...files },
});

// The fake agent: evals.agent runs it with its plan and the log it writes, both outside the run.
const fakeAgent = (plan = {}) => {
  const dir = scratch('eval-agent-');
  const planFile = join(dir, 'plan.json');
  const logFile = join(dir, 'log.jsonl');
  // The agent refuses any write that resolves into this repository.
  const withGuard = (p) => ({ ...p, protect: [...(p.protect ?? []), REPO] });
  writeFileSync(planFile, JSON.stringify(withGuard(plan)));
  const records = () =>
    existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return {
    dir,
    logFile,
    command: ['node', AGENT, planFile, logFile],
    setPlan: (next) => writeFileSync(planFile, JSON.stringify(withGuard(next))),
    records,
    starts: (task) =>
      records().filter(
        (r) => r.event === 'start' && (task === undefined || r.task === task),
      ),
  };
};

const putCase = (dir, suite, name, c) => {
  const folder = join(dir, 'evals', suite, name);
  mkdirSync(folder, { recursive: true });
  if (c.json !== undefined)
    write(
      folder,
      'case.json',
      typeof c.json === 'string' ? c.json : JSON.stringify(c.json, null, 2),
    );
  if (typeof c.repo === 'string')
    cpSync(join(FIXTURES, c.repo), join(folder, 'repo'), { recursive: true });
  for (const [rel, text] of Object.entries(c.files ?? {}))
    write(folder, rel, text);
};

const putSuite = (dir, name, { suite, cases = {} }) => {
  mkdirSync(join(dir, 'evals', name), { recursive: true });
  if (suite !== undefined)
    write(
      dir,
      `evals/${name}/suite.json`,
      typeof suite === 'string' ? suite : JSON.stringify(suite, null, 2),
    );
  for (const [caseName, c] of Object.entries(cases))
    putCase(dir, name, caseName, c);
};

// attest prints these lines itself; whatever else an eval engine prints is not contract.
const CONTRACT =
  /^(INVALID |BROKEN CASE |ANCHOR MISSING |NO AGENT: |NO EVAL KEY: |NO EVAL LOGIN: |EVAL FAILED |PROMPT SABOTAGE (SURVIVED|NOT RUN) |NOT EVALUATED |STALE EVAL |EVAL DUE |MISSING VALUE |UNKNOWN OPTION |UNEXPECTED ARGUMENT |[a-z0-9][a-z0-9-]*: (ready, cases \d+, removals \d+|result current, not run)$)/;
const attestLines = (lines) => lines.filter((l) => CONTRACT.test(l));
const otherLines = (lines) => lines.filter((l) => !CONTRACT.test(l));

const envFor = (tmp, extra) => {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: tmp,
    ATTEST_RECEIPT_KEY: KEY,
    CLAUDE_CODE_OAUTH_TOKEN: LOGIN,
    ...extra,
  };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return env;
};

// The gate holds only the public half: an evals object without a publicKey gets the test pair's.
const withKey = (cfg) =>
  cfg.evals &&
  typeof cfg.evals === 'object' &&
  !Array.isArray(cfg.evals) &&
  cfg.evals.publicKey === undefined
    ? { ...cfg, evals: { ...cfg.evals, publicKey: EVAL_KEY.publicKey } }
    : cfg;

// attest's own files, for a repo that runs its own copy of attest.
const ATTEST_OWN = [
  'cli.mjs',
  'package.json',
  'package-lock.json',
  'core',
  'adapters',
  'defaults',
  'packages/attest-evals',
];

const evalRepo = ({
  agent,
  config = {},
  files = {},
  suites = {},
  ownAttest = false,
} = {}) => {
  const dir = scratch('eval-repo-');
  git(dir, 'init', '-q');
  if (ownAttest)
    for (const name of ATTEST_OWN)
      cpSync(join(REPO, name), join(dir, name), { recursive: true });
  const writeConfig = (cfg) =>
    write(dir, 'attest.json', `${JSON.stringify(withKey(cfg), null, 2)}\n`);
  writeConfig(
    agent && config.evals === undefined
      ? { ...config, evals: { agent: agent.command } }
      : config,
  );
  write(dir, '.gitignore', 'node_modules\n.receipts/\n');
  write(dir, 'README.md', '# A project with eval suites\n');
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  for (const [name, s] of Object.entries(suites)) putSuite(dir, name, s);
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return wrapRepo(dir, ownAttest ? join(dir, 'cli.mjs') : CLI);
};

// The commands and files of a built repo; each wrap gets its own temporary folder for attest.
const wrapRepo = (dir, cli = CLI) => {
  const tmp = scratch('eval-tmp-');
  const writeConfig = (cfg) =>
    write(dir, 'attest.json', `${JSON.stringify(withKey(cfg), null, 2)}\n`);
  const signedFile = join(dir, 'evals', 'results.json');
  const unsignedFile = join(dir, '.receipts', 'evals.json');
  const read = (file) =>
    existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const resultsText = () => read(signedFile);
  const keyFile = (pair = EVAL_KEY) => {
    const file = join(scratch('eval-key-'), 'eval.key');
    writeFileSync(file, `${pair.privateKey ?? pair}\n`);
    return file;
  };
  const run = (
    args,
    { cwd = dir, env = {}, timeout = 600000, signed = false } = {},
  ) => {
    const out = spawnSync('node', [cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout,
      env: envFor(tmp, {
        ...(signed ? { ATTEST_EVAL_KEY_FILE: keyFile() } : {}),
        ...env,
      }),
    });
    return {
      status: out.status,
      lines: `${out.stdout}${out.stderr}`.trim().split('\n').filter(Boolean),
    };
  };
  return {
    dir,
    tmp,
    signedFile,
    unsignedFile,
    keyFile,
    run,
    eval: (args = [], opts) => {
      const out = run(['eval', ...args], opts);
      return { status: out.status, lines: attestLines(out.lines) };
    },
    gate: (args = [], opts) => run(['gate', ...args], opts),
    spawnEval: (args = [], { env = {}, signed = false } = {}) =>
      spawn('node', [cli, 'eval', ...args], {
        cwd: dir,
        env: envFor(tmp, {
          ...(signed ? { ATTEST_EVAL_KEY_FILE: keyFile() } : {}),
          ...env,
        }),
        stdio: 'ignore',
      }),
    put: (rel, text) => write(dir, rel, text),
    read: (rel) => readFileSync(join(dir, rel), 'utf8'),
    remove: (rel) => rmSync(join(dir, rel), { recursive: true, force: true }),
    config: writeConfig,
    suite: (name, s) => putSuite(dir, name, s),
    commit: (message = 'change') => {
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', message, '--allow-empty');
      return git(dir, 'rev-parse', 'HEAD');
    },
    git: (...args) => git(dir, ...args),
    written: () => existsSync(signedFile) || existsSync(unsignedFile),
    results: () => {
      const text = read(unsignedFile);
      return text === undefined ? undefined : JSON.parse(text);
    },
    resultsText,
    unsignedText: () => read(unsignedFile),
    unsignedResults: () => {
      const text = read(unsignedFile);
      return text === undefined ? undefined : JSON.parse(text);
    },
    signedResults: () => {
      const text = read(signedFile);
      return text === undefined ? undefined : JSON.parse(text);
    },
    // A file the gate reads: evals/results.json, as a person committed it.
    writeResults: (body) => {
      mkdirSync(join(dir, 'evals'), { recursive: true });
      writeFileSync(
        signedFile,
        typeof body === 'string' ? body : JSON.stringify(body),
      );
    },
  };
};

// A copy of a built repo, its node_modules link kept as a link.
const copyRepo = (repo) => {
  const dir = scratch('eval-copy-');
  cpSync(repo.dir, dir, { recursive: true, verbatimSymlinks: true });
  return wrapRepo(dir);
};

const oneDecimal = (s) =>
  typeof s === 'number' &&
  Number.isFinite(s) &&
  s >= 0 &&
  Number(s.toFixed(1)) === s;

const byJson = (a, b) =>
  JSON.stringify(a) < JSON.stringify(b)
    ? -1
    : JSON.stringify(a) > JSON.stringify(b)
      ? 1
      : 0;

// Run order is the engine's to choose, so runs compare as a sorted list; seconds become S once
// each is a number with one decimal, and the stamp becomes STAMP once it is one sha256 per key.
const normalizeRuns = (runs) =>
  (Array.isArray(runs) ? runs : [runs])
    .map((r) => ({
      ...r,
      seconds: oneDecimal(r?.seconds) ? 'S' : `not one decimal: ${r?.seconds}`,
    }))
    .sort(byJson);

const normalizeSuite = (s) => ({
  ...s,
  stamp:
    s?.stamp &&
    typeof s.stamp === 'object' &&
    Object.keys(s.stamp).length &&
    Object.values(s.stamp).every((v) => /^[0-9a-f]{64}$/.test(v))
      ? 'STAMP'
      : s?.stamp,
  cases: (s?.cases ?? []).map((c) => ({ ...c, runs: normalizeRuns(c.runs) })),
  removals: (s?.removals ?? []).map((r) => ({
    ...r,
    runs: normalizeRuns(r.runs),
  })),
});

const normalize = (results) =>
  results && {
    ...results,
    suites: Array.isArray(results.suites)
      ? results.suites.map(normalizeSuite)
      : results.suites,
  };

const passedRun = (usage = USAGE) => ({
  verdict: 'passed',
  reason: null,
  seconds: 'S',
  usage,
});
const failedRun = (reason, usage = USAGE) => ({
  verdict: 'failed',
  reason,
  seconds: 'S',
  usage,
});
const notRun = (maxCostUsd) => ({
  verdict: 'failed',
  reason: `not run: budget of $${maxCostUsd.toFixed(2)} reached`,
  seconds: 'S',
  usage: null,
});
const caseEntry = (name, verdict, passed, runs) => ({
  case: name,
  verdict,
  passed,
  runs: [...runs].sort(byJson),
});
const removalEntry = (name, caseName, verdict, passed, runs) => ({
  removal: name,
  case: caseName,
  verdict,
  passed,
  runs: [...runs].sort(byJson),
});
const times = (n, run) => Array.from({ length: n }, () => run);

// Every file under a folder, as repository paths with forward slashes.
const filesUnder = (root, rel) => {
  const full = join(root, rel);
  if (!existsSync(full)) return [];
  return readdirSync(full)
    .sort()
    .flatMap((name) => {
      const path = `${rel}/${name}`;
      const stat = lstatSync(join(root, path));
      return stat.isDirectory() ? filesUnder(root, path) : [path];
    });
};

// Folders an eval run made under the temporary folder and left behind.
const runFoldersLeft = (tmp) =>
  readdirSync(tmp).filter((name) => {
    const full = join(tmp, name);
    return (
      lstatSync(full).isDirectory() &&
      ['prompt.md', 'repo'].some((entry) => existsSync(join(full, entry)))
    );
  });

// A killed process the init has not reaped yet is a zombie: it no longer runs.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
    encoding: 'utf8',
  });
  return ps.status === 0 && !ps.stdout.trim().startsWith('Z');
};

const until = async (ready, ms = 60000) => {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};

const exitOf = (child) =>
  new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );

const cliVersion = () =>
  spawnSync('node', [CLI, '--version'], { encoding: 'utf8' }).stdout.trim();

module.exports = {
  AGENT,
  ARCH_PROMPT,
  ARCH_PROMPT_TEXT,
  ARCH_RULE,
  FIXTURES,
  GRILL_OUT,
  GRILL_PROMPT,
  GRILL_PROMPT_TEXT,
  GRILL_RULE,
  REFERENCE,
  TITLE,
  architectCase,
  architectSuite,
  architectTask,
  finding,
  findingsFile,
  grillCase,
  grillSuite,
  grillTask,
  testSource,
  JUDGE_PROMPT,
  JUDGE_PROMPT_TEXT,
  EVAL_KEY,
  OTHER_KEY,
  KEY,
  LABELS,
  LOGIN,
  RULE1,
  RULE2,
  USAGE,
  USAGE_LINE,
  alive,
  attestLines,
  bad,
  caseEntry,
  cliVersion,
  copyRepo,
  costLine,
  costUsage,
  evalRepo,
  exitOf,
  failedRun,
  fakeAgent,
  filesUnder,
  good,
  judgeCase,
  judgeSuite,
  normalize,
  notRun,
  oneDecimal,
  otherLines,
  passedRun,
  removalEntry,
  runFoldersLeft,
  scratch,
  sha256,
  hmacSign,
  sign,
  verifies,
  taskOf,
  times,
  until,
  verdicts,
};
