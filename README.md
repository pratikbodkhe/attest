# attest

[![tests and self gate](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml/badge.svg)](https://github.com/pratikbodkhe/attest/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)

**attest proves that AI-written code does what you asked.**

An AI agent writes your code and your tests. attest checks that work with code, not with trust. You approve what the agent builds. Before you merge, attest proves each promise and shows you the proof.

<p align="center">
  <img src="docs/images/proof-report.png" width="680" alt="The proof report for the example bill splitter: verdict Proven, 22 of 22 cases proven, 22 of 22 tests judged to check the promise. Each case shows what the person asked, what they were promised and what the tests saw, with screenshots.">
</p>
<p align="center"><sub>The proof report for <a href="examples/split-bill">the example bill splitter</a>. Each case shows your words, the promise and what the tests saw.</sub></p>

## Contents

- [The problem](#the-problem)
- [Before and after](#before-and-after)
- [Spec-driven development, TDD, and three more checks](#spec-driven-development-tdd-and-three-more-checks)
- [How it works](#how-it-works)
- [Who decides what](#who-decides-what)
- [Quick start](#quick-start)
- [What the gate tells you](#what-the-gate-tells-you)
- [Example: a bill splitter](#example-a-bill-splitter)
- [Works with](#works-with)
- [How much to trust it](#how-much-to-trust-it)
- [Words used in attest](#words-used-in-attest)
- [Reference](docs/reference.md)

## The problem

AI agents now write most of the code and most of the tests. The same model writes the bug and the test that must catch it. A model cannot see its own mistakes.

A green test run does not tell you much:

- A test can pass but check nothing.
- A test can be skipped, or it can run before the last change.
- A test can pass on broken code.
- A test can check the wrong thing.
- The agent can build something you did not ask for.

attest closes each of these gaps with a check that code runs.

## Before and after

```mermaid
flowchart TB
    subgraph before["Without attest"]
        direction LR
        b1["You ask<br/>in a chat"] --> b2["Agent writes<br/>code and tests"] --> b3["All tests<br/>green"] --> b4["You merge<br/>and hope"]
    end
    subgraph after["With attest"]
        direction LR
        a1["You ask"] --> a2["Agent writes a spec<br/>that quotes you"] --> a3["You approve<br/>the spec"] --> a4["Tests first,<br/>then code"] --> a5["attest checks<br/>receipts, sabotage,<br/>judge"] --> a6["You read the<br/>proof and merge"]
    end
    before ~~~ after
```

| | Without attest | With attest |
|---|---|---|
| **What to build** | The request stays in a chat. The agent guesses. | attest saves your words. Each rule in the spec quotes them. |
| **Extra work** | The agent adds things nobody asked for. | `UNSOURCED`: each rule must quote your words. |
| **Your sign-off** | You see the result only after the build. | You approve the spec before the build. A change needs a new approval. |
| **Missed cases** | The agent forgets edge cases. | attest lists every case. A case without a test fails. |
| **Fake green** | A test is skipped, is empty, or ran before the last change. | The test run writes receipts. attest refuses a test that did not run, did not check anything or ran on old code. |
| **Weak tests** | A test passes on broken code. | `sabotage` breaks the code on purpose. The test must fail. |
| **Wrong tests** | A test checks something you did not ask for. | A judge agent compares each test with your words. |
| **"Done"** | The agent says it is done. | The gate says it is done. Code decides pass and fail. |

## Spec-driven development, TDD, and three more checks

Yes, attest combines spec-driven development (SDD) and test-driven development (TDD). SDD answers *what must we build?* TDD answers *is each piece correct?* With AI agents, these two are not enough. The agent writes the spec, the tests and the code, so attest adds three checks that the agent cannot talk its way past.

```mermaid
flowchart TB
    sdd["<b>Spec-driven development</b><br/>What must we build?<br/><i>intent → spec → trace → approve</i>"]
    tdd["<b>Test-driven development</b><br/>Is each piece correct?<br/><i>failing tests first, then code</i>"]
    rec["<b>Runtime receipts</b><br/>Did each test really run and check something?<br/><i>receipts → gate</i>"]
    sab["<b>Sabotage</b> (mutation testing)<br/>Would a test notice a bug?<br/><i>break the code → the test must fail</i>"]
    jud["<b>Test judge</b><br/>Does the test check what you were promised?<br/><i>judge agent → verdict per case</i>"]
    sdd --> tdd --> rec --> sab --> jud
```

| Practice | Question it answers | In attest |
|---|---|---|
| Spec-driven development | What must we build? | `intent/`, the spec, `trace`, `approve` |
| Test-driven development | Is each piece correct? | the test-architect agent writes failing tests first |
| Runtime receipts | Did the test run, pass and check something, on the current code? | receipts, `gate` |
| Mutation testing | Would a test notice a bug? | `sabotage` |
| Test judge | Does the test check the promise? | `judge` and the test-judge agent |

## How it works

Three parties work together. **You** decide what to build and approve it. **The agent** writes the spec, the tests and the code. **attest** is code: it checks everything and gives every pass or fail.

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Agent as The agent
    participant attest as attest (code)
    You->>Agent: Ask: a brief, a ticket, a chat
    Agent->>attest: Write the spec. Each rule quotes you.
    attest-->>Agent: trace: every quote answered, no rule without a quote
    Agent->>You: Show the spec (attest approve)
    You->>attest: Approve the spec
    Agent->>Agent: Write failing tests, then the code
    Agent->>attest: Run the tests. They write receipts.
    attest-->>Agent: gate: each case ran, passed and checked something
    attest-->>Agent: sabotage: broken code makes each test fail
    Agent->>attest: Judge each test against your words
    attest->>You: report: one page of proof
    You->>You: Read the proof and merge
```

If any check fails, attest names the problem, and the agent fixes it and runs the check again. If the spec changes after approval, you approve it again.

| Step | Who | Command | What it proves |
|---|---|---|---|
| Save the request | you, or the agent | files in `intent/<feature>/` | your words are kept as they are |
| Write the spec | agent | edit `spec/features/<feature>.json` | each rule quotes your words |
| Trace | attest | `attest trace <spec>` | every quote has an answer; no rule lacks a quote |
| Approve | you | `attest approve <spec> --by "<name>"` | you saw and accepted what will be built |
| Build | agent | tests first, then code | |
| Gate | attest | `attest gate` | each case has a test that ran, passed and checked something, on the current code |
| Sabotage | attest | `attest sabotage` | each test fails when its code breaks |
| Judge | agent | `attest judge` | each test checks what you were promised |
| Report | attest | `attest report <spec>` | one page you can read |
| Merge | you | `attest gate --merge` in CI | nothing is missing, nothing got weaker |

You do not need to remember these steps. `attest next` tells you the one next step for each feature, and who does it.

## Who decides what

Models write things. Code checks them. A person makes the decisions that matter.

| Decision | Person | Model | Code |
|---|:---:|:---:|:---:|
| What to build | ✅ | | |
| Approve the spec | ✅ | | |
| Write the spec, tests and code | | ✅ | |
| List every case a spec must answer | | | ✅ |
| Did a test run, pass and check something? | | | ✅ |
| Is the proof older than the code? | | | ✅ |
| Would the test notice a bug? | | | ✅ |
| Does the test check the promise? | | ✅ advice | |
| Pass or fail | | | ✅ |
| Accept a weaker check | ✅ | | |
| Merge | ✅ | | |

## Quick start

You need Node 22 or newer and git. Your project can be in any language.

**1. Add attest to your repo.** Run this from the root of the repo:

```bash
npx github:pratikbodkhe/attest#v0.4.0 sync v0.4.0
```

This writes a copy of attest to `tools/attest/`, and the agents and skills to `.claude/`. Commit both.

**2. Connect your tests.** attest has a built-in adapter for Jest. Add it to your Jest config:

```js
setupFilesAfterEnv: ['<rootDir>/tools/attest/adapters/jest/setup.js'],
reporters: ['default', '<rootDir>/tools/attest/adapters/jest/reporter.cjs'],
testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tools/'],
```

For other test runners, see [Works with](#works-with).

**3. Save the request and write a spec.** Put the request in `intent/prices/brief.md`:

```text
Add 10% tax to every price.
Round to the cent.
```

Then write `spec/features/prices.json`. Each rule quotes the request. Each case says what the person sees and names its test:

```json
{
  "feature": "prices",
  "tier": "T1",
  "status": "building",
  "intent": {
    "sources": ["intent/prices/brief.md"],
    "quotes": [
      { "id": "Q1", "source": "intent/prices/brief.md", "text": "Add 10% tax to every price." },
      { "id": "Q2", "source": "intent/prices/brief.md", "text": "Round to the cent." }
    ]
  },
  "rules": [
    { "id": "tax", "from": ["Q1"], "ears": "THE app SHALL add 10 percent tax to every price" },
    { "id": "round", "from": ["Q2"], "ears": "THE app SHALL round every price to the cent" }
  ],
  "cases": {
    "R:tax": { "sees": "a $10.00 price shows $11.00", "tests": ["price.test.js > adds 10 percent tax"] },
    "R:round": { "sees": "a $0.05 price shows $0.06", "tests": ["price.test.js > rounds up to the cent"] }
  }
}
```

Rules use [EARS](#words-used-in-attest), a short pattern for requirements: `WHEN <event> THE <system> SHALL <response>`.

**4. See every case the spec must answer.** attest makes the list from the spec. It adds seven *hostile* cases by default: questions that features often get wrong, such as data that has not loaded, two writers at once, or local midnight.

```console
$ node tools/attest/cli.mjs cases spec/features/prices.json
R:tax
R:round
X:unknown-state
X:many-screens
X:day-boundary
X:two-writers
X:not-stored
X:offline-interrupted
X:release-config
```

Answer each hostile case with a test, or write your own list in `spec/hostile-axes.json`. An empty list `[]` turns them off.

**5. Check the spec, and approve it.**

```console
$ node tools/attest/cli.mjs trace spec/features/prices.json
Q1 "Add 10% tax to every price." -> R:tax
Q2 "Round to the cent." -> R:round

$ node tools/attest/cli.mjs approve spec/features/prices.json
prices (T1, building), from intent/prices/brief.md
What will be built:
  tax: THE app SHALL add 10 percent tax to every price
      asked for in Q1: "Add 10% tax to every price."
  round: THE app SHALL round every price to the cent
      asked for in Q2: "Round to the cent."
What the person sees:
  R:tax: a $10.00 price shows $11.00
  R:round: a $0.05 price shows $0.06
To approve, the person runs: attest approve spec/features/prices.json --by "<their name>"

$ node tools/attest/cli.mjs approve spec/features/prices.json --by "Sam"
approved prices by Sam on 2026-11-26; saved spec/approvals/prices.json
```

Only a person approves. The agent shows the summary and asks.

**6. Run the tests, then the gate.** In this example the hostile list is empty, and the `round` test exists but checks nothing:

```console
$ npx jest && node tools/attest/cli.mjs gate
NO ASSERTION prices R:round price.test.js > rounds up to the cent

$ node tools/attest/cli.mjs next
prices: make price.test.js > rounds up to the cent assert what the person sees: a $0.05 price shows $0.06
```

The gate fails until every case is proven. `next` says what to fix.

**7. Optional: register the Claude Code hooks.** They stop the agent from editing protected files, and from stopping while it still has work to do. See [Claude Code hooks](docs/reference.md#claude-code-hooks).

## What the gate tells you

Each problem is one line. The line starts with a code in capitals and names the case.

| Line | What it means | What to do |
|---|---|---|
| `UNCOVERED` | A case names no test. | Write a test and name it in the case. |
| `MISSING TEST` | The named test was not in the last run. | Fix the name, or write the test. |
| `NOT RUN` | The test file or the code changed after the run. | Run all the tests again. |
| `SKIPPED TEST`, `FAILED TEST` | The test did not pass. | Make it pass. |
| `NO ASSERTION` | The test passed but checked nothing. | Assert what the person sees. |
| `NOT APPROVED` | Nobody approved the spec. | Ask the person to run `attest approve`. |
| `CHANGED SINCE APPROVAL` | The spec changed after approval. | Ask the person to approve again. |
| `UNSOURCED`, `UNADDRESSED` | A rule quotes nobody, or a quote has no rule. | Quote the request, or answer the quote. |
| `SURVIVED` | A test still passed on broken code. | Make the test stronger. |
| `NOT JUDGED`, `JUDGED PARTIAL` | The judge has not seen the test, or found a gap. | Run the judge, or close the gap. |
| `WEAKENED` | A check is weaker than on the main branch. | Undo it, or have a person accept it. |

The [reference](docs/reference.md) lists every line.

## Example: a bill splitter

[`examples/split-bill/`](examples/split-bill) is a small web app built through attest from start to end. The person took part only twice: once to answer four questions, and once to approve the spec.

```mermaid
flowchart LR
    brief["Brief and<br/>4 answers"] --> spec["Spec<br/>22 cases"]
    spec --> ok{"Approved<br/>by the person"}
    ok --> t["34 tests<br/>written first"]
    t --> c["Code"]
    c --> g["Gate<br/>22 of 22 proven"]
    g --> j["Judge<br/>22 of 22 match"]
```

- The test-architect agent wrote all 34 tests before any code existed.
- The code passed 33 of 34 tests on its first run. A decimal input such as `.5` needed one fix.
- The judge asked for stronger tests in about six rounds, then rated all 22 cases as a match.
- The run found three bugs in attest itself. All three are fixed.

## Works with

attest has two kinds of parts. The core is a command-line tool that reads files: specs, receipts and reports. The core does not care which language or AI agent you use. The adapters connect a test runner or an agent to the core.

```mermaid
flowchart LR
    subgraph runners["Test runners"]
        jest["Jest"]
        other["pytest, go test, cargo,<br/>Gradle, RSpec, dotnet ..."]
    end
    subgraph agents["AI agents"]
        cc["Claude Code"]
        oa["Cursor, Codex, Copilot,<br/>Gemini CLI ..."]
    end
    jest -->|"built-in adapter"| core
    other -.->|"receipt events today,<br/>JUnit XML planned"| core
    cc -->|"agents, skill, hooks"| core
    oa -.->|"CLI and next --json today,<br/>plugins planned"| core
    core["attest core<br/>specs, receipts, gate,<br/>sabotage, judge, report"]
```

| Area | Works today | Planned |
|---|---|---|
| **Test runners** | Jest, with the built-in adapter. Any runner that writes [receipt events](docs/reference.md#adapter-contract). | Read the JUnit XML report that most runners write: pytest, go test, cargo, Gradle, Maven, RSpec, PHPUnit, dotnet test. |
| **Languages** | Any language for specs, the gate and `sabotage` with a `cmd`. | The same reach for receipts, through JUnit XML. |
| **AI agents** | Claude Code: the test-judge and test-architect agents, the spec-grill skill, the guard and stop hooks. Any agent can run the CLI and follow `attest next --json`. | An `AGENTS.md` section and [Agent Skills](https://agentskills.io) that other agents read, and plugins for other agents. |
| **CI** | Any CI that runs a command and reads its exit code. `.github/workflows/test.yml` is a full example. | |
| **Systems** | macOS and Linux. | Windows. |

Some runners do not count assertions, for example `go test`. For those runners, attest will accept a caught sabotage case as the proof that a test checks something. [`docs/universal-plan.md`](docs/universal-plan.md) has the full plan.

## How much to trust it

attest catches an agent's mistakes: a forgotten case, a skipped test, an empty test, proof older than the code, a weak test. It is not a sandbox. An agent that can edit the spec, `attest.json`, the receipts or the CI workflow can still make a gate pass.

For agents that work without a person watching, turn on all of these:

1. Run `npm test`, `sabotage`, `gate --merge` and `gate --merge --base <target branch>` in CI.
2. Sign receipts with a key that only CI has (`signedReceipts`).
3. Require sabotage and the judge (`requireSabotage`, `requireJudge`).
4. Register the Claude Code hooks, and put `spec/`, `sabotage/`, `attest.json`, `tools/attest/`, `.claude/` and `.github/` under CODEOWNERS.
5. Let only a person add the label that accepts a weaker check.

The [threat model](docs/reference.md#threat-model) lists each known way around attest, and what closes it.

## Words used in attest

| Word | Meaning |
|---|---|
| **Intent** | What the person asked for, saved as files in `intent/<feature>/`. |
| **Spec** | A JSON file that lists what a feature must do: rules, facts, dependencies and writes. |
| **EARS** | Easy Approach to Requirements Syntax: `WHEN <event> THE <system> SHALL <response>`. |
| **Case** | One thing a spec must prove, with an id such as `R:tax`. attest makes the list of cases from the spec. |
| **Sees** | What the person sees when a case works, in plain words. Tests and the judge check against it. |
| **Hostile case** | A case from a list of questions that features often get wrong, such as data that has not loaded. Ids start with `X:`. |
| **Receipt** | A record that the test run writes for each test: did it pass, how many checks, on which code. |
| **Gate** | The check that turns specs and receipts into pass or fail. |
| **Sabotage** | A planned break in the code. The named test must fail on it. |
| **Judge** | An AI agent that reads each test and the person's words, and says if the test checks the promise. |
| **Weakening** | A change that makes a check easier to pass. `gate --base` finds it. |
| **Vendored copy** | The copy of attest in `tools/attest/`, checked by `doctor` against its tag. |

## Learn more

- [Reference](docs/reference.md): every command, `attest.json` key, sabotage map field, hook and verdict line.
- [Example app](examples/split-bill): a bill splitter built through attest.
- [Plan for any language](docs/universal-plan.md): how attest will read reports from any test runner.

## Contributing

attest is built with attest. See [CONTRIBUTING.md](CONTRIBUTING.md) to set up and make a change. See [SECURITY.md](SECURITY.md) to report a way around the gate privately. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). `sync` copies the license into `tools/attest/` with the rest of attest.
