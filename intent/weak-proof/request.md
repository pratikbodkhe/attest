# Never show weak proof as proven

The owner wrote this on 2026-12-30, after an outside review of v0.7.0:

Without `requireSabotage`, `assert cost(150) == cost(150)` passes `gate --merge`.

- In the gate and report, separate "test passed" from "shown to fail on broken code".
- The report must not say "proven" for a case with no caught sabotage case.
- Propose making sabotage required at merge for new repos from `attest init`, with a clear opt-out. Existing repos keep their behaviour.
- Fix the README table: it says zero-assertion tests "Always" fail, but for pytest the plain gate prints UNVERIFIED and exits 0. Only `--merge` fails.

Done when: the self-comparing test is visibly unproven in gate and report.
