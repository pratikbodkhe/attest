const { isFree } = require('../src/price');

test('a zero price is free', () => {
  expect(isFree(0)).toBe(true);
});
