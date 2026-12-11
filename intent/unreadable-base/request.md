# What the owner asked for (ATT-058)

From the owner's backlog.

Title:

> gate --base treats an unreadable base attest.json as empty

Description:

> PR 18 left main with invalid JSON in attest.json. gate --base origin/main then read the base as having no recorders, drafts or requireSabotage, so every PR showed false WEAKENED lines (recorders adds ...) and the fix PR itself could not pass. The reverse is the risk: with an empty base, a PR that removes a requireSabotage entry or a recorder shows no WEAKENED line, so a loosening can pass unnoticed while main is broken.

Acceptance criteria:

> gate --base with an unreadable base attest.json prints one line naming the base file and why, and fails, instead of comparing against an empty config

> a PR that fixes the base attest.json can still pass (for example the comparison skips config keys while the base is unreadable and says so)

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> The gate fails on an unreadable base only when no earlier readable attest.json can be found. Otherwise it says the base is unreadable, compares with the last readable one, and a pull request that fixes the file passes.
