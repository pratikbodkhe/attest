# What the owner asked for (ATT-051)

From the owner's backlog.

Title:

> A plugin hook that crashes or cannot read its input does not let the action through

Description:

> the plugin spec draft lets an action through when the guard hook crashes or cannot read its input, so a command line that makes the guard parser throw would pass.

The owner's decision of 2026-12-11, as recorded on the ticket:

> When the guard itself breaks it stops the action until Claude restarts with ATTEST_GUARD=off. The stop hook stays as it is.
