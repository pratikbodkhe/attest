# attest

[![tests and self gate](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml/badge.svg)](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/attest-cli)](https://www.npmjs.com/package/attest-cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)

**Your AI agent says "done, all tests pass." attest checks.**

attest is a ready-made harness for AI coding agents that combines spec-driven and test-driven development. You approve a spec that quotes what you actually asked for, the agent writes tests before code, and attest checks the result instead of taking the agent's word for it. A test that was deleted, skipped, ran against stale code or asserts nothing fails the gate. So does one that keeps passing after attest breaks the code on purpose.

Already using another spec-driven tool? Keep it. attest can quote the spec that tool writes, prove the result, and give you a one-page report per feature to read before you merge. It is a command-line tool, so it works with any coding agent, or with none. Claude Code can also use it as a plugin.

<p align="center">
  <img src="docs/images/proof-report.png" width="680" alt="The proof report for the example bill splitter. Verdict: Proven. 22 of 22 cases proven. 22 of 22 tests judged to check the promise.">
</p>
<p align="center"><sub>The proof report for <a href="https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill">the example bill splitter</a>.</sub></p>

## What attest catches

When an agent writes the code and the tests, a green test run is weak evidence:

| The agent                                 | What attest does                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| says that all tests pass.                 | The test run writes receipts. The gate checks that each named test ran, passed and asserted on the current code.               |
| deletes or skips a failing test.          | The gate fails the case. If the agent also deletes the case, `gate --base` prints `WEAKENED`, and only a person can accept it. |
| writes a test that checks nothing.        | The gate fails a test with zero assertions.                                                                                    |
| writes a test that passes on broken code. | `sabotage` breaks the code on purpose. The test must fail.                                                                     |
| tests the wrong thing.                    | A judge agent compares each test with your request.                                                                            |
| builds something that nobody asked for.   | Each rule in the spec must quote your request. You approve the spec before the build.                                          |
| stops before the work is done.            | The Claude Code stop hook sends the agent back to its open steps, such as failing tests.                                       |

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

## What a person still does

> An agent wrote the spec, the tests and the code. Who checks the agent?

You do, at the two points that need judgment: you approve the spec before the build, and you read the report before you merge. What you can stop doing is checking the implementation again by hand. attest checks that each case in the spec has a test that ran on the current code, and sabotage checks that the test fails when the code is broken.

attest cannot tell whether you asked for the right thing. If you approve a wrong spec, it proves the wrong spec. That is why the approval is recorded, and why it stops counting when the spec changes.

## How it differs

| If you use         | It helps you                                 | attest adds                                                                    |
| ------------------ | -------------------------------------------- | ------------------------------------------------------------------------------ |
| A spec-driven tool | turn a request into a spec and a plan        | rules that quote the request, your approval, and proof of each case at merge   |
| A TDD guard        | keep the agent in the red-green cycle        | proof that each test ran, passed and asserted on the latest code               |
| Mutation testing   | see how many generated bugs your tests catch | planned breaks for each rule, required at merge                                |
| Code review        | read the diff                                | a one-page proof report, and a `WEAKENED` line for every check that got looser |

## Quick start

You need Node 22 or newer and git. Your project can use any language, and you do not need an AI agent. These steps use a Python project with pytest 8.0 or newer. For another test runner, see [With Jest or Swift](#with-jest-or-swift).

1. Add attest to your repository.

   attest is on npm as attest-cli, and the command it installs is attest. Run this from the repository root; it writes attest.json and .claude/settings.json:

   ```bash
   npx attest-cli init
   ```

   The steps below show a copy committed to `tools/attest/`. With the npm package, run `npm install --save-dev attest-cli`, then use `node_modules/attest-cli/` where a step says `tools/attest/`, and `npx attest` where it says `node tools/attest/cli.mjs`.

   To commit a copy of attest into the repository instead, pinned to a release tag:

   ```bash
   npx github:pratikbodkhe/attest#v0.6.0 sync v0.6.0
   ```

   The command writes attest to `tools/attest/` and the agents to `.claude/`. Commit both folders.

2. Write a spec in `spec/features/<feature>.json`. Each case in it names the test that proves it.
3. Run the tests through attest, then run the gate:

   ```console
   $ node tools/attest/cli.mjs run -- pytest
   test_prices.py .                                                         [100%]
   ============================== 1 passed in 0.07s ===============================

   $ node tools/attest/cli.mjs gate
   UNVERIFIED prices R:round test_prices.py > test_rounds_to_the_cent: passed, but nothing shows it fails when the code is broken. Add a sabotage case.
   ```

   pytest is happy, but the test calls `total(0.333, 3)` and checks nothing. Change it to `assert total(0.333, 3) == 1.0`, run both commands again, and that line is gone. The gate also lists each case that has no test yet, and a spec that no person has approved.

4. Run `node tools/attest/cli.mjs next` to see the next step for each feature.

[Getting started](docs/getting-started.md) shows the full example, with a spec and an approval.

### With npm

After step 1, you can run every command without installing anything:

```console
$ npx attest-cli run -- pytest
$ npx attest-cli gate
$ npx attest-cli next
```

To keep one version in the project, run `npm install --save-dev attest-cli` and use `npx attest`. To update it, run `npm install --save-dev attest-cli@latest`, then read the [release notes](https://github.com/pratikbodkhe/attest/releases).

There are two packages:

| Package                                                    | You need it                                                                        |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`attest-cli`](https://www.npmjs.com/package/attest-cli)   | for the `attest` command. It includes the adapters for Jest, pytest and Swift.     |
| [`attest-jest`](https://www.npmjs.com/package/attest-jest) | only with Jest and the Claude Code plugin. It loads the adapter the plugin brings. |

### With Jest or Swift

With Swift, run `node tools/attest/cli.mjs run -- swift test` in step 3.

With Jest 30 or newer, add the adapter to your Jest configuration, then run `npx jest` as usual. On Node 23, npm installs Jest 29 unless you ask for `jest@30`.

```js
setupFilesAfterEnv: ['<rootDir>/tools/attest/adapters/jest/setup.js'],
reporters: ['default', '<rootDir>/tools/attest/adapters/jest/reporter.cjs'],
testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tools/'],
```

Any other test runner can write [receipt events](docs/adapters.md#adapter-contract), one line of JSON for each test.

## Install the Claude Code plugin

The plugin is one way to connect a coding agent. For Codex, Cursor, Gemini CLI or another agent, read [Other coding agents](docs/getting-started.md#other-coding-agents).

Needs Claude Code 2.1.292 or newer.

```text
/plugin marketplace add pratikbodkhe/attest
/plugin install attest@attest
```

The plugin gives Claude Code the attest agents, the spec-grill skill and the guard. It does nothing in a repository without `attest.json`. Start Claude Code at the repository root: in a subfolder the guard does not run yet. To set up a repository, ask Claude Code to set up attest: it runs `attest init`, which pins the attest release the repository uses. The repository keeps its specs and tests, and no attest code: Jest loads attest through the `attest-jest` dev dependency, and CI fetches the pinned commit with the [CI step](docs/getting-started.md#a-pinned-repository). To move to another release, a person runs `npx -y github:pratikbodkhe/attest pin <tag>`. Without the plugin, use the quick start above.

## Documentation

| Page                                       | Contents                                                       |
| ------------------------------------------ | -------------------------------------------------------------- |
| [Getting started](docs/getting-started.md) | Install, connect Jest, and prove a first feature.              |
| [How it works](docs/how-it-works.md)       | Roles, the workflow, approval, the judge and the proof report. |
| [Commands](docs/commands.md)               | Every command and every gate line.                             |
| [Configuration](docs/configuration.md)     | The keys in `attest.json`.                                     |
| [Sabotage](docs/sabotage.md)               | Sabotage maps, sabotage lines and device cases.                |
| [Trust and hardening](docs/trust.md)       | Signed receipts, Claude Code hooks and the threat model.       |
| [Adapters](docs/adapters.md)               | Test runners, AI agents and the adapter contract.              |
| [Glossary](docs/glossary.md)               | The terms that attest uses.                                    |

[`examples/split-bill/`](https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill) is a small web app built with attest from start to end.
Run its commands from `examples/split-bill` with `--root .`, for example `node ../../cli.mjs trace spec/features/split-bill.json --root .`.

## Limits

attest catches the mistakes of an agent. It is not a sandbox. An agent that can edit the spec, `attest.json`, the receipts or the CI workflow can make the gate pass. [Trust and hardening](docs/trust.md) tells you how to close those gaps.

attest runs on macOS and Linux. Jest, pytest, Swift Testing and Gradle (Kotlin and Java tests) have built-in adapters. Other test runners can write [receipt events](docs/adapters.md#adapter-contract).

## Contributing

attest uses attest for its own development. Read [CONTRIBUTING.md](https://github.com/pratikbodkhe/attest/blob/main/CONTRIBUTING.md) to make a change. Read [SECURITY.md](https://github.com/pratikbodkhe/attest/blob/main/SECURITY.md) to report a way around the gate.

## License

[MIT](LICENSE)
