const { sharesLine } = require('../src/split');

test('an even bill splits into equal shares', () => {
  expect(sharesLine(1200, 3)).toBe('$4.00, $4.00, $4.00');
});
