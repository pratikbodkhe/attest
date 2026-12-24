# Sabotage

`attest sabotage` proves that a test fails when its code is wrong. This is mutation testing with planned breaks.

Each feature has one map file in `sabotage/` (or in `sabotage.mapsDir`). The map has a risk entry for each requirement and the planned breaks for its code. A case counts only when the named test fails on an assertion.

## Run sabotage

```bash
attest sabotage --changed          # cases whose code, test or map changed since sabotage.base
attest sabotage                    # all cases
attest sabotage --check            # maps and anchors only. Runs no tests.
attest sabotage --feature prices   # all cases of one feature
attest sabotage --case "tax is dropped"
attest sabotage --shard 1/4        # the first of four parts, for four machines at once
```

- `--changed` accepts a ref (`--changed main`). Without a ref, it uses `sabotage.base`.
- `--work <dir>` sets the work folder for one run.
- `--shard <part>/<parts>` runs one part of the cases. Every case is in exactly one part, and the parts are the same on every machine. `.receipts/sabotage.json` then holds only the verdicts of that part, and the limit on equivalent cases counts within the part. Put the parts together with [`attest join`](trust.md#split-a-run-over-machines).
- The exit code is 0 only when each selected case is caught.

### Two cases at once

Sabotage runs 2 cases at once by default, each in a copy of the repository of its own. The lines, their order, the results and the exit code are the same as one case at a time.

- Cases that run the same test, and Swift cases of one package, run one after another in the same copy, so a test or a package build runs once.
- A case with `inPlace` runs alone: after every case before it, and before any case after it.
- Ctrl-C stops every running test and removes every copy.
- Set `sabotage.workers` in `attest.json` to change the number (1 to 8). Set it to 1 when your tests share something outside the repository, such as a fixed port, a lock file or an absolute temporary path, or when a case runs close to its time limit on a busy machine.

## A feature map

```json
{
  "feature": "prices",
  "requirements": [
    {
      "id": "P-1",
      "requirement": "Prices show tax",
      "tier": "T1",
      "impact": "The person sees a price without tax",
      "blastRadius": "one screen",
      "security": "none",
      "ui": "a lower price",
      "devops": "none",
      "tests": {
        "positive": ["price.spec.js > tax is added to a price"],
        "edge": ["price.spec.js > a zero price is free"]
      }
    }
  ],
  "cases": [
    {
      "name": "tax is dropped",
      "requirement": "P-1",
      "file": "src/price.js",
      "find": "return amount * 1.1;",
      "replace": "return amount;",
      "test": "price.spec.js",
      "testName": "tax is added to a price",
      "why": "a price without tax undercharges"
    }
  ]
}
```

A map with no `feature` name, or whose `cases` is not a list of objects, is named `INVALID` and nothing runs.

### requirements

Each requirement has `id`, `requirement` and `tier` (`T1` to `T4`). It also has a text for `impact`, `blastRadius`, `security`, `ui` and `devops`.

`tests` lists the test kinds that the tier needs. Each tier adds kinds to the tier before it:

| Tier | Kinds that it adds             |
| ---- | ------------------------------ |
| T1   | positive, edge                 |
| T2   | negative                       |
| T3   | persistence, failure, database |
| T4   | abuse, config, journey         |

Each kind is a list. An entry is one of these:

- `"path > test title"`, with the title exactly as written. A table test keeps its `%s`.
- A `.yaml` or `.sql` path, for a journey or an SQL proof.
- `{ "pending": "ABC-12" }`, which names the work item that adds the proof.

Requirements are optional. A map without them holds only `feature` and `cases`, and its cases have no `requirement`.

### cases

Each case has `name`, `requirement`, `file`, `find`, `replace`, `test`, `testName` (the title that Jest prints) and `why`. Whitespace in `find` does not need to match exactly.

A case can name a spec case instead of a test. When the spec lists its [test files](getting-started.md#let-a-test-carry-its-case-id), `case` takes the place of `test` and `testName`, and a new test title needs no change in the map:

```json
{
  "feature": "prices",
  "cases": [
    {
      "name": "tax is dropped",
      "case": "R:tax",
      "file": "src/price.js",
      "find": "return amount * 1.1;",
      "replace": "return amount;",
      "why": "a price without tax undercharges"
    }
  ]
}
```

sabotage runs every test that carries the id. The case is caught when each of them passed before the break and at least one failed a check with it. Only the tests that failed count as proven by it. The tests of one id must be in one file. A Kotlin or Java case keeps its `cmd` and `expect`.

| Optional field        | Meaning                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `near`                | Selects one of several matches for `find`.                                                           |
| `cmd`                 | Runs this command, not Jest. It is a list of arguments, not a shell string. Use it for any language. |
| `expect`              | A pattern that the failure output of `cmd` must match.                                               |
| `runAll`              | Runs the full test file.                                                                             |
| `timeoutMs`           | The time limit for the case.                                                                         |
| `inPlace`, `settleMs` | For device cases. Read [Device cases](#device-cases).                                                |
| `equivalent`          | Excuses a surviving case, with a reason. One case in five is the maximum.                            |

## Sabotage lines

| Line                  | Meaning                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `SURVIVED`            | The named test still passes. Make it stronger.                                                                          |
| `INVALID`             | The file did not run, the test crashed, or a different test failed.                                                     |
| `FLAKY`               | The test failed one time, then passed on the same broken code.                                                          |
| `ANCHOR MISSING`      | The code moved. Update `find`. Do not delete the case to get a pass.                                                    |
| `ANCHOR AMBIGUOUS`    | The code occurs more than one time. Add `near`.                                                                         |
| `BASELINE FAILED`     | The test fails before attest breaks the code.                                                                           |
| `TIMEOUT`             | The run took too long. A timeout never counts.                                                                          |
| `CHANGED FAILED`      | git cannot compare with the base. Run `git fetch` for the base. Do not skip the check.                                  |
| `NO MATCH`            | `--case` or `--feature` names nothing.                                                                                  |
| `REFUSED`             | The case points outside the repository, through a link, or into `node_modules`, or breaks a test file or a test target. |
| `TOO MANY EQUIVALENT` | More than one case in five is excused.                                                                                  |

A caught case prints no line. `.receipts/sabotage.json` lists every case, caught ones included.

`--check` reports map errors as `MAP: <feature> <id>: <what is missing>`.

## How a run works

Code gives each verdict. People or models write the maps.

- Each run breaks a new copy of the repository in `sabotage.workDir`. It never breaks the working tree, except for `inPlace` device cases.
- It never breaks a file in `node_modules` or a file behind a link out of the repository.
- The copy has its own empty git history through a `.git` file. `GIT_DIR` is not set, so a test that makes its own git repository still works.
- Node makes the copy. `rsync` is not necessary.
- Jest comes from the `node_modules` of the project, or from attest.

One gap stays open. A press handler that crashes leaves the screen the same. A query that then finds nothing counts as an assertion. Examine cases for handlers carefully.

## Swift cases

A case whose `test` ends in `.swift` breaks code under a Swift Testing test.

- `testName` is `<suite> > ... > <test>`: every suite from the outermost in by its type name, then the function name as Swift prints it (such as `adds()`). Never a display name. A test outside any suite is the function name alone.
- attest runs `attest run -- swift test` in the folder of the nearest `Package.swift` above the test file, in the copy, with only `--filter` set to `^` and the escaped id `<module>.<suite>/.../<function>/`. The copy never holds `.build` or `.swiftpm` from the repository, so the first case builds from the sources of the copy and later cases reuse that build.
- The case is `caught` only when exactly one test ran each time, it passed before the break, and with the break it failed twice with a failed `#expect` or `#require`. A test that throws, a crash and a break that does not build are `INVALID`.
- The limit is `timeoutMs`, or 900000 ms. It counts the baseline and both broken runs together.
- A Swift case counts only while its support files are unchanged. They are every file on disk under the package folder, of any kind and whether or not git tracks it, with links followed to what they point at (`.build`, `.swiftpm` and `.git` are left out, and so is every path the tree ignores in `attest.json`: `spec/`, `docs/`, `.receipts/` and `*.md` unless the project says otherwise). A file is left out only when the deepest target folder that holds it is a production folder, so a test target or test-support target nested inside a production folder (for example `Sources/CoreTests` inside `Sources`) stays in the set. A production target is a target that is neither a test target nor a test-support target; a test-support target is a target that is no product and that only test targets, or other test-support targets, depend on. So `Package.swift`, every `Package@swift-*.swift` and `Package.resolved` are in the set, and so is a fixture in a folder no target owns. A change to any of them, adding a file or deleting one, brings back `UNVERIFIED` for the refs of the case, and `attest sabotage --changed` runs the case again. A change to a production file the case does not break leaves the case caught. The verdict records the package folder, the production folders and the other target folders, so the gate lists the same files without Swift installed. A Swift verdict recorded without them never counts. The state of the files is read before the copy is made, so a file edited in the repository while the copy is made or a case runs leaves that case not counted. For a Swift case, `--changed` compares the files as they are now, listed from the recorded set, with the state recorded in the last verdict, and runs the case when they differ, so it also sees files git ignores, folders linked from outside the repository and a production target at the package root. A case with no verdict yet runs when git shows a file of its set changed since the base.
- A break in a test target of the package is `REFUSED: <name> (the break is in test code)`, in a run and in `--check`.

| Line                                                                                     | Meaning                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID: <name> (the filter ran <n> tests)`                                             | The name selects no test, or more than one.                                                                                                                                                                                                              |
| `INVALID: <name> (swift test gave no result for the test before the break)`              | The package does not build or its dependencies cannot be got.                                                                                                                                                                                            |
| `INVALID: <name> (swift test gave no result for the test with the break)`                | The break crashes the test or does not build.                                                                                                                                                                                                            |
| `INVALID: <name> (the test failed on something other than a failed #expect or #require)` | The break throws or records an issue.                                                                                                                                                                                                                    |
| `INVALID: <name> (a file of the proof cannot be read: <path>)`                           | A folder or file of the proof cannot be read, or a link loops back on itself. `<path>` is relative to the top of the repository; for a loop it is the first link of the loop in name order. The next case still runs and the gate never counts this one. |
| `BASELINE FAILED: <name> (swift test: <outcome> before any change)`                      | The test did not pass on the unbroken code.                                                                                                                                                                                                              |
| `INVALID: <name> (swift package describe failed)`                                        | attest could not read the test targets.                                                                                                                                                                                                                  |
| `REFUSED: <name> (no Package.swift above <test file>)`                                   | The test is not in a Swift package.                                                                                                                                                                                                                      |

**A known gap.** The stamps of a receipt cover the test file and the tree. A check that a build flag changes inside `#if` (for example a `-D` flag in `swift test -Xswiftc`) is not seen by the stamps: a receipt from one flag still counts after a run with another. Run the cases with the flags that you ship.

## Pytest cases

A case whose `test` ends in `.py` breaks code under a pytest test.

- `testName` is `<class> > ... > <test>`: every class from the outermost in, then the test as pytest prints it. A parameter id in brackets (`test_doubles[2]`) names one parameter set; without brackets (`test_doubles`) the name covers every parameter set of the function. A test outside any class is the test alone. A name without its class, or a class alone, is `INVALID`.
- attest runs `attest run -- <python> -m pytest <test file>::<class>::<test>` in the copy, in the folder of the nearest config pytest itself would load for the test file (`pytest.ini`, `.pytest.ini`, `pytest.toml`, `.pytest.toml`, a `pyproject.toml` with a `[tool.pytest]` or `[tool.pytest.ini_options]` table, a `tox.ini` with `[pytest]`, a `setup.cfg` with `[tool:pytest]`), or the top of the copy when there is none. No option of yours is passed, `PYTEST_ADDOPTS` is taken out of the environment and standard input is closed, so a `breakpoint()` never waits.
- The python is the one of the active virtual environment (`VIRTUAL_ENV`), else `.venv/bin/python` or `venv/bin/python` at the git top level, else `python3` on the `PATH`. When it cannot import pytest, the case is `INVALID: <name> (<python> cannot run pytest)` and runs nothing.
- The case is `caught` only when the tests that ran are exactly the named test, or every parameter set of the named function, they all passed before the break, and with the break at least one failed, every failed one with failure `check`, none skipped, twice. A test that raises, a break in the code of the project that trips an `assert` there, a skipped test and a break that stops collection are `INVALID`.
- The limit is `timeoutMs`, or 300000 ms. It counts the baseline and both broken runs together.
- The copy never holds `__pycache__`, `.pytest_cache`, `.tox`, `.nox` or a virtual environment (any folder with a `pyvenv.cfg`) from the repository, and has its own git history, so `attest run` in the copy writes receipts only into the copy.
- A break in `conftest.py`, a `test_*.py` or `*_test.py` file, or a file in or under a folder named `tests` or `test` is `REFUSED: <name> (the break is in test code)`, in a run and in `--check`.
- A case counts only while its proof files are unchanged: the file it breaks, the test file, every `conftest.py`, `test_*.py` and `*_test.py` and every file under a folder named `tests` or `test` below the folder pytest runs in, and `pytest.toml`, `.pytest.toml`, `pytest.ini`, `.pytest.ini`, `pyproject.toml`, `tox.ini`, `setup.cfg`, `setup.py`, `requirements*.txt`, `uv.lock`, `poetry.lock` and `Pipfile.lock` in that folder and at the git top level. The verdict lists them, so the gate needs no Python. A verdict written without the list never counts, and `attest sabotage --changed` runs the case again when any of them changed.

| Line                                                                                                       | Meaning                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `INVALID: <name> (pytest gave no result for the test before the break)`                                    | Collection fails, pytest crashes or stops before the break.                                 |
| `INVALID: <name> (pytest gave no result for the test with the break)`                                      | The break stops collection or crashes pytest.                                               |
| `INVALID: <name> (pytest ran no test named <testName>)`                                                    | The name selects no test.                                                                   |
| `INVALID: <name> (pytest also ran <node id>)`                                                              | The name selects a test that is not the named one, for example a class.                     |
| `INVALID: <name> (pytest skipped the test with the break)`                                                 | The break makes pytest skip or xfail the test.                                              |
| `INVALID: <name> (the test failed on something other than a failed assert, pytest.raises or pytest.warns)` | The break raises, or an `assert` of the project's own code fails.                           |
| `INVALID: <name> (pytest imported <file> from the repository, not from the copy)`                          | The code is installed for editing from the repository, so the break never reached the test. |
| `INVALID: <name> (<python> cannot run pytest)`                                                             | The chosen python has no pytest.                                                            |
| `FLAKY: <name> (failed once, then passed on the same broken code)`                                         | The two broken runs disagree.                                                               |
| `BASELINE FAILED: <name> (pytest: <outcome> before any change)`                                            | The test was skipped or failed on the unbroken code.                                        |

### Kotlin and Java cases

A case whose `test` is a `.kt` or `.java` file needs a `cmd` that runs Gradle and a `testName`:

```json
{
  "file": "app/src/main/java/com/example/Theme.kt",
  "find": "theme + 1",
  "replace": "theme + 2",
  "cmd": [
    "./gradlew",
    ":app:testDebugUnitTest",
    "--rerun",
    "--tests",
    "com.example.ThemeTest"
  ],
  "expect": "ThemeTest > next theme FAILED",
  "test": "app/src/test/java/com/example/ThemeTest.kt",
  "testName": "ThemeTest > next theme"
}
```

attest runs the command in the copy and reads the reports of that run. The case is caught only when the named test passed before the break, failed with it, and the output matches `expect`. Keep `--rerun`, so that Gradle runs the tests and writes a report.

| Line                                                                                         | Meaning                                                                      |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `REFUSED: <name> (a JUnit case needs a cmd that runs Gradle, such as ./gradlew test)`        | The first word of `cmd` is not `gradle`, `gradlew` or a path to one of them. |
| `REFUSED: <name> (a JUnit case needs the name of the test that must fail)`                   | There is no `testName`.                                                      |
| `REFUSED: <name> (a JUnit case runs in the copy, so inPlace does not work)`                  | Remove `inPlace`.                                                            |
| `INVALID: <name> (Gradle gave no result for the test before the break)`, or `with the break` | The build failed, or Gradle wrote no report.                                 |
| `INVALID: <name> (Gradle ran no test named <testName>)`                                      | The name is wrong, or `--tests` leaves the test out.                         |
| `INVALID: <name> (the named test passed, but the Gradle run failed)`                         | The break failed another test, not this one.                                 |
| `INVALID: <name> (Gradle skipped the test with the break)`                                   | A skipped test proves nothing.                                               |

## Device cases

Some cases drive an app, for example Maestro on an iOS simulator or Playwright on a dev server. The app usually loads code from a dev server such as Metro. That server reads the real work tree, not the copy from attest. Thus a break in the copy does not reach the device. The case can show `SURVIVED` for a good test, or `caught` for a reason that is not the break. The break is visible only in files that the command reads itself, for example a script or a Maestro YAML file.

For those cases, set `"inPlace": true`. Then attest breaks the real file, runs `cmd` from the repository root and restores the file.

```json
{
  "name": "pay button hidden from VoiceOver",
  "requirement": "C-4",
  "file": "components/PayButton.tsx",
  "find": "accessible={true}",
  "replace": "accessible={false}",
  "cmd": ["maestro", "test", ".maestro/checkout.yaml"],
  "expect": "Assertion is false",
  "inPlace": true,
  "settleMs": 3000,
  "why": "a VoiceOver user cannot pay"
}
```

Use `inPlace` only for a `cmd` case whose app reads code from the real work tree. All other cases use the copy.

### Safety rules for device cases

**attest does not overwrite your edits.** It edits a file in place only when git tracks the file and the file is clean. If not, attest refuses the case with one of these lines:

| Line                                                                   | Cause                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `INVALID: <name> (<file> has uncommitted changes)`                     | The file has unsaved, staged or untracked changes. Commit or stash them first. |
| `INVALID: <name> (<file> is not tracked by git)`                       | git ignores the file, for example through `.gitignore`.                        |
| `INVALID: <name> (<file> is marked assume-unchanged or skip-worktree)` | git does not show edits to the file, so attest cannot prove that it is clean.  |
| `INVALID: <name> (<file> is not in a git repository)`                  | The file is outside git.                                                       |
| `INVALID: <name> (<file> has other hard links)`                        | The break would also change the other names of the file.                       |

attest asks git about the file by its exact name. attest checks a name with pattern characters, such as `app/[id].tsx`, as a literal name.

**attest keeps a save during the baseline.** attest reads the file and its mode before the baseline run. It reads them again immediately before it writes the break. If the content or the mode changed, attest keeps the new file and prints `INVALID: <name> (<file> changed while the baseline ran)`. A `chmod` alone counts as a change.

**Each case gets its own baseline.** A device case and a copy case with the same `cmd` each run a baseline. One runs in the repository and one runs in the copy.

**The code must match one time.** `ANCHOR MISSING` and `ANCHOR AMBIGUOUS` stop the case before attest changes the file.

**attest keeps a save while the case runs.** Before attest restores the file, it checks that the file contains exactly the broken bytes. If the file changed, attest does not overwrite it. attest stops the run, exits 1 and prints one of these lines:

- `INVALID: <name> (<file> changed while the case ran and still holds the break; compare with git diff -- <file>)`. A formatter or the command changed the file, and the break is still there. Repair the file manually or with git.
- `INVALID: <name> (<file> changed while the case ran)`. Your save replaced the break, and attest keeps your save.

The same rule applies when you stop attest with Ctrl-C, SIGTERM or SIGHUP.

**attest restores the full file.** attest writes back the original bytes, with the same encoding, line endings and mode. It does this after the command passes, fails, crashes or times out. It also does this after Ctrl-C (SIGINT), SIGTERM or SIGHUP, for example when you close the terminal.

- attest writes the bytes to a new file in the same folder. Then it renames the new file over the broken file. A dev server that reads at that time sees the full broken file or the full original file.
- No temporary file stays in the folder.
- If the rename is not possible, for example in a read-only folder, attest writes the original bytes directly into the file. It reports `RESTORE FAILED` only if that also fails.
- If a file already exists at the temporary path, attest does not overwrite or delete it. attest writes the original bytes directly into the file.

**attest matches text that is not ASCII byte for byte.** Text such as `voilà` or `价格无` in `find` or `replace` matches as UTF-8 bytes. A copy case does the same.

**attest proves that the file is back.** After each restore, attest waits half a second, so a process that the command left running can show itself. Then attest compares the file with the original bytes. If they are different, attest prints `RESTORE FAILED: <name> (<file> differs from the original)` and stops the run. No later case runs on a changed tree. attest also checks a restore after Ctrl-C, SIGTERM or SIGHUP, and then exits with code 1. Restore the file with git.

**The limit.** SIGKILL, a crash of Node or a power loss can stop attest before the restore. Then the file can stay broken. Restore it with `git checkout -- <file>`. For this reason, the file must be committed first. attest also cannot see a process that changes the file more than half a second after the restore.

**`settleMs`** is the wait, in milliseconds, between the write of the break and the start of `cmd`. It gives the dev server time to reload. The default is 0. It is permitted only with `inPlace`.

**`--check`** checks `inPlace` and `settleMs`. It does not change a file, run a command or make the work folder. It prints one of these lines:

- `REFUSED: <name> (inPlace needs a cmd)`
- `REFUSED: <name> (settleMs needs inPlace)`
- `REFUSED: <name> (settleMs must be a whole number of milliseconds)`
- `REFUSED: <name> (inPlace must be true or false)`

### Platforms

Device cases run on macOS and Linux only. They need process groups, `setsid`, SIGHUP and a rename that replaces a file in one step. On Windows, attest refuses an `inPlace` case with `REFUSED: <name> (inPlace runs on macOS and Linux only)`. This occurs in a run and in `--check`. The environment variable `ATTEST_PLATFORM` sets the platform, so you can test that refusal on any machine.

Device cases print the same lines as other cases. Do not edit the file while a device case runs. Run device cases one at a time, on a dev server that nobody else uses.
