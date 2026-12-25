# What the owner asked for

The owner, on 2026-12-13:

> I think we should just run tests for affected areas. Save some time. Plan it

The plan he was shown had three steps:

> Adding a label repeats only the final check, not the whole run

> Break-it cases run on 4 machines, and the slow test runs are split too

> Docs-only PRs: tests run on one machine type instead of four, which is your idea where it's safe

> Every push to main still runs everything, and releases come only from a fully green run.

> Step 2 needs a small addition to attest itself, so the final check can combine results from several machines.

His answer, on 2026-12-14:

> Yes build.

On 2026-12-17 he chose which machines test a pull request that changes code. The question offered two options. "One Linux and one Mac": "Mac-only failures are still caught before merge. Node 24 issues show up only after a merge." "Linux only": "Mac-only failures, such as in the Swift runner, show up only after a merge". His answer:

> One Linux, one Mac

The question did not say which Node version each machine runs. The pair, ubuntu with Node 22 and macos with Node 24, was chosen in the session after his answer, not by him: it tests both systems and both Node versions before a merge. What a pull request no longer runs is Linux with Node 24 and Mac with Node 22; a failure only there shows on main after the merge. He is told this in the same session.

On 2026-12-25, after GitHub had no free Macs for hours and runs turned red with no test failing, he was shown this:

> I'd start by using GitHub's Macs only for tests that need a Mac, and running the rest on Linux.

> The tradeoff is that a Mac-only bug in the other tests would show up later, so I'd keep one full Mac run each week.

His answer:

> sure.

This replaces two earlier decisions: "One Linux, one Mac" for a pull request that changes code, and "Every push to main still runs everything". Not in the question, chosen in the session and told to him:

- A push to main runs the same as a pull request that changes code.
- Linux also runs Node 24, so that both Node versions are still tested before a merge.
- The Mac part runs on GitHub's Mac with Xcode 27 (`xcode-27`), not on `macos-latest`. On 2026-12-25 `macos-latest` had no free machine for 15 minutes, twice, while `xcode-27` started within seconds and passed the same files. The weekly run and the run by hand still use `macos-latest`.
- The full run can be started by hand, on main only: on another branch its merge gate, which has nothing to compare with, could stand in for the one of a pull request. Whoever makes a release starts it first, so that releases still come only from a fully green run. No check enforces this.
- A test file counts as one that needs a Mac when its own text sends or names a stop signal, names letter case, names the linked temp folder /private/var or runs the real Swift toolchain. All three files that failed only on a Mac in the last 200 runs are among them. A test that depends on a Mac in another way, or only through a helper file, is left out and runs on a Mac once a week and before a release.
