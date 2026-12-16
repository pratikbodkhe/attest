# attest-jest

Connects Jest to [attest](https://github.com/pratikbodkhe/attest), which checks that the tests an AI agent wrote really prove what you asked for.

You need this package only if the project uses the attest plugin for Claude Code and has no copy of attest in `tools/attest/`. If the project has `attest-cli` installed, use the adapter in that package.

```bash
npm install --save-dev attest-jest
```

Add it to your Jest configuration, then run Jest as usual:

```js
setupFilesAfterEnv: ['attest-jest/setup'],
reporters: ['default', 'attest-jest/reporter'],
```

You need Jest 30 or newer. The package has no dependencies and holds no checks: it loads the adapter of the attest on your machine, or of the version the project pins in CI. [Getting started](https://github.com/pratikbodkhe/attest/blob/main/docs/getting-started.md) has the details.
