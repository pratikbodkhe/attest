# What the owner asked for (ATT-070)

From the owner's backlog.

Title:

> Ctrl-C in the instant git starts under the receipts lock says not a git repository

Description:

> a group Ctrl-C that lands while attest starts git ls-files under the receipts lock kills git (even spawned detached); core/receipts.cjs reads any non-zero git exit as "not a git repository", so the person sees attest run: could not write .receipts/receipts.json: not a git repository then stopped. No receipts written.

> Fix: tell a git killed by a signal apart from a real not-a-repo (status null, signal set), and either retry once or print the stopped line without the false reason; add a test.
