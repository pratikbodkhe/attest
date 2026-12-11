const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const yaml = require('js-yaml');
const { REPO, git, gitRepo, holds, runCli, write } = require('./support/repo');

const NOSPECS = 'no specs in spec/features';
const T3 = JSON.stringify({ requireSabotage: ['T3'] });
const LOOSE = JSON.stringify({ requireSabotage: [] });
const DROPS_T3 = 'WEAKENED attest.json: requireSabotage drops T3';
const NO_COMMON =
  'BASE FAILED main: git finds no commit where this branch left it; fetch the full history, never skip the check';
const MORE_THAN_ONE =
  'BASE FAILED main: this branch left it at more than one commit; merge main into the branch, never skip the check';
// What main gains at C after the branch left it at P.
const GAINED = {
  'attest.json': JSON.stringify({ requireSabotage: ['T3', 'report-approval'] }),
  'spec/features/report-approval.json': JSON.stringify({
    feature: 'report-approval',
    tier: 'T3',
    status: 'done',
    rules: [],
    cases: {},
  }),
  'sabotage/report-approval.json': JSON.stringify({
    feature: 'report-approval',
    requirements: [],
    cases: [],
  }),
};

describe('gate --base compares with the commit where the branch left the base', () => {
  const dirs = [];
  let dir;
  const commit = (message, files = {}, where = dir) => {
    for (const [file, body] of Object.entries(files))
      if (body === null) git(where, 'rm', '-q', file);
      else write(where, file, body);
    git(where, 'add', '-A');
    git(where, 'commit', '-q', '-m', message);
    return git(where, 'rev-parse', 'HEAD');
  };
  const seen = (...args) => {
    const out = runCli(['gate', ...args], { cwd: dir });
    return { status: out.status, lines: out.lines };
  };
  const folder = (prefix) => {
    const made = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(made);
    return made;
  };
  const twelve = (sha) => sha.slice(0, 12);

  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  // main at P; the branch work leaves it at P with its own commit and stays checked out.
  const leave = (point = {}, own = {}) => {
    dir = gitRepo('attest-merge-base-');
    dirs.push(dir);
    const p = commit('P', {
      'attest.json': T3,
      'spec/hostile-axes.json': '[]',
      'README.txt': 'one\n',
      ...point,
    });
    git(dir, 'checkout', '-q', '-b', 'work');
    commit('the branch', { 'README.txt': 'two\n', ...own });
    return p;
  };
  // main gains C after the branch left; the branch stays checked out.
  const mainGains = (later = GAINED) => {
    git(dir, 'checkout', '-q', 'main');
    const c = commit('C', later);
    git(dir, 'checkout', '-q', 'work');
    return c;
  };

  it('a branch behind main that changes only README.txt prints no WEAKENED line for the spec, map, setting or approval main gained since it left', () => {
    leave();
    mainGains({
      ...GAINED,
      'spec/approvals/report-approval.json': JSON.stringify({
        feature: 'report-approval',
        by: 'a person',
        at: '2026-12-11T00:00:00.000Z',
        digest: {
          v: 1,
          sha256: 'a'.repeat(64),
          tier: 'T3',
          items: { sources: 'b'.repeat(12) },
        },
      }),
    });
    expect(seen('--base', 'main')).toEqual({ status: 0, lines: [NOSPECS] });
  });

  it('a branch from P that drops T3 from requireSabotage prints only that WEAKENED line, whether or not main moved on', () => {
    leave({}, { 'attest.json': LOOSE });
    const before = seen('--base', 'main');
    mainGains();
    expect({ before, after: seen('--base', 'main') }).toEqual({
      before: { status: 1, lines: [NOSPECS, DROPS_T3] },
      after: { status: 1, lines: [NOSPECS, DROPS_T3] },
    });
  });

  it('after merging main the branch prints no WEAKENED line, and deleting the spec main gained is named spec removed', () => {
    leave();
    mainGains();
    git(dir, 'merge', '-q', '--no-edit', 'main');
    const merged = seen('--base', 'main');
    git(dir, 'rm', '-q', 'spec/features/report-approval.json');
    expect({ merged, deleted: seen('--base', 'main') }).toEqual({
      merged: {
        status: 0,
        lines: ['report-approval: 0 cases covered, 0 waived'],
      },
      deleted: {
        status: 1,
        lines: [
          NOSPECS,
          'UNKNOWN NAME requireSabotage report-approval: no tier T1 to T4 and no spec has this feature, so it requires nothing',
          'WEAKENED report-approval: spec removed',
        ],
      },
    });
  });

  it('an entry main removed from spec/weakened.json after the branch left is not a NEW ACCEPTANCE on the branch that keeps it', () => {
    leave({
      'spec/weakened.json': JSON.stringify({
        accepted: [
          {
            line: 'WEAKENED attest.json: requireSabotage drops T4',
            why: 'a person looked at it',
          },
        ],
      }),
    });
    mainGains({ ...GAINED, 'spec/weakened.json': null });
    expect(seen('--base', 'main')).toEqual({ status: 0, lines: [NOSPECS] });
  });

  it('a branch that left a broken main walks back for a readable attest.json from where it left, not from the fixed newest commit', () => {
    dir = gitRepo('attest-merge-base-');
    dirs.push(dir);
    const a = commit('A', { 'attest.json': T3, 'README.txt': 'one\n' });
    commit('P breaks attest.json', { 'attest.json': T3.slice(0, -1) });
    git(dir, 'checkout', '-q', '-b', 'work');
    commit('the branch restores it', { 'attest.json': T3 });
    mainGains({
      'attest.json': JSON.stringify({
        requireSabotage: ['T3', 'report-approval'],
      }),
    });
    expect(seen('--base', 'main')).toEqual({
      status: 0,
      lines: [
        NOSPECS,
        `base attest.json at main is not JSON; compared with attest.json at ${twelve(a)}, the last commit where it was readable`,
      ],
    });
  });

  it("the merge commit CI checks out, main's commit at merge time first and the branch second, while main moved on again, prints no line for what main gained and names what the merge dropped", () => {
    leave();
    const c = mainGains();
    git(dir, 'checkout', '-q', '--detach', c);
    git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge work into C', 'work');
    expect(git(dir, 'rev-parse', 'HEAD^1')).toBe(c);
    const merged = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', 'main');
    commit('C2', {
      'attest.json': JSON.stringify({
        requireSabotage: ['T3', 'report-approval', 'later'],
      }),
      'spec/features/later.json': JSON.stringify({
        feature: 'later',
        tier: 'T3',
        status: 'done',
        rules: [],
        cases: {},
      }),
      'sabotage/later.json': JSON.stringify({
        feature: 'later',
        requirements: [],
        cases: [],
      }),
    });
    git(dir, 'checkout', '-q', '--detach', merged);
    const onMerge = seen('--base', 'main');
    git(dir, 'rm', '-q', 'spec/features/report-approval.json');
    expect({ onMerge, dropped: seen('--base', 'main') }).toEqual({
      onMerge: {
        status: 0,
        lines: ['report-approval: 0 cases covered, 0 waived'],
      },
      dropped: {
        status: 1,
        lines: [
          NOSPECS,
          'UNKNOWN NAME requireSabotage report-approval: no tier T1 to T4 and no spec has this feature, so it requires nothing',
          'WEAKENED report-approval: spec removed',
        ],
      },
    });
  });

  it('run with --root from another folder and the base as a full commit id, a branch behind main prints the same lines', () => {
    leave({}, { 'attest.json': LOOSE });
    const c = mainGains();
    const out = runCli(['gate', '--root', dir, '--base', c], {
      cwd: folder('attest-merge-base-away-'),
    });
    expect({ status: out.status, lines: out.lines }).toEqual({
      status: 1,
      lines: [NOSPECS, DROPS_T3],
    });
  });

  it('a shallow clone of a branch behind main prints the no-common-commit BASE FAILED line and fails, then passes once the full history is fetched', () => {
    leave();
    mainGains();
    const shallow = folder('attest-merge-base-clone-');
    git(
      tmpdir(),
      'clone',
      '-q',
      '--depth',
      '1',
      '--no-single-branch',
      `file://${dir}`,
      shallow,
    );
    dir = shallow;
    git(dir, 'branch', '-q', 'main', 'origin/main');
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('work');
    const before = seen('--base', 'main');
    git(dir, 'fetch', '-q', '--unshallow');
    expect({ before, after: seen('--base', 'main') }).toEqual({
      before: { status: 1, lines: [NOSPECS, NO_COMMON] },
      after: { status: 0, lines: [NOSPECS] },
    });
  });

  it('a clone with partial history fails closed instead of comparing with an older commit', () => {
    dir = gitRepo('attest-merge-base-');
    dirs.push(dir);
    const x = commit('X', { 'attest.json': T3, 'README.txt': 'one\n' });
    commit('Y adds s', {
      'spec/features/s.json': JSON.stringify({
        feature: 's',
        tier: 'T3',
        status: 'done',
        rules: [],
        cases: {},
      }),
    });
    git(dir, 'checkout', '-q', '-b', 'work');
    for (let step = 0; step < 6; step += 1)
      git(dir, 'commit', '-q', '--allow-empty', '-m', `step ${step}`);
    const merge = git(
      dir,
      'commit-tree',
      `${x}^{tree}`,
      '-p',
      x,
      '-p',
      git(dir, 'rev-parse', 'HEAD'),
      '-m',
      'merge X into the chain',
    );
    git(dir, 'reset', '-q', '--hard', merge);
    const full = folder('attest-merge-base-full-');
    const depth = folder('attest-merge-base-depth-');
    git(tmpdir(), 'clone', '-q', `file://${dir}`, full);
    git(
      tmpdir(),
      'clone',
      '-q',
      '--depth',
      '3',
      '--no-single-branch',
      `file://${dir}`,
      depth,
    );
    for (const clone of [full, depth]) git(clone, 'checkout', '-q', 'work');
    const seenIn = (clone) => {
      const out = runCli(['gate', '--base', 'origin/main'], { cwd: clone });
      return { status: out.status, lines: out.lines };
    };
    const rooted = runCli(['gate', '--root', depth, '--base', 'origin/main'], {
      cwd: folder('attest-merge-base-away-'),
    });
    expect({
      full: seenIn(full),
      depth: seenIn(depth),
      rooted: { status: rooted.status, lines: rooted.lines },
    }).toEqual({
      full: {
        status: 1,
        lines: [NOSPECS, 'WEAKENED s: spec removed'],
      },
      depth: {
        status: 1,
        lines: [
          NOSPECS,
          'BASE FAILED origin/main: git finds no commit where this branch left it; fetch the full history, never skip the check',
        ],
      },
      rooted: {
        status: 1,
        lines: [
          NOSPECS,
          'BASE FAILED origin/main: git finds no commit where this branch left it; fetch the full history, never skip the check',
        ],
      },
    });
  });

  it('a branch made with git checkout --orphan, before and after its first commit, prints the no-common-commit BASE FAILED line, compares nothing and fails', () => {
    leave();
    git(dir, 'checkout', '-q', '--orphan', 'lone');
    writeFileSync(join(dir, 'attest.json'), LOOSE);
    const unborn = seen('--base', 'main');
    commit('lone');
    expect({ unborn, orphan: seen('--base', 'main') }).toEqual({
      unborn: { status: 1, lines: [NOSPECS, NO_COMMON] },
      orphan: { status: 1, lines: [NOSPECS, NO_COMMON] },
    });
  });

  // O on main; main gains M1 and the branch W1; each then merges the other's, so both are merge points.
  const crissCross = () => {
    dir = gitRepo('attest-merge-base-');
    dirs.push(dir);
    commit('O', { 'attest.json': T3, 'spec/hostile-axes.json': '[]' });
    git(dir, 'checkout', '-q', '-b', 'work');
    const w1 = commit('W1', { 'w.txt': 'w\n' });
    git(dir, 'checkout', '-q', 'main');
    const m1 = commit('M1', { 'm.txt': 'm\n' });
    git(dir, 'merge', '-q', '--no-ff', '-m', 'M2', w1);
    git(dir, 'checkout', '-q', 'work');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'W2', m1);
    expect(
      git(dir, 'merge-base', '--all', 'main', 'HEAD').split('\n').sort(),
    ).toEqual([m1, w1].sort());
  };

  it('a criss-cross history with two merge points prints the more-than-one BASE FAILED line, compares nothing and fails, then passes once main is merged in', () => {
    crissCross();
    writeFileSync(join(dir, 'attest.json'), LOOSE);
    const crossed = seen('--base', 'main');
    writeFileSync(join(dir, 'attest.json'), T3);
    git(dir, 'merge', '-q', '--no-edit', 'main');
    expect({ crossed, merged: seen('--base', 'main') }).toEqual({
      crossed: { status: 1, lines: [NOSPECS, MORE_THAN_ONE] },
      merged: { status: 0, lines: [NOSPECS] },
    });
  });

  it('under --json each BASE FAILED line is among the problems and ok is false', () => {
    const json = () => {
      const out = runCli(['gate', '--base', 'main', '--json'], { cwd: dir });
      const body = JSON.parse(out.lines.join('\n'));
      return {
        status: out.status,
        ok: body.ok,
        problems: body.problems.map((p) => p.line),
      };
    };
    crissCross();
    const crossed = json();
    leave();
    git(dir, 'checkout', '-q', '--orphan', 'lone');
    commit('lone');
    expect({ crossed, orphan: json() }).toEqual({
      crossed: { status: 1, ok: false, problems: [MORE_THAN_ONE] },
      orphan: { status: 1, ok: false, problems: [NO_COMMON] },
    });
  });

  it('docs/commands.md says --base compares with the commit where your branch left the base', () => {
    const docs = readFileSync(join(REPO, 'docs', 'commands.md'), 'utf8');
    expect(
      holds(
        docs,
        '`--base <ref>` compares with the commit where your branch left `<ref>`, so what `<ref>` gained later is never counted against you.',
      ),
    ).toBe(true);
  });

  it("docs/trust.md says a branch combined with main's later commits is covered only by main's own full run after merge", () => {
    const docs = readFileSync(join(REPO, 'docs', 'trust.md'), 'utf8');
    expect(
      holds(
        docs,
        "A branch combined with commits main gained later is covered only by main's own full run after merge.",
      ),
    ).toBe(true);
  });

  it('the CI job that runs gate --merge --base checks out the full history', () => {
    const workflow = yaml.safeLoad(
      readFileSync(join(REPO, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    const jobs = Object.entries(workflow.jobs)
      .filter(([, job]) =>
        (job.steps ?? []).some((step) =>
          String(step.run ?? '').includes('gate --merge --base'),
        ),
      )
      .map(([name, job]) => ({
        job: name,
        fetchDepth: job.steps.find((step) =>
          String(step.uses ?? '').startsWith('actions/checkout@'),
        )?.with?.['fetch-depth'],
      }));
    expect({
      found: jobs.length > 0,
      shallow: jobs.filter((j) => j.fetchDepth !== 0),
    }).toEqual({ found: true, shallow: [] });
  });
});
