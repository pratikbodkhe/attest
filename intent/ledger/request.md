# The machine ledger

From the approved design, docs/design/proof-card.md (approved by the owner on 2026-12-21), and its first story.

The stop hook appends one claim line each time the agent tries to stop: sent back with the {code, feature, id} of each gate problem, or let stop.

gate appends an open line when a {code, feature, id} first appears and a closed line when a later full run no longer reports it; a partial run never closes a line.

Lines carry codes, feature names and case ids only: never line text, rule text, paths or test names.

A torn last line is skipped; any other unreadable line is reported, never hidden.

ATTEST_LEDGER=off writes nothing.

The file is .receipts/ledger.jsonl and is never committed.

Every line carries at (ISO time), attest (version) and kind.

Left to the builder: how gate detects "a later full run no longer reports it" (a partial run must never close an open line).
