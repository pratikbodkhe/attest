# What the owner asked for (ATT-073)

From the owner's backlog.

Title:

> A confirming run that fails for another reason is reported as FLAKY then passed

Description:

> a command case whose confirming (second broken) run comes back INVALID is still printed as FLAKY: <name> (failed once, then passed on the same broken code), which is untrue: it did not pass. Show the confirming run's own verdict (as ATT-072 does for TIMEOUT), with a test.
