const TRIAL_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

function daysLeft(startedOn, today) {
  const elapsed = Math.round((Date.parse(today) - Date.parse(startedOn)) / DAY);
  return TRIAL_DAYS - elapsed;
}

function trialBanner(startedOn, today) {
  const left = daysLeft(startedOn, today);
  if (left < 0) return 'Your trial has ended';
  if (left === 0) return 'Your trial ends today';
  if (left === 1) return '1 day left in your trial';
  return `${left} days left in your trial`;
}

module.exports = { daysLeft, trialBanner };
