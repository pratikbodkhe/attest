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
