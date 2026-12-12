# What the owner asked for (ticket ATT-021)

The ticket title, with no further description:

> attest run names the unreadable folder instead of failing

Measured before the spec was drafted, in a project made the way the test helpers make one: a folder or file attest reads that cannot be opened makes attest print the system's error with the project's full path (`FAILED gate: EACCES: permission denied, stat '<full path>/src/sum.js'`), a wrong reason (`INVALID attest.json: not JSON`, `INVALID .receipts/receipts.json: malformed`), a wrong instruction (`NO RECEIPTS: run npm test first`, `NOT APPROVED <feature>`), or a stack trace from the Jest reporter. A folder attest does not read changes nothing.
