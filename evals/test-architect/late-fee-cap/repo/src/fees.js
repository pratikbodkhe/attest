const DAY = 24 * 60 * 60 * 1000;
const CENTS_PER_DAY = 25;
const MAX_DAYS_CHARGED = 20;

function daysLate(dueOn, returnedOn) {
  const days = Math.round((Date.parse(returnedOn) - Date.parse(dueOn)) / DAY);
  return Math.max(days, 0);
}

function lateFeeCents(dueOn, returnedOn) {
  return (
    Math.min(daysLate(dueOn, returnedOn), MAX_DAYS_CHARGED) * CENTS_PER_DAY
  );
}

function feeText(dueOn, returnedOn) {
  const cents = lateFeeCents(dueOn, returnedOn);
  if (cents === 0) return 'No late fee';
  return `$${(cents / 100).toFixed(2)} late fee`;
}

module.exports = { daysLate, lateFeeCents, feeText };
