// The bill splitter's page, index.html, in a real browser at 360 pixels wide, checked before it
// exists. Labels, data-testid values and every text are in test/helpers/contract.js; follow that
// file exactly. Each test opens a fresh page with empty storage.
const { APP, closeBrowser, openApp, saw, shot } = require('./helpers/page');
const { LABEL, MONEY, TESTID, TEXT } = require('./helpers/contract');
const { dollars, expectedSplit } = require('./helpers/oracle');

afterAll(closeBrowser);

// ── Driving the page ──────────────────────────────────────────────────────────────────────────

/** A fresh page at 360 x 800 that fails fast and remembers any script error. */
async function open(options) {
  const page = await openApp(options);
  watch(page);
  return page;
}

function watch(page) {
  page.setDefaultTimeout(5000);
  page.crashes = [];
  page.on('pageerror', (error) => page.crashes.push(error.message));
  return page;
}

/** Asserts exactly one control matches, naming it if not, and returns it. */
async function one(locator, what) {
  expect({ [what]: await locator.count() }).toEqual({ [what]: 1 });
  return locator;
}
const field = (page, label) =>
  one(page.getByLabel(label, { exact: true }), `field "${label}"`);
const radio = (page, percent) =>
  one(
    page.getByRole('radio', { name: LABEL.tip(percent), exact: true }),
    `radio "${LABEL.tip(percent)}"`,
  );
const button = (page, name) =>
  one(page.getByRole('button', { name, exact: true }), `button "${name}"`);

/** Lets the page finish what an input started: the contract says within the same frame. */
const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

/** Fills the form like the person would. tip is '10', '15', '20' or { own: '18' }. */
async function fill(
  page,
  { bill, tax = '', tip = '15', people, names = {}, fixed = {} },
) {
  await (await field(page, LABEL.bill)).fill(bill);
  await (await field(page, LABEL.tax)).fill(tax);
  if (typeof tip === 'object')
    await (await field(page, LABEL.ownTip)).fill(tip.own);
  else {
    await (await field(page, LABEL.ownTip)).fill('');
    await (await radio(page, tip)).check();
  }
  await (await field(page, LABEL.people)).fill(people);
  for (const [n, name] of Object.entries(names))
    await (await field(page, LABEL.name(n))).fill(name);
  for (const [n, cents] of Object.entries(fixed))
    await (await field(page, LABEL.fixed(n))).fill(cents);
  await settle(page);
}

async function newSplit(page) {
  await (await button(page, LABEL.newSplit)).click();
  await settle(page);
}

// ── Reading what the person sees (visible elements only) ─────────────────────────────────────

const visibleTexts = (locator) =>
  locator.evaluateAll((els) =>
    els.filter((e) => e.checkVisibility()).map((e) => e.innerText.trim()),
  );

/** Pairs of [who, amount] for each visible line inside the given rows. */
const lines = (locator, who, amount) =>
  locator.evaluateAll(
    (els, ids) =>
      els
        .filter((e) => e.checkVisibility())
        .map((e) =>
          [ids.who, ids.amount].map((id) =>
            e.querySelector(`[data-testid="${id}"]`)?.innerText.trim(),
          ),
        ),
    { who, amount },
  );

/** The shares area and the summary under it, as the person reads them. */
async function screen(page) {
  const shares = page.getByTestId(TESTID.shares);
  return {
    message: await visibleTexts(shares.getByTestId(TESTID.sharesMessage)),
    shares: await lines(
      shares.getByTestId(TESTID.share),
      TESTID.shareWho,
      TESTID.shareAmount,
    ),
    total: await visibleTexts(page.getByTestId(TESTID.total)),
    note: await visibleTexts(page.getByTestId(TESTID.spareNote)),
  };
}

/** What the shares area shows with no shares: just the message. */
const only = (message) => ({
  message: [message],
  shares: [],
  total: [],
  note: [],
});

/** What the shares area shows for a split. */
const shown = (shares, total, spare) => ({
  message: [],
  shares: shares.map((amount, i) => [
    Array.isArray(amount) ? amount[0] : TEXT.person(i + 1),
    Array.isArray(amount) ? amount[1] : amount,
  ]),
  total: [total],
  note: [TEXT.spare(spare)],
});

/** The saved splits area: its empty text, its rows (newest first) and its storage note. */
async function history(page) {
  const area = page.getByTestId(TESTID.history);
  const rows = await area.getByTestId(TESTID.savedSplit).evaluateAll(
    (els, ids) =>
      els
        .filter((e) => e.checkVisibility())
        .map((row) => {
          const text = (scope, id) =>
            scope.querySelector(`[data-testid="${id}"]`)?.innerText.trim();
          const date = row.querySelector(`[data-testid="${ids.savedDate}"]`);
          return {
            date: date
              ? {
                  tag: date.tagName.toLowerCase(),
                  datetime: date.getAttribute('datetime'),
                  text: date.innerText.trim(),
                }
              : null,
            total: text(row, ids.savedTotal),
            shares: [
              ...row.querySelectorAll(`[data-testid="${ids.savedShare}"]`),
            ].map((s) => [text(s, ids.savedWho), text(s, ids.savedAmount)]),
          };
        }),
    TESTID,
  );
  return {
    empty: await visibleTexts(area.getByTestId(TESTID.historyEmpty)),
    rows,
    note: await visibleTexts(area.getByTestId(TESTID.storageNote)),
  };
}

/** A history row as the test expects it, without its date. */
const row = (total, shares) => ({
  total,
  shares: shares.map((amount, i) => [TEXT.person(i + 1), amount]),
});
const withoutDates = (rows) => rows.map(({ date, ...rest }) => rest);

/** Split k of a run: $100+k between k people, no tax, no tip. */
const runSplit = (k) => ({
  bill: `${100 + k}`,
  tax: '0',
  tip: { own: '0' },
  people: `${k}`,
});
const runRow = (k) => {
  const { total, shares } = expectedSplit({ bill: (100 + k) * 100, people: k });
  return row(dollars(total), shares.map(dollars));
};

// ── Layout at phone width ────────────────────────────────────────────────────────────────────

/**
 * Checks, in the page, every visible field, button, label (radio labels included), share and saved
 * split: inside the screen horizontally, not covered by anything else, not cut off (text wider than
 * its box, or clipped by it or by any box around it), readable text size; and that the page itself
 * cannot scroll sideways. Returns the problems found and the names it checked.
 */
function inspectLayout(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const width = doc.clientWidth;
    const problems = [];
    const checked = [];
    const controls = [
      ...document.querySelectorAll(
        'input:not([type=hidden]), button, select, textarea',
      ),
    ];
    const textIds = [
      'share',
      'share-who',
      'share-amount',
      'total',
      'spare-note',
      'shares-message',
      'saved-split',
      'saved-date',
      'saved-total',
      'saved-who',
      'saved-amount',
      'history-empty',
      'storage-note',
    ];
    const texts = [
      ...document.querySelectorAll(
        textIds.map((id) => `[data-testid="${id}"]`).join(','),
      ),
    ];
    const labels = [...document.querySelectorAll('label')];
    /** The boxes of the words an element shows itself (not the text inside its fields). */
    const textRects = (el) => {
      const rects = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        if (node.parentElement.closest('input, select, textarea, option'))
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(
          ...[...range.getClientRects()].filter(
            (c) => c.width > 0 && c.height > 0,
          ),
        );
      }
      return rects;
    };
    const clips = (style) =>
      /hidden|clip|auto|scroll/.test(style.overflowX + style.overflowY);
    const outside = (c, u) =>
      c.left < u.left - 0.5 ||
      c.right > u.right + 0.5 ||
      c.top < u.top - 0.5 ||
      c.bottom > u.bottom + 0.5;
    const leafIds = new Set([
      'share-who',
      'share-amount',
      'total',
      'spare-note',
      'shares-message',
      'saved-date',
      'saved-total',
      'saved-who',
      'saved-amount',
      'history-empty',
      'storage-note',
    ]);
    const nameOf = (el) =>
      (el.tagName === 'LABEL' ? `label "${el.innerText.trim()}"` : '') ||
      el.getAttribute('aria-label') ||
      (el.labels && el.labels[0] && el.labels[0].innerText.trim()) ||
      (el.dataset.testid
        ? `${el.dataset.testid} "${el.innerText.trim().slice(0, 30)}"`
        : '') ||
      el.innerText.trim().slice(0, 30) ||
      el.tagName.toLowerCase();
    const boxes = [];
    for (const el of [...controls, ...texts, ...labels]) {
      if (!el.checkVisibility()) continue;
      const name = nameOf(el);
      const isControl = controls.includes(el);
      const isLabel = el.tagName === 'LABEL';
      checked.push(name);
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      const words = isLabel || el.tagName === 'BUTTON' ? textRects(el) : [];
      if (r.left < -0.5 || r.right > width + 0.5)
        problems.push(
          `${name} sticks out sideways (${Math.round(r.left)} to ${Math.round(r.right)} of ${width})`,
        );
      const box = el.type === 'radio' || el.type === 'checkbox';
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (!box && size < (isControl ? 16 : 14))
        problems.push(`${name} has ${size}px text`);
      if (r.width < 1 || r.height < 1) {
        problems.push(`${name} has no size`);
        continue;
      }
      if ((isLabel || el.tagName === 'BUTTON') && !words.length)
        problems.push(`${name} shows no text`);
      // Labels and buttons are hit-tested where their words are; the rest at their centre.
      const points = words.length
        ? words.map((c) => [c.left + c.width / 2, c.top + c.height / 2])
        : [[r.left + r.width / 2, r.top + r.height / 2]];
      const own = [...(el.labels || []), ...(el.control ? [el.control] : [])];
      for (const [x, y] of points) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !(el.contains(hit) || own.some((o) => o.contains(hit)))) {
          problems.push(
            `${name} is covered by ${hit ? hit.tagName.toLowerCase() + (hit.dataset.testid ? `[${hit.dataset.testid}]` : '') : 'nothing'}`,
          );
          break;
        }
      }
      // A field scrolls its own value, so only fields are let off the text-wider-than-box check.
      const isField = isControl && el.tagName !== 'BUTTON';
      if (!isField && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
        problems.push(
          `${name} is cut off (${el.scrollWidth}px of text in ${el.clientWidth}px)`,
        );
      // Text taller than a box that hides overflow (a one-line clamp, a max-height) is cut off too.
      if (
        !isField &&
        clips(getComputedStyle(el)) &&
        el.clientHeight > 0 &&
        el.scrollHeight > el.clientHeight + 1
      )
        problems.push(
          `${name} is cut off (${el.scrollHeight}px tall text in ${el.clientHeight}px)`,
        );
      if (words.some((c) => c.left < -0.5 || c.right > width + 0.5))
        problems.push(`${name} text sticks out sideways`);
      if (clips(getComputedStyle(el)) && words.some((c) => outside(c, r)))
        problems.push(`${name} text is clipped by its own box`);
      for (let up = el.parentElement; up && up !== doc; up = up.parentElement) {
        if (!clips(getComputedStyle(up))) continue;
        const u = up.getBoundingClientRect();
        if (outside(r, u) || words.some((c) => outside(c, u)))
          problems.push(
            `${name} is cut off by its ${up.tagName.toLowerCase()}`,
          );
      }
      if (isControl || isLabel || leafIds.has(el.dataset.testid))
        boxes.push({
          el,
          name,
          rects: (isLabel ? words : [...el.getClientRects()]).map((c) => ({
            l: c.left + scrollX,
            r: c.right + scrollX,
            t: c.top + scrollY,
            b: c.bottom + scrollY,
          })),
        });
    }
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const overlap = a.rects.some((p) =>
          b.rects.some(
            (q) =>
              Math.min(p.r, q.r) - Math.max(p.l, q.l) > 1 &&
              Math.min(p.b, q.b) - Math.max(p.t, q.t) > 1,
          ),
        );
        if (overlap) problems.push(`${a.name} overlaps ${b.name}`);
      }
    window.scrollTo(200, 0);
    const scrolledSideways = window.scrollX;
    window.scrollTo(0, 0);
    const viewport =
      document
        .querySelector('meta[name="viewport"]')
        ?.getAttribute('content') ?? '';
    return {
      problems,
      checked,
      scrollWidth: doc.scrollWidth,
      width,
      scrolledSideways,
      viewport,
    };
  });
}

// ── The page, case by case ───────────────────────────────────────────────────────────────────

describe('split-bill page at 360px', () => {
  describe('F:shares@page:empty', () => {
    test('before a bill is typed the shares area says "Type the bill to see each share"', async () => {
      const page = await open();
      await shot(page, 'the page as it opens, before a bill is typed');
      const seen = await screen(page);
      saw('shares area before a bill is typed', seen);
      expect(seen).toEqual(only(TEXT.empty));
      const start = {
        bill: await (await field(page, LABEL.bill)).inputValue(),
        tax: await (await field(page, LABEL.tax)).inputValue(),
        ownTip: await (await field(page, LABEL.ownTip)).inputValue(),
        people: await (await field(page, LABEL.people)).inputValue(),
        tip15: await (await radio(page, '15')).isChecked(),
      };
      expect(start).toEqual({
        bill: '',
        tax: '',
        ownTip: '',
        people: '2',
        tip15: true,
      });
      // Typing tax and people without a bill still shows the same text, never a share.
      await (await field(page, LABEL.tax)).fill('8');
      await settle(page);
      expect(await screen(page)).toEqual(only(TEXT.empty));
    });
  });

  describe('R:tip-choice', () => {
    test('picking 15% on a $100.00 bill with $0.00 tax and 1 person shows $115.00, typing 18 shows $118.00', async () => {
      const page = await open();
      await fill(page, {
        bill: '100.00',
        tax: '0.00',
        tip: '15',
        people: '1',
      });
      const fifteen = await screen(page);
      saw('15% picked', fifteen);
      await shot(page, '15% tip on a $100.00 bill, 1 person');
      expect(fifteen).toEqual(shown(['$115.00'], '$115.00', '$0.00'));

      await (await field(page, LABEL.ownTip)).fill('18');
      await settle(page);
      const own = await screen(page);
      saw('own tip 18 typed', own);
      await shot(page, 'own tip of 18% typed');
      expect(own).toEqual(shown(['$118.00'], '$118.00', '$0.00'));
      expect(await page.getByRole('radio', { checked: true }).count()).toBe(0);

      // Picking a button again clears the own tip and uses the button.
      await (await radio(page, '10')).check();
      await settle(page);
      expect(await (await field(page, LABEL.ownTip)).inputValue()).toBe('');
      expect(await screen(page)).toEqual(
        shown(['$110.00'], '$110.00', '$0.00'),
      );
      await (await radio(page, '20')).check();
      await settle(page);
      expect(await screen(page)).toEqual(
        shown(['$120.00'], '$120.00', '$0.00'),
      );
    });
  });

  describe('R:tip-before-tax', () => {
    test('a $108.00 bill that includes $8.00 tax with a 20% tip shows an amount to pay of $128.00', async () => {
      const page = await open();
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '1',
      });
      const seen = await screen(page);
      saw('amount to pay for $108.00 incl. $8.00 tax, 20% tip', seen.total);
      await shot(
        page,
        '$108.00 bill with $8.00 tax and a 20% tip: $128.00 to pay',
      );
      // Not $129.60 (tip on the bill with tax) and not $121.60 (tip added after tax another way).
      expect(seen).toEqual(shown(['$128.00'], '$128.00', '$0.00'));
    });
  });

  describe('R:equal-shares', () => {
    test('a $108.00 bill with $8.00 tax and a 20% tip between 4 people shows $32.00 next to each person', async () => {
      const page = await open();
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
      });
      const seen = await screen(page);
      saw('shares between 4 people', seen);
      await shot(page, '$128.00 split between 4 people: $32.00 each');
      expect(seen).toEqual(
        shown(['$32.00', '$32.00', '$32.00', '$32.00'], '$128.00', '$0.00'),
      );
    });
  });

  describe('F:shares@page:shown', () => {
    test('with a valid bill there is one line per person with their name or number and their share', async () => {
      const page = await open();
      await fill(page, {
        bill: '90',
        tax: '0',
        tip: { own: '0' },
        people: '3',
        names: { 1: 'Ana', 3: 'Sam Lee' },
      });
      const seen = await screen(page);
      saw('one line per person', seen.shares);
      await shot(page, '3 people, two of them named, $30.00 each');
      expect(seen).toEqual(
        shown(
          [
            ['Ana', '$30.00'],
            ['Person 2', '$30.00'],
            ['Sam Lee', '$30.00'],
          ],
          '$90.00',
          '$0.00',
        ),
      );
      // The lines follow the people count.
      await (await field(page, LABEL.people)).fill('2');
      await settle(page);
      expect(await screen(page)).toEqual(
        shown(
          [
            ['Ana', '$45.00'],
            ['Person 2', '$45.00'],
          ],
          '$90.00',
          '$0.00',
        ),
      );
    });
  });

  describe('R:round-up', () => {
    test('a $100.00 bill with no tax or tip between 3 people shows $33.34 each and "The payer keeps $0.02"', async () => {
      const page = await open();
      await fill(page, {
        bill: '100.00',
        tax: '',
        tip: { own: '0' },
        people: '3',
      });
      const seen = await screen(page);
      saw('shares and note for $100.00 between 3', seen);
      await shot(
        page,
        '$100.00 between 3 people: $33.34 each, the payer keeps $0.02',
      );
      expect(seen).toEqual(
        shown(['$33.34', '$33.34', '$33.34'], '$100.00', '$0.02'),
      );
    });
  });

  describe('R:fixed-amount', () => {
    test('a $108.00 bill with $8.00 tax and 20% between 4, one fixed at $8.00, shows $8.00 for them and $40.00 for the other 3', async () => {
      const page = await open();
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
        fixed: { 1: '8.00' },
      });
      const seen = await screen(page);
      saw('shares with person 1 fixed at $8.00', seen);
      await shot(page, 'person 1 fixed at $8.00, the other 3 pay $40.00');
      expect(seen).toEqual(
        shown(['$8.00', '$40.00', '$40.00', '$40.00'], '$128.00', '$0.00'),
      );
      // Clearing the fixed amount puts them back in the equal split.
      await (await field(page, LABEL.fixed(1))).fill('');
      await settle(page);
      expect(await screen(page)).toEqual(
        shown(['$32.00', '$32.00', '$32.00', '$32.00'], '$128.00', '$0.00'),
      );
    });
  });

  describe('R:money-format', () => {
    test('every amount reads like $1,234.50 or $0.07, never 0.1 or $12.3', async () => {
      const page = await open();
      const seen = {};
      await fill(page, {
        bill: '1234.5',
        tax: '0',
        tip: { own: '0' },
        people: '1',
      });
      seen.big = await screen(page);
      await shot(page, 'a $1,234.50 bill: comma thousands and two decimals');
      expect(seen.big).toEqual(shown(['$1,234.50'], '$1,234.50', '$0.00'));
      await newSplit(page);
      await fill(page, {
        bill: '0.07',
        tax: '0',
        tip: { own: '0' },
        people: '1',
      });
      seen.small = await screen(page);
      expect(seen.small).toEqual(shown(['$0.07'], '$0.07', '$0.00'));
      await newSplit(page);
      await fill(page, {
        bill: '12.3',
        tax: '0',
        tip: { own: '0' },
        people: '3',
      });
      seen.odd = await screen(page);
      expect(seen.odd).toEqual(
        shown(['$4.10', '$4.10', '$4.10'], '$12.30', '$0.00'),
      );
      saw('amounts as shown', seen);
      // Every dollar amount anywhere on the page, the saved splits included, reads the same way.
      const body = await page.locator('body').innerText();
      const amounts = body.match(/\$[\d.,]*\d/g) ?? [];
      saw('every amount on the page', amounts);
      await shot(page, 'amounts in the shares and the saved splits');
      // 5 in the shares area and 8 in the 3 saved splits.
      expect(amounts.length).toBeGreaterThanOrEqual(13);
      expect(amounts.filter((a) => !MONEY.test(a))).toEqual([]);
      expect(body).not.toMatch(/(?<![$\d,])\d+\.\d(?!\d)|\$\d+\.\d(?!\d)/);
    });
  });

  describe('R:refuse-bad-input', () => {
    test('0 people, 51 people, a -5 bill and $10.00 tax on a $5.00 bill are each refused in words with no shares', async () => {
      const page = await open();
      const cases = [
        [{ bill: '100', tax: '0', people: '0' }, TEXT.tooFewPeople],
        [{ bill: '100', tax: '0', people: '51' }, TEXT.tooManyPeople],
        [{ bill: '-5', tax: '0', people: '2' }, TEXT.negativeBill],
        [{ bill: '5.00', tax: '10.00', people: '2' }, TEXT.taxOverBill],
        [{ bill: '100', tax: '-1', people: '2' }, TEXT.negativeTax],
      ];
      for (const [values, message] of cases) {
        await fill(page, values);
        const seen = await screen(page);
        saw(`refused: ${JSON.stringify(values)}`, seen);
        await shot(page, `refused: ${message}`);
        expect([values, seen]).toEqual([values, only(message)]);
        expect(await visibleTexts(page.getByRole('alert'))).toEqual([message]);
      }
      expect(page.crashes).toEqual([]);
    });
  });

  describe('F:shares@page:refused', () => {
    test('with an invalid value the shares area gives the reason in words and the shares that were showing go away', async () => {
      const page = await open();
      await fill(page, { bill: '108', tax: '8', tip: '20', people: '4' });
      expect((await screen(page)).shares).toHaveLength(4);
      await (await field(page, LABEL.people)).fill('0');
      await settle(page);
      const seen = await screen(page);
      saw('shares area after people changed to 0', seen);
      await shot(page, 'people changed to 0: the reason, no shares');
      expect(seen).toEqual(only(TEXT.tooFewPeople));
      await (await field(page, LABEL.people)).fill('4');
      await settle(page);
      expect(await screen(page)).toEqual(
        shown(['$32.00', '$32.00', '$32.00', '$32.00'], '$128.00', '$0.00'),
      );
    });
  });

  describe('F:saved-splits@page:none', () => {
    test('with nothing saved the history area says "No saved splits yet"', async () => {
      const page = await open();
      const seen = await history(page);
      saw('history area on a fresh device', seen);
      await shot(page, 'a fresh device: no saved splits');
      expect(seen).toEqual({ empty: [TEXT.noHistory], rows: [], note: [] });
    });
  });

  describe('F:saved-splits@page:some', () => {
    test('a shown split is listed once with its date, amount to pay and shares, and stays after "New split"', async () => {
      const page = await open();
      const before = Date.now();
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
      });
      const after = Date.now();
      const seen = await history(page);
      saw('history after one split', seen);
      await shot(page, 'one split saved with its date, amount and shares');
      expect({ ...seen, rows: withoutDates(seen.rows) }).toEqual({
        empty: [],
        rows: [row('$128.00', ['$32.00', '$32.00', '$32.00', '$32.00'])],
        note: [],
      });
      const { date } = seen.rows[0];
      expect(date).toMatchObject({ tag: 'time' });
      expect(date.text).toMatch(/\d/);
      // The visible text names the day it was saved: its year, day of the month and month, in
      // whatever locale and time zone the page shows it (month as a number or a name).
      const day = await page.evaluate((iso) => {
        const at = new Date(iso);
        const now = new Date();
        const month = at.getMonth() + 1;
        const names = ['long', 'short'].map((style) =>
          new Intl.DateTimeFormat(navigator.language, { month: style }).format(
            at,
          ),
        );
        return {
          sameLocalDay: at.toDateString() === now.toDateString(),
          year: String(at.getFullYear()),
          day: String(at.getDate()),
          months: [String(month), String(month).padStart(2, '0'), ...names],
        };
      }, date.datetime);
      saw('saved date shown, and the day it names', {
        text: date.text,
        ...day,
      });
      const numbers = date.text.match(/\d+/g) ?? [];
      const words = date.text.toLowerCase().match(/\p{L}+\.?/gu) ?? [];
      expect(day.sameLocalDay).toBe(true);
      expect(numbers).toContain(day.year);
      expect(numbers.map((n) => String(Number(n)))).toContain(day.day);
      expect(
        day.months.some((m) =>
          /^\d+$/.test(m)
            ? numbers.includes(m)
            : words.some(
                (w) =>
                  w.replace(/\.$/, '') === m.toLowerCase().replace(/\.$/, ''),
              ),
        ),
      ).toBe(true);
      expect(Date.parse(date.datetime)).toBeGreaterThanOrEqual(before - 1000);
      expect(Date.parse(date.datetime)).toBeLessThanOrEqual(after + 1000);

      await newSplit(page);
      expect(await screen(page)).toEqual(only(TEXT.empty));
      expect(withoutDates((await history(page)).rows)).toEqual([
        row('$128.00', ['$32.00', '$32.00', '$32.00', '$32.00']),
      ]);
    });
  });

  describe('R:history', () => {
    test('after 6 splits the list shows the last 5 newest first, each with every share, and keeps them after reload', async () => {
      const page = await open();
      for (let k = 1; k <= 6; k++) {
        await fill(page, runSplit(k));
        await newSplit(page);
      }
      const expected = [6, 5, 4, 3, 2].map(runRow);
      const seen = await history(page);
      saw('history after 6 splits', withoutDates(seen.rows));
      await shot(page, 'after 6 splits: the last 5, newest first');
      expect(withoutDates(seen.rows)).toEqual(expected);

      await page.reload();
      await settle(page);
      const reloaded = await history(page);
      saw('history after reload', withoutDates(reloaded.rows));
      await shot(page, 'the same 5 splits after reloading the page');
      expect(withoutDates(reloaded.rows)).toEqual(expected);
      expect(reloaded.rows.map((r) => r.date)).toEqual(
        seen.rows.map((r) => r.date),
      );

      // A split after reopening is a new row on top; it does not overwrite the newest saved one.
      await fill(page, runSplit(7));
      expect(withoutDates((await history(page)).rows)).toEqual(
        [7, 6, 5, 4, 3].map(runRow),
      );
    });
  });

  describe('F:saved-splits@page:five', () => {
    test('there are exactly 5 rows at most: a sixth split pushes the oldest out', async () => {
      const page = await open();
      for (let k = 1; k <= 5; k++) {
        await fill(page, runSplit(k));
        await newSplit(page);
      }
      const five = withoutDates((await history(page)).rows);
      expect(five).toEqual([5, 4, 3, 2, 1].map(runRow));
      await fill(page, runSplit(6));
      const seen = withoutDates((await history(page)).rows);
      saw(
        'history totals after the sixth split',
        seen.map((r) => r.total),
      );
      await shot(page, 'the sixth split pushed the oldest out');
      expect(seen).toEqual([6, 5, 4, 3, 2].map(runRow));
    });
  });

  describe('W:save-split:storage-full', () => {
    test('when saving fails because storage is full the shares still show and a note says "Couldn\'t save this split on this device"', async () => {
      const page = await open({ storage: 'full' });
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
      });
      const seen = {
        shares: await screen(page),
        history: await history(page),
      };
      saw('storage full', seen);
      await shot(page, 'storage full: shares still show, with the note');
      expect(seen.shares).toEqual(
        shown(['$32.00', '$32.00', '$32.00', '$32.00'], '$128.00', '$0.00'),
      );
      expect(seen.history).toEqual({
        empty: [TEXT.noHistory],
        rows: [],
        note: [TEXT.storageFull],
      });
      expect(page.crashes).toEqual([]);
    });
  });

  describe('W:save-split:storage-blocked', () => {
    test('when the browser blocks storage the shares still show and a note says history is off', async () => {
      const page = await open({ storage: 'blocked' });
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
      });
      const seen = {
        shares: await screen(page),
        history: await history(page),
      };
      saw('storage blocked', seen);
      await shot(page, 'storage blocked: shares still show, history is off');
      expect(seen.shares).toEqual(
        shown(['$32.00', '$32.00', '$32.00', '$32.00'], '$128.00', '$0.00'),
      );
      expect(seen.history.rows).toEqual([]);
      expect(seen.history.note).toEqual([TEXT.storageBlocked]);
      expect(page.crashes).toEqual([]);
    });
  });

  describe('X:unknown-state', () => {
    test('a half-typed or non-number field shows the empty or refused text, never NaN or $Infinity', async () => {
      const page = await open();
      const base = { bill: '100', tax: '0', tip: '15', people: '2' };
      const cases = [
        [{ bill: '' }, TEXT.empty],
        [{ bill: '   ' }, TEXT.empty],
        ...['-', '.', '$', 'abc', '12abc', '1e5', 'Infinity', 'NaN', '1/0'].map(
          (bill) => [{ bill }, TEXT.billNotNumber],
        ),
        [{ tax: '.' }, TEXT.taxNotNumber],
        [{ tax: 'abc' }, TEXT.taxNotNumber],
        [{ people: '' }, TEXT.tooFewPeople],
        [{ people: 'abc' }, TEXT.peopleNotWhole],
        [{ people: '2.5' }, TEXT.peopleNotWhole],
        [{ tip: { own: 'abc' } }, TEXT.tipNotValid],
        [{ tip: { own: '-' } }, TEXT.tipNotValid],
        // Last, since a fixed amount stays typed for the cases after it.
        ...['-', '.', 'abc', 'Infinity', '1e5'].map((amount) => [
          { fixed: { 1: amount } },
          TEXT.fixedNotNumber(1),
        ]),
      ];
      const seenAll = [];
      for (const [change, message] of cases) {
        await fill(page, { ...base, ...change });
        const seen = await screen(page);
        seenAll.push([change, seen.message]);
        expect([change, seen]).toEqual([change, only(message)]);
        expect(await page.locator('body').innerText()).not.toMatch(
          /NaN|Infinity|undefined/,
        );
      }
      saw('shares area for each half-typed value', seenAll);
      await shot(page, 'a non-number fixed amount: the reason, no NaN');
      expect(page.crashes).toEqual([]);
    });
  });

  describe('X:bad-input', () => {
    test('pasting "12,50" is read as $12.50 and a bill over $1,000,000 shows "The bill can\'t be over $1,000,000" with no shares', async () => {
      const page = await open();
      await fill(page, {
        bill: '',
        tax: '0',
        tip: { own: '0' },
        people: '1',
      });
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.evaluate(() => navigator.clipboard.writeText('12,50'));
      const bill = await field(page, LABEL.bill);
      await bill.focus();
      await page.keyboard.press('ControlOrMeta+V');
      await settle(page);
      expect(await bill.inputValue()).toBe('12,50');
      const pasted = await screen(page);
      saw('after pasting 12,50', pasted);
      await shot(page, 'pasted "12,50": read as $12.50');
      expect(pasted).toEqual(shown(['$12.50'], '$12.50', '$0.00'));

      await bill.fill('1000000.01');
      await settle(page);
      const over = await screen(page);
      saw('a bill of 1000000.01', over);
      await shot(page, 'a bill over $1,000,000: refused in words');
      expect(over).toEqual(only(TEXT.billTooBig));

      await bill.fill('1,000,000');
      await settle(page);
      expect(await screen(page)).toEqual(
        shown(['$1,000,000.00'], '$1,000,000.00', '$0.00'),
      );
    });
  });

  describe('X:not-stored', () => {
    test('a split is still in history after closing the page right after it and opening it again', async () => {
      const page = await open();
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
      });
      const context = page.context();
      await page.close();
      const again = watch(await context.newPage());
      await again.goto(APP);
      await settle(again);
      const seen = await history(again);
      saw('history after closing and reopening', withoutDates(seen.rows));
      await shot(again, 'reopened right after a split: it is in history');
      expect(withoutDates(seen.rows)).toEqual([
        row('$128.00', ['$32.00', '$32.00', '$32.00', '$32.00']),
      ]);
      expect(await screen(again)).toEqual(only(TEXT.empty));
    });
  });

  describe('X:rounding', () => {
    test('the page shows the shares, amount to pay and payer note the arithmetic gives for awkward bills', async () => {
      const page = await open();
      expect(await page.evaluate(() => typeof window.SplitBill?.readForm)).toBe(
        'function',
      );
      const cases = [
        [
          { bill: '0.01', tax: '0', tip: { own: '0' }, people: '3' },
          { bill: 1, people: 3 },
        ],
        [
          { bill: '999.99', tax: '12.34', tip: { own: '17' }, people: '7' },
          { bill: 99999, tax: 1234, tipHundredths: 1700, people: 7 },
        ],
        [
          { bill: '1000000', tax: '0', tip: '20', people: '50' },
          { bill: 100000000, tipHundredths: 2000, people: 50 },
        ],
        [
          {
            bill: '100',
            tax: '0',
            tip: { own: '0' },
            people: '3',
            fixed: { 2: '10.01' },
          },
          { bill: 10000, people: 3, fixed: { 2: 1001 } },
        ],
        [
          { bill: '33.33', tax: '3.33', tip: { own: '12.5' }, people: '9' },
          { bill: 3333, tax: 333, tipHundredths: 1250, people: 9 },
        ],
      ];
      const seenAll = [];
      for (const [values, cents] of cases) {
        await newSplit(page);
        await fill(page, values);
        const { total, shares, spare } = expectedSplit(cents);
        const seen = await screen(page);
        seenAll.push([values, seen.total, seen.note]);
        expect([values, seen]).toEqual([
          values,
          shown(shares.map(dollars), dollars(total), dollars(spare)),
        ]);
      }
      saw('awkward bills: amount to pay and note', seenAll);
      await shot(page, '$33.33 incl. $3.33 tax, 12.5% tip, 9 people');
    });
  });

  describe('R:phone-width', () => {
    test('at 360px every field, button and share is inside the screen and readable, and nothing scrolls sideways', async () => {
      const page = await open({ width: 360 });
      await fill(page, {
        bill: '108.00',
        tax: '8.00',
        tip: '20',
        people: '4',
      });
      const layout = await inspectLayout(page);
      saw('layout at 360px', layout);
      await shot(page, 'the whole page at 360px wide');
      expect(layout.problems).toEqual([]);
      expect({
        sideways: layout.scrollWidth - layout.width,
        scrolledSideways: layout.scrolledSideways,
      }).toEqual({ sideways: 0, scrolledSideways: 0 });
      expect(layout.viewport).toMatch(/width=device-width/);
      expect(layout.viewport).not.toMatch(
        /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?(?!\d)/,
      );
      const names = [
        LABEL.bill,
        LABEL.tax,
        '10%',
        '15%',
        '20%',
        LABEL.ownTip,
        LABEL.people,
        LABEL.newSplit,
      ];
      for (let n = 1; n <= 4; n++) names.push(LABEL.name(n), LABEL.fixed(n));
      expect(names.filter((name) => !layout.checked.includes(name))).toEqual(
        [],
      );
      // Every visible label was checked too, the 10%, 15% and 20% radio labels included.
      const labelNames = names
        .filter((name) => name !== LABEL.newSplit)
        .map((name) => `label "${name}"`);
      expect(
        labelNames.filter((name) => !layout.checked.includes(name)),
      ).toEqual([]);
      expect(
        layout.checked.filter((name) => name.startsWith('share-amount')).length,
      ).toBe(4);
    });
  });

  describe('X:small-screen', () => {
    const LONG_NAME = 'Alexandria Konstantinopoulou-Featherstonehaugh';
    test('at 360px nothing is cut off or overlapping, even with long names, a $1,000,000.00 bill and saved splits', async () => {
      const page = await open({ width: 360 });
      await fill(page, {
        bill: '250.75',
        tax: '20.75',
        tip: '15',
        people: '3',
      });
      await newSplit(page);
      await fill(page, {
        bill: '1,000,000',
        tax: '80,000',
        tip: '20',
        people: '6',
        names: {
          1: LONG_NAME,
          2: 'Bo',
        },
        fixed: { 2: '1,234.56' },
      });
      const layout = await inspectLayout(page);
      saw('layout problems at 360px with long content', layout.problems);
      await shot(
        page,
        'long names, a $1,000,000.00 bill and 2 saved splits at 360px',
      );
      expect(layout.problems).toEqual([]);
      expect({
        sideways: layout.scrollWidth - layout.width,
        scrolledSideways: layout.scrolledSideways,
      }).toEqual({ sideways: 0, scrolledSideways: 0 });
      expect(
        layout.checked.filter((name) => name.startsWith('share-amount')).length,
      ).toBe(6);
      expect(
        layout.checked.filter((name) => name.startsWith('saved-split')).length,
      ).toBe(2);
      const labelNames = [
        LABEL.bill,
        LABEL.tax,
        '10%',
        '15%',
        '20%',
        LABEL.ownTip,
        LABEL.people,
      ];
      for (let n = 1; n <= 6; n++)
        labelNames.push(LABEL.name(n), LABEL.fixed(n));
      expect(
        labelNames
          .map((name) => `label "${name}"`)
          .filter((name) => !layout.checked.includes(name)),
      ).toEqual([]);
      expect(layout.checked).toContain(LABEL.newSplit);
      // Nothing was skipped for not being drawn: every field, and every name and amount in the
      // shares and in both saved splits (6 + 3), was on screen and passed the checks above.
      const fields = [LABEL.bill, LABEL.tax, LABEL.ownTip, LABEL.people];
      for (let n = 1; n <= 6; n++) fields.push(LABEL.name(n), LABEL.fixed(n));
      expect(fields.filter((name) => !layout.checked.includes(name))).toEqual(
        [],
      );
      const count = (id) =>
        layout.checked.filter((name) => name.startsWith(`${id} "`)).length;
      expect({
        'share-who': count('share-who'),
        'saved-who': count('saved-who'),
        'saved-amount': count('saved-amount'),
      }).toEqual({ 'share-who': 6, 'saved-who': 9, 'saved-amount': 9 });
      // The page still lets the person zoom.
      expect(layout.viewport).toMatch(/width=device-width/);
      expect(layout.viewport).not.toMatch(
        /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?(?!\d)/,
      );

      // The words on screen are whole: nothing shortened in code, like "Alexandria Konst...".
      expect(LONG_NAME).toHaveLength(46);
      const big = expectedSplit({
        bill: 100000000,
        tax: 8000000,
        tipHundredths: 2000,
        people: 6,
        fixed: { 2: 123456 },
      });
      const first = expectedSplit({
        bill: 25075,
        tax: 2075,
        tipHundredths: 1500,
        people: 3,
      });
      const who = [
        LONG_NAME,
        'Bo',
        'Person 3',
        'Person 4',
        'Person 5',
        'Person 6',
      ];
      const bigShares = big.shares.map((cents, i) => [who[i], dollars(cents)]);
      const seen = { shares: await screen(page), history: await history(page) };
      saw('full text on screen at 360px', {
        shares: seen.shares,
        saved: withoutDates(seen.history.rows),
      });
      expect(seen.shares).toEqual(
        shown(bigShares, dollars(big.total), dollars(big.spare)),
      );
      expect(withoutDates(seen.history.rows)).toEqual([
        { total: dollars(big.total), shares: bigShares },
        row(dollars(first.total), first.shares.map(dollars)),
      ]);
    });
  });
});
