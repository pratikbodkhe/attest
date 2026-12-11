# attest v0.1 contract

attest decides whether each spec case is proven by a test that really ran. Code gives every verdict; models write specs and tests.

Source of truth for behaviour: the in-repo spec gate of the mobile app attest was extracted from
(a gate script, a jest receipts reporter and a jest setup file). With that app's `attest.json`
(`MOBILE_CONFIG` in `test/support/repo.js`), attest must print exactly what that gate printed, line for
line, with the same exit codes.

## Layout

```
cli.mjs                       node cli.mjs <command> [--root dir] [--json]
core/*.mjs                    zero dependencies, node >= 22
adapters/jest/setup.js        jest setupFilesAfterEnv entry (babel-transformed, so .js not .cjs)
adapters/jest/reporter.cjs    jest reporter
defaults/hostile-axes.json    used when <root>/spec/hostile-axes.json is absent
claude/skills/spec-grill/SKILL.md
claude/agents/test-architect.md
```

## Commands

- `cases <spec>`, `gate [--merge]`, `findings <file>`: same arguments, output and exit codes as the original gate script.
- `--json` on `gate` prints one JSON object instead of lines:
  `{"ok": bool, "problems": [{"code": "NOT RUN", "feature": "...", "id": "...", "ref": "...", "line": "<exact text line>"}], "specs": [{"feature": "...", "status": "...", "cases": n, "proven": n, "waived": n}]}`.
  `code` is the leading words of the line (`NOT RUN`, `MISSING TEST`, `FORGED RECEIPT`, `INVALID`, ...). Exit code is the same as without `--json`.
- `collect`: reads `<root>/.receipts/events/*.jsonl` written by any adapter and writes `<root>/.receipts/receipts.json` (same merge rules as the jest reporter). Used by non-jest adapters.
- `sync <tag> [--from <git url or local repo path>]`: default source `https://github.com/pratikbodkhe/attest.git` (cloned with `git`, which uses the machine's `gh` credentials). Replaces `<root>/tools/attest/` with the tagged tree (excluding `.git`, `test/`, `node_modules/`, `docs/`), writes `tools/attest/VERSION` (`{"tag": "...", "commit": "<sha>", "files": {"<path>": "<sha256>"}}`), and copies `claude/skills/*` to `<root>/.claude/skills/` and `claude/agents/*` to `<root>/.claude/agents/`. Prints one line per file added, changed or removed.
- `doctor`: when `tools/attest/VERSION` exists, every listed file must match its sha256 and no extra files may exist; prints `TAMPERED tools/attest/<path>` per mismatch and exits 1. `gate` runs the same check first when it is run from a vendored copy.

## attest.json (at <root>, optional)

Absent: spec-only gate. Specs, case ids, receipts, staleness, waivers, forgery guard and merge mode all apply; no layer rules apply; tree extensions and guard roots use the defaults below; axes come from spec/hostile-axes.json or defaults/hostile-axes.json and any axis id is allowed.

```json
{
  "tree": { "extensions": ["ts","tsx","js","jsx","mjs","cjs","json","snap"], "ignore": ["spec/","docs/",".receipts/"] },
  "recorders": ["test/renderApp.tsx", "test/jest.setup.ts", "test/mocks/expoNotifications.ts"],
  "guardRoots": ["test", "scripts/__tests__"],
  "pathLayers": { "test/release/": ["config"] },
  "fileProofs": [
    { "kind": "maestro", "match": "^\\.maestro/.+\\.ya?ml$", "exclude": "^\\.maestro/(manual|subflows)/", "layers": ["journey","screen"] },
    { "kind": "pgtap", "match": "^supabase/tests/.+\\.sql$", "layers": ["database"] }
  ],
  "proofs": {
    "screen": { "layers": ["screen"], "text": "a screen test (test/flows or .maestro)" },
    "database": { "layers": ["database"], "text": "a database proof (supabase/tests or test/db)" },
    "beyondUnit": { "layers": ["screen","database","invariant","config","push"], "text": "a test beyond a unit test" },
    "dbOrInvariant": { "layers": ["database","invariant"], "text": "a database proof (supabase/tests or test/db) or an invariant test (test/invariants)" },
    "invariantOrDb": { "layers": ["invariant","database"], "text": "an invariant test (test/invariants) or a database proof (supabase/tests or test/db)" },
    "config": { "layers": ["config"], "text": "a release config test (test/release)" },
    "push": { "layers": ["journey","push"], "text": "a Maestro journey (.maestro) or a push payload test (test/push)" }
  },
  "needs": {
    "rule": ["beyondUnit"],
    "dependency": ["screen"],
    "fact": { "default": ["screen"], "push": ["push"], "read": [] },
    "write": { "default": ["screen"], "server": ["database"] },
    "axis": {
      "unknown-state": ["screen"], "offline-interrupted": ["screen"], "many-screens": ["screen"],
      "two-writers": ["dbOrInvariant"], "day-boundary": ["invariantOrDb"],
      "release-config": ["config"], "not-stored": ["screen"]
    },
    "axisServer": { "not-stored": ["database"] },
    "top": [
      { "layer": "journey", "code": "NO JOURNEY", "text": "a Maestro journey (.maestro)" },
      { "layer": "database", "code": "NO DATABASE PROOF", "text": "a database proof (supabase/tests or test/db)" }
    ]
  }
}
```

- Defaults when absent: `tree.extensions` and `tree.ignore` as above; `guardRoots` `["test"]`; `recorders` `[]`; no `pathLayers`, `fileProofs`, `proofs` or `needs`.
- `write.server` and `axisServer` apply only to tiers T3 and T4 with a `store: "server"` write (the original gate's `serverBacked`). `top` lists the layers a T4 spec must show at least once each. An entry is `{layer, code, text}`, printing `<code> <feature>: a T4 feature needs <text>`; a bare string `x` means `{layer: x, code: "NO X", text: "a x test"}`. T3/T4 and these tier semantics stay in core.
- When `needs.axis` is present, spec/hostile-axes.json (or the default) must list exactly those axis ids, each once (the original gate's `missing axis X`, `axis X has no layer rule`, `axis X listed twice`).
- A file proof counts only if it matches `match`, not `exclude`, and passes its kind's built-in content check (`maestro`: has an `appId:` line; `pgtap`: has `plan(` and an assertion outside comments and strings, as the original gate's `realSql`).
- The forgery guard walks `guardRoots`; files that mention `__recordReceipt` or `.receipts/` print `FORGED RECEIPT <path>` unless listed in `recorders`. `tools/attest/` is never walked.
- `tools/attest/` is inside the tree hash, so upgrading attest makes old receipts stale.

## Jest adapter

- `setup.js`: the receipts half of the original jest setup file (globals `__recordReceipt` and `__receiptLayers`, non-writable, non-configurable; circus window; assertion delta; overlap taint; JSON names key; fast-check `invariant` wrapper only when `fast-check` resolves from the project).
- Events go to `<RECEIPTS_ROOT or the jest rootDir>/.receipts/events/<pid>.jsonl`, even when jest is started from another working directory.
- `reporter.cjs`: the original receipts reporter, using core for sha1, tree and merge.
- Project recorders (such as a render helper or a notifications mock) stay in the project and call `globalThis.__recordReceipt(layer)`; the attest setup must be listed before the project's own setup file.

## Adapter contract (any runner)

One JSON line per finished test in `<root>/.receipts/events/*.jsonl`:
`{"file": "<repo-relative>", "names": ["describe", "...", "title"], "status": "passed|failed|pending|skipped|todo|disabled", "failing": false, "assertions": 3, "layers": ["screen"]}`.
`assertions` is measured by the runtime, layers are recorded only inside the test function by listed recorders, overlapping tests record `[]`.

## Not in v0.1

Sabotage port, Playwright, vitest, XCTest, node:test adapters.

## Resolutions fixed by the tests (follow these exactly)

1. Missing `spec/hostile-axes.json` falls back to `defaults/hostile-axes.json`, even with the mobile config. The default file equals the mobile app's, ids in order: unknown-state, many-screens, day-boundary, two-writers, not-stored, offline-interrupted, release-config.
2. Usage line (also printed for `sync` with no tag): `usage: attest cases <spec> | gate [--merge] [--json] | findings <file> | collect | sync <tag> [--from <repo>] | doctor [--root dir]`. "run npm test" wording stays as in the original gate.
3. `--json`: every problem has all five keys; `feature`, `id`, `ref` are null when the line has none (INVALID, FORGED RECEIPT; UNCOVERED has null ref). Problems in line order. `specs` lists only specs that loaded, in file order. `proven` counts cases backed by tests that produced no problem line (0 for grilling). `waived` counts waiver cases. stdout is the JSON only.
4. Jest setup events keep the original shape (`testPath` absolute, `fullName`, `names`, `assertions`, `layers`); the reporter accepts `names` or `fullName`. `collect` reads the generic `{file, names, status, ...}` shape from `*.jsonl` only, files in sorted order.
5. `collect` prints `collected <tests> tests from <files> files`.
6. `sync`: one line per path in byte order across `.claude/...` and `tools/attest/...` (`added X`, `changed X`, `removed X`), then `synced attest <tag> at <commit sha>`. VERSION is not printed and not in `files`. `.claude` copies of attest skills or agents removed in the new tag are deleted; the project's own `.claude` files are never touched. Unknown tag prints `SYNC FAILED: no tag <tag> in <from>`, exits 1, leaves tools/attest unchanged. VERSION records the commit sha even for an annotated tag.
7. `doctor`: intact copy prints `tools/attest matches <tag>`. TAMPERED lines sorted by path. A vendored gate that finds tampering prints only the TAMPERED lines and stops.
8. Partial attest.json: each missing key takes its default. `needs.fact` uses `fact[kind]` falling back to `fact.default`; a fact's kind defaults to screen. Proof lines follow the `needs` list order, `server` and `axisServer` lines after the default ones. attest.json that is not JSON prints only `INVALID attest.json: not JSON`.
9. `adapters/jest/setup.js` is plain CommonJS (jest default transform, no babel config) and decides whether fast-check exists by resolving from the project, not from attest's node_modules.

## Round 2, after review (each item gets a failing test first)

1. `sync` deletes only paths that resolve inside `<root>/.claude/skills/` or `<root>/.claude/agents/`, computed from the old VERSION and the new tree; anything else in VERSION is ignored.
2. A vendored gate (run from `tools/attest/`) with no VERSION prints `NO VERSION tools/attest: run sync` and exits 1.
3. `collect` keeps status and assertions from events but drops their layers unless `attest.json` lists the event's file pattern in `collectLayers` (array of regexes, default none). Each event must also carry `sha1` of its test file at run time; an event whose sha1 differs from the file now, or whose file is not a regular file, is dropped.
4. `attest.json` with an unknown top-level key or an unknown `needs` key prints `INVALID attest.json: unknown key <path>` and exits 1. A `needs` entry naming a proof not in `proofs` prints `INVALID attest.json: needs names <x>, which is not in proofs`.
5. (superseded by round 3 item 2) `sync` builds the whole new copy (tools/attest and the .claude copies) in a staging folder and moves it into place only when every step succeeded; on any failure the previous copy and .claude files are untouched and the real error is printed as `SYNC FAILED: <reason>`.
6. `sync` copies only regular files from the tag (git modes 100644 and 100755); a symlink or submodule in the tag prints `SYNC FAILED: <path> is not a regular file`. It never writes through a symlink already in the project's `.claude`: such a target prints `SYNC FAILED: .claude/<path> is a symlink`.
7. VERSION also lists the sha256 of each `.claude` copy attest owns; `doctor` and the vendored gate report a changed or missing one as `TAMPERED .claude/<path>`.
8. git is called with `--` before positional arguments, and `sync <tag>` requires `refs/tags/<tag>` to exist in the source (a branch of that name is `SYNC FAILED: no tag <tag> in <from>`).
9. The jest setup resolves fast-check from the project root (`ATTEST_ROOT`, else jest rootDir), never from attest's own location.
10. Without the reporter configured, events land under the jest rootDir, not the working directory.
11. The jest reporter sets `ATTEST_ROOT` in `onRunStart`, not in its constructor, so building a reporter inside a test does not move that test's own events.
12. Overlapping tests get `assertions: 0` as well as no layers.
13. Receipts need a git repo: when `git ls-files` fails, `collect`, the reporter and the gate print `INVALID <root>: not a git repository` and exit 1.
14. The pgTAP check also ignores dollar-quoted strings (`$$...$$`, `$tag$...$tag$`); the waiver selector export check ignores text inside strings and comments.
15. Tests the sabotage run showed missing: the later of two overlapping tests is voided too (the second test records after the first ends); `needs` naming an unknown proof; a collect event pointing at a folder.

Rejected with reasons: Windows path separators (attest runs on macOS and Linux CI only, stated in the README); `--json` listing specs skipped by NO RECEIPTS (resolution 3 already fixes "specs that loaded and were judged"); the forgery guard being text-based (a stated limit: attest catches a model's mistakes, not a determined attacker).

## Round 3, after the final reviews

1. Before deleting a stale `.claude` copy, `sync` checks every path component with lstat and the real path of the target's folder; a symlink anywhere on the way prints `SYNC FAILED: .claude/<path> is a symlink` and nothing is deleted or written.
2. `sync` really stages: the new tools/attest is built in a sibling temp folder and the new `.claude` files are written to temp names; only when all of that succeeded are they renamed into place. On any failure every temp is removed, the previous copy and `.claude` files are byte-identical to before, and the line is `SYNC FAILED: <reason>` with paths relative to the repo root (for example `SYNC FAILED: .claude/agents is not a folder`). Tests assert the exact line.
3. The forgery guard walks `guardRoots` and also every file that has an entry in receipts.json; a listed recorder is still allowed.
4. `collect` prints `collected <t> tests from <f> files` and then one line per dropped reason: `dropped <n> events: no sha1`, `dropped <n> events: file changed since it ran`, `dropped <n> events: not a file`. The README's adapter example includes `sha1`.
5. The jest setup needs the jest reporter: when neither `ATTEST_ROOT` nor `RECEIPTS_ROOT` is set it throws `attest: add tools/attest/adapters/jest/reporter.cjs to jest reporters` (the private rootDir fallback is removed; round 2 item 10 is replaced by this).
6. `attest.json` errors always name `attest.json`: nested entries are checked (`fileProofs` entries allow only kind, match, exclude, layers; a non-object entry or bad regex prints `INVALID attest.json: <path> <what is wrong>`, for example `INVALID attest.json: collectLayers[0] is not a valid pattern`).
7. A corrupt `.receipts/receipts.json`, a corrupt `tools/attest/VERSION`, or a folder inside `.receipts/events` prints `INVALID <that path>: malformed` (folders: `INVALID .receipts/events/<name>: not a file`) and exits 1; the jest reporter fails the run with that line.
8. README matches behaviour: bare `top` strings, the limit that `fileProofs` and `pathLayers` grant layers from files without a run, the vendored gate prints every TAMPERED line including `.claude` ones, the git requirement, `ATTEST_ROOT`/`RECEIPTS_ROOT`.
9. attest's own repo: `attest.json` lists its own test files as `recorders` (they write receipts as fixtures on purpose) instead of turning the guard off; self-gate mappings for per-repo-config `X:partial-run` and doctor `X:hostile-input` point at tests that really prove those cases; sync `R:stays-inside` cites the delete-through-symlink test.

## v0.1.1

`sync` vendors only what a project runs: `cli.mjs`, `README.md`, and the folders `core/`, `adapters/`, `defaults/`, `claude/`. Every other path in the tag (package files, jest and CI config, attest.json, attest's own spec/, test/, docs/, dotfiles) is left out. VERSION lists exactly the vendored files. A re-sync from an older copy that held other files removes them.

## v0.4.0

1. The CLI refuses an option its command does not take (`UNKNOWN OPTION <opt> for <command>`), an extra argument (`UNEXPECTED ARGUMENT <arg>`), an option missing its value (`MISSING VALUE <opt> needs a value`) and a `--root` that does not exist (`NO FOLDER <path>`), each followed by the usage line, exit 1, nothing judged. Options may precede the command. `--help`/`-h` print the usage and `--version` prints `attest <tag or version>`, exit 0. An error that names no file prints `FAILED <command>: <reason>`.
2. `attest.json` takes `drafts`, a list of feature names. `gate --merge` prints `DRAFT <feature>: a merge needs every spec done, or still grilling and listed in drafts in attest.json` for every grilling spec not listed, and exits 1.
3. The tree hash covers every file `git ls-files -c` lists (tracked and staged), minus `tree.ignore` entries, which are path prefixes or `*<suffix>` patterns; default ignore is `spec/ docs/ .receipts/ *.md`. Untracked files never count. `tree.extensions`, when given, narrows the tree to those kinds; it has no default.
4. `sabotage` copies the repo with Node (no `rsync`), gives the copy an empty history through a `.git` file made by `git init --separate-git-dir` and sets no `GIT_DIR` or `GIT_WORK_TREE` for the commands it runs, and fails with the reason when `git init` fails.
5. `sync` treats a `.claude` file with no write permission bit as read-only even when it runs as root.
6. `gate --base <ref>` compares spec/features/*.json, attest.json and the sabotage maps with `<ref>` and adds `WEAKENED` problems: `WEAKENED <feature>: status <a> -> <b>`, `: tier <a> -> <b>`, `WEAKENED <feature> <id>: case removed` (ids from each side's own spec and axes), `: newly waived`, `WEAKENED <feature>: spec removed`; `WEAKENED attest.json: <setting>` for drafts or recorders added, guardRoots dropped, tree.ignore added, tree.extensions narrowed, pathLayers or fileProofs or collectLayers granting more, proofs or needs changed, requireSabotage dropped, signedReceipts turned off, sabotage.mapsDir moved; `WEAKENED sabotage <feature>: map removed`, `case <name> removed`, `case <name> newly excused as equivalent`, `requirement <id> removed`. A spec broken at either side is skipped. An unknown ref prints `BASE FAILED <ref>: git does not know it; fetch it, never skip the check`.
7. Receipt key: `ATTEST_RECEIPT_KEY` or the file named by `ATTEST_RECEIPT_KEY_FILE`. The jest reporter (constructor) and `sabotage` (before the copy is made) read it and delete the file and both variables. `receipts.json` and `sabotage.json` then carry `sig`, the hex HMAC-SHA256 of `JSON.stringify(files)` or `JSON.stringify(cases)`; entries in an existing file that does not verify are dropped. With a key, `gate` prints `UNSIGNED RECEIPTS .receipts/receipts.json: not signed with the receipt key, so a test run did not write it` and judges nothing else, and ignores unsigned sabotage results. `attest.json` `signedReceipts: true` makes `gate --merge` print `NO RECEIPT KEY: attest.json asks for signed receipts; set ATTEST_RECEIPT_KEY` without a key.
8. `sabotage` writes `.receipts/sabotage.json`: `{cases: [{feature, name, test, testName, verdict, tree}], sig?}`, verdicts `caught`, `survived`, `refused`, `anchor`, `baseline`, `equivalent`, `flaky`, `invalid`, `timeout`; cases run again replace earlier entries of the same feature and name. `attest.json` `requireSabotage` (tiers or feature names): under `--merge`, each `R:` case of a matching spec with tests needs an entry with verdict `caught`, the current tree, `test` equal to a ref's file and `testName` equal to its last title or its titles joined by spaces; otherwise `NOT SABOTAGED <feature> <id>: no sabotage case caught at this tree names one of its tests; run attest sabotage`.
9. `sync` also installs `claude/hooks/*` into `.claude/hooks/`, recorded and checked like skills and agents. `attest.json` `protect` (`paths`, `allow`) configures `attest-guard.mjs`; `attest-stop.mjs` blocks a stop while `gate --json` is not ok, unless `stop_hook_active`.
10. A spec may carry `intent`: `{"sources": [paths], "quotes": [{"id", "source", "text", "out"?, "paraphrase"?}]}`; rules, facts, writes and cases may cite quotes with `from`. The loader refuses unknown quote ids, sources not listed, empty `out`, and `from` without `intent`. `trace <spec>` prints `<id> "<text>" -> <answers | out of scope: reason | NOTHING>` per quote, then `MISSING SOURCE`, `QUOTE NOT FOUND` (whitespace, case and curly quotes are loose; only for text sources and non-paraphrases), `UNADDRESSED` and `UNSOURCED` lines; exit 1 if any. `approve <spec>` prints the summary and, with `--by`, writes `spec/approvals/<feature>.json` (`{feature, by, at, content}`; content is feature, tier, intent, rules, facts, dependencies, writes and each case's sees); it refuses with the trace problems and `NO SEES` lines. For a spec with intent that is building or done, the gate adds the trace problems, `NOT APPROVED <feature>: ...` or `CHANGED SINCE APPROVAL <feature>: <change>; <by> approved it on <date>`. `next [--json]` prints one step per feature (`{feature, who: agent|person, line, more}`). Writes may be stored on `device` as well as `server` and `phone`.
11. The test judge: a spec is judged when it has intent or `requireJudge` names its tier or feature. `judge [--feature f] [--json]` lists each case naming tests (not waived) whose verdict is missing or stale: `{feature, id, asks, quotes, sees, tests: [{ref, source}], hash, state, reason}`; `source` is the test from its `it(`/`test(` line to the brace that closes its body (at most 120 lines), or null when not found. `judge <feature> <case> --verdict match|partial|mismatch --reason <text>` writes `spec/judgements/<feature>.json` (`{feature, cases: {id: {verdict, reason, hash, at}}}`, hash = sha1 of the task); it prints `JUDGE REFUSED ...` for an unknown verdict, an empty reason, a case that names no test, or a feature that is not judged. `next` asks to run the test-judge agent once a judged feature has no gate problems, then names the first partial or mismatch. With `requireJudge`, `gate --merge` adds `NOT JUDGED <feature> <id>: ...`, `JUDGED PARTIAL <feature> <id>: <reason>` and `JUDGED MISMATCH <feature> <id>: <reason>`. `claude/agents/test-judge.md` ships the subagent (tools: Read, Grep, Glob, Bash).
12. Hardening after the second review. `sabotage` refuses a case whose `file` is a test file (its own `test`, any case's test, a `.test.`/`.spec.` file, `__tests__`/`__mocks__`, or under `guardRoots`) with `REFUSED: <name> (file is a test: break the code it checks, not the test)`; results record `cmd` and `inputs` (sha1 of the case as written, the code file and the test file). Under `requireSabotage` a rule needs a result with verdict `caught`, `cmd` false and `inputs` equal to the current case's, so `sabotage --changed` keeps verdicts for unchanged cases. `gate` prints `UNKNOWN NAME <requireSabotage|requireJudge> <name>: ...` for a name that is no tier and no spec's feature. `gate --base` matches specs by feature and also names `rule text changed`, `what the person sees changed`, `no longer proven by <ref>`, waivers in new specs, `case <name> changed (<fields>)`, `requirement <id> <kind> proof is now pending`, `needs drops <entry>`, `proofs <name> accepts <layer>`, `sabotage.ignore adds`, `protect.paths drops`, `protect.allow lets <agent> change <path>`; a broken axes file at either side lists no axes; accepted weakenings live in `spec/weakened.json` with `NEW ACCEPTANCE` and `--accept-new`. The guard hook denies a Bash command only when a path it writes, moves or deletes is protected (redirect targets, rm/mv/cp/tee/touch/... arguments, sed -i, curl -o, git checkout/restore, scripts given to node -e/python -c/bash -c, a command run after cd into a protected folder, simple variables), compares paths without case and through links. The stop hook blocks while `next` has an agent step, and runs only a vendored attest or attest's own repo. Signers delete the key file even when the variable is set. Options take `--name=value`; an empty value is missing. `judge` reads a table test's source from its printed title, picking the table that holds the row, and refuses a judgements file whose verdicts are unknown, lack a reason or a hash.
13. Evidence and report. The jest setup exposes `globalThis.__attestEvidence(label, value)`; inside a test function only (same window as recorders), a text value (strings kept, others JSON, at most 2000 characters) or `{image: path}` (copied to `.receipts/evidence/<sha1>.png`) is added to that test's event as `evidence: [{label, text} | {label, image: 'evidence/<sha1>.png'}]`; the reporter puts `evidence` on a test's receipt only when it recorded some. `report <spec> [--out <file>] [--json]` writes `.receipts/report/<feature>.html` (or `--out`, relative to the root) and prints `wrote <path>`; `--json` prints `{feature, status, sources, out, approval: {by, at} | null, changedSince?: {by, at}, problems, cases: [{id, asks, quotes, sees, waiver, tests: [{ref, ok, status, evidence}], judge: {state, reason} | null, problems}]}` with images as data URIs. Verdict hashes ignore whitespace, comments and trailing commas outside strings, and test source runs to the parenthesis closing the test call. `next` asks to implement a case while a test it names is marked failing, before it asks for the judge.
