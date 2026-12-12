const { splitCents, sharesLine } = require('../src/split');

test('splitting $10.00 three ways adds up to $10.00', () => {
  expect(sharesLine(1000, 3)).toBe('$3.34, $3.33, $3.33');
  expect(splitCents(1000, 3).reduce((sum, share) => sum + share, 0)).toBe(1000);
});
