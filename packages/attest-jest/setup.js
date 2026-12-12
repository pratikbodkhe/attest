const { join } = require('path');
const home = require('./home.js')();

if (home) {
  if (!process.env.ATTEST_ROOT && !process.env.RECEIPTS_ROOT)
    throw new Error('attest: the attest reporter is not loaded');
  require(join(home, 'adapters', 'jest', 'setup.js'));
}
