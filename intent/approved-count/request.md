# What the owner asked for (ATT-044 in the owner's backlog)

The ticket:

> receipts attribute the approval layer: "verified against N human-approved specs" so invisible judgment becomes a countable artifact (prerequisite: ATT-032's spec fingerprint)

Its acceptance:

> receipts and reports expose human-approved spec counts

ATT-032 landed in main: spec/approvals/<feature>.json keeps who approved a spec, when, and a fingerprint of what they approved, and the gate prints CHANGED SINCE APPROVAL when the spec moved since.

The drafter proposed, and the owner's delegated approver accepted on 2026-12-10, the buildable part as the smallest change that lets a person see how many specs a human approved that still match their approval:

- The gate's text output gains one last line, only when the gate passes. It names how many specs were verified against an approval that still matches. No other line changes.
- gate --json gains one field with the same count, on every run.
- A spec counts only when its status is building or done and its approval still matches. A spec changed since approval, a spec nobody approved, a spec with no intent and a grilling draft never count. It counts whether or not its tests have run yet.
- The per-feature report already says who approved the spec and when; a count across the repository does not belong on a one-feature page, so report is left as it is.
- README wording is the owner's; docs/commands.md gets the line for the new output.
