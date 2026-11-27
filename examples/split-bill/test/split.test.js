// The money logic of the bill splitter, src/split.js, checked before it exists.
// The module API and every text are in test/helpers/contract.js; follow that file exactly.
const fc = require('fast-check');
const { API, MONEY, TEXT } = require('./helpers/contract');
const { ceilDiv, dollars, tipOf } = require('./helpers/oracle');

/** The module, or {} while it does not exist yet, so each test fails on an assertion. */
function loadSplit() {
  try {
    return require('../src/split.js');
  } catch (error) {
    if (
      error.code === 'MODULE_NOT_FOUND' &&
      error.message.includes('../src/split.js')
    )
      return {};
    throw error;
  }
}

/** Asserts src/split.js exports the whole API, and returns it. */
function api() {
  const split = loadSplit();
  expect(API.filter((name) => typeof split[name] !== 'function')).toEqual([]);
  return split;
}

const form = (over) => ({
  bill: '',
  tax: '',
  tip: '15',
  people: '2',
  fixed: {},
  ...over,
});
const refused = (message) => ({ state: 'refused', message });

describe('split money logic', () => {
  describe('R:tip-choice', () => {
    test(
      '15% on a $100.00 bill with $0.00 tax for 1 person is $115.00, an own 18% is $118.00',
      () => {
        const { readForm } = api();
        const pay = (tip) =>
          readForm(form({ bill: '100.00', tax: '0.00', tip, people: '1' }));
        expect(pay('15')).toMatchObject({
          state: 'shown',
          tipCents: 1500,
          totalCents: 11500,
          shares: [11500],
        });
        expect(pay('18')).toMatchObject({
          state: 'shown',
          tipCents: 1800,
          totalCents: 11800,
          shares: [11800],
        });
        expect(pay('10')).toMatchObject({ totalCents: 11000, shares: [11000] });
        expect(pay('20')).toMatchObject({ totalCents: 12000, shares: [12000] });
        expect(pay('12.5')).toMatchObject({
          totalCents: 11250,
          shares: [11250],
        });
        expect(pay('12,5')).toMatchObject({
          totalCents: 11250,
          shares: [11250],
        });
        expect(pay('0')).toMatchObject({ totalCents: 10000, shares: [10000] });
        expect(pay('100')).toMatchObject({
          totalCents: 20000,
          shares: [20000],
        });
        for (const tip of ['-1', '100.01', 'abc', '', '12.345'])
          expect([tip, pay(tip)]).toEqual([tip, refused(TEXT.tipNotValid)]);
      },
    );
  });

  describe('R:tip-before-tax', () => {
    test(
      'a $108.00 bill with $8.00 tax and a 20% tip pays $128.00: the tip is $20.00 on the $100.00 before tax',
      () => {
        const { readForm, splitBill } = api();
        const shown = {
          state: 'shown',
          beforeTaxCents: 10000,
          tipCents: 2000,
          totalCents: 12800,
        };
        expect(
          readForm(
            form({ bill: '108.00', tax: '8.00', tip: '20', people: '1' }),
          ),
        ).toMatchObject(shown);
        expect(
          splitBill({
            billCents: 10800,
            taxCents: 800,
            tipPercent: 20,
            people: 1,
          }),
        ).toMatchObject(shown);
        // The tip rounds to the nearest cent, halves up: 15% of $0.10 is 1.5 cents.
        expect(
          splitBill({ billCents: 10, taxCents: 0, tipPercent: 15, people: 1 }),
        ).toMatchObject({ tipCents: 2, totalCents: 12 });
        expect(
          splitBill({ billCents: 3, taxCents: 0, tipPercent: 10, people: 1 }),
        ).toMatchObject({ tipCents: 0, totalCents: 3 });
        // Tax equal to the whole bill leaves nothing to tip on.
        expect(
          splitBill({
            billCents: 500,
            taxCents: 500,
            tipPercent: 20,
            people: 1,
          }),
        ).toMatchObject({ tipCents: 0, totalCents: 500 });
      },
    );
  });

  describe('R:equal-shares', () => {
    test(
      'a $108.00 bill with $8.00 tax and a 20% tip between 4 people is $32.00 each',
      () => {
        const { readForm, splitBill } = api();
        const shown = {
          state: 'shown',
          totalCents: 12800,
          shares: [3200, 3200, 3200, 3200],
          spareCents: 0,
          note: 'The payer keeps $0.00',
        };
        expect(
          readForm(
            form({ bill: '108.00', tax: '8.00', tip: '20', people: '4' }),
          ),
        ).toEqual(expect.objectContaining(shown));
        expect(
          splitBill({
            billCents: 10800,
            taxCents: 800,
            tipPercent: 20,
            people: 4,
          }),
        ).toEqual(expect.objectContaining(shown));
      },
    );
  });

  describe('R:round-up', () => {
    test(
      'a $100.00 bill with no tax or tip between 3 people is $33.34 each and the payer keeps $0.02',
      () => {
        const { readForm } = api();
        expect(
          readForm(
            form({ bill: '100.00', tax: '0.00', tip: '0', people: '3' }),
          ),
        ).toEqual(
          expect.objectContaining({
            state: 'shown',
            totalCents: 10000,
            shares: [3334, 3334, 3334],
            spareCents: 2,
            note: TEXT.spare('$0.02'),
          }),
        );
      },
    );
  });

  describe('R:fixed-amount', () => {
    test(
      'one of 4 fixed at $8.00 on $108.00 with $8.00 tax and 20% pays $8.00, the other 3 pay $40.00',
      () => {
        const { readForm, splitBill } = api();
        const four = { bill: '108.00', tax: '8.00', tip: '20', people: '4' };
        expect(readForm(form({ ...four, fixed: { 1: '8.00' } }))).toMatchObject(
          {
            state: 'shown',
            totalCents: 12800,
            shares: [800, 4000, 4000, 4000],
            spareCents: 0,
          },
        );
        expect(
          readForm(form({ ...four, fixed: { 3: '8', 2: '' } })),
        ).toMatchObject({ shares: [4000, 4000, 800, 4000] });
        // A fixed amount for someone beyond the people count is ignored.
        expect(readForm(form({ ...four, fixed: { 5: '8' } }))).toMatchObject({
          shares: [3200, 3200, 3200, 3200],
        });
        // The rest is rounded up like any share: $100.00 less $10.01 between 2 others is $44.995, so $45.00 each.
        expect(
          splitBill({
            billCents: 10000,
            taxCents: 0,
            tipPercent: 0,
            people: 3,
            fixed: { 2: 1001 },
          }),
        ).toMatchObject({
          shares: [4500, 1001, 4500],
          spareCents: 1,
          note: TEXT.spare('$0.01'),
        });
        expect(
          splitBill({
            billCents: 10000,
            taxCents: 0,
            tipPercent: 0,
            people: 2,
            fixed: { 1: 10000 },
          }),
        ).toMatchObject({
          shares: [10000, 0],
          spareCents: 0,
        });
        expect(readForm(form({ ...four, fixed: { 2: 'abc' } }))).toEqual(
          refused(TEXT.fixedNotNumber(2)),
        );
        expect(readForm(form({ ...four, fixed: { 2: '-1' } }))).toEqual(
          refused(TEXT.negativeFixed(2)),
        );
        expect(
          readForm(
            form({ ...four, fixed: { 1: '1', 2: '1', 3: '1', 4: '1' } }),
          ),
        ).toEqual(refused(TEXT.everyoneFixed));
        expect(
          readForm(form({ ...four, fixed: { 1: '100', 2: '28.01' } })),
        ).toEqual(refused(TEXT.fixedOverTotal));
        expect(
          readForm(form({ ...four, fixed: { 1: '100', 2: '28.00' } })),
        ).toMatchObject({ shares: [10000, 2800, 0, 0] });
      },
    );
  });

  describe('R:money-format', () => {
    test(
      'every amount reads like $1,234.50 or $0.07: dollar sign, comma thousands, two decimals',
      () => {
        const { formatMoney, readForm } = api();
        expect([
          '$0.07',
          '$0.10',
          '$12.30',
          '$1,234.50',
          '$1,000,000.00',
        ]).toEqual([7, 10, 1230, 123450, 100000000].map(formatMoney));
        const wrong = [];
        for (let cents = 0; cents <= 300000 && wrong.length < 5; cents++)
          if (formatMoney(cents) !== dollars(cents))
            wrong.push([cents, formatMoney(cents)]);
        for (
          let cents = 300001;
          cents <= 100000000 && wrong.length < 5;
          cents += 997
        )
          if (formatMoney(cents) !== dollars(cents))
            wrong.push([cents, formatMoney(cents)]);
        expect(wrong).toEqual([]);
        const note = readForm(
          form({ bill: '1234.50', tax: '0', tip: '0', people: '1' }),
        ).note;
        expect(note).toBe(TEXT.spare('$0.00'));
        expect(MONEY.test(formatMoney(123450))).toBe(true);
      },
    );
  });

  describe('R:refuse-bad-input', () => {
    test(
      '0 or 51 people, a negative bill or tax, and tax over the bill are refused in words with no shares',
      () => {
        const { readForm, splitBill } = api();
        const ok = { bill: '100', tax: '0', tip: '15', people: '2' };
        const cases = [
          [{ people: '0' }, TEXT.tooFewPeople],
          [{ people: '' }, TEXT.tooFewPeople],
          [{ people: '-3' }, TEXT.tooFewPeople],
          [{ people: '51' }, TEXT.tooManyPeople],
          [{ bill: '-5' }, TEXT.negativeBill],
          [{ bill: '-0.01' }, TEXT.negativeBill],
          [{ bill: '5.00', tax: '10.00' }, TEXT.taxOverBill],
          [{ tax: '-1' }, TEXT.negativeTax],
          // The first problem in contract order wins.
          [{ bill: '-5', people: '0' }, TEXT.negativeBill],
          [{ bill: '5', tax: '10', people: '51' }, TEXT.taxOverBill],
        ];
        for (const [change, message] of cases)
          expect([change, readForm(form({ ...ok, ...change }))]).toEqual([
            change,
            refused(message),
          ]);
        expect(
          splitBill({
            billCents: 10000,
            taxCents: 0,
            tipPercent: 15,
            people: 0,
          }),
        ).toEqual(refused(TEXT.tooFewPeople));
        expect(
          splitBill({
            billCents: 10000,
            taxCents: 0,
            tipPercent: 15,
            people: 2.5,
          }),
        ).toEqual(refused(TEXT.peopleNotWhole));
        // The edges are allowed.
        for (const change of [
          { people: '1' },
          { people: '50' },
          { bill: '5', tax: '5' },
          { bill: '0' },
        ])
          expect([change, readForm(form({ ...ok, ...change })).state]).toEqual([
            change,
            'shown',
          ]);
        expect(readForm(form({ ...ok, people: '50' })).shares).toHaveLength(50);
      },
    );
  });

  describe('X:bad-input', () => {
    test(
      '"12,50" is read as $12.50 and a bill over $1,000,000 is refused in words',
      () => {
        const { parseAmount, readForm } = api();
        const reads = {
          '12,50': 1250,
          '12,5': 1250,
          ' 12.50 ': 1250,
          $12: 1200,
          '12.': 1200,
          '12,': 1200,
          0.07: 7,
          '.5': 50,
          '1,234': 123400,
          '1,234.50': 123450,
          '1,000,000': 100000000,
          '1000000.00': 100000000,
          '-5': -500,
          '-$5.25': -525,
        };
        for (const [text, cents] of Object.entries(reads))
          expect([text, parseAmount(text)]).toEqual([
            text,
            { ok: true, cents },
          ]);
        for (const text of ['', '   '])
          expect([text, parseAmount(text)]).toEqual([
            text,
            { ok: false, why: 'empty' },
          ]);
        for (const text of [
          '-',
          '.',
          '$',
          'abc',
          '12abc',
          '1e5',
          'Infinity',
          'NaN',
          '1/2',
          '12.345',
          '1.2.3',
          '--5',
          '1,23,4',
          '$-5',
        ])
          expect([text, parseAmount(text)]).toEqual([
            text,
            { ok: false, why: 'not-a-number' },
          ]);

        const one = (bill) =>
          readForm(form({ bill, tax: '0', tip: '0', people: '1' }));
        expect(one('12,50')).toMatchObject({
          state: 'shown',
          totalCents: 1250,
          shares: [1250],
        });
        expect(one('1,000,000')).toMatchObject({
          state: 'shown',
          totalCents: 100000000,
        });
        expect(one('1000000.01')).toEqual(refused(TEXT.billTooBig));
        expect(one('2,000,000')).toEqual(refused(TEXT.billTooBig));
        expect(
          readForm(
            form({ bill: '12,50', tax: '2,50', tip: '20', people: '1' }),
          ),
        ).toMatchObject({ tipCents: 200, totalCents: 1450 });
      },
    );
  });

  describe('X:unknown-state', () => {
    test(
      'a half-typed or non-number field gives the empty or refused text, never NaN or $Infinity',
      () => {
        const { readForm } = api();
        const ok = { bill: '100', tax: '0', tip: '15', people: '2' };
        expect(readForm(form({ ...ok, bill: '' }))).toEqual({
          state: 'empty',
          message: TEXT.empty,
        });
        expect(readForm(form({ ...ok, bill: '  ' }))).toEqual({
          state: 'empty',
          message: TEXT.empty,
        });
        for (const bill of [
          '-',
          '.',
          '$',
          'abc',
          '12abc',
          '1e5',
          'Infinity',
          'NaN',
          '1/0',
          '12.345',
        ])
          expect([bill, readForm(form({ ...ok, bill }))]).toEqual([
            bill,
            refused(TEXT.billNotNumber),
          ]);
        for (const tax of ['.', 'abc', '1e2'])
          expect([tax, readForm(form({ ...ok, tax }))]).toEqual([
            tax,
            refused(TEXT.taxNotNumber),
          ]);
        for (const people of ['abc', '2.5', '1e1', '-'])
          expect([people, readForm(form({ ...ok, people }))]).toEqual([
            people,
            refused(TEXT.peopleNotWhole),
          ]);
        expect(readForm(form({ ...ok, tip: 'Infinity' }))).toEqual(
          refused(TEXT.tipNotValid),
        );
        expect(readForm(form({ ...ok, tax: '' }))).toMatchObject({
          state: 'shown',
          totalCents: 11500,
        });
      },
    );

    test(
      'any text in any field gives the empty, refused or shown state with whole cents and readable words',
      () => {
        const { readForm } = api();
        const anyText = fc.oneof(
          fc.string({ maxLength: 12 }),
          fc.constantFrom(
            '',
            '-',
            '.',
            ',',
            '$',
            '0',
            '1',
            '12,50',
            '1e3',
            'NaN',
            'Infinity',
            '-0',
            '00.5',
            '1,000,000.01',
          ),
        );
        const bad = /NaN|Infinity|undefined|null|\[object/;
        fc.assert(
          fc.property(
            anyText,
            anyText,
            anyText,
            anyText,
            anyText,
            (bill, tax, tip, people, fixed) => {
              const result = readForm({
                bill,
                tax,
                tip,
                people,
                fixed: { 1: fixed },
              });
              expect(['empty', 'refused', 'shown']).toContain(result.state);
              if (result.state === 'shown') {
                const amounts = [
                  result.beforeTaxCents,
                  result.tipCents,
                  result.totalCents,
                  result.spareCents,
                  ...result.shares,
                ];
                expect(
                  amounts.every(
                    (cents) => Number.isSafeInteger(cents) && cents >= 0,
                  ),
                ).toBe(true);
                expect(result.note).toBe(
                  TEXT.spare(dollars(result.spareCents)),
                );
              } else {
                expect(typeof result.message).toBe('string');
                expect(result.message.length).toBeGreaterThan(0);
                expect(result.message).not.toMatch(bad);
                expect(result).not.toHaveProperty('shares');
              }
            },
          ),
          { numRuns: 3000 },
        );
      },
    );
  });

  describe('X:rounding', () => {
    test(
      'every bill from $0.01 to $1,000.00 between 1 to 50 people: shares cover it, at most 1 cent each over, the note names the difference',
      () => {
        const { splitBill } = api();
        const wrong = [];
        for (let bill = 1; bill <= 100000 && wrong.length < 5; bill++)
          for (let people = 1; people <= 50; people++) {
            const result = splitBill({
              billCents: bill,
              taxCents: 0,
              tipPercent: 0,
              people,
            });
            const each = ceilDiv(bill, people);
            const { shares } = result;
            let sum = 0;
            let same = Array.isArray(shares) && shares.length === people;
            for (let i = 0; same && i < people; i++) {
              same = shares[i] === each;
              sum += shares[i];
            }
            const spare = sum - bill;
            if (
              !same ||
              result.totalCents !== bill ||
              spare < 0 ||
              spare >= people ||
              result.spareCents !== spare ||
              result.note !==
                `The payer keeps $0.${String(spare).padStart(2, '0')}`
            ) {
              wrong.push({ bill, people, result });
              break;
            }
          }
        expect(wrong).toEqual([]);
      },
    );

    test(
      'with any tax, tip and fixed amounts, fixed people pay exactly theirs and the rest still covers the amount to pay',
      () => {
        const { splitBill } = api();
        const split = fc
          .record({
            bill: fc.integer({ min: 0, max: 100000000 }),
            taxShare: fc.double({ min: 0, max: 1, noNaN: true }),
            tipHundredths: fc.integer({ min: 0, max: 10000 }),
            people: fc.integer({ min: 1, max: 50 }),
            fixedShares: fc.array(
              fc.double({ min: 0, max: 1.5, noNaN: true }),
              { maxLength: 49 },
            ),
          })
          .map(({ bill, taxShare, tipHundredths, people, fixedShares }) => {
            const taxCents = Math.floor(bill * taxShare);
            const totalCents = bill + tipOf(bill - taxCents, tipHundredths);
            const fixed = {};
            fixedShares.slice(0, people - 1).forEach((share, i) => {
              fixed[i + 1] = Math.floor(
                (totalCents * share) / Math.max(1, fixedShares.length),
              );
            });
            return {
              billCents: bill,
              taxCents,
              tipPercent: tipHundredths / 100,
              people,
              fixed,
              totalCents,
            };
          });
        fc.assert(
          fc.property(split, ({ totalCents, ...input }) => {
            const result = splitBill(input);
            const fixedSum = Object.values(input.fixed).reduce(
              (a, b) => a + b,
              0,
            );
            if (fixedSum > totalCents)
              return expect(result).toEqual(refused(TEXT.fixedOverTotal));
            const others = input.people - Object.keys(input.fixed).length;
            const each = ceilDiv(totalCents - fixedSum, others);
            const expected = Array.from(
              { length: input.people },
              (_, i) => input.fixed[i + 1] ?? each,
            );
            const sum = expected.reduce((a, b) => a + b, 0);
            expect(result).toEqual({
              state: 'shown',
              beforeTaxCents: input.billCents - input.taxCents,
              tipCents: totalCents - input.billCents,
              totalCents,
              shares: expected,
              spareCents: sum - totalCents,
              note: TEXT.spare(dollars(sum - totalCents)),
            });
            expect(sum - totalCents).toBeLessThan(others);
          }),
          { numRuns: 3000 },
        );
      },
    );
  });
});
