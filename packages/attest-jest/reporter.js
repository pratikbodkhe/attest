const { join } = require('path');
const home = require('./home.js')();

module.exports = home
  ? require(join(home, 'adapters', 'jest', 'reporter.cjs'))
  : class {
      constructor() {
        process.stderr.write(
          'attest-jest: attest is not installed on this machine, so this run writes no receipts. CI still checks.\n',
        );
      }
    };
