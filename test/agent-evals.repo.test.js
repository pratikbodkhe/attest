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
const { REPO, git, gitRepo, write } = require('./support/repo');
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
  test('evals holds spec-grill, test-architect and test-judge naming their prompt and grader with at least 3 cases and 1 removal each, and attest eval --check prints their three ready lines and then the work line, starts no agent and exits 0', () => {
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
    const out = spawnSync('node', [join(REPO, 'cli.mjs'), 'eval', '--check'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 600000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: scratch('eval-this-tmp-'),
      },
    });
    expect({
      status: out.status,
      lines: attestLines(`${out.stdout}${out.stderr}`.trim().split('\n')),
      starts: agent.starts().length,
    }).toEqual({
      status: 0,
      lines: [
        ...Object.keys(SUITES).map(
          (name) =>
            `${name}: ready, cases ${caseFolders(name).length}, removals ${readJson(`evals/${name}/suite.json`).removals.length}`,
        ),
        'work: ready, cases 3, removals 2',
      ],
      starts: 0,
    });
  });

  test('the spec-grill skill lists exactly the axes of defaults/hostile-axes.json, each with its question word for word', () => {
    const listed = readFileSync(
      join(REPO, SUITES['spec-grill'].prompt),
      'utf8',
    ).matchAll(/^ {2}- `([a-z-]+)`: (.+)$/gm);
    expect([...listed].map(([, id, question]) => ({ id, question }))).toEqual(
      readJson('defaults/hostile-axes.json'),
    );
  });

  test('CI starts no eval agent: no workflow holds a job evals, a step that runs attest eval, installs bubblewrap or socat, lifts the AppArmor rule, caches eval results, writes an eval key file or moves eval-results, and no step names an eval key and every gate --merge step reads the checkout with no download over it', () => {
    const yaml = require('js-yaml');
    const dir = join(REPO, '.github', 'workflows');
    const BANNED = [
      'cli.mjs eval',
      'attest eval',
      'bubblewrap',
      'socat',
      'apparmor_restrict_unprivileged_userns',
      'ATTEST_EVAL_KEY_FILE',
      'eval-results',
    ];
    const text = (step) =>
      JSON.stringify({ run: step.run, uses: step.uses, with: step.with });
    const names = (step) => JSON.stringify(step);
    const seen = Object.fromEntries(
      readdirSync(dir)
        .filter((f) => /\.ya?ml$/.test(f))
        .sort()
        .map((file) => {
          const jobs =
            yaml.safeLoad(readFileSync(join(dir, file), 'utf8'))?.jobs ?? {};
          const steps = Object.entries(jobs).flatMap(([id, job]) =>
            (job.steps ?? []).map((step) => ({ id, step })),
          );
          return [
            file,
            {
              evalsJob: 'evals' in jobs,
              needsEvals: Object.entries(jobs)
                .filter(([, job]) => [job.needs ?? []].flat().includes('evals'))
                .map(([id]) => id),
              badSteps: steps
                .filter(
                  ({ step }) =>
                    BANNED.some((word) => text(step).includes(word)) ||
                    names(step).includes('ATTEST_EVAL_KEY') ||
                    ((step.uses ?? '').startsWith('actions/cache') &&
                      JSON.stringify(step.with?.path ?? '').includes('evals')),
                )
                .map(
                  ({ id, step }) =>
                    `${id}: ${step.name ?? step.run ?? step.uses}`,
                ),
              mergeSteps: Object.entries(jobs).flatMap(([id, job]) => {
                const list = job.steps ?? [];
                return list
                  .map((step, at) => ({ step, at }))
                  .filter(({ step }) =>
                    (step.run ?? '').includes('gate --merge'),
                  )
                  .map(({ step, at }) => ({
                    id,
                    downloadOver: list
                      .slice(0, at)
                      .some(
                        (s) =>
                          (s.uses ?? '').startsWith(
                            'actions/download-artifact',
                          ) &&
                          !/^(\.receipts|\$\{\{ runner\.temp \}\})(\/(?!.*\.\.)|$)/.test(
                            s.with?.path ?? '',
                          ),
                      ),
                  }));
              }),
            },
          ];
        }),
    );
    const config = readJson('attest.json');
    expect({
      workflows: Object.fromEntries(
        Object.entries(seen).map(([file, w]) => [
          file,
          {
            evalsJob: w.evalsJob,
            needsEvals: w.needsEvals,
            badSteps: w.badSteps,
            mergeStepsReady: w.mergeSteps.every((m) => !m.downloadOver),
          },
        ]),
      ),
      mergeSteps: Object.values(seen).flatMap((w) => w.mergeSteps).length > 0,
      requireEvals: config?.requireEvals,
      evalsEnv: [...(config?.evals?.env ?? [])].sort(),
    }).toEqual({
      workflows: Object.fromEntries(
        Object.keys(seen).map((file) => [
          file,
          {
            evalsJob: false,
            needsEvals: [],
            badSteps: [],
            mergeStepsReady: true,
          },
        ]),
      ),
      mergeSteps: true,
      requireEvals: ['spec-grill', 'test-architect', 'test-judge', 'work'],
      evalsEnv: ['ATTEST_EVAL_MODEL_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
    });
  });

  test('attest.json protects evals/results.json: the guard hook denies an Edit, a Write and a shell write of it with the protected line, lets attest eval, git add and git commit through, still denies attest.json, .receipts, CI and .claude, and lets a suite file be edited', () => {
    const root = gitRepo('attest-protect-');
    cpSync(join(REPO, 'attest.json'), join(root, 'attest.json'));
    const GUARD = join(REPO, 'claude', 'hooks', 'attest-guard.mjs');
    const guardEnv = { ...process.env, CLAUDE_PROJECT_DIR: root };
    delete guardEnv.ATTEST_GUARD;
    const guard = (tool_name, tool_input) => {
      const out = spawnSync(process.execPath, [GUARD], {
        input: JSON.stringify({ cwd: root, tool_name, tool_input }),
        encoding: 'utf8',
        env: guardEnv,
        timeout: 120000,
      });
      const decision = out.stdout
        ? JSON.parse(out.stdout).hookSpecificOutput
        : null;
      return decision
        ? `${decision.permissionDecision}: ${decision.permissionDecisionReason}`
        : 'allowed';
    };
    const protectedLine = (path) =>
      `deny: attest guard: ${path} is protected, so this session may not change it. It decides what the gate trusts; a person changes it, or lists it under protect.allow in attest.json.`;
    const edit = (file_path) => guard('Edit', { file_path });
    const bash = (command) => guard('Bash', { command });
    expect({
      paths: [...(readJson('attest.json')?.protect?.paths ?? [])].sort(),
      edit: edit(join(root, 'evals', 'results.json')),
      write: guard('Write', { file_path: 'evals/results.json' }),
      shell: bash('echo {} > evals/results.json'),
      eval: bash('node cli.mjs eval --changed'),
      add: bash('git add evals/results.json'),
      commit: bash('git commit -m results'),
      attest: edit('attest.json'),
      receipts: edit('.receipts/evals.json'),
      workflow: edit('.github/workflows/test.yml'),
      claude: edit('.claude/settings.json'),
      suite: edit('evals/spec-grill/suite.json'),
    }).toEqual({
      paths: [
        '.claude/',
        '.github/',
        '.receipts/',
        'attest.json',
        'evals/results.json',
        'tools/attest/',
      ],
      edit: protectedLine('evals/results.json'),
      write: protectedLine('evals/results.json'),
      shell: protectedLine('evals/results.json'),
      eval: 'allowed',
      add: 'allowed',
      commit: 'allowed',
      attest: protectedLine('attest.json'),
      receipts: protectedLine('.receipts/evals.json'),
      workflow: protectedLine('.github/workflows/test.yml'),
      claude: protectedLine('.claude/settings.json'),
      suite: 'allowed',
    });
  });

  test('docs/evals.md gives the one owner command with the key read from the Keychain through process substitution, then the setup line and its Keychain window sentences, the Mac, re-run and token exposure sentences exactly, and never says the receipt key signs the results or that an actions cache holds them', () => {
    const doc = readFileSync(join(REPO, 'docs', 'evals.md'), 'utf8');
    const COMMAND =
      'CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s attest-eval-agent -w)" ATTEST_EVAL_KEY_FILE=<(security find-generic-password -s attest-eval-key -w) node cli.mjs eval --changed && CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s attest-eval-agent -w)" ATTEST_EVAL_KEY_FILE=<(security find-generic-password -s attest-eval-key -w) node cli.mjs eval --sabotage --changed';
    const SETUP =
      'node -e \'const {generateKeyPairSync:g}=require("crypto");console.log("add-generic-password -a attest -s attest-eval-key -T \\"\\" -w "+g("ed25519").privateKey.export({type:"pkcs8",format:"der"}).toString("base64"))\' | security -q -i; security find-generic-password -s attest-eval-key -w | node -e \'const c=require("crypto");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(c.createPublicKey(c.createPrivateKey({key:Buffer.from(s.trim(),"base64"),format:"der",type:"pkcs8"})).export({type:"spki",format:"der"}).toString("base64")))\'';
    const lines = doc.split('\n');
    const blocks = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].startsWith('```')) continue;
      const end = lines.findIndex((l, j) => j > i && l.startsWith('```'));
      blocks.push({
        body: lines.slice(i + 1, end).filter((l) => l.trim()),
        before: lines
          .slice(0, i)
          .reverse()
          .find((l) => l.trim()),
        after: lines.slice(end + 1).find((l) => l.trim()),
      });
      i = end;
    }
    const block = blocks.find((b) => b.body.includes(COMMAND));
    const setup = blocks.find((b) => b.body.includes(SETUP));
    const sentences = doc
      .replace(/\s+/g, ' ')
      .split(/(?<=\.) /)
      .map((x) => x.trim());
    const SETUP_SENTENCE =
      "One-time setup, yours only: create the Keychain item with `-T ''` so no program may read it without asking, and when macOS asks, choose Allow, never Always Allow.";
    const SENTENCES = [
      'Run it at your Mac, not over Remote Control.',
      "Every change to a prompt, a file under evals/<suite>/, evals in attest.json, attest's eval code or attest's version needs this command again.",
      "Any other change of attest's code needs it only before the next release.",
      'Tag the commit the evals ran on: before you tag, run node cli.mjs gate there and see no EVAL DUE line.',
      SETUP_SENTENCE,
      'macOS shows a window with Deny, Allow and Always Allow before the key is printed.',
      'The window may have no password field, so one click on Allow is enough.',
      'If no window shows, stop: the item is readable without you, so delete it and run the line again.',
      'Always Allow lets every program that runs security read the key without asking from then on.',
      'If you chose it, treat the key as open: delete the item with `security delete-generic-password -s attest-eval-key`, run the setup line again, put the new line in attest.json and sign every suite again.',
      'This is a limit: attest cannot check which button was chosen, or who clicked it.',
      'Put the printed line in attest.json as evals.publicKey.',
      'Run claude setup-token once and save its token as a Keychain item with service attest-eval-agent.',
      'The agent under eval can read CLAUDE_CODE_OAUTH_TOKEN in its own environment, the same exposure ATTEST_EVAL_MODEL_KEY has today.',
    ];
    expect({
      body: block?.body,
      after: block?.after?.startsWith('Then commit evals/results.json.'),
      setupBody: setup?.body,
      setupAfterSentence: setup?.before?.includes(SETUP_SENTENCE),
      humanCheck: /human check, not a gate/i.test(doc),
      missing: SENTENCES.filter((x) => !sentences.includes(x)),
      receiptSigns: /ATTEST_RECEIPT_KEY signs the results/i.test(doc),
      actionsCache: /actions cache/i.test(doc),
    }).toEqual({
      body: [COMMAND],
      after: true,
      setupBody: [SETUP],
      setupAfterSentence: true,
      humanCheck: true,
      missing: [],
      receiptSigns: false,
      actionsCache: false,
    });
  });
});
