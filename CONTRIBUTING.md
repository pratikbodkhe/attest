# Contributing to attest

Thanks for helping. attest is built with attest: every change goes through the same spec, receipts, sabotage and gate it asks of other repos. This page shows that loop from the simplest step to the strictest.

## 1. Set up

You need Node 22 or newer and git.

```bash
git clone https://github.com/pratikbodkhe/attest.git
cd attest
npm ci
npm test
```

`npm test` runs jest, which writes receipts to `.receipts/`, then runs `node cli.mjs gate` on attest's own specs. Both must pass.

## 2. Find the spec your change belongs to

Each feature has a spec in `spec/features/<feature>.json`. A spec lists rules in EARS form ("WHEN ... THE gate SHALL ..."), and attest turns each rule, fact state, dependency state and failed save into a case with an id such as `R:merge-strict` or `X:stale-proof`. Each case names the tests that prove it.

```bash
node cli.mjs cases spec/features/gate.json   # every case the spec must answer
```

- **Fixing a bug:** add a test that fails without your fix, and add it to the `tests` of the case it belongs to.
- **Changing behaviour:** change the rule or the `sees` text in the spec first, then the tests, then the code.
- **New feature:** start a new spec with `"status": "grilling"`, open an issue or a draft PR to agree on the rules, then build it.

## 3. Write the test first

Name tests by what a person sees, not by the function they call. A test that cannot fail is worse than no test: attest refuses tests that ran no assertion, were skipped, failed, or ran before your last edit.

## 4. Prove the tests catch breakage

If you touched code covered by a sabotage map (`sabotage/*.json`), run:

```bash
node cli.mjs sabotage
```

Each case breaks the code on purpose in a throwaway copy and checks that the named test fails. A `SURVIVED` line means a test did not notice: strengthen the test, do not delete the case.

## 5. Run the strict gates

```bash
node cli.mjs gate --merge             # every spec done, approved where it must be, every case proven
node cli.mjs gate --base origin/main  # nothing loosened since main
```

`--base` prints a `WEAKENED` line for every rule, case or proof that got weaker than on main. If a weakening is meant (a test renamed, a rule reworded), add the exact line to `spec/weakened.json` with a true reason. A maintainer accepts it by adding the `attest-weakening-approved` label; CI removes the label on every new push, so each push is looked at again.

## 6. Open a pull request

- Keep one change per pull request.
- Fill in the template. CI runs the tests, the sabotage cases and the gates on Ubuntu and macOS with Node 22 and 24.
- Specs with an `intent` block need a person's approval (`spec/approvals/`), and the maintainer gives it. Don't approve a spec in your own PR.

## Style

- Prettier settings are in `.prettierrc` (single quotes, two spaces).
- Messages attest prints are plain sentences that start with an upper-case code (`NOT RUN`, `WEAKENED`, ...) and say what to do next. Keep that shape: other tools parse it.
- Commit messages: `type(scope): what changed`, for example `fix(sabotage): ...` or `feat(judge): ...`.

## Reporting problems

- Bugs and ideas: [open an issue](https://github.com/pratikbodkhe/attest/issues/new/choose).
- A way to make the gate pass when it should fail: see [SECURITY.md](SECURITY.md) and report it privately.

By contributing you agree that your work is released under the [MIT License](LICENSE), and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
