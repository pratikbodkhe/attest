# attest reference

This page lists every command, setting and verdict line. For an overview, read the [README](../README.md) first.

In a project that uses attest, run each command as `node tools/attest/cli.mjs <command>`. This page writes `attest <command>` for short.

## Contents

1. [The harness, step by step](#the-harness-step-by-step)
2. [Install and upgrade](#install-and-upgrade)
3. [Commands](#commands)
4. [Gate lines](#gate-lines)
5. [attest.json](#attestjson)
6. [Sabotage](#sabotage)
7. [Signed receipts](#signed-receipts)
8. [Claude Code hooks](#claude-code-hooks)
9. [Adapter contract](#adapter-contract)
10. [Threat model](#threat-model)
11. [Provenance](#provenance)

## The harness, step by step

attest helps an agent build what the person meant. The request can come from anywhere: a brief, a ticket, a chat, a design document or a screenshot. The agent turns it into one shape that code can check.

```mermaid
flowchart LR
    I["What was asked<br/>saved in intent/feature/"] --> S["Spec: each rule, fact and write<br/>quotes what it answers"]
    S --> A{"attest approve<br/>the person signs off"}
    A --> B["Tests and code<br/>attest next guides the agent"]
    B -->|"spec changed"| A
```

### 1. Save the request

Put what the person gave in `intent/<feature>/`. Paste a chat or a ticket into a `.md` file. Keep pictures as they are.

### 2. Quote it in the spec

The spec has an `intent` block. It lists the sources and the quotes: `{"id": "Q1", "source": "...", "text": "..."}`.

- Each rule, fact and write names the quotes it answers: `"from": ["Q1"]`.
- A quote that will not be built says why: `"out": "..."`.
- A quote taken from a picture is marked `"paraphrase": true`.

### 3. Trace

`attest trace <spec>` maps each quote to the parts that answer it. It names three problems:

| Line | Meaning |
|---|---|
| `QUOTE NOT FOUND` | The quote is not in its source as written. |
| `UNADDRESSED` | No rule, fact or write answers the quote. |
| `UNSOURCED` | Nobody asked for this rule, fact or write. |

### 4. Approve

`attest approve <spec>` shows the person:

- what will be built, with the quote behind each part
- what they will see in every case
- what was left out, and why

The person approves with `--by "<name>"`. attest saves a copy in `spec/approvals/<feature>.json`.

### 5. Build

A spec with an `intent` block can be `building` or `done`. Then the gate fails with `NOT APPROVED` until a person approves it.

After approval, the gate prints one `CHANGED SINCE APPROVAL` line for each rule, fact, write, quote or `sees` text that changed. Test names, waivers and the status are not part of the approval, so changing them does not need a new approval.

### 6. Next

`attest next` gives the one next step for each feature. `next --json` gives the same steps as JSON. A step that the person must take starts with `ASK THE PERSON`.

The stop hook blocks the agent while the agent has steps of its own. It lets the agent stop when only the person's step is left.

### 7. Judge

Code cannot tell if a test checks the right thing. The `test-judge` agent answers that question. `sync` installs it in `.claude/agents/`.

1. `attest judge [--feature f] [--json]` lists each case. For each case it gives what the spec asks, the person's words, what they see and the source of each test.
2. The judge records one verdict per case: `attest judge <feature> <case> --verdict match|partial|mismatch --reason "..."`.
3. attest saves the verdicts in `spec/judgements/<feature>.json`. Each verdict is stamped with what was judged.

A verdict goes stale by itself when the case, its quotes, its test or a helper file that the test loads changes. attest never calls a model itself. The judge runs in the project's own Claude Code session.

Verdicts are advice by default. When `requireJudge` in `attest.json` names the spec's tier or feature, `gate --merge` fails with `NOT JUDGED`, `JUDGED PARTIAL` or `JUDGED MISMATCH`.

### 8. Evidence and the proof report

A test can record what it saw:

```js
globalThis.__attestEvidence('price shown', '$11.00');
globalThis.__attestEvidence('the screen', { image: 'shots/price.png' });
```

attest copies each picture to `.receipts/evidence/`, named by its content. Evidence counts only when the test function records it, not when the file loads.

`attest report <spec> [--out file] [--json]` writes one page for the person. The page holds everything it needs, pictures included. For every case it shows:

- the person's own words
- what they were promised
- each test's result, with its evidence
- the judge's verdict and reason
- the gate's reasons, if the case is not proven

The headline is one of three:

| Headline | When |
|---|---|
| **Proven** | The gate passes and every judged case is a match. |
| **Tests pass; the judge has doubts about N** | The gate passes, but N judged cases are not a match. |
| **Not proven yet** | The gate fails. The page lists why. |

Code decides pass and fail. Only the judge's reasons come from a model.

A spec without an `intent` block works as before. It gets no trace or approval lines, and the judge sees it only when `requireJudge` names it. [`examples/split-bill/`](../examples/split-bill) is the reference example: its spec traces every sentence of its brief.

## Install and upgrade

attest lives in each repo that uses it, as a committed copy in `tools/attest/`. It needs Node 22 or newer and git. The repo itself can be in any language. attest has no runtime dependencies.

Use the newest tag from the [releases](https://github.com/pratikbodkhe/attest/releases). v0.4.0 is the first release with the harness (intent, approval, next, report), the test judge and the opt-in trust controls.

**First install.** Run this from the root of the repo:

```bash
npx github:pratikbodkhe/attest#v0.4.0 sync v0.4.0
```

`npx` gets that tag from GitHub and runs its `sync`. Nothing comes from the npm registry.

**Upgrade.** Run the vendored copy:

```bash
node tools/attest/cli.mjs sync <tag>
```

**What `sync <tag> [--from <git url or local repo path>]` does:**

1. It gets the tagged tree. The default source is `https://github.com/pratikbodkhe/attest.git`, cloned with `git` and the machine's credentials.
2. It replaces `tools/attest/` with `cli.mjs`, `README.md`, `LICENSE`, `docs/reference.md`, `core/`, `adapters/`, `defaults/` and `claude/`. It removes anything else that an older copy held.
3. It writes `tools/attest/VERSION`, with the sha256 of every file.
4. It copies `claude/skills/*` to `.claude/skills/` and `claude/agents/*` to `.claude/agents/`.
5. It prints one line for each file added, changed or removed.

Commit `tools/attest/` and `.claude/`.

**Why a committed copy, not a package in `node_modules`:**

| | committed `tools/attest/` |
|---|---|
| Repos in any language | runs with `node tools/attest/cli.mjs`; no `package.json` needed |
| Review | an upgrade, or any edit to attest itself, shows in the pull request |
| Tamper check | `doctor` and the vendored `gate` fail on any changed file |
| Claude Code | the agents, the skill and the hooks land in `.claude/`, where Claude Code reads them |

**Connect Jest.** Put attest's setup file before the project's own:

```js
setupFilesAfterEnv: ['<rootDir>/tools/attest/adapters/jest/setup.js', '<rootDir>/test/jest.setup.ts'],
reporters: ['default', '<rootDir>/tools/attest/adapters/jest/reporter.cjs'],
testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tools/'],
```

Run `attest gate` after the test run.

## Commands

```text
node tools/attest/cli.mjs <command> [--root dir]
```

**Rules for every command:**

- attest refuses an option that a command does not take (`UNKNOWN OPTION`), an extra argument (`UNEXPECTED ARGUMENT`) and an option without its value (`MISSING VALUE`). It prints the usage, exits 1 and judges nothing. So a typo such as `--mrege` can never run a weaker gate.
- Options can come before or after the command. `--option=value` is the same as `--option value`.
- `--help` (or `-h`) prints the usage. `--version` prints the vendored tag or the package version. Both exit 0.
- An error that names no file prints `FAILED <command>: <reason>`.
- `--root <dir>` runs the command on another folder. The default is the current folder.

| Command | What it does |
|---|---|
| `cases <spec>` | Lists every case id that the spec must answer. |
| `gate` | Judges every spec in `spec/features/`. |
| `gate --merge` | Also fails a spec still `building`, a `grilling` spec that `drafts` does not list, a red test, or a repo with no specs. |
| `gate --base <ref> [--accept-new]` | Also prints a `WEAKENED` line for each check that is weaker than at `<ref>`. See [Weakenings](#weakenings). |
| `gate --json` | Prints one JSON object (below). Same exit code. |
| `trace <spec>` | Maps each quote to what answers it. |
| `approve <spec> [--by name]` | Shows the spec as the person reads it. With `--by`, records the approval. |
| `next [--json]` | The next step for each feature, and who takes it. |
| `judge [--feature f] [--json]` | The cases that wait for the judge, with everything the judge needs. |
| `judge <feature> <case> --verdict <v> --reason <text>` | Records one verdict. |
| `report <spec> [--out file] [--json]` | The proof report for one feature. The default file is `.receipts/report/<feature>.html`. |
| `findings <file>` | Checks a grill findings file against the hostile axes. |
| `collect` | Turns the `.receipts/events/*.jsonl` that any adapter writes into `.receipts/receipts.json`. |
| `sync <tag>` | Puts a tagged attest into the project. |
| `sabotage [--check \| --changed [ref]] [--feature name] [--case name]` | Breaks code on purpose and checks that the named test fails. See [Sabotage](#sabotage). |
| `doctor` | Checks `tools/attest/` against `tools/attest/VERSION`. Prints `TAMPERED tools/attest/<path>` and exits 1 on any difference. |

**`gate --json` output:**

```json
{"ok": false, "problems": [{"code": "NOT RUN", "feature": "prices", "id": "R:tax", "ref": "...", "line": "<the text line>"}],
 "specs": [{"feature": "prices", "status": "building", "cases": 9, "proven": 8, "waived": 0}]}
```

`code` is the first words of the line. `feature`, `id` and `ref` are `null` when the line has none. stdout holds only the JSON.

**Tamper check.** A vendored `gate` runs the `doctor` check first. If it finds a change, it prints every `TAMPERED` line, including the `.claude/` copies that attest installed, and judges nothing else.

**Safe sync.** `sync` refuses to write or delete through a link or a read-only file in `.claude/`. It builds the new copy under temporary names, and moves it into place only when everything is ready.

**Spec status and tier:**

| Status | What the gate does |
|---|---|
| `grilling` | Counts the cases but does not judge them. `--merge` prints `DRAFT <feature>` and fails, unless `drafts` in `attest.json` lists it. |
| `building` | Judges every case. |
| `done` | Judges every case. A test still marked failing is red. |

Tiers `T1` to `T4` set how deep the checks go. `T3` and `T4` add the rules for writes to a server.

### Weakenings

`gate --base <ref>` compares specs (matched by feature), `attest.json` and the sabotage maps with `<ref>`. It prints `WEAKENED <what>: <how>` for each check that got weaker:

- a status or tier lowered
- a case removed, a rule rewritten, or a promise (`sees`) changed
- a test that no longer proves a case
- a new waiver, also in a new spec
- a spec deleted
- an `attest.json` setting that asks for less proof (needs dropped, proofs widened, protect loosened, and the rest)
- a sabotage case removed, edited or newly excused
- a proof turned pending

A weakening can be on purpose, for example a renamed test. To accept one, add its exact line to `spec/weakened.json`, with a reason:

```json
{"accepted": [{"line": "WEAKENED prices R:tax: no longer proven by ...", "why": "the test was renamed; the case names the new name"}]}
```

An accepted line passes as `accepted`. An entry that is new since `<ref>` fails as `NEW ACCEPTANCE`, unless the gate runs with `--accept-new`. CI passes `--accept-new` only while a person's `attest-weakening-approved` label is on that push. An unknown ref prints `BASE FAILED`.

## Gate lines

Each problem is one line that starts with a code in capitals.

| Line | Meaning |
|---|---|
| `UNCOVERED <feature> <case>` | The case names no test and no waiver. |
| `MISSING TEST` | The named test was not in the last run, or the path is outside the repo. |
| `AMBIGUOUS TEST` | More than one test has that name. |
| `NOT RUN` | The test file has no receipt, or the test file or the code changed after the run. |
| `NO RECEIPTS` | No test run wrote receipts yet. |
| `SKIPPED TEST`, `FAILED TEST` | The test did not pass in the last run. |
| `NO ASSERTION` | The test passed but checked nothing. |
| `FORGED RECEIPT <path>` | A file that is not a listed recorder calls the recorder or writes receipts. |
| `WRONG LAYER` | The test did not reach the layer that the case needs, for example a database. |
| `INVALID <file>: <what>` | A spec, `attest.json` or another input is malformed. |
| `DRAFT <feature>` | A `grilling` spec under `--merge`. |
| `NOT APPROVED`, `CHANGED SINCE APPROVAL` | See [Approve](#4-approve). |
| `QUOTE NOT FOUND`, `UNADDRESSED`, `UNSOURCED` | See [Trace](#3-trace). |
| `NOT JUDGED`, `JUDGED PARTIAL`, `JUDGED MISMATCH` | See [Judge](#7-judge). |
| `NOT SABOTAGED <feature> R:<rule>` | `requireSabotage` names the spec, and no caught sabotage case covers the rule. |
| `UNSIGNED RECEIPTS`, `NO RECEIPT KEY` | See [Signed receipts](#signed-receipts). |
| `WEAKENED`, `NEW ACCEPTANCE` | See [Weakenings](#weakenings). |
| `TAMPERED` | The vendored copy differs from its tag. |

## attest.json

`attest.json` is optional. It sits at the root of the repo. Every key is optional, and a missing key takes its default.

With no file, the gate checks only specs: case ids, receipts, staleness, waivers, the forgery guard and merge mode. No layer rules apply.

```json
{
  "tree": { "ignore": ["spec/", "docs/", ".receipts/", "*.md"] },
  "drafts": ["export-csv"],
  "recorders": ["test/renderApp.tsx"],
  "guardRoots": ["test"],
  "pathLayers": { "test/release/": ["config"] },
  "fileProofs": [
    { "kind": "maestro", "match": "^\\.maestro/.+\\.ya?ml$", "exclude": "^\\.maestro/(manual|subflows)/", "layers": ["journey", "screen"] },
    { "kind": "pgtap", "match": "^supabase/tests/.+\\.sql$", "layers": ["database"] }
  ],
  "proofs": {
    "screen": { "layers": ["screen"], "text": "a screen test" },
    "database": { "layers": ["database"], "text": "a database proof" }
  },
  "needs": {
    "rule": ["screen"],
    "dependency": ["screen"],
    "fact": { "default": ["screen"], "push": ["push"], "read": [] },
    "write": { "default": ["screen"], "server": ["database"] },
    "axis": { "unknown-state": ["screen"], "not-stored": ["screen"] },
    "axisServer": { "not-stored": ["database"] },
    "top": [{ "layer": "journey", "code": "NO JOURNEY", "text": "a Maestro journey (.maestro)" }, "database"]
  },
  "sabotage": { "mapsDir": "sabotage", "base": "origin/main", "workDir": "/tmp/attest-sabotage", "ignore": ["website/node_modules"] }
}
```

| Key | Meaning | Default |
|---|---|---|
| `tree` | The files whose hash makes proof stale when they change. Every file that git tracks counts, staged files too, minus the `ignore` entries. An entry is a path prefix such as `docs/` or a suffix pattern such as `*.md`. Untracked files never count, so build output such as `coverage/` cannot make proof stale. Run `git add` on a new file to make it count. `extensions` can narrow the tree to some file kinds. `tools/attest/` is in the hash, so an attest upgrade makes old receipts stale. | every tracked file, minus `spec/ docs/ .receipts/ *.md` |
| `requireSabotage` | Tiers (`T1` to `T4`) or feature names. Under `--merge`, each rule of a matching spec needs a sabotage case that names one of the rule's tests and was caught on the current tree. Otherwise the gate prints `NOT SABOTAGED <feature> R:<rule>`. Run the whole test suite, then `sabotage`, then `gate --merge`. | none |
| `requireJudge` | Tiers or feature names. Under `--merge`, each case of a matching spec that names tests needs a current `match` verdict. | none |
| `signedReceipts` | `true` makes `gate --merge` fail with `NO RECEIPT KEY` when no receipt key is set. | `false` |
| `protect` | For the Claude Code guard hook. `paths`: path prefixes (ending in `/`) or exact files that no agent may change. `allow`: an agent name, or `main` for the main session, mapped to the paths it may change anyway. | `attest.json tools/attest/ .receipts/ .github/ .claude/`; none |
| `drafts` | Features whose spec may still be `grilling` when `gate --merge` runs. Any other `grilling` spec fails the merge with `DRAFT <feature>`. | none |
| `recorders` | Files that may call the recorder or write receipts. Any other file under a guard root that does so is reported as `FORGED RECEIPT <path>`. | none |
| `guardRoots` | The folders that the forgery guard reads. The guard never reads `tools/attest/`. | `["test"]` |
| `pathLayers` | Layers that a test earns from the folder of its file. | none |
| `fileProofs` | Proofs that are files, not runner tests. `kind` is `maestro` or `pgtap`. A file counts only if its path matches `match` and not `exclude` (case-insensitive), and it passes the content check: `maestro` needs an `appId:` line; `pgtap` needs `plan(` and an assertion outside comments and strings. | none |
| `collectLayers` | Regexes on test file paths. `collect` keeps the layers that an event declares only for files that match. Events must carry the `sha1` of their test file. | none |
| `proofs` | Named layer requirements. Any one of `layers` meets it. `text` is what a failing line says. | none |
| `needs` | The proofs that each case kind needs, as names from `proofs`, in the order the lines print. `fact` picks by the fact's `kind` (default `screen`), then falls back to `fact.default`. `write.server` and `axisServer` apply only to `T3` and `T4` specs with a `store: "server"` write. `top` lists the layers that a `T4` spec must show at least once each, as `{layer, code, text}`. A bare string is the layer name, with the line `NO <LAYER>` and the text `a <layer> test`. | none |
| `sabotage` | `mapsDir`: the folder of sabotage maps, inside the repo. `base`: the git ref that `--changed` compares with. `workDir`: where each run builds its copy; a relative path starts at the repo root; pick a disk with room, because a run copies the repo. `ignore`: paths from the repo root to leave out of the copy, besides `.git` and `node_modules`. | `sabotage`; `origin/main`; `attest-sabotage` in the system temp folder; none |

**Hostile axes.** The axes file is `spec/hostile-axes.json`. When the repo has none, attest uses its own `defaults/hostile-axes.json`. When `needs.axis` is present, the axes file must list exactly those ids, each once. Without `needs.axis`, any axis id is allowed.

**Stale receipts.** Receipts are stale when the tree hash differs. Run the whole suite before the gate.

**Errors.** An `attest.json` that is not JSON, or that has an unknown or malformed entry, stops every verdict with `INVALID attest.json: <what is wrong>`.

**Limit.** `fileProofs` and `pathLayers` give layers from a file's kind and path, without a test run that records them. Use them only for folders and files where that is true.

## Sabotage

`attest sabotage` proves that a test fails when the code it guards is wrong. Each feature has one map file in `sabotage/` (or `sabotage.mapsDir`). The map holds a risk entry per requirement and the planned breaks for its code. A case counts only when the test it names fails on an assertion.

```bash
attest sabotage --changed          # cases whose code, test or map changed since sabotage.base
attest sabotage                    # every case
attest sabotage --check            # maps and anchors only; runs no tests
attest sabotage --feature prices   # every case of one feature
attest sabotage --case "tax is dropped"
```

`--changed` takes an optional ref (`--changed main`). Without one, it uses `sabotage.base`. `--work <dir>` sets the work folder for one run. The exit code is 0 only when every selected case is caught.

### A feature map

```json
{
  "feature": "prices",
  "requirements": [
    {
      "id": "P-1",
      "requirement": "Prices show tax",
      "tier": "T1",
      "impact": "The person sees a price without tax",
      "blastRadius": "one screen",
      "security": "none",
      "ui": "a lower price",
      "devops": "none",
      "tests": {
        "positive": ["price.spec.js > tax is added to a price"],
        "edge": ["price.spec.js > a zero price is free"]
      }
    }
  ],
  "cases": [
    {
      "name": "tax is dropped",
      "requirement": "P-1",
      "file": "src/price.js",
      "find": "return amount * 1.1;",
      "replace": "return amount;",
      "test": "price.spec.js",
      "testName": "tax is added to a price",
      "why": "a price without tax undercharges"
    }
  ]
}
```

**`requirements[]`:** `id`, `requirement`, `tier` (`T1` to `T4`), and `impact`, `blastRadius`, `security`, `ui` and `devops`, each written out.

**`tests`:** the kinds of test that the tier needs, in this order:

| Tier | Kinds it adds |
|---|---|
| T1 | positive, edge |
| T2 | negative |
| T3 | persistence, failure, database |
| T4 | abuse, config, journey |

Each kind is a list. An entry is one of these:

- `"path > test title"`, with the title exactly as written. A table test keeps its `%s`.
- A bare `.yaml` or `.sql` path, for a journey or SQL proof.
- `{ "pending": "ABC-12" }`, which names the card that adds the proof.

**`cases[]`:** `name`, `requirement`, `file`, `find`, `replace`, `test`, `testName` (the title that Jest prints) and `why`. Whitespace in `find` is loose. Optional fields:

| Field | Meaning |
|---|---|
| `near` | Picks one of several matches for `find`. |
| `cmd` | Runs this command instead of Jest. It is a list of arguments, never a shell string. Use it for any language. |
| `expect` | A pattern that the failure output of `cmd` must match. |
| `runAll` | Runs the whole test file. |
| `timeoutMs` | The time limit for the case. |
| `inPlace`, `settleMs` | For device cases. See [Device cases](#device-cases). |
| `equivalent` | Excuses a survivor, with a reason. At most one case in five. |

### Sabotage lines

| Line | Meaning |
|---|---|
| `caught` | The named test failed an assertion on the broken code, twice. |
| `SURVIVED` | The named test still passes. Make it stronger. |
| `INVALID` | The file never ran, the test crashed, or another test failed. |
| `FLAKY` | The test failed once, then passed on the same broken code. |
| `ANCHOR MISSING` | The code moved. Update `find`. Never delete the case to get a pass. |
| `ANCHOR AMBIGUOUS` | The code appears more than once. Add `near`. |
| `BASELINE FAILED` | The test fails before anything is broken. |
| `TIMEOUT` | The run took too long. It never counts. |
| `CHANGED FAILED` | git could not compare with the base. Fetch it. Never skip. |
| `NO MATCH` | `--case` or `--feature` named nothing that exists. |
| `REFUSED` | The case points outside the repo, through a link, or into `node_modules`. |
| `TOO MANY EQUIVALENT` | More than one case in five is excused. |

`--check` reports map errors as `MAP: <feature> <id>: <what is missing>`.

### How a run works

Code gives every verdict. People or models write the maps.

- Each run breaks a fresh copy of the repo in `sabotage.workDir`. It never breaks the working tree, except for `inPlace` device cases.
- It never breaks a file in `node_modules` or behind a link out of the repo.
- The copy has its own empty git history through a `.git` file. `GIT_DIR` is not set, so a test that makes its own git repo still works.
- Node makes the copy, so `rsync` is not needed.
- Jest comes from the project's `node_modules`, or from attest's own.

One gap stays open. A press handler that crashes leaves the screen unchanged. A query that then finds nothing counts as an assertion. Read cases that target handlers with care.

### Device cases

Some cases drive an app: Maestro on an iOS simulator, or Playwright on a dev server. The app usually loads code from a dev server such as Metro. That server reads the real work tree, not attest's copy. So a break in the copy never reaches the device. The case can show `SURVIVED` when the test is good, or `caught` for a reason that has nothing to do with the break. Only files that the command reads itself (a script, a Maestro YAML) are broken where it can see them.

For those cases, set `"inPlace": true`. Then attest breaks the real file, runs `cmd` from the repo root, and puts the file back.

```json
{
  "name": "previous day hidden from VoiceOver",
  "requirement": "J-4",
  "file": "components/DayPager.tsx",
  "find": "accessible={true}",
  "replace": "accessible={false}",
  "cmd": ["maestro", "test", ".maestro/journal-previous-day.yaml"],
  "expect": "Assertion is false",
  "inPlace": true,
  "settleMs": 3000,
  "why": "a VoiceOver user cannot reach yesterday"
}
```

Use `inPlace` only for a `cmd` case whose app reads code from the real work tree. Everything else stays in the copy.

**Safety rules for device cases:**

- **Your edits are never overwritten.** attest edits a file in place only when git tracks it and its status is clean. Before it touches the file, attest refuses the case with one of these lines:
  - `INVALID: <name> (<file> has uncommitted changes)`: the file has unsaved, staged or untracked changes. Commit or stash first.
  - `INVALID: <name> (<file> is not tracked by git)`: git ignores the file, for example through `.gitignore`.
  - `INVALID: <name> (<file> is marked assume-unchanged or skip-worktree)`: git would not show an edit, so attest cannot prove the file is clean.
  - `INVALID: <name> (<file> is not in a git repository)`: the file is outside git.
  - `INVALID: <name> (<file> has other hard links)`: the break would also change every other name of the same file.

  attest asks git about the file by its exact name. A name with pattern characters (`app/[id].tsx`, `a[1].ts`) is checked on its own, never through a file that the brackets would match.
- **A save during the baseline is kept.** attest reads the file and its mode before the baseline run. It checks both again just before it writes the break. If either changed (a `chmod` alone counts), attest keeps the new bytes and prints `INVALID: <name> (<file> changed while the baseline ran)`.
- **Each case gets its own baseline.** A device case and a copy case with the same `cmd` each run their own baseline: one in the repo, one in the copy.
- **The code must match exactly once.** `ANCHOR MISSING` and `ANCHOR AMBIGUOUS` stop the case before attest touches the file.
- **A save while the case runs is kept.** Before attest restores the file, it checks that the file still holds exactly the broken bytes. If someone or something changed the file, attest never overwrites it. It stops the run, exits 1 and prints one of two lines:
  - `INVALID: <name> (<file> changed while the case ran and still holds the break; compare with git diff -- <file>)`: a formatter or the command rewrote the broken file, and the break is still there. Fix the file by hand or with git.
  - `INVALID: <name> (<file> changed while the case ran)`: your save replaced the break, and attest keeps it.

  The same rule holds when attest is stopped with Ctrl-C, SIGTERM or SIGHUP.
- **The file always comes back whole.** attest puts back the original bytes, with the same encoding, line endings and mode. It does this after the command passes, fails, crashes or times out. It also does this when attest is stopped with Ctrl-C (SIGINT), SIGTERM or SIGHUP, for example a closed terminal.
  - attest writes the bytes to a new file in the same folder, then renames it over the broken file. A dev server that reads at that moment sees the whole broken file or the whole original, never half of each. No temp file stays behind.
  - If the rename cannot happen (for example, the folder is read-only), attest writes the original bytes straight into the file. It reports `RESTORE FAILED` only if that also fails.
  - If something already exists at the temp path, attest never overwrites or deletes it. It writes the original bytes straight into the file.
- **Text that is not ASCII** in `find` or `replace`, such as `voilà` or `价格无`, is matched byte for byte as UTF-8. A copy case does the same.
- **attest proves that the file came back.** After each restore, attest waits half a second. A process that the command left running has time to show itself. Then attest compares the file with its original bytes. If they differ, it prints `RESTORE FAILED: <name> (<file> differs from the original)` and stops the run, so no later case runs on a changed tree. A restore after Ctrl-C, SIGTERM or SIGHUP is checked the same way, and attest then exits with code 1. Restore the file with git.
- **The limit.** attest can be killed outright: SIGKILL, a crash of Node itself, or a power loss. Then nothing can restore the file, and it can stay broken. Recover it with `git checkout -- <file>`. This is why the file must be committed first. attest also cannot see a process that changes the file more than half a second after the restore.
- **`settleMs`** waits this many whole milliseconds after attest writes the file and before `cmd` starts, so the dev server can reload. The default is 0. It is allowed only with `inPlace`.
- **`--check`** validates `inPlace` and `settleMs` without touching a file, running a command or making the work folder. It prints `REFUSED: <name> (inPlace needs a cmd)`, `(settleMs needs inPlace)`, `(settleMs must be a whole number of milliseconds)` or `(inPlace must be true or false)`.

Device cases run on macOS and Linux only. They need process groups, `setsid`, SIGHUP and a rename that replaces a file in one step. On Windows, attest refuses an `inPlace` case with `REFUSED: <name> (inPlace runs on macOS and Linux only)`, in a run and in `--check`. The environment variable `ATTEST_PLATFORM` overrides the detected platform, so you can test that refusal on any machine.

Device cases give the same lines as any case. Do not edit the file while a device case runs. Run device cases one at a time, on a dev server that nobody else uses.

## Signed receipts

Receipts are files. Anything that runs in the CI job could write one by hand. With a receipt key, only receipts signed with that key count.

- The Jest reporter and `sabotage` read the key from `ATTEST_RECEIPT_KEY_FILE` (or `ATTEST_RECEIPT_KEY`) before any test or case runs. Then they delete the file and both variables, so test code that starts later cannot read the key. Use the file: on Linux, a process can read the environment that its parent started with.
- They sign `.receipts/receipts.json` and `.receipts/sabotage.json` with HMAC-SHA256. They drop any entry in an existing file that they cannot verify. They never sign it.
- `collect` signs with `ATTEST_RECEIPT_KEY`. Run it in a step after the tests, without the key in the test step.
- With the key set, `gate` refuses unsigned or wrongly signed receipts (`UNSIGNED RECEIPTS`) and ignores unsigned sabotage results.

The reporter takes the key when it starts. Anything that Jest runs before that can read the file: `jest.config.js`, `globalSetup`, `setupFiles` and npm `pretest` scripts. Add those files, and `package.json`, to `protect.paths`, so an agent cannot change them unseen.

**In CI:**

1. Keep the key in a secret.
2. Write the key to a file just before `npm test`, and again just before `sabotage`.
3. Give `gate --merge` the key as `ATTEST_RECEIPT_KEY`.

This repository's workflow, `.github/workflows/test.yml`, shows the steps.

**What signing does not stop.** Test code can still write event lines while the run goes on. It can claim assertions or layers for a test that Jest itself reports as passed. Sabotage cases and the forgery guard cover that.

## Claude Code hooks

`sync` installs two hooks in `.claude/hooks/`. `doctor` names either one if it is edited. Register them in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|NotebookEdit|Bash",
        "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/attest-guard.mjs" }]
      }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/attest-stop.mjs" }] }
    ]
  }
}
```

**`attest-guard.mjs`** stops edits to protected paths.

- It denies an Edit, Write, MultiEdit or NotebookEdit on a protected path, in any letter case or through a link.
- For Bash, it works out what the command writes, moves or deletes. It reads redirect targets and the arguments of `rm`, `mv`, `cp`, `tee` and `touch`. It also reads `sed -i`, `curl -o` and `git checkout -- <file>`. It reads scripts given to `node -e`, `python -c` or `bash -c`, and commands run after `cd` into a protected folder. It denies only when one of those targets is protected. Reading a protected file, or running attest itself, always passes.
- The paths come from `protect` in `attest.json`.
- A hook's deny holds in every permission mode.
- It is a guard rail, not a sandbox. The gate and CI stay the judge.
- A person turns the guard off by starting Claude with `ATTEST_GUARD=off`.

**`attest-stop.mjs`** keeps the agent working until its part is done.

- When the agent tries to stop, the hook asks `attest next`.
- The agent can have steps of its own: failing tests, cases to judge, sabotage to run, or a spec to set to done. Then the hook blocks the stop. It shows the gate's lines and the agent's next steps.
- It lets the stop through when only the person's step is left, such as an approval. It also lets the stop through when the same stop was already blocked once, so it never loops.
- It runs only a vendored attest, or attest's own repo.

The `test-architect` agent runs the stop hook from its own settings, so it cannot hand back while the gate fails.

The hooks cover what a diff does not show well: receipts, the vendored tool, `attest.json`, CI and `.claude/`. `gate --base` covers specs and sabotage maps.

## Adapter contract

An adapter is anything that runs tests and writes one JSON line per finished test to `<root>/.receipts/events/*.jsonl`:

```json
{"file": "test/home.spec.js", "sha1": "<sha1 of that file when the test ran>", "names": ["describe", "title"], "status": "passed", "failing": false, "assertions": 3, "layers": ["screen"]}
```

| Field | Meaning |
|---|---|
| `file` | The test file, from the repo root. |
| `sha1` | The sha1 of the test file when the test ran. |
| `names` | The test's name, as a list from the outer group to the title. |
| `status` | `passed`, `failed`, `pending`, `skipped`, `todo` or `disabled`. |
| `failing` | `true` for a test marked as expected to fail. |
| `assertions` | The number of checks, measured by the runtime. Never read from the source. |
| `layers` | Layers recorded inside the test function by the listed recorders. `[]` when tests overlapped. |

Then `attest collect` merges the events into `.receipts/receipts.json`. It drops events whose file changed after they ran, events without a `sha1`, and events whose file is not a file. It prints one `dropped <n> events: <why>` line per reason.

**The Jest adapter** is built in.

- `adapters/jest/setup.js` is a `setupFilesAfterEnv` entry. It gives tests `globalThis.__recordReceipt(layer)` and `globalThis.__attestEvidence(label, value)`. It counts the assertions that a test body makes. Hooks, module load and late async work do not count.
- If the project has `fast-check`, the setup records the `invariant` layer when a property really ran.
- `adapters/jest/reporter.cjs` merges the events into the receipts when the run ends. It sets `ATTEST_ROOT` to the Jest `rootDir` when the run starts. Events go to `<RECEIPTS_ROOT or ATTEST_ROOT>/.receipts/events/`.
- Without the reporter, the setup file throws an error that says to add it.
- Project recorders, such as a render helper or a notifications mock, stay in the project. They call `globalThis.__recordReceipt(layer)`.

**Requirements.** Receipts need a git repository, because the tree hash comes from `git ls-files`. Outside one, `collect`, the reporter and the gate print `INVALID <root>: not a git repository`. The forgery guard also checks every file that has an entry in `receipts.json`, not only the guard roots.

attest runs on macOS and Linux. It needs Node 22 or later and git. It runs tests as root or not. It refuses unknown keys in `attest.json` with `INVALID attest.json: unknown key <path>`.

**Not yet:** adapters for Playwright, Vitest, XCTest and node:test, a JUnit XML reader, and Windows. The [plan for any language](https://github.com/pratikbodkhe/attest/blob/main/docs/universal-plan.md) describes the work.

## Threat model

attest assumes that a person reviews the files it trusts. An agent that can write all of them can still make a gate pass without proof. Each control below narrows that gap. Most controls are opt-in.

An independent review of v0.2.0 showed that each bypass below passed `gate --merge`. A test now covers each fix. The test starts from a passing spec and shows that the one change fails it.

| Bypass | What closes it | It holds when |
|---|---|---|
| A spec set back to `grilling` | `DRAFT` under `--merge`; `WEAKENED ... status` under `--base` | always |
| A mistyped option, or an empty value, runs a weaker gate | `UNKNOWN OPTION`, `MISSING VALUE` | always |
| A change to SQL, YAML or another non-JS file does not make proof stale | The tree covers every tracked file | always |
| A test that asserts something that cannot fail | `NOT SABOTAGED`: a Jest case must be caught on the rule's current test and code. attest refuses a case that breaks a test file. A `cmd` case never counts. | `requireSabotage` names the spec |
| Writing `.receipts/receipts.json` by hand | `UNSIGNED RECEIPTS`; the guard hook denies the write | a receipt key is set; the hook is registered |
| Waivers, rewritten rules or promises, re-pointed tests, a looser `attest.json`, edited sabotage cases | `WEAKENED` under `--base`, line by line; an accepted line needs a person's label on that push | CI runs `--base` |
| Editing the vendored copy and hashing `VERSION` again | The guard hook denies edits to `tools/attest/` | inside Claude Code only |
| Reading the receipt key before the reporter takes it | Protect `jest.config.js`, `globalSetup` files and `package.json` with `protect.paths` | the project lists them |
| Recording a layer through a computed recorder name | **Still open.** The forgery guard reads source text. | |
| Changing the CI workflow | The guard hook protects `.github/`; branch protection | the hook is registered; branch protection is on |

The guard hook's shell check works out what a command writes to. It is a guard rail, not a sandbox. Code cannot tell a person's edit from a model's edit. So the controls make a weakening visible and give the decision to a person. They do not make a weakening impossible.

**For agents that work without a person watching:**

1. Register the hooks.
2. In CI, run `npm test`, `sabotage`, `gate --merge` and `gate --merge --base <target branch>`, with a receipt key.
3. Turn on `signedReceipts`, `requireSabotage` and `requireJudge`.
4. Put `spec/`, `sabotage/`, `attest.json`, `tools/attest/`, `.claude/` and `.github/` under CODEOWNERS.
5. Let only a person add the label that accepts a new weakening.

## Provenance

`tools/attest/VERSION` records the tag, the commit sha and the sha256 of every vendored file. `doctor` and the vendored `gate` fail on any file that was edited, added or deleted.

attest was extracted from the spec gate of a mobile app. With that app's `attest.json` (`MOBILE_CONFIG` in `test/support/repo.js`), attest prints the same lines as the original gate, with one change: `--merge` now fails a `grilling` spec that `drafts` does not list.
