function withTax(amount) {
  return amount + amount / 10;
}

function isFree(amount) {
  return amount === 0;
}

module.exports = { withTax, isFree };
