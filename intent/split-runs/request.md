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
