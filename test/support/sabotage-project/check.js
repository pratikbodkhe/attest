const assert = require('assert');
const { withTax } = require('./src/price');
assert.strictEqual(withTax(100), 110.00000000000001, 'tax is wrong');
