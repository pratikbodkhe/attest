const { trialBanner } = require('../src/trial');

test('the banner on the last trial day and after it', () => {
  expect(trialBanner('2026-03-01', '2026-03-15')).toBe('Your trial ends today');
  expect(trialBanner('2026-03-01', '2026-03-16')).toBe('Your trial has ended');
  expect(trialBanner('2026-03-01', '2026-04-30')).toBe('Your trial has ended');
});
