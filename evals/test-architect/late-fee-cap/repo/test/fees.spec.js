const { feeText } = require('../src/fees');

test('a book returned on time has no fee', () => {
  expect(feeText('2026-06-02', '2026-06-02')).toBe('No late fee');
  expect(feeText('2026-06-02', '2026-05-30')).toBe('No late fee');
});
