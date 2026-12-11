# What the owner asked for (ATT-064)

From the owner's backlog.

Title:

> A PR behind main does not see work merged since as removed

Description:

> Seen in the 2026-12-11 merge train: after PR 28 and PR 27 merged, PRs 33 and 10 (green tests) failed gate --base with WEAKENED report-approval: spec removed and similar, because the branch lacked files main gained after it branched. Each catch-up push then drops the owner label (approval-reset.yml), so every merge costs a re-label for every other PR. Likely fix: compare against the merge base of the base and HEAD, or check out the PR merge ref in CI. Verify which before building.

Decided for the owner by the delegated approver on 2026-12-11 (not the owner's words):

> gate --base compares with the commit where the branch left the base, never with the base's newest commit. It fails closed when git finds no common commit and when it finds more than one. The ATT-058 walk back for a readable attest.json starts at that commit. Approvals are read at the same commit.
