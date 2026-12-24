# attest stats shows what the machine ledger holds

From the approved design, docs/design/proof-card.md (approved by the owner on 2026-12-21), sections The two tiers, Machine ledger and attest stats, and its story.

attest stats [--since date] [--json] prints claims made and sent back, refusals by gate code, median and slowest time to fix, escapes per feature.

With no ledger it says so in one line and still prints escapes from git.

--json prints only JSON on stdout.

Reports each unreadable ledger line, except a torn last one; a blank line is no line.

Says why there is no ledger: git does not ignore .receipts, the ledger is in git, or the folder is not a git repository.

Stops recorded with checked: false are shown apart, never counted as passes or in the claim total.

A second open line for a problem that is already open changes nothing (two gates can run at once).

Every number belongs to exactly one tier and sits under that tier's label: reported from the developer's machine, not verified. No number adds the two.

Time to fix is closed.at - open.at.
