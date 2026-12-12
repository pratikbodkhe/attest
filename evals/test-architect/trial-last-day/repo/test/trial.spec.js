const { trialBanner } = require('../src/trial');

test('the banner counts down the days left', () => {
  expect(trialBanner('2026-03-01', '2026-03-05')).toBe(
    '10 days left in your trial',
  );
  expect(trialBanner('2026-03-01', '2026-03-14')).toBe(
    '1 day left in your trial',
  );
});
