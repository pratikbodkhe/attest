// The bill splitter's money logic. Every amount is a whole number of cents and every function is
// pure. In node this is a CommonJS module; in the page it sets globalThis.SplitBill.
(function (root) {
  const TEXT = {
    empty: 'Type the bill to see each share',
    tooFewPeople: 'Split between at least 1 person',
    tooManyPeople: 'Split between at most 50 people',
    negativeBill: "The bill can't be negative",
    taxOverBill: "The tax can't be more than the bill",
    billTooBig: "The bill can't be over $1,000,000",
    billNotNumber: 'The bill must be a number, like 12.34',
    taxNotNumber: 'The tax must be a number, like 1.50',
    negativeTax: "The tax can't be negative",
    tipNotValid: 'The tip must be a number from 0 to 100',
    peopleNotWhole: 'Split between a whole number of people',
    fixedNotNumber: (n) => `Person ${n}'s fixed amount must be a number`,
    negativeFixed: (n) => `Person ${n}'s fixed amount can't be negative`,
    everyoneFixed: 'Leave at least 1 person to split the rest',
    fixedOverTotal: "The fixed amounts can't be more than the amount to pay",
  };
  const MAX_BILL = 100000000;
  const MAX_PEOPLE = 50;

  // Digits with an optional point and up to 2 decimals, or commas as thousands separators.
  const PLAIN = /^(\d+)(?:\.(\d{0,2}))?$/;
  const THOUSANDS_POINT = /^(\d{1,3}(?:,\d{3})+)(?:\.(\d{0,2}))?$/;
  const DECIMAL_COMMA = /^(\d+),(\d{0,2})$/;
  const THOUSANDS = /^(\d{1,3}(?:,\d{3})+)$/;
  const LEADING_POINT = /^\.(\d{1,2})$/;

  function parseAmount(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return { ok: false, why: 'empty' };
    let rest = trimmed;
    let sign = 1;
    if (rest.startsWith('-')) {
      sign = -1;
      rest = rest.slice(1);
    }
    if (rest.startsWith('$')) rest = rest.slice(1);
    let whole;
    let fraction = '';
    let m;
    if ((m = PLAIN.exec(rest))) [, whole, fraction = ''] = m;
    else if ((m = LEADING_POINT.exec(rest))) [whole, fraction] = ['0', m[1]];
    else if ((m = THOUSANDS_POINT.exec(rest)))
      [, whole, fraction = ''] = [m[0], m[1].replace(/,/g, ''), m[2]];
    else if (
      (m = DECIMAL_COMMA.exec(rest)) &&
      // "1,234" is a thousands separator, not a decimal comma.
      m[2].length <= 2
    )
      [, whole, fraction] = m;
    else if ((m = THOUSANDS.exec(rest))) whole = m[1].replace(/,/g, '');
    else return { ok: false, why: 'not-a-number' };
    const cents =
      Number(whole) * 100 + Number((fraction ?? '').padEnd(2, '0') || 0);
    if (!Number.isSafeInteger(cents)) return { ok: false, why: 'not-a-number' };
    return { ok: true, cents: sign * cents || 0 };
  }

  function formatMoney(cents) {
    const negative = cents < 0;
    const abs = Math.abs(cents);
    const dollars = String(Math.floor(abs / 100)).replace(
      /\B(?=(\d{3})+(?!\d))/g,
      ',',
    );
    return `${negative ? '-' : ''}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
  }

  const refused = (message) => ({ state: 'refused', message });

  // A tip in hundredths of a percent, or null when it is not a number from 0 to 100 with at most
  // 2 decimals.
  function tipHundredths(percent) {
    if (typeof percent !== 'number' || !Number.isFinite(percent)) return null;
    const hundredths = Math.round(percent * 100);
    if (Math.abs(hundredths - percent * 100) > 1e-6) return null;
    return hundredths >= 0 && hundredths <= 10000 ? hundredths : null;
  }

  function splitBill({ billCents, taxCents, tipPercent, people, fixed = {} }) {
    if (billCents < 0) return refused(TEXT.negativeBill);
    if (billCents > MAX_BILL) return refused(TEXT.billTooBig);
    if (taxCents < 0) return refused(TEXT.negativeTax);
    if (taxCents > billCents) return refused(TEXT.taxOverBill);
    const tip = tipHundredths(tipPercent);
    if (tip === null) return refused(TEXT.tipNotValid);
    if (!Number.isInteger(people)) return refused(TEXT.peopleNotWhole);
    if (people < 1) return refused(TEXT.tooFewPeople);
    if (people > MAX_PEOPLE) return refused(TEXT.tooManyPeople);
    const fixedCents = new Map();
    for (let n = 1; n <= people; n++) {
      const cents = fixed?.[n] ?? fixed?.[String(n)];
      if (cents === undefined || cents === null) continue;
      if (cents < 0) return refused(TEXT.negativeFixed(n));
      fixedCents.set(n, cents);
    }
    if (fixedCents.size >= people) return refused(TEXT.everyoneFixed);
    const beforeTaxCents = billCents - taxCents;
    // Nearest cent, halves up, in whole numbers: tip is in hundredths of a percent.
    const tipCents = Math.floor((beforeTaxCents * tip + 5000) / 10000);
    const totalCents = billCents + tipCents;
    let fixedSum = 0;
    for (const cents of fixedCents.values()) fixedSum += cents;
    if (fixedSum > totalCents) return refused(TEXT.fixedOverTotal);
    const others = people - fixedCents.size;
    const rest = totalCents - fixedSum;
    const each = Math.floor((rest + others - 1) / others);
    const shares = [];
    for (let n = 1; n <= people; n++)
      shares.push(fixedCents.has(n) ? fixedCents.get(n) : each);
    const spareCents = shares.reduce((a, b) => a + b, 0) - totalCents;
    return {
      state: 'shown',
      beforeTaxCents,
      tipCents,
      totalCents,
      shares,
      spareCents,
      note: `The payer keeps ${formatMoney(spareCents)}`,
    };
  }

  function readForm({ bill, tax, tip, people, fixed = {} }) {
    if (!String(bill ?? '').trim())
      return { state: 'empty', message: TEXT.empty };
    const billRead = parseAmount(bill);
    if (!billRead.ok) return refused(TEXT.billNotNumber);
    let taxCents = 0;
    if (String(tax ?? '').trim()) {
      const taxRead = parseAmount(tax);
      if (!taxRead.ok) return refused(TEXT.taxNotNumber);
      taxCents = taxRead.cents;
    }
    const tipRead = parseAmount(tip);
    if (!tipRead.ok) return refused(TEXT.tipNotValid);
    let count = 0;
    if (String(people ?? '').trim()) {
      const peopleRead = parseAmount(people);
      if (!peopleRead.ok || peopleRead.cents % 100 !== 0)
        return refused(TEXT.peopleNotWhole);
      count = peopleRead.cents / 100;
    }
    const fixedCents = {};
    for (const [key, text] of Object.entries(fixed ?? {})) {
      const n = Number(key);
      if (!Number.isInteger(n) || n < 1 || n > count) continue;
      if (!String(text ?? '').trim()) continue;
      const read = parseAmount(text);
      if (!read.ok) return refused(TEXT.fixedNotNumber(n));
      fixedCents[n] = read.cents;
    }
    return splitBill({
      billCents: billRead.cents,
      taxCents,
      tipPercent: tipRead.cents / 100,
      people: count,
      fixed: fixedCents,
    });
  }

  const api = { parseAmount, formatMoney, splitBill, readForm, TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SplitBill = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
