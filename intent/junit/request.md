# What was asked for (from the session that started this work)

The owner ports a Gen1 user interface onto a Kotlin Android codebase. Its specs name Kotlin unit and screenshot tests, and `attest gate` cannot prove them: attest reads receipts only from Jest, pytest and Swift Testing. The session that started this work asked for the fix here, in its words (not the owner's words):

> add the planned JUnit XML reader so that Gradle (Kotlin/JUnit4, Robolectric) test runs can write attest receipts.

> The reader must never invent an assertion count.

> Kotlin refs are proven by a pass plus a caught sabotage case with cmd (Gradle).

> Done when Kotlin refs reach the gate as passed or NOT SABOTAGED, not NO ASSERTION.

The plan in `docs/design/universal-plan.md` puts a JUnit XML reader first among the ingest formats, and says that a caught sabotage case is the proof for runners that count no checks.
