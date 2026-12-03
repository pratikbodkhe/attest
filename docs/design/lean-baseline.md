# Lean baseline (ATT-031)

Measured on 2026-12-04 on `origin/main` at `92e8fc5`, with PR #8 (Swift Testing, merged) and PR #11 (pytest, `origin/feat/pytest-adapter` at `df5c29f`) as the corpus. This page holds numbers only. Nothing in attest changed. Tokens are estimated as bytes / 4.

The measuring script is a single Rust cargo script (`measure.rs`, modes `static`, `width`, `runtime`, `perfile`). It reads the PR file lists with `gh pr view N --json files` and the file bodies with `git show`.

## What a feature PR carries

| Lines added | PR #8 Swift Testing | PR #11 pytest |
|---|---:|---:|
| Product code (`core/`, `adapters/`, `cli.mjs`) | 1063 | 1657 |
| Spec (`spec/features/`) | 515 | 772 |
| Approval copy (`spec/approvals/`) | 270 | 436 |
| Grill findings (`spec/grill/`) | 992 | 0 |
| Intent | 15 | 9 |
| Sabotage map (`sabotage/`) | 0 | 991 |
| Test files (`test/*.test.js`) | 4735 | 6553 |
| Test support (`test/support/`) | 446 | 588 |
| Fixtures (`test/fixtures/`) | 529 | 53 |
| Docs | 58 | 52 |
| **Total** | **8623** | **11122** |
| Lines that are not product code, per line of product code | 7.1 | 5.7 |
| Full PR diff, bytes (about tokens) | 547654 (137k) | 601782 (150k) |

Biggest files: `test/swift-sabotage.test.js` 1957, `test/swift-stream.test.js` 1832, `test/pytest-run.test.js` 2747, `test/pytest-ends.test.js` 2096, `sabotage/pytest.json` 991, `spec/features/pytest.json` 772.

## Repeated context

Share of 8-word phrases in the prose artifacts (spec, approval, sabotage map, grill, docs) that also appear in a file of another kind:

| | PR #8 | PR #11 |
|---|---:|---:|
| With the approval copy | 0.29 | 0.61 |
| Without the approval copy | 0.09 | 0.15 |

The approval copy is the largest single repeat:

| | PR #8 | PR #11 |
|---|---:|---:|
| `spec/approvals/<feature>.json` lines | 270 | 436 |
| Bytes (about tokens) | 35661 (8.9k) | 77156 (19.3k) |
| Its rules, intent and case `sees` are byte-identical to the spec | yes | yes |

Test titles are written three times: in the test, in the spec case `tests` list, and in the sabotage map (`requirements[].tests` and `cases[].testName`):

| | PR #8 | PR #11 |
|---|---:|---:|
| Test refs listed in the spec | 177 | 244 |
| Unique titles, average bytes | 136, 117 | 179, 130 |
| Title occurrences in the spec / sabotage map | 175 / 0 | 254 / 108 |
| Title bytes outside the test files (about tokens) | 20874 (5.2k) | 49390 (12.3k) |
| Sabotage `requirements[].tests` refs that the spec already lists | | 33 of 33 |

Three concrete facts written in many places:

1. "attest run could not write receipts .receipts/receipts.json": `core/swift.mjs`, `core/pytest.mjs`, `docs/adapters.md`, `docs/commands.md`, `spec/features/pytest.json`, `spec/approvals/pytest.json`, `sabotage/pytest.json`, `spec/features/swift-testing.json`, `spec/grill/swift-testing.judge.findings.json`.
2. "stopped before any test ran. Its output above says why": `core/swift.mjs`, `core/pytest.mjs`, `docs/commands.md`, `docs/adapters.md`, `spec/features/swift-testing.json`, `spec/features/pytest.json`, both approval copies, `spec/grill/swift-testing.judge.findings.json`, `test/support/swift.js`, `test/support/pytest.js`.
3. "the test failed on something other than a failed check / a file of the proof cannot be read": `core/sabotage.mjs`, `core/pytest-proof.mjs`, `docs/sabotage.md`, `spec/features/pytest.json`, `spec/features/swift-testing.json`, both approval copies, `test/swift-sabotage.test.js`, `test/pytest-sabotage.test.js`.

Rule and case text do not repeat each other: only 6 to 7 percent of the 6-word phrases in a case's `sees` already sit in its EARS rule. The grill findings are not folded text either: 1 percent of their 8-word phrases appear in the spec. No gate reads `spec/grill/`; the test-architect agent definition tells it to read them.

## Spec and sabotage map shape

| | PR #8 | PR #11 |
|---|---:|---:|
| Spec rules / cases | 26 / 34 | 45 / 53 |
| Spec lines per rule | 19.8 | 17.2 |
| Sabotage cases | | 75 |
| Sabotage map lines per case | | 13.2 |
| Sabotage map lines, one case per line and no `requirements` block | | 79 (now 991) |
| Sabotage map bytes, without the `requirements` block | | 34060 (now 45027 compact, 52590 as written) |
| Distinct values among 11 requirements: `ui`, `blastRadius` | | 1, 2 |

## Test files

| | PR #8 | PR #11 |
|---|---:|---:|
| Tests / non-blank lines | 144 / 5323 | 179 / 6887 |
| Lines per test | 37.0 | 38.5 |
| Lines inside a 3-line window that repeats elsewhere | 867 (16%) | 838 (12%) |
| Lines inside template strings (inline fixtures) | 243 | 121 |
| Test JS lines at print width 80 (now) / 120 | 5536 / 4972 | 7141 / 6442 |

Most repeated windows: the end-of-run assertion `expect({ status: out.status, said: attestSaid(out.lines), kept: receiptsBytes(dir).equals(before) }).toEqual(...)` (18 times in PR #11, 6 in PR #8) and the setup `expect(pytestReady()).toBe('ok'); const dir = repo(); expect(pytest(dir).status).toBe(0);` (11 times).

## Run time and output on this repo

Tests ran through `/Volumes/Mango/bin/testslot` with `TMPDIR=/Volumes/Mango/scratchpad/tmp` and `--maxWorkers=2`.

| Command | Wall time | Output bytes | Result |
|---|---:|---:|---|
| `jest --maxWorkers=2` (24 files, 824 tests) | 421 s | 931 | all pass |
| same, `--silent --reporters=summary` | 415 s | 128 | all pass |
| `attest sabotage` (all cases) | 46.2 s | 824 | 22 of 22 caught |
| `attest sabotage --changed origin/main` | 0.10 s | 35 | nothing changed that a case covers |
| `attest sabotage --check` | 0.08 s | 31 | 22 cases in 2 features |
| `attest gate` | 0.18 s | 543 | ok |
| `attest gate --json` | 0.18 s | 1061 | ok |
| `attest next` / `next --json` | 0.25 s | 184 / 286 | |
| `attest cases spec/features/swift-testing.json` | 0.07 s | 497 | |
| `attest approve spec/features/swift-testing.json` (read only) | 0.07 s | 35107 | |
| tree hash (`treeOf`), per call | 0.015 s | | 171 tracked files |

Where the suite time goes (file seconds, summed over 2 workers: 830 s):

| File | Seconds | Tests |
|---|---:|---:|
| `swift-sabotage.test.js` | 203.9 | 53 |
| `plugin.test.js` | 150.7 | 79 |
| `swift-stream.test.js` | 141.8 | 56 |
| `swift-run.test.js` | 77.3 | 26 |
| `pinned-run.test.js` | 66.0 | 59 |
| `sabotage.inplace.test.js` | 51.2 | 47 |

The three Swift files are 51 percent of the suite. A receipt is stamped with one hash of the whole tree (`core/proof.mjs`), so any edit to a tracked code file makes every receipt stale and the gate then needs the whole 7-minute suite again.

Jest start-up per one-test run: 0.25 s of 0.3 s, 0.4 s and 0.95 s wall times.

## Ranked savings per future feature

Averages of PR #8 and PR #11. "Owner" means the change touches default output, the CLI, the spec or sabotage format, or what a PR must carry.

| Rank | Change | Lines saved | Tokens saved | Proof risk | Owner |
|---:|---|---:|---:|---|---|
| 1 | Spec cases stop listing test titles; each test names the case it proves and the receipt carries the case id | about 210 spec, 54 map | about 9k per PR read, more for each agent that reads the spec | Medium: the case-to-test link moves into the test file. The gate still needs a passing receipt with checks per case, and sabotage still names the test | yes |
| 2 | Approval records a hash of the approved content and the commit it was approved at, not a full copy; the change list comes from `git show <commit>:spec/...` | 353 | 14k per PR read | Low: a changed spec is still caught by the hash. Only the itemized change list needs the approved commit in history (shallow CI clones would show "changed" without the items) | yes |
| 3 | Grill findings go to the PR body or a CI artifact, not `spec/grill/` | 496 (992 in PR #8, 0 in PR #11) | 23k for PR #8, read again by each test-architect run | None for the gates: no gate reads `spec/grill/` | yes |
| 4 | The full suite stops being the price of every gate: cheap-first order for agents (targeted test, `sabotage --changed`, then the full suite once before push), and keep the Swift files (51 percent) out of the agent's local loop | 0 | Minutes, not tokens: 421 s per full run | None if the full suite still runs before push and in CI. Narrowing the tree stamp per test would be High risk: tests spawn `node cli.mjs`, so an import graph misses what they read | no for the order; yes for any stamp change |
| 5 | Sabotage map: no `requirements` block (its tier and tests already sit in the spec; the risk text goes to the spec rule), one case per line, `test` as one `file > title` ref | 912 (PR #11) | 4.6k | Low: the same cases run, same caught count. The risk map text moves, it is not lost | yes |
| 6 | Shared test helpers: one exact end-of-run assertion and one setup helper per adapter | about 400 | about 3.5k | Low if the helper asserts the whole object exactly, never a subset; the sabotage count proves it | no |
| 7 | Print width 120 in `.prettierrc` | about 630 | near 0 (whitespace) | None | no |
| 8 | Sabotage runs cases on 2 workers, each with its own copy, output kept in case order | 0 | 46 s to about 25 s (estimate) | Low: each case already runs in a copy with its own baseline | no |
| 9 | `sabotage` prints only cases that were not caught plus the verdict line by default | 0 | about 200 per call | None | yes |
| 10 | Cache the tree hash | 0 | 15 ms per call | | not worth doing |

Not worth doing: a compact gate mode (the gate already prints 543 bytes and has `--json`), and lowering jest start-up per sabotage case (0.25 s of a 46 s run each, and each break needs its own process).

## After ATT-032: approvals keep a fingerprint

Same specs, the approval file each would get. Measured with `approvedContent` from `core/approval.mjs` and the fingerprint shape `approve --by` now saves.

| Spec | Full copy (lines / bytes) | Fingerprint (lines / bytes) | Bytes saved |
|---|---|---|---|
| swift-testing | 270 / 35,649 | 77 / 3,017 | 92% |
| harness | 184 / 9,595 | 54 / 1,996 | 79% |
| pytest | 436 / 77,143 | 115 / 4,658 | 94% |

Proof is unchanged: the gate prints the same CHANGED SINCE APPROVAL lines (tests compare both shapes on the same edit), all 19 lean-approval sabotage cases are caught, and the full suite passes. Existing full copies keep working and shrink the next time a person approves them.
