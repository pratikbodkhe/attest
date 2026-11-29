// spec/features/portable.json: attest for any coding agent through the Agent Skills format and
// attest next --json. Written before the feature exists, so each test that needs it is
// test.failing. What an agent does with a skill is judgement; these tests prove what code and
// files decide: the contract of next --json, the same-agent record, and the exact words the
// skills and docs give.
const { existsSync, readdirSync, readFileSync, rmSync } = require('fs');
const { basename, join } = require('path');
const { REPO } = require('./support/repo');
const {
  attest,
  docFiles,
  frontmatter,
  jestProject,
  pluginCopy,
  project,
  put,
  readJson,
  runJest,
  skillDirs,
  upstream,
} = require('./support/plugin');

const made = [];
const track = (dir) => (made.push(dir), dir);
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const ALLOWED_KEYS = [
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
];
const ONLY_CI = 'On this agent nothing stops edits; CI checks every change.';
const FRESH =
  'These steps need a fresh agent: <step ids>. A fresh agent has not seen the code, so it checks what you asked for and not what was built. Start a new session and run attest next there, or say continue anyway and I will do them myself. attest will record that the same agent did them.';
const NOT_SET_UP =
  'attest is not set up in this repository. A person can run: attest init';
const SAME_AGENT = (feature, id) =>
  `SAME AGENT ${feature} ${id}: done by the agent that wrote the code, a person chose to continue`;

// A sentence counts as written in a file only as a whole: nothing but a line edge, a space,
// a quote or a backtick on either side of it.
const holds = (text, sentence) => {
  const at = (from) => text.indexOf(sentence, from);
  for (let i = at(0); i !== -1; i = at(i + 1)) {
    const before = i === 0 ? '\n' : text[i - 1];
    const after = text[i + sentence.length] ?? '\n';
    if (/[\s"'`>*]/.test(before) && /[\s"'`<*]/.test(after)) return true;
  }
  return false;
};

const skillText = (dir) => readFileSync(join(dir, 'SKILL.md'), 'utf8');
// The skill that tells any agent to work the steps attest next --json gives.
const workSkill = () => {
  const found = skillDirs().filter(
    (d) =>
      basename(d) !== 'spec-grill' &&
      skillText(d).includes('attest next --json'),
  );
  if (found.length !== 1)
    throw new Error(
      `the plugin ships ${found.length} skills besides spec-grill that run attest next --json, not one`,
    );
  return skillText(found[0]);
};

// A project with three specs, so attest next has a step for an agent, one for a fresh agent and
// one for the person.
const SPEC = (feature, extra) => ({
  feature,
  tier: 'T1',
  rules: [{ id: 'tax', ears: 'THE app SHALL add tax' }],
  cases: { 'R:tax': { sees: 'tax is added', tests: [] } },
  ...extra,
});
const INTENT = {
  sources: ['intent/approve/request.md'],
  quotes: [{ id: 'Q1', source: 'intent/approve/request.md', text: 'add tax' }],
};
const steps = () =>
  track(
    project('attest-next-', {
      'attest.json': {},
      'spec/hostile-axes.json': [],
      'intent/approve/request.md': 'Please add tax.\n',
      'spec/features/write.json': SPEC('write', { status: 'building' }),
      'spec/features/approve.json': SPEC('approve', {
        status: 'grilling',
        intent: INTENT,
        rules: [{ id: 'tax', from: ['Q1'], ears: 'THE app SHALL add tax' }],
      }),
      'spec/features/save.json': SPEC('save', {
        status: 'grilling',
        cases: {},
      }),
      'apps/web/index.js': '//\n',
    }),
  );
const nextJson = (cwd) => {
  const out = attest(['next', '--json'], { cwd });
  return { status: out.status, body: JSON.parse(out.stdout) };
};

test('the sentence matcher accepts a whole sentence and rejects a longer one or a glued prefix', () => {
  const s = 'attest: nothing left to do';
  expect([
    holds(`Say "${s}" and stop.`, s),
    holds(`${s}\n`, s),
    holds(`${s} yet`.replace(' yet', 'ne'), s),
    holds(`x${s}`, s),
    holds('attest: nothing left to', s),
  ]).toEqual([true, true, false, false, false]);
});

describe('R:skills-format: the skills follow the Agent Skills format', () => {
  test.failing(
    'every skill attest ships has only Agent Skills frontmatter, a description, and a name that is its folder',
    () => {
      const dirs = skillDirs();
      expect(dirs.length).toBeGreaterThan(1);
      for (const dir of dirs) {
        const { keys, order } = frontmatter(join(dir, 'SKILL.md'));
        expect({
          folder: basename(dir),
          extra: order.filter((k) => !ALLOWED_KEYS.includes(k)),
          name: keys.name,
          description: (keys.description ?? '').length > 0,
          long: (keys.description ?? '').length > 1024,
        }).toEqual({
          folder: basename(dir),
          extra: [],
          name: basename(dir),
          description: true,
          long: false,
        });
        expect(keys.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      }
    },
  );

  test.failing(
    'CI runs skills-ref validate at one exact version on the skill folders, and claude plugin validate --strict',
    () => {
      const text = readdirSync(join(REPO, '.github', 'workflows'))
        .filter((n) => /\.ya?ml$/.test(n))
        .map((n) => readFileSync(join(REPO, '.github', 'workflows', n), 'utf8'))
        .join('\n');
      const versions = [...text.matchAll(/skills-ref(?:==|@)([^\s"']+)/g)].map(
        (m) => m[1],
      );
      expect(versions.length).toBeGreaterThan(0);
      expect(new Set(versions).size).toBe(1);
      expect(versions[0]).toMatch(/^\d+\.\d+\.\d+$/);
      expect(text).toMatch(/skills-ref validate/);
      expect(text).toMatch(
        /claude plugin validate (--strict \S+|\S+ --strict)/,
      );
      expect(text).not.toMatch(/continue-on-error:\s*true/);
    },
  );

  test.failing(
    'the spec-grill skill body holds: If you cannot start fresh agents, hand this step to the person.',
    () => {
      const grill = skillDirs().find((d) => basename(d) === 'spec-grill');
      const { body } = frontmatter(join(grill, 'SKILL.md'));
      expect(
        holds(
          body,
          'If you cannot start fresh agents, hand this step to the person.',
        ),
      ).toBe(true);
    },
  );
});

describe('R:work-skill: one skill works the steps on any agent', () => {
  test.failing(
    'the one command in the work skill is attest next --json, with no version and no path',
    () => {
      const text = workSkill();
      expect(holds(text, 'attest next --json')).toBe(true);
      expect({
        version: text.match(/\bv?\d+\.\d+\.\d+\b/g) ?? [],
        commit: text.match(/\b[0-9a-f]{40}\b/g) ?? [],
        path: text.match(/tools\/attest|cli\.mjs|npx /g) ?? [],
      }).toEqual({ version: [], commit: [], path: [] });
    },
  );

  test.failing(
    'the work skill gives the exact words for each reason the agent stops, and says only CI stops a change',
    () => {
      const text = workSkill();
      const lines = [
        'attest: nothing left to do',
        'attest: stuck on <step id> after 3 tries',
        'attest is not installed on this machine. Install it once: npm install -g "github:pratikbodkhe/attest#semver:*"',
        ONLY_CI,
      ];
      expect(lines.map((l) => [l, holds(text, l)])).toEqual(
        lines.map((l) => [l, true]),
      );
    },
  );
});

describe('R:next-contract: attest next --json says who does each step', () => {
  test.failing(
    'attest next --json prints schema 1, enrolled true and who does every step',
    () => {
      const { status, body } = nextJson(steps());
      expect(status).toBe(0);
      expect({ schema: body.schema, enrolled: body.enrolled }).toEqual({
        schema: 1,
        enrolled: true,
      });
      expect(
        body.steps.filter(
          (s) => !['agent', 'fresh-agent', 'person'].includes(s.who),
        ),
      ).toEqual([]);
      expect(
        Object.fromEntries(body.steps.map((s) => [s.feature, s.who])),
      ).toEqual({ approve: 'person', save: 'agent', write: 'fresh-agent' });
    },
  );

  test.failing('a step to judge the cases is for a fresh agent', () => {
    const dir = track(
      project('attest-judge-step-', {
        'attest.json': { requireJudge: ['T1'] },
        'spec/hostile-axes.json': [],
        'spec/features/prices.json': SPEC('prices', {
          status: 'building',
          cases: {
            'R:tax': {
              sees: 'tax is added',
              tests: ['price.test.js > adds tax'],
            },
          },
        }),
        'price.test.js':
          "test('adds tax', () => { expect(110).toBe(110); });\n",
        '.gitignore': 'node_modules/\n',
      }),
    );
    jestProject(dir);
    expect(runJest(dir, { env: { ATTEST_HOME: REPO } }).status).toBe(0);
    const { body } = nextJson(dir);
    expect(body.steps.map((s) => [s.feature, s.who, s.line])).toEqual([
      [
        'prices',
        'fresh-agent',
        'run the test-judge agent: 1 case to judge (attest judge --feature prices)',
      ],
    ]);
  });

  test.failing(
    'in a repository that is not set up, attest next --json prints exactly {"schema":1,"enrolled":false,"steps":[]} and exits 0',
    () => {
      const dir = track(
        project('attest-not-set-up-', {
          'intent/prices/request.md': 'Please add tax.\n',
          'spec/features/broken.json': '{',
        }),
      );
      const out = attest(['next', '--json'], { cwd: dir });
      expect({ status: out.status, stdout: out.stdout.trim() }).toEqual({
        status: 0,
        stdout: '{"schema":1,"enrolled":false,"steps":[]}',
      });
    },
  );

  test.failing(
    'the work skill says once: attest is not set up in this repository. A person can run: attest init',
    () => {
      expect(holds(workSkill(), NOT_SET_UP)).toBe(true);
    },
  );
});

describe('R:fresh-agent: an agent without fresh agents hands the step to the person', () => {
  test.failing(
    'the work skill stops before a fresh-agent step and tells the person why, with continue anyway',
    () => {
      expect(holds(workSkill(), FRESH)).toBe(true);
    },
  );

  test.failing(
    'on Claude Code with the plugin the work skill sends the steps to attest:test-architect and attest:test-judge',
    () => {
      const text = workSkill();
      expect(
        ['attest:test-architect', 'attest:test-judge'].map((a) => [
          a,
          holds(text, a),
        ]),
      ).toEqual([
        ['attest:test-architect', true],
        ['attest:test-judge', true],
      ]);
    },
  );
});

describe('R:same-agent-recorded: continue anyway is recorded and shown', () => {
  // A project with one case left to test, judged, and the fresh-agent step attest next names.
  const sameAgentProject = () => {
    const dir = track(
      project('attest-same-agent-', {
        'attest.json': { requireJudge: ['T1'] },
        'spec/hostile-axes.json': [],
        'spec/features/prices.json': SPEC('prices', { status: 'building' }),
      }),
    );
    const { body } = nextJson(dir);
    const step = body.steps.find((s) => s.who === 'fresh-agent');
    if (!step?.id)
      throw new Error('attest next --json gave no fresh-agent step with an id');
    return { dir, id: step.id };
  };
  const shownIn = (dir) => {
    const out = attest(
      ['report', 'spec/features/prices.json', '--out', 'report.html'],
      {
        cwd: dir,
      },
    );
    const report = existsSync(join(dir, 'report.html'))
      ? readFileSync(join(dir, 'report.html'), 'utf8')
      : '';
    const judge = attest(['judge', '--feature', 'prices'], { cwd: dir }).lines;
    return { status: out.status, report, judge };
  };

  test.failing(
    'attest same-agent records the step id under sameAgent in spec/judgements/prices.json',
    () => {
      const { dir, id } = sameAgentProject();
      expect(attest(['same-agent', id], { cwd: dir }).status).toBe(0);
      const { sameAgent } = readJson(
        join(dir, 'spec', 'judgements', 'prices.json'),
      );
      expect(
        Array.isArray(sameAgent)
          ? sameAgent.includes(id)
          : Object.hasOwn(sameAgent ?? {}, id),
      ).toBe(true);
    },
  );

  test.failing(
    'the report and the judgement lines show SAME AGENT prices <step id>: done by the agent that wrote the code, a person chose to continue',
    () => {
      const { dir, id } = sameAgentProject();
      attest(['same-agent', id], { cwd: dir });
      const { report, judge } = shownIn(dir);
      expect(holds(report, SAME_AGENT('prices', id))).toBe(true);
      expect(judge).toContain(SAME_AGENT('prices', id));
    },
  );

  test.failing(
    "the gate's pass or fail is the same with or without the same-agent record",
    () => {
      const { dir, id } = sameAgentProject();
      const before = attest(['gate'], { cwd: dir });
      expect(attest(['same-agent', id], { cwd: dir }).status).toBe(0);
      const after = attest(['gate'], { cwd: dir });
      expect(after.status).toBe(before.status);
      expect(after.lines.filter((l) => !l.startsWith('SAME AGENT'))).toEqual(
        before.lines,
      );
    },
  );

  test.failing('a step done by a fresh agent shows no SAME AGENT line', () => {
    const { dir } = sameAgentProject();
    const { status, report, judge } = shownIn(dir);
    expect(status).toBe(0);
    expect(report).not.toContain('SAME AGENT');
    expect(judge.filter((l) => l.startsWith('SAME AGENT'))).toEqual([]);
  });
});

describe('R:agents-md: an AGENTS.md section for every other agent', () => {
  // The fenced block under the heading that names AGENTS.md, in README.md or docs/.
  const agentsSection = () => {
    for (const file of docFiles()) {
      const lines = readFileSync(file, 'utf8').split('\n');
      const start = lines.findIndex((l) => /^#+ .*AGENTS\.md/.test(l));
      if (start === -1) continue;
      const rest = lines.slice(start + 1);
      const end = rest.findIndex((l) => /^#+ /.test(l));
      const body = (end === -1 ? rest : rest.slice(0, end)).join('\n');
      const block = /```[a-z]*\n([\s\S]*?)\n```/.exec(body);
      if (block) return block[1];
    }
    throw new Error(
      'no heading naming AGENTS.md with a block to paste in README.md or docs/',
    );
  };

  test.failing(
    'the docs give an AGENTS.md section ready to paste, with attest next --json, no version, and the line that only CI stops a change',
    () => {
      const section = agentsSection();
      expect(holds(section, 'attest next --json')).toBe(true);
      expect(holds(section, ONLY_CI)).toBe(true);
      expect({
        version: section.match(/\bv?\d+\.\d+\.\d+\b/g) ?? [],
        commit: section.match(/\b[0-9a-f]{40}\b/g) ?? [],
      }).toEqual({ version: [], commit: [] });
    },
  );

  test.failing(
    'getting-started says where the guard runs: Claude Code with the plugin on, and not claude.ai, Cowork or other agents',
    () => {
      const lines = readFileSync(
        join(REPO, 'docs', 'getting-started.md'),
        'utf8',
      ).split('\n');
      const start = lines.findIndex((l) => /^#+ .*guard/i.test(l));
      expect(start).toBeGreaterThanOrEqual(0);
      const rest = lines.slice(start + 1);
      const end = rest.findIndex((l) => /^#+ /.test(l));
      const section = (end === -1 ? rest : rest.slice(0, end)).join('\n');
      expect(
        ['Claude Code', 'claude.ai', 'Cowork', 'other agents'].map((w) => [
          w,
          holds(section, w),
        ]),
      ).toEqual([
        ['Claude Code', true],
        ['claude.ai', true],
        ['Cowork', true],
        ['other agents', true],
      ]);
    },
  );

  test('no attest command prints a warning that the guard is off', () => {
    const dir = steps();
    for (const args of [['gate'], ['next'], ['judge'], ['doctor']])
      expect([
        args[0],
        attest(args, { cwd: dir }).lines.filter((l) => /guard/i.test(l)),
      ]).toEqual([args[0], []]);
  });
});

describe('R:skills-per-machine: skills live on the machine, never in the project', () => {
  test.failing('setting up a project writes no skill file into it', () => {
    const up = upstream(['v0.5.0']);
    track(up.dir);
    const dir = track(project());
    const out = attest(['init'], {
      plugin: track(pluginCopy('0.5.0')),
      cwd: dir,
      env: up.env,
    });
    expect(out.status).toBe(0);
    const skills = readdirSync(dir, { recursive: true }).filter(
      (p) => !p.startsWith('.git') && basename(p) === 'SKILL.md',
    );
    expect(skills).toEqual([]);
  });

  test.failing(
    'a skill written for schema 1 that gets schema 2 stops with: This attest skill reads schema 1 and attest printed schema 2. Update the attest skill.',
    () => {
      const text = workSkill();
      const template =
        /This attest skill reads schema 1 and attest printed schema (\S+)\. Update the attest skill\./.exec(
          text,
        );
      expect(template).not.toBeNull();
      expect(template[0].replace(template[1], '2')).toBe(
        'This attest skill reads schema 1 and attest printed schema 2. Update the attest skill.',
      );
    },
  );

  test('doctor does not check the pasted AGENTS.md section', () => {
    const dir = track(
      project('attest-agents-md-', {
        'attest.json': {},
        'AGENTS.md': '# Agents\n\nrun attest next --json v9.9.9 garbage\n',
      }),
    );
    expect(
      attest(['doctor'], { cwd: dir }).lines.filter((l) =>
        l.includes('AGENTS.md'),
      ),
    ).toEqual([]);
  });
});

describe('X:elsewhere: the same command from anywhere in the repository', () => {
  test.failing(
    'attest next --json run from apps/web reads the project at the git top-level',
    () => {
      const dir = steps();
      const { status, body } = nextJson(join(dir, 'apps', 'web'));
      expect({
        status,
        enrolled: body.enrolled,
        features: body.steps.map((s) => s.feature).sort(),
      }).toEqual({
        status: 0,
        enrolled: true,
        features: ['approve', 'save', 'write'],
      });
    },
  );
});
