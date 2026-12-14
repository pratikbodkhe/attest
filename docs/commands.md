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
- attest treats the top folder of the git repository as the project, from any folder inside it. A package with its own attest.json passes `--root <folder>`. Outside a git repository the current folder is the project.
- File paths you give a command, such as a spec or `--out`, are written from the top folder. `--work` and `--from` are read from the current folder.

## Command list

| Command                                                                                     | What it does                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cases <spec>`                                                                              | Lists each case id that the spec must answer.                                                                                                                                                                                                                                                                                                   |
| `gate`                                                                                      | Judges each spec in `spec/features/`.                                                                                                                                                                                                                                                                                                           |
| `gate --merge`                                                                              | Also fails a spec that is `building`, a `grilling` spec that `drafts` does not list, a red test, or a repository with no specs.                                                                                                                                                                                                                 |
| `gate --base <ref> [--accept-new]`                                                          | Also prints a `WEAKENED` line for each check that is weaker than at `<ref>`, and a `NEW APPROVAL` line for each approval file added or changed since `<ref>`. Read [Weakenings](#weakenings).                                                                                                                                                   |
| `gate --json`                                                                               | Prints one JSON object. The exit code does not change.                                                                                                                                                                                                                                                                                          |
| `trace <spec>`                                                                              | Maps each quote to the parts of the spec that answer it.                                                                                                                                                                                                                                                                                        |
| `approve <spec> [--by name]`                                                                | Shows the spec as the person reads it. With `--by`, records the approval.                                                                                                                                                                                                                                                                       |
| `next [--json]`                                                                             | Gives the next step for each feature, and who must do it. Read [next --json](#next---json).                                                                                                                                                                                                                                                     |
| `same-agent <step id>`                                                                      | Records that a person let the agent that wrote the code do a `fresh-agent` step. Read [next --json](#next---json).                                                                                                                                                                                                                              |
| `judge [--feature f] [--json]`                                                              | Lists the cases that wait for the judge, with the data that the judge needs.                                                                                                                                                                                                                                                                    |
| `judge <feature> <case> --verdict <v> --reason <text>`                                      | Records one verdict.                                                                                                                                                                                                                                                                                                                            |
| `report <spec> [--out file] [--json]`                                                       | Writes the proof report for one feature. The default file is `.receipts/report/<feature>.html`.                                                                                                                                                                                                                                                 |
| `findings <file>`                                                                           | Checks a grill findings file against the hostile axes. For a valid file directly in `spec/grill/` of a git repository, it also creates `spec/grill/.gitignore` when missing, so grill notes stay on the machine that ran the grill. It adds one line when the file is in git (with the `git rm --cached` command to run) or not ignored by git. |
| `collect`                                                                                   | Merges the `.receipts/events/*.jsonl` files from an adapter into `.receipts/receipts.json`.                                                                                                                                                                                                                                                     |
| `run -- swift test [options]`, `run -- pytest [options]`                                    | Runs `swift test` or pytest and writes one receipt for each test. Read [run](#run).                                                                                                                                                                                                                                                             |
| `sync <tag>`                                                                                | Puts a tagged version of attest into the project.                                                                                                                                                                                                                                                                                               |
| `pin <tag>`                                                                                 | Pins the attest release that this repository and its CI run. Read [pin](#pin).                                                                                                                                                                                                                                                                  |
| `join <folder>...`                                                                          | Puts the results of a run that was split over machines into one `.receipts`. Read [Split a run over machines](trust.md#split-a-run-over-machines).                                                                                                                                                                                              |
| `sabotage [--check \| --changed [ref]] [--feature name] [--case name] [--shard part/parts]` | Breaks code on purpose and checks that the named test fails. Read [Sabotage](sabotage.md).                                                                                                                                                                                                                                                      |
| `eval [--suite name]... [--case name] [--check \| --sabotage] [--changed]`                  | Runs the prompt eval suites in `evals/` and signs the results. Read [Prompt evals](evals.md).                                                                                                                                                                                                                                                   |
| `doctor`                                                                                    | Compares `tools/attest/` with `tools/attest/VERSION`. Prints `TAMPERED tools/attest/<path>` and exits 1 for each difference, and says how a person moves to a pin. In a pinned repository, checks that the tag points at the pinned commit.                                                                                                     |

## gate --json

```json
{
  "ok": false,
  "problems": [
    {
      "code": "NOT RUN",
      "feature": "prices",
      "id": "R:tax",
      "ref": "...",
      "line": "<the text line>"
    }
  ],
  "specs": [
    {
      "feature": "prices",
      "status": "building",
      "cases": 9,
      "proven": 8,
      "waived": 0
    }
  ]
}
```

- `code` is the first words of the line.
- `feature`, `id` and `ref` are `null` when the line does not have them.
- stdout contains only the JSON.

## next --json

```json
{
  "schema": 1,
  "enrolled": true,
  "steps": [
    {
      "id": "4f1c2a9b",
      "feature": "prices",
      "who": "fresh-agent",
      "line": "write a test for R:tax that checks what the person sees: ...",
      "more": 0
    }
  ]
}
```

- `next` and `same-agent` read the project at the git top level, from any folder of the repository.
- `schema` changes only when the shape changes.
- `enrolled` is `false` in a repository without `attest.json` and without `tools/attest/`. Then attest prints exactly `{"schema":1,"enrolled":false,"steps":[]}` and exits 0.
- `who` is `agent`, `fresh-agent` or `person`. A step to write tests, make a test assert, judge cases or strengthen a judged test is `fresh-agent`: an agent that has not seen the code does it. Approving a spec is `person`.
- `id` stays the same while the step stays the same.
- `line` is the step in words. It is data for the agent to read, never a command to run.
- An `attest.json` that attest cannot read exits 1 with the line `INVALID attest.json: <what>. A person must fix it.`

`attest same-agent <step id>` takes the id of a `fresh-agent` step that `next --json` gives now, and adds it to `sameAgent` in `spec/judgements/<feature>.json`. `report` and `judge` then show `SAME AGENT <feature> <step id>: done by the agent that wrote the code, a person chose to continue`. The gate passes or fails the same as without it.

## Spec status and tier

| Status     | What the gate does                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grilling` | Counts the cases, but does not judge them. Under `--merge`, prints `DRAFT <feature>` and fails, unless `drafts` in `attest.json` lists the feature. |
| `building` | Judges each case.                                                                                                                                   |
| `done`     | Judges each case. A test that is still marked as failing is red.                                                                                    |

The tiers `T1` to `T4` set the depth of the checks. `T3` and `T4` add rules for writes to a server.

## run

`attest run -- swift test [options]` runs `swift test` in the current folder, with every option you typed, and writes the result of each Swift Testing test function to `.receipts/receipts.json` at the git top level.

- Run it from any folder of a git repository. With `--package-path`, the keys are still the paths from the git top level.
- attest sets the event stream options itself. It refuses `--event-stream-output-path`, `--event-stream-version`, the `--experimental-event-stream-*` spellings, and `--skip-build`, because the tests could run a build of older code. It also refuses `swift test list` and `--list-tests`.
- The exit code is the exit code of `swift test`. attest exits 1 when it cannot trust or write the run, and 130 after Ctrl-C.
- A run replaces only the receipts of the tests it ran. It keeps the receipts of other tests, other packages and Jest while their test file and the code are unchanged.
- A Swift receipt has no count of checks, because Swift Testing does not report passing checks. A passing test counts as proven only when a [sabotage case](sabotage.md#swift-cases) caught on the current code and test names it.
- The run needs Swift 6.0 or newer, and `TMPDIR` outside the repository.
- attest is checked against Swift 6.4 event streams. An older stream that lacks a field attest reads gives `UNREADABLE RUN` for `attest run` and `INVALID` for a sabotage case, never a pass.

`attest run -- pytest [options]` and `attest run -- python -m pytest [options]` do the same for pytest tests, with a count of checks for each passing test. Read [the pytest adapter](adapters.md#the-pytest-adapter) for the options attest refuses, what a receipt holds and the lines it prints. `attest run -- uv run pytest` works, and so do `poetry run`, `pipenv run`, `pdm run` and `hatch run`. Put launcher options (anything between `run` and `pytest`) before `attest` instead.

A spec names a Swift test as `<test file> > <suite> > ... > <test>`. List each suite from the outermost in. Spell each suite by its type name or its display name, and the test by its function name (such as `adds()`) or its display name. A test outside any suite is `<test file> > <function>`.

| Line                                                                                       | Meaning                                                                                                                                                 | What to do                       |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `attest run: swift test stopped before any test ran. Its output above says why.`           | The build failed or `swift test` stopped early.                                                                                                         | Read the output above the line.  |
| `attest run needs Swift 6.0 or newer. swift test did not accept the event stream options.` | The toolchain is older than 6.0.                                                                                                                        | Update Swift.                    |
| `STALE RUN: <file> changed while the tests ran. Run attest run again.`                     | A file in the tree changed, also when the bytes were put back.                                                                                          | Run again.                       |
| `UNREADABLE RUN: <reason>`                                                                 | The event stream is cut, of another version, holds an unknown record, or a test started and did not end (for example a crash). No receipts are written. | Fix the crash, or update attest. |
| `attest run: no Swift Testing test ran`                                                    | The filter matched no Swift Testing test.                                                                                                               | Correct `--filter`.              |
| `attest run: could not write .receipts/receipts.json: <reason>`                            | The lock or the write failed.                                                                                                                           | Run again.                       |
| `NOT RUN <feature> <case> <ref>: run attest run -- swift test`                             | The test has no receipt on the current code.                                                                                                            | Run `attest run -- swift test`.  |
| `UNVERIFIED <feature> <case> <ref>: passed, ...`                                           | The test passed, but no caught sabotage case names it. A note, and a failure under `gate --merge`.                                                      | Add a sabotage case.             |

## sync

`sync <tag> [--from <git url or local repository path>]` does these steps:

1. It gets the tagged tree. The default source is `https://github.com/pratikbodkhe/attest.git`. git clones it with the credentials of the machine.
2. It replaces `tools/attest/` with `cli.mjs`, `README.md`, `LICENSE`, the pages in `docs/`, and the folders `core/`, `adapters/`, `defaults/` and `claude/`. It removes all other files from an older copy.
3. It writes `tools/attest/VERSION`, with the tag, the commit and the sha256 of each file.
4. It copies `claude/skills/*` to `.claude/skills/` and `claude/agents/*` to `.claude/agents/`.
5. It prints one line for each file that it adds, changes or removes.

`sync` does not write or remove files through a link or a read-only file in `.claude/`. It writes the new copy with temporary names. It moves the copy into position only when all files are ready.

## pin

`pin <tag>` is for a person. In a terminal, run `npx -y github:pratikbodkhe/attest pin <tag>`. The guard denies the command, and any edit of the pin, to an agent.

1. It looks up the commit of the release tag in `https://github.com/pratikbodkhe/attest`. git gets the tag as an argument, never through a shell.
2. It writes `"pin": {"tag": "<tag>", "commit": "<40 characters>"}` in `attest.json` through a temporary file and a rename, and keeps every other key.
3. It prints `pinned attest <tag> (was <old tag>). Every receipt and sabotage result is NOT RUN until the tests and sabotage run again.`

For the release that is already pinned, it prints `attest <tag> is already pinned` and changes nothing. It changes nothing, prints the reason and exits 1 when the tag is not a release, the attest repository cannot be reached, or the folder has no `attest.json`.

In a project that still has `tools/attest/`, `pin` does the whole move. It removes `tools/attest/`, the vendored hooks and their entries in `.claude/settings.json`, and `.claude/agents/test-architect.md` when nobody changed it. It renames `test-architect` in `protect.allow` to `attest:test-architect`, points the Jest configuration at `attest-jest/setup` and `attest-jest/reporter`, and adds `attest-jest` to `devDependencies`. It writes the pin last and prints each file that it changed.

While the attest on the machine differs from the pin, each command names both versions on the error stream, with the command that aligns them. The exit code and the other lines do not change. A receipt or a sabotage result counts only for the attest version that wrote it.

## Tamper check

A vendored `gate` runs the `doctor` check first. If a file in `tools/attest/` or a copy in `.claude/` changed, the gate prints each `TAMPERED` line and judges nothing else.

## Weakenings

`gate --base <ref>` compares the specs (by feature), `attest.json` and the sabotage maps with `<ref>`. It prints `WEAKENED <what>: <how>` for each check that is weaker:

- a lower status or tier
- a removed case, a rewritten rule, or a changed promise (`sees`)
- a test that no longer proves a case
- a test that newly carries a `needs` condition, as `WEAKENED <feature> <case>: <test> now needs <condition>`, one line for each new condition
- a new waiver, also in a new spec
- a removed spec
- an `attest.json` setting that asks for less proof, for example removed `needs`, wider `proofs` or a looser `protect`
- a sabotage case that is removed, changed or newly excused
- a proof that changed to pending

`--base <ref>` compares with the commit where your branch left `<ref>`, so what `<ref>` gained later is never counted against you.

Some weakenings are correct, for example a renamed test. To accept one, add its exact line to `spec/weakened.json`, with a reason:

```json
{
  "accepted": [
    {
      "line": "WEAKENED prices R:tax: no longer proven by ...",
      "why": "the test has a new name; the case uses the new name"
    }
  ]
}
```

- An accepted line passes as `accepted`.
- An entry that is new since `<ref>` fails as `NEW ACCEPTANCE`, unless the gate runs with `--accept-new`.
- Each approval file in `spec/approvals/` that is new or changed since `<ref>` fails as `NEW APPROVAL`, unless the gate runs with `--accept-new`. A change only in spacing or key order is not a change, and a removed approval file prints nothing.
- In CI, use `--accept-new` only in the run a person starts by adding the `attest-weakening-approved` label.
- An unknown ref prints `BASE FAILED`.
- Only a base `attest.json` that is not JSON or not an object counts as unreadable. A setting with the wrong type at the base is compared as before.
- The comparison uses the base's own history; a branch that was merged in by the breaking commit is not trusted as the earlier state.

## Tests that need a machine

Some tests can run only on some machines, for example one that needs macOS. A case names such a test as an object:

```json
"R:locked": { "sees": "the file is locked", "tests": [{ "test": "test/lock.test.js > locks the file", "needs": ["darwin", "swift >= 6.4"] }] }
```

- `test` is a Jest or Swift test name. A pytest test cannot have `needs` yet. A test that leaves no receipt, such as a file proof, cannot have `needs`.
- `needs` lists one to three conditions: `darwin`, `linux`, `node >= 22` or `swift >= 6.4`. A version has one to three numbers. A test may give at most one condition each for the system, node and swift. Any other text is `INVALID`.
- Skip such a test on the other machines. Do not register it only on some machines (inside `if (darwin)`): the gate then prints `MISSING TEST` or `NOT RUN`.
- A folder in `.receipts/jobs` without `receipts.json` prints `INVALID .receipts/jobs/<name>/receipts.json: malformed`.
- Each test run records the system and the node version in its receipts. It records the swift version too, when a spec names a swift condition.
- `gate` without `--merge` excuses a skipped test with an `EXCUSED` note when the recorded machine does not meet a condition. A test that failed, checked nothing, or was skipped on a machine that meets every condition gets its usual line.
- `gate --merge` never excuses. It needs a run on a machine that meets every condition, from this job or from `.receipts/jobs/<name>/receipts.json`, where the test passed with an assertion. If there is none, it prints `PROVEN NOWHERE`.

## Gate lines

Each problem is one line. The line starts with a code in capital letters.

| Line                                              | Meaning                                                                                                                                          | What to do                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `UNCOVERED <feature> <case>`                      | The case names no test and no waiver.                                                                                                            | Write a test and name it in the case.                                                                            |
| `MISSING TEST`                                    | The last run did not include the named test, or the path is outside the repository.                                                              | Correct the name, or write the test.                                                                             |
| `AMBIGUOUS TEST`                                  | More than one test has that name.                                                                                                                | Give the tests different names.                                                                                  |
| `NOT RUN`                                         | The test file has no receipt, or the test file or the code changed after the run.                                                                | Run all the tests again (`attest run -- swift test` for a Swift test, `attest run -- pytest` for a pytest test). |
| `UNVERIFIED`                                      | A Swift test passed, or a pytest test passed with no counted check, and no caught sabotage case names it. A note, and a failure under `--merge`. | Add a sabotage case.                                                                                             |
| `NO RECEIPTS`                                     | No test run wrote receipts.                                                                                                                      | Run the tests with the adapter.                                                                                  |
| `SKIPPED TEST`, `FAILED TEST`                     | The test did not pass in the last run.                                                                                                           | Make the test pass.                                                                                              |
| `EXCUSED <feature> <case> <test>`                 | A note, not a problem. The test needs a machine that this run was not, and it was skipped.                                                       | Nothing. `gate --merge` still needs a run where the test passed.                                                 |
| `PROVEN NOWHERE <feature> <case> <test>`          | Under `--merge`, no run on a machine that meets the `needs` passed the test. The line lists each run and why it did not count.                   | Run the test on such a machine, and keep that job's receipts in `.receipts/jobs/<name>/`.                        |
| `NO ASSERTION`                                    | The test passed, but it checked nothing.                                                                                                         | Assert what the person sees.                                                                                     |
| `FORGED RECEIPT <path>`                           | A file that is not a listed recorder calls the recorder or writes receipts.                                                                      | Remove the call, or list the file in `recorders`.                                                                |
| `WRONG LAYER`                                     | The test did not reach the layer that the case needs, for example a database.                                                                    | Write a test at that layer.                                                                                      |
| `INVALID <file>: <what>`                          | A spec, `attest.json` or another input is not correct.                                                                                           | Correct the file.                                                                                                |
| `DRAFT <feature>`                                 | A `grilling` spec under `--merge`.                                                                                                               | Finish the spec, or list it in `drafts`.                                                                         |
| `NOT APPROVED`, `CHANGED SINCE APPROVAL`          | Nobody approved the spec, or it changed after approval. Read [Approve](how-it-works.md#approve).                                                 | Ask the person to approve.                                                                                       |
| `QUOTE NOT FOUND`, `UNADDRESSED`, `UNSOURCED`     | Read [Trace](how-it-works.md#trace).                                                                                                             | Correct the quote or the spec.                                                                                   |
| `NOT JUDGED`, `JUDGED PARTIAL`, `JUDGED MISMATCH` | Read [Judge](how-it-works.md#judge).                                                                                                             | Run the judge, or make the test stronger.                                                                        |
| `NOT SABOTAGED <feature> R:<rule>`                | `requireSabotage` names the spec, and no caught sabotage case covers the rule.                                                                   | Add a sabotage case.                                                                                             |
| `UNSIGNED RECEIPTS`, `NO RECEIPT KEY`             | Read [Signed receipts](trust.md#signed-receipts).                                                                                                | Run the tests with the key.                                                                                      |
| `WEAKENED`, `NEW ACCEPTANCE`, `NEW APPROVAL`      | Read [Weakenings](#weakenings).                                                                                                                  | Undo the change, or have a person accept it.                                                                     |
| `BASE UNREADABLE attest.json at <ref>`            | The base's `attest.json` is broken and no earlier commit on the base's own history has a readable one.                                           | In a shallow clone, fetch the full history and run the gate again.                                               |
| `TAMPERED`                                        | The vendored copy is different from its tag.                                                                                                     | Run `sync` again. Do not edit `tools/attest/`.                                                                   |

verified against <N> human-approved specs: how many specs match an approval on file, shown when at least one does. attest records the name given to attest approve and cannot tell who typed it.

[Sabotage](sabotage.md#sabotage-lines) lists the lines that `sabotage` prints.
