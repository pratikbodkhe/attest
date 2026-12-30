const { spawnSync } = require('child_process');
const {
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdtempSync,
} = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { CLI, REPO, gitRepo, runCli, write } = require('./support/repo');

const PAGE_HEAD =
  '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>prices proof</title>\n<style>\n:root{--bg:#fbfaf7;--fg:#1f2328;--muted:#5d6670;--card:#fff;--line:#e3e0d8;--ok:#1a7f37;--bad:#c4321a;--warn:#9a6700;--quote:#f3f0e8}\n@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#15171a;--fg:#e8e6e1;--muted:#a1a7ad;--card:#1e2125;--line:#33373c;--ok:#4ac26b;--bad:#ff7b6b;--warn:#d4a72c;--quote:#262a2f;color-scheme:dark}}\n:root[data-theme="dark"]{--bg:#15171a;--fg:#e8e6e1;--muted:#a1a7ad;--card:#1e2125;--line:#33373c;--ok:#4ac26b;--bad:#ff7b6b;--warn:#d4a72c;--quote:#262a2f;color-scheme:dark}\n*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}\nmain{max-width:860px;margin:0 auto;padding-block:24px 64px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}\nh1{font-size:1.6rem;margin:0 0 4px}h4{margin:0 0 4px;font-size:.78rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}\n.summary{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0 24px}.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:150px}\n.stat b{display:block;font-size:1.3rem}.verdict{font-weight:600}.verdict.ok{color:var(--ok)}.verdict.bad{color:var(--bad)}.verdict.warn{color:var(--warn)}\n.case{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--ok);border-radius:10px;padding:14px 16px;margin:0 0 14px}\n.case.fail{border-left-color:var(--bad)}.case header{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;margin-bottom:8px}\n.mark{font-weight:700}.pass .mark{color:var(--ok)}.fail .mark{color:var(--bad)}.asks{flex:1 1 300px}\n.row{margin:10px 0}blockquote{margin:4px 0;padding:6px 10px;background:var(--quote);border-radius:6px;font-style:italic}\n.test{border-top:1px dashed var(--line);padding:6px 0}.test .ref span{font-weight:700}.test.ok .ref span{color:var(--ok)}.test.bad .ref span{color:var(--bad)}\nsmall{color:var(--muted)}dl{margin:6px 0 0;display:grid;grid-template-columns:minmax(90px,auto) 1fr;gap:4px 10px}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}\nimg{max-width:100%;border:1px solid var(--line);border-radius:6px}code{font-size:.9em}\n.judge.match strong{color:var(--ok)}.judge.partial strong,.judge.stale strong,.judge.missing strong{color:var(--warn)}.judge.mismatch strong{color:var(--bad)}\n.reason{color:var(--muted)}.problem{color:var(--bad);font-family:ui-monospace,monospace;font-size:.85em;margin:2px 0}\nul{margin:4px 0 0;padding-left:18px}\n</style></head><body><main>\n';
// Recorded once from the cli of origin/main (39f4914) before the change, so the lines below are what attest printed then.
const APPROVED_BODY =
  '<h1>prices</h1>\n<p>Spec building, approved by Sam on 2026-03-04 · asked for in <code>intent/prices/brief.md</code></p>\n<div class="summary">\n<div class="stat"><span>Verdict</span><b class="verdict warn">Tests pass; the judge has doubts about 1</b></div>\n<div class="stat"><span>Cases proven</span><b>0 of 1</b></div>\n<div class="stat"><span>Judge: test checks the promise</span><b>0 of 1</b></div>\n<div class="stat"><span>Request quoted</span><b>1 of 1 sentences</b></div>\n</div>\n\n<article class="case fail">\n  <header><span class="mark">✗</span><code>R:tax</code><span class="asks">THE app SHALL add 10 percent tax</span></header>\n  <div class="row"><h4>You asked</h4><blockquote>Add tax to every price.</blockquote></div>\n  <div class="row"><h4>You were promised</h4><p>a $10.00 price shows $11.00</p></div>\n  <div class="row"><h4>What the tests saw</h4><div class="test bad"><div class="ref"><span>✗</span> shows the taxed price <small>no test run yet</small></div></div></div>\n  <div class="row"><h4>Test judge</h4><p class="judge missing"><strong>missing</strong>: not judged yet</p></div>\n  \n</article>\n\n<p><small>Built by attest from the spec, the test receipts and the judge\'s verdicts. Pass or fail is decided by code; only the judge\'s reasons are written by a model.</small></p>\n</main></body></html>\n';
const APPROVED_JSON =
  '{"feature":"prices","status":"building","sources":["intent/prices/brief.md"],"request":{"quoted":1,"total":1,"unread":[]},"out":[],"background":[],"approval":{"by":"Sam","at":"2026-03-04T23:30:00.000Z"},"problems":[],"cases":[{"id":"R:tax","asks":"THE app SHALL add 10 percent tax","quotes":["Add tax to every price."],"sees":"a $10.00 price shows $11.00","waiver":null,"tests":[{"ref":"price.test.js > shows the taxed price","ok":false,"status":"no test run yet","evidence":[]}],"judge":{"state":"missing","reason":null},"problems":[]}]}\n';
const MISSING_BODY =
  '<h1>prices</h1>\n<p>Spec building, <strong>not approved</strong> · asked for in <code>intent/prices/brief.md</code></p>\n<div class="summary">\n<div class="stat"><span>Verdict</span><b class="verdict bad">Not proven yet</b></div>\n<div class="stat"><span>Cases proven</span><b>0 of 1</b></div>\n<div class="stat"><span>Judge: test checks the promise</span><b>0 of 1</b></div>\n<div class="stat"><span>Request quoted</span><b>1 of 1 sentences</b></div>\n</div>\n<div class="row"><h4>Gate</h4><p class="problem">NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json</p></div>\n<article class="case fail">\n  <header><span class="mark">✗</span><code>R:tax</code><span class="asks">THE app SHALL add 10 percent tax</span></header>\n  <div class="row"><h4>You asked</h4><blockquote>Add tax to every price.</blockquote></div>\n  <div class="row"><h4>You were promised</h4><p>a $10.00 price shows $11.00</p></div>\n  <div class="row"><h4>What the tests saw</h4><div class="test bad"><div class="ref"><span>✗</span> shows the taxed price <small>no test run yet</small></div></div></div>\n  <div class="row"><h4>Test judge</h4><p class="judge missing"><strong>missing</strong>: not judged yet</p></div>\n  \n</article>\n\n<p><small>Built by attest from the spec, the test receipts and the judge\'s verdicts. Pass or fail is decided by code; only the judge\'s reasons are written by a model.</small></p>\n</main></body></html>\n';
const MISSING_JSON =
  '{"feature":"prices","status":"building","sources":["intent/prices/brief.md"],"request":{"quoted":1,"total":1,"unread":[]},"out":[],"background":[],"approval":null,"problems":["NOT APPROVED prices: a person approves the spec before it is built; show it with attest approve spec/features/prices.json"],"cases":[{"id":"R:tax","asks":"THE app SHALL add 10 percent tax","quotes":["Add tax to every price."],"sees":"a $10.00 price shows $11.00","waiver":null,"tests":[{"ref":"price.test.js > shows the taxed price","ok":false,"status":"no test run yet","evidence":[]}],"judge":{"state":"missing","reason":null},"problems":[]}]}\n';
const NO_DATE_BODY =
  '<h1>prices</h1>\n<p>Spec building, <strong>not approved</strong> · asked for in <code>intent/prices/brief.md</code></p>\n<div class="summary">\n<div class="stat"><span>Verdict</span><b class="verdict warn">Tests pass; the judge has doubts about 1</b></div>\n<div class="stat"><span>Cases proven</span><b>0 of 1</b></div>\n<div class="stat"><span>Judge: test checks the promise</span><b>0 of 1</b></div>\n<div class="stat"><span>Request quoted</span><b>1 of 1 sentences</b></div>\n</div>\n\n<article class="case fail">\n  <header><span class="mark">✗</span><code>R:tax</code><span class="asks">THE app SHALL add 10 percent tax</span></header>\n  <div class="row"><h4>You asked</h4><blockquote>Add tax to every price.</blockquote></div>\n  <div class="row"><h4>You were promised</h4><p>a $10.00 price shows $11.00</p></div>\n  <div class="row"><h4>What the tests saw</h4><div class="test bad"><div class="ref"><span>✗</span> shows the taxed price <small>no test run yet</small></div></div></div>\n  <div class="row"><h4>Test judge</h4><p class="judge missing"><strong>missing</strong>: not judged yet</p></div>\n  \n</article>\n\n<p><small>Built by attest from the spec, the test receipts and the judge\'s verdicts. Pass or fail is decided by code; only the judge\'s reasons are written by a model.</small></p>\n</main></body></html>\n';
const NO_DATE_JSON =
  '{"feature":"prices","status":"building","sources":["intent/prices/brief.md"],"request":{"quoted":1,"total":1,"unread":[]},"out":[],"background":[],"approval":null,"problems":[],"cases":[{"id":"R:tax","asks":"THE app SHALL add 10 percent tax","quotes":["Add tax to every price."],"sees":"a $10.00 price shows $11.00","waiver":null,"tests":[{"ref":"price.test.js > shows the taxed price","ok":false,"status":"no test run yet","evidence":[]}],"judge":{"state":"missing","reason":null},"problems":[]}]}\n';
const NOT_JSON_BODY =
  '<h1>prices</h1>\n<p>Spec building, <strong>not approved</strong> · asked for in <code>intent/prices/brief.md</code></p>\n<div class="summary">\n<div class="stat"><span>Verdict</span><b class="verdict warn">Tests pass; the judge has doubts about 1</b></div>\n<div class="stat"><span>Cases proven</span><b>0 of 1</b></div>\n<div class="stat"><span>Judge: test checks the promise</span><b>0 of 1</b></div>\n<div class="stat"><span>Request quoted</span><b>1 of 1 sentences</b></div>\n</div>\n\n<article class="case fail">\n  <header><span class="mark">✗</span><code>R:tax</code><span class="asks">THE app SHALL add 10 percent tax</span></header>\n  <div class="row"><h4>You asked</h4><blockquote>Add tax to every price.</blockquote></div>\n  <div class="row"><h4>You were promised</h4><p>a $10.00 price shows $11.00</p></div>\n  <div class="row"><h4>What the tests saw</h4><div class="test bad"><div class="ref"><span>✗</span> shows the taxed price <small>no test run yet</small></div></div></div>\n  <div class="row"><h4>Test judge</h4><p class="judge missing"><strong>missing</strong>: not judged yet</p></div>\n  \n</article>\n\n<p><small>Built by attest from the spec, the test receipts and the judge\'s verdicts. Pass or fail is decided by code; only the judge\'s reasons are written by a model.</small></p>\n</main></body></html>\n';
const NOT_JSON_JSON =
  '{"feature":"prices","status":"building","sources":["intent/prices/brief.md"],"request":{"quoted":1,"total":1,"unread":[]},"out":[],"background":[],"approval":null,"problems":[],"cases":[{"id":"R:tax","asks":"THE app SHALL add 10 percent tax","quotes":["Add tax to every price."],"sees":"a $10.00 price shows $11.00","waiver":null,"tests":[{"ref":"price.test.js > shows the taxed price","ok":false,"status":"no test run yet","evidence":[]}],"judge":{"state":"missing","reason":null},"problems":[]}]}\n';

const BRIEF = 'Add tax to every price.\n';
const AT = '2026-03-04T23:30:00.000Z';
const WROTE = `wrote ${join('.receipts', 'report', 'prices.html')}\n`;
const FILE = 'spec/features/prices.json';
const APPROVAL = 'spec/approvals/prices.json';
const SOURCE_LINE = ' · asked for in <code>intent/prices/brief.md</code></p>';

const spec = (extra = {}) => ({
  feature: 'prices',
  tier: 'T1',
  status: 'building',
  intent: {
    sources: ['intent/prices/brief.md'],
    quotes: [
      {
        id: 'Q1',
        source: 'intent/prices/brief.md',
        text: 'Add tax to every price.',
      },
    ],
  },
  rules: [
    { id: 'tax', from: ['Q1'], ears: 'THE app SHALL add 10 percent tax' },
  ],
  cases: {
    'R:tax': {
      sees: 'a $10.00 price shows $11.00',
      tests: ['price.test.js > shows the taxed price'],
    },
  },
  ...extra,
});

const twoRules = () =>
  spec({
    rules: [
      { id: 'tax', from: ['Q1'], ears: 'THE app SHALL add 10 percent tax' },
      { id: 'round', from: ['Q1'], ears: 'THE app SHALL round to the cent' },
    ],
    cases: {
      'R:tax': {
        sees: 'a $10.00 price shows $11.00',
        tests: ['price.test.js > shows the taxed price'],
      },
      'R:round': {
        sees: 'a $0.333 price shows $0.33',
        tests: ['price.test.js > rounds the price'],
      },
    },
  });

const reworded = () =>
  spec({
    rules: [
      { id: 'tax', from: ['Q1'], ears: 'THE app SHALL add 12 percent tax' },
    ],
  });

const cli = (dir, ...args) => {
  const out = spawnSync('node', [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, TZ: 'Pacific/Kiritimati' },
  });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr };
};

describe('the report shows an approval only while it still matches the spec', () => {
  let dir;
  const put = (value) => write(dir, FILE, JSON.stringify(value));
  const approvalFile = () => join(dir, APPROVAL);
  const saved = () => JSON.parse(readFileSync(approvalFile(), 'utf8'));
  const save = (value) =>
    write(dir, APPROVAL, `${JSON.stringify(value, null, 2)}\n`);
  const approve = (by = 'Sam', value = spec()) => {
    put(value);
    spawnSync('git', ['add', '-A'], { cwd: dir });
    expect(cli(dir, 'approve', FILE, '--by', by).status).toBe(0);
    save({ ...saved(), at: AT });
  };
  const page = () =>
    readFileSync(join(dir, '.receipts', 'report', 'prices.html'), 'utf8');
  const json = () => cli(dir, 'report', FILE, '--json').stdout;
  const wrote = () => cli(dir, 'report', FILE);
  const line = (html) => html.split('\n').find((l) => l.startsWith('<p>Spec '));
  const asApproved = `<p>Spec building, approved by Sam on 2026-03-04${SOURCE_LINE}`;
  const asChanged = `<p>Spec building, <strong>changed since Sam approved it on 2026-03-04</strong>${SOURCE_LINE}`;
  const changedJson = `"approval":null,"changedSince":{"by":"Sam","at":"${AT}"}`;
  const noChangedSince = (raw) => expect(raw).not.toContain('changedSince');
  const notApprovedPage = (html) =>
    expect(line(html)).toBe(
      `<p>Spec building, <strong>not approved</strong>${SOURCE_LINE}`,
    );

  beforeEach(() => {
    dir = gitRepo('attest-report-approval-');
    write(dir, 'intent/prices/brief.md', BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
    put(spec());
    spawnSync('git', ['add', '-A'], { cwd: dir });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('says changed since Sam approved it, never approved by, once an approved rule is reworded', () => {
    approve();
    put(reworded());
    expect(wrote().stdout).toBe(WROTE);
    const html = page();
    expect(line(html)).toBe(asChanged);
    expect(html).not.toContain('approved by');
    expect(html).toContain(
      '<p class="problem">CHANGED SINCE APPROVAL prices: rule tax changed; Sam approved it on 2026-03-04</p>',
    );
    const raw = json();
    expect(raw).toContain(changedJson);
    const data = JSON.parse(raw);
    expect(data.approval).toBeNull();
    expect(data.changedSince).toEqual({ by: 'Sam', at: AT });
    const keys = Object.keys(data);
    expect(keys[keys.indexOf('approval') + 1]).toBe('changedSince');
    expect(keys).toEqual([
      'feature',
      'status',
      'sources',
      'request',
      'out',
      'background',
      'approval',
      'changedSince',
      'problems',
      'cases',
    ]);
  });

  it('says changed since Sam approved it on a spec still grilling, where the gate checks no approval', () => {
    approve();
    put({ ...reworded(), status: 'grilling' });
    wrote();
    const html = page();
    expect(line(html)).toBe(
      `<p>Spec grilling, <strong>changed since Sam approved it on 2026-03-04</strong>${SOURCE_LINE}`,
    );
    expect(html).not.toContain('approved by');
    expect(html).not.toContain('CHANGED SINCE APPROVAL');
    expect(json()).toContain(changedJson);
  });

  it('agrees with the gate: reordered rules and a renamed test stay approved, a reworded sees turns both to changed', () => {
    approve('Sam', twoRules());
    const original = twoRules();
    const moved = {
      ...original,
      rules: [...original.rules].reverse(),
      cases: {
        ...original.cases,
        'R:round': {
          ...original.cases['R:round'],
          tests: ['price.test.js > rounds to the cent'],
        },
      },
    };
    put(moved);
    spawnSync('git', ['add', '-A'], { cwd: dir });
    wrote();
    expect(line(page())).toBe(asApproved);
    const raw = json();
    expect(JSON.parse(raw).approval).toEqual({ by: 'Sam', at: AT });
    noChangedSince(raw);
    expect(
      runCli(['gate'], { cwd: dir }).lines.filter((l) =>
        l.startsWith('CHANGED SINCE APPROVAL'),
      ),
    ).toEqual([]);
    put({ ...moved, status: 'done' });
    wrote();
    expect(line(page())).toBe(
      `<p>Spec done, approved by Sam on 2026-03-04${SOURCE_LINE}`,
    );
    const done = json();
    expect(JSON.parse(done).approval).toEqual({ by: 'Sam', at: AT });
    noChangedSince(done);
    put({
      ...moved,
      cases: {
        ...moved.cases,
        'R:tax': { ...moved.cases['R:tax'], sees: 'a $10.00 price shows $11' },
      },
    });
    wrote();
    expect(line(page())).toBe(asChanged);
    expect(json()).toContain(changedJson);
    expect(runCli(['gate'], { cwd: dir }).lines).toContain(
      'CHANGED SINCE APPROVAL prices: what the person sees in R:tax changed; Sam approved it on 2026-03-04',
    );
  });

  it('documents changedSince in the report json contract', () => {
    expect(
      readFileSync(join(REPO, 'docs/design/contract-v0.1.md'), 'utf8'),
    ).toContain('approval: {by, at} | null, changedSince?: {by, at}, problems');
  });

  it('shows approved by Sam on the saved date while nothing approved has changed, with no changedSince key', () => {
    approve();
    expect(wrote().stdout).toBe(WROTE);
    expect(page()).toBe(PAGE_HEAD + APPROVED_BODY);
    expect(line(page())).toBe(asApproved);
    const raw = json();
    expect(raw).toBe(APPROVED_JSON);
    noChangedSince(raw);
  });

  it('shows not approved and approval null with no changedSince key when no one approved the spec', () => {
    expect(existsSync(approvalFile())).toBe(false);
    expect(wrote().stdout).toBe(WROTE);
    expect(page()).toBe(PAGE_HEAD + MISSING_BODY);
    const raw = json();
    expect(raw).toBe(MISSING_JSON);
    noChangedSince(raw);
  });

  it('still writes the page and shows not approved, without the name, for an approval file with no date or fingerprint', () => {
    write(dir, APPROVAL, '{"by":"Sam"}');
    const out = wrote();
    expect(out).toEqual({
      status: 0,
      stdout: WROTE,
      stderr: '',
    });
    expect(page()).toBe(PAGE_HEAD + NO_DATE_BODY);
    expect(line(page())).not.toContain('Sam');
    const raw = json();
    expect(raw).toBe(NO_DATE_JSON);
    noChangedSince(raw);
  });

  it('still writes the page and shows not approved for an approval file that is not JSON', () => {
    write(dir, APPROVAL, 'not json {');
    expect(wrote()).toEqual({
      status: 0,
      stdout: WROTE,
      stderr: '',
    });
    expect(page()).toBe(PAGE_HEAD + NOT_JSON_BODY);
    const raw = json();
    expect(raw).toBe(NOT_JSON_JSON);
    noChangedSince(raw);
  });

  it('turns to changed since for an edited quote, rule, sees, sources or tier, and back to approved when the edit is undone', () => {
    write(dir, 'intent/prices/extra.md', 'Round it.\n');
    spawnSync('git', ['add', '-A'], { cwd: dir });
    const edits = {
      quote: (s) => {
        s.intent.quotes[0].text = 'Add tax to each price.';
      },
      rule: (s) => {
        s.rules[0].ears = 'THE app SHALL add 12 percent tax';
      },
      sees: (s) => {
        s.cases['R:tax'].sees = 'a $10.00 price shows $11';
      },
      sources: (s) => {
        s.intent.sources = ['intent/prices/brief.md', 'intent/prices/extra.md'];
      },
      tier: (s) => {
        s.tier = 'T2';
      },
    };
    approve();
    for (const [name, edit] of Object.entries(edits)) {
      const edited = spec();
      edit(edited);
      put(edited);
      wrote();
      const html = page();
      expect({
        name,
        changed: html.includes(
          '<p>Spec building, <strong>changed since Sam approved it on 2026-03-04</strong>',
        ),
        approvedBy: html.includes('approved by'),
        json: json().includes(changedJson),
      }).toEqual({ name, changed: true, approvedBy: false, json: true });
      put(spec());
      wrote();
      expect({ name, line: line(page()) }).toEqual({
        name,
        line: asApproved,
      });
      const raw = json();
      expect(JSON.parse(raw).approval).toEqual({ by: 'Sam', at: AT });
      noChangedSince(raw);
    }
  });

  it('escapes a name with markup in the changed since line', () => {
    approve('<b>Sam</b>');
    put(reworded());
    wrote();
    const html = page();
    expect(line(html)).toBe(
      `<p>Spec building, <strong>changed since &lt;b&gt;Sam&lt;/b&gt; approved it on 2026-03-04</strong>${SOURCE_LINE}`,
    );
    expect(html).not.toContain('<b>Sam</b>');
    expect(JSON.parse(json()).changedSince).toEqual({
      by: '<b>Sam</b>',
      at: AT,
    });
  });

  it('shows not approved for an approval file holding null or a fingerprint version 2', () => {
    approve();
    const real = saved();
    for (const file of [
      'null',
      JSON.stringify({ ...real, digest: { ...real.digest, v: 2 } }),
    ]) {
      write(dir, APPROVAL, file);
      expect(wrote().stdout).toBe(WROTE);
      notApprovedPage(page());
      const raw = json();
      expect(JSON.parse(raw).approval).toBeNull();
      noChangedSince(raw);
    }
  });

  it('shows not approved for an approval file cut off halfway or with no items', () => {
    approve();
    const real = saved();
    const whole = readFileSync(approvalFile(), 'utf8');
    for (const file of [
      whole.slice(0, Math.floor(whole.length / 2)),
      JSON.stringify({ ...real, digest: { ...real.digest, items: {} } }),
    ]) {
      write(dir, APPROVAL, file);
      expect(wrote().stdout).toBe(WROTE);
      const html = page();
      notApprovedPage(html);
      expect(html).not.toContain('approved by');
      expect(html).not.toContain('changed since');
      const raw = json();
      expect(JSON.parse(raw).approval).toBeNull();
      noChangedSince(raw);
    }
  });

  it('shows changed since, never approved by, for a fingerprint edited by hand or copied from another feature', () => {
    approve();
    const real = saved();
    write(dir, 'intent/orders/brief.md', 'Ship in two days.\n');
    write(
      dir,
      'spec/features/orders.json',
      JSON.stringify({
        feature: 'orders',
        tier: 'T1',
        status: 'building',
        intent: {
          sources: ['intent/orders/brief.md'],
          quotes: [
            {
              id: 'Q1',
              source: 'intent/orders/brief.md',
              text: 'Ship in two days.',
            },
          ],
        },
        rules: [
          { id: 'ship', from: ['Q1'], ears: 'THE app SHALL ship in two days' },
        ],
        cases: { 'R:ship': { sees: 'the order says two days', tests: [] } },
      }),
    );
    spawnSync('git', ['add', '-A'], { cwd: dir });
    expect(
      cli(dir, 'approve', 'spec/features/orders.json', '--by', 'Sam').status,
    ).toBe(0);
    const other = JSON.parse(
      readFileSync(join(dir, 'spec/approvals/orders.json'), 'utf8'),
    );
    for (const file of [
      { ...real, digest: { ...real.digest, sha256: 'a'.repeat(64) } },
      { ...other, feature: 'prices', at: AT },
    ]) {
      save(file);
      wrote();
      const html = page();
      expect(line(html)).toBe(asChanged);
      expect(html).not.toContain('approved by');
      const raw = json();
      expect(raw).toContain(changedJson);
      expect(JSON.parse(raw).approval).toBeNull();
    }
  });

  it('reads a full copy approval an earlier attest saved the same way: approved while it matches, changed since after a rule edit', () => {
    const s = spec();
    save({
      feature: 'prices',
      by: 'Sam',
      at: AT,
      content: {
        feature: 'prices',
        tier: s.tier,
        intent: s.intent,
        rules: s.rules,
        facts: [],
        dependencies: [],
        writes: [],
        sees: { 'R:tax': s.cases['R:tax'].sees },
      },
    });
    wrote();
    expect(line(page())).toBe(asApproved);
    const raw = json();
    expect(JSON.parse(raw).approval).toEqual({ by: 'Sam', at: AT });
    noChangedSince(raw);
    put(reworded());
    wrote();
    expect(line(page())).toBe(asChanged);
    expect(json()).toContain(changedJson);
  });

  it('gives the same approval JSON from another folder with --root and with --json before the spec', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'attest-report-elsewhere-'));
    try {
      approve();
      for (const edit of [false, true]) {
        if (edit) put(reworded());
        const here = json();
        const there = cli(
          elsewhere,
          'report',
          '--json',
          FILE,
          '--root',
          dir,
        ).stdout;
        expect(there).toBe(here);
        expect(there.includes('"changedSince"')).toBe(edit);
        expect(there).toContain(
          edit ? changedJson : `"approval":{"by":"Sam","at":"${AT}"}`,
        );
      }
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
