# What the owner asked for (ATT-052 in the owner's backlog)

The ticket, as the owner's backlog holds it:

> attest report says approved by X only while the approval still matches

> From the ATT-044 review 2026-12-10: core/report.mjs prints approved by X on date even after the spec changed since approval, which tells a person the current spec is approved when it is not. Show the approval only when its digest matches, otherwise say it changed since approval.

Today the page line reads `, approved by <name> on <date>` whenever an approval file can be read, and `report --json` gives `approval: {by, at}`, even when the gate prints CHANGED SINCE APPROVAL for the same feature. The smallest change asked for: the page and the JSON never present an approval of an older spec as current; a spec with no approval, and one whose approval still matches, read exactly as they do now.
