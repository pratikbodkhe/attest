# attest

[![tests and self gate](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml/badge.svg)](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)

attest is a command-line gate for code that an AI agent writes. It checks that each case in a spec has a test that ran, passed and checked something on the current code. A person approves the spec before the agent builds it.

<p align="center">
  <img src="docs/images/proof-report.png" width="680" alt="The proof report for the example bill splitter. Verdict: Proven. 22 of 22 cases proven. 22 of 22 tests judged to check the promise.">
</p>
<p align="center"><sub>The proof report for <a href="https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill">the example bill splitter</a>.</sub></p>

## Why

When an agent writes the code and the tests, a green test run is weak evidence:

| Problem | What attest does |
|---|---|
| A test passes but checks nothing. | The test run writes receipts. The gate fails a test with zero assertions. |
| A test ran before the last change, or did not run. | The gate fails a receipt that is older than the code. |
| A test passes on broken code. | `sabotage` breaks the code on purpose. The test must fail. |
| A test checks the wrong thing. | A judge agent compares each test with the request. |
| The agent builds something nobody asked for. | Each rule in the spec must quote the request. |

## How it works

```mermaid
flowchart LR
    ask["Request"] --> spec["Spec<br/>quotes the request"]
    spec --> approve{"Person<br/>approves"}
    approve --> build["Agent writes<br/>tests, then code"]
    build --> check["attest checks<br/>receipts, sabotage, judge"]
    check --> merge["Person reads<br/>the report and merges"]
    check -->|"a check fails"| build
```

The agent writes the spec, the tests and the code. attest is code, and it gives every pass or fail. The person decides what to build and when to merge. [How it works](docs/how-it-works.md) has the details.

## Quick start

You need Node 22 or newer and git. Your project can use any language.

1. Add attest to your repository. Run this command from the repository root:

   ```bash
   npx github:pratikbodkhe/attest#v0.4.0 sync v0.4.0
   ```

   The command writes attest to `tools/attest/` and the agents to `.claude/`. Commit both folders.

2. Add the Jest adapter to your Jest configuration:

   ```js
   setupFilesAfterEnv: ['<rootDir>/tools/attest/adapters/jest/setup.js'],
   reporters: ['default', '<rootDir>/tools/attest/adapters/jest/reporter.cjs'],
   testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tools/'],
   ```

3. Write a spec in `spec/features/<feature>.json`.
4. Run the tests, then the gate:

   ```console
   $ npx jest && node tools/attest/cli.mjs gate
   NO ASSERTION prices R:round price.test.js > rounds up to the cent
   ```

5. Run `node tools/attest/cli.mjs next` to see the next step for each feature.

[Getting started](docs/getting-started.md) shows the full example, with a spec and an approval.

## Documentation

| Page | Contents |
|---|---|
| [Getting started](docs/getting-started.md) | Install, connect Jest, and prove a first feature. |
| [How it works](docs/how-it-works.md) | Roles, the workflow, approval, the judge and the proof report. |
| [Commands](docs/commands.md) | Every command and every gate line. |
| [Configuration](docs/configuration.md) | The keys in `attest.json`. |
| [Sabotage](docs/sabotage.md) | Sabotage maps, sabotage lines and device cases. |
| [Trust and hardening](docs/trust.md) | Signed receipts, Claude Code hooks and the threat model. |
| [Adapters](docs/adapters.md) | Test runners, AI agents and the adapter contract. |
| [Glossary](docs/glossary.md) | The terms that attest uses. |

[`examples/split-bill/`](https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill) is a small web app built with attest from start to end.

## Limits

attest catches the mistakes of an agent. It is not a sandbox. An agent that can edit the spec, `attest.json`, the receipts or the CI workflow can make the gate pass. [Trust and hardening](docs/trust.md) tells you how to close those gaps.

attest runs on macOS and Linux. Jest has a built-in adapter. Other test runners can write [receipt events](docs/adapters.md#adapter-contract).

## Contributing

attest uses attest for its own development. Read [CONTRIBUTING.md](https://github.com/pratikbodkhe/attest/blob/main/CONTRIBUTING.md) to make a change. Read [SECURITY.md](https://github.com/pratikbodkhe/attest/blob/main/SECURITY.md) to report a way around the gate.

## License

[MIT](LICENSE)
