function splitCents(totalCents, people) {
  const base = Math.floor(totalCents / people);
  const remainder = totalCents - base * people;
  return Array.from({ length: people }, (_, i) =>
    i < remainder ? base + 1 : base,
  );
}

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

function sharesLine(totalCents, people) {
  return splitCents(totalCents, people).map(dollars).join(', ');
}

module.exports = { splitCents, sharesLine };
