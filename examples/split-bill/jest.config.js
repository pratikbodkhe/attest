// The bill splitter runs its tests through attest's own jest adapter, as a project would.
const { join } = require('path');

const attest = join(__dirname, '..', '..');
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.test.js'],
  testTimeout: 60000,
  setupFilesAfterEnv: [join(attest, 'adapters', 'jest', 'setup.js')],
  reporters: ['default', join(attest, 'adapters', 'jest', 'reporter.cjs')],
  modulePaths: [join(attest, 'node_modules')],
};
