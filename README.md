# attest

[![tests and self gate](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml/badge.svg)](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/attest-cli)](https://www.npmjs.com/package/attest-cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)

**Did your AI agent build what you asked for? attest shows you the proof.**

You describe a feature. Your agent writes the code and the tests, and says it is done. attest ties each sentence of your request to a rule you approve, each rule to a test, and each test to a run on the current code. Before you merge, you read one page that shows what is proven, what is missing and what is not yet checked.

attest is a command-line tool. It works with Claude Code, Codex, Cursor or any other coding agent, or with none, on your machine and in CI.

**[See an example](https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill) · [Quick start](#quick-start) · [How it works](docs/how-it-works.md)**

## From request to proof

You ask your agent:

> Free shipping on orders of $100 or more. Not for international orders. Check the total after discounts.

The agent writes a spec, the code and twelve tests. All twelve pass. attest checks each sentence anyway.

The rules in the spec use [EARS](https://en.wikipedia.org/wiki/Easy_Approach_to_Requirements_Syntax) (Easy Approach to Requirements Syntax), a small set of sentence patterns for requirements: `WHEN the order total after discounts is $100 or more THE shop SHALL charge $0 for shipping`. A person can read them, and each one can be tested. [The patterns](docs/how-it-works.md#write-the-rules-in-ears).

**Before the build**, `trace` matches each sentence of the request with a rule of the spec:

```console
$ attest trace spec/features/shipping.json
Q1 "Free shipping on orders of $100 or more." -> R:free-from-100
Q2 "Not for international orders." -> R:domestic-only
Q3 "Check the total after discounts." -> NOTHING
```

The spec forgot a sentence. You see that before you approve it, and the agent adds the rule.

**After the build**, the gate checks that each rule has a test that ran and passed on the current code:

```console
$ attest gate
UNCOVERED shipping R:after-discounts
```

Twelve green tests, and none of them proves the discount rule.

**Then sabotage** breaks the code on purpose, with breaks the agent planned for each rule, and checks that a test fails. Here the agent planned to change `total >= 100` to `total > 100`:

```console
$ attest sabotage
SURVIVED: an order of exactly 100 pays for shipping
0 of 1 caught
```

The test checks an order of $150, never one of exactly $100. The agent adds that test, and the break is caught.

## What attest catches

When an agent writes the code and the tests, a green test run is weak evidence:

| The agent                                 | What attest does                                                                                                                                  | When                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| skips part of your request.               | `trace` lists each sentence of the request that no rule answers, and names each file it cannot read.                                              | Always                                 |
| builds something that nobody asked for.   | Each rule in the spec must quote your request. You approve the spec before the build.                                                             | Always                                 |
| leaves a rule without a test.             | The gate prints `UNCOVERED` for each case that names no test.                                                                                     | Always                                 |
| says that all tests pass.                 | Each test run writes receipts, a record of each test. The gate checks that each named test ran, passed and checked something on the current code. | Always                                 |
| writes a test that checks nothing.        | The gate fails a test with zero assertions.                                                                                                       | Always                                 |
| writes a test that passes on broken code. | `sabotage` makes each planned break. The test must fail.                                                                                          | At merge, with `requireSabotage`       |
| tests the wrong thing.                    | A judge agent compares each test with your request. Its verdict is advice unless you require it.                                                  | At merge, with `requireJudge`          |
| skips or deletes a test to get a pass.    | The gate fails the case. If the case is gone too, `gate --base` prints `WEAKENED`, and only a person can accept it.                               | Always; `WEAKENED` with `--base` in CI |
| stops before the work is done.            | The stop hook sends the agent back to its open steps, such as failing tests.                                                                      | With the Claude Code plugin            |

[Configuration](docs/configuration.md) shows how to turn on `requireSabotage` and `requireJudge` for some features or for all of them.

## Who does what

| You                        | Your coding agent                         | attest                                                       |
| -------------------------- | ----------------------------------------- | ------------------------------------------------------------ |
| Ask for a feature.         | Writes a spec that quotes your request.   | Checks that each quote has an answer, and each rule a quote. |
| Read and approve the spec. | Writes failing tests, then the code.      | Checks that each test ran on the current code.               |
| Read the report.           | Plans breaks and fixes what attest finds. | Breaks the code and checks that the tests fail.              |
| Decide whether to merge.   |                                           | Fails the merge if a check got weaker.                       |

With an agent, you do not write the spec or the tests. You read a summary of the spec and approve it, and you read a one-page report before you merge.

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

attest is code, and it gives every pass or fail. It does not call a model. [How it works](docs/how-it-works.md) has the details.

The report you read before you merge shows what you asked for, what the spec promised, and what the tests saw:

<p align="center">
  <img src="docs/images/proof-report.png" width="680" alt="The proof report for the example bill splitter. Verdict: Proven. 22 of 22 cases proven. 22 of 22 tests judged to check the promise.">
</p>
<p align="center"><sub>The proof report for <a href="https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill">the example bill splitter</a>.</sub></p>

## How it differs

| If you use         | It helps you                                 | attest adds                                                                    |
| ------------------ | -------------------------------------------- | ------------------------------------------------------------------------------ |
| A spec-driven tool | turn a request into a spec and a plan        | rules that quote the request, your approval, and proof of each case at merge   |
| A TDD guard        | keep the agent in the red-green cycle        | proof that each test ran, passed and asserted on the latest code               |
| Mutation testing   | see how many generated bugs your tests catch | planned breaks for each rule, required at merge                                |
| Code review        | read the diff                                | a one-page proof report, and a `WEAKENED` line for every check that got looser |

Already using a spec-driven tool? Keep it. attest can quote the spec that tool writes and prove the result.

## Quick start

You need Node 22 or newer and git. Your project can use any language, and you do not need an AI agent. These steps use a Python project with pytest 8.0 or newer.

1. Add attest to your repository.

   attest is on npm as attest-cli, and the command it installs is attest. Run this from the repository root; it writes attest.json and .claude/settings.json:

   ```bash
   npx attest-cli init
   ```

   The steps below show a copy committed to `tools/attest/`. With the npm package, run `npm install --save-dev attest-cli`, then use `node_modules/attest-cli/` where a step says `tools/attest/`, and `npx attest` where it says `node tools/attest/cli.mjs`.

   To commit a copy of attest into the repository instead, pinned to a release tag:

   ```bash
   npx github:pratikbodkhe/attest#v0.7.0 sync v0.7.0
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

With Jest, Swift or Gradle, [Adapters](docs/adapters.md) gives the setup. [Getting started](docs/getting-started.md) shows the full example, with a spec and an approval.

## Install the Claude Code plugin

The plugin is one way to connect a coding agent. For Codex, Cursor, Gemini CLI or another agent, read [Other coding agents](docs/getting-started.md#other-coding-agents).

Needs Claude Code 2.1.292 or newer.

```text
/plugin marketplace add pratikbodkhe/attest
/plugin install attest@attest
```

The plugin gives Claude Code the attest agents, the spec-grill skill and the guard. It does nothing in a repository without `attest.json`. Start Claude Code at the repository root: in a subfolder the guard does not run yet. To set up a repository, ask Claude Code to set up attest: it runs `attest init`, which pins the attest release the repository uses, and keeps no attest code in the repository. [A pinned repository](docs/getting-started.md#a-pinned-repository) shows how CI runs it. To move to another release, a person runs `npx -y github:pratikbodkhe/attest pin <tag>`.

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

attest checks the evidence behind each rule. Your review can then focus on the decisions that still need a person.

- attest cannot tell whether you asked for the right thing. If you approve a wrong spec, it proves the wrong spec. That is why the approval is recorded, and why it stops counting when the spec changes.
- Sabotage catches only the breaks that someone planned. A bug that no planned break resembles can still pass.
- The judge is a model, so its verdict is an opinion. Every other check is code.
- attest catches the mistakes of an agent. It is not a sandbox. An agent that can edit the spec, `attest.json`, the receipts or the CI workflow can make the gate pass. [Trust and hardening](docs/trust.md) tells you how to close those gaps.

attest runs on macOS and Linux. Jest, pytest, Swift Testing and Gradle (Kotlin and Java tests) have built-in adapters. Other test runners can write [receipt events](docs/adapters.md#adapter-contract).

## Contributing

attest uses attest for its own development. Read [CONTRIBUTING.md](https://github.com/pratikbodkhe/attest/blob/main/CONTRIBUTING.md) to make a change. Read [SECURITY.md](https://github.com/pratikbodkhe/attest/blob/main/SECURITY.md) to report a way around the gate.

## License

[MIT](LICENSE)
