# Adapters

attest has two parts:

- **The core** is a command-line tool that reads specs, receipts and reports. It does not depend on a language or an AI agent.
- **The adapters** connect a test runner or an agent to the core.

## Support

| Area | Supported now | Planned |
|---|---|---|
| Test runners | Jest, with the built-in adapter. Any runner that writes [receipt events](#adapter-contract). | A reader for JUnit XML reports from pytest, go test, cargo, Gradle, Maven, RSpec, PHPUnit and dotnet test. |
| Languages | Any language for specs, the gate, and `sabotage` with `cmd`. | Receipts for any language, through JUnit XML. |
| AI agents | Claude Code: the test-judge and test-architect agents, the spec-grill skill, the guard hook and the stop hook. Any agent can run the CLI and follow `attest next --json`. | An `AGENTS.md` section, [Agent Skills](https://agentskills.io) for other agents, and plugins for other agents. |
| CI | Any CI that runs a command and reads its exit code. | |
| Operating systems | macOS and Linux | Windows |

Some runners, such as `go test`, do not count assertions. For those runners, attest will accept a caught sabotage case as proof that a test checks something. [The plan for any language](https://github.com/pratikbodkhe/attest/blob/main/docs/design/universal-plan.md) describes this work.

## Adapter contract

An adapter runs tests. For each finished test, it writes one JSON line to `<root>/.receipts/events/*.jsonl`:

```json
{"file": "test/home.spec.js", "sha1": "<sha1 of that file when the test ran>", "names": ["describe", "title"], "status": "passed", "failing": false, "assertions": 3, "layers": ["screen"]}
```

| Field | Meaning |
|---|---|
| `file` | The test file, as a path from the repository root. |
| `sha1` | The sha1 of the test file when the test ran. |
| `names` | The name of the test, as a list from the outer group to the title. |
| `status` | `passed`, `failed`, `pending`, `skipped`, `todo` or `disabled`. |
| `failing` | `true` for a test that is marked as expected to fail. |
| `assertions` | The number of checks, counted at runtime. Never counted from the source. |
| `layers` | The layers that the listed recorders recorded in the test function. `[]` when tests ran at the same time. |

`attest collect` merges the events into `.receipts/receipts.json`. It drops three kinds of events:

- events whose file changed after the test ran
- events without a `sha1`
- events whose `file` is not a file

It prints one `dropped <n> events: <reason>` line for each reason.

## The Jest adapter

- `adapters/jest/setup.js` is a `setupFilesAfterEnv` entry. It gives tests `globalThis.__recordReceipt(layer)` and `globalThis.__attestEvidence(label, value)`.
- The setup file counts the assertions in the test body. Hooks, module load and late async work do not count.
- If the project has `fast-check`, the setup file records the `invariant` layer when a property ran.
- `adapters/jest/reporter.cjs` merges the events into the receipts at the end of the run. At the start, it sets `ATTEST_ROOT` to the Jest `rootDir`. Each run keeps its events in its own `jest-<pid>-<id>` folder under `<RECEIPTS_ROOT or ATTEST_ROOT>/.receipts/events/`, and the reporter removes that folder when the run ends. It also removes other `jest-*` run folders that nobody has touched for 24 hours. It never touches flat `*.jsonl` files there, which belong to other adapters and `attest collect`. Flat `<pid>.jsonl` files left by an older Jest adapter are never read again; `attest collect` reports them as `dropped <n> events: not a file`, and you can delete them.
- Without the reporter, the setup file throws an error that tells you to add the reporter.
- Project recorders, such as a render helper or a mock, stay in the project. They call `globalThis.__recordReceipt(layer)`.

## Requirements

- Receipts need a git repository, because the tree hash comes from `git ls-files`. Outside a repository, `collect`, the reporter and the gate print `INVALID <root>: not a git repository`.
- The forgery guard checks each file that has an entry in `receipts.json`, in addition to the guard roots.
- attest runs on macOS and Linux, with Node 22 or newer and git. It runs tests as root or as another user.
- attest refuses unknown keys in `attest.json` with `INVALID attest.json: unknown key <path>`.

Adapters for Playwright, Vitest, XCTest and node:test, a JUnit XML reader, and Windows support are not available yet.
