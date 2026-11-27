function withTax(amount) {
  return amount * 1.1;
}

function isFree(amount) {
  return amount === 0;
}

module.exports = { withTax, isFree };
