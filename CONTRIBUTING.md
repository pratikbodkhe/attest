# Contributing to attest

attest uses attest for its own development. Each change goes through the same spec, receipts, sabotage and gate that attest asks of other repositories. This page shows the steps, from the simplest to the strictest.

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

Name tests by what a person sees, not by the function they call. A test that cannot fail is worse than no test. attest refuses a test that ran no assertion, did not run, failed, or ran before your last edit.

`test/gate.mobile.test.js` runs the gate with the configuration of the mobile app that attest came from (`MOBILE_CONFIG` in `test/support/repo.js`). attest must print the same lines as the original gate of that app. The one difference: `--merge` fails a `grilling` spec that `drafts` does not list.

While you work, run only the test file you changed. The whole suite takes about 7 minutes, half of it the Swift tests:

```bash
npx jest test/gate.test.js
```

Run `npm test` once before you push. A partial run refreshes the receipts of the files it ran only, and any code change makes the others stale, so the gate prints `NOT RUN` until the whole suite runs again.

## 4. Prove the tests catch breakage

If you touched code covered by a sabotage map (`sabotage/*.json`), run the cases your change touched:

```bash
node cli.mjs sabotage --changed
```

`--changed` runs the cases your change can affect ([Sabotage](docs/sabotage.md) lists exactly which). CI runs every case.

Each case breaks the code on purpose in a throwaway copy and checks that the named test fails. A `SURVIVED` line means a test did not notice: strengthen the test, do not delete the case.

## 5. Run the strict gates

```bash
node cli.mjs gate --merge             # every spec done, approved where it must be, every case proven
node cli.mjs gate --base origin/main  # nothing loosened since main
```

`--base` prints a `WEAKENED` line for every rule, case or proof that got weaker than on main. If a weakening is meant (a test renamed, a rule reworded), add the exact line to `spec/weakened.json` with a true reason. A maintainer accepts it with the `attest-weakening-approved` label. The label counts only in the run that starts when a maintainer adds it. After a new push, a maintainer adds it again; on a pull request from a fork, they remove it first.

## 6. Open a pull request

- Keep one change per pull request.
- Fill in the template. CI runs the tests, the sabotage cases and the gates on Ubuntu and macOS with Node 22 and 24. A pull request that changes only documents runs on Ubuntu with Node 22 only.
- Specs with an `intent` block need a person's approval (`spec/approvals/`), and the maintainer gives it. Don't approve a spec in your own PR.

## Style

- Prettier settings are in `.prettierrc` (single quotes, two spaces).
- Messages attest prints are plain sentences that start with an upper-case code (`NOT RUN`, `WEAKENED`, ...) and say what to do next. Keep that shape: other tools parse it.
- Commit messages: `type(scope): what changed`, for example `fix(sabotage): ...` or `feat(judge): ...`.

## Reporting problems

- Bugs and ideas: [open an issue](https://github.com/pratikbodkhe/attest/issues/new/choose).
- A way to make the gate pass when it should fail: see [SECURITY.md](SECURITY.md) and report it privately.

By contributing you agree that your work is released under the [MIT License](LICENSE), and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
