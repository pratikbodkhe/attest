# What the owner asked for (ATT-104)

From the owner's backlog, with his decision of 2026-12-17 ("whichever is easy to read for a human").

Probe:

> Row ref "price.spec.js > a price of ten > tax is added to a price": gate passes, even with the twenty row failed. Sabotage map check: test not found.

> No ref form works for both gate and break-it, so a shared runner list written as describe.each (ATT-063 step 7) cannot be proven today.

Decision:

> a test inside describe.each is named by its row, then its title, joined with " > ", for example "a price of ten > tax is added to a price".

> Break-it (sabotage map check, judge) resolves names through the same lookup as the gate, against the recorded tests, and a break runs that row only.

> A bare title that matches several rows stays AMBIGUOUS.
