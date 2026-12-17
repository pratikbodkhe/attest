# Adapters

attest has two parts:

- **The core** is a command-line tool that reads specs, receipts and reports. It does not depend on a language or an AI agent.
- **The adapters** connect a test runner or an agent to the core.

## Support

| Area | Supported now | Planned |
|---|---|---|
| Test runners | Jest, Swift Testing (`attest run -- swift test`), pytest (`attest run -- pytest`) and Gradle (`attest run -- ./gradlew <test task>`), with the built-in adapters. Any runner that writes [receipt events](#adapter-contract). | A reader for JUnit XML reports from go test, cargo, Maven, RSpec, PHPUnit and dotnet test. |
| Languages | Any language for specs, the gate, and `sabotage` with `cmd`. Receipts for Kotlin and Java tests through the JUnit XML reports of Gradle. | Receipts for any language, through JUnit XML. |
| AI agents | Claude Code: the test-judge and test-architect agents, the spec-grill and work skills, the guard hook and the stop hook. Any agent: `attest next --json`, the [Agent Skills](https://agentskills.io) installed once on the machine and an [`AGENTS.md` section](getting-started.md#the-agentsmd-section). | Plugins for other agents. |
| CI | Any CI that runs a command and reads its exit code. | |
| Operating systems | macOS and Linux | Windows |

Some runners, such as `go test`, Swift Testing and Gradle, do not count passing checks. For those runners, attest accepts a caught sabotage case as proof that a test checks something. [The plan for any language](https://github.com/pratikbodkhe/attest/blob/main/docs/design/universal-plan.md) describes this work.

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

## The pytest adapter

`attest run -- pytest [options]` and `attest run -- python -m pytest [options]` run pytest in the current folder and write one receipt for each test function, each parameter set its own receipt, to `.receipts/receipts.json` at the git top level. Pytest shows its own output and the run exits the way pytest exits.

- `adapters/pytest/attest_pytest_plugin.py` is the plugin attest loads with `-p`. It writes one JSON line for each event of the session (start, report, end, collection error, how the session ended) into a private temporary folder. It decides nothing about proof: code in `core/pytest.mjs` reads the lines and writes the receipts. The plugin runs on Python 3.8 and newer, with pytest 8.0 or newer. An older pytest gives `attest run needs pytest 8.0 or newer. This is pytest <version>.` and runs no test.
- attest sets `-p attest_pytest_plugin` and `-o enable_assertion_pass_hook=true` before your options, and puts its own folder first in `PYTHONPATH`. They win over the same options in `PYTEST_ADDOPTS`, `addopts` and `-o addopts=...`. attest refuses an option that would change them: `-p no:attest_pytest_plugin`, `-o enable_assertion_pass_hook=...`, `--assert=plain` and `-p no:assertion`. It also refuses options that list instead of run (`--collect-only`, `--fixtures`, `--markers`, `--setup-plan`, `--setup-only`, `-h`, `-V`) and `-f` or `--looponfail`.
- In an activated virtual environment (`VIRTUAL_ENV`) that has no `pytest` program of its own but can import pytest, a bare `pytest` runs as that environment's `python -m pytest`, the python the sabotage runner uses, so editable installs resolve the same way in both.
- The count of checks is the number of times an `assert` passed in the call phase of the test, in the modules pytest rewrites (test modules, `conftest.py`, modules registered with `pytest.register_assert_rewrite`), run by the thread that runs the test. A fixture, `setup_method`, a unittest assert method, `pytest.raises`, `pytest.warns`, `assert True`, an assert of a tuple and `assert x or True` count nothing. A passing test with a count above 0 needs no sabotage case. A passing test with 0, or with no count because assert rewriting is off, counts as proven only when a [sabotage case](sabotage.md#pytest-cases) caught on the current code and test names it.
- The run sets `PYTHONPYCACHEPREFIX` to a new folder, so it never reads a rewritten module cached by another run and never writes a `__pycache__` into the project. The report and the bytecode live in two new folders of mode 0700 in the system temporary folder, outside the repository, and both are removed when the run ends.
- Only `Function` items from `.py` files get a receipt, `unittest.TestCase` methods included. A doctest, an item from a `.txt` or `.yaml` file and an item a plugin makes run and show in pytest's output, and count as no test. A file that pytest skips as a whole (`pytest.importorskip` or `pytest.skip(allow_module_level=True)`) is recorded as skipped, and the gate says so for each ref into it.
- A test is the same test across runs by its file, classes and name, never its line. A run with no path, node id, `-k`, `-m`, `--deselect`, `--ignore`, `--lf`, `--sw`, `-x`, `--maxfail` or `--pyargs`, where no collected test was taken out, is a whole run: it replaces every receipt of the test files it ran and drops the receipts of test files that no longer exist. Every other run is partial and keeps the receipts of the tests it left out while their test file and the tree are unchanged and the same attest version and pin wrote them. This holds however the option reaches pytest, also through `PYTEST_ADDOPTS`, `addopts` or a `conftest.py` that removes tests.
- A test is failed when any report of it failed or had an outcome other than passed, failed or skipped, such as a rerun. `failure` is `check` when every failure was a failed `assert` (or `pytest.raises` or `pytest.warns` that did not see its error) in the call phase whose innermost frame is in test code or outside the repository, and `other` otherwise, so an `assert` in the code of the project that breaks gives `other`. A test marked xfail follows the reports pytest sent: `skipped` with `xfail` true, and `failed` when pytest reports it failed (a strict xpass, `--runxfail`).
- pytest-xdist, pytest-rerunfailures and pytest-timeout work: the receipts of `-n 2` equal those of one process. The plugin records only the session it was started in and the xdist workers of that session, so a test that runs pytest itself adds nothing to the run.
- A spec names a test as `<test file> > <class> > ... > <test>`: every class from the outermost in, and the test as pytest prints it, with its parameter id in brackets. A name without brackets also names every parameter set of that function.

The run ends with at most one line of its own: `attest run: stopped. No receipts written.`, `attest run cannot run with <option> switched on. Remove it from the command, PYTEST_ADDOPTS or the pytest config.`, `attest run needs pytest 8.0 or newer. This is pytest <version>.`, `attest run: pytest stopped before any test ran. Its output above says why.`, `STALE RUN`, `UNREADABLE RUN`, `attest run: pytest hit an internal error. Its output above says why.`, `attest run: pytest could not collect <path>. Its output above says why.`, `attest run: pytest stopped before the run ended. Its output above says why.`, `attest run: no pytest test ran`, `attest run: could not write .receipts/receipts.json: <reason>` or `attest run: pytest could not count asserts in this run (assertion rewriting is off), so each passing test needs a caught sabotage case.` A run that ends with one of the first nine writes no receipts.

## The Gradle adapter

`attest run -- ./gradlew <test task> [options]` runs Gradle, then reads the JUnit XML reports that Gradle wrote in this run. It writes one receipt for each test case to `.receipts/receipts.json` at the git top level. Gradle shows its own output, and the run exits the way Gradle exits. `gradle` works in place of `./gradlew`.

- attest reads the reports under `<module>/build/test-results/`. A module is a folder with a tracked `build.gradle` or `build.gradle.kts`. attest reads only `TEST-*.xml` files that are new or changed since Gradle started, never a report from an earlier run. If Gradle reports the test task as UP-TO-DATE, it writes no report: add `--rerun`.
- The `classname` of a test case gives its test file: `<module>/src/<source set>/<java or kotlin>/<package path>/<outermost class>.kt` (or `.java`), in the module whose build folder holds the report. A class without exactly one such tracked file gets no receipt, and the run prints `attest run: no test file in a source set for <classname>, so its tests get no receipt`.
- A receipt has the classes from the outermost in (`Outer$Inner` gives `Outer`, `Inner`), the name of the test case, the outcome and `assertions: null`. attest removes the `()` that JUnit 5 and Robolectric add at the end of a name. JUnit XML has no count of checks, and attest never makes one.
- A `failure` or `error` element gives `failed`, and `skipped` gives `skipped`. A test case in two reports, such as the debug and the release unit tests, keeps the worse outcome.
- A spec names a test as `<test file> > <class> > ... > <test>`, with the test as JUnit prints it. A name without `[...]` also names each parameter set of that test.
- A test that passed counts as proven only when a [sabotage case with `cmd`](sabotage.md) caught on the current code and test names it: set `cmd` to the Gradle run, for example `["./gradlew", ":app:testDebugUnitTest", "--rerun"]`, `test` to the test file and `testName` to `<class> > <test>`. attest runs that Gradle command itself, without a shell, and reads its reports: the case is caught only when the named test passed before the break and failed with it. Without that case the gate prints `UNVERIFIED`, and `gate --merge` fails. Let `expect` match the line where Gradle names the failed test, so that the case shows that this test failed.
- A run without `--tests` replaces all receipts of each test file in its reports, so a test that did not run, for example because its class did not start, keeps no old pass. A run with `--tests` keeps the receipts of the tests it left out while their test file and the tree are unchanged and the same attest version and pin wrote them.
- attest refuses `-a` and `--no-rebuild`, because the tests could then run a build of older code. A test task that Gradle takes from the build cache gives receipts as if it ran, because the cache key holds its inputs.
- A class gets no receipt when its file name differs from the class, or when its folder leaves out the package path. The run prints a line for each such class.

The run ends with at most one line of its own, or one line for each class without a test file: `attest run: Gradle wrote no JUnit XML report in this run. If its test task was UP-TO-DATE, run it again with --rerun.`, `STALE RUN`, `UNREADABLE RUN: <report> is not JUnit XML` (also for a report that is cut off), `UNREADABLE RUN: <report> cannot be read`, `attest run: could not start <command>.` with the reason, `UNREADABLE RUN: <report> has a testcase without a classname or a name`, `attest run cannot use <option>, because the tests could run a build of older code. Remove <option>.` or `attest run: could not write .receipts/receipts.json: <reason>`. A run whose reports name no class with a test file writes no receipts and exits 1. A run that ends with one of these lines writes no receipts.

## Requirements

- Receipts need a git repository, because the tree hash comes from `git ls-files`. Outside a repository, `collect`, the reporter and the gate print `INVALID <root>: not a git repository`.
- The forgery guard checks each file that has an entry in `receipts.json`, in addition to the guard roots.
- attest runs on macOS and Linux, with Node 22 or newer and git. It runs tests as root or as another user.
- attest refuses unknown keys in `attest.json` with `INVALID attest.json: unknown key <path>`.

Adapters for Playwright, Vitest, XCTest and node:test, a JUnit XML reader for runners other than Gradle, and Windows support are not available yet.
