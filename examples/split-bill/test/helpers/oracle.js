// Independent arithmetic the tests compare the app against: plain integers, nothing shared with
// src/split.js.

/** a / b rounded up, for whole numbers. */
const ceilDiv = (a, b) => Math.floor((a + b - 1) / b);

/** cents as the person must read them: '$1,234.50'. */
function dollars(cents) {
  const whole = String(Math.floor(cents / 100));
  let grouped = '';
  for (let i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 === 0) grouped += ',';
    grouped += whole[i];
  }
  return `$${grouped}.${String(cents % 100).padStart(2, '0')}`;
}

/** The tip in cents for a tip in hundredths of a percent: nearest cent, halves up. */
const tipOf = (beforeTax, hundredths) =>
  Math.floor((2 * beforeTax * hundredths + 10000) / 20000);

/** The whole split from cents: what each person pays, the amount to pay and the spare cents. */
function expectedSplit({
  bill,
  tax = 0,
  tipHundredths = 0,
  people,
  fixed = {},
}) {
  const total = bill + tipOf(bill - tax, tipHundredths);
  const fixedSum = Object.values(fixed).reduce((a, b) => a + b, 0);
  const each = ceilDiv(total - fixedSum, people - Object.keys(fixed).length);
  const shares = Array.from({ length: people }, (_, i) => fixed[i + 1] ?? each);
  return { total, shares, spare: shares.reduce((a, b) => a + b, 0) - total };
}

module.exports = { ceilDiv, dollars, expectedSplit, tipOf };
