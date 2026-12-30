# How it works

attest is a command-line tool. It reads files: the request, specs, test receipts and sabotage maps. It does not call a model.

## Roles

Three parties take part:

- **The person** decides what to build, approves the spec and merges.
- **The agent** writes the spec, the tests and the code.
- **attest** checks the work and gives each pass or fail.

| Decision                                  | Person |   Agent   | attest |
| ----------------------------------------- | :----: | :-------: | :----: |
| What to build                             |   ✅   |           |        |
| Approve the spec                          |   ✅   |           |        |
| Write the spec, tests and code            |        |    ✅     |        |
| List the cases that a spec must answer    |        |           |   ✅   |
| Did a test run, pass and check something? |        |           |   ✅   |
| Is the proof older than the code?         |        |           |   ✅   |
| Would a test notice a bug?                |        |           |   ✅   |
| Does a test check the promise?            |        | ✅ advice |        |
| Pass or fail                              |        |           |   ✅   |
| Accept a weaker check                     |   ✅   |           |        |
| Merge                                     |   ✅   |           |        |

## The workflow

```mermaid
sequenceDiagram
    autonumber
    actor Person
    participant Agent
    participant attest
    Person->>Agent: Request
    Agent->>attest: Spec. Each rule quotes the request.
    attest-->>Agent: trace: each quote has an answer
    Agent->>Person: Spec summary (attest approve)
    Person->>attest: Approve
    Agent->>Agent: Failing tests, then code
    Agent->>attest: Test run writes receipts
    attest-->>Agent: gate and sabotage results
    Agent->>attest: Judge verdicts
    attest->>Person: Proof report
    Person->>Person: Merge
```

| Step             | Who             | Command                             | What it proves                                                                   |
| ---------------- | --------------- | ----------------------------------- | -------------------------------------------------------------------------------- |
| Save the request | Person or agent | files in `intent/<feature>/`        | The words of the request stay as written.                                        |
| Write the spec   | Agent           | edit `spec/features/<feature>.json` | Each rule quotes the request.                                                    |
| Trace            | attest          | `trace <spec>`                      | Each quote has an answer. Each rule has a quote.                                 |
| Approve          | Person          | `approve <spec> --by "<name>"`      | The person saw and accepted the plan.                                            |
| Build            | Agent           | tests first, then code              |                                                                                  |
| Gate             | attest          | `gate`                              | Each case has a test that ran, passed and checked something on the current code. |
| Sabotage         | attest          | `sabotage`                          | Each test fails when its code breaks.                                            |
| Judge            | Agent           | `judge`                             | Each test checks the promise.                                                    |
| Report           | attest          | `report <spec>`                     | One page that the person can read.                                               |
| Merge            | Person          | `gate --merge` in CI                | No case is missing. No check is weaker.                                          |

When a check fails, attest names the problem. The agent fixes it and runs the check again. `attest next` gives the next step for each feature, and who must do it.

## Save the request

Put the request in `intent/<feature>/`. Paste a chat or a ticket into a `.md` file. Keep pictures as they are.

## Quote the request in the spec

The spec has an `intent` block. The block lists the sources and the quotes:

```json
{
  "id": "Q1",
  "source": "intent/prices/brief.md",
  "text": "Add 10% tax to every price."
}
```

- Each rule, fact and write names the quotes that it answers: `"from": ["Q1"]`.
- A quote that the agent will not build gives the reason: `"out": "..."`.
- Text that asks for nothing, such as a heading or a greeting, is quoted too, with the reason and a mark: `"out": "a greeting", "background": true`.
- A quote from a picture has `"paraphrase": true`.

## Trace

`trace <spec>` maps each quote to the parts of the spec that answer it. It reports four problems:

| Line              | Meaning                                           |
| ----------------- | ------------------------------------------------- |
| `QUOTE NOT FOUND` | The source does not contain the quote as written. |
| `UNQUOTED`        | No quote covers this text of the source.          |
| `UNADDRESSED`     | No rule, fact or write answers the quote.         |
| `UNSOURCED`       | No quote supports the rule, fact or write.        |

attest finds unquoted text itself; it does not trust the agent to list what it left out:

- Every letter and digit of a text source must stand inside a quote. When a quote covers only part of a sentence, the line gives the words left over.
- `.md` and `.txt` files are shown sentence by sentence, with each list item, heading, table row and code block apart. Other text files are shown line by line.
- One quote may cover several sentences, or the same sentence in several places. `trace` and `approve` then say `(3 sentences)` or `(in 2 places)` after it. Look at those: attest cannot tell whether one rule really answers all of them.
- attest cannot read a picture, a PDF or another file that is not text. `trace` and `approve` print `NOT CHECKED` for it, and the report never says only `Proven`. Compare that file with the spec yourself.
- attest sees only the files listed in `sources`. A request that was never saved there stays unseen.

## Approve

`approve <spec>` shows the person four things:

- what the agent will build, with the quote for each part
- what the person will see in each case
- what the agent will not build, and why
- which text the agent calls background and not a request, and why

The person approves with `--by "<name>"`. attest saves who approved, when, and a short fingerprint of each approved item in `spec/approvals/<feature>.json`, never a second copy of the spec. An approval saved by an earlier attest holds a full copy; it keeps working, and the next `approve --by` replaces it.

A spec with an `intent` block that is `building` or `done` needs an approval. Without one, the gate prints `NOT APPROVED`.

After the approval, the gate prints `CHANGED SINCE APPROVAL` for each quote, rule, fact, dependency, write or `sees` text added, changed or removed, and when the intent sources or the tier changed. Test names, waivers and the status are not part of the approval. A change to them needs no new approval. If only the whole fingerprint differs, the gate prints `CHANGED SINCE APPROVAL <feature>: the approved spec changed`.

The fingerprint shows what changed; it is not a signature. Anyone who can edit the repository can edit the approval file, so `gate --base` prints `NEW APPROVAL` for each approval file that is new or changed, and CI passes it only with a person's label on that push.

## Next

`next` gives the next step for each feature. `next --json` gives the same steps as JSON, for any coding agent. A step for the person starts with `ASK THE PERSON`. A step to write or judge tests is for a fresh agent, which has not seen the code. [Commands](commands.md#next---json) gives the JSON.

The [stop hook](trust.md#claude-code-hooks) blocks the agent from stopping while it has steps of its own. When only a step for the person is left, the hook lets the agent stop.

## Judge

Code cannot tell if a test checks the right thing. The `test-judge` agent gives an opinion on that. `sync` installs the agent in `.claude/agents/`.

1. `judge [--feature f] [--json]` lists each case. For each case, it gives the spec text, the quotes, what the person sees and the source of each test.
2. The judge records one verdict for each case: `judge <feature> <case> --verdict match|partial|mismatch --reason "..."`.
3. attest saves the verdicts in `spec/judgements/<feature>.json`. Each verdict records a hash of what the judge read.

A verdict becomes stale when the case, its quotes, its test or a helper file of the test changes. The judge runs in the Claude Code session of the project.

Verdicts are advice by default. When `requireJudge` in `attest.json` names the tier or the feature of a spec, `gate --merge` fails with `NOT JUDGED`, `JUDGED PARTIAL` or `JUDGED MISMATCH`.

## Evidence and the proof report

A test can record what it saw:

```js
globalThis.__attestEvidence('price shown', '$11.00');
globalThis.__attestEvidence('the screen', { image: 'shots/price.png' });
```

attest copies each picture to `.receipts/evidence/`, with a name from its content. Evidence counts only when the test function records it. Evidence from module load does not count.

`report <spec> [--out file] [--json]` writes one HTML page that contains all its pictures. For each case, the page shows:

- the words of the request
- the promise in the spec
- the result of each test, with its evidence
- the verdict and the reason from the judge
- the reasons from the gate, if the case has no proof

The page has one of three headlines:

| Headline                                     | When                                                 |
| -------------------------------------------- | ---------------------------------------------------- |
| **Proven**                                   | The gate passes, and each judged case is a match.    |
| **Tests pass; the judge has doubts about N** | The gate passes, but N judged cases are not a match. |
| **Not proven yet**                           | The gate fails. The page lists the reasons.          |

Code decides pass and fail. Only the reasons from the judge come from a model.

## Specs without an intent block

A spec without an `intent` block gets no trace lines and no approval lines. The judge reads it only when `requireJudge` names it. [`examples/split-bill/`](https://github.com/pratikbodkhe/attest/tree/main/examples/split-bill) is the reference example. Its spec traces each sentence of its brief.

## Relation to SDD and TDD

attest uses spec-driven development (SDD) and test-driven development (TDD). SDD answers "what must we build?". TDD answers "does each part work?". When the agent writes the spec, the tests and the code, attest adds three checks:

| Check                       | Question                                                        | In attest                     |
| --------------------------- | --------------------------------------------------------------- | ----------------------------- |
| Runtime receipts            | Did the test run, pass and check something on the current code? | receipts, `gate`              |
| Sabotage (mutation testing) | Does a test fail when the code is wrong?                        | `sabotage`                    |
| Test judge                  | Does the test check the promise?                                | `judge`, the test-judge agent |
