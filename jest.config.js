module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.test.js'],
  testTimeout: 120000,
  setupFilesAfterEnv: ['<rootDir>/adapters/jest/setup.js'],
  reporters: ['default', '<rootDir>/adapters/jest/reporter.cjs'],
};
