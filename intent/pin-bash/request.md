# What the owner asked for (backlog ticket ATT-053)

The owner's backlog (written by the owner's planning process) holds this ticket, copied as it stood on 2026-12-10:

> ATT-053: Only a person changes the attest pin, even where protect.allow lists attest.json

> From the PR 29 security review 2026-12-10: with protect.allow listing attest.json, a Bash line such as sed -i or a redirect can rewrite attest.json and its pin, while Edit/Write already refuse a pin change. Predates ATT-049. Rule draft: WHILE attest.json holds a pin THE guard SHALL judge every Bash command as if attest.json were protected, whatever protect.allow says, so an agent allowed to change attest.json changes it only through Edit, Write or MultiEdit, where a change to the pin is refused. Deny wording decided in grilling. CI still catches a moved pin (PIN MISMATCH).

The owner's backlog also holds this ticket, folded into this story, copied as it stood on 2026-12-10:

> ATT-054: A shell command cannot add a first attest pin where agents may edit attest.json

> From the ATT-053 final review 2026-12-10: where attest.json holds no pin, has no tools/attest beside it, and protect.allow lists attest.json, a Bash line can add a first pin (even to an old release); gate --base compares pins only when the base already has one. Rule draft: THE guard SHALL judge every Bash command as if attest.json were protected, whatever protect says and whether or not it holds a pin, so an agent allowed to change attest.json changes it only through Edit, Write or MultiEdit, which refuse adding, moving or dropping the pin. The no-pin deny wording is settled in grilling (holds the attest pin would be untrue there). Builds on ATT-053 (PR 30).

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> Lines that only read attest.json, lines of an agent that may not change it anyway, and every Edit, Write, MultiEdit and NotebookEdit call behave exactly as today (zero change for them).
