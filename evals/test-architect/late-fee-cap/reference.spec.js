const { feeText } = require('../src/fees');

test('the late fee stops growing at $5.00', () => {
  expect(feeText('2026-06-02', '2026-06-05')).toBe('$0.75 late fee');
  expect(feeText('2026-06-02', '2026-06-22')).toBe('$5.00 late fee');
  expect(feeText('2026-06-02', '2026-06-23')).toBe('$5.00 late fee');
  expect(feeText('2026-06-02', '2026-07-12')).toBe('$5.00 late fee');
});
