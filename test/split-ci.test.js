const { spawnSync } = require('child_process');
const {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const yaml = require('js-yaml');
const { evaluate } = require('./support/expression');
const { REPO, git, gitRepo, sha1, treeOf, write } = require('./support/repo');
const { stampOf } = require('../core/receipts.cjs');

jest.setTimeout(120000);

const WORKFLOW = join(REPO, '.github', 'workflows', 'test.yml');
const UBUNTU_22 = { os: 'ubuntu-latest', node: 22 };
const MACOS_24 = { os: 'macos-latest', node: 24 };
const MACHINES = ['ubuntu-latest', 'macos-latest'].flatMap((os) =>
  [22, 24].map((node) => ({ os, node })),
);
const WORK = ['tests-1-of-2', 'tests-2-of-2'];
const CASES = ['cases-1-of-4', 'cases-2-of-4', 'cases-3-of-4', 'cases-4-of-4'];

const artifact = ({ os, node }, work) => `receipts-${os}-node${node}-${work}`;
const machineName = ({ os, node }) => `${os}-node${node}`;
const isJudge = ({ os, node }) => os === 'ubuntu-latest' && node === 22;

const TODAY = {
  'Merge gate': 'node cli.mjs gate --merge',
  'Nothing loosened since the base branch':
    'node cli.mjs gate --merge --base "origin/$BASE" $ACCEPT',
};
const CHECKS = [
  ...Object.keys(TODAY),
  'The last released attest also judges this change',
];

const SPEC = {
  feature: 'prices',
  tier: 'T1',
  status: 'building',
  rules: [
    {
      id: 'tax',
      ears: 'WHEN a price is shown THE receipt SHALL show the tax',
    },
  ],
  cases: {
    'R:tax': {
      sees: 'the receipt shows the tax beside the price',
      tests: ['test/a.test.js > a > tax'],
    },
  },
};

const verdict = (i) => ({
  feature: 'prices',
  name: `tax case ${i + 1}`,
  verdict: 'caught',
  test: 'test/a.test.js',
  testName: 'a > tax',
  inputs: `input-${i + 1}`,
});

const needsOf = (proven, result = 'success') => ({
  plan: { outputs: { proven } },
  test: { result },
});

const workflow = () => yaml.safeLoad(readFileSync(WORKFLOW, 'utf8'));

const job = (name) => {
  const found = workflow().jobs?.[name];
  if (!found) throw new Error(`no ${name} job in test.yml`);
  return found;
};

const stepIn = (found, name) => {
  const step = (found.steps ?? []).find((s) => s.name === name);
  if (!step) throw new Error(`no step named ${name}`);
  return step;
};

const stepWithId = (found, id) => {
  const step = (found.steps ?? []).find((s) => s.id === id);
  if (!step) throw new Error(`no step with id ${id}`);
  return step;
};

const dirs = [];

const tempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

const tempRepo = (prefix) => {
  const dir = gitRepo(prefix);
  dirs.push(dir);
  return dir;
};

const runScript = (script, { cwd, env = {} } = {}) => {
  const dir = tempDir('attest-split-step-');
  const file = join(dir, 'step.sh');
  writeFileSync(file, script);
  const merged = { ...process.env, ...env };
  delete merged.ATTEST_RECEIPT_KEY;
  delete merged.ATTEST_RECEIPT_KEY_FILE;
  const res = spawnSync('bash', ['-e', file], {
    cwd,
    encoding: 'utf8',
    timeout: 90000,
    env: merged,
  });
  const stdout = (res.stdout ?? '').trim();
  const stderr = (res.stderr ?? '').trim();
  return {
    status: res.status,
    stdout,
    stderr,
    out: `${stdout}\n${stderr}`.split('\n').filter(Boolean),
  };
};

const project = () => {
  const root = tempRepo('attest-split-project-');
  write(root, 'cli.mjs', `import ${JSON.stringify(join(REPO, 'cli.mjs'))};\n`);
  write(root, 'spec/hostile-axes.json', '[]\n');
  write(root, 'spec/features/prices.json', JSON.stringify(SPEC));
  write(root, 'test/a.test.js', "test('tax', () => {});\n");
  write(root, 'test/b.test.js', "test('other', () => {});\n");
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'project');
  const tree = treeOf(root);
  const attest = stampOf(root);
  const entries = ({ os, node }) => ({
    'test/a.test.js': {
      sha1: sha1(readFileSync(join(root, 'test/a.test.js'))),
      tree,
      attest,
      machine: { os, node: String(node) },
      tests: [
        {
          title: 'tax',
          ancestors: ['a'],
          status: 'passed',
          failing: false,
          assertions: 2,
          layers: [],
        },
      ],
    },
    'test/b.test.js': {
      sha1: sha1(readFileSync(join(root, 'test/b.test.js'))),
      tree,
      attest,
      machine: { os, node: String(node) },
      tests: [
        {
          title: 'other',
          ancestors: ['b'],
          status: 'passed',
          failing: false,
          assertions: 1,
          layers: [],
        },
      ],
    },
  });
  return { root, tree, entries };
};

const putPart = (dir, receipts, sabotage) => {
  mkdirSync(dir, { recursive: true });
  if (receipts)
    writeFileSync(join(dir, 'receipts.json'), JSON.stringify(receipts));
  if (sabotage)
    writeFileSync(join(dir, 'sabotage.json'), JSON.stringify(sabotage));
};

const fillParts = (
  made,
  runner,
  machines = MACHINES,
  { skip = null, statusOn = null } = {},
) => {
  for (const machine of machines) {
    const entries = made.entries(machine);
    for (const work of WORK) {
      if (skip === `${machineName(machine)}/${work}`) continue;
      const file =
        work === 'tests-1-of-2' ? 'test/a.test.js' : 'test/b.test.js';
      const entry = JSON.parse(JSON.stringify(entries[file]));
      if (
        statusOn &&
        statusOn.machine === machineName(machine) &&
        statusOn.file === file
      )
        entry.tests = entry.tests.map((t) => ({
          ...t,
          status: statusOn.status,
        }));
      putPart(join(runner, 'parts', artifact(machine, work)), {
        files: { [file]: entry },
      });
    }
    if (isJudge(machine))
      CASES.forEach((work, i) =>
        putPart(join(runner, 'parts', artifact(machine, work)), undefined, {
          cases: [verdict(i)],
        }),
      );
  }
};

const sortedCases = (cases) =>
  [...cases].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const scopeStep = () => {
  const plan = job('plan');
  const scope = stepWithId(plan, 'scope');
  expect(scope.env.EVENT).toBe('${{ github.event_name }}');
  return scope.run;
};

const parseOutputs = (file) => {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const found = /^([A-Za-z_][\w-]*)=(.*)$/.exec(line);
    if (found) out[found[1]] = JSON.parse(found[2]);
  }
  return out;
};

const scope = (
  script,
  {
    event,
    base = { 'README.md': 'base\n' },
    add = {},
    remove = [],
    rename = null,
    empty = false,
    single = false,
  } = {},
) => {
  const dir = tempRepo('attest-split-scope-');
  for (const [file, body] of Object.entries(base)) write(dir, file, body);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  if (!single) {
    git(dir, 'checkout', '-q', '-b', 'pull');
    if (rename) {
      mkdirSync(join(dir, rename[1], '..'), { recursive: true });
      git(dir, 'mv', rename[0], rename[1]);
    }
    for (const file of remove) git(dir, 'rm', '-q', file);
    for (const [file, body] of Object.entries(add)) write(dir, file, body);
    if (empty) git(dir, 'commit', '-q', '--allow-empty', '-m', 'nothing');
    else {
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'pull');
    }
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', 'pull', '-m', 'merge');
  }
  const output = join(dir, 'github-output');
  writeFileSync(output, '');
  const res = runScript(script, {
    cwd: dir,
    env: { EVENT: event, GITHUB_OUTPUT: output },
  });
  return { res, outputs: parseOutputs(output) };
};

describe('the tests workflow split over machines', () => {
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  it('the tests run in 2 parts on each machine the plan names and the cases in 4 parts', () => {
    const test = job('test');
    expect([].concat(test.needs ?? [])).toEqual(['plan']);
    const strategy = test.strategy ?? {};
    expect(strategy['fail-fast']).toBe(false);
    const matrix = strategy.matrix ?? {};
    expect(Object.keys(matrix).sort()).toEqual(['include', 'machine', 'work']);
    expect(matrix.machine).toBe('${{ fromJSON(needs.plan.outputs.machines) }}');
    expect(matrix.work).toEqual(WORK);
    expect(matrix.include).toEqual(
      CASES.map((work) => ({ machine: UBUNTU_22, work })),
    );
    expect(test['runs-on']).toBe('${{ matrix.machine.os }}');
    expect(test.name).toBe(
      '${{ matrix.machine.os }}, node ${{ matrix.machine.node }}, ${{ matrix.work }}',
    );
    expect(
      (test.steps ?? []).find((s) => s.uses === 'actions/setup-node@v4')
        ?.with?.['node-version'],
    ).toBe('${{ matrix.machine.node }}');
    const upload = (test.steps ?? []).find(
      (s) => s.uses === 'actions/upload-artifact@v4',
    );
    expect(upload?.with?.name).toBe(
      'receipts-${{ matrix.machine.os }}-node${{ matrix.machine.node }}-${{ matrix.work }}',
    );
  });

  it('each part starts jest or sabotage with its own share', () => {
    const test = job('test');
    const tests = stepIn(test, 'Tests');
    const sabotage = stepIn(test, 'Every sabotage case is caught');
    expect(tests.env.WORK).toBe('${{ matrix.work }}');
    expect(sabotage.env.WORK).toBe('${{ matrix.work }}');
    expect(sabotage.env.KEPT).toBe(
      '${{ steps.verdicts.outputs.cache-matched-key }}',
    );
    const bin = tempDir('attest-split-bin-');
    const npx = join(bin, 'npx');
    writeFileSync(
      npx,
      '#!/bin/sh\nexec node -e \'console.log(JSON.stringify(process.argv.slice(1)))\' "$@"\n',
    );
    chmodSync(npx, 0o755);
    const path = `${bin}:${process.env.PATH ?? ''}`;
    const share = (work) =>
      work.replace(/^(tests|cases)-/, '').replace('-of-', '/');
    const jest = (work) => {
      const res = runScript(tests.run, {
        cwd: tempDir('attest-split-jest-'),
        env: { WORK: work, PATH: path },
      });
      return res.out.filter(
        (l) => l === JSON.stringify(['jest', `--shard=${share(work)}`]),
      );
    };
    expect(jest('tests-2-of-2')).toHaveLength(1);
    expect(jest('tests-1-of-2')).toHaveLength(1);
    const root = tempRepo('attest-split-sabotage-');
    writeFileSync(
      join(root, 'cli.mjs'),
      'process.stdout.write(JSON.stringify(process.argv.slice(2)) + "\\n");\n',
    );
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'fake cli');
    const shard = (work) => {
      const res = runScript(sabotage.run, {
        cwd: root,
        env: { WORK: work, KEPT: '' },
      });
      return res.out.filter(
        (l) => l === JSON.stringify(['sabotage', '--shard', share(work)]),
      );
    };
    expect(shard('cases-3-of-4')).toHaveLength(1);
    expect(shard('cases-1-of-4')).toHaveLength(1);
  });

  it('the join step puts every machine where the merge gate reads it', () => {
    const merge = job('merge');
    const joinStep = stepIn(merge, 'Join the results of every machine');
    expect(joinStep.env.MACHINES).toBe('${{ needs.plan.outputs.machines }}');
    expect(joinStep.env.OS).toBeUndefined();
    expect(joinStep.env.NODE).toBeUndefined();
    const made = project();
    const runner = tempDir('attest-split-runner-');
    fillParts(made, runner);
    const res = runScript(joinStep.run, {
      cwd: made.root,
      env: {
        MACHINES: JSON.stringify(MACHINES),
        RUNNER_TEMP: runner,
      },
    });
    expect(res.status).toBe(0);
    const judge = { os: 'ubuntu-latest', node: 22 };
    expect(
      JSON.parse(
        readFileSync(join(made.root, '.receipts', 'receipts.json'), 'utf8'),
      ),
    ).toEqual({ files: made.entries(judge) });
    expect(
      sortedCases(
        JSON.parse(
          readFileSync(join(made.root, '.receipts', 'sabotage.json'), 'utf8'),
        ).cases,
      ),
    ).toEqual(sortedCases([0, 1, 2, 3].map(verdict)));
    const jobs = join(made.root, '.receipts', 'jobs');
    expect(
      readdirSync(jobs, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(),
    ).toEqual(MACHINES.map(machineName).sort());
    for (const machine of MACHINES)
      expect(
        JSON.parse(
          readFileSync(
            join(jobs, machineName(machine), 'receipts.json'),
            'utf8',
          ),
        ),
      ).toEqual({ files: made.entries(machine) });
    expect(
      res.out.filter((l) => l === 'prices: 1 cases covered, 0 waived'),
    ).toHaveLength(4);
    expect(
      res.out.filter(
        (l) => l === 'joined 2 tests from 2 files and 4 sabotage verdicts',
      ),
    ).toHaveLength(1);
  });

  it('the join step fails when one machine skipped a test that passed on the others', () => {
    const merge = job('merge');
    const joinStep = stepIn(merge, 'Join the results of every machine');
    const made = project();
    const runner = tempDir('attest-split-runner-');
    fillParts(made, runner, MACHINES, {
      statusOn: {
        machine: 'macos-latest-node24',
        file: 'test/a.test.js',
        status: 'skipped',
      },
    });
    const res = runScript(joinStep.run, {
      cwd: made.root,
      env: {
        MACHINES: JSON.stringify(MACHINES),
        RUNNER_TEMP: runner,
      },
    });
    expect(res.status).toBe(1);
    expect(res.out).toContain(
      'SKIPPED TEST prices R:tax test/a.test.js > a > tax',
    );
  });

  it('the join step fails when the results of one part are missing', () => {
    const merge = job('merge');
    const joinStep = stepIn(merge, 'Join the results of every machine');
    const made = project();
    const runner = tempDir('attest-split-runner-');
    fillParts(made, runner, MACHINES, {
      skip: 'macos-latest-node22/tests-2-of-2',
    });
    const missing = join(
      runner,
      'parts',
      'receipts-macos-latest-node22-tests-2-of-2',
    );
    const res = runScript(joinStep.run, {
      cwd: made.root,
      env: {
        MACHINES: JSON.stringify(MACHINES),
        RUNNER_TEMP: runner,
      },
    });
    expect(res.status).toBe(1);
    expect(res.out).toContain(
      `INVALID ${missing}: holds no receipts.json and no sabotage.json`,
    );
  });

  it('the join step fails when a whole machine is missing, and passes a documents plan with one machine', () => {
    const merge = job('merge');
    const joinStep = stepIn(merge, 'Join the results of every machine');
    const made = project();
    const runner = tempDir('attest-split-runner-');
    fillParts(
      made,
      runner,
      MACHINES.filter((m) => m.os === 'ubuntu-latest'),
    );
    const res = runScript(joinStep.run, {
      cwd: made.root,
      env: {
        MACHINES: JSON.stringify(MACHINES),
        RUNNER_TEMP: runner,
      },
    });
    expect(res.status).toBe(1);
    const missing = MACHINES.filter((m) => m.os === 'macos-latest').flatMap(
      (machine) =>
        WORK.map(
          (work) =>
            `INVALID ${join(runner, 'parts', artifact(machine, work))}: holds no receipts.json and no sabotage.json`,
        ),
    );
    const invalid = res.out.filter((l) => l.startsWith('INVALID '));
    expect(invalid.length).toBeGreaterThan(0);
    for (const line of invalid) expect(missing).toContain(line);

    const documents = project();
    const documentsRunner = tempDir('attest-split-runner-');
    fillParts(documents, documentsRunner, [UBUNTU_22]);
    const passed = runScript(joinStep.run, {
      cwd: documents.root,
      env: {
        MACHINES: JSON.stringify([UBUNTU_22]),
        RUNNER_TEMP: documentsRunner,
      },
    });
    expect(passed.status).toBe(0);
    expect(
      JSON.parse(
        readFileSync(
          join(documents.root, '.receipts', 'receipts.json'),
          'utf8',
        ),
      ),
    ).toEqual({
      files: documents.entries({ os: 'ubuntu-latest', node: 22 }),
    });
    expect(
      passed.out.filter((l) => l === 'prices: 1 cases covered, 0 waived'),
    ).toHaveLength(1);
    expect(
      passed.out.filter(
        (l) => l === 'joined 2 tests from 2 files and 4 sabotage verdicts',
      ),
    ).toHaveLength(1);
  });

  it('the join step passes a two-machine plan with the parts of ubuntu node 22 and macos node 24 only', () => {
    const joinStep = stepIn(job('merge'), 'Join the results of every machine');
    const made = project();
    const runner = tempDir('attest-split-runner-');
    fillParts(made, runner, [UBUNTU_22, MACOS_24]);
    const res = runScript(joinStep.run, {
      cwd: made.root,
      env: {
        MACHINES: JSON.stringify([UBUNTU_22, MACOS_24]),
        RUNNER_TEMP: runner,
      },
    });
    expect(res.status).toBe(0);
    const jobs = join(made.root, '.receipts', 'jobs');
    expect(readdirSync(jobs).sort()).toEqual([
      'macos-latest-node24',
      'ubuntu-latest-node22',
    ]);
    expect(
      JSON.parse(
        readFileSync(join(made.root, '.receipts', 'receipts.json'), 'utf8'),
      ),
    ).toEqual({ files: made.entries(UBUNTU_22) });
    expect(
      res.out.filter((l) => l === 'prices: 1 cases covered, 0 waived'),
    ).toHaveLength(2);
  });

  it('the join step fails when a two-machine plan has no parts for macos node 24, or misses one of them', () => {
    const joinStep = stepIn(job('merge'), 'Join the results of every machine');
    const two = JSON.stringify([UBUNTU_22, MACOS_24]);
    const missingLine = (runner, work) =>
      `INVALID ${join(runner, 'parts', artifact(MACOS_24, work))}: holds no receipts.json and no sabotage.json`;

    const noMac = project();
    const noMacRunner = tempDir('attest-split-runner-');
    fillParts(noMac, noMacRunner, [UBUNTU_22]);
    const whole = runScript(joinStep.run, {
      cwd: noMac.root,
      env: { MACHINES: two, RUNNER_TEMP: noMacRunner },
    });
    expect(whole.status).toBe(1);
    expect(whole.out).toContain(missingLine(noMacRunner, 'tests-1-of-2'));

    const onePart = project();
    const onePartRunner = tempDir('attest-split-runner-');
    fillParts(onePart, onePartRunner, [UBUNTU_22, MACOS_24], {
      skip: 'macos-latest-node24/tests-2-of-2',
    });
    const part = runScript(joinStep.run, {
      cwd: onePart.root,
      env: { MACHINES: two, RUNNER_TEMP: onePartRunner },
    });
    expect(part.status).toBe(1);
    expect(part.out).toContain(missingLine(onePartRunner, 'tests-2-of-2'));
  });

  it.each([
    ['names no machine', '[]'],
    ['is not a list that reads', 'ubuntu-latest'],
  ])('the join step fails when the plan %s', (_what, machines) => {
    const joinStep = stepIn(job('merge'), 'Join the results of every machine');
    const made = project();
    const runner = tempDir('attest-split-runner-');
    fillParts(made, runner, MACHINES);
    const res = runScript(joinStep.run, {
      cwd: made.root,
      env: { MACHINES: machines, RUNNER_TEMP: runner },
    });
    expect(res.status).toBe(1);
    expect(res.out).toContain(
      `INVALID ${join('.receipts', 'jobs', 'ubuntu-latest-node22')}: holds no receipts.json and no sabotage.json`,
    );
  });

  it('the merge gate fails and is never skipped when the plan or a part did not pass, and keeps its three checks', () => {
    const merge = job('merge');
    expect(merge.name).toBe('merge gate');
    expect([].concat(merge.needs ?? [])).toEqual(['plan', 'test']);
    expect(evaluate(merge.if, { cancelled: false })).toBe(true);
    expect(evaluate(merge.if, { cancelled: true })).toBe(false);
    const first = (merge.steps ?? [])[0] ?? {};
    expect(first.name).toBe('Every part passed');
    expect(first.run?.trim()).toBe('exit 1');
    expect(first['continue-on-error']).toBeUndefined();
    const fails = (result, proven) =>
      evaluate(first.if, { needs: needsOf(proven, result) });
    expect([fails('success', 'false'), fails('success', 'true')]).toEqual([
      false,
      false,
    ]);
    expect([fails('failure', 'false'), fails('failure', 'true')]).toEqual([
      true,
      true,
    ]);
    expect([fails('cancelled', 'false'), fails('cancelled', 'true')]).toEqual([
      true,
      true,
    ]);
    expect([fails('skipped', 'false'), fails('skipped', 'true')]).toEqual([
      true,
      false,
    ]);
    expect(fails('skipped', '')).toBe(true);
    for (const name of Object.keys(TODAY))
      expect(stepIn(merge, name).run).toBe(TODAY[name]);
    expect((merge.steps ?? []).map((s) => s.name).slice(-3)).toEqual(CHECKS);
  });

  it('results are saved for the exact merge commit before any gate step', () => {
    const merge = job('merge');
    const steps = merge.steps ?? [];
    const names = steps.map((s) => s.name);
    const index = (name) => names.indexOf(name);
    const download = stepIn(merge, 'Results of this run');
    expect(download.uses).toBe('actions/download-artifact@v4');
    expect(download.with.path).toBe('${{ runner.temp }}/parts');
    expect(download.with.pattern).toBe('receipts-*');
    expect(
      evaluate(download.if, {
        github: { event_name: 'pull_request' },
        needs: needsOf('false'),
      }),
    ).toBe(true);
    expect(
      evaluate(download.if, {
        github: { event_name: 'pull_request' },
        needs: needsOf('true'),
      }),
    ).toBe(false);
    expect(
      evaluate(download.if, {
        github: { event_name: 'push' },
        needs: needsOf('false'),
      }),
    ).toBe(true);
    const save = stepIn(merge, 'Keep the results for a label');
    expect(save.uses).toBe('actions/cache/save@v4');
    expect(save.with.path).toBe('${{ runner.temp }}/parts');
    expect(save.with.key).toBe('proof-${{ github.sha }}');
    const at = (event_name, proven) =>
      evaluate(save.if, {
        github: { event_name },
        needs: needsOf(proven),
      });
    expect(at('pull_request', 'false')).toBe(true);
    expect(at('pull_request', 'true')).toBe(false);
    expect(at('push', 'false')).toBe(false);
    expect(index('Keep the results for a label')).toBeGreaterThan(
      index('Every part passed'),
    );
    for (const gate of CHECKS)
      expect(index('Keep the results for a label')).toBeLessThan(index(gate));
  });

  it('only a label event looks for earlier results, and only for the same merge commit', () => {
    const plan = job('plan');
    const checkout = (plan.steps ?? []).find(
      (s) => s.uses === 'actions/checkout@v4',
    );
    expect(checkout?.with?.['fetch-depth']).toBe(2);
    const scope = stepWithId(plan, 'scope');
    expect(scope.env.EVENT).toBe('${{ github.event_name }}');
    const proven = stepWithId(plan, 'proven');
    expect(proven.uses).toBe('actions/cache/restore@v4');
    expect(proven.with.key).toBe('proof-${{ github.sha }}');
    expect(proven.with['lookup-only']).toBe(true);
    expect(proven.with['restore-keys']).toBeUndefined();
    const at = (action) =>
      evaluate(proven.if, {
        github: { event_name: 'pull_request', event: { action } },
      });
    expect(at('labeled')).toBe(true);
    expect(at('unlabeled')).toBe(true);
    expect(at('opened')).toBe(false);
    expect(at('synchronize')).toBe(false);
    expect(at('reopened')).toBe(false);
    expect(plan.outputs).toEqual({
      machines: '${{ steps.scope.outputs.machines }}',
      proven: '${{ steps.proven.outputs.cache-hit }}',
    });
    expect(job('plugin').if).toBeUndefined();
  });

  it('found results are judged by the same steps without running the parts', () => {
    const test = job('test');
    expect(
      evaluate(test.if, {
        github: { event_name: 'pull_request' },
        needs: needsOf('true'),
      }),
    ).toBe(false);
    expect(
      evaluate(test.if, {
        github: { event_name: 'pull_request' },
        needs: needsOf('false'),
      }),
    ).toBe(true);
    const merge = job('merge');
    const restore = stepIn(merge, 'Results of the earlier run');
    expect(restore.uses).toBe('actions/cache/restore@v4');
    expect(restore.with.path).toBe('${{ runner.temp }}/parts');
    expect(restore.with.key).toBe('proof-${{ github.sha }}');
    expect(restore.with['fail-on-cache-miss']).toBe(true);
    const at = (proven) =>
      evaluate(restore.if, {
        github: { event_name: 'pull_request' },
        needs: needsOf(proven),
      });
    expect(at('true')).toBe(true);
    expect(at('false')).toBe(false);
    expect(at('')).toBe(false);
    expect(
      stepIn(merge, 'Join the results of every machine').if,
    ).toBeUndefined();
    for (const name of CHECKS) {
      const gate = stepIn(merge, name);
      expect(
        gate.if === undefined
          ? true
          : evaluate(gate.if, {
              github: { event_name: 'pull_request' },
              needs: needsOf('true'),
            }),
      ).toBe(true);
    }
  });

  it('a pull request that changes only documents runs the tests on ubuntu node 22 only', () => {
    const script = scopeStep();
    const { res, outputs } = scope(script, {
      event: 'pull_request',
      add: {
        'docs/a.md': 'a\n',
        'spec/b.json': '{}\n',
        'intent/c': 'c\n',
        'sabotage/d.json': '{}\n',
        'README.md': 'changed\n',
      },
    });
    expect(res.status).toBe(0);
    expect(outputs).toEqual({ machines: [UBUNTU_22] });
  });

  it('any other file, a rename out of the code or no listed file runs ubuntu node 22 and macos node 24, and a push runs all four machines', () => {
    const script = scopeStep();
    const two = { machines: [UBUNTU_22, MACOS_24] };
    const cases = [
      ['another file', { add: { 'core/a.mjs': 'x\n' } }],
      ['package.json', { add: { 'package.json': '{}\n' } }],
      ['docs.js', { add: { 'docs.js': 'x\n' } }],
      ['test/docs', { add: { 'test/docs/a.js': 'x\n' } }],
      [
        'a removed source file',
        {
          base: { 'README.md': 'base\n', 'core/gone.mjs': 'x\n' },
          remove: ['core/gone.mjs'],
        },
      ],
      [
        'a rename out of the code',
        {
          base: { 'README.md': 'base\n', 'core/a.mjs': 'x\n' },
          rename: ['core/a.mjs', 'docs/a.md'],
        },
      ],
      ['no changed file', { empty: true }],
      ['a parent that is not there', { single: true }],
    ];
    for (const [name, options] of cases) {
      const { res, outputs } = scope(script, {
        event: options.event ?? 'pull_request',
        ...options,
      });
      expect([name, res.status, outputs]).toEqual([name, 0, two]);
    }
    for (const add of [{ 'docs/a.md': 'a\n' }, { 'core/a.mjs': 'x\n' }]) {
      const { res, outputs } = scope(script, { event: 'push', add });
      expect([add, res.status, outputs]).toEqual([
        add,
        0,
        {
          machines: [
            UBUNTU_22,
            { os: 'ubuntu-latest', node: 24 },
            { os: 'macos-latest', node: 22 },
            MACOS_24,
          ],
        },
      ]);
    }
  });
});
