# Commands

In a project that uses attest, run each command as `node tools/attest/cli.mjs <command>`. This page writes `attest <command>`.

```text
node tools/attest/cli.mjs <command> [--root dir]
```

## Rules for all commands

- attest refuses an unknown option (`UNKNOWN OPTION`), an extra argument (`UNEXPECTED ARGUMENT`) and an option without a value (`MISSING VALUE`). It prints the usage, exits 1 and judges nothing. A typo such as `--mrege` cannot run a weaker gate.
- An option can come before or after the command. `--option=value` is the same as `--option value`.
- `--help` (or `-h`) prints the usage. `--version` prints the vendored tag or the package version. Both exit 0.
- An error without a file name prints `FAILED <command>: <reason>`.
- `--root <dir>` runs the command on a different folder. The default is the current folder.

## Command list

| Command | What it does |
|---|---|
| `cases <spec>` | Lists each case id that the spec must answer. |
| `gate` | Judges each spec in `spec/features/`. |
| `gate --merge` | Also fails a spec that is `building`, a `grilling` spec that `drafts` does not list, a red test, or a repository with no specs. |
| `gate --base <ref> [--accept-new]` | Also prints a `WEAKENED` line for each check that is weaker than at `<ref>`. Read [Weakenings](#weakenings). |
| `gate --json` | Prints one JSON object. The exit code does not change. |
| `trace <spec>` | Maps each quote to the parts of the spec that answer it. |
| `approve <spec> [--by name]` | Shows the spec as the person reads it. With `--by`, records the approval. |
| `next [--json]` | Gives the next step for each feature, and who must do it. |
| `judge [--feature f] [--json]` | Lists the cases that wait for the judge, with the data that the judge needs. |
| `judge <feature> <case> --verdict <v> --reason <text>` | Records one verdict. |
| `report <spec> [--out file] [--json]` | Writes the proof report for one feature. The default file is `.receipts/report/<feature>.html`. |
| `findings <file>` | Checks a grill findings file against the hostile axes. |
| `collect` | Merges the `.receipts/events/*.jsonl` files from an adapter into `.receipts/receipts.json`. |
| `sync <tag>` | Puts a tagged version of attest into the project. |
| `sabotage [--check \| --changed [ref]] [--feature name] [--case name]` | Breaks code on purpose and checks that the named test fails. Read [Sabotage](sabotage.md). |
| `doctor` | Compares `tools/attest/` with `tools/attest/VERSION`. Prints `TAMPERED tools/attest/<path>` and exits 1 for each difference. |

## gate --json

```json
{"ok": false, "problems": [{"code": "NOT RUN", "feature": "prices", "id": "R:tax", "ref": "...", "line": "<the text line>"}],
 "specs": [{"feature": "prices", "status": "building", "cases": 9, "proven": 8, "waived": 0}]}
```

- `code` is the first words of the line.
- `feature`, `id` and `ref` are `null` when the line does not have them.
- stdout contains only the JSON.

## Spec status and tier

| Status | What the gate does |
|---|---|
| `grilling` | Counts the cases, but does not judge them. Under `--merge`, prints `DRAFT <feature>` and fails, unless `drafts` in `attest.json` lists the feature. |
| `building` | Judges each case. |
| `done` | Judges each case. A test that is still marked as failing is red. |

The tiers `T1` to `T4` set the depth of the checks. `T3` and `T4` add rules for writes to a server.

## sync

`sync <tag> [--from <git url or local repository path>]` does these steps:

1. It gets the tagged tree. The default source is `https://github.com/pratikbodkhe/attest.git`. git clones it with the credentials of the machine.
2. It replaces `tools/attest/` with `cli.mjs`, `README.md`, `LICENSE`, the pages in `docs/`, and the folders `core/`, `adapters/`, `defaults/` and `claude/`. It removes all other files from an older copy.
3. It writes `tools/attest/VERSION`, with the tag, the commit and the sha256 of each file.
4. It copies `claude/skills/*` to `.claude/skills/` and `claude/agents/*` to `.claude/agents/`.
5. It prints one line for each file that it adds, changes or removes.

`sync` does not write or remove files through a link or a read-only file in `.claude/`. It writes the new copy with temporary names. It moves the copy into position only when all files are ready.

## Tamper check

A vendored `gate` runs the `doctor` check first. If a file in `tools/attest/` or a copy in `.claude/` changed, the gate prints each `TAMPERED` line and judges nothing else.

## Weakenings

`gate --base <ref>` compares the specs (by feature), `attest.json` and the sabotage maps with `<ref>`. It prints `WEAKENED <what>: <how>` for each check that is weaker:

- a lower status or tier
- a removed case, a rewritten rule, or a changed promise (`sees`)
- a test that no longer proves a case
- a new waiver, also in a new spec
- a removed spec
- an `attest.json` setting that asks for less proof, for example removed `needs`, wider `proofs` or a looser `protect`
- a sabotage case that is removed, changed or newly excused
- a proof that changed to pending

Some weakenings are correct, for example a renamed test. To accept one, add its exact line to `spec/weakened.json`, with a reason:

```json
{"accepted": [{"line": "WEAKENED prices R:tax: no longer proven by ...", "why": "the test has a new name; the case uses the new name"}]}
```

- An accepted line passes as `accepted`.
- An entry that is new since `<ref>` fails as `NEW ACCEPTANCE`, unless the gate runs with `--accept-new`.
- In CI, use `--accept-new` only while a person's `attest-weakening-approved` label is on the push.
- An unknown ref prints `BASE FAILED`.

## Gate lines

Each problem is one line. The line starts with a code in capital letters.

| Line | Meaning | What to do |
|---|---|---|
| `UNCOVERED <feature> <case>` | The case names no test and no waiver. | Write a test and name it in the case. |
| `MISSING TEST` | The last run did not include the named test, or the path is outside the repository. | Correct the name, or write the test. |
| `AMBIGUOUS TEST` | More than one test has that name. | Give the tests different names. |
| `NOT RUN` | The test file has no receipt, or the test file or the code changed after the run. | Run all the tests again. |
| `NO RECEIPTS` | No test run wrote receipts. | Run the tests with the adapter. |
| `SKIPPED TEST`, `FAILED TEST` | The test did not pass in the last run. | Make the test pass. |
| `NO ASSERTION` | The test passed, but it checked nothing. | Assert what the person sees. |
| `FORGED RECEIPT <path>` | A file that is not a listed recorder calls the recorder or writes receipts. | Remove the call, or list the file in `recorders`. |
| `WRONG LAYER` | The test did not reach the layer that the case needs, for example a database. | Write a test at that layer. |
| `INVALID <file>: <what>` | A spec, `attest.json` or another input is not correct. | Correct the file. |
| `DRAFT <feature>` | A `grilling` spec under `--merge`. | Finish the spec, or list it in `drafts`. |
| `NOT APPROVED`, `CHANGED SINCE APPROVAL` | Nobody approved the spec, or it changed after approval. Read [Approve](how-it-works.md#approve). | Ask the person to approve. |
| `QUOTE NOT FOUND`, `UNADDRESSED`, `UNSOURCED` | Read [Trace](how-it-works.md#trace). | Correct the quote or the spec. |
| `NOT JUDGED`, `JUDGED PARTIAL`, `JUDGED MISMATCH` | Read [Judge](how-it-works.md#judge). | Run the judge, or make the test stronger. |
| `NOT SABOTAGED <feature> R:<rule>` | `requireSabotage` names the spec, and no caught sabotage case covers the rule. | Add a sabotage case. |
| `UNSIGNED RECEIPTS`, `NO RECEIPT KEY` | Read [Signed receipts](trust.md#signed-receipts). | Run the tests with the key. |
| `WEAKENED`, `NEW ACCEPTANCE` | Read [Weakenings](#weakenings). | Undo the change, or have a person accept it. |
| `TAMPERED` | The vendored copy is different from its tag. | Run `sync` again. Do not edit `tools/attest/`. |

[Sabotage](sabotage.md#sabotage-lines) lists the lines that `sabotage` prints.
