# What the owner asked for (backlog ticket ATT-049)

The owner's backlog (Paperclip story PRA-625, written by the owner's planning process) holds this ticket, copied as it stood on 2026-12-10:

> ATT-049: The guard denies writes to protected files it cannot read the shell of

> Security review 2026-12-10: attest-guard parses shell and misses cp/install -t and --target-directory, find -delete and -exec, and script files run by an interpreter. Fail closed: deny a Bash command that names a protected path unless it is a known read-only form.

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> Commands that name no protected path behave exactly as today (zero change for them).
