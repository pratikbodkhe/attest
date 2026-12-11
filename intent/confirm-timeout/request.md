# What the owner asked for (ATT-072)

From the owner's backlog.

Title:

> A sabotage case whose confirming run goes over its time limit says FLAKY instead of TIMEOUT

Description:

> when the confirming (second broken) run of a pytest or command case goes over timeoutMs, attest prints FLAKY: <name> (failed once, then passed on the same broken code) instead of TIMEOUT: <name> (after <n> ms).
