const { spawnSync } = require('child_process');
const {
  cpSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  symlinkSync,
} = require('fs');
const { join } = require('path');
const { REPO, git, write } = require('./support/repo');
const { attestLines, fakeAgent, scratch } = require('./support/evals');

jest.setTimeout(600000);

const SUITES = {
  'spec-grill': {
    prompt: 'claude/skills/spec-grill/SKILL.md',
    grader: 'planted-gap',
  },
  'test-architect': {
    prompt: 'claude/agents/test-architect.md',
    grader: 'sabotage-proof',
  },
  'test-judge': {
    prompt: 'claude/agents/test-judge.md',
    grader: 'labelled-verdicts',
  },
};
const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(join(REPO, path), 'utf8'));
  } catch {
    return undefined;
  }
};
const caseFolders = (suite) => {
  const dir = join(REPO, 'evals', suite);
  return existsSync(dir)
    ? readdirSync(dir).filter((n) => lstatSync(join(dir, n)).isDirectory())
    : [];
};

describe('this repository proves its three agent prompts with eval suites', () => {
  test.failing(
    'evals holds spec-grill, test-architect and test-judge naming their prompt and grader with at least 3 cases and 1 removal each, and attest eval --check prints their three ready lines, starts no agent and exits 0',
    () => {
      const suites = Object.fromEntries(
        Object.keys(SUITES).map((name) => {
          const suite = readJson(`evals/${name}/suite.json`);
          return [
            name,
            {
              prompt: suite?.prompt,
              grader: suite?.grader,
              enoughCases: caseFolders(name).length >= 3,
              enoughRemovals: (suite?.removals?.length ?? 0) >= 1,
            },
          ];
        }),
      );
      expect(suites).toEqual(
        Object.fromEntries(
          Object.entries(SUITES).map(([name, s]) => [
            name,
            { ...s, enoughCases: true, enoughRemovals: true },
          ]),
        ),
      );

      // A copy of the eval inputs with evals.agent swapped for an agent that logs every start.
      const agent = fakeAgent({ otherwise: [] });
      const dir = scratch('eval-this-repo-');
      git(dir, 'init', '-q');
      for (const entry of ['evals', 'claude', 'package.json'])
        cpSync(join(REPO, entry), join(dir, entry), { recursive: true });
      const config = readJson('attest.json');
      write(
        dir,
        'attest.json',
        JSON.stringify({
          ...config,
          evals: { ...config.evals, agent: agent.command },
        }),
      );
      symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'eval inputs');
      const out = spawnSync(
        'node',
        [join(REPO, 'cli.mjs'), 'eval', '--check'],
        {
          cwd: dir,
          encoding: 'utf8',
          timeout: 600000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: scratch('eval-this-tmp-'),
          },
        },
      );
      expect({
        status: out.status,
        lines: attestLines(`${out.stdout}${out.stderr}`.trim().split('\n')),
        starts: agent.starts().length,
      }).toEqual({
        status: 0,
        lines: Object.keys(SUITES).map(
          (name) =>
            `${name}: ready, cases ${caseFolders(name).length}, removals ${readJson(`evals/${name}/suite.json`).removals.length}`,
        ),
        starts: 0,
      });
    },
  );

  test.failing(
    'CI runs the evals job on ubuntu-latest outside any matrix, writing the key file before each of eval --changed and eval --sabotage --changed and uploading eval-results, and every gate --merge job needs it and downloads the results first',
    () => {
      const yaml = require('js-yaml');
      const workflow = yaml.safeLoad(
        readFileSync(join(REPO, '.github', 'workflows', 'test.yml'), 'utf8'),
      );
      const jobs = workflow?.jobs ?? {};
      const evals = jobs.evals ?? {};
      const steps = evals.steps ?? [];
      const text = (step) => JSON.stringify(step);
      const writesKey = (step) =>
        text(step).includes('secrets.ATTEST_RECEIPT_KEY') &&
        text(step).includes('ATTEST_RECEIPT_KEY_FILE');
      const runs = (command) => (step) => (step.run ?? '').trim() === command;
      const at = (match, from = 0) => {
        const i = steps.slice(from).findIndex(match);
        return i === -1 ? -1 : i + from;
      };
      const key1 = at(writesKey);
      const changed = at(runs('node cli.mjs eval --changed'), key1 + 1);
      const key2 = at(writesKey, changed + 1);
      const sabotage = at(
        runs('node cli.mjs eval --sabotage --changed'),
        key2 + 1,
      );
      const upload = at(
        (s) => (s.uses ?? '').startsWith('actions/upload-artifact'),
        sabotage + 1,
      );
      const MODEL_KEY = {
        ATTEST_EVAL_MODEL_KEY: '${{ secrets.ATTEST_EVAL_MODEL_KEY }}',
      };
      const mergeJobs = Object.entries(jobs).filter(([, job]) =>
        (job.steps ?? []).some((s) => (s.run ?? '').includes('gate --merge')),
      );
      expect({
        runsOn: evals['runs-on'],
        matrix: evals.strategy?.matrix ?? null,
        order: [key1, changed, key2, sabotage, upload].every(
          (i, n, all) => i !== -1 && (n === 0 || i > all[n - 1]),
        ),
        changedEnv: steps[changed]?.env ?? null,
        sabotageEnv: steps[sabotage]?.env ?? null,
        jobEnvKey: Object.keys(evals.env ?? {}).includes('ATTEST_RECEIPT_KEY'),
        upload: steps[upload]?.with
          ? { name: steps[upload].with.name, path: steps[upload].with.path }
          : null,
        mergeJobs: mergeJobs.length > 0,
        mergeJobsReady: mergeJobs.map(([id, job]) => {
          const list = job.steps ?? [];
          const firstMerge = list.findIndex((s) =>
            (s.run ?? '').includes('gate --merge'),
          );
          const download = list.findIndex(
            (s) =>
              (s.uses ?? '').startsWith('actions/download-artifact') &&
              s.with?.name === 'eval-results' &&
              s.with?.path === '.receipts',
          );
          return [
            id,
            [job.needs ?? []].flat().includes('evals'),
            download !== -1 && download < firstMerge,
          ];
        }),
        requireEvals: readJson('attest.json')?.requireEvals,
        evalsEnv: readJson('attest.json')?.evals?.env,
      }).toEqual({
        runsOn: 'ubuntu-latest',
        matrix: null,
        order: true,
        changedEnv: MODEL_KEY,
        sabotageEnv: MODEL_KEY,
        jobEnvKey: false,
        upload: { name: 'eval-results', path: '.receipts/evals.json' },
        mergeJobs: true,
        mergeJobsReady: mergeJobs.map(([id]) => [id, true, true]),
        requireEvals: ['spec-grill', 'test-architect', 'test-judge'],
        evalsEnv: ['ATTEST_EVAL_MODEL_KEY'],
      });
    },
  );
});
