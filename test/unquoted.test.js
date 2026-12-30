const { spawnSync } = require('child_process');
const { existsSync, readFileSync, readdirSync, rmSync } = require('fs');
const { join } = require('path');
const { REPO, git, gitRepo, holds, runCli, write } = require('./support/repo');
const { gateRepo } = require('./support/gateRepo');

const SOURCE = 'intent/shipping/brief.md';
const FILE = 'spec/features/shipping.json';
const APPROVAL = 'spec/approvals/shipping.json';
const FREE = 'Free shipping on orders of $100 or more.';
const LOCAL = 'Not for international orders.';
const AFTER = 'Check the total after discounts.';
const BRIEF = `${FREE} ${LOCAL} ${AFTER}\n`;
const UNREAD =
  'NOT CHECKED shipping: attest cannot read intent/shipping/mockup.png; compare it with the spec yourself';

const line = (text, at = 1, source = SOURCE) =>
  `UNQUOTED shipping: "${text}" (${source}:${at}) is not quoted; quote it and answer it, or give it an "out" reason`;
const quote = (id, text, extra = {}) => ({
  id,
  source: SOURCE,
  text,
  ...extra,
});

const spec = (quotes, extra = {}) => ({
  feature: 'shipping',
  tier: 'T1',
  status: 'grilling',
  intent: { sources: [SOURCE], quotes },
  rules: [
    {
      id: 'free',
      from: quotes.filter((q) => !q.out).map((q) => q.id),
      ears: 'WHEN the total is $100 or more THE shop SHALL ship free',
    },
  ],
  cases: { 'R:free': { sees: 'an order of $100 ships for $0' } },
  ...extra,
});
const TWO = [quote('Q1', FREE), quote('Q2', LOCAL)];
const ALL = [...TWO, quote('Q3', AFTER)];

describe('text of the request that no quote covers', () => {
  let dir;
  const put = (s) => write(dir, FILE, JSON.stringify(s));
  const run = (...args) => runCli(args, { cwd: dir });
  // The UNQUOTED lines of a brief whose given parts are quoted.
  const left = (brief, quoted = [], source = SOURCE) => {
    write(dir, source, brief);
    const quotes = quoted.map((text, i) => ({ id: `Q${i}`, source, text }));
    const s = spec(quotes);
    s.intent.sources = [source];
    if (!quotes.length) {
      delete s.rules[0].from;
      s.rules = [];
      s.cases = {};
    }
    put(s);
    const { status, lines } = run('trace', FILE);
    const found = lines.filter((l) => l.startsWith('UNQUOTED '));
    expect(status).toBe(found.length ? 1 : 0);
    return found;
  };
  const texts = (...args) =>
    left(...args).map((l) => /^UNQUOTED shipping: "(.*)" \(/.exec(l)[1]);

  beforeEach(() => {
    dir = gitRepo('attest-unquoted-');
    write(dir, SOURCE, BRIEF);
    write(dir, 'spec/hostile-axes.json', '[]');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('trace names the sentence of the shipping brief that nobody quoted, and exits 1', () => {
    put(spec(TWO));
    expect(run('trace', FILE)).toEqual({
      status: 1,
      lines: [`Q1 "${FREE}" -> R:free`, `Q2 "${LOCAL}" -> R:free`, line(AFTER)],
    });
  });

  it('names each sentence, list item, heading and code block in reading order, with its line', () => {
    expect(
      left(
        '# Shipping\n\nSend it free. Not abroad.\n\n- Round up\n- Show cents\n\n```\ntotal\nfee\n```\n',
      ),
    ).toEqual([
      line('Shipping', 1),
      line('Send it free.', 3),
      line('Not abroad.', 3),
      line('Round up', 5),
      line('Show cents', 6),
      line('total fee', 9),
    ]);
  });

  it('passes when every sentence is quoted', () => {
    put(spec(ALL));
    expect(run('trace', FILE)).toEqual({
      status: 0,
      lines: ALL.map((q) => `${q.id} "${q.text}" -> R:free`),
    });
  });

  it('covers text through curly quotes, other letter case, line breaks and CRLF', () => {
    expect(
      left(
        'Show the \u201ctotal\u201d,\r\nand don\u2019t\r\n  round it.\r\nThen stop.\r\n',
        ['show the "TOTAL", and don\'t round it.'],
      ),
    ).toEqual([line('Then stop.', 4)]);
  });

  it('covers a sentence that is quoted only to leave it out', () => {
    put(spec([...TWO, quote('Q3', AFTER, { out: 'next year' })]));
    expect(run('trace', FILE).status).toBe(0);
  });

  it('never covers part of a word', () => {
    expect(texts('Show the totals.', ['the total'])).toEqual([
      'Show the totals.',
    ]);
    expect(texts('Show a total.', ['a', 'o', 't'])).toEqual(['Show ... total']);
  });

  it('covers whole characters in a script written without spaces', () => {
    expect(texts('送料は無料です。海外は対象外。', ['送料は無料'])).toEqual([
      'です',
      '海外は対象外。',
    ]);
  });

  it('one quote covers the same sentence in both places', () => {
    expect(texts('Round up. Show cents. Round up.', ['Round up.'])).toEqual([
      'Show cents.',
    ]);
  });

  it('gives only the words left over when part of a sentence is quoted', () => {
    const brief =
      'Free shipping over $100, but not for international orders.\n';
    expect(texts(brief, ['Free shipping over $100'])).toEqual([
      'but not for international orders',
    ]);
    expect(texts(brief, ['but not'])).toEqual([
      'Free shipping over $100 ... for international orders',
    ]);
  });

  it('two overlapping quotes together cover a sentence', () => {
    expect(
      texts('Pay the bill now.', ['Pay the bill', 'the bill now.']),
    ).toEqual([]);
  });

  it('keeps $12.34 and e.g. inside their sentence', () => {
    expect(
      texts(
        'Pay $12.34 now. Use a card, e.g. Visa. Ask Dr. Lee, i.e. the owner. Done!',
      ),
    ).toEqual([
      'Pay $12.34 now.',
      'Use a card, e.g. Visa.',
      'Ask Dr. Lee, i.e. the owner.',
      'Done!',
    ]);
  });

  it('splits after the full stops of other languages', () => {
    expect(texts('送料は無料です。海外は対象外！')).toEqual([
      '送料は無料です。',
      '海外は対象外！',
    ]);
    expect(texts('هل الشحن مجاني؟ نعم.')).toEqual(['هل الشحن مجاني؟', 'نعم.']);
    expect(texts('मुफ़्त भेजें। विदेश नहीं।')).toEqual(['मुफ़्त भेजें।', 'विदेश नहीं।']);
  });

  it('splits a table at each row and any other text file at each line', () => {
    expect(texts('| Item | Fee |\n|---|---|\n| Book | 3 |\n')).toEqual([
      '| Item | Fee |',
      '| Book | 3 |',
    ]);
    expect(
      texts('item,fee\nbook. Red,3\n', [], 'intent/shipping/fees.csv'),
    ).toEqual(['item,fee', 'book. Red,3']);
  });

  it('asks for no quote of list numbers, check boxes, rules and fences', () => {
    expect(
      left(
        '1. Pay now\n2) Pay now\n- [x] Pay now\n* [ ] Pay now\n\n---\n\n***\n\n```js\nPay now\n```\n\n> Pay now\n',
        ['Pay now'],
      ),
    ).toEqual([]);
  });

  it('cuts long text at 200 characters and says how many follow', () => {
    const long = 'word '.repeat(52).trim();
    expect(texts(long)).toEqual([
      `${long.slice(0, 200)}... (59 more characters)`,
    ]);
  });

  it('prints control characters as spaces', () => {
    const [only] = left('Ship\u001b[31m it\u0007 free.\n');
    expect(only).toBe(line('Ship [31m it free.'));
  });

  it('approve prints the line after the summary and saves nothing, with and without a name', () => {
    put(spec(TWO));
    for (const args of [[], ['--by', 'Sam']]) {
      const { status, lines } = run('approve', FILE, ...args);
      expect(status).toBe(1);
      expect(lines.at(-1)).toBe(line(AFTER));
      expect(lines[0]).toBe(`shipping (T1, grilling), from ${SOURCE}`);
    }
    expect(existsSync(join(dir, APPROVAL))).toBe(false);
  });

  it('next sends the agent to quote it before it asks the person', () => {
    put(spec(TWO));
    expect(run('next')).toEqual({
      status: 0,
      lines: [
        `shipping: quote "${AFTER}" from ${SOURCE}:1 and answer it, or give it an "out" reason`,
      ],
    });
    write(dir, SOURCE, `${BRIEF}\nWrap it.\n`);
    write(dir, 'attest.json', '{}');
    expect(JSON.parse(run('next', '--json').lines.join('\n')).steps[0]).toEqual(
      expect.objectContaining({ who: 'agent', more: 1 }),
    );
  });

  it('a spec without an intent block prints what it printed before', () => {
    const s = spec([]);
    delete s.intent;
    delete s.rules[0].from;
    put(s);
    expect(run('trace', FILE)).toEqual({
      status: 0,
      lines: [
        'shipping: no intent block; save what was asked for under intent/shipping/ and quote it',
      ],
    });
  });

  it('approve lists background apart from what is left out on purpose', () => {
    write(dir, SOURCE, `hey, can you build me a page?\n\n${BRIEF}`);
    put(
      spec([
        quote('B1', 'hey, can you build me a page?', {
          out: 'a greeting',
          background: true,
        }),
        ...TWO,
        quote('Q3', AFTER, { out: 'next year' }),
      ]),
    );
    const { status, lines } = run('approve', FILE);
    expect(status).toBe(0);
    expect(lines.slice(-5)).toEqual([
      'Left out on purpose:',
      `  Q3 "${AFTER}": next year`,
      'Not part of the request:',
      '  B1 "hey, can you build me a page?": a greeting',
      `To approve, the person runs: attest approve ${FILE} --by "<their name>"`,
    ]);
  });

  it('refuses a background mark that is not true or false, or has no reason', () => {
    for (const [extra, why] of [
      [{ background: 'yes', out: 'a title' }, 'must be true or false'],
      [{ background: true }, 'needs an out reason'],
    ]) {
      put(spec([...TWO, quote('B1', AFTER, extra)]));
      expect(run('trace', FILE)).toEqual({
        status: 1,
        lines: [`INVALID ${FILE}: quote B1 background ${why}`],
      });
    }
  });

  it('says when a quote covers several sentences or stands in several places', () => {
    put(spec([quote('Q1', BRIEF.trim())]));
    expect(run('trace', FILE).lines).toEqual([
      `Q1 "${BRIEF.trim()}" (3 sentences) -> R:free`,
    ]);
    expect(run('approve', FILE).lines).toContain(
      `      asked for in Q1: "${BRIEF.trim()}" (3 sentences)`,
    );
    write(dir, SOURCE, 'Round up.\n\nRound up.\n');
    put(spec([quote('Q1', 'Round up.')]));
    expect(run('trace', FILE).lines).toEqual([
      'Q1 "Round up." (in 2 places) -> R:free',
    ]);
    write(dir, SOURCE, 'Pay. Go.\n\nPay. Go.\n');
    put(spec([quote('Q1', 'Pay. Go.')]));
    expect(run('trace', FILE).lines).toEqual([
      'Q1 "Pay. Go." (2 sentences, in 2 places) -> R:free',
    ]);
  });

  it('says that it cannot check a picture, and does not fail for it', () => {
    write(dir, 'intent/shipping/mockup.png', 'not really a png');
    const s = spec(ALL);
    s.intent.sources.push('intent/shipping/mockup.png');
    put(s);
    for (const command of ['trace', 'approve']) {
      const { status, lines } = run(command, FILE);
      expect(status).toBe(0);
      expect(lines).toContain(UNREAD);
    }
  });

  it('reads an empty file, a byte order mark, bytes that are not UTF-8 and an open code fence without a crash', () => {
    expect(texts('')).toEqual([]);
    expect(texts('\n \n\t\n')).toEqual([]);
    expect(texts('\ufeffShip it.', ['Ship it.'])).toEqual([]);
    expect(texts(Buffer.from([0x53, 0x68, 0xff, 0x70, 0x2e]))).toHaveLength(1);
    expect(
      texts('Ship it.\n\n```\nNot abroad.\n\nRound up.\n', ['Ship it.']),
    ).toEqual(['Not abroad. Round up.']);
  });

  it('a source outside the repository stays a missing source', () => {
    const s = spec(ALL);
    s.intent.sources.push('../outside.md');
    put(s);
    expect(run('trace', FILE).lines.at(-1)).toBe(
      'MISSING SOURCE shipping: ../outside.md is not in the repo; save what was asked for there',
    );
  });

  it('still names the unquoted text of one source when another is missing', () => {
    const s = spec(TWO);
    s.intent.sources.unshift('intent/shipping/gone.md');
    put(s);
    expect(run('trace', FILE).lines.slice(-2)).toEqual([
      'MISSING SOURCE shipping: intent/shipping/gone.md is not in the repo; save what was asked for there',
      line(AFTER),
    ]);
  });

  it('an open fence, a comment or a long fence name hides no sentence', () => {
    expect(texts('<!-- Not abroad. -->\nShip it.\n', ['Ship it.'])).toEqual([
      '<!-- Not abroad.',
    ]);
    expect(texts('```js refund it all\nShip it.\n```\n', ['Ship it.'])).toEqual(
      ['js refund it all'],
    );
  });

  it('never takes a number or a word of the request for a list number or a fence', () => {
    for (const [brief, words] of [
      ['Free for orders over\n100. Not abroad.\n', '100'],
      ['10、20、30個\n', '10、20、30個'],
      ['```refund everyone\n', 'refund'],
      ['```refund``` now\n', 'refund'],
      ['1. Pay\n2. Free over\n100. Go\n', '100'],
    ])
      expect(texts(brief).join('\n')).toContain(words);
  });

  it('lists every word of any mix of lists, tables, fences and other lines when nothing is quoted', () => {
    const script = String.raw`
      import fc from 'fast-check';
      import { coverageOf } from './core/coverage.mjs';
      const fence = '\x60'.repeat(3);
      const start = fc.constantFrom('', '- ', '> ', '> - ', '# ', '| ', '  ', '* [ ] ', '~~~', fence, '\t', '---', '. ');
      const word = fc.constantFrom('pay', 'über', '料金', 'नहीं', 'e.g.', 'a.b', '𝟘', 'don’t', '!', '\ufeff', '$3', '(no)');
      const line = fc.tuple(start, fc.array(word, { minLength: 2, maxLength: 5 })).map(([s, w]) => s + 'x y ' + w.join(' '));
      const text = fc.array(fc.oneof(line, fc.constant(''), fc.constant(fence)), { maxLength: 8 }).map((l) => l.join('\n'));
      const words = (t) => (t.match(/[\p{L}\p{N}]+/gu) ?? []).join();
      fc.assert(fc.property(text, fc.constantFrom('.md', '.csv'), (t, ending) => {
        const { left } = coverageOf(t, ending, []);
        return words(left.map((l) => l.text).join(' ')) === words(t) && !coverageOf(t, ending, [t]).left.length;
      }), { numRuns: 3000 });
      console.log('held');`;
    const out = spawnSync('node', ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      cwd: REPO,
    });
    expect(out.stderr).toBe('');
    expect(out.stdout).toBe('held\n');
  });

  it('a covered sentence that no rule answers is still unaddressed', () => {
    const s = spec(ALL);
    s.rules[0].from = ['Q1', 'Q2'];
    put(s);
    expect(run('trace', FILE).lines.at(-1)).toBe(
      `UNADDRESSED shipping Q3: "${AFTER}" has no rule, fact or write; answer it or mark it out of scope`,
    );
  });

  it('gives the same lines from a subfolder and with --root', () => {
    put(spec(TWO));
    write(dir, 'src/a.txt', '');
    const here = run('trace', FILE);
    expect(runCli(['trace', FILE], { cwd: join(dir, 'src') })).toEqual(here);
    expect(runCli(['trace', FILE, '--root', dir], { cwd: REPO })).toEqual(here);
  });
});

describe('the gate and the report with unquoted text', () => {
  let repo;
  const built = (quotes, extra = {}) =>
    spec(quotes, {
      status: 'done',
      cases: {
        'R:free': {
          sees: 'an order of $100 ships for $0',
          tests: ['ship.test.js > ships free'],
        },
      },
      ...extra,
    });
  const run = (...args) => runCli(args, { cwd: repo.dir });
  const put = (s) => write(repo.dir, FILE, JSON.stringify(s));
  const page = () => {
    expect(run('report', FILE).status).toBe(0);
    return readFileSync(
      join(repo.dir, '.receipts', 'report', 'shipping.html'),
      'utf8',
    );
  };
  const approve = () =>
    expect(run('approve', FILE, '--by', 'Sam').status).toBe(0);

  beforeEach(() => {
    repo = gateRepo({ axes: [] });
    write(repo.dir, SOURCE, `${FREE} ${LOCAL}\n`);
    put(built(TWO));
    approve();
    write(repo.dir, 'ship.test.js', '// a test\n');
    git(repo.dir, 'add', '-A');
    repo.receipt('ship.test.js', [{ title: 'ships free' }]);
  });

  afterEach(() => rmSync(repo.dir, { recursive: true, force: true }));

  it('a sentence added after the approval fails gate and gate --merge without a new test run', () => {
    expect(run('gate').status).toBe(0);
    write(repo.dir, SOURCE, BRIEF);
    for (const args of [['gate'], ['gate', '--merge']]) {
      const { status, lines } = run(...args);
      expect(status).toBe(1);
      expect(lines.filter((l) => l.startsWith('UNQUOTED '))).toEqual([
        line(AFTER),
      ]);
    }
  });

  it('the gate names unquoted text before any test has run', () => {
    write(repo.dir, SOURCE, BRIEF);
    rmSync(join(repo.dir, '.receipts'), { recursive: true });
    expect(run('gate').lines).toEqual(
      expect.arrayContaining(['NO RECEIPTS: run npm test first', line(AFTER)]),
    );
  });

  it('a background mark added after the approval needs a new approval', () => {
    write(repo.dir, SOURCE, BRIEF);
    put(
      built([
        ...TWO,
        quote('B1', AFTER, { out: 'a reminder', background: true }),
      ]),
    );
    expect(run('gate').lines).toContain(
      'CHANGED SINCE APPROVAL shipping: quote B1 added; Sam approved it on ' +
        `${new Date().toISOString().slice(0, 10)}`,
    );
  });

  it('the report counts the quoted sentences, lists the unquoted one and is not proven', () => {
    write(repo.dir, SOURCE, BRIEF);
    const html = page();
    expect(html).toContain(
      '<span>Request quoted</span><b>2 of 3 sentences</b>',
    );
    expect(html).toContain('UNQUOTED shipping: &quot;Check the total');
    expect(html).toContain('<b class="verdict bad">Not proven yet</b>');
  });

  it('the report of a spec still being grilled lists the unquoted text too', () => {
    write(repo.dir, SOURCE, BRIEF);
    put(built(TWO, { status: 'grilling' }));
    const html = page();
    expect(html).toContain('UNQUOTED shipping: &quot;Check the total');
    expect(html).toContain('<b class="verdict bad">Not proven yet</b>');
  });

  it('the report names a picture it could not check next to its verdict, and lists background apart', () => {
    write(repo.dir, 'intent/shipping/mockup.png', 'x');
    write(repo.dir, SOURCE, `# Shipping\n\n${FREE} ${LOCAL}\n`);
    const s = built([
      ...TWO,
      quote('B1', 'Shipping', { out: 'the title', background: true }),
    ]);
    s.intent.sources.push('intent/shipping/mockup.png');
    put(s);
    approve();
    expect(
      run('judge', 'shipping', 'R:free', '--verdict', 'match', '--reason', 'ok')
        .status,
    ).toBe(0);
    const html = page();
    expect(html).toContain(
      '<b class="verdict warn">Proven, except files attest cannot read</b>',
    );
    expect(html).toContain('<code>intent/shipping/mockup.png</code>');
    expect(html).toMatch(
      /<h4>Not part of the request<\/h4><ul><li><em>Shipping<\/em>: the title/,
    );
    expect(html).not.toContain('Left out on purpose');
  });
});

describe('the specs and the documents of this repository', () => {
  const trace = (rel, root) =>
    runCli(['trace', rel, '--root', root], { cwd: REPO }).lines.filter((l) =>
      l.startsWith('UNQUOTED '),
    );

  it('no spec here or in split-bill has unquoted text', () => {
    const found = readdirSync(join(REPO, 'spec/features'))
      .filter((n) => n.endsWith('.json'))
      .flatMap((n) => trace(`spec/features/${n}`, REPO));
    const example = join(REPO, 'examples/split-bill');
    found.push(...trace('spec/features/split-bill.json', example));
    expect(found).toEqual([]);
    const { intent } = JSON.parse(
      readFileSync(join(example, 'spec/features/split-bill.json'), 'utf8'),
    );
    expect(
      intent.quotes.find((q) => q.text.includes('Everyone gets this wrong.')),
    ).toEqual(expect.objectContaining({ background: true }));
  });

  it('the documents say how to move an existing spec and name the new lines', () => {
    const start = readFileSync(join(REPO, 'docs/getting-started.md'), 'utf8');
    const upgrade = start.split('### Upgrade')[1].split('\n## ')[0];
    for (const word of ['UNQUOTED', 'trace', '"background": true', 'approve'])
      expect(upgrade).toContain(word);
    const commands = readFileSync(join(REPO, 'docs/commands.md'), 'utf8');
    for (const word of ['UNQUOTED', 'NOT CHECKED'])
      expect(holds(commands, word)).toBe(true);
  });
});
