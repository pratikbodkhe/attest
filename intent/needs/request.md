# Story ATT-023: tests that can only run on some machines

From the session that planned the attest backlog (2026-12-01).

> Some proofs can only run on one OS or toolchain (for example chflags on macOS, swift test --maximum-repetitions on Swift 6.4+).

> Every CI job gates alone, so a test skipped on a machine that cannot run it shows SKIPPED TEST and fails the job.

> A test ref in a spec case can carry needs (for example darwin, linux, swift >= 6.4, node >= 22).

> The gate evaluates the condition on the machine and excuses a skip only where the condition is false.

> Under gate --merge, at least one signed receipt for that test must come from a job where the condition held, so a test can never be skipped everywhere.

> Keep the condition grammar tiny and closed (unknown keys are INVALID, not ignored).
