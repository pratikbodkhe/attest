# What the owner asked for (ATT-066)

From the owner's backlog.

Title:

> A sabotage case cannot name a test whose title starts with a dash

Description:

> sabotage passes the test name to jest as -t <name>, and jest reads a name starting with "--" as an option, so the case fails before any break is made. Fix by passing -t=<name> (or --testNamePattern=<name>) and escaping, with a test whose title starts with a dash.
