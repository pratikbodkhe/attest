const { withTax, isFree } = require('./src/price');
test('tax is added to a price', () => {
  expect(withTax(100)).toBe(110.00000000000001);
});
test('a zero price is free', () => {
  expect(isFree(0)).toBe(true);
});
