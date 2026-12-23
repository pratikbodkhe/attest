# Escapes are counted from git

From the approved design, docs/design/proof-card.md (approved by the owner on 2026-12-21), section Escapes, and its story.

An escape is a case id that a commit adds to a spec whose status on that commit's parent is done.

New scope belongs in a new spec. So any case added to a done spec counts, whether it is a new rule or a new edge of an old one. This keeps the count free of judgment.

"Escapes since merge" for a feature is the number of such commits on the base branch after the spec first became done.

The PR's own escape is found by comparing the spec on the base branch with the spec on the head.

With a shallow checkout the record says "escapes not counted" rather than 0.

Squash and rebase merges work: the rule reads the status on the parent of each commit on the base branch, whatever made the commit.

It reads specs through the spec reader, not raw text.

A removed or renamed case is not an escape.

An anti-goal: an "escape" count a person can forget to file.

attest stats prints escapes per feature from git; --json prints only JSON on stdout.
