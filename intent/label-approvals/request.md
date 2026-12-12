# What the owner asked for (ATT-050 in the owner's backlog)

The ticket, as the owner's backlog holds it:

> An agent cannot approve a spec by writing the approval file

Today `attest approve --by <name>` writes `spec/approvals/<feature>.json`, and nothing proves a person ran it. An agent can run the same command, or write the file by hand, and the gate then reads the spec as approved.

Owner decided on 2026-12-11 (his words):

> Your PR label: CI flags every new or changed approval file, and it passes only with your label on that push, the same way loosened checks already work. Small change; delegated reviews still draft them, you label.

The smallest change that does this reuses what loosened checks already have: `gate --base` prints a line for each approval file that is new or changed since the base branch, and the line fails the run unless it was given `--accept-new`, which CI passes only while a person's `attest-weakening-approved` label is on that push. No second label, flag or workflow is added.

Decided for the owner by the delegated approver on 2026-12-11 (not the owner's words):

> The approval reset also drops the label on a pull request from a fork, and fails when it cannot remove the label. The tests workflow keeps no write access to pull requests and no saved checkout token, so pull request code cannot add the label. docs/trust.md says the label proves a person only as far as the account that adds it. The feature is built before it merges, so the spec needs no drafts entry. Every delegated approval shows NEW APPROVAL and waits for the owner's label on that push.
