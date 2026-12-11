# Configuration

`attest.json` is optional. It is at the repository root. Each key is optional. A missing key uses its default.

Without `attest.json`, the gate checks only the specs: case ids, receipts, stale proof, waivers, the forgery guard and merge mode. No layer rules apply.

## Example

```json
{
  "tree": { "ignore": ["spec/", "docs/", ".receipts/", "*.md"] },
  "drafts": ["export-csv"],
  "recorders": ["test/render.tsx"],
  "guardRoots": ["test"],
  "pathLayers": { "test/release/": ["config"] },
  "fileProofs": [
    {
      "kind": "maestro",
      "match": "^\\.maestro/.+\\.ya?ml$",
      "exclude": "^\\.maestro/(manual|subflows)/",
      "layers": ["journey", "screen"]
    },
    {
      "kind": "pgtap",
      "match": "^supabase/tests/.+\\.sql$",
      "layers": ["database"]
    }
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
    "top": [
      {
        "layer": "journey",
        "code": "NO JOURNEY",
        "text": "a Maestro journey (.maestro)"
      },
      "database"
    ]
  },
  "sabotage": {
    "mapsDir": "sabotage",
    "base": "origin/main",
    "workDir": "/tmp/attest-sabotage",
    "ignore": ["website/node_modules"]
  }
}
```

## Keys

### Proof and staleness

| Key             | Meaning                                                                                                                                                        | Default                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `tree`          | The files whose hash makes proof stale. Read [The tree](#the-tree).                                                                                            | each tracked file, minus `spec/ docs/ .receipts/ *.md` |
| `recorders`     | Files that can call the recorder or write receipts. The gate reports any other file under a guard root that does this as `FORGED RECEIPT <path>`.              | none                                                   |
| `guardRoots`    | The folders that the forgery guard reads. The guard never reads `tools/attest/`.                                                                               | `["test"]`                                             |
| `collectLayers` | Regular expressions for test file paths. `collect` keeps the layers from an event only for files that match. The events must have the `sha1` of the test file. | none                                                   |

### Layers

A layer is the level that a test reaches, for example `screen` or `database`.

| Key          | Meaning                                                                                          | Default |
| ------------ | ------------------------------------------------------------------------------------------------ | ------- |
| `pathLayers` | Layers that a test gets from the folder of its file.                                             | none    |
| `fileProofs` | Proofs that are files, not runner tests. Read [File proofs](#file-proofs).                       | none    |
| `proofs`     | Named layer requirements. One of the `layers` is sufficient. `text` is what a failing line says. | none    |
| `needs`      | The proofs that each case kind needs. Read [needs](#needs).                                      | none    |

### Merge rules

| Key               | Meaning                                                                                                                                                                                                                                           | Default |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `drafts`          | Features whose spec can be `grilling` when `gate --merge` runs. Another `grilling` spec fails the merge with `DRAFT <feature>`.                                                                                                                   | none    |
| `requireSabotage` | Tiers (`T1` to `T4`) or feature names. Under `--merge`, each rule of a matching spec needs a caught sabotage case. The case must name a test of the rule and run on the current tree. If not, the gate prints `NOT SABOTAGED <feature> R:<rule>`. | none    |
| `requireJudge`    | Tiers or feature names. Under `--merge`, each case of a matching spec that names tests needs a current `match` verdict.                                                                                                                           | none    |
| `signedReceipts`  | `true` makes `gate --merge` fail with `NO RECEIPT KEY` when no receipt key is set.                                                                                                                                                                | `false` |

With `requireSabotage`, run the full test suite, then `sabotage`, then `gate --merge`.

### Agents and sabotage

| Key        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Default                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `protect`  | Settings for the Claude Code guard hook. `paths`: path prefixes (that end in `/`) or exact files that no agent can change. `allow`: maps an agent name, or `main` for the main session, to paths that it can change.                                                                                                                                                                                                                                                                | `paths`: `attest.json tools/attest/ .receipts/ .github/ .claude/`. `allow`: none.                                                        |
| `sabotage` | `mapsDir`: the folder of sabotage maps, in the repository. `base`: the git ref for `--changed`. `workDir`: the folder for the copy of each run. A relative path starts at the repository root. Use a disk with free space, because each run copies the repository. `ignore`: paths from the repository root that the copy does not include, in addition to `.git` and `node_modules`. `workers`: how many cases run at once, each in a copy of its own, a whole number from 1 to 8. | `mapsDir`: `sabotage`. `base`: `origin/main`. `workDir`: `attest-sabotage` in the system temporary folder. `ignore`: none. `workers`: 2. |

## The tree

Each file that git tracks is in the tree, also staged files, minus the `ignore` entries.

- An `ignore` entry is a path prefix, such as `docs/`, or a suffix pattern, such as `*.md`.
- Untracked files are never in the tree. Build output such as `coverage/` cannot make proof stale.
- To add a new file to the tree, run `git add` on it.
- `extensions` limits the tree to some file types.
- `tools/attest/` is in the tree. An upgrade of attest makes old receipts stale.

Receipts are stale when the tree hash is different. Run the full test suite before the gate.

## File proofs

A file proof is a file that proves a case without a test runner, for example a Maestro journey or a pgTAP file. `kind` is `maestro` or `pgtap`. A file counts only when all of these are true:

- Its path matches `match` and does not match `exclude`. The match ignores letter case.
- It passes the content check. A `maestro` file needs an `appId:` line. A `pgtap` file needs `plan(` and an assertion outside comments and strings.

`fileProofs` and `pathLayers` give layers from the type and path of a file, without a test run that records them. Use them only for folders and files where that is true.

## needs

`needs` gives the proofs for each case kind, as names from `proofs`. The lines print in the same order.

- `fact` uses the `kind` of the fact (default `screen`). If no entry matches, it uses `fact.default`.
- `write.server` and `axisServer` apply only to `T3` and `T4` specs that have a write with `store: "server"`.
- `top` lists the layers that a `T4` spec must show one or more times, as `{layer, code, text}`. A string is the layer name. Its line is `NO <LAYER>` and its text is `a <layer> test`.

## Hostile axes

The axes file is `spec/hostile-axes.json`. If the repository has no axes file, attest uses `defaults/hostile-axes.json`. When `needs.axis` is set, the axes file must list exactly those ids, each one time. Without `needs.axis`, any axis id is permitted.

## Errors

When `attest.json` is not JSON, or has an unknown or incorrect entry, all verdicts stop. The gate prints `INVALID attest.json: <the problem>`.
