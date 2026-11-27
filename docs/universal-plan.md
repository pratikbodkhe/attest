# attest: plan to gate any language and test runner

Status: proposal, not started. Line references are to commit `de3224d` (v0.2.0), before the fixes that dropped rsync, made the tree hash cover every tracked file and made the read-only check root-safe; lines may have shifted.

Tags: **[V]** verified by reading or running the code in this review, **[S]** from a web source cited at the end, **[K]** my own background knowledge, not checked in this session, **[I]** inference or design proposal.

## Summary

- The spec model, case generation, gate logic, staleness and vendoring are already language-neutral. The Jest coupling is concentrated in four places: assertion counting, test identity, the forgery guard and waiver check, and the sabotage runner.
- The fastest route to "any runner" is an **ingest tier** that reads JUnit XML (then CTRF and `go test -json`) after the run. That is how Codecov, Trunk and Launchable cover arbitrary runners [S].
- JUnit XML usually carries no assertion count, and several ecosystems (Go, Rust, JUnit 5) have no such counter at all [K]. So "at least one assertion" cannot be the universal proof. The universal substitute is **kill evidence**: a sabotage case or an imported mutation result showing the named test fails on broken code.
- Recommended distribution: keep the Node core through the contract work, ship compiled single binaries as a stopgap, and port the core to Go once the contract is stable. The existing 303 black-box CLI tests can serve as the conformance suite for a port.
- Estimated effort: about 9 to 11 person-weeks (phases 0 and 1) to reach ingest coverage for every listed runner; about 26 to 31 person-weeks (130 to 156 person-days) for everything below.

## 1. What is neutral and what is coupled today

| Area | File:line | State | What must change |
|---|---|---|---|
| Spec schema, EARS check, case generation, covering arrays | `core/spec.mjs:7-154` | Neutral [V] | Nothing. `routeTo` accepting only `owner`/`fable` (`core/spec.mjs:173`) is project-specific |
| Gate verdict logic, waiver share, merge mode | `core/gate.mjs:21-154` | Neutral [V] | Message `NO RECEIPTS: run npm test first` (`core/gate.mjs:188`) and `run npm test` (`core/proof.mjs:184`) name npm |
| Event collection for non-Jest adapters | `core/collect.mjs:6-59` | Neutral, already the right seam [V] | Treats a missing count as zero (`assertions: event.assertions ?? 0`, line 39); requires `names` array and `sha1`; keys receipts with the OS path separator (line 32) |
| Receipts store, tree hash | `core/receipts.cjs:34-55,82-91` | Neutral mechanism [V] | Default extension list is JS-only (`core/receipts.cjs:13-16`); now replaced by "every tracked file" |
| Test reference parsing and lookup | `core/proof.mjs:40-68` | Coupled [V] | A ref is "a Jest ref" if it contains ` > `; the first segment must be a file path; matching is by ancestor titles. No notion of package, class or parametrised instance |
| "Checked something" rule | `core/proof.mjs:66` | Coupled [V] | `assertions === 0` is a hard failure; there is no "unknown" |
| Assertion counting | `adapters/jest/setup.js:25,32,54-56` | Jest-only [V] | Uses jest-circus event handlers and `expect.getState().assertionCalls`. `node:assert` already reads as zero (verified earlier) |
| Layer recorders | `adapters/jest/setup.js:18-23` | Jest-only [V] | `globalThis.__recordReceipt` inside the test window |
| Property-test layer | `adapters/jest/setup.js:63-94` | Jest + fast-check only [V] | `jest.doMock` wrapper |
| Forgery guard | `core/proof.mjs:82,99` | JS-only [V] | Scans only `.js/.ts/.jsx/.tsx/.mjs/.cjs` files for two literal strings |
| Waiver selector check | `core/proof.mjs:6-10,151-155` | JS/TS-only [V] | Regex for `export const/function/type ...` and JS string/comment stripping |
| File proofs | `core/proof.mjs:12-31`, `core/config.mjs:8` | Two hard-coded kinds [V] | `maestro` and `pgtap` only |
| Sabotage: find/replace, anchors, copy, verdict lines | `core/sabotage.mjs:167-189,504-569` | Neutral [V] | Nothing |
| Sabotage: `cmd` + `expect` path | `core/sabotage.mjs:226-228,287-292` | Neutral, already works for any runner [V] | Needs no shell; crash vs assertion is decided only by the user's regex |
| Sabotage: default runner | `core/sabotage.mjs:230-262,269-282` | Jest-only [V] | Locates `jest/bin/jest.js`, parses Jest JSON, and recognises assertions by Jest matcher fields and Testing Library messages |
| Sabotage: map validation | `core/sabotage.mjs:48-77` | JS-only [V] | Finds test titles with an `it(` / `test(` regex |
| Sabotage: process and copy handling | `core/sabotage.mjs:191-195,346-366` | POSIX-only [V] | Negative-pid group kill, `rsync`, symlinked `node_modules` |
| Vendoring | `core/vendor.mjs`, `cli.mjs:56` | Neutral but Node-shaped [V] | Vendors source files; requires Node 22 (`package.json`) |
| Platform | `README.md:224` | macOS and Linux only, stated [V] | See section 5 |

## 2. Runner-neutral receipt contract (v1)

Target architecture:

```mermaid
flowchart LR
  subgraph Runners["Any test runner"]
    R1["pytest / go test / cargo nextest /<br/>Gradle / Maven / RSpec / PHPUnit /<br/>dotnet test / XCTest / vitest /<br/>node:test / Playwright / Jest"]
  end
  subgraph TierA["Tier A: ingest, no plugin"]
    J["JUnit XML"]
    C["CTRF JSON"]
    G["go test -json"]
    T["TAP, TRX, xcresult,<br/>Bazel BEP (later)"]
  end
  subgraph TierB["Tier B: native plugin"]
    P["pytest plugin, vitest/Jest setup,<br/>JUnit 5 extension, RSpec formatter, ..."]
  end
  R1 --> J & C & G & T
  R1 --> P
  J & C & G & T --> ING["attest ingest<br/>(format parsers)"]
  P --> EV["receipt events v1<br/>.receipts/events/*.jsonl"]
  ING --> EV
  WRAP["attest run -- &lt;test command&gt;<br/>tree hash before and after"] --> R1
  EV --> COL["collect + schema check"]
  COL --> RC["receipts.json v1"]
  MUT["Mutation reports:<br/>Stryker, PIT, cargo-mutants,<br/>mutmut, gremlins, Infection"] --> KILL["kill evidence"]
  SAB["sabotage find/replace"] --> KILL
  RC --> GATE["gate"]
  KILL --> GATE
  SPEC["spec/features/*.json"] --> GATE
```

One JSON line per finished test [I]:

```json
{
  "v": 1,
  "unit": "tests/test_price.py",
  "unitKind": "file",
  "sha1": "<sha1 of the unit when the test ran>",
  "names": ["TestPrice", "test_tax"],
  "param": "eur",
  "status": "passed",
  "failing": false,
  "assertions": 3,
  "assertionSource": "runtime",
  "layers": ["database"],
  "durationMs": 12,
  "runner": {"name": "pytest", "version": "8.3.2", "adapter": "attest-pytest/0.1.0", "tier": "B"},
  "runId": "<id shared by every event of one run>",
  "tree": "<tree hash at run start>"
}
```

| Field | Required | Notes |
|---|---|---|
| `v` | yes | Schema version. Events without it are read as v0 (today's shape) so existing Jest projects keep working |
| `unit`, `unitKind` | yes | Repo-relative, always `/` separators. `file`, `package` (Go directory, Rust crate) or `class` (resolved to a file). See section 4 |
| `sha1` | yes for Tier B | Tier A formats do not carry it; `attest run` supplies it (below) |
| `names`, `param` | yes / optional | Hierarchy as a list, parameter instance split out |
| `status` | yes | Today's six values. CTRF's `other` maps to `failed` [I] |
| `assertions` | yes | Integer, or `null` for unknown |
| `assertionSource` | yes | `runtime` (plugin counted), `report` (the runner's report had a count), `none` |
| `layers` | yes | `[]` when not recorded |
| `durationMs`, `runner`, `runId`, `tree` | yes | Provenance and staleness |

Publish the contract as a JSON Schema with a `attest adapter-check <events>` command, so third parties can write adapters without reading core.

### When a runner cannot report assertions

- JUnit XML has no official specification, and `assertions` on a test case is an optional attribute that some dialects carry and Ant-style output forbids [S]. PHPUnit writes it per test case [S].
- Go, Rust and JUnit 5 have no assertion counter to report [K]. pytest can only count through an experimental hook that must be switched on in the ini file [S].

Proposed rule, set per project in `attest.json` as `assertionEvidence` [I]:

| Evidence for the named test | Verdict |
|---|---|
| `assertions >= 1` | Proven, as today |
| `assertions == 0` | `NO ASSERTION`, as today |
| `assertions == null`, and a sabotage case or mutation report shows this test fails on broken code | Proven by kill |
| `assertions == null`, no kill evidence, mode `strict` (default under `--merge`) | `UNVERIFIED <feature> <id> <ref>: no assertion count and no sabotage case` , fails |
| `assertions == null`, no kill evidence, mode `warn` (default without `--merge`) | Passes with a note, counted separately in `--json` as `unverified` |

This is stricter than today in one respect and that is intended: in my earlier run, a Jest test containing only `expect(true).toBe(true)` passed the gate. Kill evidence closes that for every language, including Jest.

### Staleness for ingested reports

A report file has no link to the tree it ran on. Add `attest run -- <command>` [I]: record the tree hash, run the command, ingest the configured report paths, and refuse (`STALE RUN`) if the tree hash changed during the run. Reports ingested without the wrapper get `sha1` computed at ingest time and are marked `provenance: "post-hoc"`, which `--merge` rejects.

### Layers without a plugin

Two neutral channels [I]:

1. A per-test property in the report. The common JUnit dialect documents properties on suites and cases [S].
2. A stdout marker line, `##attest[layer=database]`, captured from per-test output (JUnit `system-out`, `go test -json` output events).

Both are as forgeable as today's recorder; layers from Tier A must be opt-in per path, as `collectLayers` already is (`core/collect.mjs:40-42`).

## 3. Adapter tiers and order

**Tier A (ingest only).** Parsers inside attest; the user only switches on a report flag.

| Order | Format | Why |
|---|---|---|
| 1 | JUnit XML | Covers every listed runner at once. Codecov accepts only JUnit XML; Launchable expects it; Trunk accepts it alongside Bazel BEP and xcresult [S]. Must tolerate dialects: Launchable notes pytest's xunit2 output omits file paths [S] |
| 2 | `go test -json` | Built into the toolchain; newline-separated events with `Action`, `Package`, `Test` [S]. No plugin needed, so Go gets structured data for free |
| 3 | CTRF | Small JSON schema (`name`, `status`, `duration` required) with reporters for Playwright, Cypress, pytest, .NET and others [S]. Cheap to add once the JUnit path exists |
| 4 | TAP, TRX, xcresult, Bazel BEP | Demand-driven. BEP `TestResult` events point at `test.xml` files, so BEP support is mostly "find the JUnit files" [S] |

OpenTelemetry's test attributes exist but are all in Development stability [S]; not a target yet. Allure was not researched in this session.

**Tier B (native plugin).** Gives runtime assertion counts where the runner allows, layer recorders inside the test window, per-unit `sha1`, and overlap detection.

| Order | Plugin | Why this position |
|---|---|---|
| 1 | vitest, node:test | Closest to the existing Jest adapter; mostly reuse [I] |
| 2 | pytest | Largest share of agent-written code alongside TypeScript [K]; hook API is rich, assertion count available via the experimental pass hook [S] |
| 3 | Go helper package | No plugin model; a small `attesttest` helper for layers plus the `-json` parser [I] |
| 4 | JUnit 5 extension (covers Gradle and Maven) | Large installed base; layers via extension, no assertion count [K] |
| 5 | RSpec formatter, PHPUnit extension | PHPUnit already reports counts in its XML [S]; minitest counts assertions natively, RSpec does not [K] |
| 6 | cargo nextest, .NET, XCTest, Playwright | Tier A is adequate first. nextest writes Jenkins-style JUnit from a profile setting [S] |

## 4. Test identity

Keep the current spec syntax, `"<unit> > <name> > <name>"`, and define how each runner's native id maps onto `unit` + `names` + `param` [I]:

| Runner | Native id | `unit` | `names` | `param` |
|---|---|---|---|---|
| Jest, vitest, node:test | file + describe titles + title | file | titles | printed table value |
| pytest | `tests/test_a.py::TestX::test_y[eur]` | file | `TestX`, `test_y` | `eur` |
| Go | package + `TestTax/zero_price` [S] | package directory | `TestTax`, `zero_price` | none (subtests are names) |
| Rust | `crate::price::tests::adds_tax` | crate source directory | module path, function | none |
| JUnit 5, TestNG | `com.x.PriceTest#addsTax(int)[2]` | file resolved from class name | class, method | index or display name |
| RSpec | `./spec/price_spec.rb[1:2]` + description | file | group descriptions, example | none |
| PHPUnit | `PriceTest::testTax with data set "eur"` | file | class, method | data set name |
| .NET | `Ns.PriceTests.AddsTax(amount: 0)` | file resolved from class name | class, method | argument text |
| XCTest | `Target/PriceTests/testTax` | file resolved from class name | class, method | none |
| Playwright | file + describe titles + title + project | file | titles | project name |

Rules:

- **Unit hashing.** For `package` units the `sha1` is the hash of all test files in that directory, so a ref goes stale when any of them changes.
- **Class resolution.** When a report gives only a class name, the adapter searches tracked files for exactly one match; zero or several is `MISSING TEST` or `AMBIGUOUS TEST`, reusing today's verdicts (`core/proof.mjs:63`).
- **Parametrised tests.** A ref without a parameter means every instance must pass and at least one must exist. A ref with `[eur]` names one instance. This replaces the Jest-specific `%s` handling in `core/sabotage.mjs:64-76`.
- **Optional scheme prefix**, `go:./pkg/price > TestTax`, only for repos with two runners sharing a path.

## 5. Distribution and Windows

| Option | User needs Node? | Size and build | Fit |
|---|---|---|---|
| Stay on Node, publish to npm | Yes | Nothing new | Fine for JS teams; blocks Python, Go, JVM users |
| Compile the existing JS to one executable (Bun, Deno or Node's single-executable feature) | No | Large binaries, tens of MB; one build per OS and CPU [K] | Good stopgap: no rewrite, same code |
| Port the core to Go | No | Small static binaries, simple cross-compilation [K] | Best long-term fit for a CLI that parses XML/JSON and spawns processes |
| Port the core to Rust | No | Same benefits, slower to write [K] | No advantage over Go for this workload |

Recommendation [I]: compile the current JS for the first universal release, and port to Go only after the v1 contract has survived three adapters. The port is tractable because the core is about 1,900 lines with zero dependencies, and the test suite drives the CLI as a subprocess and asserts exact output lines (which is why in-process coverage read 0% in my run) [V]. Those tests can be pointed at any binary.

Effect on `sync` and `doctor`:

- Vendoring source into `tools/attest/` stops making sense for a binary. Replace with a committed `attest.lock` holding version and per-platform sha256, plus a small bootstrap script that downloads and verifies.
- `doctor` verifies the running binary against the lock. Keeping the pin in CI configuration as well also addresses my earlier finding that `tools/attest/VERSION` can be re-hashed by whoever edits the files (`core/vendor.mjs:49-67`).
- Native plugins ship through each ecosystem's registry (PyPI, npm, Maven Central, RubyGems, NuGet). `doctor` checks the plugin's reported contract version against the binary's.
- The Claude skill and agent files keep being copied by `sync`; their text needs the Jest and npm wording removed.

Windows work items [V for the code locations, I for the fixes]:

| Problem | Where | Fix |
|---|---|---|
| Receipt keys use the OS separator | `core/collect.mjs:32`, `core/proof.mjs:48` | Normalise to `/` at every boundary |
| Process-group kill by negative pid | `core/sabotage.mjs:191-195` | Job objects or `taskkill /T` |
| `rsync` | `core/sabotage.mjs:346-358` | Done: Node copy, no rsync |
| Symlinked `node_modules` in the sabotage copy | `core/sabotage.mjs:363-366` | Junction on Windows; generalise to a configurable list of dependency folders (`.venv`, `target`, `vendor`) |
| Line endings change file hashes between checkouts | `core/receipts.cjs:34-55` | Hash git blob ids for tracked clean files, bytes only for modified ones |
| Write-permission probe | `core/vendor.mjs:149-153` | Fixed for root (mode bits); verify on NTFS |
| Vendored-path check | `cli.mjs:56` | Goes away with the lock file |

## 6. Sabotage across languages

Keep find/replace as the core; it is already language-neutral.

1. **Runner templates** in `attest.json` so a case needs only `test` and `testName` in any language [I]:
   `"runners": {"pytest": {"single": ["pytest", "{unit}::{name}", "--junitxml={report}"], "report": "junit"}}`
   attest runs the template in the copy and reads the report through the Tier A parser.
2. **Assertion vs crash, neutrally.** Where the report distinguishes a failed check from an error (JUnit-style `failure` vs `error` elements [K]), use that in place of the Jest matcher heuristics in `core/sabotage.mjs:269-282`. For Go, treat `panic:` in the test's output as a crash. Keep `expect` as the override.
3. **Map validation** uses a dry listing from the runner (`pytest --collect-only`, `go test -list`, and equivalents [K]) instead of the `it(` regex at `core/sabotage.mjs:48-55`.
4. **Optional mutation-tool import** as a second source of kill evidence: `attest mutants import <report>`.

| Language | Tool | Notes |
|---|---|---|
| JS/TS, .NET, Scala | Stryker | One platform across those ecosystems [S] |
| JVM | PIT | Works on bytecode; the standard Java tool [S] |
| Python | mutmut | Works with pytest [S] |
| Rust | cargo-mutants | Integrates with `cargo test` [S] |
| Go | gremlins | Maintained; aimed at small and medium modules. go-mutesting's main fork is stale [S] |
| PHP | Infection | Most widely used in PHP [S] |
| Ruby | mutant | [S] |
| Swift | muter | Use the `muter-mutation-testing` organisation's repo [S] |

The import needs "which test killed which mutant" to count as evidence for a named test. Whether each tool's report carries that was not checked; where it does not, the import can only give file-level evidence and curated sabotage cases remain necessary [I].

## 7. Roadmap, matrix, risks, validation

```mermaid
gantt
  title Universal attest (after the "Now" fixes land)
  dateFormat YYYY-MM-DD
  axisFormat %b %d
  section Phase 0 Contract
  Receipt schema v1, adapter-check, null assertions   :p0a, 2026-12-21, 8d
  Test identity model and ref resolver                :p0b, 2026-12-24, 8d
  attest run wrapper, post-hoc provenance             :p0c, 2027-01-04, 5d
  section Phase 1 Ingest
  JUnit XML parser with dialect fixtures              :p1a, 2027-01-11, 10d
  go test -json and CTRF parsers                      :p1b, 2027-01-21, 6d
  UNVERIFIED verdict wired to kill evidence           :p1c, 2027-01-25, 6d
  Sabotage runner templates, neutral crash rule       :p1d, 2027-01-29, 8d
  Fixture repos and CI matrix, 6 languages            :p1e, 2027-01-18, 15d
  section Phase 2 Native and Windows
  vitest and node test plugins                        :p2a, 2027-02-10, 5d
  pytest plugin                                       :p2b, 2027-02-15, 8d
  Go helper package                                   :p2c, 2027-02-23, 5d
  Windows support                                     :p2d, 2027-02-15, 12d
  Compiled binaries, attest.lock, new doctor          :p2e, 2027-03-01, 8d
  section Phase 3 Breadth
  JUnit 5 extension                                   :p3a, 2027-03-11, 8d
  RSpec, PHPUnit, .NET, XCTest, Playwright            :p3b, 2027-03-19, 20d
  Mutation report import, 4 tools                     :p3c, 2027-03-19, 12d
  Go port of core against the CLI test suite          :p3d, 2027-04-12, 20d
```

| Phase | Deliverable | Effort (person-days) |
|---|---|---|
| 0 | Schema v1, identity model, `attest run` | 15 to 18 |
| 1 | JUnit, Go JSON, CTRF ingest; `UNVERIFIED`; neutral sabotage runner; fixtures | 30 to 35 |
| 2 | vitest/node:test, pytest, Go helper; Windows; binaries and lock file | 30 to 38 |
| 3 | JUnit 5, remaining plugins, mutation import, Go port | 55 to 65 |

Compatibility matrix after Phase 3 [I, except where marked]:

| Runner | Tier A source | Tier B plugin | Assertion count | Layers | Sabotage / mutation tool |
|---|---|---|---|---|---|
| Jest | JUnit via reporter | Exists today [V] | Runtime [V] | Recorder [V] | find/replace; Stryker |
| vitest | Built-in JUnit reporter [K] | Phase 2 | Runtime | Recorder | find/replace; Stryker |
| node:test | Built-in JUnit reporter [K] | Phase 2 | Unknown without wrapping `assert` | Recorder | find/replace; Stryker |
| Playwright | JUnit or CTRF [S] | Phase 3 | Runtime (`expect`) | Recorder | find/replace |
| pytest | `--junitxml` [S] | Phase 2 | Runtime, via experimental hook [S] | Fixture or marker | find/replace; mutmut |
| go test | `-json` [S] | Helper package | Unknown; kill evidence required | Helper or stdout marker | find/replace; gremlins |
| cargo test / nextest | nextest JUnit [S] | Later | Unknown; kill evidence required | Stdout marker | find/replace; cargo-mutants |
| JUnit 5 (Gradle, Maven) | Surefire/Gradle XML [K] | Phase 3 | Unknown; kill evidence required | Extension | find/replace; PIT |
| RSpec | JUnit formatter gem [K] | Phase 3 | Runtime, by hooking expectations | Formatter metadata | find/replace; mutant |
| PHPUnit | JUnit log | Phase 3 | From the report [S] | Extension | find/replace; Infection |
| .NET (xUnit, NUnit, MSTest) | JUnit logger, TRX, or CTRF [S] | Phase 3 | Unknown; kill evidence required | Attribute or output marker | find/replace; Stryker.NET |
| XCTest | xcresult or `swift test` xunit output [S] | Phase 3 | Unknown; kill evidence required | Output marker | find/replace; muter |

### Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| JUnit dialect drift breaks identity (missing file paths, differing class and name fields) | High | Dialect fixtures from real runners in CI; `attest adapter-check` with clear errors; per-runner hints in config |
| Kill-evidence requirement is too heavy and teams set `warn` everywhere | Medium | Make `sabotage --changed` fast per language; accept imported mutation reports; report the `unverified` count prominently in `--json` |
| Tier A reports are plain files an agent can write | High | Same weakness as today's `receipts.json`; depends on the separate signed-receipts work. `attest run` narrows it only slightly |
| Maintaining about ten plugins across registries | High | Tier A first; build Tier B only where a fixture shows a concrete gain; keep each plugin under 200 lines and contract-tested |
| Experimental or unstable runner hooks change (pytest assertion-pass hook) | Medium | Fall back to `assertions: null` automatically; pin tested runner versions in the matrix |
| A Go port diverges from the JS behaviour | Medium | Port only after contract freeze; run the full CLI suite against both until JS is retired |
| Windows process and path semantics | Medium | Windows runner in CI from Phase 2; no feature marked supported without it |
| Scope: this competes with the trust-root fixes from the earlier review | Medium | Do the trust-root work first or in parallel; universality without it spreads an unverified gate to more languages |

### Validation per adapter

One fixture repo per runner, each implementing the same tiny "prices" feature with the same eight tests:

| Fixture test | Expected gate line (identical for every runner) |
|---|---|
| Real check | covered |
| Check that cannot fail | covered where a count exists; `UNVERIFIED` or `SURVIVED` under kill evidence |
| No check at all | `NO ASSERTION` where a count exists; `UNVERIFIED` otherwise |
| Skipped | `SKIPPED TEST` |
| Failing | `FAILED TEST` |
| Parametrised, three instances | one ref covers all three; a named instance resolves |
| Two tests with the same name | `AMBIGUOUS TEST` |
| Unit edited after the run | `NOT RUN` |

Plus three sabotage cases per fixture (caught, survived, crash) and one layer recorded and one layer forged.

- CI matrix: each fixture on Linux, macOS and Windows, on the oldest and newest supported runner version.
- Pass criterion: byte-identical gate output to the golden file for that runner's capability row, and every emitted event validates against the v1 schema.
- Dialect corpus: at least three real-world JUnit XML samples per runner, checked in as parser fixtures.
- Release rule: a runner is listed as supported only when its fixture is green on all three operating systems.

## What is verified and what is not

- **Verified [V]:** every file:line statement about the current code; that the test suite is black-box over the CLI; that `node:assert` reads as zero assertions and a vacuous `expect` passes (earlier experiments).
- **From sources [S]:** format and tool facts cited below.
- **Not verified:** everything tagged [K] (built-in JUnit reporters, binary sizes, which frameworks count assertions, failure vs error conventions); all effort estimates; whether mutation reports expose per-test kill data; Allure and TAP details. No adapter was prototyped.

## Sources

- JUnit XML: [testmoapp/junitxml](https://github.com/testmoapp/junitxml); [PHPUnit logging](https://phpunit.de/manual/6.5/en/logging.html)
- CTRF: [ctrf-io/ctrf](https://github.com/ctrf-io/ctrf); [ctrf-io reporters](https://github.com/ctrf-io); [pytest-json-ctrf](https://pypi.org/project/pytest-json-ctrf)
- Go: [cmd/test2json](https://pkg.go.dev/cmd/test2json)
- Rust: [nextest JUnit support](https://nexte.st/book/junit); [Trunk Rust guide](https://docs.trunk.io/flaky-tests/get-started/frameworks/rust)
- pytest: [assertion docs](https://docs.pytest.org/en/8.3.x/how-to/assert.html); [`_pytest.assertion` source](https://docs.pytest.org/en/8.0.x/_modules/_pytest/assertion.html)
- Ingestion services: [Codecov Test Analytics](https://docs.codecov.com/docs/test-analytics); [Launchable JUnit conversion](https://help.launchableinc.com/sending-data-to-launchable/using-the-launchable-cli/recording-test-results-with-the-launchable-cli/converting-test-reports-to-junit-format/); [Trunk uploader](https://docs.trunk.io/flaky-tests/uploader); [Trunk Bazel BEP](https://docs.trunk.io/changelog/2025-01-14-flaky-tests-support-for-bazel-build-event-protocol)
- Bazel: [Build Event Protocol](https://bazel.build/remote/bep)
- OpenTelemetry: [test attribute registry](https://opentelemetry.io/docs/specs/semconv/registry/attributes/test)
- Mutation tools: [How do Java mutation tools differ (CACM)](https://cacm.acm.org/magazines/2022/12/266928-how-do-java-mutation-tools-differ); [gremlins](https://redirect.github.com/go-gremlins/gremlins); [muter](https://github.com/muter-mutation-testing/muter); [Stryker incremental docs](https://stryker-mutator.io/docs/stryker-js/incremental/)
