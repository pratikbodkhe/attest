# Design: the proof card

Status: approved by the owner on 2026-12-21, screenshots included. Look approved the same day (mockup: "attest proof card" artifact, two boards). Epic E10 in Paperclip.

## Why

attest already proves each feature, but the proof stays on one machine and in one HTML page per feature (`attest report`). Nobody outside the repository sees what the agent claimed, what attest refused, or whether attest later missed something.

The proof card puts that on the pull request, as proof other people can see: a teammate reviewing the PR, a lead deciding whether to trust agent-written code, and later a buyer reading a shared page.

## Goals

1. Each pull request in a repository that uses attest gets one comment, the proof card, that CI keeps current on every push.
2. The card shows the seven numbers the owner picked (below), each with a source a reader can check.
3. Numbers CI saw and numbers the developer's machine reported never mix into one figure.
4. A fix PR that closes a hole attest missed says so, with the feature and the case that was missing.
5. When a PR changes something a person sees, the card shows the screenshots its UI tests took in CI, so a reviewer sees the result without running the app.
6. `attest stats` gives the same numbers on the developer's machine, across all features and over time, and can write an anonymized export.

## Non-goals

- The shareable web page. It comes later and reads the same records.
- Reporting on repositories that do not use attest.
- Any server or account. Everything lives in the repository, in CI artifacts and in the PR comment.

## Anti-goals: what would make this a failure even if it works

- A number a reader cannot trace to a gate line, a signed record or a git commit.
- A card that leaks a rule's text, a file path or a test name from a private repository.
- A posting job that runs code from the pull request while it holds a write token.
- One headline figure that adds machine-reported claims to CI-signed refusals.
- An "escape" count a person can forget to file.

## The card

One PR comment, found and edited in place by a hidden marker line `<!-- attest-proof-card -->`. Two layouts, as in the mockup.

### Feature PR

| Part                                  | Shows                                                                                                                     | Source                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Header                                | PR title, the features it touches, the highest tier, the CI machines it passed on                                         | PR event, `gate --json` specs, the CI matrix     |
| Headline                              | `N of M "done" claims sent back`, tagged "reported, not verified"                                                         | machine ledger (tier 2)                          |
| Seen by CI                            | Requirements proven `x of y`                                                                                              | `gate --merge --json` specs on the head commit   |
|                                       | Break-it cases caught `x of y`                                                                                            | signed `.receipts/sabotage.json`                 |
|                                       | Your words reach a test `x of y`                                                                                          | `trace` on each touched spec                     |
|                                       | Weakenings accepted `n`, each with its reason                                                                             | `spec/weakened.json` entries this PR adds        |
|                                       | Refusals on push `n`, each with its gate code and one plain reason                                                        | signed run records, one per push                 |
|                                       | Escapes since merge `n`                                                                                                   | git history (below)                              |
| Reported from the developer's machine | Refusals by gate code, with counts and one fixed plain reason per code (written by attest, not taken from the repository) | ledger block in the PR description (tier 2)      |
| Screenshots                           | When a touched case has a UI test that took a picture in CI: one picture per case, under the case id, folded by default   | signed run record and the picture branch (below) |
| Footer                                | the CI run that signed it, and `attest card --verify <run>`                                                               | run record                                       |

### Fix PR that closes an escape

Shown instead of the feature layout when the PR adds a case to a spec that was already `done` on the base branch. It names the feature, when it was first proven and with what counts, the case that was missing, the tests that prove it now, and the escape count for that feature.

## The two tiers

| Tier | Label on the card                                   | What it is                                                             | Who can change it                                                                  |
| ---- | --------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1    | Seen by CI                                          | Facts computed in CI from the head commit, signed with the receipt key | Only a change to the CI workflow, which the guard hook and branch protection cover |
| 2    | Reported from the developer's machine, not verified | Facts from the machine ledger                                          | The developer, freely                                                              |

Rules:

- Every number on the card belongs to exactly one tier and sits under that tier's label.
- Tier 2 never feeds a tier 1 number, and no number adds the two.
- A tier 2 number that is missing (no ledger block in the PR description) shows as "not reported", never as 0.

Approaches weighed for where the history lives:

| Approach                              | Why not                                                                                                                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commit the ledger to git, append only | Append only proves old lines were not rewritten. It does not prove a line is true: the author writes every line. It also adds a file to every PR diff.                     |
| Machine ledger only                   | Nothing a reader can trust; it is the author's own word.                                                                                                                   |
| **Seen by CI (chosen)**               | CI counts what it saw on each push and signs it. The machine ledger stays local and is labelled as such. Decided with Fable's ruling, approved by the owner on 2026-12-21. |

## Where each fact comes from

### Machine ledger (tier 2)

- File: `.receipts/ledger.jsonl`. `.receipts` is already gitignored, so the ledger is never committed.
- One JSON object per line. Every line carries `at` (ISO time), `attest` (version) and `kind`.
- `kind: "claim"`: written by the stop hook each time the agent tries to stop. Fields: `outcome` (`"sent back"` or `"let stop"`), and for a send back, `problems`: a list of `{code, feature, id}` from `gate --json`.
- `kind: "open"` and `kind: "closed"`: written by `gate` when a `{code, feature, id}` first appears, and when a later full run no longer reports it. Time to fix is `closed.at - open.at`.
- Lines carry gate codes, feature names and case ids only. Never the line text, rule text, a path or a test name.
- A torn last line (a crash mid-write) is skipped when read; every other unreadable line is reported by `attest stats`, not hidden.
- `ATTEST_LEDGER=off` stops all writes.

### How the machine numbers reach the card

- `attest stats --pr <base-ref>` prints a ledger block: a hidden HTML comment holding JSON with the claim counts and refusal counts by code for the work since `<base-ref>`. Codes and counts only.
- The block goes in the PR description. The `attest` skill does this when it opens or updates a PR; a person can paste it.
- The block holds `v: 1`. The posting job reads the PR description as data: one block, a 4 KB cap, a fixed schema, and a known `v`. A block that fails any of these shows on the card as "not reported".
- The PR description is the author's to edit, which is exactly why these numbers sit under the tier 2 label.

### Run record (tier 1)

- One record per workflow run, written by `attest card record --out <file>` in the `merge` job of `test.yml`, after the "Merge gate" and "Nothing loosened since the base branch" steps. That job already joins the receipts of every machine, so the record is per run, not per machine.
- The step runs whenever the merge job ran (`if: ${{ !cancelled() }}`), so a failing gate still leaves a record.
- Holds: repository, PR number, head commit, run id and attempt, the machines from the `plan` job, `judged` (whether the merge gate step ran), `ok`, the `{code, feature, id}` of each problem from both gate steps, the spec counts, sabotage counts, the weakenings this PR adds (`feature`, `id`, `reason`), and the escape facts below.
- Signed with HMAC-SHA256 under `ATTEST_RECEIPT_KEY`, the same way receipts are signed. The PR number and head commit are inside the signed body.
- Uploaded as the artifact `attest-proof`.
- Without a key (fork PRs), the record is written unsigned and the card goes to the run summary only, marked "not signed".

### Escapes (tier 1, from git)

- An escape is a case id that a commit adds to a spec whose status on that commit's parent is `done`.
- New scope belongs in a new spec. So any case added to a `done` spec counts, whether it is a new rule or a new edge of an old one. This keeps the count free of judgment.
- "Escapes since merge" for a feature is the number of such commits on the base branch after the spec first became `done`.
- The PR's own escape is found by comparing the spec on the base branch with the spec on the head.
- Both are computed in the merge job and carried in the signed run record, so the posting job never walks history. The merge job needs full history; with a shallow checkout the record says "escapes not counted" rather than 0.
- Squash and rebase merges work: the rule reads the status on the parent of each commit on the base branch, whatever made the commit.
- The count works for both spec formats (JSON today, markdown after E9), since it reads specs through the spec reader, not raw text.

## Screenshots

Added by the owner on 2026-12-21: screenshots embedded when applicable.

- **When it applies:** a case in a spec the PR touches is proven by a UI test (Playwright, Maestro, XCTest UI, Swift Testing or any adapter), and that test attached a picture during the CI run. No UI case, or no picture, means no screenshot section; the card never shows an empty one.
- **How a test attaches one:** each adapter gives the test a way to name a picture file for its case, and the receipt records the case id, the file and its SHA-256. The picture is the test's own output, taken at the step that asserts what the user sees. The builder checks each framework's current attachment API before choosing the hook.
- **What counts:** only pictures from the CI run. The merge job puts each picture's case id and SHA-256 in the signed run record and uploads the files with the `attest-proof` artifact. A picture whose hash does not match the record is dropped.
- **Where it is shown:** GitHub has no API to upload an image into a comment. The posting job commits the verified pictures to an orphan branch, `attest-proof-pictures`, under `pr-<n>/<head commit>/`, and the comment links them by repository URL. In a private repository only people with access see them, the same as the code.
- **Layout:** a folded `<details>` section titled "What the user sees (n screenshots)". One picture per case, newest head commit only, at most 6, failing cases first, each under its case id and the plain result ("proven" or the gate code).
- **Limits:** PNG or JPEG only, checked by the file's first bytes; 1 MB per picture; 6 per card. Anything over is listed by case id without the picture.
- **Clean up:** the posting job deletes a PR's folder 30 days after the PR closes.
- **Tier:** tier 1, labelled "taken by the test in CI". The picture proves what the test saw, not that the test checked the right thing; sabotage covers that, as for every case.

## The posting job

- A separate workflow, `.github/workflows/proof-card.yml`, triggered by `workflow_run` when "tests and self gate" completes for a pull request.
- It checks out the default branch, never the PR. It runs attest from the default branch only.
- It finds the PR's earlier runs by listing runs of "tests and self gate" for the PR's head branch, and keeps only records whose signed PR number matches and whose head commit is one of the PR's commits.
- It reads each `attest-proof` artifact as data: a 256 KB cap, JSON parse, and the signature check. A record that fails is dropped and counted on the card as "n records refused".
- Refusals on push counts head commits, not runs. For each head commit the newest record wins, so a label rerun on the same commit adds nothing. A commit counts as one refusal when its record has `judged: true` and `ok: false`.
- A commit whose run was cancelled by a newer push is ignored. A commit whose tests failed before the merge gate ran (`judged: false`) shows as "n pushes not judged", never as a refusal and never as a pass.
- Artifacts expire (90 days by default). When an earlier commit has no record left, the card says "history from <date>".
- It renders the comment with `attest card render <records...> --markdown` and creates or edits the comment through `gh api`. attest itself never calls the GitHub API.
- Permissions: `pull-requests: write`, `actions: read`, and `contents: write` used only to push to `attest-proof-pictures` (never to the default branch, which branch protection also blocks). A `workflow_run` workflow runs from the default branch and can read repository secrets; the key goes as an env variable to the verify step only, never to a file and never to a step that touches the artifacts' content in any other way. The checkout uses `persist-credentials: false`.
- On a fork PR no artifact is signed, so it posts nothing and the run summary carries the card.

## `attest stats` and the export

- `attest stats [--since <date>] [--json]` reads the machine ledger and prints: claims and how many were sent back, refusals by gate code, median and slowest time to fix, and escapes per feature from git.
- `attest stats --export <file>` writes the same numbers with feature names replaced by a salted hash (the salt stays in `.receipts/`), and no case ids. This is the file someone can share outside the company.
- The export is off unless `attest.json` sets `"shareStats": true`. Without it, `--export` refuses and says which key turns it on. Whether a work repository's numbers may be shared at all is the owner's call per repository.

## Privacy

- Card, run record, ledger and export carry gate codes, feature names, case ids, counts and times. The card adds the reasons written in `spec/weakened.json`, which are already in the PR diff.
- Nothing carries rule text, quotes, file paths, test names or gate line text.
- Screenshots can show app data. They stay inside the repository (its picture branch) and never go into the export or the shareable page without the owner turning that on.
- The export drops case ids and hashes feature names.

## Security

| Risk                                    | Control                                                                                                                                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR code runs with a write token         | The posting job never checks out or runs the PR; it reads artifacts as data with a size cap.                                                                                                    |
| The author forges a run record          | Records are signed with the receipt key, which the test step deletes before tests run (as today). Unsigned or wrongly signed records are dropped and counted.                                   |
| The author edits the comment            | The posting job rewrites the whole comment on every run from the records, so an edit lasts until the next run. The footer names the run to check.                                               |
| The author changes the workflow         | The guard hook already protects `.github/` (`claude/hooks/attest-guard.mjs` and `attest.json`); branch protection is the backstop. ATT-127 writes this up in `docs/trust.md` as a stated limit. |
| A picture is swapped or is not an image | Each picture must match the SHA-256 in the signed record and start with PNG or JPEG bytes, under 1 MB; otherwise it is dropped and listed.                                                      |
| A record from another PR is replayed    | The record names the repository, PR and head commit; the job drops any record that does not match the run it came from.                                                                         |

## Order of work

The owner's rule of 2026-12-16 puts refactors before features, so E10 starts after ATT-063. Stories are in Paperclip under E10 (ATT-122 to ATT-130) and each one ships with its spec and tests first.

## Calls made in this design (check these)

- The ledger records every gate refusal, not four hand-picked kinds, and claims come from the stop hook.
- Any case added to a `done` spec is an escape, including a new rule. New scope goes in a new spec.
- One run record per run, from the merge job. A head commit counts once; label reruns add nothing; pushes the gate never judged are shown apart.
- Screenshots live on an orphan branch, because a PR comment cannot hold an uploaded image through the API. That gives the posting job write access to that one branch.
- The export is off unless `attest.json` opts in with `shareStats`.
- The ledger block is versioned (`v: 1`) and capped at 4 KB; a run record at 256 KB.
- attest renders the comment, the workflow posts it; attest gains no GitHub code.
- A missing or unreadable ledger block shows "not reported", never 0.
- The machine numbers travel in the PR description, not in a committed file or an artifact the developer uploads.

## Left to the builder

- Which adapter gets screenshots first, and the attach call each framework offers.

- The exact field names of the run record and the ledger, as long as they hold what is listed above.
- How `gate` detects "a later full run no longer reports it" (a partial run must never close an open line).
- The markdown of the comment, matching the mockup's order and wording.
