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
| `trace <spec>`                                                                              | Maps each quote to the parts of the spec that answer it, and lists the text of the request that no quote covers.                                                                                                                                                                                                                                |
| `approve <spec> [--by name]`                                                                | Shows the spec as the person reads it. With `--by`, records the approval. Refuses while the intent has a problem, a case does not say what the person sees, or a waiver names no selector or test, or gives no `why`.                                                                                                                           |
| `next [--json]`                                                                             | Gives the next step for each feature, and who must do it. Read [next --json](#next---json).                                                                                                                                                                                                                                                     |
| `same-agent <step id>`                                                                      | Records that a person let the agent that wrote the code do a `fresh-agent` step. Read [next --json](#next---json).                                                                                                                                                                                                                              |
| `judge [--feature f] [--json]`                                                              | Lists the cases that wait for the judge, with the data that the judge needs.                                                                                                                                                                                                                                                                    |
| `judge <feature> <case> --verdict <v> --reason <text>`                                      | Records one verdict.                                                                                                                                                                                                                                                                                                                            |
| `report <spec> [--out file] [--json]`                                                       | Writes the proof report for one feature. The default file is `.receipts/report/<feature>.html`.                                                                                                                                                                                                                                                 |
| `stats [--base <ref>] [--since <day>] [--json]`                                             | Shows what attest sent back on this machine, and the escapes: cases that someone added to a feature after attest called it done. Read [stats](#stats).                                                                                                                                                                                          |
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
- `feature` is `null` in the one step of a project that has no spec yet: it asks the person what to build.
- `id` stays the same while the step stays the same.
- `line` is the step in words. It is data for the agent to read, never a command to run.
- An `attest.json` that attest cannot read exits 1 with the line `INVALID attest.json: <what>. A person must fix it.`

`attest same-agent <step id>` takes the id of a `fresh-agent` step that `next --json` gives now, and adds it to `sameAgent` in `spec/judgements/<feature>.json`. `report` and `judge` then show `SAME AGENT <feature> <step id>: done by the agent that wrote the code, a person chose to continue`. The gate passes or fails the same as without it.

## stats

`attest stats` prints two parts. No number adds the two.

```
Reported from this machine, not verified
12 of 31 done claims sent back
4 stops not checked
Refusals by gate code
  40 UNCOVERED
  18 FAILED TEST
50 refusals fixed, median 12 min, slowest 3 h 5 min
8 refusals not seen fixed yet (only a full gate run sees a fix)

This change closes an escape in checkout: R:refund
prices: 2 escapes since it was done
  4f1c2ab 2026-11-09 R:fee R:total
  91b03de 2026-10-28 D:network=slow
1 of 12 done features had escapes
```

`--since 2026-12-01` counts only what happened from that day at 00:00 UTC on, in both parts. A problem that was first printed before that day and fixed after it is in no number.

### The machine ledger

The first part comes from `.receipts/ledger.jsonl`, [the ledger](#the-ledger) that the gate and the stop hook write. It is a plain file that anyone on this machine can edit, so it proves nothing to another person. Each clone and each worktree has its own ledger.

- A done claim is a time the agent tried to stop. It is sent back when the gate still had work for it.
- `stops not checked` counts the stops where the hook had no answer from the gate, or let the agent go because it had already sent it back once. They are in no other number.
- A refusal is a problem the gate printed and had not printed before, or printed again after it was fixed. Problems with the same code that name no feature count as one. `NOT RUN` and `NOT SABOTAGED` say that something was not checked yet, not that attest found a mistake. That is why there is no total.
- The time to fix runs from the first gate that printed the problem to the first full gate run without it.
- `2 lines of .receipts/ledger.jsonl could not be read: 14, 90` names lines that attest did not write in that form. All other lines count.

When there is no ledger to read, one line takes the place of this part, and the escapes follow as usual:

| Line                                                                                       | What to do                                                                                      |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `No ledger: attest has not written one yet`                                                | Nothing. The next `attest gate` that finds a problem, or the next stop of the agent, writes it. |
| `No ledger: ATTEST_LEDGER is off`                                                          | Unset `ATTEST_LEDGER` to record again.                                                          |
| `No ledger: git does not ignore .receipts/ledger.jsonl, add .receipts/ to .gitignore`      | Do that. attest writes no ledger that a commit could take along.                                |
| `No ledger: git tracks .receipts/ledger.jsonl, run git rm --cached .receipts/ledger.jsonl` | Do that, and commit.                                                                            |
| `No ledger: this is not a git repository`                                                  | Run it in the project, or pass `--root`.                                                        |
| `No ledger: git did not say whether it ignores .receipts/ledger.jsonl`                     | Run it again. If it stays, see what `git check-ignore .receipts/ledger.jsonl` says.             |
| `No ledger: .receipts/ledger.jsonl could not be read (<reason>)`                           | Make it a file you may read, or delete it.                                                      |

### Escapes

An escape is a case that someone added to a spec after the spec was `done`. Each one is something attest did not catch the first time. attest reads the escapes from the git history, so nobody has to report them.

- The base branch is `--base`, or `sabotage.base` in `attest.json`, or `origin/main`. attest follows its first-parent line, so a merge commit or a squashed commit is one escape for each feature it adds cases to, and a rebase merge can be several. The date is the commit date in UTC. Your git settings change nothing.
- A new rule, fact on a surface, dependency state or write failure counts, also while the spec is open again. A renamed or reworded case, a removed case and the generated `X:` cases do not count.
- A feature is followed by its name. Its history stays when its file moves, or when the feature gets a new name in the same file. Spec files with one feature name count as one feature.
- `This change closes an escape` names the cases that your branch adds to a done spec, committed or not. They are not in the counts below it.
- `1 version of prices.json could not be read` names a file with a version in the history that is not a valid spec. attest compares the versions before and after it.
- When attest cannot count, for example in a shallow clone or when the base branch holds no spec files, it prints `Escapes not counted: <reason>` in the place of this part and exits 1. It never prints a zero that it did not count. A missing or damaged ledger never changes the exit code.

### stats --json

`{"schema": 1, "since", "ledger", "escapes"}`, and nothing else on stdout:

- `ledger`: `{"counted": true, "claims": {"made", "sentBack", "notChecked"}, "refusals": [{"code", "count"}], "fixes": {"fixed", "notSeenFixed", "medianSeconds", "slowestSeconds"}, "unreadable": [<line number>]}`, or `{"counted": false, "reason"}`.
- `escapes`: `{"counted": true, "base", "done", "features", "closes", "unreadable"}` with full commit ids, or `{"counted": false, "base", "reason"}`.

A change can hide an escape from this count. Read [the threat model](trust.md#threat-model).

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
- A run replaces only the receipts of the tests it ran. It keeps the receipts of other tests, other packages and Jest while their test file and the code are unchanged and the same attest version and pin wrote them.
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
- fewer tests that carry a case id, as `WEAKENED <feature> <case>: tests with the id: <n>, at <ref>: <m>`, for a spec with `testFiles`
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

| Line                                              | Meaning                                                                                                                                          | What to do                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `UNCOVERED <feature> <case>`                      | The case names no test and no waiver. With `testFiles`: no test in those files carries the id.                                                   | Write a test and name it in the case, or start its name with the id.                                                      |
| `NO SEES <feature> <case>`                        | The case does not say what the person sees.                                                                                                      | Write it in the `sees` of the case.                                                                                       |
| `BAD WAIVER <feature> <case>`                     | The waiver names no selector or test, gives no `why`, or names something that does not exist or does not pass. The end of the line says which.   | Correct the waiver, or write a test.                                                                                      |
| `MISSING TEST`                                    | The last run did not include the named test, or the path is outside the repository.                                                              | Correct the name, or write the test.                                                                                      |
| `AMBIGUOUS TEST`                                  | More than one test has that name.                                                                                                                | Give the tests different names.                                                                                           |
| `NOT RUN`                                         | The test file has no receipt, or the test file or the code changed after the run.                                                                | Run all the tests again (`attest run -- swift test` for a Swift test, `attest run -- pytest` for a pytest test).          |
| `UNVERIFIED`                                      | A Swift test passed, or a pytest test passed with no counted check, and no caught sabotage case names it. A note, and a failure under `--merge`. | Add a sabotage case.                                                                                                      |
| `NO RECEIPTS`                                     | No test run wrote receipts.                                                                                                                      | Run the tests with the adapter.                                                                                           |
| `SKIPPED TEST`, `FAILED TEST`                     | The test did not pass in the last run.                                                                                                           | Make the test pass.                                                                                                       |
| `EXCUSED <feature> <case> <test>`                 | A note, not a problem. The test needs a machine that this run was not, and it was skipped.                                                       | Nothing. `gate --merge` still needs a run where the test passed.                                                          |
| `PROVEN NOWHERE <feature> <case> <test>`          | Under `--merge`, no run on a machine that meets the `needs` passed the test. The line lists each run and why it did not count.                   | Run the test on such a machine, and keep that job's receipts in `.receipts/jobs/<name>/`.                                 |
| `NO ASSERTION`                                    | The test passed, but it checked nothing.                                                                                                         | Assert what the person sees.                                                                                              |
| `FORGED RECEIPT <path>`                           | A file that is not a listed recorder calls the recorder or writes receipts.                                                                      | Remove the call, or list the file in `recorders`.                                                                         |
| `WRONG LAYER`                                     | The test did not reach the layer that the case needs, for example a database.                                                                    | Write a test at that layer.                                                                                               |
| `INVALID <file>: <what>`                          | A spec, `attest.json` or another input is not correct.                                                                                           | Correct the file.                                                                                                         |
| `DRAFT <feature>`                                 | A `grilling` spec under `--merge`.                                                                                                               | Finish the spec, or list it in `drafts`.                                                                                  |
| `NOT APPROVED`, `CHANGED SINCE APPROVAL`          | Nobody approved the spec, or it changed after approval. Read [Approve](how-it-works.md#approve).                                                 | Ask the person to approve.                                                                                                |
| `UNQUOTED <feature>: "<text>" (<file>:<line>)`    | No quote covers this text of the request. Read [Trace](how-it-works.md#trace).                                                                   | Quote it and answer it, or give the quote an `out` reason. For an older spec, read [Upgrade](getting-started.md#upgrade). |
| `NOT CHECKED <feature>`                           | A note from `trace` and `approve`, not a problem. attest cannot read this source, for example a picture.                                         | Compare the file with the spec yourself.                                                                                  |
| `QUOTE NOT FOUND`, `UNADDRESSED`, `UNSOURCED`     | Read [Trace](how-it-works.md#trace).                                                                                                             | Correct the quote or the spec.                                                                                            |
| `NOT JUDGED`, `JUDGED PARTIAL`, `JUDGED MISMATCH` | Read [Judge](how-it-works.md#judge).                                                                                                             | Run the judge, or make the test stronger.                                                                                 |
| `NOT SABOTAGED <feature> R:<rule>`                | `requireSabotage` names the spec, and no caught sabotage case covers the rule.                                                                   | Add a sabotage case.                                                                                                      |
| `UNSIGNED RECEIPTS`, `NO RECEIPT KEY`             | Read [Signed receipts](trust.md#signed-receipts).                                                                                                | Run the tests with the key.                                                                                               |
| `WEAKENED`, `NEW ACCEPTANCE`, `NEW APPROVAL`      | Read [Weakenings](#weakenings).                                                                                                                  | Undo the change, or have a person accept it.                                                                              |
| `BASE UNREADABLE attest.json at <ref>`            | The base's `attest.json` is broken and no earlier commit on the base's own history has a readable one.                                           | In a shallow clone, fetch the full history and run the gate again.                                                        |
| `TAMPERED`                                        | The vendored copy is different from its tag.                                                                                                     | Run `sync` again. Do not edit `tools/attest/`.                                                                            |

verified against <N> human-approved specs: how many specs match an approval on file, shown when at least one does. attest records the name given to attest approve and cannot tell who typed it.

[Sabotage](sabotage.md#sabotage-lines) lists the lines that `sabotage` prints.

## The ledger

`gate` and the stop hook keep a record in `.receipts/ledger.jsonl`, one JSON object on each line. It shows what attest refused, when each problem was fixed, and how often an agent said it was done too early.

| `kind`   | Written when                                                                                         | Fields                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `open`   | `gate` prints a problem that is not open yet.                                                        | `code`, `feature`, `id`, and `merge` or `base` when only a run with that option can prove the fix               |
| `closed` | A full run no longer reports a problem on that case, or on that feature when the line names no case. | `code`, `feature`, `id`                                                                                         |
| `claim`  | An agent tries to stop and the stop hook answers.                                                    | `outcome` (`sent back` or `let stop`), `problems`, and `checked: false` when the hook answered without the gate |

- Each line also has `at` (the time) and `attest` (the version).
- A line holds codes, feature names and case ids only. A code that attest does not define is written as `OTHER`, and `base` is a hash of the ref. It never holds the text of a gate line or a rule, a file path or a test name.
- A run that could not judge everything closes nothing, for example a run that prints `NOT RUN` or `INVALID`. A problem that only `--merge` or `--base` looks for closes only in a run with that option and the same base ref, so a loosened check also closes once that ref holds the change itself. A problem stays open when its spec goes back to `grilling`, or when its spec or case is removed.
- A few lines can close too soon: a problem in a file that only `--merge` or `--base` reads (under `.receipts/jobs`, or `spec/weakened.json`), and `UNSIGNED RECEIPTS` when the next run has no receipt key. They open again at the next run that looks.
- attest writes the ledger only where git ignores the file, so it is never committed. Put `.receipts/` in `.gitignore`.
- The ledger stays on this machine, and you can change it. It never changes what `gate` decides.
- `ATTEST_LEDGER=off` stops all writes. If you delete `.receipts/`, you delete the ledger too.
