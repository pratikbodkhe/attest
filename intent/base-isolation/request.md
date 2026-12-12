# What the owner asked for (ATT-068)

From the owner's backlog.

Title:

> Base reads ignore replace refs, grafts and inherited GIT_* settings

Description:

> git merge-base, rev-parse and show in core/base.mjs honour replace refs (git replace), grafts and inherited GIT_DIR, GIT_GRAFT_FILE, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, so a local branch could forge the base it is compared with. Not exploitable in CI today (actions/checkout fetches no replace refs). Fix: --no-replace-objects and a clean env for every git call in core/base.mjs, with its own docs/trust.md sentence and test.
