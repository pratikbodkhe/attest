# What the owner asked for (backlog ticket ATT-053)

The owner's backlog (written by the owner's planning process) holds this ticket, copied as it stood on 2026-12-10:

> ATT-053: Only a person changes the attest pin, even where protect.allow lists attest.json

> From the PR 29 security review 2026-12-10: with protect.allow listing attest.json, a Bash line such as sed -i or a redirect can rewrite attest.json and its pin, while Edit/Write already refuse a pin change. Predates ATT-049. Rule draft: WHILE attest.json holds a pin THE guard SHALL judge every Bash command as if attest.json were protected, whatever protect.allow says, so an agent allowed to change attest.json changes it only through Edit, Write or MultiEdit, where a change to the pin is refused. Deny wording decided in grilling. CI still catches a moved pin (PIN MISMATCH).

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> Lines that only read attest.json, every line while attest.json holds no pin, and every Edit, Write, MultiEdit and NotebookEdit call behave exactly as today (zero change for them).
